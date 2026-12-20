const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick} = require('./fixture');

const shown = c => c.packets.filter(p => p.TEXT).map(p => p.TEXT);
const remembered = (id, turns) => {
  const storage = signedIn();
  if (turns) storage.set('dots.recent', JSON.stringify({room: id, turns}));
  storage.set('dots.room', JSON.stringify({id, member: 'dot', name: 'Juniper'}));
  return storage;
};

test('opening sends the latest four messages, then older ones ten at a time', async () => {
  const c = boot(signedIn());
  c.history.length = 0;
  for (let id = 20; id; id--) c.history.push(item(id, 'Message ' + id));
  await tick();
  assert.deepEqual(shown(c), ['Message 20', 'Message 19', 'Message 18', 'Message 17']);
  assert.ok(c.calls.some(call => call.path.endsWith('/messages?limit=8')));
  assert.equal(c.packets.at(-1).MORE, 1);
  c.older();
  await tick();
  assert.match(c.calls.at(-1).path, /limit=14&before=17$/);
  assert.equal(shown(c).length, 14);
  assert.equal(shown(c).at(-1), 'Message 7');
  c.older();
  await tick();
  assert.equal(shown(c).at(-1), 'Message 1');
  assert.equal(c.packets.at(-1).MORE, 0);
});

test('older messages load when the newest ones have nothing to show', async () => {
  const c = boot(signedIn());
  c.history.length = 0;
  for (let id = 10; id; id--) c.history.push(item(id, id > 2 ? '' : 'Message ' + id));
  await tick();
  assert.deepEqual(shown(c), []);
  assert.equal(c.packets.at(-1).MORE, 1);
  c.older();
  await tick();
  assert.deepEqual(shown(c), ['Message 2', 'Message 1']);
});

test('a remembered chat opens without waiting to find the Dot, until disconnecting', async () => {
  const c = boot(remembered('r'), req => { if (req.path.startsWith('/tbo')) req.status = 503; });
  await tick();
  assert.deepEqual(shown(c), ['Hello', 'Hi']);
  assert.equal(c.packets.some(p => p.MORE === -1), false);
  assert.ok(c.storage.has('dots.recent'));
  await c.config({type: 'disconnect'});
  assert.equal(c.storage.has('dots.room'), false);
  assert.equal(c.storage.has('dots.recent'), false);
});

test('after switching Dots, questions and answers use the new chat', async () => {
  const c = boot(remembered('old'), req => {
    if (req.path.startsWith('/messaging/rooms/old/')) return {items: []};
  });
  await tick();
  assert.equal(JSON.parse(c.storage.get('dots.room')).id, 'r');
  c.ask(1);
  await tick();
  c.replies.push(item(4, 'From the new Dot'));
  await c.poll();
  assert.ok(c.calls.some(x => x.method === 'POST' && x.path === '/messaging/rooms/r/messages'));
  assert.equal(c.packets.filter(p => p.TEXT).at(-1).TEXT, 'From the new Dot');
});

const messages = (from, to) => {
  const result = [];
  for (let id = from; id >= to; id--) result.push(item(id, 'Message ' + id));
  return result;
};
const kept = (from, to) => messages(from, to).map(({id, content: {text}}) =>
  ({id, mine: false, text, drawn: text, options: []}));
const opening = req => req.path.endsWith('limit=8');

test('the last messages show before ChatGPT answers', async () => {
  const c = boot(remembered('r', kept(6, 3)), req => { req.stalled = opening(req); });
  await tick();
  assert.deepEqual(shown(c), ['Message 6', 'Message 5', 'Message 4', 'Message 3']);
  assert.ok(c.packets.some(p => p.MORE === 1));
  c.speak(c.packets.find(p => p.TEXT).NUMBER);
  await tick();
  assert.deepEqual(c.calls.at(-1).body.message_parts, ['Message 6']);
});

test('kept messages stay when they are still the latest', async () => {
  const c = boot(remembered('r', kept(6, 3)));
  c.history.splice(0, 2, ...messages(6, 1));
  await tick();
  assert.equal(shown(c).length, 4);
  assert.equal(c.packets.some(p => p.CLEAR), false);
  c.older();
  await tick();
  assert.deepEqual(shown(c).slice(4), ['Message 2', 'Message 1']);
});

test('the opening page inserts only missing messages after the preview', async () => {
  const c = boot(remembered('r', kept(4, 1)));
  c.history.splice(0, 2, ...messages(6, 1));
  await tick();
  assert.equal(c.packets.some(p => p.CLEAR), false);
  const cached = c.packets.find(p => p.TEXT === 'Message 4');
  const added = c.packets.filter(p => p.TEXT).slice(4);
  assert.deepEqual(added.map(p => [p.TEXT, p.AFTER]), [
    ['Message 6', cached.NUMBER], ['Message 5', cached.NUMBER]
  ]);
  assert.equal(JSON.parse(c.storage.get('dots.recent')).turns[0].text, 'Message 6');
  c.older();
  await tick();
  assert.equal(shown(c).length, 6);
  assert.equal(c.packets.at(-1).MORE, 0);
});

test('an edited preview keeps its number and read-aloud action', async () => {
  const turns = kept(6, 3);
  turns[0].drawn = turns[0].text = 'Old text';
  const c = boot(remembered('r', turns));
  c.history.splice(0, 2, ...messages(6, 1));
  await tick();
  const packets = c.packets.filter(p => p.TEXT);
  assert.deepEqual(shown(c).slice(4), ['Message 6']);
  assert.equal(packets[0].NUMBER, packets[4].NUMBER);
  assert.equal(c.packets.some(p => p.CLEAR), false);
  c.speak(packets[0].NUMBER);
  await tick();
  assert.deepEqual(c.calls.at(-1).body.message_parts, ['Message 6']);
});

test('a question and its answer are kept for the next opening', async () => {
  const c = boot(remembered('r'));
  await tick();
  c.ask(1);
  await tick();
  c.replies.push(item(4, 'Answer'));
  await c.poll();
  const next = boot(c.storage, req => { req.stalled = opening(req); });
  await tick();
  assert.deepEqual(shown(next), ['Answer', 'Question', 'Hello', 'Hi']);
});

test('without a connection, the kept messages stay and older ones follow them', async () => {
  const c = boot(remembered('r', kept(6, 3)), req => { if (opening(req)) req.status = 503; });
  c.history.splice(0, 2, ...messages(6, 1));
  await tick();
  assert.equal(shown(c).length, 4);
  assert.ok(c.packets.some(p => p.MORE === -1));
  c.ask(1);
  await tick();
  c.older();
  await tick();
  assert.deepEqual(shown(c).slice(4), ['Message 2', 'Message 1']);
});

test('messages kept from another Dot are not shown', async () => {
  const storage = remembered('r');
  storage.set('dots.recent', JSON.stringify({room: 'old', turns: kept(6, 3)}));
  const c = boot(storage);
  await tick();
  assert.deepEqual(shown(c), ['Hello', 'Hi']);
});

function previousChat() {
  const choice = {...kept(11, 11)[0], drawn: 'Message 11\x1eYes', options: ['Yes']};
  return remembered('old', [choice]);
}

test('switching Dots replaces the preview and starts history in the verified chat', async () => {
  const c = boot(previousChat(), req => {
    if (req.path.startsWith('/messaging/rooms/old/')) {
      req.stalled = true;
      return {items: []};
    }
  });
  c.history.splice(0, 2, ...messages(6, 1));
  await tick();
  const clear = c.packets.findIndex(p => p.CLEAR);
  assert.ok(clear >= 0);
  const previous = c.calls.find(req => req.path.startsWith('/messaging/rooms/old/'));
  const count = c.packets.length;
  previous.responseText = JSON.stringify({items: [item(15, 'Late message')]});
  previous.onload();
  await tick();
  assert.equal(c.packets.length, count);
  const fresh = c.packets.slice(clear).filter(p => p.TEXT);
  assert.deepEqual(fresh.map(p => p.TEXT), ['Message 6', 'Message 5', 'Message 4', 'Message 3']);
  assert.equal(JSON.parse(c.storage.get('dots.recent')).room, 'r');
  c.older();
  await tick();
  assert.match(c.calls.at(-1).path, /rooms\/r\/messages\?limit=14&before=3$/);
  const old = c.packets.find(p => p.TEXT).NUMBER;
  c.speak(old);
  c.ask(1, 'Yes', old);
  await tick();
  assert.equal(c.calls.some(req => req.method === 'POST'), false);
  assert.match(c.packets.at(-1).ERROR, /changed/);
});

test('a choice made during verification never crosses into a different chat', async () => {
  const c = boot(previousChat(), req => {
    if (req.path === '/tbo/primary') req.stalled = true;
    if (req.path.includes('/old/messages?limit=8')) {
      const prompt = item(11, 'Message 11');
      prompt.message_metadata = {option_picker: {options: ['Yes']}};
      return {items: [prompt]};
    }
    if (req.path.startsWith('/messaging/rooms/old/')) return {items: []};
  });
  await tick();
  assert.equal(c.packets.some(p => p.CLEAR), false);
  const choice = c.packets.find(p => p.TEXT);
  c.ask(1, 'Yes', choice.NUMBER);
  const primary = c.calls.find(req => req.path === '/tbo/primary');
  primary.responseText = JSON.stringify({selection: {
    available: true, messaging_room_id: 'r', aeon_id: 'a', thread_id: 't'
  }});
  primary.onload();
  await tick();
  assert.equal(c.calls.some(req => req.method === 'POST'), false);
  assert.ok(c.packets.some(p => p.TURN === 1 && p.ERROR));
  assert.equal(c.packets.at(-1).MORE, 0);
});

test('a missing preview message is recovered even when the server has the same history', async () => {
  const c = boot(remembered('r', kept(4, 1)));
  c.history.splice(0, 2, ...messages(4, 1));
  let dropped = 0;
  c.dropWhen(p => p.TEXT === 'Message 3' && dropped++ < 10);
  await tick();
  for (let attempt = 1; attempt < 10; attempt++) await c.poll(300);
  assert.equal(c.packets.some(p => p.CLEAR), false);
  assert.deepEqual(shown(c), ['Message 4', 'Message 3', 'Message 2', 'Message 1']);
  const numbers = c.attempts.filter(p => p.TEXT === 'Message 3').map(p => p.NUMBER);
  assert.equal(numbers.length, 11);
  assert.equal(new Set(numbers).size, 1);
  assert.equal(c.packets.at(-1).MORE, 0);
});

test('switching chats retries a lost clear before showing any new messages', async () => {
  const c = boot(previousChat(), req => {
    if (req.path.startsWith('/messaging/rooms/old/')) return {items: []};
  });
  c.dropWhen(p => p.CLEAR);
  await tick();
  for (let attempt = 1; attempt < 10; attempt++) await c.poll(300);
  assert.equal(c.packets.at(-1).MORE, -1);
  assert.equal(shown(c).includes('Hello'), false);
  c.dropWhen(() => false);
  c.older();
  await tick();
  const clear = c.packets.findIndex(p => p.CLEAR);
  assert.ok(clear >= 0);
  assert.deepEqual(c.packets.slice(clear).filter(p => p.TEXT).map(p => p.TEXT), ['Hello', 'Hi']);
});

function completeOpening(c, items) {
  const request = c.calls.find(opening);
  request.responseText = JSON.stringify({items});
  request.onload();
  return tick();
}

function dictate(c, turn) {
  c.startAudio();
  c.audio(new Int16Array(2000).fill(500));
  c.submit(turn);
  return tick();
}

test('a transcript can finish while the opening page is reaching the watch', async () => {
  const c = boot(remembered('r', kept(4, 1)));
  c.history.splice(0, 2, ...messages(5, 1));
  c.dropWhen(p => p.TEXT === 'Message 5');
  await tick();
  await dictate(c, 1);
  assert.equal(c.calls.filter(r => r.path.endsWith('/messages')).length, 1);
  c.dropWhen(() => false);
  await c.poll(300);
  assert.equal(c.packets.filter(p => p.QUESTION).length, 1);
  assert.equal(c.packets.some(p => p.ERROR || p.CLEAR), false);
});

test('after a lost refresh three questions send before scrolling and the retry preserves replies', async () => {
  let id = 5;
  const c = boot(remembered('r', kept(4, 1)), req => {
    if (req.method === 'POST' && req.path.endsWith('/messages')) {
      return {id: String(++id), request_id: req.body.request_id};
    }
  });
  c.history.splice(0, 2, ...messages(5, 1));
  c.dropWhen(p => p.CLEAR || p.TEXT === 'Message 5');
  await tick();
  for (let attempt = 1; attempt < 10; attempt++) await c.poll(300);
  assert.equal(c.packets.at(-1).MORE, -1);
  c.dropWhen(() => false);
  for (let turn = 1; turn <= 3; turn++) {
    await dictate(c, turn);
    c.replies.push(item(++id, 'Answer ' + turn));
    await c.poll();
  }
  const posts = c.calls.filter(r => r.method === 'POST' && r.path.endsWith('/messages'));
  assert.equal(posts.length, 3);
  assert.equal(new Set(posts.map(p => p.body.request_id)).size, 3);
  assert.deepEqual(c.packets.filter(p => p.KIND === 2).map(p => p.TURN), [1, 2, 3]);
  const count = c.packets.length;
  c.older();
  await tick();
  assert.equal(c.attempts.some(p => p.CLEAR || p.ERROR), false);
  const retry = c.packets.slice(count).filter(p => p.TEXT);
  assert.deepEqual(retry.map(p => p.TEXT), ['Message 5']);
  assert.equal(retry[0].AFTER, c.packets.find(p => p.TEXT === 'Message 4').NUMBER);
  assert.deepEqual(JSON.parse(c.storage.get('dots.recent')).turns.map(t => t.id), ['11', '10', '9', '8']);
});

test('a delayed opening page fills the gap before the question and its live reply', async () => {
  const c = boot(remembered('r', kept(4, 1)), req => { req.stalled = opening(req); });
  await tick();
  await dictate(c, 1);
  c.replies.push(item(7, 'Answer'));
  await c.poll();
  await completeOpening(c, messages(5, 1));
  const added = c.packets.filter(p => p.TEXT === 'Message 5');
  assert.equal(added.length, 1);
  assert.equal(added[0].AFTER, c.packets.find(p => p.TEXT === 'Message 4').NUMBER);
  assert.equal(c.packets.some(p => p.CLEAR || p.ERROR), false);
  assert.deepEqual(JSON.parse(c.storage.get('dots.recent')).turns.map(t => t.id), ['7', 'q', '5', '4']);
});

test('non-overlapping pages fill the gap back to the saved messages without duplicates', async () => {
  const c = boot(remembered('r', kept(4, 1)));
  c.history.splice(0, 2, ...messages(12, 1));
  await tick();
  c.older();
  await tick();
  const packets = c.packets.filter(p => p.TEXT);
  assert.equal(packets.length, 12);
  assert.equal(new Set(packets.map(p => p.NUMBER)).size, 12);
  assert.ok(packets.slice(4).every(p => p.AFTER === packets[0].NUMBER));
  assert.equal(c.packets.at(-1).MORE, 0);
});

test('only an explicit deletion retires a cached message and its actions', async () => {
  const c = boot(remembered('r', kept(4, 1)));
  const removed = {...item(3, 'Message 3'), deleted_at: '2026-01-01T12:00:00Z'};
  c.history.splice(0, 2, item(5, 'New'), item(4, 'Message 4'), removed, item(2, 'Message 2'));
  await tick();
  const old = c.packets.find(p => p.TEXT === 'Message 3').NUMBER;
  assert.deepEqual(c.packets.filter(p => p.REMOVE).map(p => p.REMOVE), [old]);
  assert.deepEqual(JSON.parse(c.storage.get('dots.recent')).turns.map(t => t.id), ['5', '4', '2', '1']);
  c.ask(1, 'Yes', old);
  await tick();
  assert.equal(c.calls.some(req => req.method === 'POST'), false);
});

test('an opening receipt can confirm a stalled send and the reply still arrives once', async () => {
  const c = boot(remembered('r', kept(4, 1)), req => {
    req.stalled = opening(req) || req.path.endsWith('/messages');
  });
  await tick();
  await dictate(c, 1);
  const post = c.calls.find(r => r.path.endsWith('/messages'));
  const receipt = {...item(6, 'Test question', true), request_id: post.body.request_id};
  const answer = item(7, 'Already answered');
  c.replies.push(receipt, answer);
  await completeOpening(c, [answer, receipt, ...messages(5, 1)]);
  post.responseText = JSON.stringify(receipt);
  post.onload();
  await tick();
  assert.equal(c.calls.filter(r => r.path.endsWith('/messages')).length, 1);
  assert.equal(c.packets.filter(p => p.QUESTION).length, 1);
  assert.equal(shown(c).includes('Test question'), false);
  assert.deepEqual(c.packets.filter(p => p.TEXT === 'Already answered').map(p => p.TURN), [1]);
  assert.deepEqual(JSON.parse(c.storage.get('dots.recent')).turns.map(t => t.id), ['7', '6', '5', '4']);
});

test('a cached choice still addresses its original message during an overlapping refresh', async () => {
  const cached = kept(4, 1);
  cached[0].options = ['Yes'];
  cached[0].drawn = 'Message 4\x1eYes';
  const c = boot(remembered('r', cached));
  c.history.splice(0, 2, ...messages(5, 1));
  c.history[1].message_metadata = {option_picker: {options: ['Yes']}};
  c.dropWhen(p => p.TEXT === 'Message 5');
  await tick();
  const choice = c.packets.find(p => p.TEXT === cached[0].drawn);
  c.ask(1, 'Yes', choice.NUMBER);
  await tick();
  const post = c.calls.find(r => r.method === 'POST');
  assert.deepEqual(post.body.reply_to, {message_id: '4'});
  assert.deepEqual(post.body.message_metadata, {option_picker: {selection: 0}});
});

test('a lost acknowledgement for the first cached message still gives the next one an anchor', async () => {
  const c = boot(remembered('r', kept(4, 1)));
  c.history.splice(0, 2, ...messages(5, 1));
  let drops = 0;
  c.dropWhen(p => p.TEXT === 'Message 4' && drops++ < 10);
  await tick();
  for (let attempt = 1; attempt < 10; attempt++) await c.poll(300);
  const first = c.attempts.find(p => p.TEXT === 'Message 4');
  assert.equal(c.packets.find(p => p.TEXT === 'Message 5').AFTER, first.NUMBER);
  assert.equal(c.packets.find(p => p.TEXT === 'Message 4').NUMBER, first.NUMBER);
  assert.equal(c.packets.some(p => p.CLEAR), false);
});
