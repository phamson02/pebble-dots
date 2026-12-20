const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick} = require('./fixture');

async function exhaustRetries(c) {
  for (let attempt = 1; attempt < 10; attempt++) await c.poll(300);
  assert.equal(c.attempts.filter(p => p.INDEX === 1).length, 10);
}

test('a lost chunk stops delivery and Select replays the complete reply locally', async () => {
  const c = boot(signedIn());
  await tick();
  const text = 'x'.repeat(900);
  c.replies.push(item(3, text));
  c.dropWhen(p => p.INDEX === 1);
  c.ask(1);
  await tick();
  await exhaustRetries(c);
  assert.equal(c.attempts.some(p => p.INDEX === 2), false);
  assert.match(c.packets.at(-1).ERROR, /interrupted/);
  const requests = c.calls.length;
  c.dropWhen(() => false);
  c.ask(1);
  await tick();
  assert.equal(c.calls.length, requests);
  const replay = c.packets.slice(-3);
  assert.deepEqual(replay.map(p => p.INDEX), [0, 1, 2]);
  assert.equal(replay.map(p => p.TEXT).join(''), text);
  assert.equal(replay[2].LAST, 1);
  assert.ok(replay.every(p => p.TURN === 1 && p.TRANSFER === replay[0].TRANSFER));
});

test('history resumes at the failed transfer and only then advances the cursor', async () => {
  const c = boot(signedIn());
  c.history.unshift(item(3, 'newest', true));
  c.history[1].content.text = 'x'.repeat(500);
  c.dropWhen(p => p.INDEX === 1);
  await tick();
  await exhaustRetries(c);
  assert.equal(c.packets.at(-1).MORE, -1);
  const requests = c.calls.length;
  c.dropWhen(() => false);
  c.older();
  await tick();
  assert.equal(c.calls.length, requests);
  assert.deepEqual(c.packets.filter(p => p.LAST).map(p => p.TEXT), ['newest', 'x'.repeat(100), 'Hi']);
  c.older();
  await tick();
  assert.match(c.calls.at(-1).path, /before=1$/);
});

test('packet boundaries preserve complete code points within the watch inbox budget', async () => {
  const c = boot(signedIn());
  await tick();
  const unit = String.fromCodePoint(0x2588);
  const pair = String.fromCodePoint(0x1f7e2);
  const text = unit.repeat(399) + pair + unit.repeat(2599);
  c.replies.push(item(3, text));
  c.ask(1);
  await tick();
  const chunks = c.packets.filter(p => p.TURN === 1 && p.TEXT);
  assert.equal(chunks.map(p => p.TEXT).join(''), text);
  assert.ok(chunks.every(p => p.TEXT.isWellFormed() && Buffer.byteLength(p.TEXT) <= 1200));
});
