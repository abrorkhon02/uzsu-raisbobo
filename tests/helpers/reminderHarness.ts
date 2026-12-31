import { Writable } from 'node:stream';
import { BotError, HttpError } from 'grammy';
import type { Update } from 'grammy/types';
import { expect } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createApp, type App, type DoorOptions } from '../../src/app';
import type { BotContext } from '../../src/bot/context';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { createLogger, type Logger } from '../../src/logger';
import { parsePeople } from '../../src/people';
import type { PersonRecord } from '../../src/reminders/types';
import { parseDepartments } from '../../src/reminders/departments';
import { startedKey, type ReminderMode } from '../../src/reminders/reminders';
import type { StickerConfig } from '../../src/stickers/config';
import { PrismaStore } from '../../src/store/prismaStore';
import type { LinearAccount } from '../../src/linear/types';
import type { Store } from '../../src/store/types';
import { testPrisma, truncateAll, usingPrisma } from './harness';
import { MemoryStore } from './memoryStore';
import { FakeLinear, makeIssue, STATES, TEAMS } from './reminderLinear';
import { ScriptedModel } from './fakeModel';
import { BOT_INFO, callback, groupText as plainGroupText, TelegramStub, TEST_TOKEN, type ShownMessage, user } from './telegram';
import type { User } from 'grammy/types';

export { makeIssue, STATES, TEAMS, testPrisma, usingPrisma };

/** Wednesday 28 October 2026, 09:00 in Berlin (CET, UTC+1: daylight saving ended on 25 October). */
export const NINE_BERLIN = new Date('2026-10-28T08:00:00.000Z');

/** The Telegram accounts of the tests. */
export const TG = {
  amina: user(7001, 'Amina', 'aminak'),
  bek: user(7002, 'Bek', 'bekzod_n'),
  dilnoza: user(7003, 'Dilnoza', 'dilnoza_s'),
  stranger: user(7999, 'Stranger', 'some_stranger'),
  noUsername: user(7998, 'Hidden'),
};

export const LINEAR_IDS = { amina: 'lu-amina', bek: 'lu-bek', dilnoza: 'lu-dilnoza' };

/** The label of the one Linear workspace of the tests; the composite client prefixes every id with it. */
export const WORKSPACE = 'MAIN';
/** The id the bot (and the buttons) use for an issue the fake knows as `id`. */
export const qid = (id: string): string => `${WORKSPACE}:${id}`;

export const PEOPLE_CONFIG = [
  { name: 'Amina Karimova', telegramId: TG.amina.id, telegramUsername: 'AminaK', linearEmail: 'Amina.Karimova@example.org' },
  { name: 'Bekzod Nurov', telegramId: TG.bek.id, telegramUsername: 'bekzod_n', linearEmail: 'bekzod@example.org' },
  { name: 'Dilnoza Saidova', telegramId: TG.dilnoza.id, telegramUsername: 'dilnoza_s', linearEmail: 'dilnoza@example.org' },
];

/** The Superheroes group of the tests: the Operations topic holds Amina and Bek, Finance holds Dilnoza. */
export const GROUP = { chatId: -1001000000300, opsTopic: 11, financeTopic: 12 };

export const DEPARTMENTS_CONFIG = {
  chatId: GROUP.chatId,
  workspace: WORKSPACE,
  departments: [
    {
      key: 'ops',
      name: 'Operations',
      emoji: '🛠',
      topicId: GROUP.opsTopic,
      members: ['amina.karimova@example.org', 'bekzod@example.org'],
    },
    { key: 'finance', name: 'Finance', emoji: '💶', topicId: GROUP.financeTopic, members: ['dilnoza@example.org'] },
  ],
};

/** Stubs made so far; each one numbers its messages from its own range. */
let stubs = 0;

async function makeStore(): Promise<Store> {
  if (!usingPrisma()) return new MemoryStore();
  const prisma = testPrisma();
  await truncateAll(prisma);
  return new PrismaStore(prisma);
}

/** What the reminder tests call on the app, gathered under the names they use. */
export interface ReminderApp {
  bot: App['bot'];
  reminders: NonNullable<App['reminders']>['service'];
  boards: NonNullable<App['reminders']>['boards'];
  newTasks: NonNullable<App['reminders']>['newTasks'];
  honks: NonNullable<App['reminders']>['honks'];
  poll: () => Promise<void>;
  syncCommands: () => Promise<boolean>;
  syncProfile: () => Promise<void>;
  shutdown: () => Promise<void>;
}

export interface Harness {
  app: ReminderApp;
  /** The whole RaisBobo app, for tests of how the features sit beside the question path. */
  full: App;
  tg: TelegramStub;
  /** The scripted model behind RaisBobo's own question path. */
  model: ScriptedModel;
  store: Store;
  linear: FakeLinear;
  logs: string[];
  logger: Logger;
  now: { value: Date };
  /** Every 429 wait the app asked for, in ms (tests never actually wait). */
  sleeps: number[];
  send(update: Update): Promise<void>;
}

export interface HarnessOptions {
  /** `all` when left out. */
  mode?: ReminderMode;
  /** The only recipient in owner mode. */
  owner?: number;
  /** The people who started the bot in private; by default nobody has until they write to it, so messages go to the group. */
  started?: readonly { id: number }[];
  /** No start in this mode was recorded yet, as on the day the feature is switched on. */
  firstStart?: boolean;
  /** Reuse a store as it is, as after a restart; otherwise a fresh, empty one. */
  store?: Store;
  /** Reuse the Linear fake of an earlier harness. */
  linear?: FakeLinear;
  now?: Date;
  doneStateName?: string;
  reminderHour?: number;
  people?: unknown;
  /** The department group; DEPARTMENTS_CONFIG when left out. */
  departments?: unknown;
  /** Turns the door of a member chat on next to the reminder features. */
  door?: DoorOptions;
  /** Extra Linear workspaces, by label, next to MAIN. */
  workspaces?: Record<string, FakeLinear>;
  /** The access register; absent means the fallback without config/access.json. */
  register?: AccessRegister;
  /** Turns the answer pages on, and with them the details form: nobody submitted it yet. */
  pages?: { origin: string; shortName: string };
  /** The sticker pack of the bot; no sticker is sent without it. */
  stickers?: StickerConfig;
}

/** The Linear workspace of the tests: three users, with the emails of PEOPLE_CONFIG. */
export function seedLinear(linear: FakeLinear): FakeLinear {
  linear.addUser({ id: LINEAR_IDS.amina, name: 'Amina Karimova', email: 'amina.karimova@example.org' });
  linear.addUser({ id: LINEAR_IDS.bek, name: 'Bekzod Nurov', email: 'bekzod@example.org' });
  linear.addUser({ id: LINEAR_IDS.dilnoza, name: 'Dilnoza Saidova', email: 'dilnoza@example.org' });
  return linear;
}

/** RaisBobo on the offline Telegram stub and the fake Linear, with the reminder features on. */
export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const logs: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  const logger = createLogger('trace', sink);
  const store = options.store ?? (await makeStore());
  const linear = options.linear ?? seedLinear(new FakeLinear());
  const now = { value: options.now ?? NINE_BERLIN };
  linear.clock = () => now.value;
  const tg = new TelegramStub();
  tg.allowHtml = true;
  tg.startMessageIdsAt(5000 + 1000 * (stubs += 1));
  const sleeps: number[] = [];
  const departments = parseDepartments(options.departments ?? DEPARTMENTS_CONFIG);
  const entries = [
    { label: WORKSPACE, client: linear },
    ...Object.entries(options.workspaces ?? {}).map(([label, fake]) => ({ label, client: fake })),
  ];
  const client = new WorkspaceLinearClient(entries, { now: () => now.value.getTime() });
  const mode = options.mode ?? 'all';
  if (options.firstStart !== true) await store.finishJobRuns([startedKey(mode)], now.value);
  for (const { id } of Object.values(TG)) if (!options.started?.some((who) => who.id === id)) tg.notStarted.add(id);
  const model = new ScriptedModel();
  tg.setStatus(departments.groups[0]!.chatId, TG.amina.id, 'member');
  tg.setStatus(departments.groups[0]!.chatId, TG.bek.id, 'administrator');
  if (options.door) tg.setStatus(options.door.memberChatId, TG.bek.id, 'administrator');
  const full = createApp({
    token: TEST_TOKEN,
    store,
    logger,
    groupChatId: departments.groups[0]!.chatId,
    people: parsePeople(JSON.stringify(options.people ?? PEOPLE_CONFIG)),
    knowledge: null,
    model,
    linear: client,
    doneStateName: options.doneStateName ?? 'In Review',
    clock: () => now.value,
    botInfo: BOT_INFO,
    // As main.ts does: the positions are read in from the same file.
    departments,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    transport: tg.transformer,
    pick: (variants) => variants[0]!,
    reminders: {
      mode,
      ...(options.owner === undefined ? {} : { owner: options.owner }),
      workspaces: entries.map((entry) => new WorkspaceLinearClient([entry], { now: () => now.value.getTime() })),
      departments,
      doneStateName: options.doneStateName ?? 'In Review',
      reminderHour: options.reminderHour ?? 9,
    },
    ...(options.door ? { door: options.door } : {}),
    ...(options.register ? { register: options.register } : {}),
    ...(options.pages ? { pages: options.pages } : {}),
    ...(options.stickers ? { stickers: options.stickers } : {}),
  });
  const reminders = full.reminders!;
  const app: ReminderApp = {
    bot: full.bot,
    reminders: reminders.service,
    boards: reminders.boards,
    newTasks: reminders.newTasks,
    honks: reminders.honks,
    poll: reminders.poll,
    syncCommands: reminders.syncCommands,
    syncProfile: reminders.syncProfile,
    shutdown: full.shutdown,
  };
  // bot.handleUpdate rethrows middleware errors; the polling loop of
  // bot.start() hands them to the installed error handler instead. The
  // harness does the same, so tests exercise the production handler.
  const send = async (update: Update): Promise<void> => {
    if (update.message?.chat.type === 'private') tg.notStarted.delete(update.message.chat.id);
    try {
      await full.bot.handleUpdate(update);
    } catch (error) {
      if (error instanceof BotError) await full.bot.errorHandler(error as BotError<BotContext>);
      else throw error;
    }
    await full.idle();
    // Every message the bot sent must parse as Telegram HTML, carry a
    // well-formed keyboard and keep callback data within 64 bytes.
    expect(tg.payloadErrors).toEqual([]);
  };
  return { app, full, tg, model, store, linear, logs, logger, now, sleeps, send };
}

/** Presses the button with the given callback data on a message, wherever the message is shown (private chat or group). */
export async function press(h: Harness, who: (typeof TG)[keyof typeof TG], message: ShownMessage, data: string): Promise<void> {
  await h.send(callback(who, message.chatId, data, message.messageId, message.threadId));
}

/** The stored state of a person of PEOPLE_CONFIG, found by their Telegram account. */
export async function personOf(h: { store: Store }, who: { id: number }): Promise<PersonRecord> {
  const entry = PEOPLE_CONFIG.find((p) => p.telegramId === who.id);
  if (!entry) throw new Error('not a person of PEOPLE_CONFIG');
  return h.store.ensurePerson(entry.linearEmail);
}

/** Someone of the register alone, linked to the Linear account `linearId`, who wrote the address of the entry themselves. */
export async function registerOwnWord(h: Pick<Harness, 'store' | 'now'>, who: { id: number }, name: string, email: string, linearId: string): Promise<void> {
  const entry = (await h.store.insertRegisterPerson({ name, telegramId: who.id, email, linearId, country: 'DE', source: 'card', now: h.now.value }))!;
  if (h.store instanceof MemoryStore) h.store.register.set(entry.id, { ...entry, emailBy: who.id });
  else await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { emailBy: BigInt(who.id) } });
}

/** A suspended Linear account with this address, as Linear answers for it by its id. */
export const suspended = (id: string, email: string): LinearAccount => ({ id, name: 'Someone', email, active: false, invited: false, inviteOpen: false, app: false, memberships: [] });

/** The status of a job-run row (`running`, `failed` or `finished`); null when there is none. */
export async function jobStatus(h: { store: Store }, key: string): Promise<string | null> {
  if (h.store instanceof MemoryStore) return h.store.jobRuns.get(key)?.status ?? null;
  return (await testPrisma().jobRun.findUnique({ where: { key } }))?.status ?? null;
}

/** A text in the Superheroes group, in a topic when `threadId` is given. */
export function groupText(from: User, chatId: number, text: string, threadId?: number): Update {
  return plainGroupText(from, chatId, text, threadId ? { message_thread_id: threadId, is_topic_message: true } : {});
}

/** A button press in a private chat, on the bot message `onMessage`. */
export function privateCallback(from: User, data: string, onMessage: number): Update {
  return callback(from, from.id, data, onMessage);
}

/** The next message to `chatId` arrives, and the answer is lost: the connection resets, or Telegram answers 502. */
export function loseNextAnswer(h: Harness, chatId: number, failure: 'reset' | 'gateway'): void {
  let armed = true;
  h.app.bot.api.config.use(async (prev, method, payload, signal) => {
    const answer = await prev(method, payload, signal);
    if (!armed || method !== 'sendMessage' || (payload as { chat_id?: unknown }).chat_id !== chatId || !answer.ok) return answer;
    armed = false;
    if (failure === 'gateway') return { ok: false, error_code: 502, description: 'Bad Gateway' } as never;
    throw new HttpError('Network request failed', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
  });
}
