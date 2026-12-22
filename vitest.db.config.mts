import { defineConfig } from 'vitest/config';

// Integration tests against a real PostgreSQL database named by
// TEST_DATABASE_URL. The bot suites run a second time here against the
// Prisma store, and the store tests live in tests/db.
export default defineConfig({
  test: {
    include: ['tests/bot/**/*.test.ts', 'tests/db/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/helpers/no-network.ts'],
    // Worker threads inherit this and can then load the TypeScript sources.
    execArgv: ['--require', './tests/helpers/ts-worker.cjs'],
    globalSetup: ['tests/db/global-setup.ts'],
    env: { TEST_STORE: 'prisma' },
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 60000,
  },
});
