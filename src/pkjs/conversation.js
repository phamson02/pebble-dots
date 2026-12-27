const mark = require('./profile');
const {OPENING_SIZE} = require('./chatgpt/client');
const {description} = require('./chatgpt/session');
const settings = require('./settings');
const follow = require('./follow');
const createQuestion = require('./question');
const createTimeline = require('./timeline');
const createHistory = require('./history');
const createDelivery = require('./watch/delivery');
const watch = require('./watch/bridge');

const CHAT_CHANGED = 'Chat changed';

module.exports = function conversation(api, stopSpeaking) {
  let room = settings.savedRoom();
  let question = null;
  // A new question may still be sending when the previous answer arrives.
  let accepted = 0;
  let follower = null;
  let history, delivery, timeline;
  let switching = false;
  let stopped = false;

  function save() {
    settings.saveRecent({room: room.id, turns: timeline.recent(OPENING_SIZE)});
  }

  function open() {
    accepted = 0;
    timeline = createTimeline();
    delivery = createDelivery();
    history = createHistory(api, timeline, {
      verify, save, received, follow: followRoom,
      room: () => room,
      start: latest => follower.start(latest)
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
        if (question) watch.error(question.request.number, CHAT_CHANGED);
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
    followRoom(room);
    // The answer to an earlier question can come before the current one is sent.
    if (!question || question.request.id !== request) return follower.start(id);
    question.confirm(id);
    accepted = question.request.number;
    mark('accepted', accepted);
    follower.expect(id);
  }

  function received({receipts, deleted}) {
    for (const {request, id} of receipts) confirm(request, id);
    for (const id of deleted) {
      const number = timeline.remove(id);
      if (!number) continue;
      if (question) question.remove(number);
      delivery.remove(number);
      save();
    }
  }

  function followRoom(active) {
    if (follower) return;
    follower = follow(api, active, {
      received,
      snapshot: () => ({
        accepted,
        // ChatGPT may not have saved a question that is still sending.
        local: question ? question.request.number - Number(question.sending) : 0
      }),
      message(message, order, snapshot) {
        const entry = timeline.latest(message, snapshot, order);
        if (!entry) return false;
        if (!message.mine && question && question.waiting && entry.turn === accepted) mark('reply', entry.turn);
        save();
        const transfer = delivery.latest(entry);
        if (question) question.remember(transfer);
        return transfer.turn === accepted;
      },
      load: history.load,
      status: value => delivery.status(accepted, value),
      fail(error) {
        if (question && question.waiting) watch.error(accepted, description(error));
      }
    });
  }

  function ask(number, text, replyTo) {
    if (question && number < question.request.number) return;
    const message = timeline.lookup(replyTo);
    if (switching || (replyTo && !message)) return watch.error(number, CHAT_CHANGED);
    if (question && number === question.request.number) return question.retry(send, follower, delivery);

    const picked = findOption(message, text);
    question = createQuestion(number, text, picked, !picked && settings.watchFriendly());
    timeline.local(question.request);
    send();
  }

  function send() {
    const turn = question;
    const {request} = turn;
    mark('send', request.number);
    verify().then(verifiedRoom => {
      if (turn !== question || !turn.sending) return;
      mark('post', request.number);
      return api.ask(verifiedRoom, request).then(id => {
        if (!stopped && room.id === verifiedRoom.id) confirm(request.id, id);
      });
    }).catch(error => {
      if (turn === question && turn.failed()) watch.error(request.number, description(error));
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
      if (!question || question.request.number !== number || !question.waiting) return;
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
