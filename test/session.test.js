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
