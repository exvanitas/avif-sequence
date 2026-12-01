export type WasmSource = BufferSource | WebAssembly.Module | Response | URL | string;

/** Loads the encoder once; later calls share the first call's promise. Check the bytes' SHA-256 first. */
export function init(source?: WasmSource | Promise<WasmSource>): Promise<void>;

/** The encoder's own versions, e.g. "libavif 1.4.2, aom [enc]:3.14.1". */
export function versions(): Promise<string>;

export interface EncodeOptions {
  /** 0 to 100, libavif's scale (the number Pillow takes). Default 75. */
  quality?: number;
  /** 0 (slowest, smallest) to 10. Default 4. */
  speed?: number;
  /** How long each picture shows, written into the file. Default 100. */
  durationMs?: number;
  /** Called after each picture is encoded. */
  onPicture?: (done: number, total: number) => void;
  /** Checked between pictures. To stop at once, terminate the Worker. */
  signal?: AbortSignal;
}

/** One animated AVIF (avis): a colour track and a monochrome alpha track, 8-bit 4:2:0, frame 0 the only
    keyframe. Each picture is straight RGBA, width x height x 4 bytes; at least two pictures. */
export function encodeSequence(
  pictures: ArrayLike<ArrayBuffer | Uint8Array | Uint8ClampedArray>,
  width: number,
  height: number,
  options?: EncodeOptions
): Promise<Uint8Array>;

/** Makes this Worker an encoder; see README.md for its messages. */
export function serveWorker(scope?: { addEventListener: Function; postMessage: Function }): void;
