const {client} = require('./chatgpt/client');
const session = require('./chatgpt/session');
const html = require('dots-settings');
const ACCESS_KEY = 'pico.accessToken'; // Keep existing installs signed in after the rename.
const SESSION_KEY = 'dots.sessionToken';
const ROOM_KEY = 'dots.room';
const RECENT_KEY = 'dots.recent';

let current = null;
let pending = null;
let reopen = false;
let onChange;

function save(tokens) {
  if (tokens.session) localStorage.setItem(SESSION_KEY, tokens.session);
  localStorage.setItem(ACCESS_KEY, tokens.access);
}

function forget() {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(ROOM_KEY);
  localStorage.removeItem(RECENT_KEY);
}

function savedRoom() { return JSON.parse(localStorage.getItem(ROOM_KEY) || 'null'); }

function saveRoom(room) { localStorage.setItem(ROOM_KEY, JSON.stringify(room)); }

function savedRecent() { return JSON.parse(localStorage.getItem(RECENT_KEY) || 'null'); }

function saveRecent(recent) { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); }

function disconnect() {
  if (pending) pending.close();
  if (current) {
    current.close();
    // The watch keeps the previous account's conversation until Dots exits.
    reopen = true;
  }
  current = pending = null;
  forget();
  onChange(null);
}

function status() {
  return {
    connected: !!current,
    expires: current ? current.expires() : 0,
    reopen,
    note: reopen ? 'Close and reopen Dots on the watch before reconnecting.' : ''
  };
}

function configure(event) {
  const data = event.data || {};
  const respond = event.respond;
  if (data.type === 'disconnect' || (current && current.expired())) disconnect();
  if (data.type === 'disconnect' || data.type === 'status' || current || reopen) return respond(status());
  if (data.type !== 'connect' || !session.validToken(data.access)) {
    return respond({error: 'Invalid setup request'});
  }
  if (pending) return respond({error: 'Already checking your sign-in'});

  const tokens = {access: data.access, session: session.validToken(data.session) ? data.session : ''};
  try {
    pending = client(tokens, renewed => { if (candidate === current) save(renewed); });
  } catch (error) {
    return respond({error: describe(error)});
  }
  const candidate = pending;
  candidate.checkSession().then(candidate.verify).then(() => {
    if (pending !== candidate) return respond(status());
    save(candidate.tokens());
    current = candidate;
    pending = null;
    respond(Object.assign(status(), {note: 'Dot verified. You can close Settings.'}));
    onChange(current);
  }).catch(error => {
    if (pending === candidate) pending = null;
    respond({error: error === session.SETUP ? 'ChatGPT rejected this sign-in' : session.description(error)});
  });
}

function start(sessionChanged) {
  onChange = sessionChanged;
  Pebble.addEventListener('showConfiguration', () => {
    Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  Pebble.addEventListener('configmessage', configure);
  const access = localStorage.getItem(ACCESS_KEY);
  if (access) {
    try {
      current = client({access, session: localStorage.getItem(SESSION_KEY) || ''}, save);
    } catch (_) {
      forget();
    }
  }
  onChange(current);
}

function describe(error) {
  if (error === session.SETUP) return 'Open Dots settings in Pebble';
  if (error === session.EXPIRED) return 'Sign-in expired. Reconnect in Dots settings';
  return session.description(error);
}

module.exports = {start, disconnect, describe, savedRoom, saveRoom, savedRecent, saveRecent};
