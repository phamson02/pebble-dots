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
  await tick();
  const recording = await read(c, 1);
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
