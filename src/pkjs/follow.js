const dot = require('./dot');
const subscribe = require('./live');

const IDLE_TIMEOUT = 5 * 60 * 1000;
const TYPING_TIMEOUT = 10000;
const SAFETY_POLL = 15000;

function pollDelay(elapsed) {
  if (elapsed < 30000) return 2000;
  if (elapsed < 90000) return 5000;
  return SAFETY_POLL;
}

module.exports = function follow(api, room, after, emit, fail) {
  let lastText = '';
  let lastUpdate = Date.now();
  let failures = 0;
  let stopped = false;
  let connected = false;
  let typing = false;
  let reading = false;
  let queued = null;
  let pollTimer, idleTimer, typingTimer;

  const unsubscribe = subscribe(api, room, {
    connected(ready) {
      connected = ready;
      if (!ready) showTyping(false);
      read();
    },
    typing: showTyping,
    changed() { read(true); }
  });

  function stop() {
    stopped = true;
    clearTimeout(pollTimer);
    clearTimeout(idleTimer);
    clearTimeout(typingTimer);
    unsubscribe();
  }

  function resetDeadline() {
    clearTimeout(idleTimer);
    lastUpdate = Date.now();
    idleTimer = setTimeout(() => {
      stop();
      if (!lastText) fail('No answer yet');
    }, IDLE_TIMEOUT);
  }

  function showTyping(active) {
    if (stopped || lastText) return;
    clearTimeout(typingTimer);
    if (active) typingTimer = setTimeout(() => showTyping(false), TYPING_TIMEOUT);
    if (typing === active) return;
    typing = active;
    emit({typing});
  }

  function schedule(recheck) {
    reading = false;
    if (queued !== null) {
      const notified = queued;
      queued = null;
      return read(notified);
    }
    let delay = connected && !failures ? SAFETY_POLL : pollDelay(Date.now() - lastUpdate);
    // An event can arrive just before the new text is readable.
    if (recheck) delay = 500;
    pollTimer = setTimeout(read, delay);
  }

  function read(notified = false) {
    if (stopped) return;
    clearTimeout(pollTimer);
    if (reading) {
      queued = queued || notified;
      return;
    }
    reading = true;
    api.answer(room, after).then(text => {
      if (stopped) return;
      failures = 0;
      const updated = text && text !== lastText;
      if (updated) {
        lastText = text;
        clearTimeout(typingTimer);
        resetDeadline();
        emit({text});
      }
      schedule(notified && !updated);
    }).catch(error => {
      if (stopped) return;
      if (error === dot.OFFLINE && ++failures < 3) return schedule();
      stop();
      fail(error);
    });
  }

  resetDeadline();
  read();
  return stop;
};
