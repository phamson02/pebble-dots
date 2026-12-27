const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick, topic} = require('./fixture');

async function startLive(override) {
  const c = boot(signedIn(), override, true);
  await tick();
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
  assert.equal(c.packets.at(-1).STATUS, 4);
  ws.subscribe();
  await tick();
  assert.equal(ws.sent[0].command.type, 'connect');
  assert.deepEqual(ws.sent[1], {id: 2, command: {type:'subscribe', topic_id:topic}});
  const count = c.calls.length, n = c.packets.length;
  ws.onmessage({data:'malformed'});
  ws.event('is-responding-heartbeat', {...heartbeat, room_id:'other'});
  ws.event('is-responding-heartbeat', {source:{account_user_id:'me'}});
  ws.event('message-add', {room_id:'other'});
  assert.equal(c.calls.length, count);
  assert.equal(c.packets.length, n);
  ws.event('is-responding-heartbeat', heartbeat);
  ws.event('is-responding-heartbeat', heartbeat);
  await tick();
  assert.equal(c.packets.length, n + 1);
  assert.equal(c.packets.at(-1).STATUS, 3);
  await c.poll(5000);
  assert.equal(c.packets.at(-1).STATUS, 2);
  c.replies.push(item(4, 'Quick reply'));
  ws.event('message-add', {message: {account_user_id:'dot'}});
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Quick reply');
  assert.match(c.calls.at(-1).path, /after=2$/);
  c.replies.push(item(5, 'Follow-up'));
  const data = JSON.stringify([{type:'message', topic_id:topic, payload:{
    type:'calpico-message-update', payload:{room:{id:'r'}}
  }}]);
  ws.onmessage({data: new TextEncoder().encode(data).buffer});
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Follow-up');
  const delivered = c.packets.length;
  ws.event('is-responding-heartbeat', heartbeat);
  ws.event('message-update');
  await tick();
  assert.equal(c.packets.length, delivered + 1);
  assert.equal(c.packets.at(-1).STATUS, 5);
  await c.poll(5000);
  assert.equal(c.packets.at(-1).STATUS, 0);
  assert.ok(!JSON.stringify([c.packets, ws.sent, ...c.storage.values()]).includes(ws.url));
  await c.config({type:'disconnect'});
  assert.ok(ws.closed);
  assert.equal(c.timers.size, 0);
});

test('a dropped socket falls back to polling, resubscribes, then outlives a quiet spell', async () => {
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
  assert.equal(c.packets.at(-1).TEXT, 'Before acknowledgement');
  assert.equal(c.calls.filter(x => x.method === 'POST').length, 1);
  const answer = c.packets.at(-1).NUMBER;
  c.replies.length = 0;
  await c.poll(300000);
  assert.ok(!second.closed);
  assert.match(c.calls.at(-1).path, /after=6$/);
  c.replies.push(item(7, 'Much later'));
  second.event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Much later');
  assert.equal(c.packets.at(-1).NUMBER, answer + 1);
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

test('a new question keeps the socket and the read in flight, and disconnect closes it', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.replies.push(item(4, 'Late reply'));
  ws.event('message-add');
  c.ask(2);
  const stale = ws.onmessage;
  await tick();
  assert.equal(c.sockets.length, 1);
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'Late reply').map(p => p.TURN), [1]);
  assert.equal(c.packets.at(-1).TURN, 2);
  assert.equal(c.packets.at(-1).STATUS, 2);
  await c.config({type:'disconnect'});
  assert.ok(ws.closed);
  assert.equal(c.timers.size, 0);
  const before = c.calls.length;
  stale({data:JSON.stringify([{type:'message', topic_id:topic, payload:{
    type:'calpico-message-add', payload:{room_id:'r'}
  }}])});
  assert.equal(c.calls.length, before);
});

test('messages arrive without a question, as a new reply that later edits replace', async () => {
  const c = boot(signedIn(), undefined, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  assert.match(c.calls.at(-1).path, /after=2$/);
  c.sockets[0].event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  assert.equal(c.packets.some(p => 'STATUS' in p), false);
  c.replies.push(item(4, 'Reminder'));
  c.sockets[0].event('message-add');
  await tick();
  const {TEXT, TURN, NUMBER} = c.packets.at(-1);
  assert.deepEqual([TEXT, TURN, NUMBER], ['Reminder', 0, 3]);
  c.replies[0] = item(4, 'Reminder: stretch');
  c.sockets[0].event('message-update');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Reminder: stretch');
  assert.equal(c.packets.at(-1).NUMBER, 3);
  c.replies.length = 0;
  c.ask(1);
  await tick();
  c.replies.push(item(8, 'Answer'));
  c.sockets[0].event('message-add');
  await tick();
  assert.deepEqual([c.packets.at(-1).TEXT, c.packets.at(-1).TURN, c.packets.at(-1).NUMBER], ['Answer', 1, 4]);
});

test('messages sent from another device appear in order, between the replies', async () => {
  const c = boot(signedIn(), undefined, true);
  await tick();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  const news = () => c.packets.filter(p => p.KIND > 1).map(p => [p.KIND, p.NUMBER, p.TEXT]);
  c.replies.push(item(4, 'From my phone', true));
  ws.event('message-add', {message: {account_user_id: 'me'}});
  await tick();
  c.replies.push(item(5, 'One moment'));
  ws.event('message-add', {message: {account_user_id: 'dot'}});
  await tick();
  assert.match(c.calls.at(-1).path, /after=2$/);
  c.replies.push(item(6, 'Here it is'));
  ws.event('message-add', {message: {account_user_id: 'dot'}});
  await tick();
  assert.match(c.calls.at(-1).path, /after=4$/);
  assert.deepEqual(news(), [[3, 3, 'From my phone'], [2, 4, 'One moment'], [2, 5, 'Here it is']]);
  c.replies.push(item(7, 'Thanks', true), item(8, 'Any time'));
  ws.event('message-add');
  await tick();
  assert.deepEqual(news().slice(3), [[3, 6, 'Thanks'], [2, 7, 'Any time']]);
});

test('messages sent in a row stay separate', async () => {
  const c = boot(signedIn(), undefined, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  c.replies.push(item(4, 'One', true));
  c.sockets[0].event('message-add');
  await tick();
  c.replies.push(item(5, 'Two', true), item(6, 'Three', true));
  c.sockets[0].event('message-add');
  await tick();
  const news = c.packets.filter(p => p.KIND > 1).map(p => [p.KIND, p.NUMBER, p.TEXT]);
  assert.deepEqual(news, [[3, 3, 'One'], [3, 4, 'Two'], [3, 5, 'Three']]);
});

test('earlier messages in a row stay separate on both sides', async () => {
  const c = boot(signedIn());
  c.history.splice(0, 2, item(4, 'Part two'), item(3, 'Part one'), item(2, 'Two', true), item(1, 'One', true));
  await tick();
  const history = c.packets.filter(p => p.TEXT).map(p => [p.KIND, p.TEXT]);
  assert.deepEqual(history, [[1, 'Part two'], [1, 'Part one'], [0, 'Two'], [0, 'One']]);
});

test('a message from another device does not end the wait for an answer', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.replies.push(item(4, 'Also this', true));
  ws.event('message-add', {message: {account_user_id: 'me'}});
  await tick();
  ws.event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 3);
  c.replies.push(item(5, 'Both done'));
  ws.event('message-add');
  await tick();
  assert.deepEqual([c.packets.at(-1).TEXT, c.packets.at(-1).KIND, c.packets.at(-1).TURN], ['Both done', 2, 1]);
});

test('after a failed send, messages keep arriving and the question is not shown twice', async () => {
  let sent;
  const c = boot(signedIn(), req => {
    if (req.method !== 'POST') return;
    sent = req.body.request_id;
    req.status = 503;
  }, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  c.ask(1);
  await tick();
  assert.match(c.packets.at(-1).ERROR, /temporarily/);
  c.replies.push({...item(4, 'Question', true), request_id: sent}, item(5, 'It did arrive'));
  c.sockets[0].event('message-add');
  await tick();
  const news = c.packets.filter(p => p.KIND > 1);
  assert.deepEqual(news.map(p => [p.TEXT, p.TURN]), [['It did arrive', 1]]);
});

test('reading without a live connection checks once a minute and survives being offline', async () => {
  let offline = false;
  const c = boot(signedIn(), req => { if (offline) req.status = 503; });
  await tick();
  offline = true;
  for (let i = 0; i < 4; i++) await c.poll(60000);
  assert.equal(c.packets.some(p => p.ERROR), false);
  offline = false;
  c.replies.push(item(4, 'Back online'));
  await c.poll(60000);
  assert.equal(c.packets.at(-1).TEXT, 'Back online');
});

test('a late answer still arrives after Dots gives up waiting', async () => {
  const c = await startLive();
  c.sockets[0].subscribe();
  await tick();
  await c.poll(300000);
  assert.match(c.packets.at(-1).ERROR, /No answer yet/);
  c.replies.push(item(4, 'Sorry, took a while'));
  c.sockets[0].event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Sorry, took a while');
  assert.equal(c.packets.at(-1).TURN, 1);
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
  assert.equal(c.packets.at(-1).TEXT, 'Silent socket');
});

test('typing during a send survives acknowledgement but expires without a fresh signal', async () => {
  const c = boot(signedIn(), undefined, true);
  await tick();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.ask(1);
  ws.event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 3);
  await c.poll(5000);
  assert.equal(c.packets.at(-1).STATUS, 2);
});

test('polling, live, typing and dropped sockets produce distinct watch states', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  assert.equal(c.packets.at(-1).STATUS, 4);
  ws.subscribe();
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 2);
  ws.event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 3);
  ws.onerror();
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 4);
  c.replies.push(item(6, 'Arrived'));
  await c.poll();
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'Arrived');
  const n = c.packets.length;
  c.sockets[1].subscribe();
  await tick();
  assert.equal(c.packets.length, n);
});

test('a follow-up needs a fresh heartbeat and clears when the next message arrives', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.replies.push(item(6, 'Quick answer'));
  ws.event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Quick answer');
  const source = {account_user_id: 'dot'};
  ws.event('is-responding-heartbeat', {source});
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 5);
  await c.poll(5000);
  assert.equal(c.packets.at(-1).STATUS, 0);
  ws.event('is-responding-heartbeat', {source});
  c.replies.push(item(7, 'More detail'));
  ws.event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'More detail');
  assert.ok(![...c.timers.values()].includes(5000));
});

test('a follow-up that starts while the answer is still being read keeps its indicator', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  const source = {account_user_id: 'dot'};
  ws.subscribe();
  ws.event('is-responding-heartbeat', {source});
  await tick();
  c.replies.push(item(6, 'Quick answer'));
  ws.event('message-add');
  ws.event('is-responding-heartbeat', {source});
  await tick();
  assert.equal(c.packets.at(-2).TEXT, 'Quick answer');
  assert.equal(c.packets.at(-1).STATUS, 5);
  c.replies.push(item(7, 'More detail'));
  ws.event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'More detail');
});

test('the typing indicator follows the messages sent before it', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.replies.push(item(6, 'From my phone', true), item(7, 'One'), item(8, 'Two'));
  ws.event('message-add');
  ws.event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await tick();
  assert.equal(c.packets.at(-2).TEXT, 'Two');
  assert.equal(c.packets.at(-1).STATUS, 5);
});

test('typing stays on through the mixed signals ChatGPT sends while the Dot works', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  const source = {account_user_id: 'dot'};
  const beat = extra => { ws.event('is-responding-heartbeat', {source, ...extra}); return tick(); };
  const statuses = () => c.packets.filter(p => p.STATUS !== undefined).map(p => p.STATUS);
  ws.subscribe();
  await tick();
  const before = statuses().length;
  await beat({typing: true});
  await beat({typing: false, progress: {}});
  await beat({typing: true});
  c.replies.push(item(6, 'Quick answer'));
  ws.event('message-add');
  await tick();
  await beat({typing: false});
  await beat({typing: true});
  await beat({typing: false, progress: {}});
  await beat({typing: true});
  assert.deepEqual(statuses().slice(before), [3, 5]);
  await c.poll(5000);
  assert.deepEqual(statuses().slice(before), [3, 5, 0]);
});

test('progress on a follow-up shows as typing until its message arrives', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  const source = {account_user_id: 'dot'};
  const beat = inline => {
    ws.event('is-responding-heartbeat', {source, typing: false, progress: {inline}});
    return tick();
  };
  const statuses = () => c.packets.filter(p => p.STATUS !== undefined).map(p => p.STATUS);
  ws.subscribe();
  await tick();
  const before = statuses().length;
  c.replies.push(item(6, 'Let me look'));
  ws.event('message-add');
  await tick();
  await beat(null);
  assert.deepEqual(statuses().slice(before), []);
  await beat({emoji: '🔍'});
  await beat({emoji: '🔍'});
  ws.event('is-responding-heartbeat', {source});
  await tick();
  assert.deepEqual(statuses().slice(before), [5]);
  assert.equal(c.packets.at(-1).EMOJI, '🔍');
  await beat({emoji: '✈️'});
  assert.equal(c.packets.at(-1).EMOJI, '✈');
  ws.event('is-responding-heartbeat', {source, progress: {inline: null}});
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 5);
  assert.equal(c.packets.at(-1).EMOJI, undefined);
  c.replies.push(item(7, 'Found it'));
  ws.event('message-add');
  await tick();
  await beat(null);
  assert.equal(c.packets.at(-1).TEXT, 'Found it');
  assert.ok(![...c.timers.values()].includes(5000));
});

test('typing shows without a question from the watch', async () => {
  const c = boot(signedIn(), undefined, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  c.sockets[0].event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 5);
});

test('accepts a legacy subscription reply and rejects wrong or missing topic IDs', async () => {
  for (const [reply, accepted] of [
    [{type: 'subscribe', topic}, true],
    [{type: 'subscribe', topic_id: 'other', topic}, false],
    [{type: 'subscribe'}, false],
    [{type: 'connect', topic_id: topic}, false]
  ]) {
    const c = await startLive();
    const socket = c.sockets[0];
    socket.onopen();
    socket.frames([{id: 2, reply}]);
    await tick();
    assert.equal(!!socket.closed, !accepted);
    assert.equal(c.packets.at(-1).STATUS, accepted ? 2 : 4);
  }
});

test('questions can be sent before the answers, and every answer arrives once', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.ask(2, 'And another');
  await tick();
  c.ask(3, 'One more');
  await tick();
  assert.deepEqual(c.calls.filter(x => x.method === 'POST').map(x => x.body.content.text),
    ['Question', 'And another', 'One more']);
  assert.deepEqual([c.packets.at(-1).TURN, c.packets.at(-1).STATUS], [3, 2]);
  for (const [id, text] of [[4, 'First'], [5, 'Second'], [6, 'Third']]) {
    c.replies.push(item(id, text));
    ws.event('message-add');
    await tick();
  }
  assert.deepEqual(c.packets.filter(p => p.KIND === 2).map(p => p.TEXT), ['First', 'Second', 'Third']);
  assert.equal(c.packets.some(p => p.ERROR), false);
});

test('an edit to an earlier answer does not end the wait for the next one', async () => {
  const c = await startLive();
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  c.replies.push(item(4, 'Firts'));
  ws.event('message-add');
  await tick();
  const answer = c.packets.at(-1).NUMBER;
  c.ask(2);
  await tick();
  c.replies[0] = item(4, 'First');
  ws.event('message-update');
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'First').map(p => [p.NUMBER, p.TURN]), [[answer, 1]]);
  assert.deepEqual([c.packets.at(-1).TURN, c.packets.at(-1).STATUS], [2, 2]);
});

test('a failed question stays failed when the answer to an earlier one arrives', async () => {
  let fail = false;
  const c = await startLive(req => { if (fail && req.method === 'POST') req.status = 429; });
  const ws = c.sockets[0];
  ws.subscribe();
  await tick();
  fail = true;
  c.ask(2);
  await tick();
  assert.match(c.packets.at(-1).ERROR, /rate limit/);
  assert.equal(c.packets.at(-1).TURN, 2);
  c.replies.push(item(4, 'First'));
  ws.event('message-add');
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'First').map(p => p.TURN), [1]);
  assert.equal(c.packets.find(p => p.TEXT === 'First').AFTER, undefined);
  fail = false;
  c.ask(2);
  await tick();
  assert.deepEqual([c.packets.at(-1).TURN, c.packets.at(-1).STATUS], [2, 2]);
});

test('messages arrive after a question that failed before the opening history', async () => {
  let opening;
  const c = boot(signedIn(), req => {
    if (req.path.endsWith('limit=8')) {
      req.stalled = true;
      opening = req;
    }
    if (req.method === 'POST') req.status = 429;
  }, true);
  await tick();
  c.sockets[0].subscribe();
  c.ask(1);
  await tick();
  opening.responseText = JSON.stringify({items: c.history});
  opening.onload();
  await tick();
  c.replies.push(item(4, 'Reminder'));
  c.sockets[0].event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Reminder');
});

test('an answer that comes before the next question is sent is not lost while history loads', async () => {
  const held = [];
  const c = boot(signedIn(), req => {
    if (!req.path.endsWith('limit=8') && req.method !== 'POST') return;
    req.stalled = true;
    held.push(req);
  }, true);
  const finish = (req, result) => {
    req.responseText = JSON.stringify(result);
    req.onload();
    return tick();
  };
  await tick();
  c.sockets[0].subscribe();
  c.ask(1, 'One');
  await tick();
  c.ask(2, 'Two');
  await tick();
  const [opening, first, second] = held;
  const one = {...item(3, 'One', true), request_id: first.body.request_id};
  const two = {...item(5, 'Two', true), request_id: second.body.request_id};
  await finish(first, one);
  c.replies.push(one, item(4, 'First answer'), two);
  await finish(second, two);
  await finish(opening, {items: [two, item(4, 'First answer'), one, ...c.history]});
  assert.match(c.calls.at(-1).path, /after=3$/);
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'First answer').map(p => p.TURN), [1]);
  c.replies.push(item(6, 'Second answer'));
  c.receive({REFRESH: 2});
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'Second answer').map(p => p.TURN), [2]);
});

test('a reply before the second receipt does not end the second wait', async () => {
  const questions = [];
  const c = boot(signedIn(), req => {
    if (req.method !== 'POST') return;
    const question = {...item(questions.length ? 5 : 3, req.body.content.text, true), request_id: req.body.request_id};
    questions.push(question);
    return question;
  });
  await tick();
  c.ask(1, 'One');
  await tick();
  c.ask(2, 'Two');
  await tick();
  c.replies.push(questions[0], item(4, 'First'), questions[1]);
  await c.poll();
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'First').map(p => p.TURN), [1]);
  assert.deepEqual([c.packets.at(-1).TURN, c.packets.at(-1).STATUS], [2, 4]);
  c.replies.push(item(6, 'Second'));
  await c.poll();
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'Second').map(p => p.TURN), [2]);
  assert.equal(questions.length, 2);
});

async function overlapReadWithSecondSend() {
  let pause = false;
  let held;
  const c = await startLive(req => {
    if (pause && req.path.includes('&after=')) {
      pause = false;
      req.stalled = true;
      held = req;
    }
  });
  pause = true;
  await c.poll();
  c.ask(2, 'Second');
  await tick();
  return {c, held};
}

test('a read in flight keeps its question when the next send finishes first', async () => {
  const {c, held} = await overlapReadWithSecondSend();
  held.responseText = JSON.stringify({items: [item(4, 'First')]});
  held.onload();
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'First').map(p => [p.TURN, p.AFTER]), [[1, -1]]);
  c.replies.push(item(6, 'Second'));
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'Second');
});

test('a failed read from the previous question cannot fail the new wait', async () => {
  const {c, held} = await overlapReadWithSecondSend();
  held.status = 429;
  held.onload();
  await tick();
  assert.equal(c.packets.some(p => p.ERROR), false);
  c.replies.push(item(6, 'Second answer'));
  await c.poll();
  assert.equal(c.packets.at(-1).TURN, 2);
  assert.equal(c.packets.at(-1).TEXT, 'Second answer');
});

test('a failed opening is tried again when live updates connect', async () => {
  let offline = true;
  const room = {id: 'r', member: 'dot', name: 'Juniper', color: 'coral'};
  const c = boot(signedIn().set('dots.room', JSON.stringify(room)), req => { if (offline) req.status = 0; }, true);
  await tick();
  assert.equal(c.packets.at(-1).MORE, -1);
  offline = false;
  await c.poll(2000);
  c.sockets[0].subscribe();
  await tick();
  assert.equal(c.packets.at(-1).MORE, 0);
  c.replies.push(item(4, 'Reminder'));
  c.sockets[0].event('message-add');
  await tick();
  assert.equal(c.packets.at(-1).TEXT, 'Reminder');
});

test('one failed check does not end the wait, whatever the outage looks like', async () => {
  for (const status of [0, 408, 500, 502, 503]) {
    let fail = false;
    const c = await startLive(req => { if (fail) req.status = status; });
    fail = true;
    await c.poll();
    fail = false;
    c.replies.push(item(4, 'Answer'));
    await c.poll();
    assert.equal(c.packets.at(-1).TEXT, 'Answer');
    assert.equal(c.packets.some(p => p.ERROR), false);
  }
});

test('an edit past the cut still changes what Read aloud says', async () => {
  const c = boot(signedIn(), undefined, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  c.replies.push(item(4, 'x'.repeat(3100)));
  c.sockets[0].event('message-add');
  await tick();
  c.replies[0] = item(4, 'x'.repeat(3100) + ' end');
  c.sockets[0].event('message-update');
  await tick();
  c.speak(c.packets.at(-1).NUMBER);
  await tick();
  assert.match(c.calls.at(-1).body.message_parts[0], / end$/);
});

test('a watch question edited elsewhere keeps its original turn without a request ID', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1, 'Hello');
  await tick();
  c.replies.push({...item(3, 'Hello again', true), id: 'q'});
  await c.poll();
  const edit = c.packets.find(p => p.TEXT === 'Hello again');
  assert.deepEqual([edit.NUMBER, edit.TURN], [-1, 1]);
});

test('three consecutive failed reads end the wait without losing a late reply', async () => {
  let offline = false;
  const c = await startLive(req => { if (offline) req.status = 503; });
  offline = true;
  await c.poll();
  await c.poll();
  assert.ok(!c.packets.some(p => p.ERROR));
  await c.poll();
  assert.match(c.packets.at(-1).ERROR, /temporarily/);
  offline = false;
  c.replies.push(item(4, 'Late reply'));
  await c.poll(60000);
  assert.equal(c.packets.at(-1).TEXT, 'Late reply');
});

test('an earlier answer goes above a question that is still being sent', async () => {
  let post;
  const c = boot(signedIn(), req => {
    if (req.method !== 'POST') return;
    if (req.body.content.text === 'Two') {
      req.stalled = true;
      post = req;
    }
    return {id: '3', request_id: req.body.request_id};
  }, true);
  await tick();
  c.sockets[0].subscribe();
  await tick();
  c.ask(1, 'One');
  await tick();
  c.ask(2, 'Two');
  await tick();
  c.replies.push(item(4, 'First'));
  c.sockets[0].event('message-add');
  await tick();
  const first = c.packets.find(p => p.TEXT === 'First');
  assert.deepEqual([first.TURN, first.AFTER], [1, -1]);
  post.responseText = JSON.stringify({id: '5', request_id: post.body.request_id});
  post.onload();
  await tick();
  assert.deepEqual(JSON.parse(c.storage.get('dots.recent')).turns.map(turn => turn.text),
    ['Two', 'First', 'One', 'Hello']);
});
