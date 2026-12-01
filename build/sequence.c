// An animated AVIF (avis) encoder for wasm: libavif plus libaom, one picture at a time.
//
// It makes the same file as Pillow 12.3's AVIF writer on one thread with these settings
// (8-bit, 4:2:0, full range, BT.601 matrix, BT.709 primaries, sRGB transfer, no ICC/Exif/XMP, auto
// tiling, timescale 1000, every picture shown durationMs). The colour goes in one track and the alpha in
// a second, monochrome one; frame 0 is the only keyframe. Single-threaded.
//
// Use: seq_create, then seq_add once per picture (straight, not premultiplied, RGBA), then seq_finish,
// then seq_destroy. A failed call returns 0 or NULL and seq_last_error() says why.
//
// MIT. Based on src/c/encode.c of @phenomen/libavif-wasm (MIT, Copyright (c) 2026 Alex).

#include <avif/avif.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

typedef struct {
    avifEncoder *encoder;
    avifImage *first;  // the first picture's image; its settings are copied to every later picture
    uint32_t width, height, count;
    uint64_t duration;
} Seq;

static char g_error[256];

static void set_error(const char *msg) {
    strncpy(g_error, msg ? msg : "unknown error", sizeof(g_error) - 1);
    g_error[sizeof(g_error) - 1] = '\0';
}

static void set_result_error(const char *what, avifResult result, const avifDiagnostics *diag) {
    if (diag && diag->error[0]) {
        snprintf(g_error, sizeof(g_error), "%s: %s: %s", what, avifResultToString(result), diag->error);
    } else {
        snprintf(g_error, sizeof(g_error), "%s: %s", what, avifResultToString(result));
    }
}

EMSCRIPTEN_KEEPALIVE const char *seq_last_error(void) { return g_error; }
EMSCRIPTEN_KEEPALIVE void *seq_malloc(size_t n) { return malloc(n); }
EMSCRIPTEN_KEEPALIVE void seq_free(void *p) { free(p); }

// The libavif and libaom versions, e.g. "libavif 1.4.2, aom 3.14.1".
EMSCRIPTEN_KEEPALIVE const char *seq_versions(void) {
    static char buf[320];
    char codecs[256];
    avifCodecVersions(codecs);
    snprintf(buf, sizeof(buf), "libavif %s, %s", avifVersion(), codecs);
    return buf;
}

static void apply_settings(avifImage *image, uint32_t width, uint32_t height) {
    image->width = width;
    image->height = height;
    image->depth = 8;
    image->yuvFormat = AVIF_PIXEL_FORMAT_YUV420;
    image->yuvRange = AVIF_RANGE_FULL;
    image->alphaPremultiplied = AVIF_FALSE;
    image->colorPrimaries = AVIF_COLOR_PRIMARIES_BT709;
    image->transferCharacteristics = AVIF_TRANSFER_CHARACTERISTICS_SRGB;
    image->matrixCoefficients = AVIF_MATRIX_COEFFICIENTS_BT601;
}

// quality 0 to 100 (libavif's scale, the same number Pillow takes), speed 0 to 10, durationMs per picture.
EMSCRIPTEN_KEEPALIVE Seq *seq_create(int width, int height, int quality, int speed, int durationMs) {
    g_error[0] = '\0';
    if (width <= 0 || height <= 0 || width > 16384 || height > 16384) {
        set_error("width and height must be 1 to 16384");
        return NULL;
    }
    if (quality < 0 || quality > 100 || speed < 0 || speed > 10 || durationMs < 1) {
        set_error("quality must be 0 to 100, speed 0 to 10, durationMs at least 1");
        return NULL;
    }
    Seq *s = (Seq *)calloc(1, sizeof(Seq));
    if (!s) {
        set_error("out of memory");
        return NULL;
    }
    s->first = avifImageCreateEmpty();
    s->encoder = avifEncoderCreate();
    if (!s->first || !s->encoder) {
        set_error("out of memory");
        if (s->first) avifImageDestroy(s->first);
        if (s->encoder) avifEncoderDestroy(s->encoder);
        free(s);
        return NULL;
    }
    apply_settings(s->first, (uint32_t)width, (uint32_t)height);
    s->encoder->maxThreads = 1;
    s->encoder->quality = quality;  // qualityAlpha stays at its default, which follows quality
    s->encoder->speed = speed;
    s->encoder->timescale = 1000;
    s->encoder->autoTiling = AVIF_TRUE;
    // A fixed time in the movie headers (libavif writes "now" for 0), so the same pictures always give the
    // same bytes. Pillow writes the time of encoding there; nothing else differs.
    s->encoder->creationTime = 1;
    s->encoder->modificationTime = 1;
    s->width = (uint32_t)width;
    s->height = (uint32_t)height;
    s->duration = (uint64_t)durationMs;
    return s;
}

// rgba: width * height * 4 bytes. Returns 1 when the picture was added, 0 on failure.
EMSCRIPTEN_KEEPALIVE int seq_add(Seq *s, const uint8_t *rgba) {
    g_error[0] = '\0';
    if (!s || !rgba) {
        set_error("no sequence or no pixels");
        return 0;
    }
    avifImage *frame = s->first;
    if (s->count > 0) {
        frame = avifImageCreateEmpty();
        if (!frame) {
            set_error("out of memory");
            return 0;
        }
        apply_settings(frame, s->width, s->height);
    }

    avifRGBImage rgb;
    avifRGBImageSetDefaults(&rgb, frame);
    rgb.format = AVIF_RGB_FORMAT_RGBA;
    rgb.pixels = (uint8_t *)rgba;
    rgb.rowBytes = s->width * 4u;

    avifResult result = avifImageRGBToYUV(frame, &rgb);
    if (result != AVIF_RESULT_OK) {
        set_result_error("conversion to YUV failed", result, NULL);
    } else {
        result = avifEncoderAddImage(s->encoder, frame, s->duration, AVIF_ADD_IMAGE_FLAG_NONE);
        if (result != AVIF_RESULT_OK) set_result_error("encoding failed", result, &s->encoder->diag);
    }
    if (s->count > 0) avifImageDestroy(frame);
    if (result != AVIF_RESULT_OK) return 0;
    s->count++;
    return 1;
}

// Returns the file (free it with seq_free) and writes its length to *outSize; NULL on failure.
EMSCRIPTEN_KEEPALIVE uint8_t *seq_finish(Seq *s, uint32_t *outSize) {
    g_error[0] = '\0';
    if (outSize) *outSize = 0;
    if (!s || s->count == 0) {
        set_error("no pictures added");
        return NULL;
    }
    avifRWData out = AVIF_DATA_EMPTY;
    avifResult result = avifEncoderFinish(s->encoder, &out);
    if (result != AVIF_RESULT_OK) {
        set_result_error("finishing failed", result, &s->encoder->diag);
        avifRWDataFree(&out);
        return NULL;
    }
    if (outSize) *outSize = (uint32_t)out.size;
    return out.data;  // libavif allocates with malloc, so seq_free releases it
}

EMSCRIPTEN_KEEPALIVE void seq_destroy(Seq *s) {
    if (!s) return;
    avifEncoderDestroy(s->encoder);
    avifImageDestroy(s->first);
    free(s);
}
