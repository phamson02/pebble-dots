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
| Current request, receipt and retry decision | [question.js](src/pkjs/question.js) |
| Message identity, ordering and reconciliation | [timeline.js](src/pkjs/timeline.js) |
| Four-message preview, paging and history recovery | [history.js](src/pkjs/history.js) |
| Recording and playback | [dictation.js](src/pkjs/dictation.js) and [speak.js](src/pkjs/speak.js) |
| Ordered delivery of live messages and replay | [watch/delivery.js](src/pkjs/watch/delivery.js) |
| Watch text encoding and packet transport | [watch/format.js](src/pkjs/watch/format.js) and [watch/bridge.js](src/pkjs/watch/bridge.js) |

A message has an `id`, `mine`, plain `text`, `time` in seconds, `options` and optional `rows`. History arrives newest first. Live updates arrive oldest first. Both use the same parser. Only the watch formatter shortens a message and inserts row and choice separators. Read aloud uses plain text.

With **Watch-friendly answers** on, [client.js](src/pkjs/chatgpt/client.js) ends each question with ⌚, except a picked choice, whose text must match the option. The parser removes the mark from the user's own messages, so the watch never shows it. The default rule sent by **Teach my Dot** is in [settings.js](src/pkjs/settings.js), which stores only an edited one.

## Sign-in

Settings starts a Codex device login. The page shows the one-time code and opens OpenAI in the browser. The phone polls for approval while Dots stays open on the watch, even if the page closes. Closing Dots discards a pending sign-in. Tokens never reach the page or the watch.

An approval can be exchanged only once. The new client then checks the primary Dot, its profile and its room. It repeats a failed check until it passes or the user cancels, doubling the wait up to 30 seconds. Rejected credentials end the sign-in.

Save credentials only after these checks. Write both tokens together, because renewing can replace both. Concurrent requests share one renewal. Requests don't wait for an early renewal, because the current token works until it expires. After a failed early renewal, wait 30 seconds before trying again unless the token expires or a request returns 401. Only a refused renewal ends a sign-in. [session.js](src/pkjs/chatgpt/session.js) tells settings.js which client was refused, even during the first profile check. The answer settings stay for the next sign-in. **Disconnect** deletes both tokens and asks OpenAI to revoke the refresh token, without waiting for an answer. Sign-ins pasted into 0.2.0 or earlier are deleted on opening, and need a new code.

## One question at a time can be retried

The conversation keeps the newest watch question and the turn of the most recently accepted send separately. While question two is sending, a reply can still belong to question one. An older retry cannot take ownership back.

| Phone phase | How it starts | What Select retries |
| --- | --- | --- |
| Sending | A new question or another attempt at a failed send | Nothing while the request is in flight |
| Failed | The send failed without a receipt | The original request with the same ID |
| Waiting | A matching receipt arrived, even after an error | Reading the room from the existing cursor |
| Replayable | A reply or Dot reaction for this turn entered the delivery queue | Local delivery of that response |

A read error leaves the send confirmed. Deleting the replayable reply returns the question to waiting. AppMessage acknowledges packet delivery, but the watch can still run out of memory storing the text. That is why Select can replay an acknowledged answer.

## One timeline per room

The phone gives each server message a stable positive `NUMBER`. The watch shows a local question immediately using the negative value of its `TURN`. A receipt from the send, history or live read links the request ID to a server ID without drawing the question again. Edits keep the original turn. After the watch acknowledges a version, the phone marks later revisions with `EDIT` so the watch never appends them below newer messages. If the answer to the open question got lost on the way, or a failed allocation left the chat empty, a revision or a retry can still fill it. Only confirmed messages enter the four-message preview.

Live reads retain the order of local sends even though they hide the echoes. If the server returns question one, answer one, question two, the phone inserts the answer before question two in the preview and uses `AFTER` on the final chunk to put it there on the watch. The watch keeps waiting for answer two. Without a local send in the page, the phone uses the turn accepted when the read began. For placement, the phone also remembers the newest local question that had finished sending when the read began. A later question can be missing from the response. The phone inserts the older answer before it. A failed send already on screen when the read began stays in place. This is a chronological inference. A new reply after both sends with no parent ID is ambiguous.

An opening page can arrive after the user has already sent a question. For example, the watch shows A B C D, followed by the question and a live answer. A page containing B C D E needs one insertion. The phone sends E with D’s number in `AFTER`. The watch inserts it between D and the question. A missing anchor means prepend. An existing number means update in place.

Only an explicit deletion produces `REMOVE`. Only a verified room switch produces `CLEAR`. `READY` clears the chat as well, because message and transfer numbers start again with the phone's code. History can pause at an interrupted transfer while the current room continues to accept questions.

### Reactions and read receipts

The phone reads the verified Dot member's entry in a question's `reactions` map before filtering out the watch's own text. History carries the emoji on the last chunk. Live changes use `NUMBER` and `REACTION`, with an empty string for removal. Only the first response to the pending question carries a positive `TURN` on a reaction packet. Its number must match `-TURN`. A later replacement or removal changes the display without restarting the wait. A later text reply follows the normal delivery path, so iOS refreshes go on until it arrives or they reach their limit.

Message updates can refer to an ID behind the forward cursor. [follow.js](src/pkjs/follow.js) fetches the original message with `around` and checks its exact ID. A separate queue combines repeated notifications while a request is in flight. Forward reads continue independently. The phone numbers requests when they start so an old result cannot overwrite a newer reaction.

Room notifications prompt a read of the Dot member's `last_read_at`. The phone compares this with the question's server `created_at`, even if the receipt arrives before the POST finishes. A `READ` packet applies to one turn and stays latched while that turn is pending. Typing and polling never change the read receipt.

## Watch

[phone.c](src/c/phone.c) assembles chunks and calls the handlers registered in [main.c](src/c/main.c). [question.c](src/c/question.c) owns the watch turn, retry text, timeouts and iOS refresh timer. It tracks idle, transcribing, sending, waiting and failed. Typing and polling change what the user sees while the phase stays waiting. Starting a follow-up recording preserves the pending question until the user submits the recording.

For live messages, `chat_store_latest` reports whether it added, updated, ignored or could not store the text. A newly stored reply or a Dot reaction to the current question ends its wait. An older edit can fail to fit without failing the new question.

[chat.c](src/c/chat.c) owns the message buffer, selection, history timeout and animation timers. It passes a snapshot of the screen state to [render.c](src/c/render.c). Layout computes the boxes used for drawing and hit testing. Drawing reads those boxes without updating the chat. [card.c](src/c/card.c) measures and paints structured rows and choices, and finds the box of a choice for taps and button presses. [flow.c](src/c/flow.c) fits all of this to the shape of the screen. Its functions take a `Page`: the scroll position where the content was measured, and the one where the screen rests.

[scroll.c](src/c/scroll.c) owns the scroll position of the chat and of the full-text reader. `scroll_rest` is where the screen rests or is heading, and `scroll_top` is what is on screen during an animation. While a finger scrolls a rectangular screen, both are the real position. Use `scroll_rest` to decide things, and `scroll_top` only to find what a finger touched or what to draw.

[chat_nav.h](src/c/chat_nav.h) is how buttons and fingers move through the chat. [nav_scroll.c](src/c/nav_scroll.c) scrolls a rectangular screen, and [nav_pages.c](src/c/nav_pages.c) turns pages on a round one. Only one of them is compiled in, and chat.c doesn't know which.

A round screen rests only on stops. Layout decides them all: the pages of each reply and long question, and the end of the chat with its draft, dots or error. nav_pages.c remembers a stop, not a position. Buttons and swipes step through the stops, and the screen follows a stop that moves. The chat never follows a finger, because text that fits the circle at rest would be cut off anywhere else. The bar beside a reply belongs to the edge of the screen, so it stays there while pages slide. Each message has a `home`, its first stop. Sizes are measured at home, so lines and heights don't change while the chat scrolls. A message that has no place at the next stop slides away as it was at the last one, which `render_remember` notes before each layout. While the screen slides, `flow_row` and `flow_text` fit rows and lines to the circle where they are now, so text wraps again on each frame.

[actions.c](src/c/actions.c) opens the menu for a numbered reply. Actions look up the message by number because new history can shift its position while the menu is open. [theme.c](src/c/theme.c) saves the Dot's color. [colors.js](src/pkjs/colors.js) maps ChatGPT's color names to watch and page colors. [eyes.c](src/c/eyes.c) draws the Dot's eyes and runs their timer. [voice.c](src/c/voice.c) handles the listening bar and recording limit. [recorder.c](src/c/recorder.c) records on the watch from the first frame, holds it until the phone is ready, for up to four seconds or two on Pebble 2 Duo, and sends numbered packets. [dictation.js](src/pkjs/dictation.js) puts them back together. `DICTATE` follows the last packet, so the phone already has the whole recording. [sound.c](src/c/sound.c) buffers and plays audio. The two share one buffer, so sound that arrives during a recording is dropped. Sound travels both ways in the format of [adpcm.c](src/c/adpcm.c) and [adpcm.js](src/pkjs/adpcm.js), which must match.

## Rules worth preserving

- A send keeps its request ID across retries. Check for a matching receipt after a timeout before posting again.
- One audio packet index always describes the same bytes. The watch keeps the packet in the ring buffer until the phone acknowledges it. A failed send releases the outbox but keeps the packet length, since the phone may already have decoded that index. New samples go in the next packet. On `READY`, drain buffered audio immediately. When transcription times out, discard any unsent audio.
- Live updates belong to the room. The opening history or the first sent question only says where to start reading. If the opening failed, a socket signal tries it again.
- `isTemporary` in [http.js](src/pkjs/chatgpt/http.js) says which errors are worth another try. Never compare with an error's text for that.
- A socket notification prompts a room read. Keep the read cursor alive when a second question is sent.
- While waiting without a fresh typing signal, check for replies every two seconds for the first 30 seconds, then back off. Each typing signal starts a fresh five-second timer when the phone receives it. A reply clears the indicator immediately unless a follow-up has already started.
- PebbleKit JS exposes no WebSocket ping. After a send, ten seconds without a Dot signal triggers one reconnect. A new heartbeat restarts the timer. A live reply cancels it. Quiet chats keep their socket.
- The phone's code can restart while Dots stays open, for example when Bluetooth reconnects. `READY` starts a new session: a question from the last one is forgotten, because the phone no longer knows its request ID. Only `question.c` owns the current watch turn. `phone.c` passes on the turn of each packet.
- A room switch retires the previous history loader, follower and delivery queue. Clear the old screen before loading the new room. Never reuse an old choice’s message number.
- A reading that stops early ends through `end` in [speak.js](src/pkjs/speak.js), which tells the watch. The watch also ends a reading that stays silent for 30 seconds, before its first sound or later, because the phone may be gone. It says so on the screen with [notice.c](src/c/notice.c) and tells the phone to stop, and says so again if more sound still comes. The watch numbers each request with `READING`, and the phone repeats the number, so the watch ignores packets of any other reading. The phone can't tell when the watch went silent, since an acknowledgement can come late. If the acknowledgement of the request is lost, the reading fails only if no sound has come.
- Nothing works without the phone. While PebbleOS says that it is gone, the Dot's eyes are shut, the chat says so, and [main.c](src/c/main.c) refuses to listen, retry or read aloud. PebbleOS reports a lost phone only after 25 seconds, so a request can still fail before that.
- A transfer keeps its chunks together because the watch has one reassembly buffer. Advance history only after the watch accepts the page.
- The watch shows the newest messages without gaps. A message, new or edited, makes room only by removing older ones. Make room before measuring, because measuring a card needs memory too.
- After changing anything in the chat, call `chat_layout`. It keeps the message being read in place, so callers never correct the position themselves.
- Place, draw and hit-test a row, a suggested reply or an error with the height it really has where the screen rests, never with a fixed one. On a round screen, only a row taller than a whole page is cut off.
- Only `voice_port` in [voice.c](src/c/voice.c) says which part of the screen the hint and the Listening bar leave free. Layout, paging, visibility and taps all use it.
- Measure a position from the edge or the center of the screen that it belongs to, never as a row of one watch. Keep checks for a shape in the files that differ by shape, such as flow.c, scroll.c and the two navigation files. Only [watch.h](src/c/watch.h) checks for one watch.
- Keep the AppMessage key order in [package.json](package.json) stable. Match status values in [chat_types.h](src/c/chat_types.h) and message kinds in [phone.c](src/c/phone.c) with [watch/bridge.js](src/pkjs/watch/bridge.js).
- Keep big values off the stack in anything that draws or measures. An app has 2 KB of stack on Pebble 2 Duo, and the watch's own text drawing takes about 1.2 KB of it. The flags in [wscript](wscript) also help to keep it shallow.

## Read aloud on the phone

[speak.js](src/pkjs/speak.js) picks the audio path by capability. Android provides both `fetch` and `OfflineAudioContext`, so it can play a reply while it downloads. [PebbleKit JS on iPhone](https://developer.repebble.com/guides/communication/using-pebblekit-js/#network-requests) uses a binary XMLHttpRequest. Each request delivers one complete Ogg Opus file. The phone starts playback with the first file and downloads one passage ahead. Each download uses the same authorization and token renewal as other requests and a 20-second timeout. Stopping a reading aborts its request and prevents a delayed token renewal from starting another download for it.

The first passage ends at a sentence or line break after at least 72 characters. Later passages group at least 180 characters to keep the request count down. Dots keeps the remainder together if a split would leave fewer than 80 characters. A reply without a suitable break stays in one request. Only the final packet of the final passage closes the watch speaker.

[ogg.js](src/pkjs/ogg.js) checks one page at a time and joins packets that cross page boundaries. [opus.js](src/pkjs/opus.js) compiles [libopus](tools/opus/README.md) on first use. Each passage starts a fresh WebAssembly instance and packet cursor. The ADPCM encoder, filter, packet index and playback clock span the entire reading. Initial delay and final padding are removed at 16 kHz. The phone keeps the compressed response and decodes into a reusable buffer, so a long reply never needs a full uncompressed copy.

Both paths feed the same 400 Hz high-pass filter, ADPCM encoder and watch queue. Each packet holds up to 3,800 samples (1,900 bytes). The next packet waits for acknowledgement and a 1.5-second pacing threshold. Tests in [iphone-speech.test.js](test/iphone-speech.test.js) run the packaged decoder and both speaker builds against synthetic audio.

## Testing both sides

[watch.test.js](test/watch.test.js) runs the real code of the watch and the phone together. [pebble.c](test/pebble.c) stands in for PebbleOS, [watch.js](test/watch.js) builds it with src/c for this computer and presses the buttons, and [fixture.js](test/fixture.js) is the phone. Packets and time move only when a test says so, so it can stop with a packet on its way. Memory errors and leaks fail the test. It simulates taps and counts audio bytes. It approximates text sizes and skips the system menus, so check layout and navigation in the emulator. It can't show whether the stack is deep enough. If a test needs a call that does nothing in pebble.c, write it there.

### Measuring launch and replies

Run `DOTS_PROFILE=1 npm test` and install the resulting PBW. Start log capture and launch Dots on the watch. A developer launch can return `MicCaptureStartErrNotForeground`. Leave Dots open for at least two seconds for the startup report. Press Back to cancel recording. For a full reply trace, submit a real question and leave the chat visible until the answer appears. Rebuild with `npm test` and reinstall to turn profiling off.

- `Dots boot` reports milliseconds from watch `main`. The button press and OS startup precede that clock. `mic` marks successful capture startup, `sample` the first audio callback, `frame` the first overlay draw and `chat` the first visible message draw. `ready`, `tx` and `ack` show when the companion became ready and the first audio packet left and was acknowledged. Missing events read `-1`. `result` is the SDK capture result and `heap` is free bytes at report time.
- `Dots timing watch` uses the same clock. Subtract `submit` from `drawn` for the wait a user experiences after pressing Select. `flushed`, `transcript`, `accepted` and `answer` split that wait into stages.
- `Dots timing js` uses phone wall time. Compare timestamps within a device and match turns across devices. Turn zero marks events without a specific question. Look for `notify_reply` or `poll` before `read`, `read_done` and `reply`. The phone can measure when it first sees a reply. It cannot determine when the server first made that reply available.

Each `typing` marker timestamps a heartbeat when the phone receives it. Heartbeats belong to the room and may arrive before `accepted`. For a single question, compare the first heartbeat after `post` with `reply`. Overlapping questions or follow-ups can make attribution ambiguous. A missing heartbeat alone cannot establish that the Dot was asleep.

The timing markers omit audio, chat text, credentials and server IDs. [audio-transfer.test.js](test/audio-transfer.test.js) simulates a late phone, a lost packet, a lost acknowledgement and clip expiry without sending real audio.

### Replaying concurrency tests

`npm test` builds the watch bundle and runs eight seeds each for [network ordering](test/network.test.js), [memory pressure and retries](test/pressure.test.js) and [audio interruptions](test/interruptions.test.js). Each seed picks a repeatable sequence of events. These tests use simulated devices and synthetic messages. They require no phone or account.

After changing app code, rebuild the PBW before running a focused test. For a longer run and a single failing case, use these commands.

```sh
pebble build
DOTS_RUNS=1000 node --test test/network.test.js test/pressure.test.js test/interruptions.test.js
DOTS_SEED=6 node --test test/network.test.js
```

The test name includes the seed. Setting both variables runs a range starting at that seed.

## Adding a watch

1. Add its platform to `targetPlatforms` in [package.json](package.json). A round watch also needs it on the `SELECT_TO_SEND` image, because the watch can't draw text along a curve.
2. Run `pebble build`. It stops until you describe the watch in [watch.h](src/c/watch.h), with its buffer sizes and the firmware's Listening bar or dome. Everything the SDK knows, such as the size and shape of the screen, stays out of that file.
3. Check the free heap that the build prints. The AppMessage buffers take twice `QUESTION_SIZE` of it, and the messages need most of the rest. A watch with 64 KB for an app needs smaller buffers in watch.h, as Pebble 2 Duo has. If you shrink the text buffers, add the watch to [watch/limits.js](src/pkjs/watch/limits.js), so the phone keeps within them.
4. Run the watch in the emulator with the shortest and the longest reply you have, a card with choices, and a question of several lines. Look at both ends of the chat, the text sizes in the watch's settings, and the screen while it listens, counts down and slides away.
5. On a black and white watch, draw text on `theme_color` in `theme_ink`, and never on gray, which is a pattern of dots there.
6. Try recording on a real watch, and reading aloud if it has a speaker. Add the watch to the first line of [README.md](README.md).

A screen about as large as the current ones should need nothing else. A much smaller one also needs a look at the layout distances at the top of [render.c](src/c/render.c). Fix how a row is measured instead of adding a check for one watch. A new shape needs its own version of [flow.c](src/c/flow.c), [scroll.c](src/c/scroll.c) and the navigation.

## Adding an eye mood

A mood is a list of poses, each with a duration, a pupil position and whether the eyes are shut. Name the mood in [eyes.h](src/c/eyes.h), add its poses to [eyes.c](src/c/eyes.c), then choose when to show it in `prv_mood` in [chat.c](src/c/chat.c).

## Changing a message type

Start with a synthetic response in [protocol.test.js](test/protocol.test.js). Normalize it in the ChatGPT parser, then decide how the watch should present it. Add a compiled-bundle test in [ui.test.js](test/ui.test.js) for the displayed text and any actions. Run `npm test` and check layout changes in the Emery and Gabbro emulators.

## Releasing

Bump the version in [package.json](package.json) on `main`, then run [publish.yml](.github/workflows/publish.yml) with the release notes. It builds and tests Dots, uploads it to the Pebble app store, then creates the tag and the GitHub release with the same file. It refuses a version that is already released.
