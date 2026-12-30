# Dots for Pebble

Talk to your ChatGPT Dot from a Pebble Time 2, Pebble Round 2 or Pebble 2 Duo and read the reply on your wrist. Dots runs on your watch and phone, with no extra server.

**Pebble Time 2**

<p>
  <img src="screenshots/emery_weather.png" width="180" alt="Pebble Time 2: the question Umbrella today? answered with a forecast for the morning, afternoon and night">
  <img src="screenshots/emery_choices.png" width="180" alt="Pebble Time 2: three dinner ideas as suggested replies, with Lemon pasta selected">
  <img src="screenshots/emery_listening.png" width="180" alt="Pebble Time 2: the chat while listening, with Select to send at the bottom">
  <img src="screenshots/emery_launcher.png" width="180" alt="Pebble Time 2: Dots in the Pebble app menu">
</p>

**Pebble Round 2**

<p>
  <img src="screenshots/gabbro_weather.png" width="180" alt="Pebble Round 2: the question Umbrella today? answered with a forecast for the morning, afternoon and night">
  <img src="screenshots/gabbro_choices.png" width="180" alt="Pebble Round 2: three dinner ideas as suggested replies, with Lemon pasta selected">
  <img src="screenshots/gabbro_listening.png" width="180" alt="Pebble Round 2: the chat while listening, with Select to send at the bottom">
  <img src="screenshots/gabbro_launcher.png" width="180" alt="Pebble Round 2: Dots in the Pebble app menu">
</p>

**Pebble 2 Duo**

<p>
  <img src="screenshots/flint_weather.png" width="180" alt="Pebble 2 Duo: the question Umbrella today? answered with a forecast for the morning, afternoon and night">
  <img src="screenshots/flint_choices.png" width="180" alt="Pebble 2 Duo: three dinner ideas as suggested replies, with Lemon pasta selected">
  <img src="screenshots/flint_listening.png" width="180" alt="Pebble 2 Duo: the chat while listening, with Select to send at the bottom">
  <img src="screenshots/flint_launcher.png" width="180" alt="Pebble 2 Duo: Dots in the Pebble app menu">
</p>

Dots is unofficial and uses private ChatGPT endpoints that can change.

## Install

1. Get Dots from the [Pebble app store](https://apps.repebble.com/7adec8a7b59b4951a7ff5687), or open `dots.pbw` from the [latest release](https://github.com/phamson02/pebble-dots/releases/latest) with the Pebble app. It needs PebbleOS 4.44.3 or later.
2. Set up a Dot in ChatGPT.
3. Open Dots on your watch and keep it open. In the Pebble app, go to **Dots → Settings** and tap **Get sign-in code**.
4. Tap **Copy and open browser**, paste the code and approve. OpenAI shows the request as Codex, and it covers more than your Dot. If OpenAI asks, turn on device code login in ChatGPT's Security settings.

The [privacy policy](PRIVACY.md) explains what Dots stores and sends.

## Use

Dots listens as soon as you open it. Press **Select** to send, or **Back** to read the chat instead. Hold **Select** to talk again. Press **Select** on a reply to hear it read aloud. Pebble Round 2 has no speaker, so there **Select** opens a shortened reply in full. Tap a suggested response to send it, or move to it with **Down** and press **Select**. Dots takes its color from your Dot.

On iPhone, Read aloud can start a long reply after the first passage downloads. Dots fetches the next passage while you listen. A slow connection may cause a pause between passages. On Android, playback can begin while the recording downloads.

**Sent** means ChatGPT accepted your message. **Read** appears when your Dot's read receipt covers it. Typing dots can come and go independently. If your Dot responds with a reaction, the emoji appears under your message, like a reply, and the watch buzzes. A text reply can still follow.

For shorter answers, turn on **Watch-friendly answers** in Settings and tap **Teach my Dot** once. You can read and edit the message it sends first. Your questions then end with ⌚, which tells your Dot to answer for a small screen.

## Build

You need the Pebble SDK (tested with 4.44), Node.js 22 or newer, `unzip`, and GCC or Clang on Linux for the tests of the watch code.

```sh
git clone https://github.com/phamson02/pebble-dots.git
cd pebble-dots
pebble build
node --test test/*.test.js
```

Before you open a pull request, run `npm --prefix tools ci` once, then `npm run lint`. After changing C code, run `npm run format`, which needs `clang-format` 23.

The [architecture guide](ARCHITECTURE.md) explains how the code fits together.

## License

Dots is released under the [GNU AGPL v3](LICENSE). The bundled WebAssembly decoder uses [libopus 1.6.1](resources/opus/LICENSE). [Decoder build instructions](tools/opus/README.md) explain how to reproduce it.

The ChatGPT integration follows the messaging protocol used by [beeper/chatgpt-dots at d8ae68f](https://github.com/beeper/chatgpt-dots/tree/d8ae68f). It uses the same license. Dots is independent of OpenAI and Pebble.
