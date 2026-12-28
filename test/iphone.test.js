const assert = require('node:assert/strict');
const test = require('node:test');
const {boot, item, signedIn, topic} = require('./fixture');
const {open} = require('./watch');

async function iphone(t) {
  const watch = await open(t);
  const phone = boot(signedIn(), undefined, true, 'emery', 'PKJS');
  await watch.link(phone);
  phone.sockets[0].subscribe();
  await watch.settle();
  return {watch, phone};
}

test('a live update that comes as bytes shows on an iPhone', async t => {
  const {watch, phone} = await iphone(t);
  await watch.press('back');
  phone.replies.push(item(3, 'Xin chào 👋'));
  const frames = [{type: 'message', topic_id: topic, payload: {
    type: 'calpico-message-add', payload: {room_id: 'r', name: 'Phở 🍜'}
  }}];
  phone.sockets[0].onmessage({data: new TextEncoder().encode(JSON.stringify(frames)).buffer});
  await watch.settle();
  assert.equal(phone.packets.at(-1).TEXT, 'Xin chào 👋');
});

// An iPhone has nothing that can download the sound in parts, or decode it.
test('Read aloud says at once that it fails on an iPhone, and the chat goes on', async t => {
  const {watch, phone} = await iphone(t);
  await watch.press('back');
  await watch.act('Read aloud');
  await watch.settle();
  assert.equal(watch.alarms, 1);
  phone.replies.push(item(3, 'Still here'));
  phone.sockets[0].event('message-add');
  await watch.settle();
  assert.equal(phone.packets.at(-1).TEXT, 'Still here');
});
