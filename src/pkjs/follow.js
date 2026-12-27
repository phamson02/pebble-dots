const {isTemporary} = require('./chatgpt/session');
const {interaction, sameContent} = require('./chatgpt/messages');
const subscribe = require('./chatgpt/live');
const mark = require('./profile');

const QUIET = 5 * 60 * 1000;
// ChatGPT repeats the signal every one to three seconds, and doesn't say when it ends.
const TYPING_TIMEOUT = 5000;
const REPLY_SILENCE = 10000;
const RECHECK_MS = 30000;

function pollDelay(elapsed, slow) {
  if (elapsed > QUIET) return 60000;
  if (slow || elapsed > 90000) return 15000;
  return elapsed < 30000 ? 2000 : 5000;
}

// Reports new messages from both sides for as long as Dots is open.
module.exports = function follow(api, room, handlers) {
  let part = null;
  let latest = null;
  let failures = 0;
  let stopped = false;
  let connected = false;
  let heartbeat = null;
  let pollTimer, quietTimer, typingTimer, signalTimer;
  const pending = new Set();
  let refreshing = false;
  let sequence = 0;

  const stream = subscribe(api, room, {
    connected(ready) {
      if (connected === ready) return;
      connected = ready;
      console.log(ready ? 'Dots live updates connected' : 'Dots using polling');
      const wasTyping = !!heartbeat;
      if (!ready) {
        clearTyping();
        clearTimeout(signalTimer);
      } else if (part && part.waiting && part.checkOnConnect) {
        part.checkOnConnect = false;
        checkSocket();
      }
      if (part && (part.waiting || wasTyping)) reportStatus();
      read();
    },
    typing: onHeartbeat,
    receipt() {
      if (handlers.needsReceipt()) refresh('');
    },
    changed(reply, id) {
      mark(reply ? 'notify_reply' : 'notify_change');
      if (reply) {
        clearTimeout(signalTimer);
        if (part) part.replyPending = true;
        else clearTyping();
        if (heartbeat) heartbeat.followup = false;
      }
      read(true);
      if (id) refresh(id);
    }
  });

  // An update may refer to a question behind the forward cursor. Coalesce
  // repeated signals while a fetch runs. These lookups never move the cursor
  // or block delivery of new replies. The empty key refreshes the room.
  function refresh(id) {
    pending.add(id);
    drain();
  }

  function drain() {
    if (refreshing || stopped || !pending.size) return;
    refreshing = true;
    const id = pending.values().next().value;
    pending.delete(id);
    const version = ++sequence;
    mark(id ? 'target' : 'cursor');
    const lookup = id ? api.around(room, id) : api.readCursor(room);
    lookup.then(value => {
      if (stopped || !value) return;
      if (!id) return handlers.readThrough(value);
      if (pending.has(id)) return;
      const details = interaction(value, room.member);
      if (details) handlers.details(details, version);
    }).catch(() => {
      // A missed reaction or receipt must not fail a send.
      mark('refresh_failed');
    }).then(() => {
      refreshing = false;
      drain();
    });
  }

  // PebbleKit JS cannot ping. Expect Dot activity once per send, never on an idle chat.
  function checkSocket() {
    clearTimeout(signalTimer);
    signalTimer = setTimeout(stream.reconnect, REPLY_SILENCE);
  }

  function reset() {
    clearTimeout(signalTimer);
    part = null;
    clearTyping();
    clearTimeout(pollTimer);
    clearTimeout(quietTimer);
  }

  function stop() {
    stopped = true;
    reset();
    stream.stop();
  }

  function begin(after, waiting = false) {
    // The first heartbeat can arrive before the opening history or send completes.
    if (part) reset();
    failures = 0;
    latest = after;
    part = {after, waiting, last: {}, updated: 0, reading: false, queued: null, replyPending: false};
    if (!waiting && heartbeat) reportStatus();
    read();
  }

  // Keep reading from the previous cursor so an overlapping reply is not skipped.
  function expect(after) {
    if (!part) {
      begin(after, true);
    } else {
      part.waiting = true;
      read();
    }
    failures = 0;
    part.question = after;
    part.recheckAt = Date.now() + REPLY_SILENCE;
    part.checkOnConnect = !connected;
    if (connected) checkSocket();
    reportStatus();
    touch();
  }

  function touch() {
    part.updated = Date.now();
    clearTimeout(quietTimer);
    quietTimer = setTimeout(quiet, QUIET);
  }

  function quiet() {
    if (part.waiting) return giveUp('No answer yet');
    if (heartbeat) {
      clearTyping();
      reportStatus();
    }
    begin(latest);
  }

  // A late answer can still arrive after this.
  function giveUp(error) {
    clearTimeout(signalTimer);
    clearTyping();
    part.waiting = false;
    part.updated = 0;
    handlers.fail(error);
  }

  function reacted() {
    if (!part) return;
    clearTimeout(signalTimer);
    clearTyping();
    part.waiting = false;
    part.checkOnConnect = false;
    touch();
  }

  // A missed socket event can leave us reading strictly after the question
  // that changed. Use existing polls to bound recovery traffic while waiting.
  function recheck(news) {
    if (!part.waiting || !part.question || Date.now() < part.recheckAt) return;
    part.recheckAt = Date.now() + RECHECK_MS;
    if (!news.order.includes(part.question)) refresh(part.question);
    if (handlers.needsReceipt()) refresh('');
  }

  function clearTyping() {
    clearTimeout(typingTimer);
    heartbeat = null;
  }

  function reportStatus() {
    handlers.status({
      typing: !!heartbeat, emoji: heartbeat && heartbeat.emoji, connected, followup: !part.waiting
    });
  }

  function onHeartbeat(emoji) {
    // Heartbeats belong to the room and can precede the send receipt.
    mark('typing');
    if (emoji === undefined && heartbeat) emoji = heartbeat.emoji;
    const changed = !heartbeat || heartbeat.emoji !== emoji;
    heartbeat = {emoji, followup: !!part && part.replyPending};
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      clearTyping();
      if (part) {
        reportStatus();
        read();
      }
    }, TYPING_TIMEOUT);
    if (part && part.waiting) checkSocket();
    if (part && changed) reportStatus();
  }

  // Only the last turn can still change, so later reads start there.
  // A follow-up can begin while the message before it is still being read.
  function show({turns, order}, snapshot) {
    let updated = false;
    turns.forEach(turn => {
      const first = turn.id !== part.last.id;
      if (!first && sameContent(turn, part.last)) return;
      updated = true;
      part.last = turn;
      const current = handlers.message(turn, order, snapshot);
      if (!turn.mine && current && first) {
        part.waiting = false;
        if (heartbeat && !heartbeat.followup) clearTyping();
      }
    });
    if (turns.length > 1) part.after = turns[turns.length - 2].id;
    if (updated) {
      if (heartbeat) heartbeat.followup = false;
      touch();
      if (heartbeat || part.waiting) reportStatus();
    }
    return updated;
  }

  function schedule(recheck) {
    part.reading = false;
    if (part.queued !== null) {
      const notified = part.queued;
      part.queued = null;
      return read(notified);
    }
    // An event can arrive just before the new text is readable.
    if (!recheck) part.replyPending = false;
    // A subscription alone does not prove that the Dot's events are arriving.
    const slow = connected && !failures && (!part.waiting || !!heartbeat);
    const delay = recheck ? 500 : pollDelay(Date.now() - part.updated, slow);
    pollTimer = setTimeout(poll, delay);
  }

  function poll() {
    if (part && part.waiting) mark('poll');
    read();
  }

  function read(notified = false) {
    if (stopped) return;
    // Nothing to read from until the opening history loads, so try it again if it failed.
    if (!part) return handlers.load();
    clearTimeout(pollTimer);
    if (part.reading) {
      part.queued = part.queued || notified;
      return;
    }
    const current = part;
    // A local send and its server receipt can each race this read.
    const snapshot = handlers.snapshot();
    snapshot.version = ++sequence;
    current.reading = true;
    const tracing = current.waiting;
    if (tracing) mark('read', snapshot.accepted);
    api.since(room, current.after).then(news => {
      if (tracing) mark('read_done', snapshot.accepted);
      if (current !== part) return;
      failures = 0;
      latest = news.latest || latest;
      handlers.received(news, snapshot.version);
      const updated = show(news, snapshot);
      recheck(news);
      schedule(notified && !updated);
    }).catch(error => {
      if (tracing) mark('read_failed', snapshot.accepted);
      if (current !== part) return;
      if (snapshot.accepted !== handlers.snapshot().accepted) return schedule();
      failures++;
      const retry = isTemporary(error) && failures < 3;
      if (current.waiting && !retry) giveUp(error);
      schedule();
    });
  }

  return {
    // The opening history can arrive after a question has already started this.
    start(after) { if (!part) begin(after); },
    expect, stop, reacted,
    refresh() { read(); }
  };
};
