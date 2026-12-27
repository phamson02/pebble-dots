// Each verification and each playback owns a fresh decoder and its fixed heap.
// Both libopus builds expose the same C interface. Both fixtures use 20 ms frames.
module.exports = function open(useJS, bytes, stage) {
  let d;
  if (useJS) {
    stage.RESULT = 7;
    d = require('./opus-js')({env: Math});
  } else {
    const moduleBytes = bytes(require('./assets').module);
    stage.RESULT = 6;
    const mod = new WebAssembly.Module(moduleBytes);
    stage.RESULT = 7;
    d = new WebAssembly.Instance(mod, {env: {cos: Math.cos}}).exports;
  }
  stage.RESULT = 8;
  if (d.init() !== 0) throw Error('Opus init');
  const heap = new Uint8Array(d.memory.buffer);
  const input = d.input();
  const output = new Float32Array(d.memory.buffer, d.output(), 320);

  // The output view is overwritten on the next call.
  function decode(data, pos) {
    const count = data[pos] | data[pos + 1] << 8;
    pos += 2;
    if (!count || count > 4096 || pos + count > data.length) throw Error('Opus packet');
    heap.set(data.subarray(pos, pos + count), input);
    if (d.decode(count) !== output.length) throw Error('Opus decode');
    return pos + count;
  }
  return {decode, output};
};
