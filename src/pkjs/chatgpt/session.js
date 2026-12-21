const {transport, validToken, httpError, SETUP, OFFLINE, SEND_TIMEOUT} = require('./http');
const device = require('./device');
const ORIGIN = 'https://chatgpt.com';
const API = '/backend-api';
const SESSION = '/api/auth/session';
const SESSION_COOKIE = '__Secure-next-auth.session-token';
const RENEW_EARLY = 5 * 60 * 1000;
const EXPIRED = 'Sign-in expired';

function description(error) {
  return typeof error === 'string' ? error : 'Could not connect to ChatGPT';
}

function identity(token) {
  let account, subject, issued, expires;
  try {
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error();
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    account = claims['https://api.openai.com/auth'].chatgpt_account_id;
    if (!account || !/^[\w-]+$/.test(account) || !Number.isFinite(claims.exp)) throw Error();
    subject = claims.sub;
    issued = claims.iat;
    expires = claims.exp * 1000;
  } catch (_) {
    throw 'Invalid ChatGPT sign-in';
  }
  return {account, subject, issued, expires};
}

function open(tokens, onRenew) {
  let user = identity(tokens.access);
  const http = transport();
  let renewing = null;
  if (expired()) throw EXPIRED;

  function expired() { return !tokens.session && !tokens.refresh && user.expires <= Date.now(); }

  // PebbleKit's XMLHttpRequest only delivers complete responses.
  function stream(url, headers, body, onPart) {
    const options = {
      method: 'POST', body: JSON.stringify(body),
      headers: Object.assign({'Content-Type': 'application/json'}, headers)
    };
    return fetch(url, options).catch(() => { throw OFFLINE; }).then(response => {
      const error = httpError(response.status);
      if (error) throw error;
      const reader = response.body.getReader();
      const read = () => reader.read().then(part => {
        if (part.done) return;
        onPart(part.value);
        return read();
      });
      return read();
    });
  }

  function adopt(next) {
    if (http.closed || !next || !validToken(next.access)) throw SETUP;
    let renewed;
    try { renewed = identity(next.access); } catch (_) { throw SETUP; }
    if (renewed.account !== user.account || (user.subject && renewed.subject !== user.subject) ||
        renewed.expires <= Date.now()) throw SETUP;
    tokens = next;
    user = renewed;
    onRenew(tokens);
  }

  // For sign-ins pasted into 0.2.0 or earlier.
  function renewLegacy() {
    return http.send(ORIGIN + SESSION + '?refresh=true&reason=token_expired', {
      Cookie: SESSION_COOKIE + '=' + tokens.session,
      Authorization: 'Bearer ' + tokens.access,
      'X-OpenAI-Failed-Access-Token-Iat': String(user.issued)
    }).then(page => ({
      access: page && page.accessToken,
      session: page && validToken(page.sessionToken) ? page.sessionToken : tokens.session
    }));
  }

  // Renewing can replace the refresh token, so requests share one renewal.
  function renew() {
    if (!renewing) {
      const done = () => { renewing = null; };
      renewing = (tokens.refresh ? device.refresh(http, tokens.refresh) : renewLegacy()).then(adopt);
      renewing.then(done, done);
    }
    return renewing;
  }

  function call(path, body, onPart) {
    if (http.closed || Date.now() >= user.expires) return Promise.reject(SETUP);
    return (onPart ? stream : http.send)(ORIGIN + API + path, {
      Authorization: 'Bearer ' + tokens.access,
      'ChatGPT-Account-Id': user.account,
      'X-OpenAI-Expected-Account-Id': user.account
    }, body, onPart);
  }

  function request(path, body, onPart) {
    if (!tokens.session && !tokens.refresh) return call(path, body, onPart);
    if (user.expires - Date.now() < RENEW_EARLY) return renew().then(() => call(path, body, onPart));
    const used = tokens.access;
    return call(path, body, onPart).catch(error => {
      if (error !== SETUP || http.closed) throw error;
      const ready = used === tokens.access ? renew() : Promise.resolve();
      return ready.then(() => call(path, body, onPart));
    });
  }

  return {
    request,
    get closed() { return http.closed; },
    expired,
    tokens: () => tokens,
    expires: () => tokens.refresh || tokens.session ? 0 : user.expires,
    close: http.close
  };
}

module.exports = {open, description, EXPIRED, SETUP, OFFLINE, SEND_TIMEOUT};
