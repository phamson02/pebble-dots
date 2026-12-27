const assert = require('node:assert/strict');
const test = require('node:test');

// Mix consecutive seeds before taking a small choice, so even the first
// decision varies across nearby runs. Each scenario has its own sequence.
function picker(seed) {
  let state = seed;
  return choices => {
    assert.ok(choices.length, 'No possible next event');
    state = (state + 0x9e3779b9) >>> 0;
    let n = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
    n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
    return choices[((n ^ (n >>> 15)) >>> 0) % choices.length];
  };
}

function scenarios(name, run) {
  const start = Number(process.env.DOTS_SEED ?? 1);
  const count = Number(process.env.DOTS_RUNS ?? (process.env.DOTS_SEED === undefined ? 8 : 1));
  assert.ok(Number.isInteger(start) && start >= 0, 'DOTS_SEED must be a nonnegative integer');
  assert.ok(Number.isInteger(count) && count > 0 && start + count <= 2 ** 32,
    'DOTS_RUNS must give a nonempty range of 32-bit seeds');
  test(name, async t => {
    for (let seed = start; seed < start + count; seed++) {
      // Give each watch its own cleanup hook, including on failed assertions.
      await t.test('DOTS_SEED=' + seed, {timeout: 15000}, sub => run(sub, picker(seed), seed));
    }
  });
}

module.exports = {scenarios};
