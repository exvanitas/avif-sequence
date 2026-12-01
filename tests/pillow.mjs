/* The same pictures through this package and through Pillow (libavif 1.4.2, aom 3.14.1), one thread each:
   the files must be the same bytes, apart from the times in the movie headers (Pillow writes the time of
   encoding there). Needs a Python with Pillow 12.3 (AVIF built in): set PYTHON, or it runs python3.
     node tests/pillow.mjs */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeSequence, init } from '../avif-sequence.js';
import { shapes } from './shapes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY = process.env.PYTHON || 'python3';
const PILLOW = `
import sys
from PIL import Image, features
assert features.version('avif') == '1.4.2', features.version('avif')
d, n, w, h, q, sp, dur = sys.argv[1], *map(int, sys.argv[2:])
pics = [Image.frombytes('RGBA', (w, h), open(f'{d}/{i}.rgba', 'rb').read()) for i in range(n)]
pics[0].save(f'{d}/pillow.avif', 'AVIF', save_all=True, append_images=pics[1:], duration=dur, quality=q, speed=sp,
             subsampling='4:2:0', range='full', exif=b'', xmp=b'', icc_profile=b'', max_threads=1)
`;

/** The byte ranges of the creation and modification times in every mvhd, tkhd and mdhd box. */
function timeFields(b) {
  const ranges = [];
  for (let i = 4; i + 8 < b.length; i++) {
    const t = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    if (t === 'mvhd' || t === 'tkhd' || t === 'mdhd') ranges.push([i + 8, i + 8 + (b[i + 4] === 1 ? 16 : 8)]);
  }
  return ranges;
}
function sameButTimes(a, b) {
  if (a.length !== b.length) return `lengths ${a.length} and ${b.length}`;
  const times = timeFields(a);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !times.some(([s, e]) => i >= s && i < e)) return `byte ${i} differs`;
  }
  return null;
}

await init(readFileSync(path.join(ROOT, 'avif-sequence.wasm')));
let failed = 0;
for (const [w, h, n, quality, speed] of [[512, 512, 16, 75, 4], [512, 512, 16, 75, 6], [325, 400, 16, 75, 6], [96, 80, 8, 50, 8]]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'avif-seq-'));
  try {
    const pics = shapes(n, w, h);
    pics.forEach((p, i) => writeFileSync(path.join(dir, `${i}.rgba`), p));
    const ours = await encodeSequence(pics, w, h, { quality, speed, durationMs: 153 });
    execFileSync(PY, ['-c', PILLOW, dir, n, w, h, quality, speed, 153].map(String), { stdio: 'inherit' });
    const theirs = readFileSync(path.join(dir, 'pillow.avif'));
    const why = sameButTimes(ours, theirs);
    console.log(`${why ? 'FAIL' : 'ok  '} ${w}x${h}, ${n} pictures, q${quality} speed ${speed}: ${ours.length} bytes${why ? `; ${why}` : ', the same as Pillow\'s'}`);
    if (why) failed++;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
