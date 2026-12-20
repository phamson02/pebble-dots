const dot = require('./dot');
const html = require('dots-settings');
const KEY = 'pico.accessToken'; // Keep existing installs signed in after the rename.

let current = null;
let pending = null;
let reopen = false;
let onChange;

function disconnect() {
  if (pending) pending.close();
  if (current) {
    current.close();
    // The watch keeps the previous account's conversation until Dots exits.
    reopen = true;
  }
  current = pending = null;
  localStorage.removeItem(KEY);
  onChange(null);
}

function status() {
  return {
    expires: current ? current.expires : 0,
    reopen,
    note: reopen ? 'Close and reopen Dots on the watch before reconnecting.' : ''
  };
}

function configure(event) {
  const data = event.data || {};
  const respond = event.respond;
  if (data.type === 'disconnect' || (current && current.expires <= Date.now())) disconnect();
  if (data.type === 'disconnect' || data.type === 'status' || current || reopen) return respond(status());
  if (data.type !== 'connect' || typeof data.token !== 'string' || data.token.length > 16384) {
    return respond({error: 'Invalid setup request'});
  }
  if (pending) return respond({error: 'Already checking a token'});

  try {
    pending = dot.client(data.token);
  } catch (error) {
    return respond({error: dot.description(error)});
  }
  const candidate = pending;
  candidate.verify().then(() => {
    if (pending !== candidate) return respond(status());
    localStorage.setItem(KEY, data.token);
    current = candidate;
    pending = null;
    respond({expires: current.expires, note: 'Dot verified. You can close Settings.'});
    onChange(current);
  }).catch(error => {
    if (pending === candidate) pending = null;
    respond({error: error === dot.SETUP ? 'Token rejected by ChatGPT' : dot.description(error)});
  });
}

function start(sessionChanged) {
  onChange = sessionChanged;
  Pebble.addEventListener('showConfiguration', () => {
    Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });
  Pebble.addEventListener('configmessage', configure);
  const saved = localStorage.getItem(KEY);
  if (saved) {
    try {
      current = dot.client(saved);
    } catch (_) {
      localStorage.removeItem(KEY);
    }
  }
  onChange(current);
}

module.exports = {start, disconnect};
