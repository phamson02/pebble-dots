const CHUNK_SIZE = 400;
const MAX_REPLY = 3000;
const MAX_HISTORY = 1500;
const SEND_ATTEMPTS = 10;
const RETRY_MS = 300;

const Kind = {QUESTION: 0, REPLY: 1, ANSWER: 2};
const Status = {SENT: 2, TYPING: 3};
const History = {SETUP: -2, FAILED: -1, END: 0, MORE: 1};

let transfer = 0;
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

function packets(text, kind, limit, turn) {
  if (text.length > limit) text = cut(text, limit) + '…\n\n(More in ChatGPT)';
  const id = ++transfer;
  const result = [];
  while (text.length) {
    const chunk = cut(text, CHUNK_SIZE);
    text = text.slice(chunk.length);
    const packet = {
      TRANSFER: id, KIND: kind, INDEX: result.length,
      TEXT: chunk, LAST: text.length ? 0 : 1
    };
    if (kind === Kind.ANSWER) packet.TURN = turn;
    result.push(packet);
  }
  return result;
}

module.exports = {
  History,
  name(text) {
    const name = text.replace(/[{}\x00-\x1f]/g, ' ').trim();
    return enqueue([{DOT_NAME: cut(name, 63)}]);
  },
  history(status) {
    const packet = {MORE: status};
    if (status === History.SETUP) packet.DOT_NAME = '';
    return enqueue([packet]);
  },
  status(turn, typing) { return enqueue([{TURN: turn, STATUS: typing ? Status.TYPING : Status.SENT}]); },
  error(turn, text) { return enqueue([{TURN: turn, ERROR: text}]); },
  older(message, newest) {
    const kind = message.mine ? Kind.QUESTION : Kind.REPLY;
    return enqueue(packets(message.text, kind, newest ? MAX_REPLY : MAX_HISTORY));
  },
  answer(text, turn) { return packets(text, Kind.ANSWER, MAX_REPLY, turn); },
  deliver: enqueue
};
