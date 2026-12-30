const ogg = require('./ogg');

// Same binary unpacking as Wasm Check. No browser APIs are needed on the phone.
function unpack(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const table = new Uint8Array(128);
  for (let i = 0; i < alphabet.length; i++) table[alphabet.charCodeAt(i)] = i;
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const data = new Uint8Array(text.length / 4 * 3 - padding);
  let at = 0;
  for (let i = 0; i < text.length; i += 4) {
    const v = table[text.charCodeAt(i)] << 18 | table[text.charCodeAt(i+1)] << 12 |
      table[text.charCodeAt(i+2)] << 6 | table[text.charCodeAt(i+3)];
    data[at++] = v >>> 16;
    if (at < data.length) data[at++] = v >>> 8;
    if (at < data.length) data[at++] = v;
  }
  return data;
}

let compiled;

// Compile on the first reading. Decoder state and the 128 KiB heap belong to one Ogg stream.
module.exports = function opus(bytes, chunkSize) {
  const next = ogg(bytes);
  if (!compiled) compiled = new WebAssembly.Module(unpack(require('dots-opus')));
  const instance = new WebAssembly.Instance(compiled, {env: {cos: Math.cos}});
  const d = /** @type {{memory: WebAssembly.Memory, input(): number, output(): number,
    init(): number, decode(n: number): number}} */ (instance.exports);
  if (d.init() !== 0) throw Error('Opus init');
  const input = new Uint8Array(d.memory.buffer, d.input(), 4096);
  const output = new Float32Array(d.memory.buffer, d.output(), 1920);
  const chunk = new Float32Array(chunkSize);
  let from = 0, to = 0, skip = 0, played = 0;

  // The next libopus call overwrites output. Drain this packet before advancing.
  function available() {
    while (from === to) {
      const packet = next();
      if (!packet) return false;
      input.set(packet.data);
      const n = d.decode(packet.data.length);
      if (n <= 0 || n > output.length) throw Error('Opus decode');
      skip += packet.skip;
      from = Math.min(n, skip);
      skip -= from;
      to = packet.end === null ? n : Math.min(n, from + packet.end - played);
      if (to < from) throw Error('Opus trim');
    }
    return true;
  }

  return function read() {
    let size = 0;
    while (size < chunk.length && available()) {
      const count = Math.min(to - from, chunk.length - size);
      chunk.set(output.subarray(from, from + count), size);
      from += count;
      played += count;
      size += count;
    }
    if (!size) throw Error('Empty recording');
    // Look ahead for an exact multiple of a watch packet. Never send an empty last packet.
    return {samples: chunk.subarray(0, size), last: !available()};
  };
};
