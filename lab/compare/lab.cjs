// Starts the lab of any checkout with a log of its model calls: node lab/compare/lab.cjs --calls <file> [--checkout <dir>]
// and then what npm run lab takes. The checkout needs nothing of this folder, so older code can be compared too.
const { spawn } = require('node:child_process');
const path = require('node:path');

const args = process.argv.slice(2);
const take = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const checkout = path.resolve(take('--checkout') ?? path.join(__dirname, '../..'));
const calls = take('--calls');
if (calls === undefined) {
  process.stderr.write('usage: node lab/compare/lab.cjs --calls <file> [--checkout <dir>] [--scripted] [--fresh-budget] [--settings <file>]\n');
  process.exit(1);
}
const settings = args.indexOf('--settings');
if (settings !== -1 && args[settings + 1] !== undefined) args[settings + 1] = path.resolve(args[settings + 1]);
const child = spawn(process.execPath, ['--require', path.join(checkout, 'lab/preload.cjs'), path.join(__dirname, 'recorded.cjs'), checkout, path.resolve(calls), ...args], { cwd: checkout, stdio: 'inherit' });
// Ctrl+C reaches the lab by itself; a kill of this process is passed on.
process.on('SIGINT', () => undefined);
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 1));
