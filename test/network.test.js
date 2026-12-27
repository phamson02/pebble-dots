const assert = require('node:assert/strict');
const {boot, signedIn, item, tick} = require('./fixture');
const {scenarios} = require('./scenarios');

scenarios('late reads and lost send acknowledgements keep both answers in order', async (t, pick) => {
  let read, post;
  const phone = boot(signedIn(), req => {
    if (req.method === 'POST') {
      const question = item(3 + phone.replies.length, req.body.content.text, true);
      question.request_id = req.body.request_id;
      phone.replies.push(question);
      if (question.id === '5') {
        req.stalled = true;
        post = req;
        post.responseText = JSON.stringify(question);
      }
      return question;
    }
    if (req.path.endsWith('limit=32')) return {items: phone.replies}; // Receipt lookup.
    if (req.path.includes('&after=') && phone.replies.length === 2 && !read) {
      req.stalled = true;
      read = req;
      read.responseText = JSON.stringify({items: phone.replies});
    }
  }, true);
  await tick();
  const socket = phone.sockets[0];
  socket.subscribe();
  await tick();
  phone.ask(1, 'One');
  await tick();
  phone.replies.push(item(4, 'First'));
  socket.event('message-add');
  await tick();
  phone.ask(2, 'Two');
  await tick();

  // Both questions reached the server. The older read captured only the first pair.
  function finish(req) {
    const status = pick([200, 200, 0, 408, 503, 'timeout']);
    if (status === 'timeout') return req.ontimeout();
    req.status = status;
    req.onload();
  }
  const events = [
    () => finish(read),
    () => finish(post),
    () => socket.event('message-update'),
    () => {
      phone.replies.push(item(6, 'Second'));
      socket.event('message-add');
    }
  ];
  while (events.length) {
    const event = pick(events);
    events.splice(events.indexOf(event), 1);
    event();
    await tick();
  }

  assert.equal(phone.calls.filter(req => req.method === 'POST').length, 2);
  assert.equal(phone.packets.some(p => p.ERROR), false);
  const live = phone.packets.filter(p => p.KIND >= 2);
  assert.deepEqual(live.map(p => [p.TEXT, p.TURN]), [['First', 1], ['Second', 2]]);
  assert.equal(live[0].AFTER, -1);
  const preview = JSON.parse(phone.storage.get('dots.recent')).turns;
  assert.deepEqual(preview.map(msg => msg.text), ['Second', 'Two', 'First', 'One']);
});
