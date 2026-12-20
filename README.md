# Dots for Pebble

Talk to your ChatGPT Dot from a Pebble Time 2 and read the reply on your wrist. Dots runs on your watch and Android phone, with no extra server.

<p>
  <img src="screenshots/emery_weather.png" width="180" alt="The question Umbrella today? answered with a forecast for the morning, afternoon and night">
  <img src="screenshots/emery_choices.png" width="180" alt="Three dinner ideas as suggested responses, with the Dot's eyes below them">
  <img src="screenshots/emery_listening.png" width="180" alt="The chat with the listening bar and Select to send below it">
  <img src="screenshots/emery_launcher.png" width="180" alt="Dots in the Pebble app menu">
</p>

Dots is unofficial and uses private ChatGPT endpoints that can change.

## Install

1. Get Dots from the [Pebble app store](https://apps.repebble.com/7adec8a7b59b4951a7ff5687), or open `dots.pbw` from the [latest release](https://github.com/phamson02/pebble-dots/releases/latest) with the Pebble app. It needs PebbleOS 4.44.3 or later.
2. Choose a primary Dot in ChatGPT.
3. Open Dots on your watch, then go to **Dots → Settings** in the Pebble app and follow the steps there.

The [privacy policy](PRIVACY.md) explains what Dots stores and sends.

## Use

Dots listens as soon as you open it. Press **Select** to send, or **Back** to read the chat instead. Hold **Select** to talk again. Press **Select** on a reply to hear it read aloud or pick a suggested response.

## Build

You need the Pebble SDK (tested with 4.44), Node.js 22 or newer, and `unzip`.

```sh
git clone https://github.com/phamson02/pebble-dots.git
cd pebble-dots
pebble build
node --test test/*.test.js
```

The [architecture guide](ARCHITECTURE.md) explains how the code fits together.

## License

Dots is released under the [GNU AGPL v3](LICENSE).

The ChatGPT integration follows the messaging protocol used by [beeper/chatgpt-dots at d8ae68f](https://github.com/beeper/chatgpt-dots/tree/d8ae68f). It uses the same license. Dots is independent of OpenAI and Pebble.
