// Lets a worker thread started from a test load the TypeScript sources: vitest transforms modules only in its own
// thread. The output is kept next to other caches, because loading the compiler in every worker costs time and memory.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const cache = path.join(root, 'node_modules/.cache/ts-worker');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const cached = path.join(cache, `${createHash('sha256').update(filename).update(source).digest('hex')}.js`);
  if (!fs.existsSync(cached)) {
    const ts = require('typescript');
    const { config } = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
    const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, root);
    const { outputText } = ts.transpileModule(source, { fileName: filename, compilerOptions: { ...options, sourceMap: false } });
    fs.mkdirSync(cache, { recursive: true });
    // Written under another name first: several test processes may do this at once.
    const partial = `${cached}.${process.pid}`;
    fs.writeFileSync(partial, outputText);
    fs.renameSync(partial, cached);
  }
  module._compile(fs.readFileSync(cached, 'utf8'), filename);
};
