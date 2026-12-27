# Privacy policy

Dots for Pebble has no server of its own. Its developer receives no data from it, and it contains no ads or analytics.

**What Dots uses**

- **Your ChatGPT sign-in.** You approve Dots on OpenAI's website with a one-time code. OpenAI shows the request as Codex, and it gives access to more of your account than your Dot. Dots then saves two keys in the Pebble app's storage on your phone: an access token, sent to `chatgpt.com` to use your Dot, and a refresh token, sent to `auth.openai.com` to stay signed in. The code itself is not saved, and the watch never receives the keys.
- **Your Dot.** Dots saves the chat ID and your Dot's member ID, name and color on your phone so the conversation opens faster. The watch also saves the color, and shows the name under Dots in the app menu.
- **Your voice.** Once connected, Dots starts listening when opened. The watch records and sends the audio to Dots in the Pebble app as you speak. The watch holds up to four seconds in memory while it waits for the phone. Dots buffers the rest in memory on your phone. Pressing Select, tapping the bar or reaching the two-minute limit sends the clip to ChatGPT for transcription. Back or an interruption discards the recording. Dots does not save an audio file.
- **Your questions and your Dot's replies.** Dots automatically sends the transcript to your Dot. If you turn on **Watch-friendly answers**, Dots saves that choice on your phone and ends your questions with ⌚. **Teach my Dot** sends your Dot the message shown in Settings, which explains the mark. If you edit it, Dots saves your version on your phone. Messages travel between your watch, your phone and ChatGPT. Dots keeps them in memory while it is open, and saves the last four messages on your phone, so the next opening is faster.
- **Read aloud.** When you choose **Read aloud**, Dots sends the selected reply's text to ChatGPT to generate speech. Your phone streams the audio to the watch speaker.

**Who else is involved**

- OpenAI receives the recordings you submit and your questions under [its privacy policy](https://openai.com/policies/privacy-policy/).
- The Pebble app hosts Dots on your phone and handles the connection to the watch under [its privacy policy](https://repebble.com/privacy).

**Removing your data**

Tap **Disconnect** in Settings to delete your sign-in, your Dot's details, the saved messages and your answer settings from your phone. If OpenAI ends the sign-in instead, the answer settings stay. Close Dots on the watch to clear the open conversation. Messages stay in your ChatGPT account until you delete them there.

Disconnect also asks OpenAI to cancel the sign-in. If your phone is offline, that request may not arrive.

Questions can be asked in the [issue tracker](https://github.com/phamson02/pebble-dots/issues).

Last updated: 22 December 2026
