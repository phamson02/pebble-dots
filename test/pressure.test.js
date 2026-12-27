const assert = require('node:assert/strict');
const {boot, item, signedIn} = require('./fixture');
const {scenarios} = require('./scenarios');
const {open} = require('./watch');

scenarios('Pebble 2 Duo recovers a lost chunk and a full heap without reposting', async (t, pick) => {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint', 'PKJS');
  await watch.link(phone);
  await watch.talk(pick([300, 500, 900]));
  await watch.press('select');
  await watch.settle();

  const delay = pick([9999, 10000, 10001]);
  await watch.wait(delay);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.REFRESH), delay < 10000 ? [] : [{REFRESH: 1}]);

  // The phone sees an acknowledgment. Only a later chunk can expose the gap before timeout.
  const text = Array.from({length: pick([250, 500, 750])}, (_, i) => i).join(' ');
  phone.replies.push(item(4, text));
  await phone.poll();
  const lost = pick(phone.packets.filter(p => p.KIND === 2));
  phone.packets.splice(phone.packets.indexOf(lost), 1);
  await watch.settle();
  if (lost.LAST) {
    await watch.wait(6 * 60000);
    await watch.settle();
  }
  assert.match((await watch.screen()).at(-1).text, lost.LAST ? /No reply/ : /Reply interrupted/);

  // Select asks for a replay. Lose some outgoing attempts too, then let the replay reach a full watch.
  const retry = {TURN: 1, QUESTION: 'Test question', NUMBER: 0};
  await watch.press('select');
  const failures = pick([0, 1, 9, 10]);
  for (let i = 0; i < failures; i++) {
    assert.deepEqual(await watch.failSend(), retry);
    await watch.wait(500);
  }
  if (failures === 10) {
    assert.match((await watch.screen()).at(-1).text, /Can't reach/);
    await watch.press('select');
  }
  await watch.setFreeMemory(pick([900, 1024, 1500]));
  await watch.settle();
  assert.match((await watch.screen()).at(-1).text, /Message too large/);

  await watch.setFreeMemory(pick([8000, 10000, 15000]));
  await watch.press('select');
  await watch.settle();
  const count = watch.sent.length;
  await watch.wait(6 * 60000);
  await watch.settle();
  assert.equal(watch.sent.length, count);
  assert.deepEqual((await watch.screen()).map(row => row.text), [text]);
  assert.deepEqual(watch.sent.filter(p => p.QUESTION), [retry, retry]);
  assert.equal(phone.calls.filter(c => c.method === 'POST' && c.path.endsWith('/messages')).length, 1);
});
