// Exercise the compiled PBW, including the HTML -> PKJS -> watch boundaries.
// There is no network or device access in this test.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const vm = require('node:vm');
const {join, basename, dirname} = require('node:path');
const pbw = join(__dirname, '../build', basename(dirname(__dirname)) + '.pbw');
const entry = name => execFileSync('unzip', ['-p', pbw, name], {encoding: 'utf8'});
const js = entry('pebble-js-app.js');
const metadata = JSON.parse(entry('appinfo.json'));

function fixtureToken(seconds = 3600) {
  const data = {exp: Math.floor(Date.now() / 1000) + seconds,
    'https://api.openai.com/auth': {chatgpt_account_id: 'fixture'}};
  return 'fake.' + Buffer.from(JSON.stringify(data)).toString('base64url') + '.fake';
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function item(id, text, mine = false) {
  return {id: String(id), account_user_id: mine ? 'me' : 'dot',
    created_at: new Date(id * 1000).toISOString(), content: {text}};
}
const topic = 'calpico-chatgpt-messaging';
function signedIn() {
  return new Map([['pico.accessToken', fixtureToken()]]);
}

function boot(storage = new Map(), override = () => {}, live = false) {
  const sockets = [];
  class WebSocket {
    constructor(url) {
      this.url = url;
      sockets.push(this);
    }
    send(text) { this.sent = JSON.parse(text); }
    close() { this.closed = true; }
    frames(data) { this.onmessage({data: JSON.stringify(data)}); }
    subscribe() {
      this.onopen();
      this.frames([{id: 2, reply: {type: 'subscribe', topic}}]);
    }
    event(type, payload = {}) {
      this.frames([{type: 'message', topic_id: topic, payload: {
        type: 'calpico-' + type, payload: {room_id: 'r', ...payload}
      }}]);
    }
  }
  const events = {}, packets = [], calls = [], timers = new Map();
  let url;
  let drop = () => false;
  const attempts = [];
  const replies = [];
  const history = [item(2, 'Hello'), item(1, 'Hi', true)];
  const room = {id: 'r', type: 'DM', app_source: 'chatgpt:messaging', aeon_id: 'a',
    members: [{aeon_id: 'a', account_user_id: 'dot'}]};
  const response = ({path, body}) => {
    if (path === '/celsius/ws/user') return {websocket_url: 'wss://ws.chatgpt.com/?fixture=' + calls.length};
    if (path === '/tbo/primary') return {selection: {
      available: true, messaging_room_id: 'r', aeon_id: 'a', thread_id: 't'}};
    if (path === '/tbo/by-thread/t') return {display_name: 'Juniper', status: 'active', id: 'a', messaging_room_id: 'r'};
    if (path === '/messaging/rooms/r') return room;
    if (path === '/messaging/rooms/r/messages' && body)
      return {id: 'q', request_id: body.request_id};
    if (path.startsWith('/messaging/rooms/r/messages?limit=32'))
      return {items: path.includes('&after=') ? replies : history};
    throw Error('Unexpected request');
  };
  class XHR {
    headers = {};
    setRequestHeader(key, value) { this.headers[key] = value; }
    open(method, url) {
      assert.ok(url.startsWith('https://chatgpt.com/backend-api/'));
      this.path = url.slice('https://chatgpt.com/backend-api'.length);
      this.method = method;
    }
    abort() { this.cancelled = true; this.onabort(); }
    send(json) {
      this.body = JSON.parse(json);
      calls.push(this);
      queueMicrotask(() => {
        if (this.cancelled) return;
        this.status = 200;
        const result = override(this) || response(this);
        this.responseText = JSON.stringify(result);
        this.onload();
      });
    }
  }
  vm.runInNewContext(js, {
    XMLHttpRequest: XHR, atob, TextDecoder, WebSocket: live ? WebSocket : undefined,
    localStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    Pebble: {
      addEventListener(type, fn) { events[type] = fn; },
      openURL(value) { url = value; },
      sendAppMessage(packet, ok, fail) {
        attempts.push(packet);
        if (drop(packet)) return fail();
        packets.push(packet);
        ok();
      }
    }
  });
  events.ready();
  function config(data) {
    return new Promise(resolve => events.configmessage({data, respond: resolve}));
  }
  return {
    storage, packets, calls, replies, history, config, timers, sockets, attempts,
    dropWhen(predicate) { drop = predicate; },
    ask(turn) { events.appmessage({payload: {QUESTION: 'Question', TURN: turn}}); },
    older() { events.appmessage({payload: {OLDER: 1}}); },
    async poll(delay = 2000) {
      const fn = [...timers.keys()].find(fn => timers.get(fn) === delay);
      assert.ok(fn, 'missing timer ' + delay);
      timers.delete(fn);
      fn();
      await tick();
    },
    page() {
      events.showConfiguration();
      assert.ok(url.startsWith('data:text/html;charset=utf-8,'));
      const html = decodeURIComponent(url.slice(url.indexOf(',') + 1));
      const els = {};
      for (const [, id] of html.matchAll(/id="(\w+)"/g)) els[id] = {};
      const context = {
        document: {getElementById: id => els[id]}, setTimeout() {},
        Pebble: {
          addEventListener(type, fn) { assert.equal(type, 'ready'); fn({target: 'pkjs'}); },
          sendMessage(target, data) { assert.equal(target, 'pkjs'); return config(data); }
        }
      };
      context.window = context;
      vm.runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], context);
      return {els, html, url};
    }
  };
}

module.exports = {boot, fixtureToken, signedIn, tick, item, topic, metadata, entry};
