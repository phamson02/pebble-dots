// Runs the watch's own C code on this computer, with pebble.c in place of the watch. Link it to a
// phone from fixture.js to run both sides of Dots together.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const {readFileSync, readdirSync, renameSync} = require('node:fs');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {metadata, tick} = require('./fixture');

const root = join(__dirname, '..');
const keys = metadata.messageKeys;
const Type = {BYTES: 0, TEXT: 1, INT: 3};
const Button = {back: 0, up: 1, select: 2, down: 3};
const Align = ['left', 'center', 'right'];
const built = {};

function build(platform) {
  const settings = readFileSync(join(root, 'build/c4che', platform + '_cache.py'), 'utf8');
  const setting = name =>
    JSON.parse(settings.match(RegExp(`^${name} = (.*)$`, 'm'))[1].replaceAll('\'', '"'));
  const program = join(root, 'build', platform, 'watch');
  const sources = readdirSync(join(root, 'src/c')).filter(name => name.endsWith('.c'));
  execFileSync('cc', [
    '-std=gnu11', '-g', '-fsanitize=address,undefined', '-fno-sanitize-recover',
    // The watch reads the numbers in a message wherever they are.
    '-fno-sanitize=alignment',
    // The SDK has its own time.h.
    '-D_TIME_H', ...setting('DEFINES').map(name => '-D' + name),
    '-I', join(setting('PEBBLE_SDK_PLATFORM'), 'include'),
    '-I', join(root, 'build/include'), '-I', join(root, 'build', platform),
    ...sources.map(name => join(root, 'src/c', name)),
    join(root, 'build/src/message_keys.auto.c'), join(__dirname, 'pebble.c'),
    '-Wl,--wrap=malloc,--wrap=free', '-o', program + process.pid
  ], {timeout: 60000});
  renameSync(program + process.pid, program);
  return program;
}

// A message is a count, then the key, type, length and value of each part.
function pack(packet) {
  const parts = Object.entries(packet).map(([name, value]) => {
    const number = typeof value === 'number';
    const text = typeof value === 'string';
    const data = number ? Buffer.alloc(4) : Buffer.from(text ? value + '\0' : value);
    if (number) data.writeInt32LE(value);
    const head = Buffer.alloc(7);
    head.writeUInt32LE(keys[name]);
    head[4] = number ? Type.INT : text ? Type.TEXT : Type.BYTES;
    head.writeUInt16LE(data.length, 5);
    return Buffer.concat([head, data]);
  });
  return Buffer.concat([Buffer.of(parts.length), ...parts]).toString('hex');
}

function unpack(hex) {
  const bytes = Buffer.from(hex, 'hex');
  const packet = {};
  for (let at = 1; at < bytes.length;) {
    const key = bytes.readUInt32LE(at);
    const type = bytes[at + 4];
    const data = bytes.subarray(at + 7, at + 7 + bytes.readUInt16LE(at + 5));
    packet[Object.keys(keys).find(name => keys[name] === key)] =
      type === Type.BYTES ? [...data] :
        type === Type.TEXT ? data.toString('utf8', 0, data.length - 1) :
          data.readIntLE(0, data.length);
    at += 7 + data.length;
  }
  return packet;
}

// Starts Dots on a watch, and closes it at the end of the test. A text size of 0 is Small.
async function open(t, platform = 'emery', textSize = 1, connected = true) {
  built[platform] ||= build(platform);
  const child = spawn(built[platform], {env: {TZ: 'UTC', TEXT_SIZE: textSize, CONNECTED: Number(connected)}});
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  let errors = '';
  child.stderr.on('data', data => { errors += data; });

  let phone, seen, packet;
  async function answer() {
    const result = [];
    for (;;) {
      const {value, done} = await lines.next();
      if (done) await closed;
      assert.ok(!done, 'The watch stopped. ' + errors);
      if (value === '.') return result;
      const [name, ...values] = value.split(' ');
      if (name === 'packet') packet = unpack(values[0]);
      else if (name === 'buzz') watch.buzzes++;
      else if (name === 'alarm') watch.alarms++;
      else result.push(values);
    }
  }
  function send(...command) {
    child.stdin.write(command.join(' ') + '\n');
    return answer();
  }
  const watch = {
    sent: [],
    buzzes: 0,
    alarms: 0,
    press: button => send('press', Button[button]),
    hold: button => send('hold', Button[button]),
    tap: y => send('tap', y),
    connect: on => send('connect', Number(on)),
    // Opens the menu of the selected message, and picks an action.
    async act(label) {
      await watch.press('select');
      return send('choose', label);
    },
    // Both take milliseconds, and pass at once.
    talk: ms => send('talk', ms),
    wait: ms => send('wait', ms),
    setFreeMemory: bytes => send('memory', bytes),
    // A phone that links again has started again.
    link(next) {
      phone = next;
      seen = 0;
      return watch.settle();
    },
    // Hands over what the phone has sent. The watch's own packet stays on its way.
    async receive() {
      await tick();
      const packets = phone.packets.slice(seen);
      seen += packets.length;
      for (const next of packets) await send('packet', pack(next));
      return packets.length;
    },
    // Closes Dots, and returns what the watch still did.
    async close() {
      child.stdin.end();
      const left = [];
      for (let line; !(line = await lines.next()).done;) left.push(line.value);
      return left;
    },
    // Deliver without acknowledging. The watch may still time out and retry.
    deliverPending() {
      assert.ok(packet);
      phone.receive(packet);
    },
    async failSend() {
      assert.ok(packet);
      const failed = packet;
      packet = null;
      await send('failed');
      return failed;
    },
    // Carries packets both ways until there are no more.
    async settle() {
      while (await watch.receive() || packet) {
        if (!packet) continue;
        watch.sent.push(packet);
        phone.receive(packet);
        packet = null;
        await send('sent');
      }
    },
    // The texts on the screen from top to bottom, with the left and top of their boxes.
    async screen() {
      const texts = await send('screen');
      return texts.map(([align, x, y, text]) =>
        ({align: Align[align], x: +x, y: +y, text: Buffer.from(text, 'hex').toString()}))
        .sort((a, b) => a.y - b.y);
    }
  };
  t.after(async () => {
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, errors);
  });
  await answer();
  return watch;
}

module.exports = {open};
