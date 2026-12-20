const assert = require('node:assert/strict');
const test = require('node:test');
const {history, updates} = require('../src/pkjs/chatgpt/messages');
const {boot, item, signedIn, tick} = require('./fixture');

function message(id, text, sender = 'dot') {
  return {
    id: String(id), account_user_id: sender,
    created_at: new Date(id * 1000).toISOString(), content: {text}
  };
}

test('history and live reads agree on message identity, text and choices', () => {
  const prompt = message(2, '**Choose one**');
  prompt.message_metadata = {option_picker: {options: ['Walk', 'Run']}};
  const items = [prompt, message(1, 'Plan a workout', 'user')];
  const older = history(items, 'dot', 4, 8);
  const live = updates(items, 'dot', new Set());
  assert.deepEqual(live.turns, [
    {id: '1', mine: true, text: 'Plan a workout', time: 1, options: []},
    {id: '2', mine: false, text: 'Choose one', time: 2, options: ['Walk', 'Run']}
  ]);
  assert.deepEqual(older.turns, live.turns.slice().reverse());
  assert.equal(older.latest, live.latest);
  assert.equal(older.oldest, '1');
});

test('the watch learns when each message was sent', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  await tick();
  c.replies.push(item(9, 'Answer'));
  await c.poll();
  const times = c.packets.filter(p => p.TEXT).map(p => [p.TEXT, p.TIME]);
  assert.deepEqual(times, [['Hello', 2], ['Hi', 1], ['Answer', 9]]);
  const saved = JSON.parse(c.storage.get('dots.recent')).turns;
  assert.ok(saved.every(turn => turn.time > 0));
});

test('a local send advances the cursor and keeps its receipt without echoing its text', () => {
  const local = {...message(4, 'Again', 'user'), request_id: 'from-watch'};
  const remote = {...message(3, 'Thanks', 'user'), request_id: 'from-phone'};
  const page = updates([local, remote], 'dot', new Set(['from-watch']));
  assert.equal(page.latest, '4');
  assert.deepEqual(page.receipts, [{request: 'from-watch', id: '4'}]);
  assert.deepEqual(page.turns.map(turn => turn.text), ['Thanks']);
});
