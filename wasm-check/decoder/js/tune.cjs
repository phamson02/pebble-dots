const acorn = require('acorn'),
  fs = require('fs'),
  terser = require('terser');
const name = process.argv[2],
  code = fs.readFileSync(name + '.js', 'utf8');
const ast = acorn.parse(code, { ecmaVersion: 2020 });
function visit(node, fn) {
  if (!node || !node.type || fn(node) === false) return;
  for (const x of Object.values(node))
    if (Array.isArray(x)) x.forEach((n) => visit(n, fn));
    else if (x?.type) visit(x, fn);
}
// These rewrites are specific to the pinned Binaryen output and fixed-size heap.
const edits = [];
const asm = ast.body[0].body.body.find((n) => n.id?.name === 'asmFunc');
const available = new Set(
  asm.body.body.flatMap((n) => n.declarations?.map((v) => v.id.name) || []),
);
for (const func of asm.body.body.filter(
  (n) => n.type === 'FunctionDeclaration' && /^\$\d+$/.test(n.id.name),
)) {
  const counts = new Map();
  visit(func.body, (n) => {
    // Fold only literals that are already exactly representable in float32.
    if (n.type === 'CallExpression' && n.callee.name === 'Math_fround') {
      const arg = n.arguments[0],
        val = Number(code.slice(arg.start, arg.end));
      if (Number.isFinite(val) && Math.fround(val) === val) {
        edits.push([n.start, n.end, '(' + code.slice(arg.start, arg.end) + ')']);
        return false;
      }
    }
    if (n.type === 'Identifier' && /^(HEAP|Math_)/.test(n.name) && available.has(n.name)) {
      if (!counts.has(n.name)) counts.set(n.name, []);
      counts.get(n.name).push(n);
    }
  });
  // Cache hot typed arrays and math functions in larger decoder routines.
  const aliases = [];
  for (const [v, uses] of counts)
    if (uses.length >= 4 && func.end - func.start >= 600) {
      aliases.push('cached' + v + '=' + v);
      for (const n of uses) edits.push([n.start, n.end, 'cached' + v]);
    }
  if (aliases.length)
    edits.push([func.body.start + 1, func.body.start + 1, 'var ' + aliases.join(',') + ';']);
}
let start = 0,
  out = '';
for (const [i, j, text] of edits.sort((a, b) => a[0] - b[0])) {
  if (i < start) throw Error('overlapping edits');
  out += code.slice(start, i) + text;
  start = j;
}
out += code.slice(start);
const compress = { passes: 2, reduce_vars: false, collapse_vars: false, sequences: 10 };
terser.minify(out, { mangle: true, compress }).then(({ code: js }) => {
  fs.writeFileSync(name + '.min.js', js);
});
