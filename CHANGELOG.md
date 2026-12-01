# Changelog

## 0.1.0 (2026-12-01)

First release.

- `encodeSequence(pictures, width, height, options)`: two or more straight-RGBA pictures in, one animated
  AVIF (`avis`) out, with a colour track and a monochrome alpha track, 8-bit 4:2:0, frame 0 the only
  keyframe. Options: `quality` (default 75), `speed` (default 6), `durationMs`, `onPicture`, `signal`.
- `worker.js`: a module Worker that encodes, with progress after each picture.
- libavif 1.4.2, libaom 3.14.1 and libyuv built with Emscripten 6.0.12 from pinned commits. The output
  is the same bytes Pillow 12.3 writes on one thread, apart from the movie header times.
- SHA256SUMS for every shipped file.
