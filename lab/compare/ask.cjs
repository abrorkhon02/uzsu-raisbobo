// node lab/compare/ask.cjs --calls <file> --out <file> --label <name> [--lab <address>] [--limit <USD, 3 at most>]
const { parseArgs } = require('node:util');
require('../../tests/helpers/ts-worker.cjs');

const { values } = parseArgs({ options: { calls: { type: 'string' }, out: { type: 'string' }, label: { type: 'string' }, lab: { type: 'string' }, limit: { type: 'string', default: '3' } } });
const limitUsd = Number(values.limit);
if (!values.calls || !values.out || !values.label || !(limitUsd > 0)) {
  process.stderr.write('usage: node lab/compare/ask.cjs --calls <file> --out <file> --label <name> [--lab <address>] [--limit <USD>]\n');
  process.exit(1);
}
require('./ask.ts')
  .askAll({ address: values.lab, calls: values.calls, out: values.out, label: values.label, limitUsd })
  .then(
    (run) => process.stdout.write(`${run.results.length} asked, ${run.spentUsd.toFixed(4)} USD${run.stopped === null ? '' : `, stopped: ${run.stopped}`}\n`),
    (error) => {
      process.stderr.write(`the comparison ended: ${error.message}\n`);
      process.exit(1);
    },
  );
