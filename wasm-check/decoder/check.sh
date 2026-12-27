#!/usr/bin/env bash
# Optional independent rebuild. The PBW build uses the checked-in decoder.
set -euo pipefail
cd "$(dirname "$0")/.."
opus=$(realpath "${1:?Provide opus-1.6.1.tar.gz}")
wasi=$(realpath "${2:?Provide the wasi-libc .deb}")
echo "6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1  $opus" | sha256sum -c -
echo "b7716260051d289248b7667f81fa2792c125d888ff51da3fa09c6272cc0bd11d  $wasi" | sha256sum -c -
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
cp decoder/{Makefile,local.c} "$work/"
(
  cd "$work"
  mkdir sys
  ar p "$wasi" data.tar.xz | tar xJ -C sys
  tar xf "$opus"
  make -j2 VAR=matched OPT=-Oz EXTRA="-mnontrapping-fptoint -msign-ext -DFLOAT_APPROX"
  BINARYEN_CORES=2 wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int \
    --enable-sign-ext --enable-mutable-globals matched.wasm -o opus.wasm
  cd opus-1.6.1
  CC=clang CFLAGS='-O2 -fno-fast-math -ffp-contract=off' ./configure --disable-asm \
    --disable-rtcd --disable-intrinsics --disable-doc --disable-extra-programs --enable-shared --disable-static
  make -j2
)
cmp assets/opus.wasm "$work/opus.wasm"
python fixture.py "$work/opus-1.6.1/.libs/libopus.so"
