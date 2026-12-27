const mark = require('./profile');
const settings = require('./settings');
const watch = require('./watch/bridge');
const {History} = watch;

module.exports = function history(client, timeline, chat) {
  let oldest = '';
  let before = null;
  let loading = false;
  let stopped = false;
  let page = null;
  let preview = null;

  function deliver(pending) {
    if (stopped) return Promise.resolve(false);
    while (pending.length && (pending[0].live || pending[0].removed)) pending.shift();
    if (!pending.length) return Promise.resolve(true);
    const entry = pending[0];
    const {message, number} = entry;
    if (message.reaction) mark('history_reaction');
    return watch.older(message, number, timeline.olderNeighbor(entry)).then(ok => {
      entry.sent = message;
      entry.delivered = ok;
      if (!ok) return false;
      pending.shift();
      return deliver(pending);
    });
  }

  function showPreview(room) {
    const last = settings.savedRecent();
    if (!last || last.room !== room.id || !last.turns.length) return;
    mark('preview');
    const saved = timeline.merge(last.turns);
    preview = deliver(saved.pending).then(ok => {
      if (!stopped && ok && loading) {
        mark('preview_ack');
        watch.history(History.MORE);
      }
    });
  }

  function finish(status) {
    loading = false;
    watch.history(status);
  }

  function deliverPage() {
    return deliver(page.pending).then(ok => {
      if (stopped) return;
      if (!ok) return finish(History.FAILED);
      mark('history_ack');
      const opening = !oldest;
      oldest = page.oldest || oldest;
      before = page.before;
      const {more, latest} = page;
      page = null;
      finish(more ? History.MORE : History.END);
      if (opening) chat.start(latest);
    });
  }

  function load() {
    if (loading || stopped) return;
    loading = true;
    if (page) return deliverPage();

    const saved = chat.room();
    if (!oldest && !preview && saved) showPreview(saved);
    // Read the saved room while verifying the primary Dot. A switch retires this loader.
    const verified = chat.verify();
    if (saved) verified.catch(() => {});
    (saved ? Promise.resolve(saved) : verified).then(room => {
      if (stopped) return;
      if (!oldest) watch.dot(room);
      chat.follow(room);
      return Promise.all([client.history(room, oldest || timeline.firstSent()), preview]);
    }).then(result => {
      if (stopped) return;
      const [history] = result;
      chat.received(history);
      page = Object.assign(history, timeline.merge(history.turns, before));
      chat.save();
      return deliverPage();
    }).catch(() => {
      if (!stopped) finish(History.FAILED);
    });
  }

  return {load, stop() { stopped = true; }};
};
