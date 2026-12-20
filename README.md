# Dots for Pebble

Ask your primary ChatGPT Dot a question from a Pebble Time 2 and read the reply on your wrist. New messages appear while Dots is open, including ones you send from another device. PebbleKit JS runs inside the Pebble phone app during that time. The watch and phone are all you need for everyday use.

<p>
  <img src="screenshots/emery_weather.png" width="180" alt="The question Umbrella today? answered with a forecast for the morning, afternoon and night">
  <img src="screenshots/emery_choices.png" width="180" alt="Three dinner ideas as suggested responses, with the Dot's eyes below them">
  <img src="screenshots/emery_listening.png" width="180" alt="The chat with the listening bar and Select to send below it">
  <img src="screenshots/emery_launcher.png" width="180" alt="Dots in the Pebble app menu">
</p>

This is an unofficial Android prototype. It uses private ChatGPT endpoints that can change. The automated tests simulate ChatGPT and the watch connection.

## Install

On your Android phone, download `dots.pbw` from the [latest release](https://github.com/phamson02/pebble-dots/releases/latest) and open it with the Pebble app. You can also [build it yourself](#build-and-test). Use PebbleOS 4.44.3 or later and allow Dots to use the watch microphone and connect to `chatgpt.com` in the Pebble app.

## Connect your Dot

Choose a primary Dot in ChatGPT. Open Dots on your watch, then go to **Dots → Settings** in the Pebble app on your phone. Follow the instructions there and tap **Connect to Dot**.

The copied page contains keys that give access to your **whole ChatGPT account**. Keep it private and clear your clipboard after pasting. Dots saves the keys and the four most recent messages on your phone. **Disconnect** removes them. See the [privacy policy](PRIVACY.md) for details.

## Ask a question

Once connected, Dots listens when you open it, with the watch's **Listening** bar below the chat. Speak, then press **Select** or tap the bar to send the recording to ChatGPT for transcription. The phone sends the text straight to your Dot and displays it on the watch. This uses your ChatGPT sign-in.

You can scroll the chat while you talk, and pause as long as you need within the two-minute recording limit. At the limit, Dots sends what it has. **Back** or an interruption discards the recording. Hold **Select** to talk again, even before the answer arrives.

Bouncing dots in a green bubble mean ChatGPT is transcribing your message. A gray bubble with bouncing dots means your Dot is typing, including when it starts a follow-up. An emoji in their place shows what it's working on. A spinning ring beside **Sent** means the live connection is unavailable and Dots is checking for replies periodically.

When you're done recording, tap a reply or press **Select** on it to open its menu. You can choose a suggested response, have the watch read the reply aloud, or adjust the volume.

## Build and test

See the [architecture guide](ARCHITECTURE.md) for the chat protocol, delivery and rendering code.

Use the Pebble SDK (tested with 4.44), Node.js 22 or newer, and `unzip`. No npm packages are required.

```sh
git clone https://github.com/phamson02/pebble-dots.git
cd pebble-dots
pebble build
node --test test/*.test.js
```

The bundle is named after the checkout folder, here `build/pebble-dots.pbw`. To install from the project directory with a connected Android phone, run `pebble install --adb`. Installing replaces an earlier build with the same app UUID and starts listening.

## License

Dots is released under the [GNU AGPL v3](LICENSE).

The ChatGPT integration follows the messaging protocol used by [beeper/chatgpt-dots at d8ae68f](https://github.com/beeper/chatgpt-dots/tree/d8ae68f). It uses the same license. Dots is independent of OpenAI and Pebble.
