const mark = require('./profile');
mark('startup');
const {SETUP, description} = require('./chatgpt/session');
const conversation = require('./conversation');
const settings = require('./settings');
const watch = require('./watch/bridge');
const speak = require('./speak');
const dictation = require('./dictation');

let api = null;
let chat = null;
let recordingTurn = 0;

function changeSession(client) {
  if (chat) chat.stop();
  chat = null;
  dictation.reset();
  recordingTurn = 0;
  api = client;
  if (!api) return watch.history(watch.History.SETUP);
  watch.ready();
  chat = conversation(api, speak.stop);
}

function transcribe(turn) {
  if (turn <= recordingTurn) return;
  recordingTurn = turn;
  const client = api;
  mark('dictate', turn);
  dictation.take().then(audio => {
    mark('transcribe', turn);
    return client.transcribe(audio);
  }).then(watch.checkTranscript).then(text => {
    if (api !== client || recordingTurn !== turn) return;
    mark('transcribed', turn);
    watch.transcript(turn, text);
    chat.ask(turn, text);
  }).catch(error => {
    if (api !== client || recordingTurn !== turn) return;
    watch.error(turn, description(error));
  });
}

Pebble.addEventListener('ready', () => {
  mark('ready');
  settings.start(changeSession);
});
Pebble.addEventListener('appmessage', event => {
  const data = event.payload;
  if (!chat) {
    if (data.OLDER) watch.history(watch.History.SETUP);
    if (data.QUESTION || data.DICTATE) watch.error(data.TURN, SETUP);
    return;
  }
  if (data.SOUND) {
    if (data.INDEX === 0) {
      mark('audio');
      speak.stop();
    }
    dictation.add(data.INDEX, data.SOUND);
  }
  if (data.DICTATE) transcribe(data.TURN);
  if (data.OLDER) chat.older();
  if (data.REFRESH) chat.refresh(data.REFRESH);
  if (data.QUESTION) {
    speak.stop();
    chat.ask(data.TURN, data.QUESTION, data.NUMBER);
  }
  if (data.SPEAK === 0) speak.stop();
  const message = chat.lookup(data.SPEAK);
  if (message) speak.start(api, message.text, data.READING);
});
