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

test('an old question that got longer does not move the newest one', async t => {
  const storage = signedIn();
  storage.set('dots.room', JSON.stringify({id: 'r', member: 'dot', name: 'Juniper'}));
  const messages = [[4, 'Two'], [3, 'Question two'], [2, 'One'], [1, 'Short']];
  storage.set('dots.recent', JSON.stringify({room: 'r', turns: messages.map(([id, text]) =>
    ({id: String(id), mine: id % 2 === 1, text, time: id, options: []}))}));
  const watch = await open(t);
  await watch.press('back');
  const phone = boot(storage);
  messages[3][1] = 'Much longer '.repeat(30).trim();
  phone.history.splice(0, 2, ...messages.map(([id, text]) => item(id, text, id % 2 === 1)));
  await watch.link(phone);
  assert.deepEqual(await chat(watch), ['You: Question two', 'Dot: Two']);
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

test('a tap does not send a suggested reply of a message that is left out', async t => {
  const watch = await open(t, 'gabbro', 0);
  const phone = boot(signedIn(), undefined, false, 'gabbro');
  phone.history.splice(0, 2, picker(3, 'Word '.repeat(60).trim(), ['Yes', 'No']), item(1, 'Hi', true));
  await watch.link(phone);
  await watch.press('back');
  await watch.press('down');
  await watch.press('down');
  assert.deepEqual((await watch.screen()).map(({text}) => text), ['New message']);
  await watch.tap(54);
  await watch.settle();
  assert.equal(posts(phone).length, 0);
});

// Starts to read a message aloud. The phone has only sent the first piece of the sound.
async function startReading(t) {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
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

test('a reading that stays silent too long fails once, and the phone stops too', async t => {
  const {watch, phone} = await startReading(t);
  const recording = phone.calls.at(-1);
  await watch.wait(31000);
  assert.equal(watch.alarms, 1);
  // The phone can notice at the same time.
  phone.packets.push({READING: 1, SPEAK: 1});
  await watch.receive();
  assert.equal(watch.alarms, 1);
  await watch.settle();
  const sent = phone.packets.length;
  recording.receive(100, true);
  await tick();
  await phone.poll(50);
  assert.ok(recording.cancelled);
  assert.equal(phone.packets.length, sent);
  // A new reading can fail again, but not because of the old one.
  await watch.wait(5500);
  await watch.act('Read aloud');
  phone.packets.push({READING: 1, SPEAK: 1});
  await watch.settle();
  assert.equal(watch.alarms, 1);
  phone.calls.at(-1).breakOff();
  await watch.settle();
  assert.equal(watch.alarms, 2);
});

test('an acknowledgement that comes after the speaker closed does not cut the sound off silently', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  phone.holdWhen(p => p.SOUND);
  await watch.act('Read aloud');
  await watch.settle();
  phone.calls.at(-1).receive(11000, true);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.receive();
  await watch.wait(32000);
  assert.equal(watch.alarms, 1);
  phone.holdWhen(() => false);
  phone.acknowledge();
  await watch.settle();
  // The late pieces neither play nor fail a second time.
  assert.deepEqual(await watch.wait(60000), []);
  assert.equal(watch.alarms, 1);
});

test('a failure that arrives twice is felt once', async t => {
  const {watch, phone} = await startReading(t);
  phone.calls.at(-1).breakOff();
  await watch.receive();
  assert.equal(watch.alarms, 1);
  // The phone sends it again if the acknowledgement is lost.
  phone.packets.push(phone.packets.at(-1));
  await watch.receive();
  assert.equal(watch.alarms, 1);
});

for (const [how, end, alarms] of [
  ['the watch gives up', watch => watch.wait(31000), 1],
  ['a new recording starts', watch => watch.hold('select'), 0]
]) {
  test('the phone stops reading even if the first stop is lost when ' + how, async t => {
    const {watch, phone} = await startReading(t);
    const recording = phone.calls.at(-1);
    await end(watch);
    assert.deepEqual(await watch.failSend(), {SPEAK: 0, READING: 1});
    if (!alarms) await watch.press('back');
    recording.receive(5500);
    await tick();
    await phone.poll(50);
    await phone.poll(50);
    await watch.settle();
    assert.deepEqual(watch.sent.at(-1), {SPEAK: 0, READING: 1});
    recording.receive(100);
    await tick();
    assert.ok(recording.cancelled);
    assert.equal(watch.alarms, alarms);
  });
}

test('a reading that a recording interrupts before its first sound never plays', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
  const recording = phone.calls.at(-1);
  await watch.hold('select');
  assert.deepEqual(await watch.failSend(), {SPEAK: 0, READING: 1});
  await watch.press('back');
  recording.receive(5500);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.settle();
  assert.ok(phone.packets.some(p => p.SOUND));
  assert.deepEqual(await watch.wait(60000), []);
  assert.equal(watch.alarms, 0);
  recording.receive(100);
  await tick();
  assert.ok(recording.cancelled);
});

for (const [how, stop] of [
  ['Stop reading', watch => watch.act('Stop reading')],
  ['a new recording', watch => watch.hold('select')]
]) {
  test(how + ' cuts off the last sound that the speaker still has', async t => {
    const {watch, phone} = await startReading(t);
    phone.calls.at(-1).receive(100, true);
    await tick();
    await phone.poll(50);
    await phone.poll(50);
    await watch.receive();
    assert.deepEqual(await watch.wait(100), []);
    assert.deepEqual(await stop(watch), [['11200']]);
    assert.equal(watch.alarms, 0);
  });
}

test('a reading that already plays goes on when the acknowledgement of its request is lost', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  watch.deliverPending();
  await tick();
  const recording = phone.calls.at(-1);
  recording.receive(5500);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.receive();
  assert.equal((await watch.failSend()).READING, 1);
  recording.receive(100, true);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.receive();
  assert.deepEqual(await watch.wait(1000), [['11200']]);
  assert.equal(watch.alarms, 0);
});

test('a reading that never makes a sound fails once, and the phone stops too', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
  const recording = phone.calls.at(-1);
  await watch.wait(29000);
  assert.equal(watch.alarms, 0);
  await watch.wait(2000);
  assert.equal(watch.alarms, 1);
  await watch.settle();
  assert.deepEqual(watch.sent.at(-1), {SPEAK: 0, READING: 1});
  recording.receive(100);
  await tick();
  assert.ok(recording.cancelled);
  await watch.wait(60000);
  assert.equal(watch.alarms, 1);
});

test('a reading that starts late plays for as long as any other', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
  await watch.wait(25000);
  phone.calls.at(-1).receive(5500);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.receive();
  await watch.wait(10000);
  assert.equal(watch.alarms, 0);
  assert.deepEqual(await watch.wait(21000), [['7600']]);
  assert.equal(watch.alarms, 1);
});

async function notice(watch) {
  // It waits until the menu has closed.
  await watch.wait(500);
  return (await watch.screen()).map(row => row.text).find(text => /aloud/.test(text));
}

test('a request to read that never arrives says so on the screen', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  // The watch hasn't noticed yet that the phone is gone.
  await watch.failSend();
  assert.match(await notice(watch), /^Couldn't read aloud/);
  assert.equal(watch.alarms, 1);
  await watch.press('back');
  assert.equal(await notice(watch), undefined);
});

test('a failed reading does not cover a new recording', async t => {
  const {watch, phone} = await startReading(t);
  phone.calls.at(-1).breakOff();
  await watch.settle();
  await watch.hold('select');
  assert.equal(await notice(watch), undefined);
});

test('a reading that fails on the phone says so on the screen', async t => {
  const {watch, phone} = await startReading(t);
  phone.calls.at(-1).breakOff();
  await watch.settle();
  assert.match(await notice(watch), /^Couldn't read aloud/);
});

test('Read aloud says that it failed when the watch is still sending', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.act('Read aloud');
  assert.match(await notice(watch), /^Couldn't read aloud/);
  assert.equal(watch.alarms, 1);
});

test('a request to read that gets lost fails, and ends the reading before it', async t => {
  const {watch, phone} = await startReading(t);
  const recording = phone.calls.at(-1);
  await watch.act('Read aloud');
  assert.equal((await watch.failSend()).READING, 2);
  assert.equal(watch.alarms, 1);
  recording.receive(5500);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.settle();
  assert.equal(watch.sent.at(-1).SPEAK, 0);
  recording.receive(100);
  await tick();
  assert.ok(recording.cancelled);
  assert.deepEqual(await watch.wait(60000), []);
  assert.equal(watch.alarms, 1);
});

test('a reading that plays to its end does not fail', async t => {
  const {watch, phone} = await startReading(t);
  phone.calls.at(-1).receive(100, true);
  await tick();
  await phone.poll(50);
  await phone.poll(50);
  await watch.receive();
  await watch.wait(60000);
  assert.equal(watch.alarms, 0);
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

test('tapping a visible suggestion sends the option under the finger', async t => {
  for (const platform of ['emery', 'gabbro']) {
    const watch = await open(t, platform);
    const phone = boot(signedIn(), undefined, false, platform);
    const option = 'Please remind me soon';
    phone.history.splice(0, 2, picker(2, 'Later?', ['No', option]));
    await watch.link(phone);
    await watch.press('back');
    const button = (await watch.screen()).find(({text}) => text === option);
    await watch.tap(button.y + 8);
    await watch.settle();
    assert.deepEqual(posts(phone).map(p => p.body.message_metadata.option_picker.selection), [1]);
  }
});

test('editing an evicted reply cannot put it below a newer question', async t => {
  const watch = await open(t, 'flint');
  let count = 0;
  const phone = boot(signedIn(), ({path}) => {
    if (path === '/transcribe' && ++count === 2) return {text: 'Second question'};
  }, false, 'flint');
  phone.history.splice(0, 2, item(2, 'Hi'));
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(4, 'First answer'));
  assert.equal((await chat(watch)).at(-1), 'Dot: First answer');
  await watch.hold('select');
  await speak(watch);
  await watch.setFreeMemory(4060);
  await watch.settle();
  assert.deepEqual(await chat(watch), ['You: Second question']);
  await watch.setFreeMemory(9000);
  phone.replies[0] = item(4, 'Edited first answer');
  await phone.poll();
  await watch.settle();
  await answer(watch, phone, item(5, 'Second answer'));
  assert.deepEqual(await chat(watch), ['You: Second question', 'Dot: Second answer']);
});

test('an edit can deliver an answer whose original transfer failed', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  phone.dropWhen(p => p.TEXT === 'Original');
  await answer(watch, phone, item(4, 'Original'));
  for (let attempt = 1; attempt < 10; attempt++) await phone.poll(300);
  await watch.settle();
  phone.replies[0] = item(4, 'Revised');
  await phone.poll();
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: Revised');
});

async function outOfRoom(t) {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await watch.setFreeMemory(1000);
  await answer(watch, phone, item(4, 'Out of room'));
  assert.match((await watch.screen()).at(-1).text, /too large/);
  await watch.setFreeMemory(9000);
  return {watch, phone};
}

test('a long reply takes the place of the whole chat before it is given up', async t => {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  const text = 'Long '.repeat(400).trim();
  await watch.setFreeMemory(4000);
  await answer(watch, phone, item(4, text));
  assert.deepEqual(await chat(watch), ['Dot: ' + text]);
  // Drawing a card takes a second copy of its text.
  await watch.setFreeMemory(3000);
  await answer(watch, phone, picker(5, text, ['Yes']));
  assert.match((await watch.screen()).at(-1).text, /too large/);
});

test('a long reply that is alone in the chat can still be edited', async t => {
  const watch = await open(t, 'flint');
  const phone = boot(signedIn(), undefined, false, 'flint');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await watch.setFreeMemory(4000);
  await answer(watch, phone, item(4, 'Long '.repeat(400).trim()));
  const edited = 'Edit '.repeat(380).trim();
  phone.replies[0] = item(4, edited);
  await phone.poll();
  await watch.settle();
  assert.deepEqual(await chat(watch), ['Dot: ' + edited]);
});

test('a smaller revision can replace an answer the watch could not store', async t => {
  const {watch, phone} = await outOfRoom(t);
  phone.replies[0] = item(4, 'Short');
  await phone.poll();
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: Short');
});

test('Select can replay an acknowledged answer that the watch could not store', async t => {
  const {watch, phone} = await outOfRoom(t);
  await watch.press('select');
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: Out of room');
  assert.equal(posts(phone).length, 1);
});

test('only iOS gets a refresh every ten seconds, up to thirty times per question', async t => {
  for (const agent of ['PKJS', 'Android']) {
    const watch = await open(t);
    const phone = boot(signedIn(), undefined, false, 'emery', agent);
    await watch.link(phone);
    await speak(watch);
    await watch.settle();
    const refreshes = () => watch.sent.filter(p => p.REFRESH);
    await watch.wait(9999);
    await watch.settle();
    assert.equal(refreshes().length, 0);
    for (let i = 1; i <= 31; i++) {
      await watch.wait(i === 1 ? 1 : 10000);
      await watch.settle();
      assert.equal(refreshes().length, agent === 'PKJS' ? Math.min(i, 30) : 0);
    }
    assert.equal(posts(phone).length, 1);
  }
});

test('an iOS refresh retrieves the next answer after an old edit and stops', async t => {
  const watch = await open(t);
  const phone = boot(signedIn(), undefined, false, 'emery', 'PKJS');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await answer(watch, phone, item(4, 'First'));
  await watch.hold('select');
  await speak(watch);
  await watch.settle();
  // The old edit cannot fit, but the new question must still get its refresh.
  await watch.setFreeMemory(10200);
  phone.replies[0] = item(4, 'First edited '.repeat(30));
  await phone.poll();
  await watch.settle();
  await watch.setFreeMemory(20000);
  phone.replies.push(item(5, 'Second'));
  await watch.wait(10000);
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: Second');
  await watch.wait(10000);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.REFRESH), [{REFRESH: 2}]);
});

test('the watch rejects a gap in a reply and Select reassembles all the chunks', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  const text = 'A long answer. '.repeat(60).trim();
  phone.replies.push(item(4, text));
  await phone.poll();
  // The phone saw an acknowledgement, but the middle chunk never reached the watch.
  const middle = phone.packets.findIndex(p => p.KIND === 2 && p.INDEX === 1);
  assert.ok(middle >= 0);
  phone.packets.splice(middle, 1);
  await watch.settle();
  assert.match((await watch.screen()).at(-1).text, /Reply interrupted/);
  await watch.press('select');
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: ' + text);
  assert.equal(posts(phone).length, 1);
});

test('an edit brings an answer that got lost on its way to the watch', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  phone.replies.push(item(4, 'A long answer. '.repeat(60).trim()));
  await phone.poll();
  // The phone saw an acknowledgement, but the middle chunk never reached the watch.
  phone.packets.splice(phone.packets.findIndex(p => p.KIND === 2 && p.INDEX === 1), 1);
  await watch.settle();
  assert.match((await watch.screen()).at(-1).text, /Reply interrupted/);
  phone.replies[0] = item(4, 'Revised');
  await phone.poll();
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: Revised');
});

test('the watch closes the speaker as soon as the phone stops the reading', async t => {
  const {watch, phone} = await startReading(t);
  phone.speak(0);
  await watch.settle();
  assert.deepEqual(await watch.wait(31000), []);
});

test('an answer before the second question in a batch keeps iOS refreshing for the second answer', async t => {
  const watch = await open(t);
  const questions = [];
  const phone = boot(signedIn(), ({path, body}) => {
    if (path === '/transcribe') return {text: questions.length ? 'Two' : 'One'};
    if (!path.endsWith('/messages') || !body) return;
    const question = {...item(questions.length ? 5 : 3, body.content.text, true), request_id: body.request_id};
    questions.push(question);
    return question;
  }, false, 'emery', 'PKJS');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await watch.hold('select');
  await speak(watch);
  await watch.settle();
  assert.equal(questions.length, 2);

  // Both sends succeeded before the phone read the first answer and the two receipts together.
  phone.replies.push(questions[0], item(4, 'First'), questions[1]);
  await phone.poll();
  await watch.settle();
  assert.deepEqual((await chat(watch)).slice(-3), ['You: One', 'Dot: First', 'You: Two']);
  const recent = () => JSON.parse(phone.storage.get('dots.recent')).turns.map(turn => turn.text);
  assert.deepEqual(recent().slice(0, 3), ['Two', 'First', 'One']);
  assert.deepEqual(phone.packets.filter(p => p.TEXT === 'First').map(p => p.TURN), [1]);
  phone.replies.push(item(6, 'Second'));
  await watch.wait(10000);
  await watch.settle();
  assert.equal((await chat(watch)).at(-1), 'Dot: Second');
  assert.deepEqual(recent(), ['Second', 'Two', 'First', 'One']);
  await watch.wait(10000);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.REFRESH), [{REFRESH: 2}]);
  assert.equal(posts(phone).length, 2);
});

test('a phone restart recovers an interrupted answer without resending the question', async t => {
  const watch = await open(t, 'gabbro');
  const phone = boot(signedIn(), ({path, body}) =>
    path.endsWith('/messages') && body && {id: '3', request_id: body.request_id}, false, 'gabbro');
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  phone.dropWhen(p => p.TEXT === 'Recovered');
  await answer(watch, phone, item(4, 'Recovered'));
  for (let attempt = 1; attempt < 10; attempt++) await phone.poll(300);
  await watch.settle();
  assert.match((await watch.screen()).at(-1).text, /Reply interrupted/);
  assert.equal(posts(phone).length, 1);

  const restarted = boot(phone.storage, ({path}) =>
    path === '/transcribe' && {text: 'New question'}, false, 'gabbro');
  restarted.history.unshift(item(4, 'Recovered'), item(3, 'Test question', true));
  await watch.link(restarted);
  assert.equal((await chat(watch)).at(-1), 'Dot: Recovered');
  assert.ok(!(await watch.screen()).some(({text}) => text.includes('Reply interrupted')));
  await watch.press('select');
  await watch.settle();
  assert.equal(posts(restarted).length, 0);
  await speak(watch);
  await watch.settle();
  assert.deepEqual(posts(restarted).map(p => p.body.content.text), ['New question']);
});

test('canceling a recording does not lose the retry for the unanswered question', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await watch.hold('select');
  await watch.talk(300);
  await watch.press('back');
  await watch.settle();
  await watch.wait(6 * 60000);
  assert.match((await watch.screen()).at(-1).text, /No reply/);
  await watch.press('select');
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.QUESTION), [{TURN: 1, QUESTION: 'Test question', NUMBER: 0}]);
  assert.equal(posts(phone).length, 1);
  await answer(watch, phone, item(4, 'Late answer'));
  assert.equal((await chat(watch)).at(-1), 'Dot: Late answer');
});

async function sendChoice(t, override) {
  const watch = await open(t);
  const phone = boot(signedIn(), override);
  phone.history.unshift(picker(3, 'Later?', ['Yes']));
  await watch.link(phone);
  await watch.press('back');
  const button = (await watch.screen()).find(({text}) => text === 'Yes');
  await watch.tap(button.y + 8);
  return {watch, phone};
}

test('the watch retries a suggested reply when its packet fails', async t => {
  const {watch, phone} = await sendChoice(t);
  const failed = await watch.failSend();
  assert.equal(failed.QUESTION, 'Yes');
  await watch.wait(500);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.QUESTION), [failed]);
  assert.equal(posts(phone).length, 1);
});

test('a late failure for the previous question cannot retry a newer recording', async t => {
  const {watch, phone} = await sendChoice(t, req => {
    if (req.path === '/transcribe') req.stalled = true;
  });
  // The phone restarts before the watch learns whether the choice reached it.
  phone.packets.push({READY: 1});
  await watch.receive();
  await watch.hold('select');
  await speak(watch);
  assert.equal((await watch.failSend()).QUESTION, 'Yes');
  await watch.wait(100);
  await watch.settle();
  await watch.wait(500);
  await watch.settle();
  assert.deepEqual(watch.sent.filter(p => p.DICTATE), [{TURN: 2, DICTATE: 1}]);
});

// Delay the response independently of when the server reads the room. A GET
// can finish after the next POST whether or not that POST is in the page.
for (const snapshot of ['before', 'after']) {
  test('a slow room read sees the server ' + snapshot + ' the second send', async t => {
    const watch = await open(t, 'emery');
    let held;
    const phone = boot(signedIn(), req => {
      if (req.path === '/transcribe') return {text: posts(phone).length ? 'Two' : 'One'};
      if (req.method === 'POST' && req.path.endsWith('/messages')) {
        const question = {...item(3 + phone.replies.length, req.body.content.text, true),
          request_id: req.body.request_id};
        phone.replies.push(question);
        return question;
      }
      if (req.path.includes('&after=') && phone.replies.length === 2 && !held) {
        req.stalled = true;
        held = req;
      }
    });
    await watch.link(phone);
    await speak(watch);
    await watch.settle();
    phone.replies.push(item(4, 'First'));
    await phone.poll();
    assert.match(held.path, /after=2$/);
    if (snapshot === 'before') held.responseText = JSON.stringify({items: phone.replies});

    await watch.hold('select');
    await speak(watch);
    await watch.settle();
    assert.equal(posts(phone).length, 2);
    phone.replies.push(item(6, 'Second'));
    if (snapshot === 'after') held.responseText = JSON.stringify({items: phone.replies});
    held.onload();
    await watch.settle();
    await watch.press('up');
    assert.deepEqual((await chat(watch)).slice(-4), ['You: One', 'Dot: First', 'You: Two', 'Dot: Second']);
    assert.deepEqual(phone.packets.filter(p => p.KIND === 2).map(p => p.TURN), [1, 2]);
  });
}

const away = async watch => (await watch.screen()).some(({text}) => /^Can't reach/.test(text));

for (const platform of ['emery', 'flint', 'gabbro']) {
  test('the chat says that the phone is gone, and nothing is sent, on ' + platform, async t => {
    const watch = await open(t, platform);
    const phone = boot(signedIn(), undefined, false, platform);
    await watch.link(phone);
    await watch.press('back');
    assert.equal(await away(watch), false);
    await watch.connect(false);
    assert.equal(await away(watch), true);
    await watch.settle();
    const sent = watch.sent.length;
    const buzzes = watch.buzzes;
    await watch.hold('select');
    assert.equal(watch.buzzes, buzzes + 1);
    await watch.talk(300);
    await watch.press('select');
    await watch.settle();
    assert.equal(watch.sent.length, sent);
    assert.equal(await away(watch), true);
  });
}

test('Read aloud without the phone sends nothing', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await watch.press('back');
  await watch.connect(false);
  const sent = watch.sent.length;
  await watch.act('Read aloud');
  await watch.settle();
  assert.equal(watch.sent.length, sent);
  assert.equal(await away(watch), true);
  await watch.connect(true);
  assert.equal(await away(watch), false);
  await watch.wait(1000);
  await watch.act('Read aloud');
  await watch.settle();
  assert.deepEqual(watch.sent.at(-1), {SPEAK: 1, READING: 1});
});

test('Dots that opens without the phone says so instead of listening', async t => {
  const watch = await open(t, 'emery', 1, false);
  assert.equal(await away(watch), true);
  await watch.talk(300);
  assert.equal(watch.sent.length, 0);
  // The phone's code starts once it is back.
  await watch.connect(true);
  await watch.link(boot(signedIn()));
  assert.equal(await away(watch), false);
  assert.ok((await chat(watch)).some(text => /Hello/.test(text)));
});

test('an answer shows when the phone comes back', async t => {
  const watch = await open(t);
  const phone = boot(signedIn());
  await watch.link(phone);
  await speak(watch);
  await watch.settle();
  await watch.connect(false);
  assert.equal(await away(watch), true);
  await watch.connect(true);
  assert.equal(await away(watch), false);
  await answer(watch, phone, item(4, 'Still here'));
  assert.ok((await chat(watch)).includes('Dot: Still here'));
});
