// A lacing value of 255 means the packet continues into the next segment.
function page(sequence, flags, granule, segments, serial = 42) {
  const header = Buffer.alloc(27);
  header.write('OggS');
  header[5] = flags;
  header.writeBigInt64LE(BigInt(granule), 6);
  header.writeUInt32LE(serial, 14);
  header.writeUInt32LE(sequence, 18);
  header[26] = segments.length;
  const bytes = Buffer.concat([header, Buffer.from(segments.map(s => s.length)), ...segments]);
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) crc = crc < 0 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  bytes.writeUInt32LE(crc >>> 0, 22);
  return bytes;
}

function identification(channels = 1, skip = 312) {
  const packet = Buffer.alloc(19);
  packet.write('OpusHead');
  packet[8] = 1;
  packet[9] = channels;
  packet.writeUInt16LE(skip, 10);
  return page(0, 2, 0, [packet]);
}

const head = identification();
const comment = Buffer.alloc(16);
comment.write('OpusTags');
const tags = page(1, 0, 0, [comment]);
module.exports = {page, identification, head, tags};
