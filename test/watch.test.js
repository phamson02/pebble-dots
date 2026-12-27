const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, metadata, signedIn} = require('./fixture');
const {open} = require('./watch');

const posts = phone => phone.calls.filter(call => call.method === 'POST' && call.path.endsWith('/messages'));

// The messages on the screen, without the time below them. Yours are further to the right.
async function chat(watch) {
  return (await watch.screen()).filter(({align, text}) => align === 'left' && !/^\d\d:\d\d$/.test(text))
    .map(({x, text}) => (x > 30 ? 'You: ' : 'Dot: ') + text);
}

// Dots listens as soon as it opens. After that, hold Select first.
async function speak(watch) {
  await watch.talk(300);
  await watch.press('select');
}

async function answer(watch, phone, message) {
  phone.replies.push(message);
  await phone.poll();
  await watch.settle();
}

for (const platform of metadata.targetPlatforms) {
  test('a question and its answer show on ' + platform, async t => {
    const watch = await open(t, platform);
    await speak(watch);
    const phone = boot(signedIn(), undefined, false, platform);
    await watch.link(phone);
    // The recording waited for the phone.
    await watch.wait(100);
    await watch.settle();
    assert.equal(posts(phone).length, 1);
    await answer(watch, phone, item(4, 'Test answer'));
    assert.deepEqual((await chat(watch)).slice(-2), ['You: Test question', 'Dot: Test answer']);
  });
}

test('the oldest messages make room for a reply when memory runs out', async t => {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint');
  phone.history.splice(0, 2, item(2, 'Hello'), item(1, 'Hi '.repeat(50), true));
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await watch.setFreeMemory(4200);
  await answer(watch, phone, item(4, 'Room '.repeat(30).trim()));
  await watch.press('up');
  assert.deepEqual(await chat(watch),
    ['Dot: Hello', 'You: Test question', 'Dot: ' + 'Room '.repeat(30).trim()]);
});
