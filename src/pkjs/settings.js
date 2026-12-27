const {client, requestId} = require('./chatgpt/client');
const session = require('./chatgpt/session');
const device = require('./chatgpt/device');
const colors = require('./colors');
const html = require('dots-settings');
// Sign-ins pasted into 0.2.0 or earlier. They no longer work, so delete them.
const OLD_KEYS = ['pico.accessToken', 'dots.sessionToken'];
const DEVICE_KEY = 'dots.device';
const ROOM_KEY = 'dots.room';
const RECENT_KEY = 'dots.recent';
const FRIENDLY_KEY = 'dots.watchFriendly';
const RULE_KEY = 'dots.watchRule';
const VERIFY_DELAY = 1000;
const MAX_VERIFY_DELAY = 30000;
const DEFAULT_RULE = 'Please save this as a standing instruction. When my message ends with ⌚, ' +
  'I\'m reading on a small watch. Put the answer in the first sentence and keep it under 40 words ' +
  'unless I ask for detail. Use no tables, links or code. If a short list helps, show it as an ' +
  'Intelligent UI list with an emoji, a short title and a short detail for each item. If there\'s ' +
  'a natural next step, offer up to three tappable suggested replies of 1–3 words each, not as ' +
  'plain text. When I pick one of those replies, answer it the same way.';

let current = null;
let pending = null;
let note = '';
let reopen = false;
let teaching = false;
let onChange;

function save(tokens) { localStorage.setItem(DEVICE_KEY, JSON.stringify(tokens)); }

// The answer settings belong to the user, not to a sign-in, so they stay.
function forget() {
  [DEVICE_KEY, ROOM_KEY, RECENT_KEY].concat(OLD_KEYS)
    .forEach(key => localStorage.removeItem(key));
}

function savedRoom() { return JSON.parse(localStorage.getItem(ROOM_KEY) || 'null'); }

function saveRoom(room) { localStorage.setItem(ROOM_KEY, JSON.stringify(room)); }

function savedRecent() { return JSON.parse(localStorage.getItem(RECENT_KEY) || 'null'); }

function saveRecent(recent) { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); }

function watchFriendly() { return localStorage.getItem(FRIENDLY_KEY) === '1'; }

function setWatchFriendly(on) {
  if (on) localStorage.setItem(FRIENDLY_KEY, '1');
  else localStorage.removeItem(FRIENDLY_KEY);
}

function watchRule() { return localStorage.getItem(RULE_KEY) || DEFAULT_RULE; }

// Only a changed rule is saved, so everyone else gets improvements to the default.
function saveRule(rule) {
  if (rule === DEFAULT_RULE) localStorage.removeItem(RULE_KEY);
  else localStorage.setItem(RULE_KEY, rule);
}

function cancel() {
  if (pending) {
    clearTimeout(pending.timer);
    pending.cancel();
    if (pending.candidate) pending.candidate.close();
    pending = null;
  }
  note = '';
}

function disconnect() {
  cancel();
  if (current) {
    current.close();
    // The watch keeps the previous account's conversation until Dots exits.
    reopen = true;
  }
  current = null;
  teaching = false;
  forget();
  onChange(null);
}

function status() {
  const dot = current && savedRoom() || {};
  return {
    connected: !!current,
    name: dot.name || '',
    color: colors(dot.color).page,
    reopen,
    friendly: watchFriendly(),
    teaching,
    rule: watchRule(),
    defaultRule: DEFAULT_RULE,
    pending: !!pending,
    verifying: !!(pending && pending.candidate),
    code: pending && pending.code || '',
    note: reopen ? 'Reopen Dots on your watch to reconnect' : note
  };
}

function fail(attempt, error) {
  if (pending !== attempt) return;
  cancel();
  note = error === session.SETUP ? 'ChatGPT refused this sign-in' : session.description(error);
}

// Only the current sign-in may save its tokens, or end itself when OpenAI rejects it.
function open(tokens) {
  const api = client(tokens, renewed => {
    if (current === api) save(renewed);
  }, () => {
    if (current === api) disconnect();
    else if (pending && pending.candidate === api) fail(pending, session.SETUP);
  });
  return api;
}

function verify(attempt, delay = VERIFY_DELAY) {
  if (pending !== attempt) return;
  const candidate = attempt.candidate;
  candidate.verify().then(() => {
    if (pending !== attempt) return;
    save(candidate.tokens());
    current = candidate;
    pending = null;
    note = '';
    onChange(current);
  }, error => {
    if (pending !== attempt) return;
    note = error === session.SETUP ? 'Could not verify your Dot yet' : session.description(error);
    attempt.timer = setTimeout(() => verify(attempt, Math.min(delay * 2, MAX_VERIFY_DELAY)), delay);
  }).catch(error => fail(attempt, error));
}

function begin() {
  note = '';
  const attempt = pending = device.begin();
  attempt.result.then(tokens => {
    if (pending !== attempt) return;
    attempt.candidate = open(tokens);
    verify(attempt);
  }).catch(error => fail(attempt, error));
}

function teach(text) {
  const rule = String(text || '').trim();
  if (!rule) return;
  saveRule(rule);
  const api = current;
  teaching = true;
  note = '';
  api.verify().then(room => api.ask(room, {id: requestId(), text: rule}))
    .then(() => 'Sent. If your Dot asks, tell it to save the rule', session.description)
    .then(result => {
      if (current !== api) return;
      teaching = false;
      note = result;
    });
}

function configure(event) {
  const {type, value} = event.data || {};
  if (type === 'disconnect') {
    if (current) device.revoke(current.tokens().refresh);
    disconnect();
    setWatchFriendly(false);
    saveRule(DEFAULT_RULE);
  }
  if (type === 'cancel') cancel();
  if (type === 'begin' && !pending && !current && !reopen) begin();
  if (type === 'friendly' && current) setWatchFriendly(value);
  if (type === 'teach' && current && !teaching) teach(value);
  event.respond(status());
}

function start(sessionChanged) {
  onChange = sessionChanged;
  Pebble.addEventListener('showConfiguration', () => {
    Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  Pebble.addEventListener('configmessage', configure);
  try {
    const tokens = localStorage.getItem(DEVICE_KEY);
    if (tokens) current = open(JSON.parse(tokens));
    else forget();
  } catch (_) {
    forget();
  }
  onChange(current);
}

module.exports = {
  start, savedRoom, saveRoom, savedRecent, saveRecent, watchFriendly
};
