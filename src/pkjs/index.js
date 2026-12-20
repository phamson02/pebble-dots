const dot = require('./dot');
const settings = require('./settings');
const follow = require('./follow');
const watch = require('./watch');
const History = watch.History;

let api = null;
let question = null;
let oldest = '';
let loading = false;
let page = null;
let stopFollowing = null;

function changeSession(client) {
  if (stopFollowing) stopFollowing();
  stopFollowing = null;
  api = client;
  question = page = null;
  oldest = '';
  loading = false;
  if (api) loadHistory();
  else watch.history(History.SETUP);
}

function finishHistory(status) {
  loading = false;
  watch.history(status);
}

function deliverHistory() {
  const pending = page;
  if (!pending.turns.length) {
    oldest = pending.oldest || oldest;
    page = null;
    return finishHistory(pending.more ? History.MORE : History.END);
  }
  const message = pending.turns[0];
  watch.older(message, pending.newest).then(ok => {
    if (pending !== page) return;
    if (!ok) return finishHistory(History.FAILED);
    pending.turns.shift();
    pending.newest = false;
    deliverHistory();
  });
}

function loadHistory() {
  if (loading) return;
  if (!api) return watch.history(History.SETUP);
  loading = true;
  if (page) return deliverHistory();

  const client = api;
  const opening = !oldest;
  client.verify().then(room => {
    if (client !== api) return;
    if (opening) watch.name(room.name);
    return client.history(room, oldest);
  }).then(result => {
    if (client !== api) return;
    // A question sent while the opening page loads is already on screen.
    if (opening && question) return finishHistory(History.MORE);
    page = result;
    page.newest = opening;
    deliverHistory();
  }).catch(error => {
    if (client !== api) return;
    if (error === dot.SETUP) {
      if (question && !question.answer) watch.error(question.number, dot.SETUP);
      return settings.disconnect();
    }
    finishHistory(History.FAILED);
  });
}

function requestId() {
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16));
}

function deliverAnswer(turn) {
  const packets = turn.answer;
  watch.deliver(packets).then(ok => {
    if (!ok && turn === question && turn.answer === packets) {
      watch.error(turn.number, 'Reply interrupted');
    }
  });
}

function ask(number, text) {
  if (!api) return watch.error(number, dot.SETUP);
  if (!question || question.number !== number) {
    question = {number, text, id: requestId(), after: '', answer: null, sending: false};
  }
  const turn = question;
  if (turn.answer) return deliverAnswer(turn);
  if (turn.sending) return;
  turn.sending = true;
  if (stopFollowing) stopFollowing();

  function fail(error) {
    if (turn !== question) return;
    turn.sending = false;
    if (error === dot.SETUP) settings.disconnect();
    if (!turn.answer) watch.error(number, dot.description(error));
  }

  function update(reply) {
    if (turn !== question) return;
    if (reply.text) {
      turn.answer = watch.answer(reply.text, number);
      deliverAnswer(turn);
    } else if (!turn.answer) {
      watch.status(number, reply.typing);
    }
  }

  api.verify().then(room => {
    if (turn !== question) return;
    function listen(after) {
      if (turn !== question) return;
      turn.sending = false;
      turn.after = after;
      oldest = oldest || after;
      watch.status(number, false);
      stopFollowing = follow(api, room, after, update, fail);
    }
    if (turn.after) return listen(turn.after);
    return api.ask(room, turn).then(listen);
  }).catch(fail);
}

Pebble.addEventListener('ready', () => settings.start(changeSession));
Pebble.addEventListener('appmessage', event => {
  const data = event.payload;
  if (data.OLDER) loadHistory();
  if (data.QUESTION) ask(data.TURN, data.QUESTION);
});
