# Wasm Check 1.0

**[Download Wasm Check for Pebble](https://raw.githubusercontent.com/phamson02/pebble-dots/wasm-check/wasm-check/wasm-check.pbw)** (186 KiB)

This standalone Pebble diagnostic checks whether the connected phone's PebbleKit JS runtime can run the WebAssembly Opus decoder being evaluated for Dots. It has its own app ID, requests no permissions and uses only bundled data. It makes no network requests, plays no sound and needs no account.

## Test on an iPhone

1. Download `wasm-check.pbw` on the paired iPhone. Open the file with the Pebble app. If needed, use the Share menu in Files. Install it, then launch **Wasm Check** on the watch.
2. Keep the iPhone unlocked with Pebble in the foreground for the first test. The result normally appears within seconds. The watch waits up to 12 seconds for the phone.
3. Photograph the result or copy the exact wording and numbers. Include the iOS version, Pebble companion app version and watch model. No logs or account information are needed.
4. Press the middle button to repeat. Optionally lock the phone and repeat once more, labelling the two results separately. Share them manually with the developer. The app sends no report.

## Reading the screen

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

## Build and verification

The prebuilt PBW above is ready to install. Developers can rebuild it from the repository root with Node 22, Python 3, Pebble Tool 5.5.1 and Pebble SDK 4.44.

```sh
cd wasm-check
npm run build
```

The output is `build/wasm-check.pbw`. The project requires no npm packages. Run `npm test` to rebuild and exercise the packaged JavaScript with Linux JavaScriptCoreGTK at `/usr/lib/webkitgtk-6.0/jsc`. The tests run the actual decoder with JIT disabled, disable Wasm in a separate process, simulate failures and check lost replies and retries. The local watch emulator returned code 02. The purpose of the iPhone test is to check the runtime on that phone.

The checked-in [decoder](assets/opus.wasm) uses libopus 1.6.1 and the [C wrapper](decoder/local.c). The [libopus license](assets/LICENSE-libopus) is also inside the PBW. The test data consists of twelve 20 ms packets of synthetic noise and the corresponding native mono PCM at 16 kHz.

### Optional decoder rebuild

To verify the bundled module independently, use Linux with clang and wasm-ld 23.1.7, GNU make, Binaryen 134.0.0 (`wasm-opt` on PATH), the Xiph libopus 1.6.1 release archive and Debian wasi-libc version `0.0~git20241209.574b88d-2`. Run this from the `wasm-check` directory.

```sh
bash decoder/check.sh /path/to/opus-1.6.1.tar.gz /path/to/wasi-libc_0.0~git20241209.574b88d-2_all.deb
```

The script verifies both archive hashes, rebuilds the WebAssembly module in a temporary directory, compares it byte for byte with the bundled module and checks all 3,840 PCM samples against a separate native libopus build.
