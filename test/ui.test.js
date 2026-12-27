const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, tick} = require('./fixture');

const rows = [
  {title: 'Boil water', subtitle: '2 litres · salted', emoji: '☁️'},
  {title: 'Cook approx. 9 min', subtitle: 'Stir once', emoji: '⏰'},
  {title: 'Serve'}
];

function post(id, markdown, name, items) {
  return Object.assign(item(id, ''), {content: {text: '', attachments: [{type: 'post', messages: [{
    content: {content_type: 'text', parts: ['<' + name + ' />']},
    metadata: {
      genui_components: [{type: name}],
      model_dil_v2: {
        code: 'throw Error("never run this")', requiredComponents: [name], fallbackMarkdown: markdown,
        appData: {opGenui: {componentResults: {x: {componentName: name, state: {items}}}}}
      }
    }
  }]}]}});
}

const list = 'Try this:\n\n- Boil water — 2 litres · salted\n- Cook approx\\. 9 min — Stir once\n- Serve';
const drawn = 'Try this:\n\n\x1f☁\x1fBoil water\x1f2 litres · salted\n' +
  '\x1f⏰\x1fCook approx. 9 min\x1fStir once\n\x1f\x1fServe\x1f';

test('a list component is drawn from its data, and read aloud as plain text', async () => {
  const c = boot(signedIn());
  c.history.unshift(post(3, list, 'DotList', rows));
  await tick();
  const sent = c.packets.find(p => p.TEXT);
  assert.equal(sent.TEXT, drawn);
  c.speak(sent.NUMBER);
  await tick();
  assert.deepEqual(c.calls.at(-1).body.message_parts,
    ['Try this:\n\n• Boil water — 2 litres · salted\n• Cook approx. 9 min — Stir once\n• Serve']);
});

test('a component can answer a question', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  await tick();
  c.replies.push(post(4, list, 'DotList', rows));
  await c.poll();
  const answer = c.packets.filter(p => p.TEXT).at(-1);
  assert.equal(answer.TEXT, drawn);
  assert.equal(answer.TURN, 1);
});

test('an unknown component shows its Markdown, and a plain post shows its text', async () => {
  const c = boot(signedIn());
  const plain = post(3, '', 'None');
  plain.content.attachments[0].messages[0] = {content: {parts: ['A **long** answer']}};
  c.history.unshift(post(4, '**Runs**\n\n- Monday: 5 km', 'DotChart', undefined), plain);
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT).slice(0, 2).map(p => p.TEXT),
    ['Runs\n\n• Monday: 5 km', 'A long answer']);
});

test('cards with pictures become a list of titles and descriptions', async () => {
  const c = boot(signedIn());
  const items = [
    {title: 'Eco Green', description: 'Quiet trails.', media: {type: 'image'}},
    {title: 'Sun Plaza', description: 'An open-air stage.'}
  ];
  const markdown = '- [Eco Green](https://example.com/a) — Quiet trails\\.\n' +
    '- [Sun Plaza](https://example.com/b) — An open\\-air stage\\.';
  c.history.unshift(post(3, markdown, 'DotCarousel', items));
  await tick();
  assert.equal(c.packets.find(p => p.TEXT).TEXT,
    '\x1f\x1fEco Green\x1fQuiet trails.\n\x1f\x1fSun Plaza\x1fAn open-air stage.');
});

function picker(id, text, options, selected) {
  return Object.assign(item(id, text), {message_metadata: {option_picker: {options, selected}}});
}

test('a picked option is sent as a reply to its message', async () => {
  const c = boot(signedIn());
  c.history.unshift(picker(3, 'Try one:', ['Story', 'Plan']));
  await tick();
  const sent = c.packets.find(p => p.TEXT);
  assert.equal(sent.TEXT, 'Try one:\x1eStory\x1ePlan');
  c.speak(sent.NUMBER);
  await tick();
  assert.deepEqual(c.calls.at(-1).body.message_parts, ['Try one:']);
  c.ask(1, 'Plan', sent.NUMBER);
  await tick();
  const {body} = c.calls.find(call => call.path.endsWith('/messages') && call.body);
  assert.deepEqual(body.content, {text: 'Plan'});
  assert.deepEqual(body.reply_to, {message_id: '3'});
  assert.deepEqual(body.message_metadata, {option_picker: {selection: 1}});
});

test('a text that is not an option is sent as an ordinary message', async () => {
  const c = boot(signedIn());
  c.history.unshift(picker(3, 'Try one:', ['Story', 'Plan']));
  await tick();
  c.ask(1, 'Something else', c.packets.find(p => p.TEXT).NUMBER);
  await tick();
  const {body} = c.calls.find(call => call.path.endsWith('/messages') && call.body);
  assert.equal(body.reply_to, undefined);
  assert.equal(body.message_metadata, undefined);
});

test('options disappear once one is picked on the phone', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  await tick();
  c.replies.push(picker(4, 'Try one:', ['Story', 'Plan']));
  await c.poll();
  const before = c.packets.filter(p => p.TEXT).at(-1);
  assert.equal(before.TEXT, 'Try one:\x1eStory\x1ePlan');
  c.replies[0] = picker(4, 'Try one:', ['Story', 'Plan'], 0);
  c.replies.push(item(5, 'Story', true));
  await c.poll();
  const [after, reply] = c.packets.filter(p => p.TEXT).slice(-2);
  assert.equal(after.TEXT, 'Try one:');
  assert.equal(after.NUMBER, before.NUMBER);
  assert.equal(reply.TEXT, 'Story');
  assert.equal(reply.KIND, 3);
});

test('cached cards keep structured rows and render without a second transfer', async () => {
  const c = boot(signedIn());
  const card = post(3, list, 'DotList', rows);
  c.history.unshift(card);
  await tick();
  const [saved] = JSON.parse(c.storage.get('dots.recent')).turns;
  assert.deepEqual(saved.rows[0], {title: 'Boil water', detail: '2 litres · salted', emoji: '☁️'});
  assert.doesNotMatch(saved.text, /[\x1e\x1f]/);

  const reopened = boot(c.storage);
  reopened.history.unshift(card);
  await tick();
  assert.equal(reopened.packets.filter(p => p.TEXT === drawn).length, 1);
  assert.equal(reopened.packets.some(p => p.CLEAR), false);
});

test('a change to just a card icon redraws the same message', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  await tick();
  c.replies.push(post(4, list, 'DotList', rows));
  await c.poll();
  const edited = [{...rows[0], emoji: '⏰'}, ...rows.slice(1)];
  c.replies[0] = post(4, list, 'DotList', edited);
  await c.poll();
  await c.poll();
  const changes = c.packets.filter(p => p.KIND === 2);
  assert.deepEqual(changes.map(p => p.TEXT), [drawn, drawn.replace('☁', '⏰')]);
  assert.equal(changes[1].NUMBER, changes[0].NUMBER);
});

async function shown(message, platform) {
  const c = boot(signedIn(), undefined, false, platform);
  c.history.unshift(message);
  await tick();
  const {NUMBER} = c.packets.find(p => p.TEXT);
  return c.packets.filter(p => p.NUMBER === NUMBER).map(p => p.TEXT).join('');
}

test('code and escaped characters are shown as written', async () => {
  const code = 'Run:\n```python\n# Count\nn = 2*3*4\n- a[0](x)\n```\nwith `*args`, not **args**';
  assert.equal(await shown(item(3, code)), 'Run:\n# Count\nn = 2*3*4\n- a[0](x)\nwith *args, not args');
  assert.equal(await shown(post(3, '\\# of people: 2\\*3\\*4', 'None')), '# of people: 2*3*4');
  assert.equal(await shown(post(3, '- 2\\*3\\*4 — Sum', 'DotList', [{title: '2*3*4', subtitle: 'Sum', emoji: '⏰'}])),
    '\x1f⏰\x1f2*3*4\x1fSum');
});

test('a code block can start next to a list marker', async () => {
  const steps = '1. ```sh\n   npm install\n   ```\n2. **Restart** the app\n- ```\n  a*b*c\n  ```\n- *Done*';
  assert.equal(await shown(item(3, steps)), '1.    npm install\n2. Restart the app\n• a*b*c\n• Done');
});

test('a longer fence can show a code block inside it', async () => {
  const text = 'Paste this:\n````md\n# Title\n```js\nlet a = 1;\n```\n````\nThen **save**.';
  assert.equal(await shown(item(3, text)), 'Paste this:\n# Title\n```js\nlet a = 1;\n```\nThen save.');
});

test('a link address can contain parentheses', async () => {
  assert.equal(await shown(item(3, 'See [Foo](https://example.com/Foo_(bar)) now')), 'See Foo now');
});

test('a long reply is cut before its suggested replies, which stay whole', async () => {
  for (const platform of ['emery', 'flint']) {
    for (const length of [2950, 2985, 3100]) {
      const text = await shown(picker(3, 'é'.repeat(20) + 'x'.repeat(length), ['Lemon pasta', 'Tomato soup']), platform);
      assert.ok(text.endsWith('\x1eLemon pasta\x1eTomato soup'));
      assert.ok(Buffer.byteLength(text) < 3072);
    }
  }
});

test('a long list is cut between rows', async () => {
  const items = Array.from({length: 200}, (_, i) => ({title: 'Step ' + i, subtitle: 'x'.repeat(i % 40), emoji: '⏰'}));
  const markdown = items.map(row => '- ' + row.title + (row.subtitle && ' — ' + row.subtitle)).join('\n');
  const text = await shown(post(3, markdown, 'DotList', items), 'flint');
  assert.match(text, /^(\x1f⏰\x1fStep \d+\x1fx*\n)+…\n\n\(More in ChatGPT\)$/);
});

test('suggestions must fit both the incoming reply and the outgoing question', async () => {
  const long = '界'.repeat(700);
  const medium = 'é'.repeat(800);
  const options = [long, medium, medium + '?', 'Yes'];
  const text = await shown(picker(3, 'Which?', options), 'flint');
  assert.equal(text, 'Which?\x1e' + medium + '\x1eYes');
  assert.equal(await shown(picker(3, 'Which?', options), 'emery'), ['Which?', ...options].join('\x1e'));
});

test('Markdown leaves private characters and unmatched backticks intact', async () => {
  const text = 'Icon \ue041, literal `**stars**` and ' + '`'.repeat(1000);
  assert.equal(await shown(item(3, text)), text.replaceAll('`**stars**`', '**stars**'));
});
