const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, metadata, signedIn, tick} = require('./fixture');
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

async function answer(watch, phone, message, ms) {
  phone.replies.push(message);
  await phone.poll(ms);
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

test('a recording is sent even if the previous answer arrives first', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  // The last sound of the second question is still on its way to the phone.
  await watch.hold('select');
  await speak(watch);
  phone.replies.push(item(4, 'First answer'));
  await phone.poll();
  await watch.receive();
  await watch.settle();
  assert.equal(posts(phone).length, 2);
});

test('a late transcript is not taken for the next recording', async t => {
  const calls = [];
  const watch = await open(t);
  const phone = boot(signedIn(), request => {
    if (request.path !== '/transcribe') return;
    calls.push(request);
    if (calls.length === 1) request.stalled = true;
    return {text: 'Question ' + calls.length};
  });
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  // The watch gives up on it, and the last sound of the next question is still on its way.
  await watch.wait(90000);
  await watch.press('select');
  await speak(watch);
  calls[0].responseText = JSON.stringify({text: 'Question 1'});
  calls[0].onload();
  await watch.receive();
  await watch.settle();
  assert.deepEqual((await chat(watch)).at(-1), 'You: Question 2');
});

test('an edit to an earlier answer does not end the wait', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(4, 'First'));
  await watch.hold('select');
  await speak(watch);
  await watch.settle();
  phone.dropWhen(p => p.TEXT === 'First answer');
  phone.replies[0] = item(4, 'First answer');
  await phone.poll();
  for (let attempt = 1; attempt < 10; attempt++) await phone.poll(300);
  await watch.settle();
  assert.ok(!(await watch.screen()).some(({text}) => text.includes('interrupted')));
  phone.dropWhen(() => false);
  await phone.poll(5000);
  await watch.settle();
  await watch.wait(6 * 60000);
  // Select asks again, and doesn't start another recording.
  await watch.press('select');
  assert.ok(!(await watch.screen()).some(({text}) => text === 'Back to cancel'));
});

// Asks a question, and then starts the phone again while Dots stays open on the watch.
async function restartPhone(t, history) {
  const storage = signedIn();
  const start = question => {
    const phone = boot(storage, ({path, body}) =>
      path.endsWith('/messages') && body && {id: question, request_id: body.request_id});
    phone.history.splice(0, 2, ...history);
    return phone;
  };
  const watch = await open(t);
  let phone = start('5');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(6, 'First answer'));
  history.unshift(item(6, 'First answer'), item(5, 'Test question', true));
  phone = start('7');
  await watch.link(phone);
  return {watch, phone};
}

test('messages keep their order and sender when the phone starts again', async t => {
  const {watch} = await restartPhone(t, [item(2, 'Hello'), item(1, 'Hi', true)]);
  await watch.press('up');
  assert.deepEqual(await chat(watch),
    ['You: Hi', 'Dot: Hello', 'You: Test question', 'Dot: First answer']);
});

test('the first answer after the phone starts again is shown', async t => {
  // Both times, the phone sends four messages and then an answer. They fill the screen, so the watch
  // doesn't ask for more.
  const {watch, phone} = await restartPhone(t, [4, 3, 2, 1].map(id => item(id, 'Long\n'.repeat(5) + id)));
  await watch.hold('select');
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(8, 'Second answer'));
  assert.equal((await chat(watch)).at(-1), 'Dot: Second answer');
});

test('a question is not sent to another Dot after the chat changes', async t => {
  const storage = signedIn();
  storage.set('dots.room', JSON.stringify({id: 'old', member: 'dot', name: 'Juniper'}));
  let offline = true;
  const watch = await open(t);
  const phone = boot(storage, request => {
    if (offline && request.path === '/tbo/primary') request.status = 503;
    if (request.path.startsWith('/messaging/rooms/old/')) return {items: []};
  });
  await watch.link(phone);
  offline = false;
  await speak(watch);
  await watch.settle();
  assert.deepEqual(await chat(watch), ['You: Hi', 'Dot: Hello']);
  assert.match((await watch.screen()).at(-1).text, /^Chat changed/);
  await watch.press('select');
  await watch.settle();
  assert.equal(posts(phone).length, 0);
});

test('a question asked before the phone starts again is not asked twice', async t => {
  const storage = signedIn();
  const watch = await open(t);
  const phones = [boot(storage)];
  await watch.link(phones[0]);
  await speak(watch);
  await watch.settle();
  phones.push(boot(storage));
  await watch.link(phones[1]);
  await answer(watch, phones[1], item(4, 'Test answer'), 60000);
  await watch.wait(6 * 60000);
  assert.equal((await chat(watch)).at(-1), 'Dot: Test answer');
  assert.ok(!(await watch.screen()).some(({text}) => text.startsWith('No reply')));
  await watch.press('select');
  await watch.settle();
  assert.equal(posts(phones[1]).length, 0);
});

test('when the sign-in ends, the wait ends and Select does not listen', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await phone.config({type: 'disconnect'});
  await watch.settle();
  assert.match((await watch.screen()).at(-1).text, /^Open Dots settings/);
  await watch.press('select');
  assert.equal((await watch.screen()).at(-1).text, 'Open Dots settings in Pebble.');

  const restarted = boot(phone.storage);
  await watch.link(restarted);
  await restarted.config({type: 'begin'});
  await watch.settle();
  await restarted.poll(5000);
  await watch.settle();
  assert.ok((await chat(watch)).length);
  assert.ok(!(await watch.screen()).some(({text}) => text.startsWith('Open Dots settings')));
});

test('the dots of a follow-up stop when the phone is gone', async t => {
  const watch = await open(t);
  const phone = boot(signedIn(), undefined, true);
  await watch.link(phone);
  phone.sockets[0].subscribe();
  const dot = {source: {account_user_id: 'dot'}};
  await speak(watch);
  await watch.settle();
  phone.replies.push(item(4, 'Test answer'));
  phone.sockets[0].event('message-add');
  await watch.settle();
  // The time shows beside the Dot's eyes, and only while nobody is typing.
  const time = async () => (await watch.screen()).some(({align, text}) =>
    align === 'left' && /^\d\d:\d\d$/.test(text));
  phone.sockets[0].event('is-responding-heartbeat', dot);
  await watch.settle();
  assert.equal(await time(), false);
  await watch.wait(6 * 60000);
  assert.equal(await time(), true);
});

test('an edited answer replaces the old one when memory runs out', async t => {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(4, 'Room '.repeat(30).trim()));
  await watch.setFreeMemory(4200);
  phone.replies[0] = item(4, 'More '.repeat(30).trim());
  await phone.poll();
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: ' + 'More '.repeat(30).trim());
});

test('the newest answer shows when Dots opens, even if the saved messages fill the memory', async t => {
  const text = id => id + ' text'.repeat(20);
  const storage = signedIn();
  storage.set('dots.room', JSON.stringify({id: 'r', member: 'dot', name: 'Juniper'}));
  storage.set('dots.recent', JSON.stringify({room: 'r', turns: [4, 3, 2, 1].map(id =>
    ({id: String(id), mine: id % 2 === 1, text: text(id), time: id, options: []}))}));
  const watch = await open(t, 'flint');
  await watch.press('back');
  await watch.setFreeMemory(4600);
  const phone = boot(storage, undefined, false, 'flint');
  phone.history.splice(0, 2, ...[6, 5, 4, 3, 2, 1].map(id => item(id, text(id), id % 2 === 1)));
  await watch.link(phone);
  for (let i = 0; i < 10; i++) await watch.press('down');
  assert.match((await chat(watch)).at(-1), /^Dot: 6 /);
});

test('an error shows on a round screen before there are any messages', async t => {
  const watch = await open(t, 'gabbro');
  await watch.talk(10000);
  assert.match((await watch.screen()).at(-1).text, /^Check your phone connection/);
});

test('a question that is as wide as a round screen shows above its answer', async t => {
  const watch = await open(t, 'gabbro');
  const phone = boot(signedIn(), ({path}) => path === '/transcribe' && {text: 'Is it dry today'}, false, 'gabbro');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(4, 'Test answer'));
  assert.deepEqual(await chat(watch), ['You: Is it dry today', 'Dot: Test answer']);
});

test('the full text on a round screen does not end with an empty page', async t => {
  const watch = await open(t, 'gabbro');
  const phone = boot(signedIn(), undefined, false, 'gabbro');
  // These lines fill the last page exactly.
  phone.history.splice(0, 2, item(3, Array(64).fill('Line').join('\n')));
  await watch.link(phone);
  await watch.press('back');
  await watch.press('select');
  for (let i = 0; i < 6; i++) await watch.press('down');
  const [{y}] = await watch.screen();
  assert.ok(y + 64 * 18 > 14);
});

const picker = (id, text, options) =>
  Object.assign(item(id, text), {message_metadata: {option_picker: {options}}});

test('the text below a small row starts under its emoji', async t => {
  const watch = await open(t, 'flint', 0);
  const phone = boot(signedIn(), undefined, false, 'flint');
  const items = [{title: 'Milk', emoji: '⏰'}];
  phone.history.unshift(Object.assign(item(3, ''), {content: {text: '', attachments: [{type: 'post', messages: [{
    content: {parts: []},
    metadata: {model_dil_v2: {fallbackMarkdown: '- Milk\n\nWhich one first?',
      appData: {opGenui: {componentResults: {x: {state: {items}}}}}}}
  }]}]}}));
  await watch.link(phone);
  await watch.press('back');
  const screen = await watch.screen();
  const top = text => screen.find(row => row.text.trim() === text).y;
  assert.ok(top('Which one first?') >= top('⏰') + 28);
});

test('a long suggested reply shows all its words', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  const option = 'Remind me about this again tomorrow morning at nine';
  phone.history.unshift(picker(3, 'Shall I?', [option]));
  await watch.link(phone);
  await watch.press('back');
  assert.equal((await chat(watch)).at(-1), 'Dot: ' + option);
});

test('a tap does not send a suggested reply that is cut off', async t => {
  // A round screen leaves it out at row 34. The other screen shows only its top.
  for (const [platform, words, ups, y] of [['gabbro', 1, 0, 34], ['emery', 45, 2, 226]]) {
    const watch = await open(t, platform);
    const phone = boot(signedIn(), undefined, false, platform);
    phone.history.splice(0, 2, item(4, 'Word'), picker(3, 'Word '.repeat(words).trim(), ['Yes']));
    await watch.link(phone);
    await watch.press('back');
    for (let i = 0; i < ups; i++) await watch.press('up');
    await watch.tap(y);
    await watch.settle();
    assert.equal(posts(phone).length, 0, platform);
  }
});

// Starts to read a message aloud. The phone has only sent the first piece of the sound.
async function startReading(t) {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  phone.speak(1);
  await tick();
  phone.calls.at(-1).receive(5500);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.receive();
  return {watch, phone};
}

test('the speaker closes when no more sound comes', async t => {
  const {watch} = await startReading(t);
  assert.deepEqual(await watch.wait(60000), [['7600']]);
});

test('a piece of sound that arrives twice plays once', async t => {
  const {watch, phone} = await startReading(t);
  // Repeating the first piece would only start the stream again.
  const first = phone.packets.at(-1);
  const second = {...first, INDEX: 1, TRANSFER: first.TRANSFER + 1};
  phone.packets.push(second, second);
  await watch.receive();
  assert.deepEqual(await watch.wait(60000), [['15200']]);
});

test('the app menu keeps the name of the Dot until the phone sends one', async t => {
  assert.deepEqual(await (await open(t)).close(), []);
  const watch = await open(t);
  await watch.link(boot(signedIn()));
  assert.deepEqual(await watch.close(), ['glance']);
});

test('a tap cannot send a reply hidden by the narrower part of a round screen', async t => {
  const watch = await open(t, 'gabbro');
  const phone = boot(signedIn(), undefined, false, 'gabbro');
  const option = 'Please remind me soon';
  const card = picker(2, 'Body\nBody\nBody\nBody', [option]);
  phone.history.splice(0, 2, item(3, 'new'), card, item(1, 'old\nold\nold'));
  await watch.link(phone);
  await watch.press('back');
  await watch.press('up');
  await watch.press('up');
  assert.ok(!(await watch.screen()).some(({text}) => text === option));
  await watch.tap(155);
  await watch.settle();
  assert.equal(posts(phone).length, 0);
});
