const ORIGIN = 'https://chatgpt.com';
const API = '/backend-api';
const SESSION = '/api/auth/session';
const SESSION_COOKIE = '__Secure-next-auth.session-token';
const RENEW_EARLY = 5 * 60 * 1000;
const EXPIRED = 'Sign-in expired';
const SETUP = 'Reconnect to ChatGPT';
const OFFLINE = 'Check your phone connection';
const SEND_TIMEOUT = new Error('Message timed out');

function description(error) {
  return typeof error === 'string' ? error : 'Could not connect to ChatGPT';
}

function validToken(value) {
  return typeof value === 'string' && /^[^\s;,]{1,16384}$/.test(value);
}

function identity(token) {
  let account, issued, expires;
  try {
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error();
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    account = claims['https://api.openai.com/auth'].chatgpt_account_id;
    if (!account || !/^[\w-]+$/.test(account) || !Number.isFinite(claims.exp)) throw Error();
    issued = claims.iat;
    expires = claims.exp * 1000;
  } catch (_) {
    throw 'Check the copied ChatGPT page';
  }
  return {account, issued, expires};
}

function httpError(status) {
  if (status === 401) return SETUP;
  if (status === 429) return 'ChatGPT rate limit. Try later';
  if (status === 403) return 'ChatGPT blocked the request';
  if (!status || status >= 502) return OFFLINE;
  if (status < 200 || status >= 300) return 'ChatGPT is unavailable';
}

function open(tokens, onRenew) {
  let user = identity(tokens.access);
  const pending = new Set();
  let renewing = null;
  let closed = false;
  if (expired()) throw EXPIRED;

  function expired() { return !tokens.session && user.expires <= Date.now(); }

  function send(path, headers, body) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(SETUP);
      const xhr = new XMLHttpRequest();
      const upload = body && body.contentType;
      const timeout = upload ? 60000 : 8000;
      const timeoutError = body && body.idempotency_token ? SEND_TIMEOUT : OFFLINE;
      pending.add(xhr);
      // Some PebbleKit runtimes ignore xhr.timeout.
      const timer = setTimeout(() => {
        finish(timeoutError);
        xhr.abort();
      }, timeout + 500);

      function finish(error, value) {
        clearTimeout(timer);
        if (!pending.delete(xhr)) return;
        if (error) reject(error);
        else resolve(value);
      }

      xhr.open(body ? 'POST' : 'GET', ORIGIN + path, true);
      xhr.timeout = timeout;
      Object.keys(headers).forEach(name => xhr.setRequestHeader(name, headers[name]));
      if (body) xhr.setRequestHeader('Content-Type', upload || 'application/json');
      xhr.ontimeout = () => finish(timeoutError);
      xhr.onerror = xhr.onabort = () => {
        finish(xhr._notAllowed ? 'Allow ChatGPT in Dots permissions' : OFFLINE);
      };
      xhr.onload = () => {
        const error = httpError(xhr.status);
        if (error) return finish(error);
        try { finish(null, JSON.parse(xhr.responseText)); }
        catch (_) { finish('Unexpected ChatGPT response'); }
      };
      xhr.send(upload ? body.data : body ? JSON.stringify(body) : null);
    });
  }

  // PebbleKit's XMLHttpRequest only delivers complete responses.
  function stream(path, headers, body, onPart) {
    const options = {
      method: 'POST', body: JSON.stringify(body),
      headers: Object.assign({'Content-Type': 'application/json'}, headers)
    };
    return fetch(ORIGIN + path, options).catch(() => { throw OFFLINE; }).then(response => {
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

  function adopt(page) {
    if (!page || !page.accessToken) throw SETUP;
    const renewed = identity(page.accessToken);
    if (renewed.account !== user.account || renewed.expires <= Date.now()) throw SETUP;
    tokens = {
      access: page.accessToken,
      session: validToken(page.sessionToken) ? page.sessionToken : tokens.session
    };
    user = renewed;
    onRenew(tokens);
  }

  function fetchSession(query, headers) {
    const cookie = {Cookie: SESSION_COOKIE + '=' + tokens.session};
    return send(SESSION + query, Object.assign(cookie, headers)).then(adopt);
  }

  // Renewing replaces the session token, so requests that need it share one renewal.
  function renew() {
    if (!renewing) {
      const done = () => { renewing = null; };
      renewing = fetchSession('?refresh=true&reason=token_expired', {
        Authorization: 'Bearer ' + tokens.access,
        'X-OpenAI-Failed-Access-Token-Iat': String(user.issued)
      });
      renewing.then(done, done);
    }
    return renewing;
  }

  function call(path, body, onPart) {
    if (Date.now() >= user.expires) return Promise.reject(SETUP);
    return (onPart ? stream : send)(API + path, {
      Authorization: 'Bearer ' + tokens.access,
      'ChatGPT-Account-Id': user.account,
      'X-OpenAI-Expected-Account-Id': user.account
    }, body, onPart);
  }

  function request(path, body, onPart) {
    if (!tokens.session) return call(path, body, onPart);
    if (user.expires - Date.now() < RENEW_EARLY) return renew().then(() => call(path, body, onPart));
    const used = tokens.access;
    return call(path, body, onPart).catch(error => {
      if (error !== SETUP || closed) throw error;
      const ready = used === tokens.access ? renew() : Promise.resolve();
      return ready.then(() => call(path, body, onPart));
    });
  }

  return {
    request,
    get closed() { return closed; },
    expired,
    tokens: () => tokens,
    expires: () => tokens.session ? 0 : user.expires,
    // Without a working session, the access token still connects until it expires.
    checkSession() {
      if (!tokens.session) return Promise.resolve();
      return fetchSession('').catch(error => {
        if (error === OFFLINE) throw error;
        tokens = {access: tokens.access, session: ''};
      });
    },
    close() {
      closed = true;
      pending.forEach(xhr => xhr.abort());
    }
  };
}

module.exports = {open, description, validToken, EXPIRED, SETUP, OFFLINE, SEND_TIMEOUT};
