import { defineConfig } from 'vitest/config';

// Unit and bot tests. Bot tests use the in-memory store, the scripted model
// and the fake Linear from tests/helpers; no test reaches the network.
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/bot/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/helpers/no-network.ts'],
    // Worker threads inherit this and can then load the TypeScript sources.
    execArgv: ['--require', './tests/helpers/ts-worker.cjs'],
  },
});
