const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick} = require('./fixture');

const posts = c => c.calls.filter(call => call.path.endsWith('/messages') && call.body).map(call => call.body);

test('questions carry the watch mark only while the setting is on', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1, 'Plain');
  await tick();
  assert.equal((await c.config({type: 'friendly', value: true})).friendly, true);
  c.ask(2, 'Marked');
  await tick();
  assert.equal((await c.config({type: 'friendly', value: false})).friendly, false);
  c.ask(3, 'Plain again');
  await tick();
  assert.deepEqual(posts(c).map(body => body.content.text), ['Plain', 'Marked ⌚', 'Plain again']);
});

test('a retry repeats the same text even if the setting changed', async () => {
  let fail = true;
  const c = boot(signedIn(), req => {
    if (fail && req.body && req.path.endsWith('/messages')) req.status = 429;
  });
  await tick();
  await c.config({type: 'friendly', value: true});
  c.ask(1, 'Again');
  await tick();
  fail = false;
  await c.config({type: 'friendly', value: false});
  c.ask(1, 'Again');
  await tick();
  const [first, second] = posts(c);
  assert.equal(first.content.text, 'Again ⌚');
  assert.deepEqual(second, first);
});

test('a picked option is sent without the mark', async () => {
  const c = boot(signedIn());
  c.history.unshift(Object.assign(item(3, 'Try one:'),
    {message_metadata: {option_picker: {options: ['Story', 'Plan']}}}));
  await tick();
  await c.config({type: 'friendly', value: true});
  c.ask(1, 'Plan', c.packets.find(p => p.TEXT).NUMBER);
  await tick();
  assert.equal(posts(c)[0].content.text, 'Plan');
  assert.deepEqual(posts(c)[0].message_metadata, {option_picker: {selection: 1}});
});

test('the watch never shows the mark on your messages, and keeps it on the Dot\'s', async () => {
  const c = boot(signedIn());
  c.history.unshift(item(5, '⌚', true), item(4, 'Ends in ⌚'), item(3, 'Umbrella today? ⌚', true));
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT).map(p => p.TEXT),
    ['⌚', 'Ends in ⌚', 'Umbrella today?', 'Hello']);
});

test('Teach my Dot sends the rule once from the page and reports the result', async () => {
  const c = boot(signedIn());
  await tick();
  const {els} = c.page();
  await tick();
  assert.equal(els.lesson.hidden, true);
  els.friendly.checked = true;
  els.friendly.onchange();
  await tick();
  assert.equal(els.lesson.hidden, false);
  assert.match(els.rule.value, /ends with ⌚/);
  els.teach.onclick();
  els.teach.onclick();
  await tick();
  await c.poll(1000);
  const sent = posts(c);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content.text, /Intelligent UI list/);
  assert.doesNotMatch(sent[0].content.text, /⌚$/);
  assert.match(els.result.textContent, /^Sent/);
  assert.equal(els.teach.disabled, false);
});

test('a lesson that fails says so, and disconnecting forgets the setting', async () => {
  const c = boot(signedIn(), req => {
    if (req.body && req.path.endsWith('/messages')) req.status = 429;
  });
  await tick();
  await c.config({type: 'friendly', value: true});
  assert.equal((await c.config({type: 'teach', value: 'My rule for ⌚ messages'})).teaching, true);
  await tick();
  const state = await c.config({type: 'status'});
  assert.equal(state.teaching, false);
  assert.match(state.note, /rate limit/);
  await c.config({type: 'disconnect'});
  assert.equal(c.storage.size, 0);
});

test('an edited rule is sent, kept for next time and can be restored', async () => {
  const c = boot(signedIn());
  await tick();
  await c.config({type: 'friendly', value: true});
  const {els, context} = c.page();
  await tick();
  const original = els.rule.value;
  assert.equal(els.restore.hidden, true);
  els.rule.value = 'Answer ⌚ messages in French';
  els.rule.oninput();
  assert.equal(els.restore.hidden, false);
  context.document.resume();
  await tick();
  assert.equal(els.rule.value, 'Answer ⌚ messages in French');
  els.teach.onclick();
  await tick();
  assert.equal(posts(c)[0].content.text, 'Answer ⌚ messages in French');

  const again = c.page();
  await tick();
  assert.equal(again.els.rule.value, 'Answer ⌚ messages in French');
  again.els.restore.onclick();
  assert.equal(again.els.rule.value, original);
  again.els.teach.onclick();
  await tick();
  assert.equal(posts(c)[1].content.text, original);
  assert.equal(c.storage.has('dots.watchRule'), false);
});

test('an empty rule cannot be sent', async () => {
  const c = boot(signedIn());
  await tick();
  await c.config({type: 'friendly', value: true});
  const {els} = c.page();
  await tick();
  els.rule.value = '  ';
  els.rule.oninput();
  assert.equal(els.teach.disabled, true);
  await c.config({type: 'teach', value: '  '});
  await tick();
  assert.equal(posts(c).length, 0);
});
