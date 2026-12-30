const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const test = require('node:test');
const {boot, signedIn, tick, entry} = require('./fixture');
const {open} = require('./watch');
const {page, identification, tags} = require('./ogg');

// The reference samples for these synthetic packets came from native libopus 1.6.1.
// A page contains 12 packets of 320 samples. Add encoder delay and final padding.
const packets = readFileSync(join(__dirname, 'fixtures/opus/packets.bin'));
const frames = [];
const segments = [];
for (let pos = 0; pos < packets.length;) {
  const size = packets.readUInt16LE(pos);
  pos += 2;
  const frame = packets.subarray(pos, pos + size);
  frames.push(frame);
  // A packet ending on a 255-byte boundary needs a final zero-length segment.
  for (let i = 0; i <= size; i += 255) segments.push(frame.subarray(i, i + 255));
  pos += size;
}

function clip(pages, length) {
  const stream = [identification(1, 60), tags];
  for (let i = 1; i <= pages; i++) {
    const last = i === pages;
    stream.push(page(i + 1, last ? 4 : 0, last ? length * 3 + 60 : i * 3840 * 3, segments));
  }
  return Buffer.concat(stream);
}
const short = clip(1, 3800);
const path = '/read-aloud/synthesize?format=opus';
const sounds = c => c.packets.filter(p => p.SOUND);
const endings = c => c.packets.filter(p => 'SPEAK' in p).map(p => [p.READING, p.SPEAK]);

function iphone(reply, platform = 'flint') {
  return boot(signedIn(), xhr => {
    if (xhr.path === path) return reply(xhr);
  }, false, platform, 'PKJS');
}

test('the bundled Opus decoder matches all 3,840 native PCM samples', () => {
  const wasm = readFileSync(join(__dirname, '../resources/opus/opus.wasm'));
  const module = new WebAssembly.Module(wasm);
  const d = new WebAssembly.Instance(module, {env: {cos: Math.cos}}).exports;
  assert.equal(d.init(), 0);
  const input = new Uint8Array(d.memory.buffer, d.input(), 4096);
  const output = new Float32Array(d.memory.buffer, d.output(), 320);
  const expected = readFileSync(join(__dirname, 'fixtures/opus/pcm16.bin'));
  let sample = 0;
  for (const frame of frames) {
    input.set(frame);
    assert.equal(d.decode(frame.length), output.length);
    for (const value of output) {
      const pcm = Math.max(-32768, Math.min(32767, Math.round(value * 32768)));
      assert.ok(Math.abs(pcm - expected.readInt16LE(sample * 2)) <= 1, 'sample ' + sample);
      sample++;
    }
  }
  assert.equal(sample, 3840);
  assert.equal(sample * 2, expected.length);
});

test('the PBW includes the libopus notice', () => {
  assert.equal(entry('LICENSE-libopus.txt'), readFileSync(join(__dirname, '../resources/opus/LICENSE'), 'utf8'));
});

for (const platform of ['flint', 'emery']) {
  test(platform + ' plays a full iPhone reading through the C speaker with bounded lead', async t => {
    const audio = clip(12, 45600);
    const padded = Buffer.concat([Buffer.of(0), audio, Buffer.of(0)]);
    const phone = iphone(() => platform === 'flint' ? padded.subarray(1, -1) :
      Uint8Array.from(audio).buffer, platform);
    let now = Date.now();
    phone.setTime(now);
    const watch = await open(t, platform);
    await watch.link(phone);
    await watch.press('back');
    await watch.act('Read aloud');
    await watch.settle();
    const request = phone.calls.find(x => x.path === path);
    assert.equal(request.method, 'POST');
    assert.equal(request.responseType, 'arraybuffer');
    assert.deepEqual(request.body.message_parts, ['Hello']);
    assert.match(request.headers.Authorization, /^Bearer /);
    assert.equal(sounds(phone).length, 7);
    for (let i = 7; i < 12; i++) {
      const delay = i === 7 ? 162.5 : 237.5;
      await watch.wait(Math.floor(delay));
      phone.setTime(now += delay);
      await phone.poll(delay);
      await watch.settle();
    }
    const sound = sounds(phone);
    assert.equal(sound.length, 12);
    assert.ok(sound.every((p, i) => p.SOUND.length === 1900 && p.INDEX === i &&
      p.READING === 1 && p.LAST === Number(i === 11)));
    assert.deepEqual(await watch.wait(5000), [[String(45600 * 2)]]);
    assert.equal(watch.alarms, 0);
    assert.deepEqual(endings(phone), []);
  });
}

test('an iPhone retry after token renewal still gets a binary response', async () => {
  let requests = 0;
  const c = iphone(xhr => {
    if (!requests++) xhr.status = 401;
    return short;
  });
  await tick();
  c.speak(1);
  await tick();
  assert.equal(requests, 2);
  assert.equal(c.calls.filter(x => x.path === '/oauth/token').length, 1);
  assert.deepEqual(sounds(c).map(p => [p.SOUND.length, p.LAST]), [[1900, 1]]);
  // Native libopus float output, trimmed to samples [20, 3820), then Dots ADPCM.
  const hash = createHash('sha256').update(Buffer.from(sounds(c)[0].SOUND)).digest('hex');
  assert.equal(hash, '05dfad38611c391b0729ab7376ae8d18c176c45337b49381d27f3804ae0707f1');
  assert.deepEqual(endings(c), []);
});

test('an iPhone reading stops its download and ignores a late response after replay', async () => {
  let first;
  const c = iphone(xhr => {
    if (!first) {
      first = xhr;
      xhr.stalled = true;
    }
    return short;
  });
  await tick();
  c.speak(1);
  await tick();
  c.receive({SPEAK: 1, READING: 2});
  await tick();
  assert.equal(first.cancelled, true);
  first.response = short;
  first.onload();
  await tick();
  assert.deepEqual(endings(c), [[1, 0]]);
  assert.deepEqual(sounds(c).map(p => p.READING), [2]);
});

test('a cancelled reading cannot send more audio after a delayed ACK', async () => {
  const c = iphone(() => clip(3, 10000));
  await tick();
  c.holdWhen(p => p.SOUND);
  c.speak(1);
  await tick();
  c.speak(0);
  c.acknowledge();
  await tick();
  assert.equal(sounds(c).length, 1);
  assert.deepEqual(endings(c), [[1, 0]]);
});

test('an iPhone speech timeout aborts the request and ends the reading once', async () => {
  const c = iphone(xhr => { xhr.stalled = true; return short; });
  await tick();
  c.speak(1);
  await tick();
  const request = c.calls.at(-1);
  await c.poll(request.timeout + 500);
  assert.equal(request.cancelled, true);
  assert.deepEqual(endings(c), [[1, 1]]);
});

test('a bad iPhone response fails once and the next reading starts cleanly', async () => {
  const responses = [short.subarray(0, -1), new ArrayBuffer(0), short];
  const c = iphone(() => responses.shift());
  await tick();
  for (const id of [1, 2, 3]) {
    c.receive({SPEAK: 1, READING: id});
    await tick();
  }
  assert.deepEqual(endings(c), [[1, 1], [2, 1]]);
  assert.deepEqual(sounds(c).map(p => [p.READING, p.LAST]), [[3, 1]]);
});

test('a corrupt later page ends playback once even after the speaker has started', async () => {
  const audio = clip(3, 10000);
  audio[audio.length - 1] ^= 1;
  const c = iphone(() => audio);
  await tick();
  c.speak(1);
  await tick();
  assert.deepEqual(sounds(c).map(p => p.LAST), [0, 0]);
  assert.deepEqual(endings(c), [[1, 1]]);
});

const opening = 'The morning train leaves from the old station just after eight and follows the river. ';
const middle = 'There are two ways to get there. ' +
  'If the road is busy, you can walk across the park and take the footbridge over the canal. ' +
  'Follow the signs to platform 3 and wait for the green train.\n';
const closing = 'Bring your ticket and a bottle of water because there are no shops on the platform.';
const speech = phone => phone.calls.filter(x => x.path === path);

test('iPhone starts the speaker before the second passage arrives and closes it only once', async t => {
  const phone = iphone(xhr => {
    if (xhr.body.message_parts[0] === closing) xhr.stalled = true;
    return short;
  });
  phone.history[0].content.text = opening + closing;
  const watch = await open(t, 'flint');
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
  const [first, second] = speech(phone);
  assert.deepEqual(first.body.message_parts, [opening]);
  assert.deepEqual(second.body.message_parts, [closing]);
  assert.deepEqual(sounds(phone).map(p => [p.INDEX, p.LAST]), [[0, 0]]);
  assert.deepEqual(await watch.wait(150), []);
  second.response = short;
  second.onload();
  await watch.settle();
  assert.deepEqual(sounds(phone).map(p => [p.READING, p.INDEX, p.LAST]), [[1, 0, 0], [1, 1, 1]]);
  assert.deepEqual(await watch.wait(5000), [[String(3800 * 2 * 2)]]);
  assert.equal(watch.alarms, 0);
});

test('iPhone prefetches only one passage ahead and preserves the full text in order', async () => {
  const phone = iphone(() => short);
  phone.history[0].content.text = opening + middle + closing;
  await tick();
  phone.holdWhen(p => p.SOUND);
  phone.speak(1);
  await tick();
  assert.deepEqual(speech(phone).map(x => x.body.message_parts[0]), [opening, middle]);
  assert.equal(sounds(phone).length, 1);
  phone.holdWhen(() => false);
  phone.acknowledge();
  await tick();
  assert.deepEqual(speech(phone).map(x => x.body.message_parts[0]), [opening, middle, closing]);
  assert.deepEqual(sounds(phone).map(p => p.LAST), [0, 0, 1]);
});

test('stopping iPhone playback aborts a prefetch and discards its late response', async () => {
  const phone = iphone(xhr => {
    if (xhr.body.message_parts[0] === middle) xhr.stalled = true;
    return short;
  });
  phone.history[0].content.text = opening + middle + closing;
  await tick();
  phone.speak(1);
  await tick();
  const second = speech(phone)[1];
  phone.speak(0);
  assert.equal(second.cancelled, true);
  second.response = short;
  second.onload();
  await tick();
  assert.equal(speech(phone).length, 2);
  assert.equal(sounds(phone).length, 1);
  assert.deepEqual(endings(phone), [[1, 0]]);
});

test('a failed iPhone prefetch lets the current passage finish sending and never replays it', async () => {
  const phone = iphone(xhr => {
    if (xhr.body.message_parts[0] === middle) xhr.status = 500;
    return clip(2, 7600);
  });
  phone.history[0].content.text = opening + middle + closing;
  await tick();
  phone.holdWhen(p => p.SOUND);
  phone.speak(1);
  await tick();
  assert.deepEqual(endings(phone), []);
  phone.holdWhen(() => false);
  phone.acknowledge();
  await tick();
  assert.equal(speech(phone).length, 2);
  assert.deepEqual(sounds(phone).map(p => [p.INDEX, p.LAST]), [[0, 0], [1, 0]]);
  assert.deepEqual(endings(phone), [[1, 1]]);
});

test('the iPhone pacing clock spans passages even when the next download is already complete', async () => {
  const phone = iphone(xhr => xhr.body.message_parts[0] === opening ? clip(7, 26600) : short);
  phone.history[0].content.text = opening + closing;
  const now = Date.now();
  phone.setTime(now);
  await tick();
  phone.speak(1);
  await tick();
  assert.equal(speech(phone).length, 2);
  assert.equal(sounds(phone).length, 7);
  assert.ok(sounds(phone).every(p => !p.LAST));
  phone.setTime(now + 162.5);
  await phone.poll(162.5);
  assert.deepEqual(sounds(phone).map(p => p.INDEX), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(sounds(phone).at(-1).LAST, 1);
});

test('short tails and long sentences without a break stay in one request', async () => {
  for (const text of [opening + 'See you there!', 'The train departs at 8.15 from platform 3 and '.repeat(6).trim()]) {
    const phone = iphone(() => short);
    phone.history[0].content.text = text;
    await tick();
    phone.speak(1);
    await tick();
    assert.deepEqual(speech(phone).map(x => x.body.message_parts[0]), [text]);
    assert.deepEqual(sounds(phone).map(p => p.LAST), [1]);
  }
});
