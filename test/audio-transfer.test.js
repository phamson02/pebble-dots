const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, signedIn} = require('./fixture');
const {open} = require('./watch');

function assertRecording(phone, ms) {
  const uploads = phone.calls.filter(c => c.path === '/transcribe');
  assert.equal(uploads.length, 1);
  const wav = uploads[0].body;
  assert.equal(wav.readUInt32LE(wav.indexOf('RIFF') + 40), ms * 32);
}

for (const lost of ['packet', 'acknowledgement']) {
  test('a lost ' + lost + ' during recording preserves every microphone frame', async t => {
    const watch = await open(t);
    const phone = boot(signedIn());
    await watch.link(phone);
    await watch.talk(200);
    await watch.settle();
    // The second packet stays in flight while the rest of the recording arrives.
    await watch.talk(400);
    await watch.press('select');
    // A delayed delivery refreshes the phone's clip expiry. A dropped packet
    // can instead fail immediately while the phone still has the first part.
    if (lost === 'acknowledgement') {
      watch.deliverPending();
      await watch.wait(9700);
    }
    const failed = await watch.failSend();
    assert.equal(failed.INDEX, 1);
    await watch.wait(100);
    await watch.settle();

    assert.deepEqual(watch.sent.find(p => p.INDEX === 1), failed);
    assertRecording(phone, 600);
  });
}

test('a retry after the phone discarded the clip cannot upload a partial recording', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.talk(200);
  await watch.settle();
  await watch.talk(400);
  await watch.press('select');
  await watch.wait(9700);
  await phone.poll(10000);
  await watch.failSend();
  await watch.wait(100);
  await watch.settle();
  assert.equal(phone.calls.some(c => c.path === '/transcribe'), false);
  assert.match((await watch.screen()).at(-1).text, /interrupted/);
});

test('a late READY drains the recording before the next send timer', async t => {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint');
  // The next 100 ms of speech would overflow the two-second buffer on Pebble 2 Duo.
  await watch.talk(2000);
  await watch.link(phone);
  await watch.talk(100);
  await watch.press('select');
  await watch.settle();
  assertRecording(phone, 2100);
});

test('the phone becoming ready drains a finished recording without waiting for the next tick', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.talk(300);
  await watch.press('select');
  await watch.wait(420);
  await watch.link(phone);
  assert.equal(phone.calls.filter(c => c.path === '/transcribe').length, 1);
  assert.equal(watch.sent.at(-1).DICTATE, 1);
});

test('the phone cannot collect stale audio after the transcription deadline', async t => {
  const watch = await open(t);
  await watch.talk(560);
  await watch.press('select');
  await watch.wait(91000);
  assert.match((await watch.screen()).at(-1).text, /No reply/);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.wait(200);
  await watch.settle();
  assert.equal(watch.sent.some(p => p.SOUND || p.DICTATE), false);
});
