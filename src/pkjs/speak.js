const watch = require('./watch/bridge');
const adpcm = require('./adpcm');

const RATE = 16000;
const LOW_CUT = 1 - Math.exp(-2 * Math.PI * 400 / RATE);
const CHUNK_SAMPLES = 3800;
const AHEAD_MS = 1500;
const UNSETTLED = RATE / 10;
const EXPIRY_MS = 20000;
// sound.c closes the speaker after 30 seconds of silence, and drops what comes later.
const SPEAKER_MS = 29000;

/** @type {object | null} */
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
  if (current) watch.endReading(failed);
  current = null;
}

function stop() { end(false); }

// Plays the recording while it is still downloading.
function start(api, text) {
  stop();
  if (!text) return;
  const reading = current = {};
  const pack = encoder();
  const parts = [];
  let size = 0;
  let complete = false;
  let decoding = false;
  let decodedSize = 0;
  /** @type {number[] | Float32Array} */
  let samples = [];
  let whole = false;
  let sent = 0;
  let index = 0;
  let playedUntil = Date.now();

  function fail() {
    if (reading === current) end(true);
  }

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

  // The watch holds about two seconds of sound, so the phone sends it only just ahead of time.
  function next() {
    if (reading !== current) return;
    const ready = samples.length - sent - (whole ? 0 : UNSETTLED);
    if (ready < 3 * RATE) decodeMore();
    const early = playedUntil - AHEAD_MS - Date.now();
    if (early > 0) return setTimeout(next, early);
    if (!whole && ready < CHUNK_SAMPLES) {
      return Date.now() - playedUntil < EXPIRY_MS ? setTimeout(next, 50) : fail();
    }
    const chunk = samples.slice(sent, sent + CHUNK_SAMPLES);
    sent += chunk.length;
    const first = !index;
    const last = whole && sent === samples.length;
    watch.sound(pack(chunk), index++, last).then(ok => {
      const now = Date.now();
      if (!ok || (!first && now - playedUntil > SPEAKER_MS)) return fail();
      playedUntil = Math.max(playedUntil, now) + chunk.length * 1000 / RATE;
      if (!last) next();
      else if (reading === current) current = null;
    });
  }

  api.speak(text, part => {
    if (reading !== current) return false;
    parts.push(part);
    size += part.length;
  }).then(() => { complete = true; }).catch(fail);
  next();
}

module.exports = {start, stop};
