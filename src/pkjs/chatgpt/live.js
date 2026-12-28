const TOPIC = 'calpico-chatgpt-messaging';
const ROOM_UPDATES = new Set([
  'calpico-room-read-receipt', 'calpico-room-read', 'calpico-room-metadata-update', 'calpico-room-update'
]);
const INITIAL_RETRY = 2000;
const MAX_RETRY = 30000;
const STABLE_CONNECTION = 60000;
const SUBSCRIBE = JSON.stringify([
  {id: 1, command: {type: 'connect', presence: {type: 'presence', state: 'background'}}},
  {id: 2, command: {type: 'subscribe', topic_id: TOPIC}}
]);

// An iPhone has no TextDecoder.
function decode(buffer) {
  const hex = byte => '%' + (byte + 256).toString(16).slice(1);
  return decodeURIComponent(Array.from(new Uint8Array(buffer), hex).join(''));
}

module.exports = function subscribe(api, room, handlers) {
  let socket, timer;
  let stopped = false;
  let subscribedAt = null;
  let delay = INITIAL_RETRY;

  function close() {
    clearTimeout(timer);
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    socket = null;
  }

  function lost() {
    close();
    if (stopped) return;
    if (subscribedAt !== null) {
      if (Date.now() - subscribedAt >= STABLE_CONNECTION) delay = INITIAL_RETRY;
      subscribedAt = null;
      handlers.connected(false);
    }
    timer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, MAX_RETRY);
  }

  function handle(frame) {
    if (!frame || !socket) return;
    if (frame.id === 2) {
      const reply = frame.reply;
      if (!reply || reply.type !== 'subscribe' ||
          (reply.topic_id === undefined ? reply.topic : reply.topic_id) !== TOPIC) {
        return lost();
      }
      clearTimeout(timer);
      subscribedAt = Date.now();
      handlers.connected(true);
      return;
    }
    if (subscribedAt === null || frame.type !== 'message' || frame.topic_id !== TOPIC) return;
    // The subscription receives events for the whole account.
    const signal = frame.payload;
    const payload = signal && signal.payload;
    if (!payload || (payload.room_id || (payload.room && payload.room.id)) !== room.id) return;
    if (signal.type === 'calpico-is-responding-heartbeat') {
      // While working on a follow-up, the Dot sends typing off with a progress emoji.
      const fromDot = payload.source && payload.source.account_user_id === room.member;
      const working = payload.progress && payload.progress.inline;
      const emoji = payload.progress && (Array.from((working || {}).emoji || '')[0] || '');
      if (fromDot && (payload.typing !== false || working)) {
        handlers.typing(emoji);
      }
    } else if (signal.type === 'calpico-message-add' || signal.type === 'calpico-message-update') {
      const sender = payload.message && payload.message.account_user_id;
      const reply = signal.type === 'calpico-message-add' && (!sender || sender === room.member);
      const id = payload.message_id || (payload.message && payload.message.id);
      // Only your own messages can carry a reaction from the Dot.
      const reacted = signal.type === 'calpico-message-update' && sender !== room.member;
      handlers.changed(reply, reacted && typeof id === 'string' ? id : '');
    } else if (ROOM_UPDATES.has(signal.type)) {
      handlers.receipt();
    }
  }

  function connect() {
    if (stopped || typeof WebSocket === 'undefined') return;
    api.socketUrl().then(url => {
      if (stopped) return;
      if (!url) return lost();
      if (typeof url !== 'string' || !/^wss:\/\/ws\.chatgpt\.com[/?]/.test(url)) {
        delay = MAX_RETRY;
        return lost();
      }
      const ws = new WebSocket(url);
      socket = ws;
      ws.binaryType = 'arraybuffer';
      timer = setTimeout(lost, 12000);
      ws.onopen = () => {
        if (socket !== ws) return;
        try { ws.send(SUBSCRIBE); } catch (_) { lost(); }
      };
      ws.onmessage = event => {
        if (socket !== ws) return;
        let frames;
        try {
          const text = typeof event.data === 'string' ? event.data : decode(event.data);
          frames = JSON.parse(text);
        } catch (_) { return; }
        if (Array.isArray(frames)) frames.forEach(handle);
      };
      ws.onclose = ws.onerror = () => { if (socket === ws) lost(); };
    }).catch(lost);
  }

  connect();
  return {
    reconnect: lost,
    stop() {
      stopped = true;
      close();
    }
  };
};
