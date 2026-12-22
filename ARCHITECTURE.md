# How a message gets to the watch

Dots runs in two places. PebbleKit JS on the phone talks to ChatGPT and keeps the conversation in sync. C on the watch owns the screen, microphone controls and speaker. The two exchange small AppMessage packets.

The split follows [Beeper’s separation of native messaging and delivery](https://github.com/beeper/chatgpt-dots/blob/d8ae68f10f7d308bf11ef45f010650cc317ce94a/docs/architecture.md). Dots uses the Pebble phone app for delivery and needs no bridge server.

## Phone

Start at [index.js](src/pkjs/index.js) for Pebble events and [conversation.js](src/pkjs/conversation.js) for the lifetime of a chat.

| Concern | Owner |
| --- | --- |
| Sign-in UI, credentials and saved chat storage | [settings.js](src/pkjs/settings.js) |
| One-time codes and token exchanges | [chatgpt/device.js](src/pkjs/chatgpt/device.js) |
| Request timeouts and cancellation | [chatgpt/http.js](src/pkjs/chatgpt/http.js) |
| Authenticated requests and renewal | [chatgpt/session.js](src/pkjs/chatgpt/session.js) |
| Primary Dot verification, room reads and sends, speech requests | [chatgpt/client.js](src/pkjs/chatgpt/client.js) |
| Native messages, attachments and suggested replies | [chatgpt/messages.js](src/pkjs/chatgpt/messages.js) |
| Socket subscription and room filtering | [chatgpt/live.js](src/pkjs/chatgpt/live.js) |
| Polling, edits, typing and follow-ups | [follow.js](src/pkjs/follow.js) |
| Message identity, ordering and reconciliation | [timeline.js](src/pkjs/timeline.js) |
| Four-message preview, paging and history recovery | [history.js](src/pkjs/history.js) |
| Recording and playback | [dictation.js](src/pkjs/dictation.js) and [speak.js](src/pkjs/speak.js) |
| Ordered delivery of live messages and replay | [watch/delivery.js](src/pkjs/watch/delivery.js) |
| Watch text encoding and packet transport | [watch/format.js](src/pkjs/watch/format.js) and [watch/bridge.js](src/pkjs/watch/bridge.js) |

A message has an `id`, `mine`, plain `text`, `time` in seconds, `options` and optional `rows`. History arrives newest first. Live updates arrive oldest first. Both use the same parser. Only the watch formatter inserts row and choice separators. Read aloud uses plain text.

With **Watch-friendly answers** on, [client.js](src/pkjs/chatgpt/client.js) ends each question with ⌚, except a picked choice, whose text must match the option. The parser removes the mark from the user's own messages, so the watch never shows it. The default rule sent by **Teach my Dot** is in [settings.js](src/pkjs/settings.js), which stores only an edited one.

## Sign-in

Settings starts a Codex device login. The page shows the one-time code and opens OpenAI in the browser. The phone polls for approval while Dots stays open on the watch, even if the page closes. Closing Dots discards a pending sign-in. Tokens never reach the page or the watch.

An approval can be exchanged only once. The new client then checks the primary Dot, its profile and its room. It repeats a failed check until it passes or the user cancels, doubling the wait up to 30 seconds. Rejected credentials end the sign-in.

Save credentials only after these checks. Write both tokens together, because renewing can replace both. Concurrent requests share one renewal. **Disconnect** deletes both tokens and asks OpenAI to revoke the refresh token, without waiting for an answer. Sign-ins pasted into 0.2.0 or earlier are deleted on opening, and need a new code.

## One timeline per room

The phone gives each server message a stable positive `NUMBER`. The watch shows a local question immediately using the negative value of its `TURN`. A receipt from the send, history or live read links the request ID to a server ID without drawing the question again. Only confirmed messages enter the four-message preview.

An opening page can arrive after the user has already sent a question. For example, the watch shows A B C D, followed by the question and a live answer. A page containing B C D E needs one insertion. The phone sends E with D’s number in `AFTER`. The watch inserts it between D and the question. A missing anchor means prepend. An existing number means update in place.

Only an explicit deletion produces `REMOVE`. Only a verified room switch produces `CLEAR`. History can pause at an interrupted transfer while the current room continues to accept questions.

## Watch

[phone.c](src/c/phone.c) assembles chunks and calls typed handlers in [main.c](src/c/main.c). The app decides whether an incoming reply belongs to the current turn. A late reply still appears in the chat while a newer question is pending.

[chat.c](src/c/chat.c) owns the message buffer, selection, scrolling and timers. It passes a snapshot of the screen state to [render.c](src/c/render.c). Layout computes the boxes used for drawing and hit testing. Drawing reads those boxes without updating the chat. [card.c](src/c/card.c) measures and paints structured rows and choices, and finds the box of a choice for taps and button presses.

[actions.c](src/c/actions.c) opens the menu for a numbered reply. Actions look up the message by number because new history can shift its position while the menu is open. [theme.c](src/c/theme.c) saves the Dot's color. [colors.js](src/pkjs/colors.js) maps ChatGPT's color names to watch and page colors. [eyes.c](src/c/eyes.c) draws the Dot's eyes and runs their timer. [voice.c](src/c/voice.c) handles the listening bar and recording limit. [recorder.c](src/c/recorder.c) records on the watch from the first frame, holds up to four seconds until the phone is ready, and sends numbered packets. [dictation.js](src/pkjs/dictation.js) puts them back together. `DICTATE` follows the last packet, so the phone already has the whole recording. [sound.c](src/c/sound.c) buffers and plays audio. Sound travels both ways in the format of [adpcm.c](src/c/adpcm.c) and [adpcm.js](src/pkjs/adpcm.js), which must match.

## Rules worth preserving

- A send keeps its request ID across retries. Check for a matching receipt after a timeout before posting again.
- A socket notification prompts a room read. Keep the read cursor alive when a second question is sent.
- While waiting without a fresh typing signal, check for replies every two seconds for the first 30 seconds, then back off. Each typing signal starts a fresh five-second timer when the phone receives it. A reply clears the indicator immediately unless a follow-up has already started.
- PebbleKit JS exposes no WebSocket ping. After a send, ten seconds without a Dot signal triggers one reconnect. A new heartbeat restarts the timer. A live reply cancels it. Quiet chats keep their socket.
- A room switch retires the previous history loader, follower and delivery queue. Clear the old screen before loading the new room. Never reuse an old choice’s message number.
- A transfer keeps its chunks together because the watch has one reassembly buffer. Advance history only after the watch accepts the page.
- Keep the AppMessage key order in [package.json](package.json) stable. Match status values in [chat_types.h](src/c/chat_types.h) and message kinds in [phone.c](src/c/phone.c) with [watch/bridge.js](src/pkjs/watch/bridge.js).

## Adding an eye mood

A mood is a list of poses, each with a duration, a pupil position and whether the eyes are shut. Name the mood in [eyes.h](src/c/eyes.h), add its poses to [eyes.c](src/c/eyes.c), then choose when to show it in `prv_mood` in [chat.c](src/c/chat.c).

## Changing a message type

Start with a synthetic response in [protocol.test.js](test/protocol.test.js). Normalize it in the ChatGPT parser, then decide how the watch should present it. Add a compiled-bundle test in [ui.test.js](test/ui.test.js) for the displayed text and any actions. Run `npm test` and check layout changes in the Emery emulator.
