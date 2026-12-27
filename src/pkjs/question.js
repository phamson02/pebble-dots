const {requestId} = require('./chatgpt/client');

// Select can retry three different operations. Only an unconfirmed send
// permits another POST, always with the original request and idempotency token.
module.exports = function question(number, text, picked, marked) {
  const request = {number, text, picked, marked, id: requestId()};
  let phase = 'sending';
  let after, reply;

  return {
    request,
    get id() { return after; },
    get sending() { return phase === 'sending'; },
    get waiting() { return phase === 'waiting'; },
    confirm(id) {
      // A receipt can arrive through history or sync even after a send error.
      if (phase !== 'sending' && phase !== 'failed') return;
      after = id;
      phase = 'waiting';
    },
    failed() {
      if (phase !== 'sending') return false;
      phase = 'failed';
      return true;
    },
    remember(transfer) {
      if (transfer.turn !== number || !after) return;
      // Queued for delivery. The watch may still need to replay this version.
      reply = transfer;
      phase = 'replayable';
    },
    remove(messageNumber) {
      if (!reply || reply.number !== messageNumber) return;
      reply = null;
      phase = 'waiting';
    },
    retry(send, follower, delivery) {
      switch (phase) {
        case 'failed':
          phase = 'sending';
          return send();
        case 'waiting': return follower.expect(after);
        case 'replayable': return delivery.replay(reply);
        case 'sending': return;
      }
    }
  };
};
