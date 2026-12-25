#!/usr/bin/env bash
# web/vendor/ffmpeg/<sürüm>/ içindeki ffoku.js + ffoku.wasm'ı üretir.
# Kullanım: scripts/ffmpeg-wasm/derle.sh <ffmpeg kaynağı (n8.0.1)> <boş derleme klasörü> <çıktı klasörü>
# Önce emsdk etkin olmalı (source emsdk_env.sh). Yalnızca LGPL parçalar derlenir
# (--enable-gpl yok); yazma, süzgeç, ağ ve donanım kısımları kapalıdır.
set -euo pipefail
SRC=$(realpath "$1"); mkdir -p "$2" "$3"; B=$(realpath "$2"); OUT=$(realpath "$3")
HERE=$(cd "$(dirname "$0")" && pwd)
CF="-O3 -msimd128 -sUSE_ZLIB=1"
cd "$B"
if [ ! -f ffbuild/config.mak ]; then
  embuilder build zlib
  "$SRC/configure" --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib --nm=emnm \
    --enable-cross-compile --target-os=none --arch=x86_32 --cpu=generic \
    --disable-asm --disable-x86asm --disable-inline-asm --disable-runtime-cpudetect \
    --disable-pthreads --disable-w32threads --disable-os2threads \
    --disable-programs --disable-doc --disable-debug --disable-network --disable-autodetect \
    --disable-avdevice --disable-avfilter \
    --disable-encoders --disable-muxers --disable-protocols --disable-hwaccels --disable-devices \
    --enable-zlib --extra-cflags="$CF" --extra-ldflags="-O3 -sUSE_ZLIB=1"
fi
make -j"$(nproc)"
emcc -O3 -msimd128 -I"$SRC" -I"$B" "$HERE/ffoku.c" \
  libavformat/libavformat.a libavcodec/libavcodec.a libswscale/libswscale.a libswresample/libswresample.a libavutil/libavutil.a \
  -sUSE_ZLIB=1 -sMODULARIZE=1 -sEXPORT_NAME=ffokuModul -sENVIRONMENT=worker -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=2147483648 -sSTACK_SIZE=2097152 -sFILESYSTEM=0 -sMALLOC=emmalloc \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,UTF8ToString,stringToUTF8 -sEXPORTED_FUNCTIONS=_malloc,_free \
  -o "$OUT/ffoku.js"
ls -la "$OUT"
