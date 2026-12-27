// Same filter, ADPCM state and packet size as Dots Read aloud.
const adpcm = require('../../../src/pkjs/adpcm');
const SAMPLES = 80000;
const CHUNK = 3800;
const RATE = 16000;
const LOW_CUT = 1 - Math.exp(-2 * Math.PI * 400 / RATE);
let current = null;
let lastId = 0;

function reader(bytes) {
  const assets = require('./assets');
  const module = new WebAssembly.Module(bytes(assets.module));
  const d = new WebAssembly.Instance(module, {env: {cos: Math.cos}}).exports;
  if (d.init() !== 0) throw Error('Opus init');
  const heap = new Uint8Array(d.memory.buffer);
  const input = d.input();
  const output = new Float32Array(d.memory.buffer, d.output(), 320);
  const voice = bytes(assets.voice);
  let pos = 2;
  let offset = output.length;
  let skip = voice[0] | voice[1] << 8;
  const {encode} = adpcm();
  let first = 0, second = 0;

  function sample() {
    while (offset === output.length) {
      const count = voice[pos] | voice[pos + 1] << 8;
      pos += 2;
      if (!count || count > 4096 || pos + count > voice.length) throw Error('Opus packet');
      heap.set(voice.subarray(pos, pos + count), input);
      pos += count;
      if (d.decode(count) !== output.length) throw Error('Opus decode');
      offset = Math.min(skip, output.length);
      skip -= offset;
    }
    const x = output[offset++];
    if (!isFinite(x)) throw Error('PCM');
    first += (x - first) * LOW_CUT;
    const high = x - first;
    second += (high - second) * LOW_CUT;
    return encode((high - second) * 32767);
  }

  return count => {
    const chunk = new Array(count / 2);
    for (let i = 0; i < chunk.length; i++) chunk[i] = sample() << 4 | sample();
    return chunk;
  };
}

function stop(id) {
  if (!current || (id && current.id !== id)) return;
  if (current.timer != null) clearTimeout(current.timer);
  current = null;
}

function start(id, bytes) {
  // Watch retries the request until the first audio arrives. Preserve codec state.
  if (id === lastId) return;
  stop();
  lastId = id;
  const job = current = {id, timer: null};
  let sent = 0, until = 0, read;

  function fail(code) {
    if (current !== job) return;
    stop();
    Pebble.sendAppMessage({PLAY: id, ERROR: code}, () => {}, () => {});
  }

  function next() {
    if (current !== job) return;
    if (sent === SAMPLES) return stop();
    const wait = until - Date.now() - 1500;
    if (wait > 0) {
      job.timer = setTimeout(next, wait);
      return;
    }
    const n = Math.min(CHUNK, SAMPLES - sent);
    let packet;
    try {
      packet = {PLAY: id, INDEX: sent / CHUNK, SOUND: read(n)};
    } catch (e) { return fail(1); }
    sent += n;
    until = Math.max(until, Date.now()) + n * 1000 / RATE;

    // Reuse the same bytes on a lost ACK. The watch drops duplicate indices.
    function send(tries) {
      if (current !== job) return;
      Pebble.sendAppMessage(packet, next, () => {
        if (current !== job) return;
        if (!tries) return fail(2);
        job.timer = setTimeout(() => send(tries - 1), 200);
      });
    }
    send(3);
  }

  try { read = reader(bytes); } catch (e) { return fail(1); }
  next();
}

module.exports = {start, stop};
