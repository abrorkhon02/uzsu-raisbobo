// node lab/compare/table.cjs <before.json> <after.json>
const { readFileSync } = require('node:fs');
require('../../tests/helpers/ts-worker.cjs');

const files = process.argv.slice(2);
if (files.length !== 2) {
  process.stderr.write('usage: node lab/compare/table.cjs <before.json> <after.json>\n');
  process.exit(1);
}
const [before, after] = files.map((file) => JSON.parse(readFileSync(file, 'utf8')));
process.stdout.write(`${require('./measure.ts').compareTable(before, after)}\n`);
