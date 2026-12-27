"""Embed fixed bytes so the phone needs no network, Web APIs or filesystem."""
import base64, hashlib, json
from pathlib import Path
def asset(name):
    return Path('assets',name).read_bytes()

wasm = asset('opus.wasm')
assert hashlib.sha256(wasm).hexdigest() == 'd68c7b495745c65a7a0cb82c56b82ad36b8b61531b7f367cda6a05643f997d07'
data = dict(module=wasm, packets=asset('packets.bin'), pcm=asset('pcm16.bin'))
encoded = {k: base64.b64encode(v).decode('ascii') for k, v in data.items()}
Path('src/pkjs/assets.js').write_text('module.exports = ' + json.dumps(encoded) + ';\n')
