const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, fixtureToken, item, signedIn, tick} = require('./fixture');

const COOKIE = '__Secure-next-auth.session-token=';
const renewals = c => c.calls.filter(x => x.path.startsWith('/api/auth/session'));
const saved = c => [c.storage.get('pico.accessToken'), c.storage.get('dots.sessionToken')];

test('existing web sessions survive upgrades without a new sign-in', async () => {
  const c = boot(signedIn(fixtureToken(), 'session-1'));
  await tick();
  assert.ok((await c.config({type:'status'})).connected);
  assert.equal(saved(c)[1], 'session-1');
  assert.ok(c.calls.every(req => !req.headers.Cookie && req.method === 'GET'));
  await c.config({type:'disconnect'});
  assert.equal(c.storage.size, 0);
});

test('an expired access token is renewed once before anything else is sent', async () => {
  const old = fixtureToken(-10);
  const c = boot(signedIn(old, 'session-1'));
  c.ask(1);
  await tick();
  assert.equal(renewals(c).length, 1);
  assert.equal(c.calls[0], renewals(c)[0]);
  assert.equal(c.calls[0].path, '/api/auth/session?refresh=true&reason=token_expired');
  assert.equal(c.calls[0].headers.Cookie, COOKIE + 'session-1');
  assert.ok(c.calls.slice(1).every(x => x.headers.Authorization === 'Bearer ' + saved(c)[0]));
  assert.equal(saved(c)[1], 'session-2');
  assert.equal(c.calls.filter(x => x.method === 'POST').length, 1);
});

test('a rejected access token is renewed and the question keeps its ID', async () => {
  const old = fixtureToken();
  let reject = false;
  const c = boot(signedIn(old, 'session-1'), req => {
    if (reject && req.headers.Authorization === 'Bearer ' + old && !req.headers.Cookie) req.status = 401;
  });
  await tick();
  reject = true;
  c.ask(1);
  await tick();
  const posts = c.calls.filter(x => x.method === 'POST');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.request_id, posts[1].body.request_id);
  assert.equal(renewals(c).length, 1);
  c.replies.push(item(4, 'Still here'));
  await c.poll();
  assert.equal(c.packets.at(-1).TEXT, 'Still here');
});

test('an ended session or another account disconnects, a bad connection does not', async () => {
  const other = {accessToken: fixtureToken(3600, 'someone-else'), sessionToken: 'session-2'};
  for (const answer of [{}, other, 401]) {
    const c = boot(signedIn(fixtureToken(-10), 'session-1'), req => {
      if (answer === 401) req.status = 401;
      else return answer;
    });
    await tick();
    assert.equal(c.storage.size, 0);
    assert.equal(c.packets.at(-1).MORE, -2);
    assert.equal(c.calls.length, 1);
  }
  for (const status of [0, 403, 429, 503]) {
    const c = boot(signedIn(fixtureToken(-10), 'session-1'), req => { req.status = status; });
    await tick();
    assert.equal(saved(c)[1], 'session-1');
    assert.equal(c.packets.at(-1).MORE, -1);
  }
});

test('disconnecting during a renewal saves nothing', async () => {
  const c = boot(signedIn(fixtureToken(-10), 'session-1'));
  await c.config({type: 'disconnect'});
  await tick();
  assert.equal(c.storage.size, 0);
  assert.equal(c.calls[0].cancelled, true);
});
