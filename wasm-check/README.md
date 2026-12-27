# Wasm Check 1.2

**[Download Wasm Check for Pebble](https://raw.githubusercontent.com/phamson02/pebble-dots/wasm-check/wasm-check/wasm-check.pbw?v=1.2.0)**

Wasm Check tries the WebAssembly (WASM) Opus decoder first. If WASM is missing or fails the test, it tries a plain JavaScript (JS) decoder. On Pebble Time 2 and Pebble 2 Duo, you can play a five-second voice sample with whichever decoder passed. Other watches can still run the decoder check.

This diagnostic updates earlier versions of Wasm Check. It installs separately from Dots, uses no network or account and sends no report.

## Test on an iPhone

1. Download `wasm-check.pbw` on the paired iPhone. Open it with the Pebble app using **Share** in Files if needed. Install it, then launch **Wasm Check** on the watch.
2. Keep the iPhone unlocked with Pebble in the foreground. Allow up to 12 seconds. Photograph the result, including any timings or code.
3. If you see **WASM PASS** or **JS PASS** with **Audio ready**, press **Select** (the middle button). **NO WASM (02)** above **JS PASS** is a successful fallback. The watch plays at **100% volume**. Press Select again to stop. You should hear “Hello from Dots. If you can hear this, audio playback is working.”
4. Leave Wasm Check open on the watch. Lock the iPhone, wait 30 seconds, then press **Select** to play again while the phone stays locked.
5. Send the developer the photo, watch model, iOS version and Pebble app version. For each playback, report the final screen text including the **Clip** time, whether you heard the first and last words, how loud it was and any pauses or distortion.

If playback is unavailable, the decoder result alone is useful. Press **Select** to retry the decoder on a failure or **No speaker**. On a speaker watch with **PASS**, press **Up** while idle to rerun the decoder.

## Reading the screen

**WASM PASS** and **JS PASS** identify the decoder that passed the sample check and will play the clip. Each of the 3,840 decoded samples matched the reference within one 16-bit step. If the watch shows **JS FAILED**, neither decoder passed. The top line shows the original WASM result and the lower code explains the JS failure.

**Stream ended** means the watch finished feeding its speaker and the speaker returned to idle. Only the listener can confirm audible playback. **No audio reply** means the first audio packet did not arrive before the timeout.

| Phone measurement | What it includes |
| --- | --- |
| Init | Setting up the selected decoder, including module unpacking and compilation for WASM. |
| Opus | Copying, decoding and checking 12 packets containing 240 ms of mono audio at 16 kHz. |
| Clip | Replaces Opus when the last audio packet arrives. Sums the time spent decoding, filtering and ADPCM-encoding the five-second voice sample. Excludes setup, pacing and Bluetooth waits. |

Times are approximate elapsed milliseconds on the phone. A locked test also depends on the companion waking up.

| Code | Meaning |
| --- | --- |
| 02 | JavaScript ran and the WebAssembly API was missing or null. |
| 03 / 04 | A small WASM test function could not compile or execute correctly. |
| 05 | The embedded test data could not be loaded. |
| 06 / 07 | WASM compilation or decoder instantiation failed. |
| 08 / 09 | Opus initialization or decoding failed. |
| 10 | The sample comparison failed. |
| RETRY, 11 / 12 | No matching reply arrived or the watch could not open AppMessage. The decoder result is unknown. |

## Screenshots

The emulator has no WASM support. Both watches ran the bundled JS decoder and streamed the sample. The timings below are emulator measurements. Please report what your own watch shows.

| State | Pebble Time 2 | Pebble 2 Duo |
| --- | --- | --- |
| Ready to play | ![Time 2 ready to play](screenshots/time2-ready.png) | ![2 Duo ready to play](screenshots/duo-ready.png) |
| Playing | ![Time 2 playing](screenshots/time2-playing.png) | ![2 Duo playing](screenshots/duo-playing.png) |
| Stream ended | ![Time 2 stream ended](screenshots/time2-end.png) | ![2 Duo stream ended](screenshots/duo-end.png) |
| Stopped with Select | ![Time 2 stopped with select](screenshots/time2-stopped.png) | ![2 Duo stopped with select](screenshots/duo-stopped.png) |

## Build and verification

The prebuilt PBW above is ready to install. Check out the full branch for the shared Dots ADPCM sources. Build from the repository root with Node 22, Python 3, Pebble Tool 5.5.1 and Pebble SDK 4.44.

```sh
cd wasm-check
npm run build
```

The output is `build/wasm-check.pbw`. Building the PBW requires no npm packages. Run `npm test` with a C11 compiler (`cc`) to rebuild and exercise the packaged JavaScript with Linux JavaScriptCoreGTK at `/usr/lib/webkitgtk-6.0/jsc`. The tests run both decoders with JIT disabled, compare all 40,000 ADPCM bytes with WASM enabled, disabled and blocked at compilation, and check lost replies and retries. The tests also pass the packaged JavaScript's audio through the watch's C receiver and Dots ADPCM decoder with a simulated speaker on both supported platforms. They cover cancellation, partial writes, a lost acknowledgement, a stalled link and replay. The local watch emulator returned code 02. The purpose of the iPhone test is to check the runtime on that phone.

The [WASM decoder](assets/opus.wasm) and [JS decoder](assets/opus.js) share libopus 1.6.1 and the [C wrapper](decoder/local.c). The JS decoder is generated at build time by Binaryen and runs without WebAssembly or dynamic source evaluation. The [libopus license](assets/LICENSE-libopus) is also inside the PBW. The test data consists of twelve 20 ms packets of synthetic noise and the corresponding native mono PCM at 16 kHz.

The [spoken sample](assets/voice.opus) is AI-generated speech made with Sound. The build strips the Ogg container and preserves the Opus pre-skip. On Select, the phone decodes the sample, filters it and sends 40,000 bytes of ADPCM over AppMessage. The watch reconstructs 80,000 mono samples at 16 kHz. This exercises offline playback without contacting the Dots speech service.

### Optional decoder rebuild

To verify the bundled module independently, use Linux with clang and wasm-ld 23.1.7, GNU make, Binaryen 134.0.0 (`wasm-opt` on PATH), the Xiph libopus 1.6.1 release archive and Debian wasi-libc version `0.0~git20241209.574b88d-2`. Run this from the `wasm-check` directory.

```sh
bash decoder/check.sh /path/to/opus-1.6.1.tar.gz /path/to/wasi-libc_0.0~git20241209.574b88d-2_all.deb
```

The script verifies both archive hashes, rebuilds the WebAssembly module in a temporary directory, compares it byte for byte with the bundled module and checks all 3,840 PCM samples against a separate native libopus build.

### Verify the JavaScript decoder

From `wasm-check`, run these commands with Node 22. They translate the checked-in WASM module with Binaryen, check the generated stack updates, optimize typed array and math access, and compare the result byte for byte with `assets/opus.js`.

```sh
cd decoder/js
npm ci --ignore-scripts
bash check.sh
```

The JS and WASM decoders each use a fresh instance for every play request. The watch sends its decoder choice with each request so a restarted companion can honor the displayed result. This diagnostic uses only fixed, bundled Opus packets.
