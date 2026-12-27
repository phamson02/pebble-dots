// Keep the startup path usable even when the companion has no WebAssembly object.
var openDecoder = require('./decoder');
var last = null;
var playback = require('./playback');

function bytes(text) {
  var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var table = new Uint8Array(128);
  var i;
  for (i = 0; i < alphabet.length; ++i) table[alphabet.charCodeAt(i)] = i;
  var padding = text.slice(-2) === '==' ? 2 : text.slice(-1) === '=' ? 1 : 0;
  var data = new Uint8Array(text.length / 4 * 3 - padding);
  var at = 0;
  for (i = 0; i < text.length; i += 4) {
    var v = table[text.charCodeAt(i)] << 18 | table[text.charCodeAt(i+1)] << 12 |
            table[text.charCodeAt(i+2)] << 6 | table[text.charCodeAt(i+3)];
    data[at++] = v >>> 16;
    if (at < data.length) data[at++] = v >>> 8;
    if (at < data.length) data[at++] = v;
  }
  return data;
}

function verify(id, useJS) {
  var result = {RUN: id, RESULT: 2, INIT_MS: 0, DECODE_MS: 0};
  try {
    if (!useJS) {
      if (typeof WebAssembly === 'undefined' || WebAssembly === null) return result;
      result.RESULT = 3;
      // (module (func (export "f") (result i32) i32.const 42))
      var mini = new WebAssembly.Module(new Uint8Array([
        0,97,115,109,1,0,0,0, 1,5,1,96,0,1,127, 3,2,1,0,
        7,5,1,1,102,0,0, 10,6,1,4,0,65,42,11
      ]));
      result.RESULT = 4;
      if (new WebAssembly.Instance(mini, {}).exports.f() !== 42) return result;
    }

    result.RESULT = 5;
    var assets = require('./assets');
    var packets = bytes(assets.packets);
    var expected = new Int16Array(bytes(assets.pcm).buffer);
    var start = Date.now();
    var decoder = openDecoder(useJS, bytes, result);
    var output = decoder.output;
    var decodeStart = Date.now();
    result.INIT_MS = Math.max(0, decodeStart - start);
    var pos = 0;
    var sample = 0;
    for (var k = 0; k < 12; ++k) {
      result.RESULT = 9;
      pos = decoder.decode(packets, pos);
      result.RESULT = 10;
      for (var j = 0; j < 320; ++j) {
        var x = output[j];
        if (!isFinite(x)) return result;
        var pcm = Math.max(-32768, Math.min(32767, Math.round(x * 32768)));
        if (Math.abs(pcm - expected[sample++]) > 1) return result;
      }
    }
    if (sample !== expected.length || pos !== packets.length) return result;
    result.DECODE_MS = Math.max(0, Date.now() - decodeStart);
    result.RESULT = 1;
  } catch (e) {
    if (typeof console !== 'undefined') console.log((useJS ? 'JS' : 'WASM') + ' stage ' + result.RESULT + ' ' + e);
  }
  return result;
}

function run(id) {
  var wasm = verify(id, false);
  var active = wasm.RESULT === 1 ? wasm : verify(id, true);
  // Preserve why the preferred path failed, even if the fallback succeeds.
  active.WASM = wasm.RESULT;
  return active;
}

// The watch polls until it gets a matching answer. A dropped reply should
// resend the original measurement, never repeat a cold start for the same ID.
Pebble.addEventListener('appmessage', function(event) {
  var data = event.payload;
  if (data.STOP) return playback.stop(data.STOP);
  if (data.PLAY) return playback.start(data.PLAY, bytes, data.USE_JS === 1);
  var id = data.RUN;
  if (!(id > 0)) return;
  if (!last || last.RUN !== id) {
    playback.stop();
    last = run(id);
    if (typeof console !== 'undefined') console.log('Wasm Check ' + JSON.stringify(last));
  }
  Pebble.sendAppMessage(last, function() {}, function() {});
});
