"""Embed fixed bytes so the phone needs no network, Web APIs or filesystem."""
import base64, hashlib, json, struct
from pathlib import Path
def asset(name):
    return Path('assets',name).read_bytes()

wasm = asset('opus.wasm')
assert hashlib.sha256(wasm).hexdigest() == 'd68c7b495745c65a7a0cb82c56b82ad36b8b61531b7f367cda6a05643f997d07'
data = dict(module=wasm, packets=asset('packets.bin'), pcm=asset('pcm16.bin'))
# Strip the Ogg container from this fixed clip at build time. Keep the encoder
# delay so the first five seconds line up exactly after decoding at 16 kHz.
voice = asset('voice.opus')
packets = []
pos = 0
partial = bytearray()
while pos < len(voice):
    assert voice[pos:pos+4] == b'OggS'
    end = struct.unpack_from('<Q', voice, pos+6)[0]
    lengths = voice[pos+27:pos+27+voice[pos+26]]
    pos += 27 + len(lengths)
    for size in lengths:
        partial.extend(voice[pos:pos+size])
        pos += size
        if size < 255:
            packets.append(bytes(partial))
            partial.clear()
assert not partial and pos == len(voice)
assert packets[0][:8] == b'OpusHead' and packets[0][9] == 1 and packets[1][:8] == b'OpusTags'
delay = struct.unpack_from('<H', packets[0], 10)[0]
assert delay % 3 == 0 and end - delay == 5 * 48000
data['voice'] = struct.pack('<H', delay // 3) + b''.join(
    struct.pack('<H', len(frame)) + frame for frame in packets[2:])
encoded = {k: base64.b64encode(v).decode('ascii') for k, v in data.items()}
Path('src/pkjs/assets.js').write_text('module.exports = ' + json.dumps(encoded) + ';\n')

# Keep the generated factory in a separate lazy module. Never evaluate source at runtime.
js = asset('opus.js')
assert hashlib.sha256(js).hexdigest() == 'da9f4eb5f0766fc8d120fe3c177ae66ce4aa3d5a8974f7d5e4ba88499b3c9555'
Path('src/pkjs/opus-js.js').write_bytes(js + b'\nmodule.exports = instantiate;\n')
