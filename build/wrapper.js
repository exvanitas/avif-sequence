// ---- the wrapper (build/wrapper.js), MIT ------------------------------------------------------------
// Everything above this line is Emscripten's glue for avif-sequence.wasm. It never fetches, reads files
// or evaluates code: init() compiles the wasm and hands the glue the module.

let ready = null;

async function compile(source) {
  source = await source;
  if (source instanceof WebAssembly.Module) return source;
  if (typeof source === 'string' || source instanceof URL) source = await fetch(source);
  if (typeof Response !== 'undefined' && source instanceof Response) {
    if (!source.ok) throw new Error(`avif-sequence: fetching the wasm failed (HTTP ${source.status})`);
    source = await source.arrayBuffer();
  }
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) return WebAssembly.compile(source);
  throw new TypeError('avif-sequence: init() takes the wasm as bytes, a WebAssembly.Module, a Response or a URL');
}

/**
 * Loads the encoder once. `source` is the wasm: bytes (check their SHA-256 first, against SHA256SUMS),
 * a compiled WebAssembly.Module, a Response, or a URL. With none, avif-sequence.wasm beside this file.
 * Later calls return the first call's promise; a failed call can be retried.
 */
export function init(source) {
  if (!ready) {
    ready = compile(source ?? new URL('./avif-sequence.wasm', import.meta.url))
      .then((module) => new Promise((resolve, reject) => {
        createAvifSequence({
          instantiateWasm(imports, receive) {
            WebAssembly.instantiate(module, imports).then((instance) => receive(instance, module), reject);
            return {};
          }
        }).then(resolve, reject);
      }))
      .catch((err) => { ready = null; throw err; });
  }
  return ready.then(() => undefined);
}

function cString(m, ptr) {
  let end = ptr;
  while (m.HEAPU8[end] !== 0) end++;
  return new TextDecoder().decode(m.HEAPU8.subarray(ptr, end));
}

async function loaded() {
  if (!ready) throw new Error('avif-sequence: call init() first');
  return ready;
}

/** The encoder's own versions, e.g. "libavif 1.4.2, aom [enc]:3.14.1". */
export async function versions() {
  const m = await loaded();
  return cString(m, m._seq_versions());
}

function whole(name, v, lo, hi) {
  if (!Number.isInteger(v) || v < lo || v > hi) throw new RangeError(`avif-sequence: ${name} must be a whole number from ${lo} to ${hi}, not ${v}`);
  return v;
}

function bytesOf(p, i, size) {
  const b = p instanceof ArrayBuffer ? new Uint8Array(p)
    : ArrayBuffer.isView(p) && p.BYTES_PER_ELEMENT === 1 ? new Uint8Array(p.buffer, p.byteOffset, p.byteLength) : null;
  if (!b) throw new TypeError(`avif-sequence: picture ${i} isn't bytes`);
  if (b.byteLength !== size) throw new RangeError(`avif-sequence: picture ${i} is ${b.byteLength} bytes; ${size} expected (width x height x 4)`);
  return b;
}

/**
 * Encodes pictures as one animated AVIF: an `avis` file with a colour track and a monochrome alpha track,
 * 8-bit 4:2:0, frame 0 the only keyframe, each picture once in the order given.
 *
 * pictures: straight (not premultiplied) RGBA, width x height x 4 bytes each, at least two.
 * options.quality: 0 to 100, libavif's scale (the number Pillow takes). Default 75.
 * options.speed: 0 (slowest, smallest) to 10. Default 6.
 * options.durationMs: how long each picture shows, written into the file. Default 100.
 * options.onPicture(done, total): called after each picture is encoded.
 * options.signal: an AbortSignal, checked between pictures. (To stop at once, terminate the Worker.)
 */
export async function encodeSequence(pictures, width, height, options = {}) {
  const m = await loaded();
  whole('width', width, 1, 16384);
  whole('height', height, 1, 16384);
  const quality = whole('quality', options.quality ?? 75, 0, 100);
  const speed = whole('speed', options.speed ?? 6, 0, 10);
  const durationMs = whole('durationMs', options.durationMs ?? 100, 1, 65535);
  const size = width * height * 4;
  const list = Array.from(pictures ?? [], (p, i) => bytesOf(p, i, size));
  if (list.length < 2) throw new TypeError(`avif-sequence: ${list.length} picture${list.length === 1 ? '' : 's'}; a sequence needs at least two (one picture is a still)`);

  const seq = m._seq_create(width, height, quality, speed, durationMs);
  if (!seq) throw new Error(`avif-sequence: ${cString(m, m._seq_last_error())}`);
  const px = m._seq_malloc(size);
  const outSize = m._seq_malloc(4);
  try {
    if (!px || !outSize) throw new Error('avif-sequence: out of memory');
    for (let i = 0; i < list.length; i++) {
      options.signal?.throwIfAborted();
      m.HEAPU8.set(list[i], px); // HEAPU8 is read afresh each time: memory may have grown
      if (!m._seq_add(seq, px)) throw new Error(`avif-sequence: picture ${i}: ${cString(m, m._seq_last_error())}`);
      options.onPicture?.(i + 1, list.length);
    }
    const out = m._seq_finish(seq, outSize);
    if (!out) throw new Error(`avif-sequence: ${cString(m, m._seq_last_error())}`);
    const n = new DataView(m.HEAPU8.buffer).getUint32(outSize, true);
    const file = m.HEAPU8.slice(out, out + n);
    m._seq_free(out);
    return file;
  } finally {
    m._seq_free(px);
    m._seq_free(outSize);
    m._seq_destroy(seq);
  }
}

/**
 * Makes this Worker an encoder. Messages in:
 *   { type: 'init', wasm }                                    -> { type: 'ready', versions }
 *   { type: 'encode', id, pictures, width, height, options }  -> { type: 'progress', id, done, total } per
 *                                                                picture, then { type: 'done', id, avif }
 * A failure answers { type: 'error', id, message }. `pictures` are ArrayBuffers (transfer them);
 * `avif` comes back transferred. Encodes run one at a time, in order. Cancel by terminating the Worker.
 */
export function serveWorker(scope = globalThis) {
  let queue = Promise.resolve();
  scope.addEventListener('message', (e) => {
    const msg = e.data || {};
    queue = queue.then(async () => {
      try {
        if (msg.type === 'init') {
          await init(msg.wasm);
          scope.postMessage({ type: 'ready', versions: await versions() });
        } else if (msg.type === 'encode') {
          const { id, pictures, width, height, options = {} } = msg;
          const avif = await encodeSequence(pictures, width, height, {
            quality: options.quality, speed: options.speed, durationMs: options.durationMs,
            onPicture: (done, total) => scope.postMessage({ type: 'progress', id, done, total })
          });
          scope.postMessage({ type: 'done', id, avif: avif.buffer }, [avif.buffer]);
        } else {
          throw new Error(`avif-sequence: unknown message type ${msg.type}`);
        }
      } catch (err) {
        scope.postMessage({ type: 'error', id: msg.id, message: String(err && err.message || err) });
      }
    });
  });
}
