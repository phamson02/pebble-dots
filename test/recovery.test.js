const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick} = require('./fixture');

const endpoint = '/celsius/ws/user';
const source = {account_user_id: 'dot'};
const beat = (ws, extra) => ws.event('is-responding-heartbeat', {source, ...extra});
const status = c => c.packets.filter(p => p.STATUS !== undefined).at(-1);

async function connected(override) {
  const c = boot(signedIn(), override, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  return c;
}

test('a missing URL is retried with backoff until the service supplies a valid socket', async () => {
  let attempts = 0;
  const c = boot(signedIn(), req => {
    if (req.path === endpoint && ++attempts <= 2) return {};
  }, true);
  await tick();
  assert.equal(c.sockets.length, 0);
  await c.poll(2000);
  await c.poll(4000);
  assert.equal(attempts, 3);
  c.sockets[0].subscribe();
  await tick();
  c.replies.push(item(3, 'Back'));
  c.sockets[0].event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Back');
});

test('a silent subscription recovers the reply by polling, then renews without reposting', async () => {
  const c = await connected();
  const ws = c.sockets[0];
  c.ask(1);
  await tick();
  ws.event('message-add', {message: {account_user_id: 'me'}});
  await tick();
  await c.poll(500);
  c.replies.push(item(4, 'Missed notification'));
  await c.poll(2000);
  assert.equal(c.packets.at(-1).TEXT, 'Missed notification');
  await c.poll(10000);
  assert.ok(ws.closed);
  await c.poll(2000);
  c.sockets[1].subscribe();
  await tick();
  assert.equal(c.packets.filter(p => p.TEXT === 'Missed notification').length, 1);
  assert.equal(c.calls.filter(r => r.method === 'POST').length, 1);
  assert.deepEqual(c.logs.filter(line => !line.startsWith('Dots timing js ')),
    ['Dots live updates connected', 'Dots using polling', 'Dots live updates connected']);
  assert.ok(![...c.timers.values()].includes(10000));
});

test('a watch refresh checks the pending reply without a live signal, poll timer or repost', async () => {
  const c = await connected();
  c.ask(2);
  await tick();
  c.replies.push(item(4, 'Ready while the phone was inactive'));

  const calls = c.calls.length;
  c.receive({REFRESH: 1});
  await tick();
  assert.equal(c.calls.length, calls);

  c.receive({REFRESH: 2});
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Ready while the phone was inactive');
  assert.equal(c.packets.at(-1).TURN, 2);
  assert.equal(c.calls.filter(req => req.method === 'POST').length, 1);
});

test('only the iOS companion enables watch refresh in its ready packet', async () => {
  const platforms = [
    ['PKJS', 1],
    ['Mozilla/5.0 (Linux; Android) AppleWebKit/537.36', 0],
    [undefined, 0]
  ];
  for (const [userAgent, ios] of platforms) {
    const c = boot(signedIn(), undefined, false, 'flint', userAgent);
    await tick();
    assert.equal(c.packets[0].READY, 1);
    assert.equal(c.packets[0].IOS, ios);
  }
});

test('a quiet chat stays open and a silent request gets one automatic resubscription', async () => {
  const c = await connected();
  assert.ok(![...c.timers.values()].includes(10000));
  c.ask(1);
  await tick();
  beat(c.sockets[0], {room_id: 'different'});
  await c.poll(10000);
  assert.equal(status(c).STATUS, 4);
  await c.poll(2000);
  c.sockets[1].subscribe();
  await tick();
  assert.equal(status(c).STATUS, 2);
  assert.ok(![...c.timers.values()].includes(10000));
  await c.config({type: 'disconnect'});
  assert.equal(c.timers.size, 0);
});

test('a timely Dot reply cancels the socket check, even after several heartbeats', async () => {
  const c = await connected();
  const ws = c.sockets[0];
  c.ask(1);
  await tick();
  beat(ws);
  beat(ws);
  assert.equal([...c.timers.values()].filter(ms => ms === 10000).length, 1);
  c.replies.push(item(3, 'Here'));
  ws.event('message-add', {message: source});
  await tick();
  assert.ok(![...c.timers.values()].includes(10000));
  assert.ok(![...c.timers.values()].includes(5000));
  assert.equal(c.packets.at(-1).TEXT, 'Here');
});

test('typing can precede both history and the first send acknowledgement', async () => {
  const c = await connected(req => {
    req.stalled = req.path.endsWith('limit=8') || req.method === 'POST';
  });
  c.ask(1);
  await tick();
  beat(c.sockets[0], {progress: {inline: {emoji: '🔍'}}});
  const post = c.calls.find(req => req.method === 'POST');
  post.responseText = JSON.stringify({id: 'q', request_id: post.body.request_id});
  post.onload();
  await tick();
  assert.equal(status(c).TURN, 1);
  assert.equal(status(c).STATUS, 3);
  assert.equal(status(c).EMOJI, '🔍');
  await c.poll(5000);
  assert.equal(status(c).STATUS, 2);
});

test('a timeout cannot carry typing or progress into another question', async () => {
  const c = await connected();
  c.ask(1);
  await tick();
  beat(c.sockets[0], {progress: {inline: {emoji: '🔍'}}});
  await tick();
  await c.poll(300000);
  assert.match(c.packets.at(-1).ERROR, /No answer/);
  c.ask(2);
  await tick();
  assert.equal(status(c).STATUS, 2);
  c.replies.push(item(4, 'Done'));
  await c.poll(2000);
  assert.equal(c.packets.at(-1).TEXT, 'Done');
  beat(c.sockets[0]);
  await tick();
  assert.equal(status(c).EMOJI, undefined);
});

test('typing lasts five seconds from receipt regardless of phone clock skew', async () => {
  const timestamp = Math.floor(Date.now() / 1000);
  for (const skew of [-30, 0, 3, 4, 5, 30]) {
    const c = await connected();
    c.ask(1);
    await tick();
    c.setTime((timestamp + skew) * 1000);
    beat(c.sockets[0], {timestamp});
    await tick();
    assert.equal(status(c).STATUS, 3, 'clock offset ' + skew);
    await c.poll(5000);
    assert.equal(status(c).STATUS, 2);
  }
});

test('each heartbeat renews the timer without redrawing unchanged progress', async () => {
  const c = await connected();
  const ws = c.sockets[0];
  const timestamp = Math.floor(Date.now() / 1000);
  c.setTime(timestamp * 1000);
  beat(ws, {timestamp, progress: {inline: {emoji: '🔍'}}});
  await tick();
  const first = [...c.timers].find(([, ms]) => ms === 5000);
  assert.ok(first);
  const count = c.packets.length;
  c.setTime((timestamp + 3) * 1000);
  beat(ws, {timestamp});
  await tick();
  assert.equal(c.timers.has(first[0]), false);
  assert.equal(c.packets.length, count);
  assert.equal(status(c).EMOJI, '🔍');
  const typing = c.logs.filter(line => line.startsWith('Dots timing js typing '));
  assert.deepEqual(typing, require('../build/js/dots-profiling') ? [
    'Dots timing js typing turn=0 ms=' + timestamp * 1000,
    'Dots timing js typing turn=0 ms=' + (timestamp + 3) * 1000
  ] : []);
  await c.poll(5000);
  assert.equal(status(c).STATUS, 0);
});

test('a reply already in opening history clears its early typing indicator', async () => {
  const c = await connected(req => { req.stalled = req.path.endsWith('limit=8'); });
  const ws = c.sockets[0];
  beat(ws);
  ws.event('message-add', {message: source});
  const opening = c.calls.find(req => req.path.endsWith('limit=8'));
  opening.responseText = JSON.stringify({items: [item(3, 'Already here')]});
  opening.onload();
  await tick();
  assert.ok(c.packets.some(p => p.TEXT === 'Already here'));
  assert.equal(status(c), undefined);
});

test('a late follow-up indicator also clears when the chat goes idle', async () => {
  const c = await connected();
  const ws = c.sockets[0];
  c.replies.push(item(3, 'First'));
  ws.event('message-add', {message: source});
  await tick();
  beat(ws);
  await tick();
  assert.equal(status(c).STATUS, 5);
  await c.poll(300000);
  assert.equal(status(c).STATUS, 0);
});

test('a rejected URL is never opened and a later trusted URL can recover', async () => {
  let first = true;
  const c = boot(signedIn(), req => {
    if (req.path === endpoint && first) {
      first = false;
      return {websocket_url: 'wss://untrusted.invalid/'};
    }
  }, true);
  await tick();
  assert.equal(c.sockets.length, 0);
  await c.poll(30000);
  assert.equal(c.sockets.length, 1);
  assert.match(c.sockets[0].url, /^wss:\/\/ws\.chatgpt\.com\//);
});

test('disconnecting during a socket retry cancels every timer', async () => {
  const c = boot(signedIn(), req => { if (req.path === endpoint) return {}; }, true);
  await tick();
  assert.ok([...c.timers.values()].includes(2000));
  await c.config({type: 'disconnect'});
  assert.equal(c.timers.size, 0);
  assert.equal(c.sockets.length, 0);
});

test('rapid disconnects back off, and a stable connection resets the delay', async () => {
  const c = await connected();
  c.sockets[0].onclose();
  await c.poll(2000);
  const now = Date.now();
  c.setTime(now);
  c.sockets[1].subscribe();
  await tick();
  c.sockets[1].onclose();
  await c.poll(4000);
  c.sockets[2].subscribe();
  await tick();
  c.setTime(now + 61000);
  c.sockets[2].onclose();
  await c.poll(2000);
  assert.equal(c.sockets.length, 4);
});
