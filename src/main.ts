import { PrismaClient } from '@prisma/client';
import { ALLOWED_UPDATES, createApp } from './app';
import { ConfigError, parseEnv } from './config';
import { HttpLinearClient } from './linear/http';
import { WorkspaceLinearClient } from './linear/workspaces';
import { createLogger, logError } from './logger';
import { anthropicModelClient } from './model/client';
import { loadKnowledge, loadPeople } from './people';
import { scheduleEvery } from './scheduler';
import { PrismaStore } from './store/prismaStore';

/** How often unanswered cards are expired and old actions deleted. */
const SWEEP_MS = 60 * 1000;

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const people = loadPeople();
  const knowledge = loadKnowledge();
  const logger = createLogger(env.LOG_LEVEL);

  // No query or parameter logging. Errors surface as exceptions and are
  // logged by class and code.
  const prisma = new PrismaClient({ log: [], errorFormat: 'minimal' });
  const app = createApp({
    token: env.BOT_TOKEN,
    store: new PrismaStore(prisma),
    logger,
    groupChatId: env.GROUP_CHAT_ID,
    people,
    knowledge,
    model: anthropicModelClient(env.ANTHROPIC_API_KEY),
    linear: new WorkspaceLinearClient(
      env.linearWorkspaces.map((workspace) => ({
        label: workspace.label,
        client: new HttpLinearClient({ apiKey: workspace.apiKey, logger }),
      })),
    ),
    defaultModel: env.MODEL_DEFAULT,
    strongModel: env.MODEL_STRONG,
    monthlyBudgetUsd: env.MONTHLY_BUDGET_USD,
  });

  process.on('unhandledRejection', (error) => logError(logger, error, 'unhandled_rejection'));
  process.on('uncaughtException', (error) => {
    logError(logger, error, 'uncaught_exception');
    process.exit(1);
  });

  const stopSweep = scheduleEvery(logger, 'sweep', SWEEP_MS, () => app.sweep());

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    stopSweep();
    void app
      .shutdown()
      .catch((error: unknown) => logError(logger, error, 'shutdown_failed'))
      .finally(() => {
        void prisma.$disconnect().finally(() => process.exit(0));
      });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  await prisma.$connect();
  // Nothing runs yet, so every action still marked running was cut off by the last stop.
  await app.recover();
  await app.bot.init();
  app.sweep().catch((error: unknown) => logError(logger, error, 'startup_sweep_failed'));
  logger.info({ event: 'people_loaded', count: people.all.length, knowledge: knowledge !== null }, 'config files loaded');
  await app.bot.start({
    // message: questions; callback_query: card buttons; my_chat_member: the
    // bot learns it was added to another chat, and leaves.
    allowed_updates: [...ALLOWED_UPDATES],
    onStart: () => logger.info('bot started'),
  });
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    // Config errors name rules only, never values.
    process.stderr.write(`${error.message}\n`);
  } else {
    const name = error instanceof Error ? error.name : typeof error;
    process.stderr.write(`startup failed: ${name}\n`);
  }
  process.exit(1);
});
