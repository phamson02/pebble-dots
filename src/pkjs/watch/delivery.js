const watch = require('./bridge');
const RESEND_MS = 5000;

module.exports = function delivery() {
  let unsent = [];
  let delivering = false;
  let status = null;
  let retry;

  // Messages reach the watch in order, so a failed one holds back the rest until it gets through.
  function deliverMessages() {
    if (delivering) return;
    if (!unsent.length) return deliverStatus();
    delivering = true;
    const transfer = unsent[0];
    transfer.send().then(ok => {
      delivering = false;
      if (transfer === unsent[0]) {
        if (!ok) {
          if (transfer.turn) watch.error(transfer.turn, 'Reply interrupted');
          retry = setTimeout(deliverMessages, RESEND_MS);
          return;
        }
        unsent.shift();
      }
      deliverMessages();
    });
  }

  // A message clears the typing dots on the watch, so a status waits for the messages before it.
  function deliverStatus() {
    if (!status || delivering || unsent.length) return;
    watch.status(status.turn, status.value);
    status = null;
  }

  function latest(entry) {
    if (!entry.message.mine) status = null;
    return queue(watch.latest(entry));
  }

  function reaction(number, emoji, turn) {
    const transfer = watch.reaction(number, emoji, turn);
    // Never replace a queued text transfer or skip the first reaction that
    // ends the wait, even when a replacement/removal arrives before its ACK.
    unsent.push(transfer);
    deliverMessages();
    return transfer;
  }

  function queue(transfer) {
    unsent = unsent.filter(old => old.number !== transfer.number || old.reaction).concat([transfer]);
    deliverMessages();
    return transfer;
  }

  function replay(transfer) {
    if (!unsent.length) unsent = [transfer];
    deliverMessages();
  }

  function showStatus(turn, value) {
    status = {turn, value};
    deliverStatus();
  }

  function stop() {
    clearTimeout(retry);
    status = null;
    unsent = [];
  }

  return {
    latest, reaction, replay, stop, status: showStatus,
    remove(number) { queue({number, send: () => watch.remove(number)}); }
  };
};
