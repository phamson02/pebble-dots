const watch = require('./watch/bridge');
const adpcm = require('./adpcm');

const RATE = 16000;
const LOW_CUT = 1 - Math.exp(-2 * Math.PI * 400 / RATE);
const CHUNK_SAMPLES = 3800;
const AHEAD_MS = 1500;
const UNSETTLED = RATE / 10;

let current = 0;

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

function stop() { current++; }

// Plays the recording while it is still downloading.
function start(api, text) {
  stop();
  if (!text) return;
  const id = current;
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
  let playedUntil = 0;

  function fail() {
    if (id === current) stop();
  }

  function decodeMore() {
    if (decoding || whole || (size === decodedSize && !complete)) return;
    const last = complete;
    decoding = true;
    decodedSize = size;
    decode(parts, size).then(result => {
      samples = result;
      whole = last;
    }).catch(() => {
      if (last) fail();
    }).then(() => { decoding = false; });
  }

  // The watch holds about two seconds of sound, so the phone sends it only just ahead of time.
  function next() {
    if (id !== current) return;
    const ready = samples.length - sent - (whole ? 0 : UNSETTLED);
    if (ready < 3 * RATE) decodeMore();
    const early = playedUntil - AHEAD_MS - Date.now();
    if (early > 0) return setTimeout(next, early);
    if (!whole && ready < CHUNK_SAMPLES) return setTimeout(next, 50);
    const chunk = samples.slice(sent, sent + CHUNK_SAMPLES);
    sent += chunk.length;
    playedUntil = Math.max(playedUntil, Date.now()) + chunk.length * 1000 / RATE;
    const last = whole && sent === samples.length;
    watch.sound(pack(chunk), index++, last).then(ok => {
      if (ok && !last) next();
    });
  }

  api.speak(text, part => {
    parts.push(part);
    size += part.length;
  }).then(() => { complete = true; }).catch(fail);
  next();
}

module.exports = {start, stop};
