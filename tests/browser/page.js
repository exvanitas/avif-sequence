// Runs in the test page. Encodes in module Workers (worker.js, as an app would), decodes with Chromium's
// own ImageDecoder, and compares every frame with its source.
import { compare, shapes } from '../shapes.js';

const wasm = fetch('/pkg/avif-sequence.wasm').then((r) => r.arrayBuffer());

/** A Worker that has loaded the encoder. */
async function encoder() {
  const w = new Worker('/pkg/worker.js', { type: 'module' });
  const ready = new Promise((ok, no) => {
    w.onmessage = (e) => (e.data.type === 'ready' ? ok(e.data.versions) : no(new Error(e.data.message)));
    w.onerror = (e) => no(new Error(e.message || 'worker failed to start'));
  });
  w.postMessage({ type: 'init', wasm: await wasm });
  w.versions = await ready;
  return w;
}

let ids = 0;
/** Encodes on Worker w; resolves with { avif, ms, progress }. The pictures are copied, then transferred. */
function encodeOn(w, pictures, width, height, options) {
  const id = ++ids, progress = [], t = performance.now();
  return new Promise((ok, no) => {
    w.onmessage = (e) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') progress.push(m.done);
      else if (m.type === 'done') ok({ avif: new Uint8Array(m.avif), ms: performance.now() - t, progress });
      else no(new Error(m.message));
    };
    const copies = pictures.map((p) => p.slice().buffer);
    w.postMessage({ type: 'encode', id, pictures: copies, width, height, options }, copies);
  });
}

/** Every frame of an AVIF as straight RGBA, through ImageDecoder. */
async function decode(bytes) {
  const d = new ImageDecoder({ data: bytes, type: 'image/avif' });
  await d.tracks.ready;
  const track = d.tracks.selectedTrack, frames = [];
  for (let i = 0; i < track.frameCount; i++) {
    const { image } = await d.decode({ frameIndex: i });
    const px = new Uint8Array(image.displayWidth * image.displayHeight * 4);
    await image.copyTo(px, { format: 'RGBA', colorSpace: 'srgb' });
    frames.push({ px, width: image.displayWidth, height: image.displayHeight, format: image.format });
    image.close();
  }
  d.close();
  return { count: track.frameCount, animated: track.animated, frames };
}

/** Encode, decode and compare one sequence. */
async function roundTrip(w, pictures, width, height, options) {
  const { avif, ms, progress } = await encodeOn(w, pictures, width, height, options);
  const dec = await decode(avif);
  const per = dec.frames.map((f, i) => compare(pictures[i], f.px));
  return {
    bytes: avif.length, ms: Math.round(ms), progress: progress.join(','),
    count: dec.count, animated: dec.animated, sizesOk: dec.frames.every((f) => f.width === width && f.height === height),
    worstColourDb: Math.min(...per.map((p) => p.colourDb)), worstAlphaDb: Math.min(...per.map((p) => p.alphaDb)),
    maxColour: Math.max(...per.map((p) => p.maxColour)), maxAlpha: Math.max(...per.map((p) => p.maxAlpha)),
    format: dec.frames[0]?.format, avif
  };
}

const strip = ({ avif, ...r }) => r;

window.H = {
  async versions() { const w = await encoder(); w.terminate(); return w.versions; },

  async shapes({ width, height, n, speed, quality }) {
    const w = await encoder();
    try { return strip(await roundTrip(w, shapes(n, width, height), width, height, { speed, quality })); }
    finally { w.terminate(); }
  },

  /** The same four sequences on one Worker and on four at once: the same bytes, and the times. */
  async pool({ width, height, n, speed, quality, workers = 4 }) {
    const jobs = Array.from({ length: workers }, (_, k) => shapes(n + k, width, height));
    const one = await encoder();
    const t1 = performance.now(), serial = [];
    for (const j of jobs) serial.push((await encodeOn(one, j, width, height, { speed, quality })).avif);
    const serialMs = performance.now() - t1;
    one.terminate();
    const ws = await Promise.all(jobs.map(() => encoder()));
    const t2 = performance.now();
    const parallel = await Promise.all(jobs.map((j, k) => encodeOn(ws[k], j, width, height, { speed, quality })));
    const parallelMs = performance.now() - t2;
    ws.forEach((w) => w.terminate());
    const pictures = jobs.reduce((s, j) => s + j.length, 0);
    return {
      pictures, workers, speed,
      sameBytes: parallel.every((p, k) => p.avif.length === serial[k].length && p.avif.every((b, i) => b === serial[k][i])),
      oneWorkerMsPerPicture: Math.round(serialMs / pictures), poolMsPerPicture: Math.round(parallelMs / pictures),
      bytes: serial.map((a) => a.length)
    };
  },

  /** Terminating a Worker mid-encode stops it at once, and a fresh Worker encodes as before. */
  async cancel({ width, height, n }) {
    const pics = shapes(n, width, height);
    const w = await encoder();
    const seen = [];
    const run = encodeOn(w, pics, width, height, { speed: 6 });
    w.addEventListener('message', (e) => e.data.type === 'progress' && seen.push(e.data.done));
    await new Promise((ok) => { const t = setInterval(() => { if (seen.length >= 1) { clearInterval(t); ok(); } }, 5); });
    w.terminate();
    const settled = await Promise.race([run.then(() => 'finished', () => 'failed'), new Promise((ok) => setTimeout(() => ok('stopped'), 3000))]);
    const again = await encoder();
    const r = strip(await roundTrip(again, pics.slice(0, 3), width, height, { speed: 8 }));
    again.terminate();
    return { picturesBeforeStop: seen.length, of: n, settled, after: r };
  },

  /** A file the encoder made, as base64, for the walker and the Pillow comparison outside the page. */
  async file({ width, height, n, speed, quality }) {
    const w = await encoder();
    try {
      const { avif } = await encodeOn(w, shapes(n, width, height), width, height, { speed, quality });
      let s = ''; for (const b of avif) s += String.fromCharCode(b);
      return btoa(s);
    } finally { w.terminate(); }
  }
};
window.ready = true;
