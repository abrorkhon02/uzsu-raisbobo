// The order matters: the settings are checked and the environment is emptied before any part of the app is loaded.
const path = require('node:path');
const { cleanEnvironment, loadSettings } = require('./settings.ts');
const { openOutside } = require('./network.ts');
const { hideInOutput, secretsOf } = require('./output.ts');

let settings;
try {
  settings = loadSettings({ argv: process.argv.slice(2), env: process.env, root: path.resolve(__dirname, '..') });
} catch (error) {
  process.stderr.write(`lab not started: ${error.name === 'LabRefused' ? error.message : error.name}\n`);
  process.exit(1);
}
hideInOutput(secretsOf(settings));
cleanEnvironment(process.env);
openOutside(settings);
require('./main.ts').runLab(settings);
