const {client} = require('./chatgpt/client');
const session = require('./chatgpt/session');
const device = require('./chatgpt/device');
const colors = require('./colors');
const html = require('dots-settings');
const ACCESS_KEY = 'pico.accessToken'; // Keep existing installs signed in after the rename.
const SESSION_KEY = 'dots.sessionToken';
const DEVICE_KEY = 'dots.device';
const ROOM_KEY = 'dots.room';
const RECENT_KEY = 'dots.recent';
const VERIFY_DELAY = 1000;
const MAX_VERIFY_DELAY = 30000;

let current = null;
let pending = null;
let note = '';
let reopen = false;
let onChange;

function save(tokens) {
  if (tokens.refresh) {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(tokens));
    return;
  }
  if (tokens.session) localStorage.setItem(SESSION_KEY, tokens.session);
  localStorage.setItem(ACCESS_KEY, tokens.access);
}

function forget() {
  localStorage.removeItem(DEVICE_KEY);
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(ROOM_KEY);
  localStorage.removeItem(RECENT_KEY);
}

function savedRoom() { return JSON.parse(localStorage.getItem(ROOM_KEY) || 'null'); }

function saveRoom(room) { localStorage.setItem(ROOM_KEY, JSON.stringify(room)); }

function savedRecent() { return JSON.parse(localStorage.getItem(RECENT_KEY) || 'null'); }

function saveRecent(recent) { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); }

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
  forget();
  onChange(null);
}

function status() {
  const dot = current && savedRoom() || {};
  return {
    connected: !!current,
    name: dot.name || '',
    color: colors(dot.color).page,
    expires: current ? current.expires() : 0,
    reopen,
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
    if (error === session.SETUP || error === session.EXPIRED) return fail(attempt, error);
    note = session.description(error);
    attempt.timer = setTimeout(() => verify(attempt, Math.min(delay * 2, MAX_VERIFY_DELAY)), delay);
  }).catch(error => fail(attempt, error));
}

function begin() {
  note = '';
  const attempt = pending = device.begin();
  attempt.result.then(tokens => {
    if (pending !== attempt) return;
    const candidate = attempt.candidate = client(tokens, renewed => {
      if (current === candidate) save(renewed);
    });
    verify(attempt);
  }).catch(error => fail(attempt, error));
}

function configure(event) {
  const type = (event.data || {}).type;
  const {refresh} = current ? current.tokens() : {};
  if (type === 'disconnect' && refresh) device.revoke(refresh);
  if (type === 'disconnect' || (current && current.expired())) disconnect();
  if (type === 'cancel') cancel();
  if (type === 'begin' && !pending && !current && !reopen) begin();
  event.respond(status());
}

function start(sessionChanged) {
  onChange = sessionChanged;
  Pebble.addEventListener('showConfiguration', () => {
    Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  Pebble.addEventListener('configmessage', configure);
  try {
    const deviceTokens = localStorage.getItem(DEVICE_KEY);
    const access = localStorage.getItem(ACCESS_KEY);
    if (deviceTokens) current = client(JSON.parse(deviceTokens), save);
    else if (access) current = client({access, session: localStorage.getItem(SESSION_KEY) || ''}, save);
  } catch (_) {
    forget();
  }
  onChange(current);
}

function describe(error) {
  if (error === session.SETUP) return 'Open Dots settings in Pebble';
  if (error === session.EXPIRED) return 'Sign-in expired. Reconnect in Dots settings';
  return session.description(error);
}

module.exports = {start, disconnect, describe, savedRoom, saveRoom, savedRecent, saveRecent};
