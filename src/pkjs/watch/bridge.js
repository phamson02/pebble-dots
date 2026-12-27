const {format, checkTranscript} = require('./format');
const {limits, byteLength, cutBytes} = require('./limits');
const colors = require('../colors');

const CHUNK_SIZE = 400;
const MAX_REPLY = 3000;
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

function cut(text, length) {
  if (text.length <= length) return text;
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
}

function packets(text, kind, extra) {
  const size = limits().reply;
  if (text.length > MAX_REPLY || byteLength(text) > size) {
    text = cutBytes(cut(text, MAX_REPLY), size) + '…\n\n(More in ChatGPT)';
  }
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

module.exports = {
  History,
  checkTranscript,
  ready() {
    const isIOS = typeof navigator !== 'undefined' && navigator.userAgent === 'PKJS';
    return enqueue([{READY: 1, IOS: Number(isIOS)}]);
  },
  remove(number) { return enqueue([{REMOVE: number}]); },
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
    return enqueue(packets(format(message), kind, {
      NUMBER: number, AFTER: after, TIME: message.time || 0
    }));
  },
  latest(message, turn, number) {
    const kind = message.mine ? Kind.NEW_QUESTION : Kind.NEW_REPLY;
    const parts = packets(format(message), kind, {
      TURN: turn, NUMBER: number, TIME: message.time || 0
    });
    return {number, turn: message.mine ? 0 : turn, send: () => enqueue(parts)};
  },
  sound(samples, index, last) {
    return enqueue([{SOUND: samples, INDEX: index, LAST: last ? 1 : 0}]);
  }
};
