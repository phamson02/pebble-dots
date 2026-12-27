const {format, checkTranscript} = require('./format');
const {cut, byteLength} = require('./limits');
const colors = require('../colors');

const CHUNK_SIZE = 400;
const SEND_ATTEMPTS = 10;
const RETRY_MS = 300;

const Kind = {QUESTION: 0, REPLY: 1, NEW_REPLY: 2, NEW_QUESTION: 3};
const Status = {IDLE: 0, SENT: 2, TYPING: 3, POLLING: 4, FOLLOWUP: 5};
const History = {SETUP: -2, FAILED: -1, END: 0, MORE: 1};

let transfer = 0;
/** @type {Promise<boolean | void>} */
let outbox = Promise.resolve();

function send(packet, attempts) {
  return new Promise(resolve => {
    Pebble.sendAppMessage(packet, () => resolve(true), () => {
      if (attempts === 1) return resolve(false);
      setTimeout(() => resolve(send(packet, attempts - 1)), RETRY_MS);
    });
  });
}

// The watch has one reassembly buffer. Keep each transfer together.
function enqueue(packets) {
  const deliver = index => send(packets[index], SEND_ATTEMPTS).then(ok => {
    if (!ok || index + 1 === packets.length) return ok;
    return deliver(index + 1);
  });
  outbox = outbox.then(() => deliver(0)).catch(() => false);
  return outbox;
}

function packets(text, kind, extra) {
  const id = ++transfer;
  const result = [];
  while (text.length) {
    const chunk = cut(text, CHUNK_SIZE);
    text = text.slice(chunk.length);
    result.push(Object.assign({
      TRANSFER: id, KIND: kind, INDEX: result.length,
      TEXT: chunk, LAST: text.length ? 0 : 1
    }, extra));
  }
  return result;
}

// Keep a complete emoji in the watch's 16-byte buffer. A very long joined
// sequence falls back to its first symbol rather than a broken UTF-8 string.
function symbol(emoji) {
  return byteLength(emoji) <= 15 ? emoji : Array.from(emoji)[0];
}

function messageParts(message, kind, extra) {
  const parts = packets(format(message), kind, extra);
  if (message.mine) parts[parts.length - 1].REACTION = symbol(message.reaction || '');
  return parts;
}

module.exports = {
  History,
  checkTranscript,
  ready() {
    const isIOS = typeof navigator !== 'undefined' && navigator.userAgent === 'PKJS';
    return enqueue([{READY: 1, IOS: Number(isIOS)}]);
  },
  remove(number) { return enqueue([{REMOVE: number}]); },
  read(turn) { return enqueue([{TURN: turn, READ: 1}]); },
  reaction(number, emoji, turn) {
    const packet = {NUMBER: number, REACTION: symbol(emoji), TURN: turn};
    return {number, turn, reaction: true, send: () => enqueue([packet])};
  },
  clear() { return enqueue([{CLEAR: 1}]); },
  transcript(turn, text) { return enqueue([{TURN: turn, QUESTION: text}]); },
  dot(room) {
    const name = room.name.replace(/[{}\x00-\x1f]/g, ' ').trim();
    return enqueue([{DOT_NAME: cut(name, 63), COLOR: colors(room.color).watch}]);
  },
  history(status) {
    const packet = {MORE: status};
    if (status === History.SETUP) Object.assign(packet, {DOT_NAME: '', COLOR: colors().watch});
    return enqueue([packet]);
  },
  status(turn, {typing, emoji, connected, followup}) {
    let status = connected ? Status.SENT : Status.POLLING;
    if (typing) status = Status.TYPING;
    if (followup) status = typing ? Status.FOLLOWUP : Status.IDLE;
    const packet = {TURN: turn, STATUS: status};
    if (typing && emoji) packet.EMOJI = emoji;
    return enqueue([packet]);
  },
  error(turn, text) { return enqueue([{TURN: turn, ERROR: text}]); },
  older(message, number, after) {
    const kind = message.mine ? Kind.QUESTION : Kind.REPLY;
    return enqueue(messageParts(message, kind, {
      NUMBER: number, AFTER: after, TIME: message.time || 0
    }));
  },
  latest(entry) {
    const {message, turn, number} = entry;
    const kind = message.mine ? Kind.NEW_QUESTION : Kind.NEW_REPLY;
    const parts = messageParts(message, kind, {
      TURN: turn, NUMBER: number, TIME: message.time || 0
    });
    // Only a different, acknowledged version makes this an edit. Select replays the same version.
    function deliver() {
      const last = parts[parts.length - 1];
      if (entry.delivered && entry.sent !== message) last.EDIT = 1;
      else if (entry.after !== undefined) last.AFTER = entry.after;
      return enqueue(parts).then(ok => {
        if (ok) {
          entry.sent = message;
          entry.delivered = true;
        }
        return ok;
      });
    }
    return {number, turn: message.mine ? 0 : turn, send: deliver};
  },
  sound(reading, samples, index, last) {
    return enqueue([{READING: reading, TRANSFER: ++transfer, SOUND: samples, INDEX: index, LAST: last ? 1 : 0}]);
  },
  endReading(reading, failed) { return enqueue([{READING: reading, SPEAK: failed ? 1 : 0}]); }
};
