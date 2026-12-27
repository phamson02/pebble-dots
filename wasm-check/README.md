# Wasm Check 1.1

**[Download Wasm Check for Pebble](https://raw.githubusercontent.com/phamson02/pebble-dots/wasm-check/wasm-check/wasm-check.pbw?v=1.1.0)**

Wasm Check tests whether the paired phone can run the WebAssembly Opus decoder for Dots. On Pebble Time 2 and Pebble 2 Duo, you can also play a five-second voice sample through the watch. It installs separately from Dots, uses no network or account and sends no report. Version 1.1 replaces Wasm Check 1.0.

## Test on an iPhone

1. Download `wasm-check.pbw` on the paired iPhone. Open it with the Pebble app using **Share** in Files if needed. Install it, then launch **Wasm Check** on the watch.
2. Keep the iPhone unlocked with Pebble in the foreground. Allow up to 12 seconds. Photograph the result, including any timings or code.
3. If you see **PASS** and **Audio ready**, press **Select** (the middle button). The watch plays at **100% volume**. Press Select again to stop. You should hear “Hello from Dots. If you can hear this, audio playback is working.”
4. Leave Wasm Check open on the watch. Lock the iPhone, wait 30 seconds, then press **Select** to play again while the phone stays locked.
5. Send the developer the photo, watch model, iOS version and Pebble app version. For each playback, report the final screen text, whether you heard the first and last words, how loud it was and any pauses or distortion.

If playback is unavailable, the decoder result alone is useful. Press **Select** to retry the decoder on a failure or **No speaker**. On a speaker watch with **PASS**, press **Up** while idle to rerun the decoder.

## Reading the screen

**PASS** describes the decoder only. **Stream ended** means the watch finished feeding its speaker and the speaker returned to idle. Only the listener can confirm audible playback. If playback stops early, report the exact message. **No audio reply** means the phone did not deliver the first audio packet within the timeout.

| Result | Meaning |
| --- | --- |
| PASS | The phone ran a small function and decoded 12 Opus packets. Every sample matched the expected PCM within one 16-bit step. |
| NO WASM, 02 | JavaScript ran, but WebAssembly was missing or null. |
| FAILED, 03 / 04 | The basic module could not compile or execute correctly. |
| FAILED, 05 | The embedded test data could not be loaded. |
| FAILED, 06 / 07 | The basic test worked. The Opus module failed compilation or instantiation. |
| FAILED, 08 / 09 | Opus initialization or decoding failed. |
| FAILED, 10 | The sample comparison failed. |
| RETRY, 11 / 12 | No matching reply arrived or the watch could not open AppMessage. This leaves Wasm availability unresolved. |

Init measures unpacking the module, synchronous compilation, instantiation and decoder setup after the small function test. Opus covers packet copies, decoding and verification of 240 ms of mono audio at 16 kHz. Both times are approximate wall-clock milliseconds on the phone. They exclude network, speaker playback, ADPCM and the Bluetooth round trip. A locked test also depends on the companion waking up. Results apply to the tested phone and software versions.

## Screenshots

These emulator screenshots show what to look for on the watch. The **PASS** screens use a simulated phone reply with example timings. **NO WASM** is the emulator’s actual result. Please report what your own watch shows.

| State | Pebble Time 2 | Pebble 2 Duo |
| --- | --- | --- |
| Ready to play | ![Time 2 ready to play](screenshots/time2-ready.png) | ![2 Duo ready to play](screenshots/duo-ready.png) |
| Playing | ![Time 2 playing](screenshots/time2-playing.png) | ![2 Duo playing](screenshots/duo-playing.png) |
| Stream ended | ![Time 2 stream ended](screenshots/time2-end.png) | ![2 Duo stream ended](screenshots/duo-end.png) |
| Stopped with Select | ![Time 2 stopped with select](screenshots/time2-stopped.png) | ![2 Duo stopped with select](screenshots/duo-stopped.png) |
| WebAssembly unavailable | ![Time 2 webassembly unavailable](screenshots/time2-no-wasm.png) | ![2 Duo webassembly unavailable](screenshots/duo-no-wasm.png) |

## Build and verification

The prebuilt PBW above is ready to install. Check out the full branch for the shared Dots ADPCM sources. Build from the repository root with Node 22, Python 3, Pebble Tool 5.5.1 and Pebble SDK 4.44.

```sh
cd wasm-check
npm run build
```

The output is `build/wasm-check.pbw`. The project requires no npm packages. Run `npm test` with a C11 compiler (`cc`) to rebuild and exercise the packaged JavaScript with Linux JavaScriptCoreGTK at `/usr/lib/webkitgtk-6.0/jsc`. The tests run the actual decoder with JIT disabled, disable Wasm in a separate process, simulate failures and check lost replies and retries. The tests also pass the packaged JavaScript's audio through the watch's C receiver and Dots ADPCM decoder with a simulated speaker on both supported platforms. They cover cancellation, partial writes, a lost acknowledgement, a stalled link and replay. The local watch emulator returned code 02. The purpose of the iPhone test is to check the runtime on that phone.

The checked-in [decoder](assets/opus.wasm) uses libopus 1.6.1 and the [C wrapper](decoder/local.c). The [libopus license](assets/LICENSE-libopus) is also inside the PBW. The test data consists of twelve 20 ms packets of synthetic noise and the corresponding native mono PCM at 16 kHz.

The [spoken sample](assets/voice.opus) is AI-generated speech made with Sound. The build strips the Ogg container and preserves the Opus pre-skip. On Select, the phone decodes the sample, filters it and sends 40,000 bytes of ADPCM over AppMessage. The watch reconstructs 80,000 mono samples at 16 kHz. This exercises offline playback without contacting the Dots speech service.

### Optional decoder rebuild

To verify the bundled module independently, use Linux with clang and wasm-ld 23.1.7, GNU make, Binaryen 134.0.0 (`wasm-opt` on PATH), the Xiph libopus 1.6.1 release archive and Debian wasi-libc version `0.0~git20241209.574b88d-2`. Run this from the `wasm-check` directory.

```sh
bash decoder/check.sh /path/to/opus-1.6.1.tar.gz /path/to/wasi-libc_0.0~git20241209.574b88d-2_all.deb
```

The script verifies both archive hashes, rebuilds the WebAssembly module in a temporary directory, compares it byte for byte with the bundled module and checks all 3,840 PCM samples against a separate native libopus build.
