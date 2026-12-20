const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick, topic} = require('./fixture');

async function startLive(override) {
  const c = boot(signedIn(), override, true);
  await tick();
  assert.equal(c.sockets.length, 0);
  c.ask(1);
  await tick();
  return c;
}

test('live notifications use the signed ChatGPT socket and verified room only', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  assert.match(ws.url, /^wss:\/\/ws\.chatgpt\.com\//);
  const heartbeat = {source: {account_user_id: 'dot'}};
  ws.event('is-responding-heartbeat', heartbeat);
  assert.equal(c.packets.at(-1).STATUS, 2);
  ws.subscribe();
  await tick();
  assert.equal(ws.sent[0].command.type, 'connect');
  assert.deepEqual(ws.sent[1], {id: 2, command: {type:'subscribe', topic_id:topic}});
  const count = c.calls.length, n = c.packets.length;
  ws.onmessage({data:'malformed'});
  ws.event('is-responding-heartbeat', {...heartbeat, room_id:'other'});
  ws.event('is-responding-heartbeat', {source:{account_user_id:'me'}});
  ws.event('message-add', {room_id:'other'});
  ws.event('message-add', {message:{account_user_id:'me'}});
  assert.equal(c.calls.length, count);
  assert.equal(c.packets.length, n);
  ws.event('is-responding-heartbeat', heartbeat);
  ws.event('is-responding-heartbeat', heartbeat);
  await tick();
  assert.equal(c.packets.length, n + 1);
  assert.equal(c.packets.at(-1).STATUS, 3);
  await c.poll(10000);
  assert.equal(c.packets.at(-1).STATUS, 2);
  c.replies.push(item(4, 'Quick reply'));
  ws.event('message-add', {message: {account_user_id:'dot'}});
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Quick reply');
  assert.match(c.calls.at(-1).path, /after=q$/);
  c.replies.push(item(5, 'Follow-up'));
  const data = JSON.stringify([{type:'message', topic_id:topic, payload:{
    type:'calpico-message-update', payload:{room:{id:'r'}}
  }}]);
  ws.onmessage({data: new TextEncoder().encode(data).buffer});
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Quick reply\nFollow-up');
  const delivered = c.packets.length;
  ws.event('is-responding-heartbeat', heartbeat);
  ws.event('message-update');
  await tick();
  assert.equal(c.packets.length, delivered);
  assert.ok(!JSON.stringify([c.packets, ws.sent, ...c.storage.values()]).includes(ws.url));
  await c.config({type:'disconnect'});
  assert.ok(ws.closed);
  assert.equal(c.timers.size, 0);
});

test('a dropped socket falls back to polling and resubscribes with a fresh URL', async () => {
  const c = await startLive();
  const first = c.sockets[0];
  first.subscribe();
  await tick();
  first.onerror();
  await tick();
  assert.ok(first.closed);
  c.replies.push(item(5, 'During reconnect'));
  await c.poll();
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'During reconnect');
  const second = c.sockets[1];
  assert.notEqual(first.url, second.url);
  c.replies.push(item(6, 'Before acknowledgement'));
  second.subscribe();
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'During reconnect\nBefore acknowledgement');
  assert.equal(c.calls.filter(x => x.method === 'POST').length, 1);
  await c.poll(300000);
  assert.ok(second.closed);
  assert.equal(c.timers.size, 0);
});

test('rejects foreign socket URLs, keeps reading answers via HTTPS', async () => {
  for (const url of ['ws://ws.chatgpt.com/', 'wss://ws.chatgpt.com.evil.invalid/', 'wss://ws.chatgpt.com@evil.invalid/']) {
    const c = await startLive(req => req.path === '/celsius/ws/user' ? {websocket_url:url} : null);
    assert.equal(c.sockets.length, 0);
    c.replies.push(item(5, 'Fallback'));
    await c.poll();
    assert.equal(c.packets.at(-1).TEXT, 'Fallback');
  }
});

test('replacing a turn ignores stale signals and disconnect cancels pending retries', async () => {
  const c = await startLive();
  const first = c.sockets[0];
  first.subscribe();
  await tick();
  const stale = first.onmessage;
  c.ask(2);
  await tick();
  assert.ok(first.closed);
  const before = c.calls.length;
  stale({data:JSON.stringify([{type:'message', topic_id:topic, payload:{
    type:'calpico-message-add', payload:{room_id:'r'}
  }}])});
  assert.equal(c.calls.length, before);
  await c.poll(12000);
  assert.ok(c.sockets[1].closed);
  await c.config({type:'disconnect'});
  assert.equal(c.timers.size, 0);
});

test('a burst of live signals queues only one extra read', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  const count = c.calls.length;
  ws.subscribe();
  for (let i = 0; i < 10; i++) ws.event('message-add');
  assert.equal(c.calls.length, count + 1);
  await tick();
  assert.equal(c.calls.length, count + 2);
  c.replies.push(item(4, 'Delayed text'));
  await c.poll(500);
  assert.equal(c.packets.at(-1).TEXT, 'Delayed text');
  c.replies.push(item(5, 'Silent socket'));
  await c.poll(15000);
  assert.equal(c.packets.at(-1).TEXT, 'Delayed text\nSilent socket');
});
