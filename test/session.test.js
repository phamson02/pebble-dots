const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, fixtureToken, item, signedIn, tick} = require('./fixture');

const renewals = c => c.calls.filter(x => x.path === '/oauth/token');
const saved = c => JSON.parse(c.storage.get('dots.device'));

test('a sign-in pasted into an old version is deleted unused and asks for a new one', async () => {
  const c = boot(new Map([['pico.accessToken', fixtureToken()], ['dots.sessionToken', 'session-1'],
    ['dots.room', JSON.stringify({id: 'r', name: 'Juniper'})]]));
  await tick();
  assert.equal(c.storage.size, 0);
  assert.equal(c.calls.length, 0);
  assert.equal(c.packets.at(-1).MORE, -2);
  assert.equal((await c.config({type: 'status'})).connected, false);
});

test('a rejected access token is renewed and the question keeps its ID', async () => {
  const old = fixtureToken();
  let reject = false;
  const c = boot(signedIn(old), req => {
    if (reject && req.headers.Authorization === 'Bearer ' + old) req.status = 401;
  });
  await tick();
  reject = true;
  c.ask(1);
  await tick();
  const posts = c.calls.filter(x => x.path.endsWith('/messages') && x.body);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.request_id, posts[1].body.request_id);
  assert.equal(renewals(c).length, 1);
  c.replies.push(item(4, 'Still here'));
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'Still here');
});

test('a failed renewal keeps the sign-in unless OpenAI rejects it', async () => {
  for (const status of [0, 403, 429, 503]) {
    const c = boot(signedIn(fixtureToken(-10)), req => { req.status = status; });
    await tick();
    assert.equal(saved(c).refresh, 'refresh-1');
    assert.equal(c.packets.at(-1).MORE, -1);
  }
  const c = boot(signedIn(fixtureToken(-10)), req => { req.status = 401; });
  await tick();
  assert.equal(c.storage.size, 0);
  assert.equal(c.packets.at(-1).MORE, -2);
});

test('disconnecting during a renewal saves nothing', async () => {
  const c = boot(signedIn(fixtureToken(-10)));
  await c.config({type: 'disconnect'});
  await tick();
  assert.equal(c.storage.size, 0);
  assert.equal(renewals(c)[0].cancelled, true);
});

test('an outage at the sign-in server does not matter while the access token still works', async () => {
  for (const status of [0, 429, 500, 503]) {
    const c = boot(signedIn(fixtureToken(200)), req => { if (req.path === '/oauth/token') req.status = status; });
    await tick();
    c.ask(1);
    await tick();
    assert.equal(c.packets.some(p => p.ERROR || p.MORE === -1), false);
    assert.equal(c.packets.at(-1).STATUS, 4);
  }
});

test('a refused access token keeps the sign-in until the sign-in server can be asked', async () => {
  const c = boot(signedIn(fixtureToken(200)), req => { req.status = req.path === '/oauth/token' ? 503 : 401; });
  await tick();
  assert.equal(saved(c).refresh, 'refresh-1');
  assert.equal(c.packets.at(-1).MORE, -1);
});

test('whichever request finds the sign-in rejected ends it and keeps the answer settings', async () => {
  const uses = {
    ask: c => c.ask(1),
    history: c => c.older(),
    teach: c => c.config({type: 'teach', value: 'My rule'}),
    'read aloud': c => c.speak(1),
    socket: c => c.poll(2000)
  };
  for (const [name, use] of Object.entries(uses)) {
    let rejected = false;
    const c = boot(signedIn(), req => {
      if (rejected) req.status = req.path === '/oauth/token' ? 400 : 401;
      else if (req.path === '/celsius/ws/user') req.status = 503;
    }, true);
    await tick();
    await c.config({type: 'friendly', value: true});
    rejected = true;
    await use(c);
    await tick();
    assert.equal((await c.config({type: 'status'})).connected, false, name);
    assert.equal(c.packets.at(-1).MORE, -2, name);
    assert.equal(c.storage.has('dots.device'), false, name);
    assert.equal(c.storage.get('dots.watchFriendly'), '1', name);
  }
});

test('one refused address does not end a sign-in that can still be renewed', async () => {
  const c = boot(signedIn(), req => { if (req.path === '/celsius/ws/user') req.status = 401; }, true);
  await tick();
  c.ask(1);
  await tick();
  assert.equal((await c.config({type: 'status'})).connected, true);
  assert.equal(c.packets.at(-1).STATUS, 4);
});

test('a request does not wait for an early renewal', async () => {
  const c = boot(signedIn(fixtureToken(200)), req => { req.stalled = req.path === '/oauth/token'; });
  await tick();
  c.ask(1);
  await tick();
  assert.equal(c.packets.at(-1).STATUS, 4);
  assert.equal(renewals(c).length, 1);
});

test('polls share a pause after a failed early renewal, but expiry cannot wait', async () => {
  const now = Date.now();
  const c = boot(signedIn(fixtureToken(50)), req => {
    if (req.path === '/oauth/token') req.status = 429;
  });
  await tick();
  c.ask(1);
  await tick();
  await c.poll();
  assert.equal(renewals(c).length, 1);
  c.setTime(now + 31000);
  await c.poll();
  assert.equal(renewals(c).length, 2);
  c.setTime(now + 51000);
  await c.poll(5000);
  assert.equal(renewals(c).length, 3);
});
