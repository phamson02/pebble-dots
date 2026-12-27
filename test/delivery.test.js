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

test('a part that fails is sent again by itself, before the parts after it', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  await tick();
  c.replies.push(item(4, 'x'.repeat(500)), item(5, 'Second part'));
  c.dropWhen(p => p.INDEX === 1);
  await c.poll();
  await exhaustRetries(c);
  assert.match(c.packets.at(-1).ERROR, /interrupted/);
  c.dropWhen(() => false);
  await c.poll(5000);
  const complete = c.packets.filter(p => p.KIND > 1 && p.LAST).map(p => [p.NUMBER, p.TEXT]);
  assert.deepEqual(complete, [[3, 'x'.repeat(100)], [4, 'Second part']]);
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
  assert.deepEqual(c.calls.slice(requests).map(x => x.path), ['/messaging/rooms/r/messages?limit=32&after=3']);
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

test('replies and questions stay within the smaller buffers of Pebble 2 Duo', async () => {
  const c = boot(signedIn(), req => req.path === '/transcribe' ? {text: 'x'.repeat(2048)} : undefined,
    false, 'flint');
  await tick();
  const full = 'a'.repeat(3000);
  c.replies.push(item(3, String.fromCodePoint(0x2588).repeat(2000)));
  c.ask(1);
  await tick();
  c.replies.push(item(4, full));
  c.ask(2);
  await tick();
  const sent = turn => c.packets.filter(p => p.TURN === turn && p.TEXT).map(p => p.TEXT).join('');
  assert.ok(sent(1).isWellFormed());
  assert.ok(Buffer.byteLength(sent(1)) < 3072);
  assert.match(sent(1), /More in ChatGPT/);
  assert.ok(sent(2).includes(full));
  c.startAudio();
  c.audio(Array(8000).fill(1000));
  c.submit(3);
  await tick();
  assert.match(c.packets.at(-1).ERROR, /too long/);
});

test('a lost send acknowledgement recovers the accepted message and its reply without reposting', async () => {
  const c = boot(signedIn(), req => {
    if (req.method !== 'POST') return;
    req.stalled = true;
    const accepted = {...item(3, 'Question', true), request_id: req.body.request_id};
    c.history.unshift(accepted);
    c.replies.push(accepted, item(4, 'Already answered'));
  });
  await tick();
  c.ask(1);
  await tick();
  await c.poll(8500);
  assert.equal(c.calls.filter(x => x.method === 'POST').length, 1);
  assert.equal(c.packets.some(p => p.ERROR), false);
  assert.equal(c.packets.at(-1).TEXT, 'Already answered');
  assert.equal(c.packets.at(-1).TURN, 1);
  assert.equal(c.packets.filter(p => p.TEXT === 'Question').length, 0);
});

test('a timeout with no matching receipt retries the same text once without another transcription', async () => {
  const c = boot(signedIn(), req => {
    if (req.path === '/messaging/rooms/r/messages') req.stalled = true;
  });
  await tick();
  c.startAudio();
  c.audio(new Int16Array(1600).fill(500));
  c.submit(1);
  await tick();
  c.history.unshift({...item(3, 'Test question', true), request_id: 'different-id'});
  await c.poll(8500);
  await c.poll(8500);
  const posts = c.calls.filter(x => x.method === 'POST');
  assert.deepEqual(posts.map(x => x.path), ['/transcribe', '/messaging/rooms/r/messages',
    '/messaging/rooms/r/messages']);
  assert.deepEqual(posts[1].body, posts[2].body);
  assert.ok(posts[1].body.request_id);
  assert.equal(posts[1].body.idempotency_token, posts[2].body.request_id);
  assert.match(c.packets.at(-1).ERROR, /confirm delivery/);
});

test('a failed receipt lookup never triggers a blind resend', async () => {
  let checking = false;
  const c = boot(signedIn(), req => {
    if (req.method === 'POST') {
      req.stalled = true;
      checking = true;
    } else if (checking) req.status = 503;
  });
  await tick();
  c.ask(1);
  await tick();
  await c.poll(8500);
  assert.equal(c.calls.filter(x => x.method === 'POST').length, 1);
  assert.match(c.packets.at(-1).ERROR, /temporarily/);
});

test('a deletion that fails does not mark the pending question', async () => {
  const c = boot(signedIn());
  for (let i = 0; i < 20; i++) await tick();
  c.replies.push(item(3, 'Oops'));
  await c.poll(60000);
  for (let i = 0; i < 20; i++) await tick();
  c.ask(1);
  for (let i = 0; i < 20; i++) await tick();
  c.dropWhen(p => p.REMOVE);
  c.replies[0].deleted_at = 'now';
  await c.poll(2000);
  for (let i = 0; i < 9; i++) await c.poll(300);
  for (let i = 0; i < 20; i++) await tick();
  assert.ok(c.attempts.some(p => p.REMOVE));
  assert.equal(c.packets.some(p => p.ERROR), false);
});

test('a question ChatGPT saved is found again, whatever error came back', async () => {
  for (const status of [0, 408, 500, 503]) {
    const c = boot(signedIn(), req => {
      if (req.method !== 'POST') return;
      req.status = status;
      c.history.unshift({...item(3, 'Question', true), request_id: req.body.request_id});
    });
    await tick();
    c.ask(1);
    await tick();
    assert.equal(c.packets.some(p => p.ERROR), false);
    assert.equal(c.packets.at(-1).STATUS, 4);
  }
});

test('only a phone without a connection is told to check it', async () => {
  for (const [status, message] of [[0, /connection/], [500, /temporarily/], [502, /temporarily/], [503, /temporarily/]]) {
    const c = boot(signedIn(), req => { if (req.method === 'POST') req.status = status; });
    await tick();
    c.ask(1);
    await tick();
    assert.match(c.packets.at(-1).ERROR, message);
  }
});

test('a late retry of a superseded turn cannot post again or steal the current wait', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1, 'First');
  await tick();
  c.ask(2, 'Second');
  await tick();
  c.ask(1, 'First');
  await tick();
  assert.deepEqual(c.calls.filter(r => r.method === 'POST').map(r => r.body.content.text), ['First', 'Second']);
  c.replies.push(item(5, 'Current'));
  c.receive({REFRESH: 2});
  await tick();
  assert.deepEqual([c.packets.at(-1).TURN, c.packets.at(-1).TEXT], [2, 'Current']);
});

test('Select retries an unconfirmed send, resumes a confirmed wait and replays the reply', async () => {
  const posts = [];
  const c = boot(signedIn(), req => {
    if (req.method !== 'POST') return;
    posts.push(req.body);
    if (posts.length === 1) req.status = 429;
  });
  await tick();
  c.ask(1, 'Original');
  c.ask(1);
  await tick();
  assert.equal(posts.length, 1);
  assert.match(c.packets.at(-1).ERROR, /rate limit/);
  c.ask(1);
  await tick();
  assert.deepEqual(posts[1], posts[0]);
  c.replies.push(item(4, 'Here'));
  c.ask(1);
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Here');
  const calls = c.calls.length;
  c.ask(1);
  await tick();
  assert.equal(c.calls.length, calls);
  assert.equal(posts.length, 2);
  assert.equal(c.packets.filter(p => p.TEXT === 'Here').length, 2);
});
