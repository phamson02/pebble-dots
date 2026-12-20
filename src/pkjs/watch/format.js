const FIELD = '\x1f';
const CHOICE = '\x1e';

function format(message) {
  // Earlier builds cached the encoded watch text.
  if (message.drawn !== undefined) return message.drawn;
  let text = message.text;
  if (message.rows) {
    const lines = new Map();
    message.rows.forEach(({title, detail, emoji}) => {
      const line = '• ' + title + (detail && ' — ' + detail);
      if (!lines.has(line)) lines.set(line, ['', emoji.replace(/\ufe0f/g, ''), title, detail].join(FIELD));
    });
    text = text.split('\n').map(line => lines.get(line) || line).join('\n');
  }
  return [text].concat(message.options).join(CHOICE);
}

function checkTranscript(text) {
  if (encodeURIComponent(text).replace(/%../g, '_').length > 4095) throw 'Question too long';
  return text;
}

module.exports = {format, checkTranscript};
