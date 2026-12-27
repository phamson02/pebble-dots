const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, fixtureToken, tick} = require('./fixture');

const usercode = '/api/accounts/deviceauth/usercode';
const approval = '/api/accounts/deviceauth/token';
const exchange = '/oauth/token';
const status = c => c.config({type: 'status'});
const stored = c => JSON.parse(c.storage.get('dots.device'));
const expired = () => new Map([['dots.device', JSON.stringify({access: fixtureToken(-1), refresh: 'r+1'})]]);

async function start(c) {
  await c.config({type: 'begin'});
  await tick();
}

test('the page cannot supply credentials, and polling honors the server interval', async () => {
  const c = boot(new Map(), req => {
    if (req.path === usercode) return {user_code: 'DEMO-CODE', device_auth_id: 'private', interval: '7'};
  });
  await c.config({type: 'connect', access: fixtureToken(), session: 'ignored'});
  assert.equal(c.calls.length, 0);
  await start(c);
  await start(c);
  assert.equal(c.calls.length, 1);
  const waiting = await status(c);
  assert.equal(waiting.code, 'DEMO-CODE');
  assert.ok(!JSON.stringify(waiting).includes('private'));
  await c.poll(7000);
  const [begin, poll, token] = c.calls;
  assert.deepEqual(poll.body, {device_auth_id: 'private', user_code: 'DEMO-CODE'});
  assert.equal(token.path, exchange);
  assert.equal(token.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(token.body, {
    client_id: begin.body.client_id, grant_type: 'authorization_code',
    code: 'short+lived', code_verifier: 'proof/with=symbols',
    redirect_uri: 'https://auth.openai.com/deviceauth/callback'
  });
  assert.ok(c.calls.every(req => !req.headers.Cookie));
  assert.ok(c.calls.slice(0, 3).every(req => !req.headers.Authorization));
  assert.ok((await status(c)).connected);
});

test('pending approvals and network interruptions retry only the poll, rate limiting slows it down', async () => {
  const responses = [403, 404, 0, 408, 503, 429];
  const c = boot(new Map(), req => {
    if (req.path === approval && responses.length) req.status = responses.shift();
  });
  await start(c);
  while (responses.length) {
    await c.poll(5000);
    assert.equal((await status(c)).pending, true);
    assert.equal(c.storage.size, 0);
  }
  await c.poll(10000);
  assert.ok((await status(c)).connected);
  assert.equal(c.calls.filter(req => req.path === exchange).length, 1);
});

test('cancel, expiry, denial and invalid responses leave no tokens or timers', async () => {
  for (const reason of ['cancel', 'expiry', 'denied', 'bad code', 'bad grant', 'bad token', 'bad access']) {
    const c = boot(new Map(), req => {
      if (req.path === usercode && reason === 'bad code') return {};
      if (req.path === approval && reason === 'denied') req.status = 400;
      if (req.path === approval && reason === 'bad grant') return {authorization_code: 'missing-proof'};
      if (req.path === exchange && reason === 'bad token') return {access_token: fixtureToken()};
      if (req.path === exchange && reason === 'bad access') return {access_token: 'invalid', refresh_token: 'r'};
    });
    await start(c);
    if (reason === 'cancel') await c.config({type:'cancel'});
    else if (reason === 'expiry') await c.poll(900000);
    else if (reason !== 'bad code') await c.poll(5000);
    const state = await status(c);
    assert.equal(state.connected, false, reason);
    assert.equal(state.pending, false, reason);
    assert.equal(state.code, '', reason);
    if (reason !== 'cancel') assert.ok(state.note, reason);
    assert.equal(c.storage.size, 0, reason);
    assert.equal(c.timers.size, 0, reason);
  }
});

test('cancelling an in-flight poll, exchange or Dot check cannot resurrect the sign-in', async () => {
  for (const path of [approval, exchange, '/tbo/primary']) {
    let stall = true;
    const c = boot(new Map(), req => { if (stall && req.path === path) req.stalled = true; });
    await start(c);
    await c.poll(5000);
    assert.equal(c.calls.at(-1).path, path);
    await c.config({type:'cancel'});
    await tick();
    assert.ok(c.calls.at(-1).cancelled);
    assert.equal(c.storage.size, 0);
    assert.equal(c.timers.size, 0);
    stall = false;
    await start(c);
    await c.poll(5000);
    assert.ok((await status(c)).connected);
  }
});

test('rotating refresh is shared, and a missing replacement retains the current refresh token', async () => {
  const c = boot(expired());
  c.ask(1);
  await tick();
  const exchanges = c.calls.filter(req => req.path === exchange);
  assert.equal(exchanges.length, 1);
  assert.equal(exchanges[0].body.refresh_token, 'r+1');
  assert.equal(exchanges[0].body.grant_type, 'refresh_token');
  assert.equal(stored(c).refresh, 'rotated-refresh');
  assert.ok(c.calls.slice(1).every(req => req.headers.Authorization === 'Bearer ' + stored(c).access));
  const resumed = boot(c.storage, req => {
    if (req.path === exchange) return {access_token: fixtureToken(10800)};
    if (req.headers.Authorization === 'Bearer ' + stored(c).access && !resumed.calls.some(r => r.path === exchange))
      req.status = 401;
  });
  await tick();
  assert.equal(resumed.calls.find(req => req.path === exchange).body.refresh_token, 'rotated-refresh');
  assert.equal(stored(resumed).refresh, 'rotated-refresh');
  assert.ok((await status(resumed)).connected);
});

test('refresh rejection or account mismatch disconnects, a temporary outage keeps credentials', async () => {
  for (const reason of ['revoked', 'switched', 'offline', 'disconnect']) {
    const c = boot(expired(), req => {
      if (reason === 'disconnect' && req.path === '/oauth/revoke') return;
      assert.equal(req.path, exchange);
      if (reason === 'switched') return {access_token: fixtureToken(3600, 'other'), refresh_token: 'r2'};
      req.status = reason === 'revoked' ? 400 : 503;
    });
    if (reason === 'disconnect') await c.config({type:'disconnect'});
    await tick();
    if (reason === 'offline') assert.equal(stored(c).refresh, 'r+1');
    else assert.equal(c.storage.size, 0);
    assert.equal(c.calls.filter(req => req.path === exchange).length, 1);
  }
});

test('a reopened page can resume or cancel the pending sign-in without another code', async () => {
  const c = boot();
  await start(c);
  const {els} = c.page();
  await tick();
  assert.equal(els.code.textContent, 'ABCD-1234');
  els.cancel.onclick();
  await tick();
  assert.equal(els.code.textContent, '');
  assert.equal(els.setup.hidden, false);
  assert.equal(c.calls.length, 1);
  assert.equal(c.timers.size, 0);
});

test('a suspended app never exchanges a code after the deadline', async () => {
  const c = boot();
  await start(c);
  c.setTime(Date.now() + 901000);
  await c.poll(5000);
  assert.match((await status(c)).note, /expired/);
  assert.equal(c.calls.length, 1);
  assert.equal(c.storage.size, 0);
  assert.equal(c.timers.size, 0);
});

test('a page that gets no answer keeps the code and recovers on its own', async () => {
  const c = boot();
  await start(c);
  const {els, context} = c.page();
  await tick();
  const answer = context.Pebble.sendMessage;
  for (const silent of [() => Promise.resolve({error: 'Dots did not answer'}), () => Promise.reject()]) {
    context.Pebble.sendMessage = silent;
    await c.poll(1000);
    assert.match(els.status.textContent, /Open Dots/);
    assert.equal(els.code.textContent, 'ABCD-1234');
    assert.equal(els.setup.hidden, true);
  }
  context.Pebble.sendMessage = answer;
  await c.poll(1000);
  assert.match(els.status.textContent, /approval/);
});

test('a new code offers to be copied again', async () => {
  const c = boot();
  const {els} = c.page();
  await tick();
  for (let attempt = 0; attempt < 2; attempt++) {
    els.begin.onclick();
    await tick();
    await c.poll(1000);
    assert.match(els.browser.textContent, /^Copy and/);
    els.browser.onclick();
    assert.match(els.browser.textContent, /Copied/);
    els.cancel.onclick();
    await tick();
  }
});

test('a single dropped request at each verification step recovers with one approval', async () => {
  for (const path of ['/tbo/primary', '/tbo/by-thread/t', '/messaging/rooms/r']) {
    let attempts = 0;
    const c = boot(new Map(), req => {
      if (req.path === path && ++attempts === 1) req.status = 0;
    });
    await start(c);
    await c.poll(5000);
    const waiting = await status(c);
    assert.equal(waiting.verifying, true);
    assert.equal(waiting.code, '');
    assert.equal(c.storage.size, 0);
    assert.ok(!c.packets.some(p => p.READY || p.TEXT));
    await c.poll(1000);
    assert.equal(attempts, 2);
    assert.ok((await status(c)).connected);
    assert.ok(stored(c).refresh);
    assert.deepEqual(c.calls.filter(r => r.method === 'POST').map(r => r.path), [usercode, approval, exchange]);
    assert.ok(c.calls.slice(3).every(req => req.headers.Authorization === 'Bearer ' + stored(c).access));
  }
});

test('a long outage or a missing Dot keeps retrying, then connects without another approval', async () => {
  for (const [problem, message] of [['offline', /connection/], ['limited', /rate limit/], ['no Dot', /Set up a Dot/]]) {
    let solved = false;
    const c = boot(new Map(), req => {
      if (solved || req.path !== '/tbo/primary') return;
      if (problem === 'no Dot') return {selection: null};
      req.status = problem === 'offline' ? 0 : 429;
    });
    await start(c);
    await c.poll(5000);
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      assert.deepEqual([...c.timers.values()], [delay]);
      await c.poll(delay);
    }
    const {els} = c.page();
    await tick();
    assert.match(els.status.textContent, /Checking your Dot/);
    assert.match(els.result.textContent, message);
    assert.equal(c.storage.size, 0);
    solved = true;
    await c.poll(30000);
    await c.poll(1000);
    assert.equal(els.status.textContent, 'Connected');
    assert.equal(els.result.hidden, true);
    assert.equal(c.calls.filter(req => req.path === exchange).length, 1);
  }
});

test('cancel and disconnect invalidate scheduled checks even if a timer was already queued', async () => {
  for (const type of ['cancel', 'disconnect']) {
    const c = boot(new Map(), req => { if (req.path === '/tbo/primary') req.status = 503; });
    await start(c);
    await c.poll(5000);
    const [queued] = c.timers.keys();
    const count = c.calls.length;
    await c.config({type});
    assert.equal(c.timers.size, 0);
    queued();
    await tick();
    assert.equal(c.calls.length, count);
    assert.equal(c.storage.size, 0);
    assert.equal((await status(c)).pending, false);
  }
});

test('rejected credentials end verification and a lost token exchange is never replayed', async () => {
  for (const stage of ['exchange', 'rejected', 'other account']) {
    const c = boot(new Map(), req => {
      if (stage === 'exchange' && req.path === exchange) req.status = 0;
      if (req.path === '/tbo/primary') req.status = 401;
      if (req.body && req.body.grant_type === 'refresh_token') {
        if (stage === 'other account') return {access_token: fixtureToken(3600, 'other')};
        req.status = 400;
      }
    });
    await start(c);
    await c.poll(5000);
    const state = await status(c);
    if (stage === 'exchange') assert.match(state.note, /new code/);
    assert.equal(state.pending, false);
    assert.equal(state.connected, false);
    assert.equal(c.calls.filter(r => r.body && r.body.grant_type === 'authorization_code').length, 1);
    assert.equal(c.timers.size, 0);
    assert.equal(c.storage.size, 0);
  }
});

test('a stalled profile request times out, then retries without replaying the grant', async () => {
  let attempts = 0;
  const c = boot(new Map(), req => {
    if (req.path === '/tbo/by-thread/t' && ++attempts === 1) req.stalled = true;
  });
  await start(c);
  await c.poll(5000);
  await c.poll(8500);
  assert.ok(c.calls.at(-1).cancelled);
  assert.equal((await status(c)).verifying, true);
  await c.poll(1000);
  assert.ok((await status(c)).connected);
  assert.equal(c.calls.filter(r => r.path === exchange).length, 1);
});

test('an approval at the last second is kept, and an empty refresh token keeps the current one', async () => {
  const c = boot(new Map(), req => { if (req.path === exchange) c.setTime(Date.now() + 901000); });
  await start(c);
  await c.poll(5000);
  assert.ok((await status(c)).connected);
  const renewed = boot(expired(), req => {
    if (req.path === exchange) return {access_token: fixtureToken(7200), refresh_token: null};
  });
  await tick();
  assert.ok((await status(renewed)).connected);
  assert.equal(stored(renewed).refresh, 'r+1');
});

test('only Disconnect cancels the sign-in at OpenAI, and it never waits for the answer', async () => {
  const revoke = '/oauth/revoke';
  const revoked = c => c.calls.filter(req => req.path === revoke);
  for (const outcome of ['accepted', 'offline', 'no answer']) {
    const c = boot(new Map(), req => {
      if (req.path !== revoke) return;
      if (outcome === 'offline') req.status = 0;
      if (outcome === 'no answer') req.stalled = true;
    });
    await start(c);
    await c.poll(5000);
    const {refresh} = stored(c);
    assert.equal((await c.config({type: 'disconnect'})).connected, false);
    assert.equal(c.storage.size, 0);
    await c.config({type: 'disconnect'});
    await tick();
    assert.equal(revoked(c).length, 1);
    const [{body, headers}] = revoked(c);
    assert.deepEqual(body, {token: refresh, token_type_hint: 'refresh_token', client_id: c.calls[0].body.client_id});
    assert.ok(!headers.Authorization && !headers.Cookie);
  }
  const rejected = boot(expired(), req => { if (req.path === exchange) req.status = 400; });
  await tick();
  assert.equal(rejected.storage.size, 0);
  assert.equal(revoked(rejected).length, 0);
});

test('a profile refusal after renewal does not discard the approval', async () => {
  let attempts = 0;
  const c = boot(new Map(), req => {
    if (req.path === '/tbo/primary' && ++attempts <= 2) req.status = 401;
  });
  await start(c);
  await c.poll(5000);
  assert.equal((await status(c)).verifying, true);
  assert.equal(c.storage.size, 0);
  await c.poll(1000);
  assert.ok((await status(c)).connected);
  assert.equal(stored(c).refresh, 'rotated-refresh');
  assert.deepEqual(c.calls.filter(r => r.path === exchange).map(r => r.body.grant_type),
    ['authorization_code', 'refresh_token']);
});
