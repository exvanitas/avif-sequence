// The package as shipped: its hashes, its API, and the shape of the file it writes. Run: npm test
// The browser round trip (every frame decoded and compared) is tests/browser/run.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { encodeSequence, init, versions } from '../avif-sequence.js';
import { shapes } from './shapes.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (b) => createHash('sha256').update(b).digest('hex');

/* The boxes of an ISOBMFF file, as a tree; enough to see what libavif wrote. */
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'dinf', 'tref', 'iprp', 'ipco', 'edts']);
const SKIP = { meta: 4, stsd: 8, av01: 78, iref: 4 };
function boxes(b, start = 0, end = b.length) {
  const out = [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let o = start; o < end;) {
    const size = dv.getUint32(o), type = String.fromCharCode(...b.subarray(o + 4, o + 8));
    if (size < 8 || o + size > end) throw new Error(`bad box ${type} at ${o}`);
    const box = { type, body: b.subarray(o + 8, o + size), kids: [] };
    if (CONTAINERS.has(type)) box.kids = boxes(b, o + 8, o + size);
    else if (type in SKIP) box.kids = boxes(b, o + 8 + SKIP[type], o + size);
    out.push(box);
    o += size;
  }
  return out;
}
const all = (list, type) => list.flatMap((x) => [...(x.type === type ? [x] : []), ...all(x.kids, type)]);
const text = (b) => String.fromCharCode(...b);

before(async () => { await init(readFileSync(join(ROOT, 'avif-sequence.wasm'))); });

describe('the shipped files', () => {
  it('SHA256SUMS lists every shipped file with its hash', () => {
    const listed = readFileSync(join(ROOT, 'SHA256SUMS'), 'utf8').trim().split('\n').map((l) => l.split('  '));
    const shipped = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).files
      .flatMap((f) => (f === 'third_party' ? readdirSync(join(ROOT, f)).map((x) => `${f}/${x}`) : [f]))
      .filter((f) => !['SHA256SUMS', 'README.md', 'CHANGELOG.md'].includes(f));
    assert.deepEqual(listed.map(([, f]) => f).sort(), shipped.sort());
    for (const [hash, f] of listed) assert.equal(sha(readFileSync(join(ROOT, f))), hash, f);
  });

  it('says which encoder it is', async () => {
    assert.equal(await versions(), 'libavif 1.4.2, aom [enc]:3.14.1');
  });
});

describe('encodeSequence', () => {
  const W = 48, H = 40, pics = shapes(4, W, H);

  it('writes an avis with a colour track and a monochrome alpha track, frame 0 the only keyframe', async () => {
    const file = await encodeSequence(pics, W, H, { speed: 8 });
    const top = boxes(file);
    assert.deepEqual(top.map((b) => b.type), ['ftyp', 'meta', 'moov', 'mdat']);
    assert.equal(text(top[0].body.subarray(0, 4)), 'avis');
    const traks = all(top, 'trak');
    assert.deepEqual(traks.map((t) => text(all(t.kids, 'hdlr')[0].body.subarray(8, 12))), ['pict', 'auxv']);
    for (const t of traks) {
      const av1C = all(t.kids, 'av1C')[0].body;
      const stsz = all(t.kids, 'stsz')[0].body;
      const stss = all(t.kids, 'stss')[0]?.body;
      assert.equal(av1C[1] >> 5, 0, 'profile 0');
      assert.equal((av1C[2] >> 6) & 1, 0, '8-bit');
      assert.equal(new DataView(stsz.buffer, stsz.byteOffset).getUint32(8), 4, 'samples');
      if (stss) assert.deepEqual([...stss.subarray(4)], [0, 0, 0, 1, 0, 0, 0, 1], 'sync samples: frame 1 only');
      const mono = (av1C[2] >> 4) & 1, sub = [(av1C[2] >> 3) & 1, (av1C[2] >> 2) & 1];
      if (t === traks[1]) assert.equal(mono, 1, 'alpha is monochrome');
      else assert.deepEqual([mono, ...sub], [0, 1, 1], 'colour is 4:2:0');
    }
    const tkhd = all(traks[0].kids, 'tkhd')[0].body, dv = new DataView(tkhd.buffer, tkhd.byteOffset), v1 = tkhd[0] === 1;
    assert.deepEqual([dv.getUint32(v1 ? 88 : 76) >> 16, dv.getUint32(v1 ? 92 : 80) >> 16], [W, H]);
  });

  it('gives the same bytes for the same pictures', async () => {
    const a = await encodeSequence(pics, W, H, { speed: 8 });
    const b = await encodeSequence(pics.map((p) => p.slice()), W, H, { speed: 8 });
    assert.ok(Buffer.from(a).equals(Buffer.from(b)));
    // The encoder is pinned: these exact bytes from these pictures. A change here is a new encoder.
    assert.equal(sha(a), GOLDEN);
  });

  it('takes Uint8Array, Uint8ClampedArray and ArrayBuffer pictures alike', async () => {
    const a = await encodeSequence(pics, W, H, { speed: 8 });
    const b = await encodeSequence([new Uint8ClampedArray(pics[0]), pics[1].slice().buffer, pics[2], pics[3]], W, H, { speed: 8 });
    assert.ok(Buffer.from(a).equals(Buffer.from(b)));
  });

  it('defaults to quality 75 and speed 4', async () => {
    const a = await encodeSequence(pics, W, H);
    const b = await encodeSequence(pics, W, H, { quality: 75, speed: 4, durationMs: 100 });
    const c = await encodeSequence(pics, W, H, { quality: 75, speed: 6, durationMs: 100 });
    assert.ok(Buffer.from(a).equals(Buffer.from(b)));
    assert.ok(!Buffer.from(a).equals(Buffer.from(c)));
  });

  it('reports each picture', async () => {
    const seen = [];
    await encodeSequence(pics, W, H, { speed: 8, onPicture: (d, t) => seen.push(`${d}/${t}`) });
    assert.deepEqual(seen, ['1/4', '2/4', '3/4', '4/4']);
  });

  it('stops between pictures when aborted, and works afterwards', async () => {
    const ac = new AbortController();
    await assert.rejects(encodeSequence(pics, W, H, { speed: 8, signal: ac.signal, onPicture: (d) => d === 2 && ac.abort() }), /abort/i);
    assert.ok((await encodeSequence(pics, W, H, { speed: 8 })).length > 100);
  });

  it('refuses what it cannot encode, saying why', async () => {
    await assert.rejects(encodeSequence([], W, H), /0 pictures; a sequence needs at least two/);
    await assert.rejects(encodeSequence([pics[0]], W, H), /1 picture; a sequence needs at least two \(one picture is a still\)/);
    await assert.rejects(encodeSequence([pics[0], pics[1].subarray(4)], W, H), /picture 1 is 7676 bytes; 7680 expected/);
    await assert.rejects(encodeSequence([pics[0], new Uint16Array(W * H * 2)], W, H), /picture 1 isn't bytes/);
    await assert.rejects(encodeSequence(pics, W, H, { quality: 101 }), /quality must be a whole number from 0 to 100/);
    await assert.rejects(encodeSequence(pics, W, H, { speed: 6.5 }), /speed/);
    await assert.rejects(encodeSequence(pics, 0, H), /width/);
  });
});

const GOLDEN = '8a4ce7c5abeb1fd48bb978cc98c00456a7f91bf19573e074ab3e63fab9af8d11';
