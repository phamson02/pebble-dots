const {limits, byteLength, cut, cutBytes} = require('./limits');

const FIELD = '\x1f';
const CHOICE = '\x1e';
const MAX_REPLY = 3000;

function format(message) {
  let text = message.text;
  if (message.rows) {
    const lines = new Map();
    message.rows.forEach(({title, detail, emoji}) => {
      const line = '• ' + title + (detail && ' — ' + detail);
      if (!lines.has(line)) lines.set(line, ['', emoji.replace(/\ufe0f/g, ''), title, detail].join(FIELD));
    });
    text = text.split('\n').map(line => lines.get(line) || line).join('\n');
  }
  const {question, reply} = limits();
  let size = reply;
  let choices = '';
  for (const option of message.options) {
    // The watch sends the exact text back to select this option.
    const bytes = byteLength(option);
    if (bytes > question || bytes + 1 > size) continue;
    choices += CHOICE + option;
    size -= bytes + 1;
  }
  if (text.length > MAX_REPLY || byteLength(text) > size) {
    // The watch can't draw part of a row.
    text = cutBytes(cut(text, MAX_REPLY), size).replace(/\x1f[^\n]*$/, '') + '…\n\n(More in ChatGPT)';
  }
  return text + choices;
}

function checkTranscript(text) {
  if (byteLength(text) > limits().question) throw 'Question too long';
  return text;
}

module.exports = {format, checkTranscript};
