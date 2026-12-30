# Dots Opus decoder

Normal Pebble builds use [opus.wasm](../../resources/opus/opus.wasm) and include the [libopus license](../../resources/opus/LICENSE) in the PBW. Only the phone runs the decoder. [decoder.c](decoder.c) configures libopus 1.6.1 for 16 kHz mono PCM with a 4,096-byte input buffer and up to 1,920 samples per packet.

The [Ogg reader](../../src/pkjs/ogg.js) accepts one stream with zero-based timestamps, mono or stereo mapping family 0 and zero output gain. The [phone tests](../../test/iphone-speech.test.js) compare the decoder output with all 3,840 native reference samples and exercise playback through the packaged app.

## Rebuild the decoder

Use Linux with clang and wasm-ld 23.1.7, GNU make, Binaryen 134.0.0 (`wasm-opt` on PATH), the [Xiph libopus 1.6.1 source archive](https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz) and Debian wasi-libc version `0.0~git20241209.574b88d-2`. From the repository root, run

```sh
make -C tools/opus -j2 \
  OPUS=/path/to/opus-1.6.1.tar.gz \
  WASI=/path/to/wasi-libc_0.0~git20241209.574b88d-2_all.deb
```

Make checks both archive hashes, compiles in a temporary directory and writes [resources/opus/opus.wasm](../../resources/opus/opus.wasm). A rebuild with the pinned toolchain should leave the file unchanged.

When upgrading libopus, review the binary and license, then run `npm test` from the repository root. The tests compare the output against [reference samples](../../test/fixtures/opus/pcm16.bin) generated with native libopus 1.6.1.
