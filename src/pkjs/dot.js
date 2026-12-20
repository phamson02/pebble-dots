const messages = require('./messages');
const BASE = 'https://chatgpt.com/backend-api';
const SETUP = 'Open Dots settings in Pebble';
const OFFLINE = 'Check your phone connection';
const MESSAGE_LIMIT = 32;

function description(error) {
  return typeof error === 'string' ? error : 'Could not connect to ChatGPT';
}

function identity(token) {
  let account, expires;
  try {
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw Error();
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    account = claims['https://api.openai.com/auth'].chatgpt_account_id;
    if (!account || !/^[\w-]+$/.test(account) || !Number.isFinite(claims.exp)) throw Error();
    expires = claims.exp * 1000;
  } catch (_) {
    throw 'Check the access token';
  }
  if (expires <= Date.now()) throw 'Token expired. Reconnect in Dots settings';
  return {account, expires};
}

function checkRoom(room, profile) {
  if (room.id !== profile.messaging_room_id || room.aeon_id !== profile.id ||
      room.type !== 'DM' || room.app_source !== 'chatgpt:messaging' || !Array.isArray(room.members)) {
    throw 'Could not verify the Dot room';
  }
  const member = room.members.find(person => person.aeon_id === profile.id && person.account_user_id);
  if (!member) throw 'Could not verify the Dot member';
  const name = profile.display_name || member.name;
  return {
    id: room.id,
    member: member.account_user_id,
    name: typeof name === 'string' ? name.trim() : ''
  };
}

function verifyDot(request) {
  return request('/tbo/primary').then(result => {
    const selected = result.selection;
    if (!selected || !selected.available || !selected.aeon_id ||
        !selected.thread_id || !selected.messaging_room_id) {
      throw 'Choose a primary Dot in ChatGPT';
    }
    return request('/tbo/by-thread/' + encodeURIComponent(selected.thread_id)).then(profile => {
      if (profile.status !== 'active' || profile.id !== selected.aeon_id ||
          profile.messaging_room_id !== selected.messaging_room_id ||
          (profile.active_root_thread_id && profile.active_root_thread_id !== selected.thread_id)) {
        throw 'Could not verify the Dot profile';
      }
      return profile;
    });
  }).then(profile => {
    return request(roomPath(profile.messaging_room_id)).then(room => checkRoom(room, profile));
  });
}

function roomPath(id) {
  return '/messaging/rooms/' + encodeURIComponent(id);
}

function httpError(status) {
  if (status === 401) return SETUP;
  if (status === 429) return 'ChatGPT rate limit. Try later';
  if (status === 403) return 'ChatGPT blocked the request';
  if (!status || status >= 502) return OFFLINE;
  if (status < 200 || status >= 300) return 'ChatGPT is unavailable';
}

function client(token) {
  const user = identity(token);
  const pending = new Set();
  let verified = null;
  let closed = false;

  function request(path, body) {
    return new Promise((resolve, reject) => {
      if (closed || Date.now() >= user.expires) return reject(SETUP);
      const xhr = new XMLHttpRequest();
      pending.add(xhr);
      // Some PebbleKit runtimes ignore xhr.timeout.
      const timer = setTimeout(() => {
        finish(OFFLINE);
        xhr.abort();
      }, 8500);

      function finish(error, value) {
        clearTimeout(timer);
        if (!pending.delete(xhr)) return;
        if (error) reject(error);
        else resolve(value);
      }

      xhr.open(body ? 'POST' : 'GET', BASE + path, true);
      xhr.timeout = 8000;
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.setRequestHeader('ChatGPT-Account-Id', user.account);
      xhr.setRequestHeader('X-OpenAI-Expected-Account-Id', user.account);
      if (body) xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onerror = xhr.ontimeout = xhr.onabort = () => {
        finish(xhr._notAllowed ? 'Allow ChatGPT in Dots permissions' : OFFLINE);
      };
      xhr.onload = () => {
        const error = httpError(xhr.status);
        if (error) return finish(error);
        try { finish(null, JSON.parse(xhr.responseText)); }
        catch (_) { finish('Unexpected ChatGPT response'); }
      };
      xhr.send(body ? JSON.stringify(body) : null);
    });
  }

  function verify() {
    if (!verified) {
      verified = verifyDot(request).catch(error => {
        verified = null;
        throw error;
      });
    }
    return verified;
  }

  function read(room, direction, cursor) {
    let path = roomPath(room.id) + '/messages?limit=' + MESSAGE_LIMIT;
    if (cursor) path += '&' + direction + '=' + encodeURIComponent(cursor);
    return request(path).then(page => {
      if (!Array.isArray(page.items)) throw 'Unexpected history format';
      return page.items;
    });
  }

  return {
    verify,
    expires: user.expires,
    socketUrl() {
      return request('/celsius/ws/user').then(endpoint => endpoint.websocket_url);
    },
    history(room, before) {
      return read(room, 'before', before).then(items => messages.history(items, room.member, MESSAGE_LIMIT));
    },
    answer(room, after) {
      return read(room, 'after', after).then(items => messages.answer(items, room.member));
    },
    ask(room, question) {
      const body = {
        content: {text: question.text},
        request_id: question.id,
        idempotency_token: question.id
      };
      return request(roomPath(room.id) + '/messages', body).then(message => {
        if (!message.id || message.request_id !== question.id) throw 'Could not confirm delivery';
        return message.id;
      });
    },
    close() {
      closed = true;
      pending.forEach(xhr => xhr.abort());
    }
  };
}

module.exports = {client, description, SETUP, OFFLINE};
