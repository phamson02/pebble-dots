const {transport, httpError, isTemporary, SETUP, OFFLINE, SEND_TIMEOUT} = require('./http');
const device = require('./device');
const ORIGIN = 'https://chatgpt.com';
const API = '/backend-api';
const RENEW_EARLY = 5 * 60 * 1000;
const RENEW_RETRY_MS = 30000;

function description(error) {
  return typeof error === 'string' ? error : 'Could not connect to ChatGPT';
}

function identity(token) {
  let account, subject, expires;
  try {
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error();
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    account = claims['https://api.openai.com/auth'].chatgpt_account_id;
    if (!account || !/^[\w-]+$/.test(account) || !Number.isFinite(claims.exp)) throw Error();
    subject = claims.sub;
    expires = claims.exp * 1000;
  } catch (_) {
    throw 'Invalid ChatGPT sign-in';
  }
  return {account, subject, expires};
}

// onReject reports that OpenAI refused to renew the sign-in, so callers never need to check for it.
function open(tokens, onRenew, onReject) {
  let user = identity(tokens.access);
  const http = transport();
  let renewing = null;
  let retryEarlyAt = 0;

  // PebbleKit's XMLHttpRequest only delivers complete responses.
  function stream(url, {headers, json, onPart}) {
    const options = {
      method: 'POST', body: JSON.stringify(json),
      headers: Object.assign({'Content-Type': 'application/json'}, headers)
    };
    return fetch(url, options).catch(() => { throw OFFLINE; }).then(response => {
      const error = httpError(response.status);
      if (error) throw error;
      const reader = response.body.getReader();
      const read = () => reader.read().then(part => {
        if (part.done) return;
        if (onPart(part.value) === false) return reader.cancel();
        return read();
      });
      return read();
    });
  }

  function adopt(next) {
    if (http.closed) throw SETUP;
    let renewed;
    try { renewed = identity(next.access); } catch (_) { throw SETUP; }
    if (renewed.account !== user.account || (user.subject && renewed.subject !== user.subject) ||
        renewed.expires <= Date.now()) throw SETUP;
    tokens = next;
    user = renewed;
    onRenew(tokens);
  }

  // Renewing can replace the refresh token, so requests share one renewal.
  function renew() {
    if (!renewing) {
      renewing = device.refresh(http, tokens.refresh).then(adopt);
      renewing.then(() => { renewing = null; }, error => {
        renewing = null;
        if (error === SETUP) onReject();
        else retryEarlyAt = Date.now() + RENEW_RETRY_MS;
      });
    }
    return renewing;
  }

  function call(path, options) {
    if (http.closed) return Promise.reject(SETUP);
    const headers = {
      Authorization: 'Bearer ' + tokens.access,
      'ChatGPT-Account-Id': user.account,
      'X-OpenAI-Expected-Account-Id': user.account
    };
    return (options.onPart ? stream : http.send)(ORIGIN + API + path, Object.assign({headers}, options));
  }

  // The options are those of http.js, or json and onPart to read the response as it arrives.
  function request(path, options = {}) {
    const left = user.expires - Date.now();
    if (left <= 0) return renew().then(() => call(path, options));
    // The current token still works, so nothing waits for an early renewal.
    if (left < RENEW_EARLY && Date.now() >= retryEarlyAt) renew();
    const used = tokens.access;
    return call(path, options).catch(error => {
      if (error !== SETUP || http.closed) throw error;
      const ready = used === tokens.access ? renew() : Promise.resolve();
      return ready.then(() => call(path, options));
    });
  }

  return {
    request,
    get closed() { return http.closed; },
    tokens: () => tokens,
    close: http.close
  };
}

module.exports = {open, description, isTemporary, SETUP, SEND_TIMEOUT};
