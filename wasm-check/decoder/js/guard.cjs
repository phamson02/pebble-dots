const fs = require('fs'),
  code = fs.readFileSync('matched.js', 'utf8');
if (!code.includes('var global$0 = 65536;')) throw Error('expected fixed initial stack');
const guarded = code.replace(
  /^( +global\$0 = [^;]+;)/gm,
  '$1 if(global$0 < 1024 || global$0 > 65536) throw Error("stack");',
);
if (guarded === code) throw Error('no stack updates');
fs.writeFileSync('checked.js', guarded);
