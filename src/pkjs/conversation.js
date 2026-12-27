const {OPENING_SIZE, requestId} = require('./chatgpt/client');
const {SETUP} = require('./chatgpt/session');
const settings = require('./settings');
const follow = require('./follow');
const createTimeline = require('./timeline');
const createHistory = require('./history');
const createDelivery = require('./watch/delivery');
const watch = require('./watch/bridge');

const CHAT_CHANGED = 'Chat changed';

module.exports = function conversation(api, stopSpeaking) {
  let room = settings.savedRoom();
  let question = null;
  let follower = null;
  let history, delivery, timeline;
  let switching = false;
  let stopped = false;

  function save() {
    settings.saveRecent({room: room.id, turns: timeline.recent(OPENING_SIZE)});
  }

  function open() {
    timeline = createTimeline();
    delivery = createDelivery();
    history = createHistory(api, timeline, {
      verify, expired, save, received, follow: followRoom,
      room: () => room,
      start(latest) {
        if (question) return;
        question = {number: 0, answer: null};
        follower.start(latest);
      }
    });
    if (switching) clearRoom();
    else history.load();
  }

  function clearRoom() {
    watch.clear().then(ok => {
      if (stopped) return;
      if (!ok) return watch.history(watch.History.FAILED);
      switching = false;
      history.load();
    });
  }

  function closeRoom() {
    if (follower) follower.stop();
    follower = null;
    question = null;
    history.stop();
    delivery.stop();
    stopSpeaking();
  }

  function verify() {
    return api.verify().then(verified => {
      if (stopped) return;
      const changed = room && room.id !== verified.id;
      const restyled = room && (room.name !== verified.name || room.color !== verified.color);
      room = verified;
      settings.saveRoom(room);
      if (changed) {
        if (question && question.number) watch.error(question.number, CHAT_CHANGED);
        closeRoom();
        switching = true;
        settings.saveRecent({room: room.id, turns: []});
        open();
      } else if (restyled) {
        watch.dot(room);
      }
      return room;
    });
  }

  function confirm(request, id) {
    if (!timeline.confirm(request, id)) return;
    save();
    if (!question || question.id !== request) return;
    question.after = id;
    question.sending = false;
    delivery.accept(question.number);
    followRoom(room);
    follower.expect(id);
  }

  function received({receipts, deleted}) {
    for (const {request, id} of receipts) confirm(request, id);
    for (const id of deleted) {
      const number = timeline.remove(id);
      if (!number) continue;
      if (question && question.answer && question.answer.number === number) question.answer = null;
      delivery.remove(number);
      save();
    }
  }

  function followRoom(active) {
    if (follower) return;
    follower = follow(api, active, {
      received,
      message(message, first) {
        const entry = timeline.latest(message, delivery.accepted);
        if (!entry) return;
        save();
        const transfer = delivery.latest(entry);
        if (!message.mine && question.number === transfer.turn && (first || question.answer)) {
          question.answer = transfer;
        }
      },
      status: delivery.status,
      fail: error => showError(delivery.accepted, error)
    });
  }

  function expired() {
    if (question && !question.answer) watch.error(question.number, settings.describe(SETUP));
    settings.disconnect();
  }

  function showError(number, error) {
    if (!question.answer) watch.error(number, settings.describe(error));
    if (error === SETUP) settings.disconnect();
  }

  function ask(number, text, replyTo) {
    const message = timeline.lookup(replyTo);
    if (switching || (replyTo && !message)) return watch.error(number, CHAT_CHANGED);
    const picked = findOption(message, text);
    if (!question || question.number !== number) {
      // A picked option must match its text exactly. A retry must repeat the same message.
      const marked = !picked && settings.watchFriendly();
      question = {number, text, picked, marked, id: requestId(), after: '', answer: null, sending: false};
      timeline.local(question);
    }
    const turn = question;
    if (turn.answer) return delivery.replay(turn.answer);
    if (turn.after) return follower.expect(turn.after);
    if (turn.sending) return;
    turn.sending = true;

    verify().then(verifiedRoom => {
      if (turn !== question) return;
      return api.ask(verifiedRoom, turn).then(id => {
        if (!stopped && room.id === verifiedRoom.id) confirm(turn.id, id);
      });
    }).catch(error => {
      if (turn !== question || turn.after) return;
      turn.sending = false;
      showError(number, error);
    });
  }

  function findOption(message, text) {
    const selection = message ? message.options.indexOf(text) : -1;
    return selection < 0 ? null : {message: message.id, selection};
  }

  open();
  return {
    ask,
    refresh(number) {
      if (!question || question.number !== number || !question.after || question.answer) return;
      follower.refresh();
    },
    older() {
      if (switching) clearRoom();
      else history.load();
    },
    lookup(number) { return timeline.lookup(number); },
    stop() {
      stopped = true;
      closeRoom();
    }
  };
};
