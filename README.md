# Dots for Pebble

Ask your primary ChatGPT Dot a question from a Pebble Time 2 and read the reply on your wrist. PebbleKit JS runs inside the Pebble phone app while Dots is open. The watch and phone are all you need for everyday use.

<p>
  <img src="screenshots/emery_chat.png" width="200" alt="A question in a green bubble with the Dot's reply below it">
  <img src="screenshots/emery_sent.png" width="200" alt="A new question marked as sent">
  <img src="screenshots/emery_launcher.png" width="200" alt="Dots in the Pebble app menu">
</p>

This is an unofficial Android prototype. It uses private ChatGPT endpoints that can change. The automated tests simulate ChatGPT and the watch connection.

## Install

On your Android phone, download `dots.pbw` from the [latest release](https://github.com/phamson02/pebble-dots/releases/latest) and open it with the Pebble app. You can also [build it yourself](#build-and-test).

## Build and test

Use the Pebble SDK (tested with 4.44), Node.js 22 or newer, and `unzip`. No npm packages are required.

```sh
git clone https://github.com/phamson02/pebble-dots.git
cd pebble-dots
pebble build
node --test test/*.test.js
```

The bundle is named after the checkout folder, here `build/pebble-dots.pbw`. To install from the project directory with a connected Android phone, run `pebble install --adb`. Installing replaces an earlier build with the same app UUID and opens dictation.

## License

Dots is released under the [GNU AGPL v3](LICENSE).

The ChatGPT integration follows the messaging protocol used by [beeper/chatgpt-dots at d8ae68f](https://github.com/beeper/chatgpt-dots/tree/d8ae68f). It uses the same license. Dots is independent of OpenAI and Pebble.
