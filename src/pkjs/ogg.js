// One complete Ogg Opus recording (RFC 7845). Read a page at a time, borrowing
// the response bytes except when an Opus packet continues on another page.
const MAX_PACKET = 4096; // The libopus wrapper's input buffer.
let crcTable;

function check(ok) {
  if (!ok) throw Error('Invalid Ogg Opus recording');
}

function checksum(bytes, start, end) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let j = 0; j < 8; j++) r = (r << 1) ^ (r < 0 ? 0x04c11db7 : 0);
      crcTable[i] = r;
    }
  }
  let crc = 0;
  for (let i = start; i < end; i++) {
    // The four checksum bytes count as zero.
    const byte = i >= start + 22 && i < start + 26 ? 0 : bytes[i];
    crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte];
  }
  return crc >>> 0;
}

// All Ogg granules count 48 kHz samples, even though we decode at 16 kHz.
// The Opus TOC describes frame duration and the number of frames in a packet.
function duration(packet) {
  const config = packet[0] >> 3;
  const code = packet[0] & 3;
  const frames = code === 0 ? 1 : code === 3 ? packet[1] & 63 : 2;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3]
    : config < 16 ? 480 << (config & 1) : 120 << (config & 3);
  check(packet.length && frames && frames * frame <= 5760);
  return frames * frame;
}

module.exports = function ogg(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = offset => view.getUint32(offset, true);
  let pos = 0;
  let serial;
  let sequence = 0;
  let partial = null;

  function page(limit) {
    const start = pos;
    check(pos + 27 <= bytes.length && view.getUint32(pos) === 0x4f676753 && !bytes[pos + 4]);
    const flags = bytes[pos + 5];
    const last = !!(flags & 4);
    if (!sequence) serial = u32(pos + 14);
    check(u32(pos + 14) === serial && u32(pos + 18) === sequence);
    check(flags < 8 && !!(flags & 2) === !sequence && !!(flags & 1) === !!partial);
    sequence++;

    const n = bytes[pos + 26];
    pos += 27 + n;
    check(pos <= bytes.length && (n || last));
    const packets = [];
    let from = pos;
    for (let i = 0; i < n; i++) {
      const size = bytes[start + 27 + i];
      pos += size;
      check(pos <= bytes.length && pos - from + (partial ? partial.length : 0) <= limit);
      if (size === 255 && i + 1 < n) continue;
      let packet = bytes.subarray(from, pos);
      if (partial) {
        const joined = new Uint8Array(partial.length + packet.length);
        joined.set(partial);
        joined.set(packet, partial.length);
        packet = joined;
      }
      from = pos;
      partial = size === 255 ? packet : null;
      if (!partial) packets.push(packet);
    }
    check(last === (pos === bytes.length) && !(last && partial));
    check(checksum(bytes, start, pos) === u32(start + 22));
    // Speech recordings fit in the low word. A page without a completed
    // packet has the special granule -1.
    const low = u32(start + 6);
    const high = u32(start + 10);
    const granule = low === 0xffffffff && high === 0xffffffff ? -1 : low;
    if (packets.length) check(high === 0);
    else check(granule === -1 || (!n && high === 0));
    return {packets, granule, last};
  }

  function header(name, limit) {
    let p;
    do { p = page(limit); } while (!p.packets.length);
    check(!p.last && p.granule === 0 && p.packets.length === 1 && !partial);
    const data = p.packets[0];
    for (let i = 0; i < name.length; i++) check(data[i] === name.charCodeAt(i));
    return data;
  }

  // Family 0 mono or stereo, no gain adjustment. The decoder mixes to mono.
  const head = header('OpusHead', 19);
  check(head.length === 19 && head[8] === 1 && (head[9] === 1 || head[9] === 2));
  check(!head[16] && !head[17] && !head[18]);
  const pre = head[10] | head[11] << 8;
  check(header('OpusTags', 65536).length >= 16);

  let previous = 0;
  let skip = Math.floor(pre / 3);
  let current;
  let index = 0;
  return function next() {
    while (!current || index === current.packets.length) {
      if (current && current.last) return null;
      current = page(MAX_PACKET);
      index = 0;
      // A separate, empty EOS page ends the preceding page without trimming.
      if (!current.last && bytes.length - pos === 27) {
        check(!partial && current.packets.length);
        const tail = page(MAX_PACKET);
        check(tail.last && (tail.granule === -1 || tail.granule === current.granule));
        current.last = true;
      }
      if (!current.packets.length) {
        check(!current.last);
        continue;
      }
      let total = previous;
      for (const data of current.packets) total += duration(data);
      const end = current.granule;
      if (current.last) check(end >= pre + 3 && end >= previous && end <= total);
      else check(end === total);
      previous = end;
    }
    const data = current.packets[index++];
    const end = current.last ? Math.floor((current.granule - pre) / 3) : null;
    const last = current.last && index === current.packets.length;
    const packet = {data, skip, end, last};
    skip = 0;
    return packet;
  };
};
