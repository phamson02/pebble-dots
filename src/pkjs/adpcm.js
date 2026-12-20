const STEP_MIN = 16;
const STEP_MAX = 24576;
const STEP_CHANGES = [57, 57, 57, 57, 77, 102, 128, 153];

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

// Four bits a sample, in the same format as adpcm.c on the watch.
module.exports = function adpcm() {
  let current = 0;
  let step = STEP_MIN;

  function decode(code) {
    const size = code & 7;
    const change = step * (2 * size + 1) >> 3;
    current = clamp(current + (code & 8 ? -change : change), -32768, 32767);
    step = clamp(step * STEP_CHANGES[size] >> 6, STEP_MIN, STEP_MAX);
    return current;
  }

  function encode(sample) {
    const difference = clamp(Math.round(sample), -32768, 32767) - current;
    const size = Math.min(7, Math.floor(Math.abs(difference) * 4 / step));
    const code = difference < 0 ? size | 8 : size;
    decode(code);
    return code;
  }

  return {decode, encode};
};
