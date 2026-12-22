// Runs before anything else in the lab process, in each of its worker threads and in the migration process:
// TypeScript sources load without a build, and the network guard is in place before any other module.
require('../tests/helpers/ts-worker.cjs');
require('./network.ts').installNetworkGuard();
