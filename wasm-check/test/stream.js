// Run after the actual packaged companion script with deterministic AppMessage callbacks.
(function() {
  let now = 10000;
  let calls = [];
  const timers = [];
  Date.now = () => now;
  this.setTimeout = (fn, delay) => {
    const t = {fn, delay};
    timers.push(t);
    return t;
  };
  this.clearTimeout = t => { t.fn = null; };
  function flush() {
    while (timers.length) {
      const t = timers.shift();
      now += t.delay;
      if (t.fn) t.fn();
    }
  }
  const send = payload => events.appmessage({payload});
  function check(ok) { if (!ok) throw Error('stream assertion'); }
  let stale;
  Pebble.sendAppMessage = (p, ack, nack) => {
    if (p.RESULT) { check(p.RESULT === 1); ack(); return; }
    if (p.PLAY === 1) { stale = ack; return; }
    check(p.PLAY === 2 && !p.ERROR);
    calls.push({time: now, p});
    if (calls.length === 2) nack(); else ack();
  };
  send({RUN: 7});
  check(!stale && !calls.length);
  send({PLAY: 1});
  send({STOP: 1});
  send({PLAY: 2});
  send({PLAY: 2});
  send({STOP: 1});
  stale();
  flush();
  check(calls.length === 23 && calls[1].p === calls[2].p);
  const bytes = new Uint8Array(40000);
  const trace = [];
  for (const call of calls) {
    const p = call.p;
    check(p.SOUND.length === (p.INDEX === 21 ? 100 : 1900));
    check(p.SOUND.every(n => n >= 0 && n <= 255 && n === Math.floor(n)));
    bytes.set(p.SOUND, p.INDEX * 1900);
    trace.push([call.time - 10000, p.INDEX]);
  }
  check(trace[22][0] >= 3487 && trace[22][0] <= 3700);
  // Persistent send failures terminate once. No state may leak to the replay.
  let attempts = 0, errors = 0;
  Pebble.sendAppMessage = (p, ack, nack) => {
    if (p.ERROR) { check(p.ERROR === 2); ++errors; return; }
    if (p.PLAY === 3) { ++attempts; nack(); return; }
    check(p.PLAY === 4 && p.INDEX === 0 && p.SOUND.join() === calls[0].p.SOUND.join());
  };
  send({PLAY: 3});
  flush();
  check(attempts === 4 && errors === 1);
  send({PLAY: 4});
  send({STOP: 4});
  writeFile(scriptArgs[0], bytes.buffer);
  print(JSON.stringify(trace));
}).call(this);
