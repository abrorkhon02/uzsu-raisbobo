import { PrismaClient } from '@prisma/client';
import { ALLOWED_UPDATES, createApp } from './app';
import { createBriefBuilder } from './brief/build';
import { BRIEF_INTERVAL_MS, runBriefTick } from './brief/schedule';
import { systemClock } from './clock';
import { ConfigError, parseEnv } from './config';
import { HttpGitHubClient } from './github/http';
import { createHealthChecker } from './health/checks';
import { HttpLinearClient } from './linear/http';
import { WorkspaceLinearClient } from './linear/workspaces';
import { createLogger, logError } from './logger';
import { anthropicModelClient } from './model/client';
import { loadKnowledge, loadPeople } from './people';
import { scheduleEvery } from './scheduler';
import { PrismaStore } from './store/prismaStore';
import { randomPick, splitMessage } from './text';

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
  const store = new PrismaStore(prisma);
  const linear = new WorkspaceLinearClient(
    env.linearWorkspaces.map((workspace) => ({
      label: workspace.label,
      client: new HttpLinearClient({ apiKey: workspace.apiKey, logger }),
    })),
  );
  const github = env.GITHUB_TOKEN !== undefined && env.GITHUB_REPOS !== undefined
    ? new HttpGitHubClient({ token: env.GITHUB_TOKEN })
    : null;
  const brief = createBriefBuilder({
    linear,
    github,
    repos: env.GITHUB_REPOS ?? [],
    health: createHealthChecker({ urls: env.HEALTH_URLS, files: env.HEALTH_FILES }),
    pick: randomPick,
  });
  const app = createApp({
    token: env.BOT_TOKEN,
    store,
    logger,
    groupChatId: env.GROUP_CHAT_ID,
    people,
    knowledge,
    model: anthropicModelClient(env.ANTHROPIC_API_KEY),
    linear,
    defaultModel: env.MODEL_DEFAULT,
    strongModel: env.MODEL_STRONG,
    monthlyBudgetUsd: env.MONTHLY_BUDGET_USD,
    brief,
    ...(env.BRIEF_TELEGRAM_ID === undefined ? {} : { briefTelegramId: env.BRIEF_TELEGRAM_ID }),
  });

  process.on('unhandledRejection', (error) => logError(logger, error, 'unhandled_rejection'));
  process.on('uncaughtException', (error) => {
    logError(logger, error, 'uncaught_exception');
    process.exit(1);
  });

  const stopSweep = scheduleEvery(logger, 'sweep', SWEEP_MS, () => app.sweep());

  const briefTelegramId = env.BRIEF_TELEGRAM_ID;
  const sendBrief = async (text: string): Promise<void> => {
    if (briefTelegramId === undefined) return;
    for (const part of splitMessage(text)) {
      await app.bot.api.sendMessage(briefTelegramId, part, { link_preview_options: { is_disabled: true } });
    }
  };
  const briefTick = (): Promise<boolean> =>
    runBriefTick({
      store,
      clock: systemClock,
      logger,
      hour: env.BRIEF_HOUR,
      build: () => brief.build(),
      send: sendBrief,
    });
  // The BriefRun row is the once-a-day guarantee, so a tick at startup only
  // fills a missed brief and never repeats one.
  const stopBrief = briefTelegramId === undefined ? (): void => {} : scheduleEvery(logger, 'brief', BRIEF_INTERVAL_MS, briefTick);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    stopSweep();
    stopBrief();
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
  // Catch-up after a restart: if today's brief was never claimed and the hour
  // has passed, it goes out now.
  if (briefTelegramId !== undefined) void briefTick();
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
