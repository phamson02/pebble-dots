const assert = require('node:assert/strict');
const test = require('node:test');
const ogg = require('../src/pkjs/ogg');

const {page, identification, head, tags} = require('./ogg');
const frame = Buffer.from([0xf8, 0xff, 0xfe]); // A 20 ms Opus silence packet.
const final = page(2, 4, 960, [frame]);

function read(...pages) {
  const next = ogg(Buffer.concat(pages));
  const result = [];
  let packet;
  while ((packet = next())) result.push(packet);
  return result;
}

test('Opus pre-skip is applied once and the final page trims at 16 kHz', () => {
  const pages = [identification(2, 1200), tags, page(2, 0, 960, [frame]),
    page(3, 4, 1200 + 3 * 427, [frame, frame])];
  assert.deepEqual(read(...pages), [
    {data: frame, skip: 400, end: null, last: false},
    {data: frame, skip: 0, end: 427, last: false},
    {data: frame, skip: 0, end: 427, last: true}
  ]);
});

test('tags and audio can span pages, including exact multiples of 255 bytes', () => {
  const chunk = Buffer.alloc(255, 0xf8);
  const start = Buffer.alloc(255);
  start.write('OpusTags');
  const packets = read(head, page(1, 0, -1, [start]), page(2, 1, 0, [Buffer.alloc(0)]),
    page(3, 0, 960, [frame, chunk]), page(4, 1, -1, [chunk]),
    page(5, 5, 2880, [Buffer.alloc(0), frame]));
  assert.equal(packets.length, 3);
  assert.deepEqual([...packets[1].data], [...chunk, ...chunk]);
  assert.equal(packets[1].last, false);
  assert.equal(packets[2].last, true);
});

test('an empty final page closes the preceding audio without losing its last packet', () => {
  for (const end of [-1, 960]) {
    assert.deepEqual(read(head, tags, page(2, 0, 960, [frame]), page(3, 4, end, [])),
      [{data: frame, skip: 104, end: 216, last: true}]);
  }
});

test('TOC durations account for frame count and all three Opus modes', () => {
  const packets = [Buffer.from([0x18]), Buffer.from([0x69]), Buffer.from([0x82]),
    Buffer.from([0x83, 3])];
  const duration = 2880 + 2 * 960 + 2 * 120 + 3 * 120;
  const stream = read(head, tags, page(2, 0, duration, packets), page(3, 4, duration + 960, [frame]));
  assert.equal(stream[4].end, (duration + 960 - 312) / 3);
});

test('every truncated prefix and any data following EOS fail', () => {
  const valid = Buffer.concat([head, tags, final]);
  for (let n = 0; n < valid.length; n++) assert.throws(() => read(valid.subarray(0, n)), /Ogg/);
  assert.throws(() => read(valid, valid), /Ogg/);
  assert.throws(() => read(valid, Buffer.alloc(1)), /Ogg/);
});

test('bad headers, page discontinuities and corrupt packets never reach the decoder', () => {
  const chunk = Buffer.alloc(255, 0xf8);
  const corrupt = Buffer.from(final);
  corrupt[corrupt.length - 1] ^= 1;
  for (const pages of [
    [identification(3), tags, final], [head, page(1, 0, 0, [Buffer.alloc(16)]), final],
    [head, final], [head, tags, corrupt], [head, tags, page(3, 4, 960, [frame])],
    [head, tags, page(2, 4, 960, [frame], 43)], [head, tags, page(2, 5, 960, [frame])],
    [head, tags, page(2, 0, -1, [chunk]), page(3, 4, 960, [frame])],
    [head, tags, page(2, 4, 960, [chunk])], [head, tags, page(2, 4, 960, [Buffer.alloc(0)])],
    [head, tags, page(2, 4, 960, [...Array(16).fill(chunk), Buffer.alloc(17)])],
    [head, tags, page(2, 4, 960, [Buffer.from([0xfb, 7])])],
    [head, tags, page(2, 4, 100, [frame])], [head, tags, page(2, 4, 961, [frame])],
    [head, tags, page(2, 0, 959, [frame]), page(3, 4, 1800, [frame])],
    [head, tags, page(2, 0, 960, [frame]), page(3, 4, 959, [frame])]
  ]) assert.throws(() => read(...pages), /Ogg/);
});
