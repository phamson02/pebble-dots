const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, entry, fixtureToken, item, metadata, signedIn, tick} = require('./fixture');

test('bundle has only the ChatGPT domain and no desktop connection', () => {
  const info = metadata;
  assert.equal(info.displayName, 'Dots');
  assert.equal(info.shortName, 'Dots');
  assert.equal(info.longName, 'Dots');
  assert.deepEqual(info.usesPermissions, [
    {name: 'Internet', parameters: {domains: ['chatgpt.com']}}, 'WatchMicrophone'
  ]);
  assert.ok(info.capabilities.includes('configurable'));
  assert.equal(info.manifestVersion, 2);
  const sourceMap = entry('pebble-js-app.js.map');
  assert.equal(JSON.parse(sourceMap).sourcesContent, undefined);
  const bundle = entry('pebble-js-app.js') + sourceMap;
  assert.doesNotMatch(bundle, /config\.secret|\/talk\b|\/pkjs\/config\.js|:8737|\/(home|Users)\//);
});

test('settings connects with an access token alone, restores history, then forgets it', async () => {
  const c = boot();
  const token = fixtureToken();
  const {els, html} = c.page();
  await tick();
  assert.match(html, /type="password"/);
  assert.match(html, /Checking your Dot…/);
  assert.equal(c.packets.at(-1).MORE, -2);
  assert.equal(c.calls.length, 0);
  assert.equal(els.setup.hidden, false);
  els.token.value = token;
  els.save.onclick();
  await tick();
  assert.equal(els.token.value, '');
  assert.equal(els.setup.hidden, true);
  assert.equal(els.forget.hidden, false);
  assert.match(els.result.textContent, /verified/);
  assert.deepEqual([...c.storage.keys()].sort(), ['dots.recent', 'dots.room', 'pico.accessToken']);
  assert.equal(c.storage.get('pico.accessToken'), token);
  assert.ok(c.calls.every(x => x.headers.Authorization === 'Bearer ' + token &&
    x.headers['ChatGPT-Account-Id'] === 'fixture' && x.method === 'GET'));
  assert.deepEqual(c.packets.filter(p => p.TEXT).map(p => p.TEXT), ['Hello', 'Hi']);
  assert.ok(!JSON.stringify([c.page().url, c.packets, await c.config({type:'status'})]).includes(token));
  const resumed = boot(c.storage);
  await tick();
  assert.equal(resumed.packets.find(p => p.TEXT).TEXT, 'Hello');
  resumed.ask(1);
  await tick();
  const page = resumed.page();
  await tick();
  page.els.forget.onclick();
  await tick();
  assert.equal(c.storage.size, 0);
  assert.equal(resumed.timers.size, 0);
  const count = resumed.calls.length;
  resumed.ask(2);
  assert.equal(resumed.calls.length, count);
  assert.equal(boot(c.storage).calls.length, 0);
});

test('refuses expired tokens and unverified rooms without sending a question', async () => {
  const c = boot(new Map(), req => req.path === '/messaging/rooms/r' ? {id: 'other'} : null);
  assert.match((await c.config({type:'connect', access: fixtureToken(-10)})).error, /expired/);
  assert.equal(c.calls.length, 0);
  assert.match((await c.config({type:'connect', access: fixtureToken()})).error, /room/);
  c.ask(1);
  await tick();
  assert.equal(c.storage.size, 0);
  assert.ok(c.calls.every(x => x.method === 'GET'));
  assert.match(c.packets.at(-1).ERROR, /settings/);
});

test('each follow-up is its own message and never resends the question', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  await tick();
  const post = c.calls.find(x => x.method === 'POST');
  assert.equal(post.body.content.text, 'Question');
  assert.equal(post.body.request_id, post.body.idempotency_token);
  assert.equal(c.packets.at(-1).STATUS, 4); // Sent, polling for a reply.
  c.replies.push(item(4, '**First**'));
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'First');
  c.replies.unshift(item(5, 'Second'));
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'Second');
  c.ask(1);
  assert.equal(c.calls.filter(x => x.method === 'POST').length, 1);
  assert.equal(c.packets.at(-1).TEXT, 'Second');
  assert.equal(c.packets.at(-1).TURN, 1);
});

test('an uncertain POST retries with the same ID, a failed read never posts again', async () => {
  let posts = 0;
  const c = boot(signedIn(), req => {
    if (req.method === 'POST' && ++posts === 1) req.status = 503;
    if (req.path.includes('after=')) req.status = 429;
  });
  await tick();
  for (let i = 0; i < 3; i++) { c.ask(1); await tick(); }
  const ids = c.calls.filter(x => x.method === 'POST').map(x => x.body.request_id);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.deepEqual(c.packets.filter(p => p.ERROR).map(p => /rate limit/.test(p.ERROR)), [false, true, true]);
});

test('a rejected saved token is removed, and reopening allows reconnecting', async () => {
  const storage = signedIn();
  const c = boot(storage, req => { req.status = 401; });
  await tick();
  assert.equal(storage.size, 0);
  assert.equal(c.packets.at(-1).MORE, -2);
  const reopened = boot(storage);
  const result = await reopened.config({type: 'connect', access: fixtureToken()});
  assert.ok(result.expires > Date.now());
  await tick();
  assert.equal(reopened.packets[0].MORE, -2);
  assert.equal(reopened.packets.find(p => p.TEXT).TEXT, 'Hello');
});

test('disconnect while checking a token cannot restore it after cancellation', async () => {
  const c = boot();
  const pending = c.config({type: 'connect', access: fixtureToken(), session: 'session-1'});
  await c.config({type: 'disconnect'});
  await pending;
  await tick();
  assert.equal(c.storage.size, 0);
  assert.equal(c.timers.size, 0);
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0].cancelled, true);
});

test('the launcher gets the verified name and clears it on disconnect', async () => {
  const c = boot(signedIn());
  await tick();
  const subtitle = c.packets.find(packet => 'DOT_NAME' in packet);
  assert.equal(subtitle.DOT_NAME, 'Juniper');
  await c.config({type: 'disconnect'});
  await tick();
  assert.equal(c.packets.at(-1).DOT_NAME, '');
});

test('an unverified room never supplies a launcher name or history', async () => {
  const c = boot(signedIn(), req => req.path === '/messaging/rooms/r' ? {id:'another'} : null);
  await tick();
  assert.equal(c.packets.some(p => p.DOT_NAME || p.TEXT), false);
  assert.equal(c.packets.at(-1).MORE, -1);
});

test('duplicate watch delivery submits once, a new turn gets a fresh ID', async () => {
  const c = boot(signedIn());
  await tick();
  c.ask(1);
  c.ask(1);
  await tick();
  c.ask(2);
  await tick();
  const posts = c.calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0].body.request_id, posts[1].body.request_id);
});

test('a late history receipt never echoes the local question or hides older messages', async () => {
  const c = boot(signedIn(), req => { req.stalled = req.path.endsWith('limit=8'); });
  await tick();
  c.ask(1);
  await tick();
  const post = c.calls.find(req => req.method === 'POST');
  const receipt = {...item(3, 'Question', true), id: 'q', request_id: post.body.request_id};
  const opening = c.calls.find(req => req.stalled);
  opening.responseText = JSON.stringify({items: [receipt, ...c.history]});
  opening.onload();
  await tick();
  assert.deepEqual(c.packets.filter(p => p.TEXT).map(p => p.TEXT), ['Hello', 'Hi']);
  assert.deepEqual(JSON.parse(c.storage.get('dots.recent')).turns.map(m => m.id), ['q', '2', '1']);
  c.older();
  await tick();
  assert.match(c.calls.at(-1).path, /before=1$/);
});
