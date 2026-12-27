"""Execute the packaged companion JS inside JavaScriptCore, with and without Wasm."""
import json
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

jsc = '/usr/lib/webkitgtk-6.0/jsc'
with ZipFile('build/wasm-check.pbw') as archive:
    assert archive.testzip() is None
    assert archive.read('LICENSE-libopus.txt') == Path('assets/LICENSE-libopus').read_bytes()
    info = json.loads(archive.read('appinfo.json'))
    assert not info['usesPermissions']
    assert info['uuid'] == '84a3e7c4-e4c4-4aec-8e54-58e0666f6aac'
    assert len(info['targetPlatforms']) == 7
    for platform in info['targetPlatforms']:
        assert archive.read(platform+'/pebble-app.bin')
    app = archive.read('pebble-js-app.js').decode()

mock = """
var events = {}, reports = [];
var console = {log: function() {}};
var Pebble = {
 addEventListener: function(name, fn) { events[name] = fn; },
 sendAppMessage: function(packet, success, fail) {
   reports.push(packet);
   if (reports.length === 1) fail(); else success();
 }
};
"""
check = """
function request(id) { events.appmessage({payload:{RUN:id}}); }
request(0);
request(31997);
request(31997);
request(31998);
if (reports.length !== 3 || reports[0] !== reports[1] ||
    reports[1].RUN !== 31997 || reports[2].RUN !== 31998) throw Error('retry or ID');
print(JSON.stringify(reports));
"""
cases = [
    (1, ''), (2, ''),
    (3, 'WebAssembly.Module = function(){throw Error("denied")};'),
    (4, 'WebAssembly.Instance = function(){return {exports:{f:function(){return 0}}}};'),
    (5, 'var Uint8 = Uint8Array; Uint8Array = function(n){if(n===128) throw Error("bad table");return new Uint8(n)};'),
    (6, 'var M=WebAssembly.Module; WebAssembly.Module=function(b){if(b.length>100) throw Error("features");return new M(b)};'),
    (7, 'var I=WebAssembly.Instance; WebAssembly.Instance=function(m,i){if(i.env)throw Error("imports");return new I(m,i)};')
]
for code, overrides in [(8,'init:function(){return -1}'),(9,'decode:function(){return -1}'),
                        (10,'decode:function(){return 320}')]:
    cases.append((code, 'var I=WebAssembly.Instance; WebAssembly.Instance=function(m,i){'
                  'if(!i.env)return new I(m,i);var real=new I(m,i).exports;'
                  'return {exports:Object.assign({},real,{'+overrides+'})}};'))
with tempfile.TemporaryDirectory() as tmp:
    script = Path(tmp)/'run.js'
    for expected, hook in cases:
        script.write_text(mock + hook + '\n' + app + '\n' + check)
        args = [jsc, '--useJIT=false', '--useWasm='+('false' if expected==2 else 'true'), str(script)]
        packets = json.loads(subprocess.check_output(args, text=True))
        assert all(p['RESULT']==expected for p in packets), (expected, packets)
        print('OK', packets[0])
