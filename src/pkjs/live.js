const TOPIC = 'calpico-chatgpt-messaging';
const SUBSCRIBE = JSON.stringify([
  {id: 1, command: {type: 'connect', presence: {type: 'presence', state: 'background'}}},
  {id: 2, command: {type: 'subscribe', topic_id: TOPIC}}
]);

module.exports = function subscribe(api, room, handlers) {
  let socket, timer;
  let stopped = false;
  let live = false;
  let delay = 2000;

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
    if (live) {
      live = false;
      handlers.connected(false);
    }
    timer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, 30000);
  }

  function handle(frame) {
    if (!frame || !socket) return;
    if (frame.id === 2) {
      if (!frame.reply || frame.reply.type !== 'subscribe' || frame.reply.topic !== TOPIC) {
        return lost();
      }
      clearTimeout(timer);
      live = true;
      delay = 2000;
      handlers.connected(true);
      return;
    }
    if (!live || frame.type !== 'message' || frame.topic_id !== TOPIC) return;
    // The subscription receives events for the whole account.
    const signal = frame.payload;
    const payload = signal && signal.payload;
    if (!payload || (payload.room_id || (payload.room && payload.room.id)) !== room.id) return;
    if (signal.type === 'calpico-is-responding-heartbeat') {
      if (payload.source && payload.source.account_user_id === room.member) handlers.typing(payload.typing !== false);
    } else if (signal.type === 'calpico-message-add' || signal.type === 'calpico-message-update') {
      const sender = payload.message && payload.message.account_user_id;
      if (!sender || sender === room.member) handlers.changed();
    }
  }

  function connect() {
    if (stopped || typeof WebSocket === 'undefined') return;
    api.socketUrl().then(url => {
      if (stopped || typeof url !== 'string' || !/^wss:\/\/ws\.chatgpt\.com[/?]/.test(url)) return;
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
          const text = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
          frames = JSON.parse(text);
        } catch (_) { return; }
        if (Array.isArray(frames)) frames.forEach(handle);
      };
      ws.onclose = ws.onerror = () => { if (socket === ws) lost(); };
    }).catch(lost);
  }

  connect();
  return () => {
    stopped = true;
    close();
  };
};
