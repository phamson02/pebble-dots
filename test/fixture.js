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
const adpcm = require('../src/pkjs/adpcm');

function fixtureToken(seconds = 3600, account = 'fixture') {
  const now = Math.floor(Date.now() / 1000);
  const data = {iat: now, exp: now + seconds,
    'https://api.openai.com/auth': {chatgpt_account_id: account}};
  return 'fake.' + Buffer.from(JSON.stringify(data)).toString('base64url') + '.fake';
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function item(id, text, mine = false) {
  return {id: String(id), account_user_id: mine ? 'me' : 'dot',
    created_at: new Date(id * 1000).toISOString(), content: {text}};
}
const topic = 'calpico-chatgpt-messaging';
function signedIn(access = fixtureToken()) {
  return new Map([['dots.device', JSON.stringify({access, refresh: 'refresh-1'})]]);
}

// PebbleKit JS calls itself PKJS on an iPhone. It runs without a browser there, so it has none of
// these: JavascriptCoreJsRunner.kt in github.com/coredevices/mobileapp has all that it adds.
const BROWSER_ONLY = ['fetch', 'OfflineAudioContext', 'TextDecoder'];

function boot(storage = new Map(), override = () => {}, live = false, platform, userAgent = process.env.DOTS_PHONE) {
  const sockets = [], logs = [];
  let now;
  class Clock extends Date {
    static now() { return now === undefined ? Date.now() : now; }
  }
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
      this.frames([{id: 1, reply: {type: 'connect', subscriptions: []}},
        {id: 2, reply: {type: 'subscribe', topic_id: topic}}]);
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
  let hold = () => false;
  const held = [];
  const attempts = [];
  const replies = [];
  const history = [item(2, 'Hello'), item(1, 'Hi', true)];
  const room = {id: 'r', type: 'DM', app_source: 'chatgpt:messaging', aeon_id: 'a',
    members: [{aeon_id: 'a', account_user_id: 'dot'}]};
  const response = ({path, body}) => {
    if (path === '/api/accounts/deviceauth/usercode')
      return {user_code: 'ABCD-1234', device_auth_id: 'private-attempt-id', interval: '5'};
    if (path === '/api/accounts/deviceauth/token')
      return {authorization_code: 'short+lived', code_verifier: 'proof/with=symbols'};
    if (path === '/oauth/token')
      return {access_token: fixtureToken(7200), refresh_token: 'rotated-refresh'};
    if (path === '/oauth/revoke') return {};
    if (path === '/transcribe') return {text: 'Test question'};
    if (path === '/celsius/ws/user') return {websocket_url: 'wss://ws.chatgpt.com/?fixture=' + calls.length};
    if (path === '/tbo/primary') return {selection: {
      available: true, messaging_room_id: 'r', aeon_id: 'a', thread_id: 't'}};
    if (path === '/tbo/by-thread/t') return {display_name: 'Juniper', avatar_manifest: {appearance: {color: 'coral'}}, status: 'active', id: 'a', messaging_room_id: 'r'};
    if (path === '/messaging/rooms/r') return room;
    if (path === '/messaging/rooms/r/messages' && body)
      return {id: 'q', request_id: body.request_id};
    const query = path.match(/^\/messaging\/rooms\/r\/messages\?limit=(\d+)(?:&(before|after|around)=(.+))?$/);
    if (query) {
      const [, limit, direction, cursor] = query;
      if (direction === 'around') {
        const message = replies.concat(history).find(item => item.id === decodeURIComponent(cursor));
        return {items: message ? [message] : []};
      }
      if (direction !== 'after') {
        const newer = history.findIndex(old => old.id === cursor) + 1;
        return {items: history.slice(newer, newer + Number(limit))};
      }
      const seen = replies.find(reply => reply.id === cursor);
      return {items: replies.filter(reply => !seen || reply.created_at > seen.created_at)};
    }
    throw Error('Unexpected request');
  };
  class XHR {
    headers = {};
    setRequestHeader(key, value) { this.headers[key] = value; }
    open(method, url) {
      if (url.startsWith('https://auth.openai.com/')) {
        assert.equal(method, 'POST');
        this.path = new URL(url).pathname;
        assert.equal(url, 'https://auth.openai.com' + this.path);
        this.method = method;
        return;
      }
      assert.match(url, /^https:\/\/chatgpt\.com\/backend-api\//);
      this.path = url.slice('https://chatgpt.com/backend-api'.length);
      this.method = method;
    }
    abort() { this.cancelled = true; this.onabort(); }
    send(json) {
      if (this.path === '/oauth/token') this.body = Object.fromEntries(new URLSearchParams(json));
      else this.body = this.path === '/transcribe' ? Buffer.from(json) : JSON.parse(json);
      calls.push(this);
      queueMicrotask(() => {
        if (this.cancelled) return;
        this.status = 200;
        const result = override(this) || response(this);
        if (this.stalled) return;
        this.responseText = JSON.stringify(result);
        this.onload();
      });
    }
  }
  function fetch(url, {method, headers, body}) {
    const queue = [];
    let wake = () => {};
    const read = () => queue.length ? queue.shift()() :
      new Promise(resolve => { wake = resolve; }).then(read);
    const request = {path: url.replace('https://chatgpt.com/backend-api', ''), method, headers, body: JSON.parse(body),
      receive(size, done) {
        queue.push(() => Promise.resolve({value: new Uint8Array(size)}));
        if (done) queue.push(() => Promise.resolve({done}));
        wake();
      },
      breakOff() {
        queue.push(() => Promise.reject(new TypeError('network error')));
        wake();
      }};
    calls.push(request);
    override(request);
    const cancel = () => { request.cancelled = true; return Promise.resolve(); };
    return Promise.resolve({status: request.status || 200, body: {getReader: () => ({read, cancel})}});
  }
  const globals = {
    OfflineAudioContext: class {
      decodeAudioData(file) {
        if (!file.byteLength) throw new TypeError('Empty recording');
        return Promise.resolve({getChannelData: () => new Float32Array(file.byteLength).map((_, i) => i % 16 < 8 ? 0.2 : -0.2)});
      }
    },
    console: {log: (...args) => logs.push(args.join(' '))},
    Date: Clock, fetch, XMLHttpRequest: XHR, atob, TextDecoder, WebSocket: live ? WebSocket : undefined,
    navigator: userAgent === undefined ? undefined : {userAgent},
    localStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    Pebble: {
      getActiveWatchInfo: () => ({platform}),
      addEventListener(type, fn) { events[type] = fn; },
      openURL(value) { url = value; },
      sendAppMessage(packet, ok, fail) {
        attempts.push(packet);
        if (drop(packet)) return fail();
        packets.push(packet);
        if (hold(packet)) held.push(ok);
        else ok();
      }
    }
  };
  if (userAgent === 'PKJS') BROWSER_ONLY.forEach(name => delete globals[name]);
  vm.runInNewContext(js, globals);
  let recorder;
  events.ready();
  function config(data) {
    return new Promise(resolve => events.configmessage({data, respond: resolve}));
  }
  return {
    storage, packets, calls, replies, history, room, config, timers, sockets, attempts, logs,
    setTime(ms) { now = ms; },
    dropWhen(predicate) { drop = predicate; },
    // The watch gets the packet, but the phone only hears so later.
    holdWhen(predicate) { hold = predicate; },
    acknowledge() { held.splice(0).forEach(ok => ok()); },
    ask(turn, text = 'Question', number = 0) {
      events.appmessage({payload: {QUESTION: text, NUMBER: number, TURN: turn}});
    },
    startAudio() { recorder = Object.assign(adpcm(), {index: 0}); },
    audio(samples) {
      const bytes = [];
      for (let i = 0; i < samples.length; i += 2) {
        bytes.push(recorder.encode(samples[i]) << 4 | recorder.encode(samples[i + 1]));
      }
      const packet = {SOUND: bytes, INDEX: recorder.index++};
      events.appmessage({payload: packet});
      return packet;
    },
    receive(packet) { events.appmessage({payload: packet}); },
    submit(turn) { events.appmessage({payload: {DICTATE: 1, TURN: turn}}); },
    speak(on) { events.appmessage({payload: {SPEAK: on, READING: 1}}); },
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
      for (const [, id] of html.matchAll(/id="(\w+)"/g)) els[id] = {style: {}};
      const context = {
        document: {
          getElementById: id => els[id],
          execCommand(name) { assert.equal(name, 'copy'); context.copied = context.selected.textContent; return true; },
          addEventListener(type, fn) { assert.equal(type, 'visibilitychange'); this.resume = fn; }
        },
        getSelection: () => ({
          selectAllChildren(node) { context.selected = node; },
          removeAllRanges() { context.selected = null; }
        }),
        setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
        clearTimeout(fn) { timers.delete(fn); },
        Pebble: {
          addEventListener(type, fn) { assert.equal(type, 'ready'); fn({target: 'pkjs'}); },
          openUrl(link) { context.opened = link; return Promise.resolve(true); },
          sendMessage(target, data) { assert.equal(target, 'pkjs'); return config(data); }
        }
      };
      context.window = context;
      vm.runInNewContext(html.match(/<script>([\s\S]+)<\/script>/)[1], context);
      return {els, html, url, context};
    }
  };
}

function unpack(bytes) {
  let sample = 0;
  let step = 16;
  return bytes.flatMap(byte => [byte >> 4, byte & 15]).map(code => {
    const change = step * (2 * (code & 7) + 1) >> 3;
    sample += code & 8 ? -change : change;
    step = Math.max(16, Math.min(24576, step * [57, 57, 57, 57, 77, 102, 128, 153][code & 7] >> 6));
    return sample;
  });
}

module.exports = {unpack, boot, fixtureToken, signedIn, tick, item, topic, metadata, entry};
