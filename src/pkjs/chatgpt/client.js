const mark = require('../profile');
const session = require('./session');
const messages = require('./messages');
const {isTemporary, SEND_TIMEOUT} = session;

const {WATCH_MARK} = messages;

const UNCONFIRMED = 'Could not confirm delivery';
const UPLOAD_TIMEOUT = 60000;
const MESSAGE_LIMIT = 32;
const OPENING_SIZE = 4;
const PAGE_SIZE = 10;
// A few messages have nothing to show. ChatGPT is slow to return links, so this asks for few.
const SPARE = 4;

function requestId() {
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16));
}

function checkRoom(room, profile) {
  if (room.id !== profile.messaging_room_id || room.aeon_id !== profile.id ||
      room.type !== 'DM' || room.app_source !== 'chatgpt:messaging' || !Array.isArray(room.members)) {
    throw 'Could not verify the Dot room';
  }
  const member = room.members.find(person => person.aeon_id === profile.id && person.account_user_id);
  if (!member) throw 'Could not verify the Dot member';
  const name = profile.display_name || member.name;
  const {appearance} = profile.avatar_manifest || {};
  return {
    id: room.id,
    member: member.account_user_id,
    name: typeof name === 'string' ? name.trim() : '',
    color: appearance && appearance.color || profile.color
  };
}

function verifyDot(request) {
  mark('verify');
  return request('/tbo/primary').then(result => {
    const selected = result.selection;
    if (!selected || !selected.available || !selected.aeon_id ||
        !selected.thread_id || !selected.messaging_room_id) {
      throw 'Set up a Dot in ChatGPT';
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
    return request(roomPath(profile.messaging_room_id)).then(room => {
      const verified = checkRoom(room, profile);
      mark('verified');
      return verified;
    });
  });
}

function roomPath(id) {
  return '/messaging/rooms/' + encodeURIComponent(id);
}

function client(tokens, onRenew, onReject) {
  const connection = session.open(tokens, onRenew, onReject);
  const {request} = connection;
  const sent = new Set();
  let verified = null;

  function verify() {
    if (!verified) {
      verified = verifyDot(request).catch(error => {
        verified = null;
        throw error;
      });
    }
    return verified;
  }

  function read(room, direction, cursor, limit = MESSAGE_LIMIT) {
    let path = roomPath(room.id) + '/messages?limit=' + limit;
    if (cursor) path += '&' + direction + '=' + encodeURIComponent(cursor);
    return request(path).then(page => {
      if (!Array.isArray(page.items)) throw 'Unexpected history format';
      return page.items;
    });
  }

  function ask(room, question) {
    sent.add(question.id);
    const body = {
      content: {text: question.text + (question.marked ? ' ' + WATCH_MARK : '')},
      request_id: question.id,
      idempotency_token: question.id
    };
    if (question.picked) {
      body.reply_to = {message_id: question.picked.message};
      body.message_metadata = {option_picker: {selection: question.picked.selection}};
    }
    const matches = item => item.id && item.request_id === question.id && !item.deleted_at;

    function post(retry) {
      return request(roomPath(room.id) + '/messages', {json: body, timeoutError: SEND_TIMEOUT}).then(message => {
        if (!matches(message)) throw UNCONFIRMED;
        return message.id;
      }).catch(error => {
        if (connection.closed || (error !== SEND_TIMEOUT && error !== UNCONFIRMED && !isTemporary(error))) {
          throw error;
        }
        // ChatGPT may have saved the message before the connection dropped.
        return read(room).then(items => {
          const accepted = items.find(matches);
          if (accepted) return accepted.id;
          if (retry && error === SEND_TIMEOUT) return post(false);
          throw error === SEND_TIMEOUT ? UNCONFIRMED : error;
        });
      });
    }
    return post(true);
  }

  return {
    ask,
    verify,
    tokens: connection.tokens,
    close: connection.close,
    socketUrl() {
      return request('/celsius/ws/user').then(endpoint => endpoint.websocket_url);
    },
    history(room, before) {
      const size = before ? PAGE_SIZE : OPENING_SIZE;
      const limit = size + SPARE;
      mark('history');
      return read(room, 'before', before, limit).then(items => {
        mark('history_received');
        return messages.history(items, room.member, size, limit, sent);
      });
    },
    since(room, after) {
      return read(room, 'after', after).then(items => messages.updates(items, room.member, sent));
    },
    speak(text, onPart) {
      return request('/read-aloud/synthesize?format=opus', {json: {message_parts: [text]}, onPart});
    },
    transcribe(audio) {
      return request('/transcribe', Object.assign({timeout: UPLOAD_TIMEOUT}, audio)).then(result => {
        const text = typeof result.text === 'string' ? result.text.trim() : '';
        if (!text || text.includes('\0')) throw 'No speech detected';
        return text;
      });
    },
  };
}

module.exports = {client, requestId, OPENING_SIZE};
