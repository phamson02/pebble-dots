const {transport, validToken, SETUP, isTemporary} = require('./http');

// Codex's public client, which Pebble's ChatGPT plugin also uses.
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const ISSUER = 'https://auth.openai.com';
const DEVICE = ISSUER + '/api/accounts/deviceauth/';
const EXPIRED = 'Code expired';
const FAILED = 'Sign-in failed';

function exchange(http, fields) {
  const form = Object.assign({client_id: CLIENT_ID}, fields);
  const body = Object.keys(form).map(key => key + '=' + encodeURIComponent(form[key])).join('&');
  return http.send(ISSUER + '/oauth/token', {}, body, status => {
    if (status === 400) return SETUP;
  }).then(result => {
    if (!result || !validToken(result.access_token)) throw SETUP;
    const refresh = validToken(result.refresh_token) ? result.refresh_token : fields.refresh_token;
    if (!validToken(refresh)) throw SETUP;
    return {access: result.access_token, refresh};
  });
}

function refresh(http, token) {
  return exchange(http, {grant_type: 'refresh_token', refresh_token: token});
}

function revoke(token) {
  const body = {token, token_type_hint: 'refresh_token', client_id: CLIENT_ID};
  transport().send(ISSUER + '/oauth/revoke', {}, body).catch(() => {});
}

function begin() {
  const http = transport();
  let timer, deadline, deviceId, code, interval, expires;
  let resolve, reject;
  const result = new Promise((ok, fail) => { resolve = ok; reject = fail; });

  function cancel(reason) {
    clearTimeout(timer);
    clearTimeout(deadline);
    http.close();
    reject(reason);
  }

  function schedule() {
    if (http.closed) return;
    if (Date.now() >= expires) return cancel(EXPIRED);
    timer = setTimeout(poll, interval);
  }

  function poll() {
    if (Date.now() >= expires) return cancel(EXPIRED);
    http.send(DEVICE + 'token', {}, {
      device_auth_id: deviceId, user_code: code
    }, status => {
      if (status === 429) interval += 5000;
      if (status === 403 || status === 404 || status === 429 || status >= 500) return null;
      if (status === 400) return FAILED;
    }).then(grant => {
      if (http.closed) return;
      if (grant === null) return schedule();
      if (!grant || !validToken(grant.authorization_code) || !validToken(grant.code_verifier)) throw FAILED;
      clearTimeout(deadline);
      code = null;
      return exchange(http, {
        grant_type: 'authorization_code',
        code: grant.authorization_code,
        code_verifier: grant.code_verifier,
        redirect_uri: ISSUER + '/deviceauth/callback'
      }).then(resolve);
    }).catch(error => {
      if (isTemporary(error)) {
        if (code) return schedule();
        // An approval can be exchanged only once.
        return cancel('Connection lost. Get a new code');
      }
      cancel(error);
    });
  }

  http.send(DEVICE + 'usercode', {}, {client_id: CLIENT_ID}).then(info => {
    if (http.closed) return;
    if (!info || !validToken(info.device_auth_id) || !validToken(info.user_code) ||
        !/^[A-Za-z0-9-]{4,32}$/.test(info.user_code)) throw 'No code received';
    deviceId = info.device_auth_id;
    code = info.user_code;
    interval = Math.max(5, Number(info.interval) || 5) * 1000;
    const lifetime = Math.min(900, Number(info.expires_in) || 900) * 1000;
    expires = Date.now() + lifetime;
    deadline = setTimeout(() => cancel(EXPIRED), lifetime);
    schedule();
  }).catch(cancel);

  return {result, cancel, get code() { return code; }};
}

module.exports = {begin, refresh, revoke};
