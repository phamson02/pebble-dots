const {format} = require('./watch/format');

function sameMessage(a, b) {
  return a.mine === b.mine && format(a) === format(b);
}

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
    entries.unshift({number: -turn.number, request: turn.id, message, live: true});
  }

  function confirm(request, id) {
    const entry = entries.find(item => item.request === request);
    if (!entry || entry.message.id) return;
    entry.message.id = id;
    return true;
  }

  function latest(message, turn) {
    let entry = byId(message.id);
    if (!entry) {
      entry = {number: ++nextNumber, turn};
      entries.unshift(entry);
    } else if (entry.removed || ((entry.live || entry.delivered) && sameMessage(entry.message, message))) {
      return;
    }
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
        index = entries.indexOf(entry);
      } else {
        entry = {number: ++nextNumber, turn: 0};
        entries.splice(index, 0, entry);
      }
      entry.message = message;
      if (!entry.delivered || !sameMessage(entry.sent, message)) pending.push(entry);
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
    local, confirm, latest, merge, olderNeighbor, recent, firstSent, remove,
    lookup(number) {
      const entry = byNumber(number);
      return entry && !entry.removed && entry.message;
    }
  };
};
