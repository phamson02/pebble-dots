#!/usr/bin/env bash
# Recreate the plain JS decoder from the same pinned libopus build as the Wasm test.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -r -- "$work"' EXIT
export BINARYEN_CORES=2
node_modules/.bin/wasm2js --enable-bulk-memory --enable-nontrapping-float-to-int \
  --enable-sign-ext --enable-mutable-globals --emscripten -O3 \
  ../../assets/opus.wasm -o "$work/matched.js"
here=$PWD
(
  cd "$work"
  node "$here/guard.cjs"
  node "$here/tune.cjs" checked
)
cmp "$work/checked.min.js" ../../assets/opus.js
