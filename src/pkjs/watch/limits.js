// Text sizes in bytes. They have to fit the buffers in watch.h.
const LIMITS = {flint: {question: 2047, reply: 3000}};
const DEFAULT = {question: 4095, reply: 9000};

function limits() {
  const info = Pebble.getActiveWatchInfo && Pebble.getActiveWatchInfo();
  return LIMITS[info && info.platform] || DEFAULT;
}

function byteLength(text) {
  let size = 0;
  for (const letter of text) {
    const code = letter.codePointAt(0);
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return size;
}

function cut(text, length) {
  if (text.length <= length) return text;
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
}

function cutBytes(text, size) {
  let end = 0;
  for (const letter of text) {
    size -= byteLength(letter);
    if (size < 0) break;
    end += letter.length;
  }
  return text.slice(0, end);
}

module.exports = {limits, byteLength, cut, cutBytes};
