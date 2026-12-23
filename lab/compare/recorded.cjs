// The lab process of lab/compare/lab.cjs. Like lab/start.cjs: the settings are checked and the environment is emptied
// before any part of the app is loaded. Every module comes from the checkout under test.
const { appendFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const [checkout, callsFile, ...argv] = process.argv.slice(2);
const from = (file) => require(path.join(checkout, file));
const { cleanEnvironment, loadSettings } = from('lab/settings.ts');
const { hideInOutput, secretsOf } = from('lab/output.ts');

let settings;
try {
  settings = loadSettings({ argv, env: process.env, root: checkout });
} catch (error) {
  process.stderr.write(`lab not started: ${error.name === 'LabRefused' ? error.message : error.name}\n`);
  process.exit(1);
}
hideInOutput(secretsOf(settings));
cleanEnvironment(process.env);
from('lab/network.ts').openOutside(settings);

const { usageCost } = from('src/model/cost.ts');
const inner = settings.scripted ? from('lab/scripted.ts').scriptedModel : from('lab/model.ts').labModelClient(settings.anthropicKey);
writeFileSync(callsFile, '');
const log = (line) => appendFileSync(callsFile, `${JSON.stringify(line)}\n`);
let count = 0;
const recorded = {
  async createMessage(params) {
    const call = (count += 1);
    const first = Array.isArray(params.system) ? params.system[0]?.text : params.system;
    const answer = typeof first === 'string' && first.startsWith('You are RaisBobo,');
    log({ call, began: true });
    try {
      const response = await inner.createMessage(params);
      const { usage } = response;
      log({
        call,
        began: false,
        answer,
        tools: response.content.flatMap((block) => (block.type === 'tool_use' || block.type === 'server_tool_use' ? [block.name] : [])),
        input: usage.input_tokens,
        cacheRead: usage.cache_read_input_tokens ?? 0,
        cacheWrite: usage.cache_creation_input_tokens ?? 0,
        output: usage.output_tokens,
        costUsd: usageCost(params.model, usage, usage.server_tool_use?.web_search_requests ?? 0).costMicroUsd / 1_000_000,
        failed: false,
      });
      return response;
    } catch (error) {
      log({ call, began: false, answer, tools: [], input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0, failed: true });
      throw error;
    }
  },
};

const { startLab } = from('lab/lab.ts');
// The lab takes a model of ours only beside a key. A scripted run has none and opens no connection, so the word is never sent.
startLab({ ...settings, anthropicKey: settings.anthropicKey ?? 'scripted' }, from('lab/log.ts').labLogger(), { inner: recorded }).then(
  (lab) => {
    const stop = () => lab.stop().then(() => process.exit(0), () => process.exit(1));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    process.stdout.write(`lab ready: ${lab.address}\n`);
  },
  (error) => {
    process.stderr.write(`lab not started: ${error.name === 'LabRefused' ? error.message : error.name}\n`);
    process.exit(1);
  },
);
