import { PrismaClient } from '@prisma/client';
import { allowedUpdates, createApp } from './app';
import { createBriefBuilder } from './brief/build';
import { BRIEF_INTERVAL_MS, createBriefTick } from './brief/schedule';
import { sendBrief } from './brief/send';
import { meetingsToday } from './brief/today';
import type { BriefMessage } from './brief/types';
import { CHAT_REMINDER_TICK_MS, runChatReminderTick } from './chatReminders';
import { systemClock } from './clock';
import { routineRunner, SCHEDULE_TICK_MS } from './skills/schedule';
import { loadCalendarConfig } from './calendar/config';
import type { Meetings } from './calendar/meetings';
import { ConfigError, parseEnv } from './config';
import { startWebServer, type WebServer } from './web/server';
import { buildKeyterms, elevenLabsTranscriber, reportingOutages, withFallback } from './model/transcribe';
import { voiceOutageAlert } from './speech/alert';
import { speechDir } from './speech/files';
import { tinyAsrTranscriber } from './speech/tinyasr';
import { HttpCodeSource } from './github/code';
import { HttpGitHubClient } from './github/http';
import { createHealthChecker } from './health/checks';
import { IDEAS_DIGEST_INTERVAL_MS, runIdeasDigestTick } from './ideas';
import { alertRecipient, HEARTBEAT_INTERVAL_MS, heartbeatPath, writeHeartbeat } from './health/stopAlert';
import { KnowledgeIndex } from './knowledge/index';
import { HttpLinearClient } from './linear/http';
import { WorkspaceLinearClient } from './linear/workspaces';
import { createLogger, logError } from './logger';
import type { MailAccess, MailChat } from './mail/access';
import { ImapMailClient } from './mail/client';
import { mailboxPassword, type Mailbox } from './mail/config';
import type { MailClient } from './mail/types';
import { MAIL_ALERTS_INTERVAL_MS, runMailAlertsTick } from './mail/alerts';
import { MAIL_WATCH_INTERVAL_MS, runMailWatchTick } from './mail/watch';
import { APPLICATION_ALERT_INTERVAL_MS, runApplicationAlertsTick } from './applications/alerts';
import { PrismaApplicationReader } from './applications/reader';
import { anthropicModelClient } from './model/client';
import { HttpNotionClient } from './notion/http';
import { KNOWLEDGE_SYNC_INTERVAL_MS, runKnowledgeTicks } from './notion/sync';
import { runStructureRolesTick } from './structure/roles';
import { seedRegisterFromPeople, syncRegisterFromLinear } from './register/seed';
import { announcePatchNotes } from './patchNotesAnnounce';
import { loadRuntimeConfig } from './runtimeConfig';
import { purgeAnswerPages } from './pages/answerPages';
import { scheduleEvery } from './scheduler';
import { reminderOptions } from './reminders/app';
import { loadDepartments } from './reminders/departments';
import { loadStickers } from './stickers/config';
import { findRecipient } from './reminders/directory';
import { LinearUsers } from './reminders/dueReads';
import { snoozedForToday, unreachedNames } from './reminders/morningBrief';
import { withoutMainTasks } from './reminders/sharedTasks';
import { PrismaCaseStore } from './feedback/caseStore';
import { PrismaRecapStore } from './recaps/recapStore';
import { RECAP_TICK_MS } from './recaps/service';
import { loadFeedback } from './feedback/circles';
import { FEEDBACK_TICK_MS } from './feedback/delivery';
import { PrismaStore } from './store/prismaStore';
import { POSITIONS_REFRESH_MS } from './positions/live';
import { sendHtmlText, type LinkButton } from './htmlSend';
import { randomPick } from './text';

/** How often the daily reminder run checks whether it is due. */
const REMINDER_TICK_MS = 60 * 1000;
/** How often the boards, new-task notices and honk sweep run. */
const REMINDER_POLL_MS = 5 * 60 * 1000;
/** How often unanswered cards are expired and old actions deleted. */
const SWEEP_MS = 60 * 1000;
/** How often the memory purge checks whether today's run is still to do; its job-run row lets one tick a day run it. */
const MEMORY_PURGE_TICK_MS = 60 * 60 * 1000;
/** How often the register's Linear roster sync checks whether today's run is still to do or failed. */
const PEOPLE_LINEAR_TICK_MS = 60 * 60 * 1000;

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const { people, knowledge, memberKnowledge, register: files, mailboxes, applicationRoutes } = loadRuntimeConfig(env, process.env);
  const logger = createLogger(env.LOG_LEVEL);
  // A missing routes file turns application alerts off; a malformed one stops the start
  // (checked in loadRuntimeConfig, where every team lead must be an exec with the register).
  // A missing departments file turns the boards and the posts in the group off; a malformed one, or one that names a chat other than an exec group, stops the start.
  const execChats = files.groups.filter(({ kind }) => kind === 'exec').map(({ chatId }) => chatId);
  const departments = loadDepartments(env.GROUP_CHAT_ID, execChats);
  // The calendar needs all three settings; a missing one turns it off, a malformed one stops the start.
  const calendarConfig = loadCalendarConfig(env);

  // No query or parameter logging. Errors surface as exceptions and are
  // logged by class and code.
  const prisma = new PrismaClient({ log: [], errorFormat: 'minimal' });
  const store = new PrismaStore(prisma);
  const workspaces = env.linearWorkspaces.map((workspace) => ({
    label: workspace.label,
    client: new HttpLinearClient({ apiKey: workspace.apiKey, logger }),
  }));
  const linear = new WorkspaceLinearClient(workspaces);
  const workspaceClients = workspaces.map((workspace) => new WorkspaceLinearClient([workspace]));
  const linearUsers = new LinearUsers(workspaceClients, systemClock);
  const reminders = reminderOptions(env, files.owner, departments, workspaceClients);
  const github = env.GITHUB_TOKEN !== undefined && env.GITHUB_REPOS !== undefined
    ? new HttpGitHubClient({ token: env.GITHUB_TOKEN })
    : null;
  // One client per configured Notion workspace, DE first; empty keeps every Notion feature off.
  const notionSources = env.notionWorkspaces.map(({ workspace, token }) => ({ workspace, notion: new HttpNotionClient({ token }) }));
  const notion = notionSources.length > 0;
  const model = anthropicModelClient(env.ANTHROPIC_API_KEY);
  const knowledgeIndex = new KnowledgeIndex(notionSources.map((source) => source.workspace));
  const mailClientFor = (mailbox: Mailbox): MailClient =>
    new ImapMailClient({
      label: mailbox.label,
      host: mailbox.imap.host,
      port: mailbox.imap.port,
      user: mailbox.imap.user,
      pass: mailboxPassword(mailbox, process.env),
    });
  const briefRecipients = files.brief;
  // The app owns the one mail access rule. The brief is built after the app
  // exists, so it reads the same rule through this reference.
  let mailAccess: MailAccess | null = null;
  const mailAccessRef: Pick<MailAccess, 'mailboxesFor'> = {
    mailboxesFor: (askerId: number, chat: MailChat) =>
      mailAccess === null ? Promise.resolve([]) : mailAccess.mailboxesFor(askerId, chat),
  };
  // The calendar belongs to the app, which is built after the brief.
  let meetings: Meetings | null = null;
  const brief = createBriefBuilder({
    linear,
    today: async (telegramId, now) => (meetings === null ? undefined : meetingsToday(store, meetings, telegramId, now)),
    reader: async (telegramId) => findRecipient({ store, people, users: await linearUsers.read(), linear }, telegramId),
    github,
    repos: env.GITHUB_REPOS ?? [],
    health: createHealthChecker({ urls: env.HEALTH_URLS, files: env.HEALTH_FILES }),
    pick: randomPick,
    snoozed: (reader, now) => snoozedForToday({ store, linear }, reader, now),
    listed: (issues) => withoutMainTasks({ store, linear, doneStateName: env.DONE_STATE_NAME }, issues),
    ...(files.owner === undefined ? {} : { unreached: { owner: files.owner, names: (now: Date) => unreachedNames(store, people, now) } }),
    ...(mailboxes !== null ? { mail: { access: mailAccessRef, clientFor: mailClientFor } } : {}),
  });
  const ownerChat = alertRecipient(process.env, files.owner);
  // The idea inbox belongs to the access register's owner only; the alert recipient never receives it.
  const ideasOwner = files.owner ?? null;
  const feedbackConfig = loadFeedback();
  // A missing stickers file sends none; a malformed one stops the start.
  const stickers = loadStickers();
  // Set once the bot exists; nothing is heard before.
  let voiceOutage = (): Promise<void> => Promise.resolve();
  const told = (): void => void voiceOutage();
  const elevenLabs =
    env.ELEVENLABS_API_KEY === undefined
      ? undefined
      : reportingOutages(elevenLabsTranscriber(env.ELEVENLABS_API_KEY, { keyterms: buildKeyterms(people.all.map((person) => person.name)), logger }), told);
  // TinyASR reads up to two minutes (38 s for 120 s of speech, 60 s time limit); with no fallback behind it, longer ones are tried as before.
  const tinyAsr =
    env.SPEECH_ENGINE === 'tinyasr'
      ? tinyAsrTranscriber({ dir: speechDir(process.env), logger, ...(elevenLabs === undefined ? {} : { maxSeconds: 120 }) })
      : null;
  // With TinyASR, ElevenLabs reads what it cannot: another language, one over two minutes, or a recording it failed on.
  const heardBy = tinyAsr === null ? elevenLabs : withFallback(reportingOutages(tinyAsr, told), elevenLabs);
  const app = createApp({
    stickers,
    departments,
    briefHour: env.BRIEF_HOUR,
    linearUsers,
    doneStateName: env.DONE_STATE_NAME,
    ideasOwner,
    ...(feedbackConfig === null ? {} : { feedback: { config: feedbackConfig, openStore: (circles) => new PrismaCaseStore(prisma, circles, systemClock) } }),
    recaps: new PrismaRecapStore(prisma),
    token: env.BOT_TOKEN,
    store,
    logger,
    groupChatId: env.GROUP_CHAT_ID,
    people,
    knowledge,
    memberKnowledge,
    notion,
    ...(notion ? { knowledgeIndex, notionSources } : {}),
    model,
    linear,
    ...(env.code === null ? {} : { code: { source: new HttpCodeSource({ tokens: env.code.tokens }), repos: env.code.repos } }),
    defaultModel: env.MODEL_DEFAULT,
    strongModel: env.MODEL_STRONG,
    monthlyBudgetUsd: env.MONTHLY_BUDGET_USD,
    memberMonthlyBudgetUsd: env.MEMBER_MONTHLY_BUDGET_USD,
    webSearchDailyPerUser: env.WEB_SEARCH_DAILY_PER_USER,
    brief,
    register: files,
    ...(heardBy === undefined ? {} : { transcribe: heardBy }),
    ...(mailboxes !== null ? { mailboxes, mailClientFor } : {}),
    ...(reminders === null ? {} : { reminders }),
    ...(calendarConfig.on ? { calendar: { settings: calendarConfig.settings } } : {}),
    ...(env.RAIS_PAGES_ORIGIN === undefined
      ? {}
      : { pages: { origin: env.RAIS_PAGES_ORIGIN, ...(env.RAIS_WEBAPP_SHORTNAME === undefined ? {} : { shortName: env.RAIS_WEBAPP_SHORTNAME }) } }),
    detailsForm: env.RAIS_DETAILS !== 'off',
    askLeft: env.ASK_LEFT === 'on',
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
  meetings = app.meetings;

  process.on('unhandledRejection', (error) => logError(logger, error, 'unhandled_rejection'));
  process.on('uncaughtException', (error) => {
    logError(logger, error, 'uncaught_exception');
    process.exit(1);
  });

  const sendBriefTo = (recipientId: number, message: BriefMessage): Promise<void> =>
    sendBrief({ api: app.bot.api, logger }, recipientId, message);
  const briefTick = createBriefTick({
    store,
    clock: systemClock,
    logger,
    hour: env.BRIEF_HOUR,
    recipients: briefRecipients,
    build: (recipientId) => brief.build(recipientId),
    send: sendBriefTo,
    register: app.register,
    access: app.access,
  });
  // Each recipient's JobRun row is the once-a-day guarantee, so a tick at startup
  // only fills a missed brief and never repeats one.

  // The mail watch reads only when a mailbox map exists. Each slot is claimed
  // in the database, so two processes still send one summary per slot.
  const sendMail = (chatId: number, threadId: number | undefined, html: string, button?: LinkButton): Promise<void> =>
    sendHtmlText(app.bot.api, logger, chatId, threadId, html, button);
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
          linkTargets: app.linkTargets,
          hours: env.MAIL_WATCH_HOURS,
        });
  // Mailboxes with an alerts setting post their important mail every 15 minutes,
  // as HTML that the alerts module escapes itself. The cursor and a per-slot claim are the guard.
  const mailAlertsTick = (): Promise<boolean> =>
    mailboxes === null
      ? Promise.resolve(false)
      : runMailAlertsTick({
          mailboxes,
          store,
          model,
          defaultModel: env.MODEL_DEFAULT,
          spend: app.spend,
          clock: systemClock,
          logger,
          clientFor: mailClientFor,
          send: sendMail,
          linkTargets: app.linkTargets,
        });
  // The knowledge sync runs at most once per Berlin two-hour slot, claimed in the
  // database. Every Notion listing and every sync runs inside this tick, so
  // the scheduler's in-flight flag keeps them from overlapping. While no
  // listing is applied, a tick syncs an empty table at once and lists a
  // filled one, at any time.
  // Application alerts need both the Verify read connection and the routes file.
  const alertsOff =
    env.VERIFY_DATABASE_URL === undefined ? 'no_database_url' : applicationRoutes === null ? 'no_routes_file' : null;
  const applicationReader =
    alertsOff === null && env.VERIFY_DATABASE_URL !== undefined ? PrismaApplicationReader.connect(env.VERIFY_DATABASE_URL) : null;
  const sendAlert = (chatId: number, html: string, button?: LinkButton): Promise<void> => sendHtmlText(app.bot.api, logger, chatId, undefined, html, button);
  // The register may name an exec group topic that gets a copy of each new alert.
  const alertCopy =
    app.register.alerts === undefined
      ? null
      : { chatId: app.register.alerts.chatId, ...(app.register.alerts.topicId === undefined ? {} : { topicId: app.register.alerts.topicId }), send: sendMail };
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
  // The workspaces run one after the other inside this one tick, each with
  // its own claim key, so one failing workspace never blocks the other. The
  // Structure roles extraction runs right after, so a changed Structure page
  // is picked up in the same tick and every workspace runs once a day.
  const knowledgeTick = async (): Promise<boolean> => {
    if (!notion) return false;
    const ran = await runKnowledgeTicks({ store, clock: systemClock, logger, index: knowledgeIndex }, notionSources);
    await runStructureRolesTick({ store, model, spend: app.spend, clock: systemClock, logger }).catch(
      (error: unknown) => logError(logger, error, 'structure_roles_failed'),
    );
    return ran;
  };
  await prisma.$connect();
  // No job can still be running in this process, so every `running` claim
  // belongs to a crash and is deleted; `failed` and `finished` stay.
  await store.releaseInterruptedJobRuns();
  // Without the positions nobody knows whose rights have ended, so a failure here stops the start.
  await app.positions.load();
  if (notion) {
    // The index comes from the table; members see no page until the first
    // knowledge tick applies a listing (its own or its sync's).
    knowledgeIndex.load(await store.listKnowledgePages());
  }
  // The people register starts from config/people.json; a failure here must not keep the bot from starting.
  await seedRegisterFromPeople(store, people, systemClock(), logger).catch((error: unknown) => logError(logger, error, 'people_seed_failed'));
  // The rights of the files do not wait for their positions: a failure here is made up for at the next start.
  await app.positions.fill().catch((error: unknown) => logError(logger, error, 'positions_fill_failed'));
  // Before the first board or post: who holds which address says whose tasks a position moves.
  await app.places.refresh();
  // Nothing runs yet, so every action still marked running was cut off by the last stop.
  await app.recover();
  await app.bot.init();
  // The command menus run in the background: a hung Telegram request must not hold back polling or the timers.
  app.reminders?.syncProfile().catch((error: unknown) => logError(logger, error, 'command_sync_failed'));
  void app.syncMenus();
  // Patch notes go out in the background too; a failed send is logged, retried at the next start, and never holds back polling.
  if (ownerChat === null && (process.env.ALERT_TELEGRAM_ID?.trim() ?? '') !== '') {
    logger.warn({ event: 'alert_recipient_invalid' }, 'ALERT_TELEGRAM_ID is not a positive Telegram user id: patch notes are not sent');
  }
  if (ownerChat !== null) {
    voiceOutage = voiceOutageAlert({ store, clock: systemClock, logger, send: (html) => sendHtmlText(app.bot.api, logger, ownerChat, undefined, html) });
  }
  const announced = announcePatchNotes({
    store,
    logger,
    clock: systemClock,
    recipient: ownerChat,
    send: (html) => (ownerChat === null ? Promise.resolve() : sendHtmlText(app.bot.api, logger, ownerChat, undefined, html)),
  });

  // Timers start only after the startup work above, so no tick races recovery.
  // The heartbeat file tells the stop alert (a separate cron script) that the main loop still runs; a write failure is logged by the scheduler and never stops the bot.
  const beatFile = heartbeatPath(process.env);
  const stopHeartbeat = scheduleEvery(logger, 'heartbeat', HEARTBEAT_INTERVAL_MS, () => writeHeartbeat(beatFile), { runNow: true });
  const stopPositions = scheduleEvery(logger, 'positions', POSITIONS_REFRESH_MS, () => app.positionsTick());
  const stopSweep = scheduleEvery(logger, 'sweep', SWEEP_MS, () => app.sweep());
  const stopMemoryPurge = scheduleEvery(logger, 'memory_purge', MEMORY_PURGE_TICK_MS, () => app.memory.purge(), { runNow: true });
  const stopPeopleLinear = scheduleEvery(logger, 'people_linear', PEOPLE_LINEAR_TICK_MS, () => syncRegisterFromLinear({ store, linear, clock: systemClock, logger }), { runNow: true });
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
  const stopMailAlerts =
    mailboxes === null || !mailboxes.some((mailbox) => mailbox.alerts !== undefined)
      ? (): void => {}
      : scheduleEvery(logger, 'mail_alerts', MAIL_ALERTS_INTERVAL_MS, mailAlertsTick, { runNow: true });
  const stopKnowledge =
    !notion
      ? (): void => {}
      : scheduleEvery(logger, 'knowledge_sync', KNOWLEDGE_SYNC_INTERVAL_MS, knowledgeTick, { runNow: true });

  const stopApplications =
    applicationReader === null
      ? (): void => {}
      : scheduleEvery(logger, 'application_alerts', APPLICATION_ALERT_INTERVAL_MS, applicationTick, { runNow: true });
  // The daily reminder run ticks every minute (its first tick is the catch-up after a restart); the day's
  // job-run row guards it. Boards, new-task notices and the honk sweep run every five minutes.
  const stopReminders =
    app.reminders === null
      ? (): void => {}
      : scheduleEvery(logger, 'reminders', REMINDER_TICK_MS, () => app.reminders!.service.runIfDue(), { runNow: true });
  // Page retention runs whether or not the pages are served, so switching them off never keeps a page past its 30 days.
  const stopConversationSweep = scheduleEvery(logger, 'conversation_sweep', 60_000, () => app.memory.sweepDeleted(), { runNow: true });
  const stopPagesPurge = scheduleEvery(logger, 'answer_pages_purge', 3600000, () => purgeAnswerPages({ store, logger, clock: systemClock }), {
    runNow: true,
  });
  const stopChatReminders = scheduleEvery(logger, 'chat_reminders', CHAT_REMINDER_TICK_MS, () =>
    runChatReminderTick({ store, api: app.bot.api, logger, clock: systemClock, linkTargets: app.linkTargets }),
    { runNow: true },
  );
  const routines = routineRunner({ answer: { ...app.answerDeps, botUsername: () => (app.bot.isInited() ? app.bot.botInfo.username : undefined) }, delivery: app.delivery });
  const stopRoutineTicks = scheduleEvery(logger, 'routines', SCHEDULE_TICK_MS, () => routines.tick(), { runNow: true });
  const { feedback, recaps } = app;
  // No tick at the start: a word written while the bot was down must first be read, or a recap above it would be edited.
  const stopRecaps = recaps === null ? null : scheduleEvery(logger, 'app_recaps', RECAP_TICK_MS, () => recaps.tick());
  const stopFeedback = feedback === null ? null : scheduleEvery(logger, 'feedback', FEEDBACK_TICK_MS, () => feedback.tick(), { runNow: true });
  const stopInvites = scheduleEvery(logger, 'position_invites', 60_000, () => app.invites.tick(), { runNow: true });
  const stopLeaving = scheduleEvery(logger, 'departures', 60_000, () => app.leaving.tick(), { runNow: true });
  const stopLeavingCards = scheduleEvery(logger, 'departure_cards', 60_000, () => app.leavingDesk.tick(), { runNow: true });
  const { groupLeavings } = app;
  const stopGroupLeavings = groupLeavings === null ? null : scheduleEvery(logger, 'group_leavings', 60_000, () => groupLeavings.tick(), { runNow: true });
  const stopPositionNotices = scheduleEvery(logger, 'position_notices', 60_000, () => app.positionService.tick(), { runNow: true });
  const nudges = app.reminders?.nudges ?? null;
  const stopNudges = nudges === null ? (): void => {} : scheduleEvery(logger, 'nudges', 60_000, () => nudges.tick(), { runNow: true });
  const stopQuestions = scheduleEvery(logger, 'questions', 60_000, () => app.questions.tick(), { runNow: true });
  const stopIdeasDigest =
    ideasOwner === null
      ? (): void => {}
      : scheduleEvery(logger, 'ideas_digest', IDEAS_DIGEST_INTERVAL_MS, () => runIdeasDigestTick({ store, api: app.bot.api, logger, clock: systemClock, ownerId: ideasOwner }), { runNow: true });
  const stopPoll =
    app.reminders === null
      ? (): void => {}
      : scheduleEvery(logger, 'reminder_poll', REMINDER_POLL_MS, () => app.reminders!.poll(), { runNow: true });
  if (app.register.on) {
    logger.info(
      { event: 'access_register_on', groups: app.register.groups.length, exec: app.register.exec.length, members: app.register.members !== null },
      'access register on',
    );
  } else {
    logger.info({ event: 'access_register_off' }, 'access register off: people.json and Superheroes only');
  }
  if (app.reminders === null) logger.info({ event: 'reminders_off' }, 'reminders off: REMINDERS_MODE');
  // The web server serves the home page (built in memory from site/), the privacy notice and the Google sign-in; it runs only with the calendar on.
  const pagesOn = env.RAIS_PAGES_ORIGIN !== undefined;
  const served = (calendarConfig.on && app.calendar !== null) || (pagesOn && env.RAIS_HTTP_PORT !== 0);
  // A port that cannot be bound leaves the web routes down, never the bot.
  const port = calendarConfig.on ? calendarConfig.settings.port : env.RAIS_HTTP_PORT;
  const web: WebServer | null = await app.details.servedBy(
    served
      ? () =>
          startWebServer({
            port,
            logger,
            calendar: calendarConfig.on ? app.calendar : null,
            ...(pagesOn
              ? {
                  pages: { store, access: app.access, reads: app.answerDeps.memory, ...(app.answerDeps.memberPage === undefined ? {} : { memberPage: app.answerDeps.memberPage }), botToken: env.BOT_TOKEN },
                  chat: { answer: { ...app.answerDeps, briefHour: env.BRIEF_HOUR, botUsername: () => app.bot.botInfo.username }, delivery: app.delivery, botToken: env.BOT_TOKEN, ...(app.feedback === null ? {} : { feedback: app.feedback.desk }) },
                }
              : {}),
          })
      : null,
  );
  if (web !== null) {
    if (calendarConfig.on && app.calendar !== null) logger.info({ event: 'calendar_on', port: web.port }, 'calendar on');
    if (pagesOn) logger.info({ event: 'answer_pages_on', port: web.port }, 'answer pages on');
  }
  if (!(calendarConfig.on && app.calendar !== null)) {
    logger.info({ event: 'calendar_off', reason: calendarConfig.on ? 'not_wired' : calendarConfig.reason }, 'calendar off');
  }
  if (alertsOff !== null) logger.info({ event: 'application_alerts_off', reason: alertsOff }, 'application alerts off');
  else logger.info({ event: 'application_alerts_on', routes: applicationRoutes?.length ?? 0 }, 'application alerts on');

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    stopHeartbeat();
    tinyAsr?.stop();
    stopSweep();
    stopMemoryPurge();
    stopPeopleLinear();
    stopBrief();
    stopKnowledge();
    stopMail();
    stopMailAlerts();
    stopApplications();
    stopReminders();
    stopPoll();
    stopChatReminders();
    stopRoutineTicks();
    stopFeedback?.();
    stopRecaps?.();
    stopIdeasDigest();
    stopPositions();
    stopInvites();
    stopLeaving();
    stopLeavingCards();
    stopGroupLeavings?.();
    stopPositionNotices();
    stopQuestions();
    stopNudges();
    stopConversationSweep();
    stopPagesPurge();
    void web?.close().catch((error: unknown) => logError(logger, error, 'http_close_failed'));
    // A patch note in flight gets a short bound to record its send before the store closes.
    const announceSettled = Promise.race([announced, new Promise<void>((resolve) => setTimeout(resolve, 5000))]);
    void Promise.all([app.shutdown().catch((error: unknown) => logError(logger, error, 'shutdown_failed')), announceSettled, routines.stop()])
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
      notion,
      notionWorkspaces: notionSources.map((source) => source.workspace),
      mailboxes: mailboxes?.length ?? 0,
    },
    'config files loaded',
  );
  await app.bot.start({
    // message: questions and membership presence; callback_query: card buttons;
    // my_chat_member: the bot learns it was added to another chat, and leaves;
    // poll and poll_answer: the counts and votes of the polls it created;
    // chat_member: joins and leaves of the known groups (the door's own chat
    // needs administrator rights for them).
    allowed_updates: [...allowedUpdates()],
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
