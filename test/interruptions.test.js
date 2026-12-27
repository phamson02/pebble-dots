const assert = require('node:assert/strict');
const {boot, signedIn, tick} = require('./fixture');
const {open} = require('./watch');
const {scenarios} = require('./scenarios');

scenarios('interrupting a reading keeps the recording intact', async (t, pick) => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
  const reading = phone.calls.at(-1);
  reading.receive(5500);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  const sound = phone.packets.at(-1);
  assert.ok(sound.SOUND.length);

  // The first sound can reach the shared buffer before, during or after capture.
  const arrival = pick(['playing', 'recording', 'flushing']);
  if (arrival === 'playing') await watch.receive();
  const played = await watch.hold('select');
  assert.deepEqual(played, arrival === 'playing' ? [[String(sound.SOUND.length * 4)]] : []);
  if (arrival === 'playing') await watch.settle();
  else assert.deepEqual(await watch.failSend(), {SPEAK: 0, READING: 1});

  const duration = pick([200, 300, 480, 900]);
  await watch.talk(duration);
  if (arrival === 'recording') await watch.receive();
  await watch.press('select');
  if (arrival === 'flushing') await watch.receive();

  // Lost acknowledgements can repeat the playback packet and delay the first mic packet.
  if (pick([true, false])) {
    phone.packets.push(sound);
    await watch.receive();
  }
  for (let retries = pick([0, 1, 3]); retries > 0; retries--) {
    assert.equal((await watch.failSend()).INDEX, 0);
    await watch.wait(100);
  }
  await watch.settle();

  // The microphone fixture supplies silence. A leaked speaker sample would be much louder.
  const uploads = phone.calls.filter(c => c.path === '/transcribe');
  assert.equal(uploads.length, 1);
  const wav = uploads[0].body;
  const start = wav.indexOf('RIFF') + 44;
  const bytes = duration * 32; // 16 kHz, 16-bit samples
  assert.equal(wav.readUInt32LE(start - 4), bytes);
  for (let i = 0; i < bytes; i += 2) assert.ok(Math.abs(wav.readInt16LE(start + i)) <= 2);
  assert.equal(phone.calls.filter(c => c.path.endsWith('/messages') && c.body).length, 1);

  // A late download callback must neither restart the reading nor report another end.
  const before = phone.packets.length;
  if (pick([true, false])) reading.breakOff();
  else reading.receive(5500, true);
  await tick();
  await phone.poll(50);
  await watch.settle();
  assert.ok(!phone.packets.slice(before).some(p => p.SOUND));
  assert.deepEqual(phone.packets.filter(p => 'SPEAK' in p).map(p => p.SPEAK), [0]);
  assert.deepEqual(await watch.wait(31000), []);
});
