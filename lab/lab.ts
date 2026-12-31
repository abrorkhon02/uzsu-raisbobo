import { randomBytes } from 'node:crypto';
import { allowedUpdates, createApp } from '../src/app';
import { STRONG_MODEL } from '../src/config';
import { createBriefBuilder } from '../src/brief/build';
import { CHAT_REMINDER_TICK_MS, runChatReminderTick } from '../src/chatReminders';
import { systemClock } from '../src/clock';
import { syncPrivateMenus } from '../src/commandMenu';
import { createHealthChecker } from '../src/health/checks';
import { KnowledgeIndex } from '../src/knowledge/index';
import { logError, type Logger } from '../src/logger';
import type { Mailbox } from '../src/mail/config';
import type { ModelClient } from '../src/model/client';
import { buildKeyterms, elevenLabsTranscriber, type Transcriber } from '../src/model/transcribe';
import { syncKnowledge } from '../src/notion/sync';
import { parseDepartments } from '../src/reminders/departments';
import { findRecipient } from '../src/reminders/directory';
import { scheduleEvery } from '../src/scheduler';
import { PrismaStore } from '../src/store/prismaStore';
import type { Store } from '../src/store/types';
import { runStructureRolesTick } from '../src/structure/roles';
import { randomPick } from '../src/text';
import { startWebServer } from '../src/web/server';
import { FakeGoogle, testSettings } from '../tests/helpers/fakeGoogle';
import { dayBook, limitedModel, limitedTranscriber } from './budget';
import { claimDatabase } from './database';
import { startFront } from './front';
import { labModelClient } from './model';
import { allowLocalPort, networkGuarded } from './network';
import { startLabPage } from './page';
import { scriptedModel, scriptedTranscriber } from './scripted';
import { LabRefused, type LabSettings } from './settings';
import { LabTelegram } from './telegram';
import { CHATS, lab, LAB_ALLOWLIST, LAB_GROUPS, LAB_PEOPLE, labRegister } from './world/people';
import { seedWorld } from './world/seed';
import { LAB_REPOS, labCode, labGitHub, labMail, LabNotion } from './world/services';
import { labLinear } from './world/tasks';

const LAB_BOT = { id: 910000, name: 'Rais Lab', username: 'rais_lab_bot' };
const RECORDINGS_PER_DAY = 20;
const SWEEP_MS = 60_000;
/** The real bot reads Notion every two hours; a tester who changed a page looks for it right away. */
const KNOWLEDGE_MS = 60_000;

export interface Lab {
  /** The front page. */
  address: string;
  /** The stand-in for Telegram: what people do there and what the bot sent. */
  telegram: LabTelegram;
  stop: () => Promise<void>;
}

interface ClaimedStore {
  /** Empties the store and hands it out. Only once nothing can refuse the start any more. */
  open: () => Promise<Store>;
  close: () => Promise<void>;
}

/** What a test puts in place of the two parts that leave the process. */
export interface LabParts {
  /** The model below the spending limit; used when the settings hold a model key. */
  inner?: ModelClient;
  /** Takes the store for this run, or refuses; nothing in it is changed before `open`. */
  claimStore?: () => Promise<ClaimedStore>;
}

async function claimLabStore(databaseUrl: string): Promise<ClaimedStore> {
  const database = await claimDatabase(databaseUrl);
  return { open: async () => new PrismaStore(await database.empty()), close: database.release };
}

/** The real app and web server around the invented world. The process has to run under lab/preload.cjs. */
export async function startLab(settings: LabSettings, logger: Logger, parts: LabParts = {}): Promise<Lab> {
  if (!networkGuarded()) throw new LabRefused('the network guard is not in place; start with npm run lab');
  const now = new Date();
  // Invented at every start, and good for the lab's own Telegram only.
  const token = `910000:${randomBytes(24).toString('base64url')}`;
  // Everything that can refuse the start comes first: the database of another lab or of somebody else, a spend file that
  // cannot be read, a port that is taken. The database is emptied only after all of it.
  const claimed = await (parts.claimStore ?? (() => claimLabStore(settings.databaseUrl)))();
  const book = dayBook(settings.spendFile, { fresh: settings.freshBudget });
  const paid = settings.anthropicKey === null ? null : limitedModel(parts.inner ?? labModelClient(settings.anthropicKey), { limitUsd: settings.limitUsd, book });
  const model: ModelClient = paid ?? scriptedModel;
  const transcriber: Transcriber =
    settings.speechKey === null ? scriptedTranscriber : elevenLabsTranscriber(settings.speechKey, { keyterms: buildKeyterms(LAB_PEOPLE.map((person) => person.name)), logger });

  const telegram = new LabTelegram({ token, bot: LAB_BOT, accounts: LAB_PEOPLE, groups: LAB_GROUPS });
  const telegramPort = await telegram.listen(settings.telegramPort);
  const appHost = `127.0.0.1:${settings.appPort}`;
  // The pages take their ports now and answer once the world is ready.
  let serveApp!: (port: number) => void;
  const ready = new Promise<number>((resolve) => (serveApp = resolve));
  const page = await startLabPage({
    port: settings.labPort,
    appAddress: `http://${appHost}`,
    token,
    telegram,
    // A scripted run books invented usage; it costs nothing.
    cost: () => Promise.resolve({ spentUsd: paid === null ? 0 : paid.spentMicroUsd() / 1_000_000, limitUsd: settings.limitUsd, scripted: settings.scripted }),
    ready,
  });
  const front = await startFront({ port: settings.appPort, appPort: ready, labAddress: `http://127.0.0.1:${page.port}` });
  const store = await claimed.open();

  const linear = labLinear(now);
  const google = new FakeGoogle();
  const notionSources = (['DE', 'UK'] as const).map((workspace) => ({ workspace, notion: new LabNotion(workspace, now) }));
  const knowledgeIndex = new KnowledgeIndex(notionSources.map((source) => source.workspace));
  const mail = labMail(now);
  const calendar = testSettings({ port: settings.appPort, key: randomBytes(32), publicOrigin: `http://${appHost}`, adminTelegramId: lab('anora').id, accountEmail: 'rais@lab.example' });
  await seedWorld({ store, telegram, linear, google, calendar, logger, now });

  const register = labRegister();
  const mailboxes: Mailbox[] = [
    { label: 'INFO', address: 'info@lab.example', imap: { host: 'mail.lab.example', port: 993, user: 'info@lab.example', passwordEnv: 'MAIL_PASSWORD_INFO' }, readers: [lab('anora').id, lab('jahon').id], confidential: true },
  ];
  const brief = createBriefBuilder({
    linear,
    reader: async (id) => findRecipient({ store, people: LAB_ALLOWLIST, users: await linear.listUsers(), linear }, id),
    github: labGitHub(now),
    repos: [...LAB_REPOS],
    health: createHealthChecker({ urls: [], files: [] }),
    pick: randomPick,
    mail: { access: { mailboxesFor: (askerId, chat) => app.mailAccess!.mailboxesFor(askerId, chat) }, clientFor: () => mail },
  });
  const app = createApp({
    ideasOwner: lab('anora').id,
    token,
    apiRoot: `http://127.0.0.1:${telegramPort}`,
    store,
    logger,
    groupChatId: CHATS.leadership,
    people: LAB_ALLOWLIST,
    knowledge: null,
    memberKnowledge: null,
    notion: true,
    knowledgeIndex,
    notionSources,
    model,
    // The execs of the real bot are answered by this one; everybody else gets the cheap one in both.
    defaultModel: STRONG_MODEL,
    linear,
    doneStateName: 'In Review',
    code: { source: labCode(now), repos: [...LAB_REPOS] },
    brief,
    register,
    transcribe: limitedTranscriber(transcriber, RECORDINGS_PER_DAY, book),
    fetchFile: telegram.fetchFile,
    mailboxes,
    mailClientFor: () => mail,
    reminders: {
      mode: 'all',
      workspaces: [linear],
      departments: parseDepartments({
        chatId: CHATS.leadership,
        departments: [
          { key: 'operations', name: 'Operations', emoji: '🛠', topicId: 2, members: [lab('bahrom').email, lab('anora').email] },
          { key: 'it', name: 'IT', emoji: '💻', topicId: 3, members: [lab('jahon').email, lab('sardor').email] },
        ],
      }),
      doneStateName: 'In Review',
      reminderHour: 9,
    },
    calendar: { settings: calendar, fetch: google.fetch },
    pages: { origin: appHost, shortName: 'app' },
  });

  await store.releaseInterruptedJobRuns();
  const readNotion = async (): Promise<void> => {
    for (const { workspace, notion } of notionSources) await syncKnowledge({ workspace, notion, store, clock: systemClock, logger, index: knowledgeIndex });
    knowledgeIndex.load(await store.listKnowledgePages());
  };
  await readNotion();
  await app.recover();
  await app.bot.init();
  void app.reminders?.syncProfile().catch((error: unknown) => logError(logger, error, 'command_sync_failed'));
  void syncPrivateMenus(app.bot.api, logger, { exec: register.exec, brief: register.brief, reminders: true, ideasOwner: lab('anora').id, calendarAdmin: calendar.adminTelegramId }).catch((error: unknown) => logError(logger, error, 'command_sync_failed'));

  const web = await app.details.servedBy(() =>
    startWebServer({
      port: 0,
      logger,
      calendar: app.calendar,
      pages: { store, access: app.access, reads: app.answerDeps.memory, ...(app.answerDeps.memberPage === undefined ? {} : { memberPage: app.answerDeps.memberPage }), botToken: token },
      chat: { answer: { ...app.answerDeps, botUsername: () => app.bot.botInfo.username }, delivery: app.delivery, botToken: token },
    }),
  );
  if (web === null) throw new LabRefused('the app has no server');
  allowLocalPort(web.port);
  const timers = [
    scheduleEvery(logger, 'sweep', SWEEP_MS, () => app.sweep(), { runNow: true }),
    scheduleEvery(logger, 'knowledge_sync', KNOWLEDGE_MS, readNotion),
    scheduleEvery(logger, 'reminders', 60_000, () => app.reminders!.service.runIfDue(), { runNow: true }),
    scheduleEvery(logger, 'reminder_poll', 300_000, () => app.reminders!.poll(), { runNow: true }),
    scheduleEvery(logger, 'chat_reminders', CHAT_REMINDER_TICK_MS, () => runChatReminderTick({ store, api: app.bot.api, logger, clock: systemClock, linkTargets: app.linkTargets }), { runNow: true }),
  ];
  const roles = runStructureRolesTick({ store, model, spend: app.spend, clock: systemClock, logger });
  const polling = app.bot.start({ allowed_updates: [...allowedUpdates()] });
  // A failed poll ends the lab instead of leaving it up without its bot.
  polling.catch((error: unknown) => {
    logError(logger, error, 'polling_failed');
    process.exit(1);
  });
  serveApp(web.port);

  return {
    address: `http://127.0.0.1:${page.port}`,
    telegram,
    stop: async () => {
      for (const stop of timers) stop();
      await Promise.all([page.close(), front.close()]);
      await web.close();
      await app.shutdown();
      await Promise.allSettled([polling, roles]);
      await telegram.close();
      await claimed.close();
    },
  };
}
