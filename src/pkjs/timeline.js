const {sameContent} = require('./chatgpt/messages');

// Positive numbers identify remote messages across room switches. The watch
// already displays its own questions under the negative turn number.
let nextNumber = 0;

module.exports = function timeline() {
  const entries = []; // Newest first, including questions awaiting a receipt.
  const byId = id => entries.find(entry => entry.message.id === id);
  const byNumber = number => entries.find(entry => entry.number === number);

  function recent(size) {
    return entries.filter(entry => entry.message.id && !entry.removed)
      .slice(0, size).map(entry => entry.message);
  }

  function firstSent() {
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry.request && entry.message.id) return entry.message.id;
    }
    return '';
  }

  function remove(id) {
    const entry = byId(id);
    if (!entry || entry.removed) return;
    entry.removed = true;
    entry.message = {id};
    entry.sent = null;
    return entry.number;
  }

  function local(turn) {
    const message = {mine: true, text: turn.text, time: Math.floor(Date.now() / 1000), options: []};
    entries.unshift({number: -turn.number, turn: turn.number, request: turn.id, message, live: true, delivered: true});
  }

  function confirm(request, id) {
    const entry = entries.find(item => item.request === request);
    if (!entry || entry.message.id) return;
    entry.message.id = id;
    return true;
  }

  // Local questions are already on the watch. Place a newly discovered reply
  // between the questions surrounding it in this read, even if both sends
  // were confirmed before the read finished.
  function insertLive(id, {accepted, local}, order) {
    const at = order.indexOf(id);
    let prior, next;
    for (let i = 0; i < order.length; i++) {
      const entry = byId(order[i]);
      if (!entry || !entry.request) continue;
      if (i < at) prior = entry;
      else {
        next = entry;
        break;
      }
    }
    let index = next ? entries.indexOf(next) + 1 : 0;
    // The preceding question can be outside the page, at the read cursor.
    if (next && !prior) prior = entries.slice(index).find(item => item.request && item.message.id);
    const turn = prior ? prior.turn : next ? 0 : accepted;

    // If the page can predate a local question, insert before that question.
    // A failed send already on screen when the read began is not a boundary.
    if (!next && entries.length) {
      for (let i = 0; i < entries.length; i++) {
        if (!entries[i].request) continue;
        if (entries[i].turn <= local || entries[i].turn <= turn) break;
        index = i + 1;
      }
    }
    const entry = {number: ++nextNumber, turn};
    if (index) {
      const older = entries.slice(index).find(item => !item.removed);
      entry.after = older ? older.number : 0;
    }
    entries.splice(index, 0, entry);
    return entry;
  }

  function latest(message, snapshot, order) {
    let entry = byId(message.id);
    // An older text fetch can finish after a targeted reaction refresh.
    if (entry && entry.version > snapshot.version) message.reaction = entry.message.reaction;
    if (!entry) {
      entry = insertLive(message.id, snapshot, order);
    } else if (entry.removed || ((entry.live || entry.delivered) && sameContent(entry.message, message))) {
      return;
    }
    if (message.mine && !entry.version) entry.version = snapshot.version;
    entry.message = message;
    entry.live = true;
    return entry;
  }

  // Walk a page from newest to oldest. The first page starts just behind
  // messages that arrived during opening. Each overlap pins the next insert.
  function merge(turns, before) {
    let index = before ? entries.indexOf(before) + 1 : 0;
    while (entries[index] && entries[index].live) index++;
    const pending = [];
    for (const message of turns) {
      let entry = byId(message.id);
      if (entry && (entry.live || entry.removed)) continue;
      if (entry) {
        if (entry.version) message.reaction = entry.message.reaction;
        index = entries.indexOf(entry);
      } else {
        entry = {number: ++nextNumber, turn: 0};
        entries.splice(index, 0, entry);
      }
      entry.message = message;
      if (!entry.delivered || !sameContent(entry.sent, message)) pending.push(entry);
      before = entry;
      index++;
    }
    return {pending, before};
  }

  function olderNeighbor(entry) {
    // Even a lost acknowledgement can leave this neighbor on the watch.
    const older = entries.slice(entries.indexOf(entry) + 1).find(item => item.sent && !item.removed);
    return older ? older.number : 0;
  }

  return {
    local, confirm, latest, merge, olderNeighbor, recent, firstSent, remove, byId,
    lookup(number) {
      const entry = byNumber(number);
      return entry && !entry.removed && entry.message;
    }
  };
};
