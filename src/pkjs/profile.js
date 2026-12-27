const enabled = require('dots-profiling');

// Only fixed event names and numeric watch turns. Never log a message or server ID.
module.exports = function mark(event, turn = 0) {
  if (!enabled) return;
  const number = Number.isInteger(turn) ? turn : 0;
  console.log('Dots timing js ' + event + ' turn=' + number + ' ms=' + Date.now());
};
