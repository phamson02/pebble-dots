const SETUP = 'Open Dots settings in Pebble';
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
  if (!status) return OFFLINE;
  if (status === 408 || status >= 500) return TEMPORARY;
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
    const {headers = {}, timeout = 8000, timeoutError = OFFLINE, onStatus, download} = options;
    const {body, contentType} = encode(options);
    return new Promise((resolve, reject) => {
      if (closed) return reject(SETUP);
      // A reading can be stopped during token renewal, before this request even opens.
      if (download && download.cancelled) return reject(OFFLINE);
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
        if (download) download.abort = null;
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
        if (download) {
          // PebbleKit can supply a Uint8Array view or an ArrayBuffer.
          try {
            const data = xhr.response;
            if (data && data.byteLength) {
              const bytes = ArrayBuffer.isView(data)
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
              return finish(null, bytes);
            }
          } catch (_) { /* Invalid or unavailable binary response. */ }
          return finish('Unexpected audio response');
        }
        try { finish(null, JSON.parse(xhr.responseText)); }
        catch (_) { finish('Unexpected ChatGPT response'); }
      };
      try {
        if (download) {
          xhr.responseType = 'arraybuffer';
          download.abort = () => {
            finish(OFFLINE);
            xhr.abort();
          };
        }
        xhr.send(body);
      } catch (_) { finish(OFFLINE); }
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
