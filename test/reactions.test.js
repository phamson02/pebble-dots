const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick} = require('./fixture');
const {open} = require('./watch');

const room = '/messaging/rooms/r';
const around = room + '/messages?limit=32&around=q';
const screen = async watch => (await watch.screen()).map(row => row.text);

async function ask(watch) {
  await watch.talk(300);
  await watch.press('select');
  await watch.settle();
}

async function conversation(t, {platform = 'emery', text = 'Test question'} = {}) {
  const watch = await open(t, platform);
  const questions = [];
  const phone = boot(signedIn(), ({path, body}) => {
    if (path === '/transcribe') return {text: questions.length ? 'Next ' + text : text};
    if (path === room + '/messages' && body) {
      const id = questions.length ? 'q2' : 'q';
      // Server time is deliberately unrelated to the phone and watch clocks.
      const question = {...item(3 + questions.length, body.content.text, true), id, request_id: body.request_id};
      questions.push(question);
      phone.history.unshift(question);
      return question;
    }
  }, true, platform, 'PKJS');
  await watch.link(phone);
  const socket = phone.sockets[0];
  socket.subscribe();
  await watch.settle();
  await ask(watch);
  assert.equal(questions.length, 1);
  const question = questions[0];
  async function react(emoji) {
    question.reactions = emoji ? {dot: emoji} : {};
    // One vibration has to end before the next.
    await watch.wait(300);
    socket.event('message-update', {message_id: question.id});
    await watch.settle();
  }
  return {watch, phone, socket, question, react};
}

test('only a Dot read receipt covering the question changes Sent to Read', async t => {
  const {watch, phone, socket, question} = await conversation(t);
  const receipt = async () => (await screen(watch)).filter(text => text === 'Sent' || text === 'Read');
  assert.deepEqual(await receipt(), ['Sent']);
  socket.event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await watch.settle();
  assert.ok(phone.packets.some(p => p.TURN === 1 && p.STATUS === 3));
  assert.deepEqual(await receipt(), ['Sent']);

  phone.room.read_receipts = [
    {account_user_id: 'me', last_read_at: question.created_at},
    {account_user_id: 'dot', last_read_at: new Date(Date.parse(question.created_at) - 1).toISOString()}
  ];
  socket.event('room-read-receipt');
  await watch.settle();
  assert.deepEqual(await receipt(), ['Sent']);
  phone.room.read_receipts[1].last_read_at = question.created_at;
  socket.event('room-read-receipt');
  await watch.settle();
  assert.ok(phone.packets.some(p => p.TURN === 1 && p.READ === 1));
  assert.deepEqual(await receipt(), ['Read']);
  await phone.poll(5000);
  await watch.settle();
  assert.equal(phone.packets.filter(p => p.STATUS !== undefined).at(-1).STATUS, 2);
  assert.deepEqual(await receipt(), ['Read']);

  await watch.hold('select');
  await ask(watch);
  assert.deepEqual(await receipt(), ['Sent']);
});

test('a reaction answers the watch question and later text can still arrive', async t => {
  const {watch, phone, socket, react} = await conversation(t);
  await react('👍');
  assert.ok(phone.calls.some(c => c.path === around));
  assert.ok(phone.packets.some(p => p.NUMBER === -1 && p.TURN === 1 && p.REACTION === '👍'));
  assert.ok((await screen(watch)).includes('👍'));
  // Neither the phone's five-minute timeout nor the watch's six-minute timeout should fire.
  await phone.poll(5 * 60000);
  for (let tens = 0; tens < 36; tens++) {
    await watch.wait(10000);
    await watch.settle();
  }
  assert.ok(!phone.packets.some(p => p.ERROR));
  // The nudges for a paused iOS app go on, up to their limit.
  assert.equal(watch.sent.filter(p => p.REFRESH).length, 30);
  assert.ok(!(await screen(watch)).some(text => text.includes('try again')));

  await react('🎉');
  assert.deepEqual((await screen(watch)).filter(text => ['👍', '🎉'].includes(text)), ['🎉']);
  await react(null);
  assert.ok(phone.packets.some(p => p.NUMBER === -1 && p.REACTION === ''));
  assert.ok(!(await screen(watch)).includes('🎉'));
  phone.replies.push(item(5, 'More details'));
  socket.event('message-add');
  await watch.settle();
  assert.ok((await screen(watch)).includes('More details'));
});

test('polling the echoed question picks up its reaction without duplicating the text', async t => {
  const {watch, phone, question} = await conversation(t);
  const echo = {...question, reactions: {me: '👍'}};
  phone.replies.push(echo);
  await phone.poll();
  await watch.settle();
  assert.ok((await screen(watch)).includes('Sent'));
  assert.ok(!(await screen(watch)).includes('👍'));
  echo.reactions.dot = '👍';
  await phone.poll();
  await watch.settle();
  const texts = await screen(watch);
  assert.equal(texts.filter(text => text === 'Test question').length, 1);
  assert.ok(texts.includes('👍'));
});

test('a reaction to an earlier question leaves the current question waiting', async t => {
  const {watch, phone, react} = await conversation(t);
  await watch.hold('select');
  await ask(watch);
  await react('👍');
  assert.ok(phone.packets.some(p => p.NUMBER === -1 && p.REACTION === '👍'));
  phone.replies.push(item(5, 'Second answer'));
  await watch.wait(10000);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.REFRESH), [{REFRESH: 2}]);
  assert.ok((await screen(watch)).includes('Second answer'));
});

test('history carries the Dot reaction on the last chunk of the question', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  phone.history.splice(0, 2,
    {...item(3, 'Earlier', true), reactions: {dot: '👍'}},
    {...item(2, 'Long '.repeat(100), true), reactions: {dot: '🎉'}});
  await watch.link(phone);
  await watch.press('back');
  const long = phone.packets.filter(p => p.TEXT && p.TEXT.startsWith('Long'));
  assert.deepEqual(long.map(p => p.REACTION), [undefined, '🎉']);
  assert.ok((await screen(watch)).includes('👍'));
});

test('a room cursor that races the POST is matched against its server time', async () => {
  let post;
  const phone = boot(signedIn(), req => {
    if (req.method === 'POST') {
      req.stalled = true;
      post = req;
    }
  }, true);
  await tick();
  const socket = phone.sockets[0];
  socket.subscribe();
  await tick();
  phone.ask(1);
  await tick();
  const created = new Date(3000).toISOString();
  phone.room.read_receipts = [{account_user_id: 'dot', last_read_at: created}];
  socket.event('room-read-receipt', {room_id: 'different'});
  await tick();
  assert.equal(phone.calls.filter(c => c.path === room).length, 1);
  socket.event('room-read-receipt');
  await tick();
  assert.ok(!phone.packets.some(p => p.READ));
  post.responseText = JSON.stringify({id: 'q', request_id: post.body.request_id, created_at: created});
  post.onload();
  await tick();
  assert.deepEqual(phone.packets.filter(p => p.READ).map(p => [p.TURN, p.READ]), [[1, 1]]);
});

test('an earlier forward read cannot roll back a targeted reaction or duplicate the question', async () => {
  let delayed;
  let hold = false;
  const phone = boot(signedIn(), req => {
    if (hold && req.path.includes('&after=')) {
      hold = false;
      req.stalled = true;
      delayed = req;
    }
  }, true);
  await tick();
  const socket = phone.sockets[0];
  socket.subscribe();
  phone.ask(1, 'One');
  await tick();
  const question = {...item(3, 'One', true), id: 'q'};
  phone.history.unshift({...question, reactions: {dot: '🔥'}});
  hold = true;
  socket.event('message-update', {message_id: 'q'});
  await tick();
  assert.equal(phone.packets.at(-1).REACTION, '🔥');
  delayed.responseText = JSON.stringify({items: [question]});
  delayed.onload();
  await tick();
  const reactions = phone.packets.filter(p => p.NUMBER === -1 && p.REACTION !== undefined);
  assert.deepEqual(reactions.map(p => p.REACTION), ['🔥']);
  assert.ok(!phone.packets.some(p => p.TEXT === 'One'));
});

test('a burst of updates during a targeted read applies the newest snapshot', async () => {
  let delayed;
  const phone = boot(signedIn(), req => {
    if (req.path === around && !delayed) {
      req.stalled = true;
      delayed = req;
    }
  }, true);
  await tick();
  const socket = phone.sockets[0];
  socket.subscribe();
  phone.ask(1, 'One');
  await tick();
  const question = {...item(3, 'One', true), id: 'q'};
  phone.history.unshift({...question, reactions: {dot: '🎉'}});
  for (let i = 0; i < 6; i++) socket.event('message-update', {message_id: 'q'});
  await tick();
  assert.equal(phone.calls.filter(c => c.path === around).length, 1);
  delayed.responseText = JSON.stringify({items: [{...question, reactions: {dot: '👍'}}]});
  delayed.onload();
  await tick();
  assert.equal(phone.calls.filter(c => c.path === around).length, 2);
  assert.deepEqual(phone.packets.filter(p => p.REACTION).map(p => p.REACTION), ['🎉']);
});

test('a missed notification is recovered even when the forward page omits the question', async t => {
  const {watch, phone, question} = await conversation(t);
  question.reactions = {dot: '👍'};
  phone.setTime(Date.now() + 12000);
  await phone.poll();
  await watch.settle();
  assert.ok(phone.calls.some(c => c.path === around));
  assert.ok((await screen(watch)).includes('👍'));
  assert.equal(phone.calls.filter(c => c.path === room + '/messages').length, 1);
});

test('a dropped reaction retries locally, then a replacement wins', async t => {
  const {watch, phone, react} = await conversation(t);
  phone.dropWhen(packet => packet.REACTION === '👍');
  await react('👍');
  for (let i = 1; i < 10; i++) await phone.poll(300);
  await watch.settle();
  assert.ok((await screen(watch)).some(line => line.includes('interrupted')));
  phone.dropWhen(() => false);
  await watch.press('select');
  await watch.settle();
  assert.ok((await screen(watch)).includes('👍'));
  await react('🎉');
  assert.deepEqual((await screen(watch)).filter(text => ['👍', '🎉'].includes(text)), ['🎉']);
  assert.equal(phone.calls.filter(c => c.path === room + '/messages').length, 1);
});

for (const platform of ['flint', 'gabbro']) {
  test('a reaction stays on the question across a later reply on ' + platform, async t => {
    const watch = await open(t, platform);
    const phone = boot(signedIn(), undefined, true, platform);
    await watch.link(phone);
    const socket = phone.sockets[0];
    socket.subscribe();
    await watch.settle();
    await ask(watch);
    phone.history.unshift({...item(3, 'Test question', true), id: 'q', reactions: {dot: '👍'}});
    socket.event('message-update', {message_id: 'q'});
    await watch.settle();
    assert.ok((await screen(watch)).includes('👍'));
    phone.replies.push(item(4, 'Done'));
    socket.event('message-add');
    await watch.settle();
    assert.ok((await screen(watch)).includes('Done'));
    assert.ok(!phone.packets.some(p => p.ERROR));
  });
}

test('an edit to a message from the Dot is not looked up for a reaction', async () => {
  const phone = boot(signedIn(), undefined, true);
  await tick();
  const socket = phone.sockets[0];
  socket.subscribe();
  await tick();
  phone.replies.push(item(4, 'Edited'));
  socket.event('message-update', {message: {id: '4', account_user_id: 'dot'}});
  await tick();
  assert.equal(phone.packets.at(-1).TEXT, 'Edited');
  assert.ok(!phone.calls.some(c => c.path.includes('around=')));
  socket.event('message-update', {message_id: '4'});
  await tick();
  assert.ok(phone.calls.some(c => c.path.includes('around=4')));
});

for (const platform of ['flint', 'emery', 'gabbro']) {
  for (const words of [2, 40]) {
    test(`a reaction to ${words} words shows and buzzes, and so does later text on ${platform}`, async t => {
      const text = 'words '.repeat(words).trim();
      const {watch, phone, socket, react} = await conversation(t, {platform, text});
      const {buzzes} = watch;
      await react('👍');
      assert.ok((await screen(watch)).includes('👍'));
      assert.equal(watch.buzzes, buzzes + 1);
      await react('🎉');
      assert.equal(watch.buzzes, buzzes + 1);
      await watch.wait(300);
      phone.replies.push(item(5, 'More details'));
      socket.event('message-add');
      await watch.settle();
      const height = {flint: 168, emery: 228, gabbro: 260}[platform];
      const reply = (await watch.screen()).find(row => row.text === 'More details');
      assert.ok(reply && reply.y + 24 <= height, 'The reply is off screen');
      assert.equal(watch.buzzes, buzzes + 2);
    });
  }
}

test('a reaction after a text reply buzzes too, but a change to it does not', async t => {
  const {watch, phone, socket, react} = await conversation(t);
  phone.replies.push(item(5, 'Done'));
  socket.event('message-add');
  await watch.settle();
  const {buzzes} = watch;
  await react('👍');
  assert.equal(watch.buzzes, buzzes + 1);
  await react('🎉');
  await react('');
  assert.equal(watch.buzzes, buzzes + 1);
  assert.ok((await screen(watch)).includes('Done'));
});

test('a reaction from the history does not buzz', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  phone.history.unshift({...item(3, 'Earlier', true), reactions: {dot: '👍'}});
  await watch.link(phone);
  assert.ok((await screen(watch)).includes('👍'));
  assert.equal(watch.buzzes, 0);
});

for (const platform of ['flint', 'emery', 'gabbro']) {
  test('a reaction shows on the left below the question, like a reply, on ' + platform, async t => {
    const {watch, phone, socket, react} = await conversation(t, {platform});
    await react('👍');
    const rows = await watch.screen();
    const question = rows.find(row => row.text === 'Test question');
    const reaction = rows.find(row => row.text === '👍');
    assert.ok(reaction.y > question.y);
    assert.equal(reaction.align, 'left');
    assert.ok(reaction.x < question.x);
    phone.replies.push(item(5, 'Done'));
    socket.event('message-add');
    await watch.settle();
    const later = await watch.screen();
    assert.ok(later.find(row => row.text === 'Done').y > later.find(row => row.text === '👍').y);
  });
}

for (const platform of ['flint', 'emery', 'gabbro']) {
  for (const emoji of ['👍', '']) {
    test(`a new question shows after ${emoji ? 'a reaction' : 'no answer'} on ${platform}`, async t => {
      const {watch, phone, react} = await conversation(t, {platform, text: 'words '.repeat(20).trim()});
      if (emoji) await react(emoji);
      await watch.hold('select');
      await ask(watch);
      assert.equal(phone.calls.filter(c => c.path === room + '/messages' && c.body).length, 2);
      const rows = await watch.screen();
      const question = rows.find(row => row.text.startsWith('Next'));
      const height = {flint: 168, emery: 228, gabbro: 260}[platform];
      const sent = rows.find(row => row.text === 'Sent');
      // A question that fills the screen shows from its start.
      assert.ok(question && (sent ? sent.y + 18 <= height : question.y < 30), 'The question is off screen');
    });
  }
}

test('typing that stops after a reaction does not stop the nudges for a paused iOS app', async t => {
  const {watch, phone, socket, react} = await conversation(t);
  await react('👍');
  socket.event('is-responding-heartbeat', {source: {account_user_id: 'dot'}});
  await watch.settle();
  await phone.poll(5000);
  await watch.settle();
  assert.deepEqual(phone.packets.filter(p => p.STATUS !== undefined).slice(-2).map(p => p.STATUS), [5, 0]);
  phone.replies.push(item(5, 'More details'));
  await watch.wait(10000);
  await watch.settle();
  assert.ok((await screen(watch)).includes('More details'));
});

test('a paused iOS app still fetches the text after a reaction, and then gets no more nudges', async t => {
  const {watch, phone, react} = await conversation(t);
  await react('👍');
  phone.replies.push(item(5, 'More details'));
  await watch.wait(10000);
  await watch.settle();
  assert.ok((await screen(watch)).includes('More details'));
  await watch.wait(60000);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.REFRESH), [{REFRESH: 1}]);
});
