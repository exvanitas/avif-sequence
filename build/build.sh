#!/usr/bin/env bash
# Builds avif-sequence.wasm and avif-sequence.js from pinned sources, then writes SHA256SUMS.
#
#   EMSDK=/path/to/emsdk build/build.sh
#
# Needs: emsdk (EMSDK_VERSION in versions.env, installed and activated), cmake 3.22 or later, ninja, git,
# python3. Sources and objects go in AVIF_SEQ_WORK (default: .build in the repo, ignored by git).
# The same versions give the same bytes: build it twice and SHA256SUMS doesn't change.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG="$(cd "${HERE}/.." && pwd)"
# shellcheck source=versions.env
source "${HERE}/versions.env"
WORK="${AVIF_SEQ_WORK:-${PKG}/.build}"
SRC="${WORK}/src"
OBJ="${WORK}/obj"
PREFIX="${WORK}/prefix"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"

if ! command -v emcc >/dev/null 2>&1; then
  [[ -n "${EMSDK:-}" && -f "${EMSDK}/emsdk_env.sh" ]] || { echo "emcc not found: set EMSDK to an emsdk folder" >&2; exit 1; }
  # shellcheck disable=SC1091
  source "${EMSDK}/emsdk_env.sh" >/dev/null 2>&1
fi
for tool in emcc emcmake cmake ninja git python3; do
  command -v "${tool}" >/dev/null 2>&1 || { echo "missing tool: ${tool}" >&2; exit 1; }
done
EMCC_VERSION="$(emcc -dumpversion)"
if [[ "${EMCC_VERSION}" != "${EMSDK_VERSION}" ]]; then
  echo "emcc is ${EMCC_VERSION}; versions.env pins ${EMSDK_VERSION}" >&2
  exit 1
fi

# --- sources, each checked against its pinned commit -------------------------------------------------
fetch() { # url dir ref commit
  local url="$1" dir="$2" ref="$3" commit="$4"
  if [[ ! -d "${dir}/.git" ]]; then
    git clone --quiet "${url}" "${dir}"
  fi
  if [[ "$(git -C "${dir}" rev-parse HEAD)" != "${commit}" ]]; then
    git -C "${dir}" fetch --quiet origin "${ref}" || true
    git -C "${dir}" -c advice.detachedHead=false checkout --quiet --force "${commit}"
  fi
  local got
  got="$(git -C "${dir}" rev-parse HEAD)"
  [[ "${got}" == "${commit}" ]] || { echo "${dir} is at ${got}, not ${commit}" >&2; exit 1; }
  [[ -z "$(git -C "${dir}" status --porcelain)" ]] || { echo "${dir} has local changes" >&2; exit 1; }
}
mkdir -p "${SRC}" "${OBJ}" "${PREFIX}/lib" "${PREFIX}/include"
fetch "${LIBAVIF_URL}" "${SRC}/libavif" "refs/tags/${LIBAVIF_TAG}" "${LIBAVIF_COMMIT}"
fetch "${AOM_URL}" "${SRC}/aom" "refs/tags/${AOM_TAG}" "${AOM_COMMIT}"
fetch "${LIBYUV_URL}" "${SRC}/libyuv" "${LIBYUV_COMMIT}" "${LIBYUV_COMMIT}"

# -flto keeps the static libraries as bitcode so the final link can inline across them. aom recovers from
# errors with setjmp/longjmp; SUPPORT_LONGJMP=wasm does that inside the wasm (Chromium 95 and later) instead
# of through JS for every call that might jump. The file-prefix map keeps the work folder's path out.
OPT=(-O3)
FLAGS=("${OPT[@]}" -flto -msimd128 -sSUPPORT_LONGJMP=wasm -fno-exceptions -fno-rtti "-ffile-prefix-map=${WORK}=." -DNDEBUG)
export CFLAGS="${FLAGS[*]}"
export CXXFLAGS="${FLAGS[*]}"
CMAKE_COMMON=(-G Ninja -DCMAKE_BUILD_TYPE=Release "-DCMAKE_C_FLAGS_RELEASE=" "-DCMAKE_CXX_FLAGS_RELEASE=" -DBUILD_SHARED_LIBS=OFF)

# --- libaom: the AV1 encoder only, 8-bit only, no threads, no SIMD intrinsics ----------------------
echo "==> aom ${AOM_TAG}"
rm -rf "${OBJ}/aom"
emcmake cmake -S "${SRC}/aom" -B "${OBJ}/aom" "${CMAKE_COMMON[@]}" \
  -DAOM_TARGET_CPU=generic -DCONFIG_RUNTIME_CPU_DETECT=0 -DCONFIG_MULTITHREAD=0 \
  -DCONFIG_AV1_DECODER=0 -DCONFIG_AV1_ENCODER=1 -DCONFIG_AV1_HIGHBITDEPTH=0 \
  -DCONFIG_WEBM_IO=0 -DCONFIG_LIBYUV=0 -DCONFIG_ACCOUNTING=0 -DCONFIG_INSPECTION=0 -DCONFIG_PIC=1 \
  -DENABLE_DOCS=0 -DENABLE_EXAMPLES=0 -DENABLE_TESTDATA=0 -DENABLE_TESTS=0 -DENABLE_TOOLS=0 >/dev/null
cmake --build "${OBJ}/aom" --target aom --parallel "${JOBS}"
mkdir -p "${PREFIX}/include/aom"
cp "${OBJ}/aom/libaom.a" "${PREFIX}/lib/"
cp "${SRC}/aom/aom/"*.h "${PREFIX}/include/aom/"

# --- libyuv: RGB to YUV, as libavif uses it in Pillow's build --------------------------------------
echo "==> libyuv ${LIBYUV_COMMIT:0:9}"
rm -rf "${OBJ}/libyuv"
emcmake cmake -S "${SRC}/libyuv" -B "${OBJ}/libyuv" "${CMAKE_COMMON[@]}" -DUNIT_TEST=OFF -DJPEG_FOUND=OFF >/dev/null
cmake --build "${OBJ}/libyuv" --target yuv --parallel "${JOBS}"
cp "${OBJ}/libyuv/libyuv.a" "${PREFIX}/lib/"
cp -r "${SRC}/libyuv/include/." "${PREFIX}/include/"

# --- libavif: the writer, with aom and libyuv from above -------------------------------------------
echo "==> libavif ${LIBAVIF_TAG}"
rm -rf "${OBJ}/libavif"
emcmake cmake -S "${SRC}/libavif" -B "${OBJ}/libavif" "${CMAKE_COMMON[@]}" \
  -DAVIF_CODEC_AOM=SYSTEM -DAVIF_CODEC_AOM_ENCODE=ON -DAVIF_CODEC_AOM_DECODE=OFF -DAVIF_CODEC_DAV1D=OFF \
  -DAVIF_LIBYUV=SYSTEM -DAVIF_LIBSHARPYUV=OFF -DAVIF_LIBXML2=OFF -DAVIF_JPEG=OFF -DAVIF_ZLIBPNG=OFF \
  -DAVIF_BUILD_APPS=OFF -DAVIF_BUILD_TESTS=OFF -DAVIF_BUILD_EXAMPLES=OFF \
  "-DCMAKE_PREFIX_PATH=${PREFIX}" "-DCMAKE_FIND_ROOT_PATH=${PREFIX}" \
  -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=BOTH -DCMAKE_FIND_ROOT_PATH_MODE_LIBRARY=BOTH \
  -DCMAKE_FIND_ROOT_PATH_MODE_INCLUDE=BOTH \
  "-DAOM_INCLUDE_DIR=${PREFIX}/include" "-DAOM_LIBRARY=${PREFIX}/lib/libaom.a" \
  "-DLIBYUV_INCLUDE_DIR=${PREFIX}/include" "-DLIBYUV_LIBRARY=${PREFIX}/lib/libyuv.a" >/dev/null
cmake --build "${OBJ}/libavif" --target avif --parallel "${JOBS}"

# --- the module ------------------------------------------------------------------------------------
echo "==> avif-sequence.wasm"
emcc -c "${HERE}/sequence.c" -I"${SRC}/libavif/include" "${FLAGS[@]}" -o "${OBJ}/sequence.o"
# No filesystem, no eval, no fetch: the wrapper hands the glue a compiled module (instantiateWasm).
em++ "${OBJ}/sequence.o" "${OBJ}/libavif/libavif_internal.a" "${PREFIX}/lib/libaom.a" "${PREFIX}/lib/libyuv.a" \
  "${OPT[@]}" -flto -msimd128 -sSUPPORT_LONGJMP=wasm --no-entry \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createAvifSequence -sENVIRONMENT=web,worker \
  -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sSTACK_SIZE=1MB -sMALLOC=emmalloc \
  -sASSERTIONS=0 -sSTACK_OVERFLOW_CHECK=0 -sDYNAMIC_EXECUTION=0 -sERROR_ON_UNDEFINED_SYMBOLS=1 \
  -sTEXTDECODER=1 "-sEXPORTED_RUNTIME_METHODS=['HEAPU8']" "-sINCOMING_MODULE_JS_API=['instantiateWasm']" \
  '-sEXPORTED_FUNCTIONS=["_seq_create","_seq_add","_seq_finish","_seq_destroy","_seq_last_error","_seq_versions","_seq_malloc","_seq_free"]' \
  -o "${OBJ}/glue.mjs"

# Licences of everything linked in, copied from the pinned sources.
EM_ROOT="$(dirname "$(command -v emcc)")"
# compiler-rt (soft-float and 128-bit helpers) is linked; libc++ is not (no C++ symbols in the module).
mkdir -p "${PKG}/third_party"
cp "${SRC}/libavif/LICENSE" "${PKG}/third_party/libavif-LICENSE.txt"
cp "${SRC}/aom/LICENSE" "${PKG}/third_party/aom-LICENSE.txt"
cp "${SRC}/aom/PATENTS" "${PKG}/third_party/aom-PATENTS.txt"
cp "${SRC}/libyuv/LICENSE" "${PKG}/third_party/libyuv-LICENSE.txt"
cp "${SRC}/libyuv/PATENTS" "${PKG}/third_party/libyuv-PATENTS.txt"
cp "${EM_ROOT}/LICENSE" "${PKG}/third_party/emscripten-LICENSE.txt"
cp "${EM_ROOT}/system/lib/libc/musl/COPYRIGHT" "${PKG}/third_party/musl-COPYRIGHT.txt"
cp "${EM_ROOT}/system/lib/compiler-rt/LICENSE.TXT" "${PKG}/third_party/compiler-rt-LICENSE.txt"

python3 "${HERE}/bundle.py" "${OBJ}/glue.mjs" "${OBJ}/glue.wasm" "${PKG}" \
  "emsdk ${EMCC_VERSION}, libavif ${LIBAVIF_TAG} (${LIBAVIF_COMMIT:0:12}), aom ${AOM_TAG} (${AOM_COMMIT:0:12}), libyuv ${LIBYUV_COMMIT:0:12}"
echo "==> done"
(cd "${PKG}" && cat SHA256SUMS)
