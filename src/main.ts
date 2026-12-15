import { PrismaClient } from '@prisma/client';
import { fallbackRegister, loadAccessRegister } from './accessRegister';
import { allowedUpdates, createApp } from './app';
import { createBriefBuilder } from './brief/build';
import { BRIEF_INTERVAL_MS, runBriefTick } from './brief/schedule';
import { systemClock } from './clock';
import { ConfigError, parseEnv } from './config';
import { HttpGitHubClient } from './github/http';
import { createHealthChecker } from './health/checks';
import { KnowledgeIndex } from './knowledge/index';
import { HttpLinearClient } from './linear/http';
import { WorkspaceLinearClient } from './linear/workspaces';
import { createLogger, logError } from './logger';
import type { MailAccess, MailChat } from './mail/access';
import { ImapMailClient } from './mail/client';
import { loadMailboxes, mailboxPassword, MAILBOXES_PATH, type Mailbox } from './mail/config';
import type { MailClient } from './mail/types';
import { MAIL_WATCH_INTERVAL_MS, runMailWatchTick } from './mail/watch';
import { APPLICATION_ALERT_INTERVAL_MS, runApplicationAlertsTick } from './applications/alerts';
import { PrismaApplicationReader } from './applications/reader';
import { loadApplicationRoutes } from './applications/routes';
import { anthropicModelClient } from './model/client';
import { HttpNotionClient } from './notion/http';
import { KNOWLEDGE_SYNC_INTERVAL_MS, runKnowledgeStartup, runKnowledgeTick } from './notion/sync';
import { loadKnowledge, loadMemberKnowledge, loadPeople } from './people';
import { scheduleEvery } from './scheduler';
import { loadDepartments } from './reminders/departments';
import { PrismaStore } from './store/prismaStore';
import { randomPick, splitMessage } from './text';

/** How often the daily reminder run checks whether it is due. */
const REMINDER_TICK_MS = 60 * 1000;
/** How often the boards, new-task notices, honk sweep and ping cleanup run. */
const REMINDER_POLL_MS = 5 * 60 * 1000;
/** How often unanswered cards are expired and old actions deleted. */
const SWEEP_MS = 60 * 1000;

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const people = loadPeople();
  const knowledge = loadKnowledge();
  const memberKnowledge = loadMemberKnowledge();
  // A missing access register keeps people.json plus Superheroes; an invalid one stops the start.
  const accessRegister = loadAccessRegister({
    people,
    groupChatId: env.GROUP_CHAT_ID,
    ...(env.BRIEF_TELEGRAM_ID === undefined ? {} : { briefTelegramId: env.BRIEF_TELEGRAM_ID }),
  });
  // A missing mailboxes file turns mail off; a malformed one stops the start.
  // With the register, the readers come from it.
  const mailboxes = loadMailboxes(MAILBOXES_PATH, {
    people,
    env: process.env,
    ...(accessRegister === null ? {} : { registerReaders: accessRegister.mail }),
  });
  const register =
    accessRegister ??
    fallbackRegister({
      people,
      groupChatId: env.GROUP_CHAT_ID,
      ...(env.BRIEF_TELEGRAM_ID === undefined ? {} : { briefTelegramId: env.BRIEF_TELEGRAM_ID }),
      mailboxes,
    });
  const logger = createLogger(env.LOG_LEVEL);
  // A missing routes file turns application alerts off; a malformed one stops the start.
  // With the register, every team lead must be an exec.
  const applicationRoutes = loadApplicationRoutes({ people, ...(accessRegister === null ? {} : { exec: accessRegister.exec }) });
  // A missing departments file turns the reminders, notices and boards off; a malformed one, or one for another group, stops the start.
  const departments = loadDepartments(env.GROUP_CHAT_ID);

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
  const notion = env.NOTION_TOKEN === undefined ? null : new HttpNotionClient({ token: env.NOTION_TOKEN });
  const model = anthropicModelClient(env.ANTHROPIC_API_KEY);
  const knowledgeIndex = new KnowledgeIndex();
  const mailClientFor = (mailbox: Mailbox): MailClient =>
    new ImapMailClient({
      label: mailbox.label,
      host: mailbox.imap.host,
      port: mailbox.imap.port,
      user: mailbox.imap.user,
      pass: mailboxPassword(mailbox, process.env),
    });
  const briefRecipients = register.brief;
  // The app owns the one mail access rule. The brief is built after the app
  // exists, so it reads the same rule through this reference.
  let mailAccess: MailAccess | null = null;
  const mailAccessRef: Pick<MailAccess, 'mailboxesFor'> = {
    mailboxesFor: (askerId: number, chat: MailChat) =>
      mailAccess === null ? Promise.resolve([]) : mailAccess.mailboxesFor(askerId, chat),
  };
  const brief = createBriefBuilder({
    linear,
    github,
    repos: env.GITHUB_REPOS ?? [],
    health: createHealthChecker({ urls: env.HEALTH_URLS, files: env.HEALTH_FILES }),
    pick: randomPick,
    ...(mailboxes !== null ? { mail: { access: mailAccessRef, clientFor: mailClientFor } } : {}),
  });
  const app = createApp({
    token: env.BOT_TOKEN,
    store,
    logger,
    groupChatId: env.GROUP_CHAT_ID,
    people,
    knowledge,
    memberKnowledge,
    notion: notion !== null,
    ...(notion !== null ? { knowledgeIndex } : {}),
    model,
    linear,
    defaultModel: env.MODEL_DEFAULT,
    strongModel: env.MODEL_STRONG,
    monthlyBudgetUsd: env.MONTHLY_BUDGET_USD,
    memberMonthlyBudgetUsd: env.MEMBER_MONTHLY_BUDGET_USD,
    brief,
    register,
    ...(mailboxes !== null ? { mailboxes, mailClientFor } : {}),
    ...(departments !== null
      ? { reminders: { departments, doneStateName: env.DONE_STATE_NAME, reminderHour: env.REMINDER_HOUR } }
      : {}),
    ...(env.door === null
      ? {}
      : {
          door: {
            memberChatId: env.door.memberGroupChatId,
            reminderHours: env.door.reminderHours,
            links: env.door.links,
            ...(env.door.wachterUserId === undefined ? {} : { wachterUserId: env.door.wachterUserId }),
            observerUserIds: env.door.observerUserIds,
          },
        }),
  });
  mailAccess = app.mailAccess;

  process.on('unhandledRejection', (error) => logError(logger, error, 'unhandled_rejection'));
  process.on('uncaughtException', (error) => {
    logError(logger, error, 'uncaught_exception');
    process.exit(1);
  });

  const sendBrief = async (recipientId: number, text: string): Promise<void> => {
    for (const part of splitMessage(text)) {
      await app.bot.api.sendMessage(recipientId, part, { link_preview_options: { is_disabled: true } });
    }
  };
  const briefTick = (): Promise<boolean> =>
    runBriefTick({
      store,
      clock: systemClock,
      logger,
      hour: env.BRIEF_HOUR,
      recipients: briefRecipients,
      build: (recipientId) => brief.build(recipientId),
      send: sendBrief,
      // Brief recipients read in a private chat, so the exec rule applies as is.
      ...(register.on ? { allowed: (recipientId: number) => app.access.status(recipientId) } : {}),
    });
  // Each recipient's JobRun row is the once-a-day guarantee, so a tick at startup
  // only fills a missed brief and never repeats one.

  // The mail watch reads only when a mailbox map exists. Each slot is claimed
  // in the database, so two processes still send one summary per slot.
  const sendMail = async (chatId: number, threadId: number | undefined, text: string): Promise<void> => {
    for (const part of splitMessage(text)) {
      await app.bot.api.sendMessage(chatId, part, {
        ...(threadId === undefined ? {} : { message_thread_id: threadId }),
        link_preview_options: { is_disabled: true },
      });
    }
  };
  const mailTick = (): Promise<boolean> =>
    mailboxes === null || mailAccess === null
      ? Promise.resolve(false)
      : runMailWatchTick({
          mailboxes,
          store,
          model,
          defaultModel: env.MODEL_DEFAULT,
          spend: app.spend,
          clock: systemClock,
          logger,
          groupChatId: env.GROUP_CHAT_ID,
          clientFor: mailClientFor,
          access: mailAccess,
          send: sendMail,
          hours: env.MAIL_WATCH_HOURS,
        });
  // The knowledge sync runs at most once per Berlin date, claimed in the
  // database; the startup run only fills an empty table.
  // Application alerts need both the Verify read connection and the routes file.
  const alertsOff =
    env.VERIFY_DATABASE_URL === undefined ? 'no_database_url' : applicationRoutes === null ? 'no_routes_file' : null;
  const applicationReader =
    alertsOff === null && env.VERIFY_DATABASE_URL !== undefined ? PrismaApplicationReader.connect(env.VERIFY_DATABASE_URL) : null;
  const sendAlert = async (chatId: number, text: string): Promise<void> => {
    for (const part of splitMessage(text)) {
      await app.bot.api.sendMessage(chatId, part, { link_preview_options: { is_disabled: true } });
    }
  };
  // The register may name an exec group topic that gets a copy of each new alert.
  const alertCopy =
    register.alerts === undefined
      ? null
      : { chatId: register.alerts.chatId, ...(register.alerts.topicId === undefined ? {} : { topicId: register.alerts.topicId }), send: sendMail };
  const applicationTick = (): Promise<void> =>
    applicationReader === null || applicationRoutes === null
      ? Promise.resolve()
      : runApplicationAlertsTick({
          reader: applicationReader,
          store,
          routes: applicationRoutes,
          access: app.access,
          send: sendAlert,
          clock: systemClock,
          logger,
          baselineLimit: env.APPLICATION_BASELINE_LIMIT,
          ...(env.VERIFY_ADMIN_BASE_URL === undefined ? {} : { adminBaseUrl: env.VERIFY_ADMIN_BASE_URL }),
          ...(alertCopy === null ? {} : { copy: alertCopy }),
        });
  const knowledgeTick = (): Promise<boolean> =>
    notion === null
      ? Promise.resolve(false)
      : runKnowledgeTick({
          store,
          notion,
          clock: systemClock,
          logger,
          hour: env.NOTION_SYNC_HOUR,
          index: knowledgeIndex,
        });
  await prisma.$connect();
  // No job can still be running in this process, so every `running` claim
  // belongs to a crash and is deleted; `failed` and `finished` stay.
  await store.releaseInterruptedJobRuns();
  if (notion !== null) {
    // The index comes from the table. An empty table is filled by one sync in
    // the background, which reloads the index itself, so a slow first sync
    // never delays the bot.
    knowledgeIndex.load(await store.listKnowledgePages());
    runKnowledgeStartup({ store, notion, clock: systemClock, logger, index: knowledgeIndex }).catch((error: unknown) =>
      logError(logger, error, 'knowledge_startup_failed'),
    );
  }
  // Nothing runs yet, so every action still marked running was cut off by the last stop.
  await app.recover();
  await app.bot.init();
  // The command menus run in the background: a hung Telegram request must not hold back polling or the timers.
  app.reminders?.syncProfile().catch((error: unknown) => logError(logger, error, 'command_sync_failed'));

  // Timers start only after the startup work above, so no tick races recovery.
  const stopSweep = scheduleEvery(logger, 'sweep', SWEEP_MS, () => app.sweep());
  // Each job's first tick runs now, under the same in-flight flag as the
  // interval ticks, so a restart still fills a missed brief or slot and a
  // slow run makes the next interval tick a no-op.
  const stopBrief =
    briefRecipients.length === 0
      ? (): void => {}
      : scheduleEvery(logger, 'brief', BRIEF_INTERVAL_MS, briefTick, { runNow: true });
  const stopMail =
    mailboxes === null
      ? (): void => {}
      : scheduleEvery(logger, 'mail_watch', MAIL_WATCH_INTERVAL_MS, mailTick, { runNow: true });
  const stopKnowledge =
    notion === null
      ? (): void => {}
      : scheduleEvery(logger, 'knowledge_sync', KNOWLEDGE_SYNC_INTERVAL_MS, knowledgeTick, { runNow: true });

  const stopApplications =
    applicationReader === null
      ? (): void => {}
      : scheduleEvery(logger, 'application_alerts', APPLICATION_ALERT_INTERVAL_MS, applicationTick, { runNow: true });
  // The daily reminder run ticks every minute (its first tick is the catch-up after a restart); the day's
  // job-run row guards it. Boards, new-task notices, the honk sweep and the ping cleanup run every five minutes.
  const stopReminders =
    app.reminders === null
      ? (): void => {}
      : scheduleEvery(logger, 'reminders', REMINDER_TICK_MS, () => app.reminders!.service.runIfDue(), { runNow: true });
  const stopPoll =
    app.reminders === null
      ? (): void => {}
      : scheduleEvery(logger, 'reminder_poll', REMINDER_POLL_MS, () => app.reminders!.poll(), { runNow: true });
  if (register.on) {
    logger.info(
      { event: 'access_register_on', groups: register.groups.length, exec: register.exec.length, members: register.members !== null },
      'access register on',
    );
  } else {
    logger.info({ event: 'access_register_off' }, 'access register off: people.json and Superheroes only');
  }
  if (app.reminders === null) logger.info({ event: 'reminders_off' }, 'reminders off: no config/departments.json');
  if (alertsOff !== null) logger.info({ event: 'application_alerts_off', reason: alertsOff }, 'application alerts off');
  else logger.info({ event: 'application_alerts_on', routes: applicationRoutes?.length ?? 0 }, 'application alerts on');

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    stopSweep();
    stopBrief();
    stopKnowledge();
    stopMail();
    stopApplications();
    stopReminders();
    stopPoll();
    void app
      .shutdown()
      .catch((error: unknown) => logError(logger, error, 'shutdown_failed'))
      .finally(() => {
        void Promise.all([prisma.$disconnect(), applicationReader?.disconnect()]).finally(() => process.exit(0));
      });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  app.sweep().catch((error: unknown) => logError(logger, error, 'startup_sweep_failed'));
  logger.info(
    {
      event: 'people_loaded',
      count: people.all.length,
      knowledge: knowledge !== null,
      notion: notion !== null,
      mailboxes: mailboxes?.length ?? 0,
    },
    'config files loaded',
  );
  await app.bot.start({
    // message: questions; callback_query: card buttons; my_chat_member: the
    // bot learns it was added to another chat, and leaves; chat_member (door
    // only): joins and leaves of the member chat, which needs administrator rights.
    allowed_updates: [...allowedUpdates(env.door !== null)],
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
