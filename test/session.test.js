const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, fixtureToken, item, signedIn, tick} = require('./fixture');

const COOKIE = '__Secure-next-auth.session-token=';
const renewals = c => c.calls.filter(x => x.path.startsWith('/api/auth/session'));
const saved = c => [c.storage.get('pico.accessToken'), c.storage.get('dots.sessionToken')];

async function paste(c, text) {
  const {els} = c.page();
  await tick();
  els.token.value = text;
  els.save.onclick();
  await tick();
  return els;
}

test('pasting the whole page tries the session, then promises to stay signed in', async () => {
  const c = boot();
  const access = fixtureToken();
  const els = await paste(c, JSON.stringify({user: {}, accessToken: access, sessionToken: 'session-1'}, null, 2));
  assert.match(els.status.textContent, /stays signed in/);
  assert.equal(els.token.value, '');
  const [check, ...others] = c.calls;
  assert.equal(check.path, '/api/auth/session');
  assert.equal(check.headers.Cookie, COOKIE + 'session-1');
  assert.ok(others.length && others.every(x => !x.headers.Cookie && x.headers.Authorization !== 'Bearer ' + access));
  assert.equal(saved(c)[1], 'session-2');
  assert.equal('Bearer ' + saved(c)[0], others[0].headers.Authorization);
  const visible = JSON.stringify([c.packets, await c.config({type: 'status'}), c.page().url]);
  assert.ok(!saved(c).some(token => visible.includes(token)));
  await c.config({type: 'disconnect'});
  assert.equal(c.storage.size, 0);
});

test('a session ChatGPT refuses still connects until the access token expires', async () => {
  const c = boot(new Map(), req => { if (req.path === '/api/auth/session') req.status = 403; });
  const access = fixtureToken();
  const els = await paste(c, JSON.stringify({accessToken: access, sessionToken: 'session-1'}));
  assert.match(els.status.textContent, /Connected until/);
  assert.deepEqual(saved(c), [access, undefined]);
});

test('a signed-out page asks to sign in and sends nothing', async () => {
  for (const text of ['{}', 'null', '{"WARNING_BANNER":"x"}', '', 'hello']) {
    const c = boot();
    const els = await paste(c, text);
    assert.match(els.result.textContent, /Sign in to ChatGPT/);
    assert.equal(c.calls.length, 0);
  }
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
