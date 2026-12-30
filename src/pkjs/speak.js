const watch = require('./watch/bridge');
const adpcm = require('./adpcm');

const RATE = 16000;
const LOW_CUT = 1 - Math.exp(-2 * Math.PI * 400 / RATE);
const CHUNK_SAMPLES = 3800;
const AHEAD_MS = 1500;
const UNSETTLED = RATE / 10;
const EXPIRY_MS = 20000;

/** @type {{id: number, cancelled: boolean, abort: (() => void) | null} | null} */
let current = null;

function decode(parts, size) {
  const file = new Uint8Array(size);
  let at = 0;
  parts.forEach(part => {
    file.set(part, at);
    at += part.length;
  });
  return new OfflineAudioContext(1, 1, RATE).decodeAudioData(file.buffer)
    .then(audio => audio.getChannelData(0));
}

// Packs two samples into each byte; sound.c unpacks them.
function encoder() {
  const lows = [0, 0];
  const {encode} = adpcm();

  // The watch's small speaker can't play sound much below 400 Hz.
  function removeLows(sample) {
    return lows.reduce((rest, low, i) => {
      lows[i] = low + (rest - low) * LOW_CUT;
      return rest - lows[i];
    }, sample);
  }

  function pack(sample) { return encode(removeLows(sample) * 32767); }

  return samples => {
    const bytes = [];
    for (let i = 0; i < samples.length; i += 2) {
      bytes.push(pack(samples[i]) << 4 | pack(samples[i + 1] || 0));
    }
    return bytes;
  };
}

// The watch plays until it hears the last piece, or that the reading has ended early.
function end(failed) {
  if (!current) return;
  const reading = current;
  current = null;
  reading.cancelled = true;
  watch.endReading(reading.id, failed);
  if (reading.abort) reading.abort();
}

function stop() { end(false); }

// Android can start playing before the whole file has arrived. Keep the last
// 100 ms until the next decode, since Web Audio may change the tail.
function stream(api, text, reading, fail) {
  const parts = [];
  let size = 0;
  let complete = false;
  let decoding = false;
  let decodedSize = 0;
  /** @type {number[] | Float32Array} */
  let samples = [];
  let whole = false;
  let sent = 0;

  function decodeMore() {
    if (decoding || whole || (size === decodedSize && !complete)) return;
    const last = complete;
    decoding = true;
    decodedSize = size;
    Promise.resolve().then(() => decode(parts, size)).then(result => {
      samples = result;
      whole = last;
    }).catch(() => {
      if (last) fail();
    }).then(() => { decoding = false; });
  }

  function onPart(part) {
    if (reading !== current) return false;
    parts.push(part);
    size += part.length;
  }
  api.speak(text, {onPart}).then(() => { complete = true; }).catch(fail);

  return function read(playedUntil) {
    const ready = samples.length - sent - (whole ? 0 : UNSETTLED);
    if (ready < 3 * RATE) decodeMore();
    if (!whole && ready < CHUNK_SAMPLES) {
      if (!decoding && Date.now() - playedUntil >= EXPIRY_MS) fail();
      return null;
    }
    const chunk = samples.slice(sent, sent + CHUNK_SAMPLES);
    sent += chunk.length;
    return {samples: chunk, last: whole && sent === samples.length};
  };
}

// iPhone exposes only complete HTTP responses. Start with a short passage,
// then group more sentences per request while the watch plays the previous one.
function passages(text) {
  const parts = [];
  const boundary = /[.!?]["'”’)]*\s+|[。！？][」』”’）]*\s*|\n\s*/g;
  let start = 0;
  while (boundary.exec(text)) {
    const end = boundary.lastIndex;
    if (text.length - end < 80) break;
    if (end - start < (parts.length ? 180 : 72)) continue;
    parts.push(text.slice(start, end));
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

function start(api, text, id) {
  stop();
  if (!text) return;
  const reading = current = {id, cancelled: false, abort: null};
  const pack = encoder();
  let read;
  let pending = null;
  let index = 0;
  let playedUntil = Date.now();

  function fail() {
    if (reading === current) end(true);
  }

  // Both decoders feed the same paced queue. Don't decode the next chunk
  // until the watch acknowledges this one and has room in its ring buffer.
  function next() {
    if (reading !== current) return;
    const early = playedUntil - AHEAD_MS - Date.now();
    if (early > 0) return setTimeout(next, early);
    let chunk;
    try { chunk = read(playedUntil); }
    catch (_) { return fail(); }
    if (!chunk) {
      if (reading === current) setTimeout(next, 50);
      return;
    }
    const {samples, last} = chunk;
    playedUntil = Math.max(playedUntil, Date.now()) + samples.length * 1000 / RATE;
    watch.sound(id, pack(samples), index++, last && !pending).then(ok => {
      if (reading !== current) return;
      if (!ok) fail();
      else if (!last) next();
      else if (pending) pending.then(play).catch(fail);
      else current = null;
    });
  }

  if (typeof fetch === 'function' && typeof OfflineAudioContext === 'function') {
    read = stream(api, text, reading, fail);
    next();
    return;
  }
  if (typeof WebAssembly === 'undefined' || !WebAssembly) return fail();
  const parts = passages(text);
  function download() {
    // A failed prefetch should only end the reading when we reach that passage.
    return api.speak(parts.shift(), {download: reading}).catch(() => null);
  }

  function play(bytes) {
    if (reading !== current) return;
    if (!bytes) return fail();
    read = require('./opus')(bytes, CHUNK_SAMPLES);
    pending = parts.length ? download() : null;
    next();
  }
  download().then(play).catch(fail);
}

module.exports = {start, stop};
