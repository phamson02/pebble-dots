"""Check the bundled synthetic Opus packets against native libopus 1.6.1."""
import ctypes as c
from pathlib import Path
import struct
import sys

lib = c.CDLL(sys.argv[1])
state = c.create_string_buffer(lib.opus_decoder_get_size(1))
if lib.opus_decoder_init(state, 16000, 1) != 0:
    raise RuntimeError("Could not initialize libopus")
out = (c.c_float * 1920)()
reference = bytearray()
with Path('assets/packets.bin').open('rb') as src:
    for _ in range(12):
        length, = struct.unpack('<H', src.read(2))
        buf = src.read(length)
        if len(buf) != length or lib.opus_decode_float(state, buf, length, out, 1920, 0) != 320:
            raise ValueError("Invalid Opus fixture")
        for x in out[:320]:
            reference += struct.pack('<h', max(-32768, min(32767, round(x * 32768))))
    if src.read(1):
        raise ValueError("Unexpected trailing data")
if not any(reference) or reference != Path('assets/pcm16.bin').read_bytes():
    raise ValueError("Native reference mismatch")
print("All 3840 PCM samples match native libopus.")
