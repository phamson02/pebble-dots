const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick, unpack} = require('./fixture');

const recordings = c => c.calls.filter(x => x.path.startsWith('/read-aloud'));
const sounds = c => c.packets.filter(p => p.SOUND).map(p => [p.INDEX, p.SOUND.length, p.LAST]);

async function read(c, number) {
  c.speak(number);
  await tick();
  return recordings(c).at(-1);
}

test('only the chosen message is read, whether old or new', async () => {
  const c = boot(signedIn(), undefined, true);
  c.history.unshift(item(4, 'Second part'), item(3, 'First part. It goes on!'));
  await tick();
  c.sockets[0].subscribe();
  await tick();
  c.replies.push(item(5, 'Just arrived'));
  c.sockets[0].event('message-add');
  await tick();
  for (const text of ['First part. It goes on!', 'Just arrived', 'Hello']) {
    const recording = await read(c, c.packets.find(p => p.TEXT === text).NUMBER);
    assert.deepEqual(recording.body.message_parts, [text]);
  }
  assert.equal(recordings(c).length, 3);
});

test('sound plays while the rest is still downloading, and only the final piece is marked last', async () => {
  const c = boot(signedIn());
  const text = 'Keep the entire reply in one Android stream. '.repeat(6).trim();
  c.history[0].content.text = text;
  await tick();
  const recording = await read(c, 1);
  assert.deepEqual(recording.body.message_parts, [text]);
  recording.receive(1000);
  await tick();
  await c.poll(50);
  await c.poll(50);
  assert.deepEqual(sounds(c), []);
  recording.receive(4500);
  await tick();
  await c.poll(50);
  await c.poll(50);
  assert.deepEqual(sounds(c), [[0, 1900, 0]]);
  recording.receive(100, true);
  await tick();
  await c.poll(50);
  await c.poll(50);
  assert.deepEqual(sounds(c), [[0, 1900, 0], [1, 900, 1]]);
  assert.equal(recordings(c).length, 1);
  const heard = unpack(c.packets.filter(p => p.SOUND).flatMap(p => Array.from(p.SOUND)));
  assert.ok(heard.every((sample, i) => i < 160 || i % 16 !== 4 || sample > 1000));
  assert.ok(heard.every((sample, i) => i < 160 || i % 16 !== 12 || sample < -1000));
});

test('stopping it or asking a new question stops the reading', async () => {
  for (const interrupt of [c => c.speak(0), c => c.ask(1)]) {
    const c = boot(signedIn());
    await tick();
    const recording = await read(c, 1);
    interrupt(c);
    recording.receive(5000, true);
    await tick();
    await c.poll(50);
    assert.deepEqual(sounds(c), []);
  }
});

const ended = c => c.packets.filter(p => 'SPEAK' in p).map(p => p.SPEAK);

// Starts a reading of message 1 and sends its first piece.
async function begin(c) {
  await tick();
  const recording = await read(c, 1);
  recording.receive(5500);
  await tick();
  await c.poll(50);
  await c.poll(50);
  assert.deepEqual(sounds(c), [[0, 1900, 0]]);
  return recording;
}

test('a reading that ends early is ended on the watch and stops downloading', async () => {
  for (const end of [c => c.ask(1), c => c.speak(0), c => c.config({type: 'disconnect'})]) {
    const c = boot(signedIn());
    const recording = await begin(c);
    end(c);
    recording.receive(100);
    await tick();
    assert.deepEqual(ended(c), [0]);
    assert.ok(recording.cancelled);
  }
});

test('a reading that fails says so on the watch', async () => {
  const broken = boot(signedIn());
  (await begin(broken)).breakOff();
  await tick();
  assert.deepEqual(ended(broken), [1]);

  const stalled = boot(signedIn());
  stalled.setTime(Date.now());
  await begin(stalled);
  stalled.setTime(Date.now() + 25000);
  await stalled.poll(50);
  assert.deepEqual(ended(stalled), [1]);
  assert.ok(![...stalled.timers.values()].includes(50));
});

// The second piece takes this long to reach the watch.
async function delay(ms) {
  const c = boot(signedIn());
  c.setTime(Date.now());
  await tick();
  const recording = await read(c, 1);
  recording.receive(5500);
  await tick();
  await c.poll(50);
  await c.poll(50);
  let tries = 0;
  c.dropWhen(p => p.SOUND && tries++ < 1);
  recording.receive(100, true);
  await tick();
  await c.poll(50);
  await c.poll(50);
  c.setTime(Date.now() + ms);
  await c.poll(300);
  return c;
}

test('a slow delivery does not end a reading that has been downloaded', async () => {
  const c = await delay(25000);
  assert.deepEqual(ended(c), []);
  assert.deepEqual(sounds(c), [[0, 1900, 0], [1, 900, 1]]);
});

test('a pause before the rest is decoded does not end the reading', async () => {
  const c = boot(signedIn());
  c.setTime(Date.now());
  const recording = await begin(c);
  recording.receive(100, true);
  await tick();
  c.setTime(Date.now() + 25000);
  await c.poll(50);
  await c.poll(50);
  assert.deepEqual(ended(c), []);
  assert.deepEqual(sounds(c), [[0, 1900, 0], [1, 900, 1]]);
});

test('a slow first piece only delays the reading', async () => {
  const c = boot(signedIn());
  c.setTime(Date.now());
  await tick();
  const recording = await read(c, 1);
  let tries = 0;
  c.dropWhen(p => p.SOUND && tries++ < 1);
  recording.receive(5500);
  await tick();
  await c.poll(50);
  await c.poll(50);
  recording.receive(100, true);
  await tick();
  c.setTime(Date.now() + 32000);
  await c.poll(300);
  await c.poll(50);
  assert.deepEqual(ended(c), []);
  assert.deepEqual(sounds(c), [[0, 1900, 0], [1, 900, 1]]);
});

test('a reading that was sent in full needs no other end', async () => {
  const c = boot(signedIn());
  const recording = await begin(c);
  recording.receive(100, true);
  await tick();
  await c.poll(50);
  await c.poll(50);
  c.ask(1);
  await tick();
  assert.deepEqual(ended(c), []);
});

test('a decoder that throws immediately still ends the reading', async () => {
  const c = boot(signedIn());
  await tick();
  const recording = await read(c, 1);
  recording.receive(0, true);
  await tick();
  await c.poll(50);
  assert.deepEqual(ended(c), [1]);
  assert.deepEqual(sounds(c), []);
});
