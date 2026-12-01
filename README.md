# avif-sequence

Animated AVIF encoding in WebAssembly, for browsers and Web Workers. It is libavif 1.4.2 and libaom 3.14.1,
built with Emscripten, with one small entry point that adds pictures to a sequence one at a time.

It is the first animated-AVIF encoder for the browser we found on npm. When we looked (December 2026),
the wasm AVIF encoders there (@jsquash/avif, @phenomen/libavif-wasm, @saschazar/wasm-avif, libavif-wasm)
all encode still images only.

It is made for the Maker in [Desktop Buddies](https://github.com/exvanitas/desktop-buddies), which can
turn a buddy's poses into animated AVIF. The app doesn't bundle it: it downloads it when someone asks,
and checks each file against a SHA-256 it has pinned.

It isn't on npm yet. Until it is, load it from a tagged release through jsDelivr:

```js
import { init, encodeSequence } from 'https://cdn.jsdelivr.net/gh/exvanitas/avif-sequence@v0.1.0/avif-sequence.js';
```

or clone the repository at a tag. `SHA256SUMS` lists every shipped file, so you can pin what you load.

## What it writes

An `avis` file: one AV1 colour track and one monochrome AV1 alpha track, 8-bit, 4:2:0, full range, BT.601
matrix, BT.709 primaries, sRGB transfer, frame 0 the only keyframe, no ICC, Exif or XMP. Each picture you
give is stored once, in order.

It is the same file Pillow 12.3 writes with the same settings on one thread (`subsampling='4:2:0',
range='full', max_threads=1`), byte for byte, except the creation and modification times in the movie
headers. This package fixes those at one second past 1970, so the same pictures always give the same
bytes. `npm run test:pillow` checks it. Pillow on several threads gives files within 1% of the same size.

## Use

```js
import { init, encodeSequence } from '@exvanitas/avif-sequence';

await init(wasmBytes); // or a WebAssembly.Module, a Response, a URL; none: avif-sequence.wasm beside the module
const avif = await encodeSequence(pictures, width, height, { quality: 75, speed: 4 });
```

- `pictures`: two or more, each straight (not premultiplied) RGBA, `width * height * 4` bytes, as
  `Uint8Array`, `Uint8ClampedArray` or `ArrayBuffer`. Get them by decoding (ImageDecoder, then
  `copyTo(..., { format: 'RGBA' })`): a canvas premultiplies, which loses colour where alpha is low.
- `quality`: 0 to 100, libavif's scale (the number Pillow takes), default 75.
- `speed`: 0 (slowest, smallest) to 10, default 4. 6 is about twice as fast, with files 5 to 29% bigger.
- `durationMs`: each picture's time in the file, default 100.
- `onPicture(done, total)`: called after each picture.
- `signal`: an AbortSignal, checked between pictures.

It returns the file as a `Uint8Array`, and a failure throws an Error that says why. `versions()` gives
the encoder's own versions.

The encoder is single-threaded, so it needs no SharedArrayBuffer and no special headers. Run several
Workers to use more cores, one sequence per Worker.

### As a Worker

`worker.js` makes a module Worker an encoder:

```js
const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
w.postMessage({ type: 'init', wasm: wasmBytes });                       // -> { type: 'ready', versions }
w.postMessage({ type: 'encode', id, pictures, width, height, options }, pictures);
// -> { type: 'progress', id, done, total } after each picture, then { type: 'done', id, avif }
// -> { type: 'error', id, message } on a failure
```

`pictures` are ArrayBuffers, transferred, and `avif` comes back transferred. Encodes on one Worker run in
order. To cancel, terminate the Worker; a new one starts clean.

### Loading it from a CDN, safely

From a release tag, through jsDelivr:
`https://cdn.jsdelivr.net/gh/exvanitas/avif-sequence@v0.1.0/<file>`.

Pin the version and the hashes. Fetch `avif-sequence.wasm`, check its SHA-256 against `SHA256SUMS` (or
the one your app pinned), and pass the bytes to `init()`. Check `avif-sequence.js` and `worker.js` the
same way before loading them. The JavaScript never evaluates code, and fetches only when `init()` is given
a URL or nothing. Compiling the wasm needs `'wasm-unsafe-eval'` in the script-src that applies to the
Worker.

## Size and speed

| File | Bytes | gzip |
|---|---|---|
| avif-sequence.wasm | 3,646,092 | 1,149,491 |
| avif-sequence.js (glue and wrapper) | about 16 KB | |

Encoding 512x512 pictures at quality 75, in headless Chromium on a 10-core Linux PC, milliseconds per
picture:

| Speed | One Worker | Four Workers |
|---|---|---|
| 4 | 418 | 142 |
| 6 | 202 | 80 |
| 8 | 35 | 15 |

Speed 6 files were 5 to 29% bigger than speed 4 in our tests, and speed 8 about twice as big, at about
the same quality. One encoder uses about 66 MB of wasm memory at 512x512 and 138 MB at 1024x1024.

Quality, 16 pictures of 512x512 drawn with soft edges and alpha ramps, at quality 75 and speed 4: 40,980
bytes, and the worst frame decoded is 44.7 dB in colour (weighted by alpha) and 59.2 dB in alpha.

## Build

```sh
EMSDK=/path/to/emsdk build/build.sh
```

It needs emsdk 6.0.12 (installed and activated), cmake, ninja, git and python3. `build/versions.env`
pins every source to a commit, and the build checks each checkout and the emcc version. The same versions
give the same bytes in any folder: built twice, in different folders and once from a fresh clone, the
SHA256SUMS were identical, with no build paths inside the files. So anyone can rebuild the committed wasm
and compare it with `SHA256SUMS`.
`build/sequence.c` is the entry point and `build/wrapper.js` the JavaScript; `build/bundle.py` joins the
glue and the wrapper and writes `SHA256SUMS`.

## Tests

- `npm test`: Node. The hashes, the API, the file's boxes, and a pinned output hash. CI runs it on
  every push.
- `npm run test:browser`: headless Chromium (set `CHROME_PATH`, or it looks in Playwright's cache).
  Workers encode, ImageDecoder decodes, and every frame and its alpha is compared with the source.
  `--bench` adds the speeds above.
- `npm run test:pillow`: the same bytes as Pillow 12.3 (set `PYTHON` to a Python that has it).

## Licences

Our code (the wrapper, `worker.js`, `build/` and the tests) is MIT: `LICENSE`. The wasm links libavif
(BSD-2-Clause), libaom (BSD-2-Clause and the Alliance for Open Media Patent License 1.0), libyuv
(BSD-3-Clause and Google's patent grant) and Emscripten's runtime and libc (MIT). `NOTICE` lists them, and
`third_party/` has every text, including compiler-rt's (Apache-2.0 with the LLVM exception), whose
arithmetic helpers are linked. libc++ is not. `build/sequence.c` and `build/build.sh` started from
[@phenomen/libavif-wasm](https://github.com/phenomen/libavif-wasm) (MIT).
