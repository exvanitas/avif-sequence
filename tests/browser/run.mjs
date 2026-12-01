/* The encoder in a real headless Chromium: module Workers encode, Chromium's ImageDecoder decodes, and every
   frame and its alpha are compared with the source.
     node tests/browser/run.mjs [--bench] [--out=dir]
   --bench adds speeds 4, 6 and 8 on one Worker and on four. --out writes the encoded files there.
   Needs a Chromium that's already installed: set CHROME_PATH, or it looks in Playwright's cache. */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = path.dirname(fileURLToPath(import.meta.url)), PKG = path.resolve(HERE, '../..');
const ROOTS = { pkg: PKG };
const BENCH = process.argv.includes('--bench');
const OUT = (process.argv.find((a) => a.startsWith('--out=')) || '').slice(6);
if (OUT) fs.mkdirSync(OUT, { recursive: true });

function chrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const found = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => b.split('-')[1] - a.split('-')[1]) : [];
  if (found.length) return path.join(cache, found[0], 'chrome-linux64/chrome');
  throw new Error('no Chromium found: set CHROME_PATH');
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm' };
const server = http.createServer((q, r) => {
  const url = decodeURIComponent(q.url.split('?')[0]);
  if (url === '/favicon.ico') { r.statusCode = 204; return r.end(); }
  if (url === '/') { r.setHeader('content-type', 'text/html'); return r.end('<!doctype html><script type="module" src="/pkg/tests/browser/page.js"></script>'); }
  const [, root, rest] = url.match(/^\/(\w+)\/(.*)$/) || [];
  const base = ROOTS[root], f = base && path.resolve(base, rest);
  if (!f || !f.startsWith(base + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; return r.end(); }
  r.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream');
  fs.createReadStream(f).pipe(r);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

const results = [];
const ok = (name, good, detail) => { results.push(!!good); console.log(`${good ? 'ok  ' : 'FAIL'} ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); };

const browser = await chromium.launch({ headless: true, executablePath: chrome(), args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.ready === true);
  const run = (fn, arg) => page.evaluate(([f, a]) => window.H[f](a), [fn, arg]);

  ok('the Worker loads the encoder', (await run('versions')) === 'libavif 1.4.2, aom [enc]:3.14.1', await run('versions'));

  // Every frame back through ImageDecoder. Guards sit a little under what this encoder measures, so a change
  // that costs quality fails here.
  for (const [width, height, n, speed, colourDb, alphaDb] of [[512, 512, 16, 6, 42, 50], [325, 400, 16, 6, 41, 49], [64, 64, 8, 8, 33, 40]]) {
    const r = await run('shapes', { width, height, n, speed });
    ok(`${width}x${height}, ${n} pictures at speed ${speed}: every frame comes back, animated, the right size`, r.count === n && r.animated && r.sizesOk && r.progress === Array.from({ length: n }, (_, i) => i + 1).join(','), r);
    ok(`${width}x${height}: colour at least ${colourDb} dB, alpha at least ${alphaDb} dB in the worst frame`, r.worstColourDb >= colourDb && r.worstAlphaDb >= alphaDb, { worstColourDb: r.worstColourDb, worstAlphaDb: r.worstAlphaDb, maxColour: r.maxColour, maxAlpha: r.maxAlpha, bytes: r.bytes });
  }

  const pool = await run('pool', { width: 256, height: 256, n: 4, speed: 8 });
  ok('four Workers at once write the same bytes as one Worker', pool.sameBytes, pool);

  const cancel = await run('cancel', { width: 512, height: 512, n: 16 });
  ok('terminating the Worker stops the encode at once, and a new Worker encodes', cancel.settled === 'stopped' && cancel.picturesBeforeStop < cancel.of && cancel.after.count === 3, cancel);

  if (OUT) {
    for (const [width, height, n, speed] of [[512, 512, 16, 4], [512, 512, 16, 6], [325, 400, 16, 4], [64, 64, 8, 8]]) {
      fs.writeFileSync(path.join(OUT, `wasm-${width}x${height}x${n}-s${speed}.avif`), Buffer.from(await run('file', { width, height, n, speed }), 'base64'));
    }
  }

  if (BENCH) {
    for (const speed of [4, 6, 8]) {
      const r = await run('pool', { width: 512, height: 512, n: 8, speed, workers: 4 });
      console.log(`bench  speed ${speed}, 512x512: one Worker ${r.oneWorkerMsPerPicture} ms a picture, four Workers ${r.poolMsPerPicture} ms a picture (${r.pictures} pictures)`);
    }
  }

  ok('no errors in the page', !errors.length, errors.slice(0, 3));
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((g) => !g).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
