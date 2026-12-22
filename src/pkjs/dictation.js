const adpcm = require('./adpcm');

const RATE = 16000;
const EXPIRY_MS = 10000;

let clip = null;
let expiry;

function reset() {
  clearTimeout(expiry);
  clip = null;
}

// The watch sends numbered packets, and may repeat one. A cancelled recording just stops coming.
function add(index, data) {
  if (index === 0) clip = {parts: [], bytes: 0, next: 0, decode: adpcm().decode};
  if (!clip || index < clip.next) return;
  if (index > clip.next) return reset();
  clip.next++;
  const samples = new Int16Array(data.length * 2);
  for (let i = 0; i < data.length; i++) {
    samples[2 * i] = clip.decode(data[i] >> 4);
    samples[2 * i + 1] = clip.decode(data[i] & 15);
  }
  clip.parts.push(new Uint8Array(samples.buffer));
  clip.bytes += samples.byteLength;
  clearTimeout(expiry);
  expiry = setTimeout(reset, EXPIRY_MS);
}

function take() {
  const audio = clip;
  reset();
  if (!audio) return Promise.reject('Recording interrupted');
  if (audio.bytes < RATE / 5) return Promise.reject('No speech detected');
  return Promise.resolve(multipart(audio));
}

function multipart(audio) {
  const boundary = 'dots-' + Math.random().toString(36).slice(2);
  const header = '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; ' +
    'filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n';
  const end = '\r\n--' + boundary + '--\r\n';
  const bytes = audio.bytes;
  const file = new Uint8Array(header.length + 44 + bytes + end.length);
  const wav = new DataView(file.buffer, header.length);
  let offset = 0;
  function write(text) {
    for (let i = 0; i < text.length; i++) file[offset++] = text.charCodeAt(i);
  }
  write(header);
  write('RIFF');
  wav.setUint32(4, bytes + 36, true);
  offset = header.length + 8;
  write('WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, RATE, true);
  wav.setUint32(28, RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  offset = header.length + 36;
  write('data');
  wav.setUint32(40, bytes, true);
  offset = header.length + 44;
  audio.parts.forEach(part => {
    file.set(part, offset);
    offset += part.length;
  });
  write(end);
  return {contentType: 'multipart/form-data; boundary=' + boundary, body: file.buffer};
}

module.exports = {add, take, reset};
