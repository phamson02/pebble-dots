const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick, unpack} = require('./fixture');

const tone = Int16Array.from({length: 1600}, (_, i) => i % 40 < 20 ? 1250 : -1250);
const posts = c => c.calls.filter(x => x.method === 'POST');

test('timing logs are opt-in and contain only stages, turn numbers and timestamps', async () => {
  const c = boot(signedIn());
  await tick();
  c.startAudio();
  c.audio(tone);
  c.submit(7);
  await tick();
  c.replies.push(item(4, 'Private reply'));
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'Private reply');
  const timings = c.logs.filter(line => line.startsWith('Dots timing'));
  if (!require('../build/js/dots-profiling')) return assert.deepEqual(timings, []);
  const stages = timings.map(line => {
    assert.match(line, /^Dots timing js [a-z_]+ turn=(0|7) ms=\d+$/);
    return line.split(' ')[3];
  });
  assert.deepEqual(stages.slice(stages.indexOf('audio')), [
    'audio', 'dictate', 'transcribe', 'transcribed', 'send', 'post', 'accepted',
    'read', 'read_done', 'poll', 'read', 'read_done', 'reply'
  ]);
});

test('only a signed-in companion signals readiness before loading messages', async () => {
  const connected = boot(signedIn());
  const signedOut = boot();
  await tick();
  assert.equal(connected.packets[0].READY, 1);
  assert.equal(signedOut.packets.some(p => p.READY), false);
});

test('a recording cancelled on the watch is never uploaded', async () => {
  const c = boot(signedIn());
  await tick();
  c.startAudio();
  for (let i = 0; i < 8; i++) c.audio(tone);
  await c.poll(10000);
  assert.deepEqual(posts(c), []);
  c.submit(1);
  await tick();
  assert.deepEqual(posts(c), []);
  assert.match(c.packets.at(-1).ERROR, /interrupted/);
});

test('Select sends one complete WAV with the existing sign-in', async () => {
  const c = boot(signedIn());
  await tick();
  c.startAudio();
  const packets = [c.audio(tone), c.audio([17, -2])];
  assert.deepEqual(posts(c), []);
  c.submit(1);
  await tick();
  const [upload, message] = posts(c);
  assert.equal(upload.path, '/transcribe');
  assert.equal(upload.headers.Authorization, 'Bearer ' + JSON.parse(c.storage.get('dots.device')).access);
  assert.equal(upload.headers['ChatGPT-Account-Id'], 'fixture');
  assert.equal(upload.headers.Cookie, undefined);
  const boundary = upload.headers['Content-Type'].split('boundary=')[1];
  const start = upload.body.indexOf('RIFF');
  assert.equal(upload.body.subarray(0, start).toString(),
    '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n');
  const wav = upload.body.subarray(start);
  const n = tone.byteLength + 4;
  assert.equal(wav.readUInt32LE(4), n + 36);
  assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(wav.readUInt32LE(16), 16);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(28), 32000);
  assert.equal(wav.readUInt16LE(32), 2);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString('ascii', 36, 40), 'data');
  assert.equal(wav.readUInt32LE(40), n);
  const heard = Int16Array.from({length: n / 2}, (_, i) => wav.readInt16LE(44 + 2 * i));
  assert.deepEqual(Array.from(heard), unpack(packets.flatMap(p => p.SOUND)));
  assert.ok(tone.every((sample, i) => i < 100 || i % 20 < 5 || Math.abs(heard[i] - sample) < 200));
  assert.equal(wav.toString('ascii', 44 + n), '\r\n--' + boundary + '--\r\n');
  assert.equal(message.path, '/messaging/rooms/r/messages');
  assert.equal(message.body.content.text, 'Test question');
  assert.equal(c.packets.find(p => p.QUESTION).QUESTION, 'Test question');
  assert.equal(c.packets.at(-1).STATUS, 4); // Sent, polling for a reply.
  c.submit(1);
  await tick();
  assert.equal(posts(c).length, 2);
});

test('a two-minute recording and its long transcript are sent', async () => {
  const text = 'x'.repeat(4095);
  const c = boot(signedIn(), req => req.path === '/transcribe' ? {text} : undefined);
  await tick();
  c.startAudio();
  for (let i = 0; i < 1200; i++) c.audio(tone);
  c.submit(1);
  await tick();
  const [upload, message] = posts(c);
  assert.equal(upload.body.readUInt32LE(upload.body.indexOf('RIFF') + 40), 120 * 32000);
  assert.equal(message.body.content.text, text);
});

test('a new recording replaces a cancelled one and a slow watch does not delay posting', async () => {
  const c = boot(signedIn());
  await tick();
  c.startAudio();
  c.audio(tone);
  c.startAudio();
  c.audio(tone.map(x => -x));
  c.dropWhen(p => !!p.QUESTION);
  c.submit(1);
  await tick();
  const [audio, message] = posts(c);
  const start = audio.body.indexOf('RIFF');
  assert.equal(audio.body.readUInt32LE(start + 40), tone.byteLength);
  assert.ok(audio.body.readInt16LE(start + 44 + 2 * 815) < -1000);
  assert.equal(message.body.content.text, 'Test question');
  assert.equal(c.packets.some(p => p.QUESTION), false);
});

test('a packet delivered twice is used once', async () => {
  const c = boot(signedIn());
  await tick();
  c.startAudio();
  c.receive(c.audio(tone));
  c.receive(c.audio(tone));
  c.audio(tone);
  c.submit(1);
  await tick();
  const [upload] = posts(c);
  assert.equal(upload.body.readUInt32LE(upload.body.indexOf('RIFF') + 40), 3 * tone.byteLength);
});

test('a missing or almost empty recording cannot reach ChatGPT', async () => {
  const c = boot(signedIn());
  await tick();
  c.submit(1);
  await tick();
  assert.match(c.packets.at(-1).ERROR, /interrupted/);
  c.startAudio();
  c.audio(tone.slice(0, 800));
  c.submit(2);
  await tick();
  assert.match(c.packets.at(-1).ERROR, /No speech/);
  c.startAudio();
  c.audio(tone);
  const lost = c.audio(tone);
  c.receive({SOUND: lost.SOUND, INDEX: lost.INDEX + 2});
  c.submit(3);
  await tick();
  assert.match(c.packets.at(-1).ERROR, /interrupted/);
  assert.deepEqual(posts(c), []);
});

test('a failed or empty transcription never posts a question', async () => {
  for (const result of [{text: '   '}, {text: 'x'.repeat(4096)}, {}, 503]) {
    const c = boot(signedIn(), req => {
      if (req.path !== '/transcribe') return;
      if (typeof result === 'number') req.status = result;
      else return result;
    });
    await tick();
    c.startAudio();
    c.audio(tone);
      c.submit(1);
    await tick();
    assert.deepEqual(posts(c).map(x => x.path), ['/transcribe']);
    assert.ok(c.packets.at(-1).ERROR);
    assert.equal(c.packets.at(-1).TURN, 1);
  }
});

test('disconnect discards an unfinished recording', async () => {
  const c = boot(signedIn());
  await tick();
  c.startAudio();
  c.audio(tone);
  c.submit(1);
  await c.config({type: 'disconnect'});
  await tick();
  assert.deepEqual(posts(c).filter(x => x.path !== '/oauth/revoke'), []);
  assert.equal(c.storage.size, 0);
});
