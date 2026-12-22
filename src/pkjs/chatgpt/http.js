const SETUP = 'Reconnect to ChatGPT';
const OFFLINE = 'Check your phone connection';
const TEMPORARY = 'ChatGPT is temporarily unavailable';
const SEND_TIMEOUT = new Error('Message timed out');

function validToken(value) {
  return typeof value === 'string' && /^[^\s;,]{1,16384}$/.test(value);
}

function isTemporary(error) {
  return error === OFFLINE || error === TEMPORARY;
}

function httpError(status) {
  if (status === 401) return SETUP;
  if (status === 429) return 'ChatGPT rate limit. Try later';
  if (status === 403) return 'ChatGPT blocked the request';
  if (status === 408 || status === 500) return TEMPORARY;
  if (!status || status >= 502) return OFFLINE;
  if (status < 200 || status >= 300) return 'ChatGPT is unavailable';
}

function formEncode(fields) {
  return Object.keys(fields).map(key => key + '=' + encodeURIComponent(fields[key])).join('&');
}

// A request sends json, form fields or a raw body with its contentType. Without any, it is a GET.
function encode({json, form, body, contentType}) {
  if (json) return {body: JSON.stringify(json), contentType: 'application/json'};
  if (form) return {body: formEncode(form), contentType: 'application/x-www-form-urlencoded'};
  return {body: body || null, contentType};
}

function transport() {
  const pending = new Set();
  let closed = false;

  // onStatus can end a request early: null resolves with null, and a string rejects with it.
  function send(url, options) {
    const {headers = {}, timeout = 8000, timeoutError = OFFLINE, onStatus} = options;
    const {body, contentType} = encode(options);
    return new Promise((resolve, reject) => {
      if (closed) return reject(SETUP);
      const xhr = new XMLHttpRequest();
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

      xhr.open(body ? 'POST' : 'GET', url, true);
      xhr.timeout = timeout;
      Object.keys(headers).forEach(name => xhr.setRequestHeader(name, headers[name]));
      if (body) xhr.setRequestHeader('Content-Type', contentType);
      xhr.ontimeout = () => finish(timeoutError);
      xhr.onerror = xhr.onabort = () => {
        finish(xhr._notAllowed ? 'Allow ' + url.split('/')[2] + ' in Dots permissions' : OFFLINE);
      };
      xhr.onload = () => {
        if (onStatus) {
          const result = onStatus(xhr.status);
          if (result === null) return finish(null, null);
          if (result) return finish(result);
        }
        const error = httpError(xhr.status);
        if (error) return finish(error);
        try { finish(null, JSON.parse(xhr.responseText)); }
        catch (_) { finish('Unexpected ChatGPT response'); }
      };
      xhr.send(body);
    });
  }

  return {
    send,
    get closed() { return closed; },
    close() {
      closed = true;
      pending.forEach(xhr => xhr.abort());
    }
  };
}

module.exports = {transport, httpError, validToken, isTemporary, SETUP, OFFLINE, SEND_TIMEOUT};
