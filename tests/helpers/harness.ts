import type { StickerConfig } from '../../src/stickers/config';
import { Writable } from 'node:stream';
import type { FeedbackOptions } from '../../src/feedback/service';
import { PrismaClient } from '@prisma/client';
import { BotError } from 'grammy';
import type { Update } from 'grammy/types';
import { expect } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { createApp, type App, type CalendarOptions, type DoorOptions } from '../../src/app';
import type { BriefProvider } from '../../src/brief/types';
import type { BotContext } from '../../src/bot/context';
import type { KnowledgeIndex } from '../../src/knowledge/index';
import type { KnowledgeSource } from '../../src/notion/sync';
import type { LinearClient } from '../../src/linear/types';
import type { CodeSource } from '../../src/github/code';
import { createLogger, type Logger } from '../../src/logger';
import type { DepartmentsConfig } from '../../src/reminders/departments';
import type { Mailbox } from '../../src/mail/config';
import type { MailClient } from '../../src/mail/types';
import type { Transcriber } from '../../src/model/transcribe';
import { People, type Person } from '../../src/people';
import type { PrismaRecapStore } from '../../src/recaps/recapStore';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ActionLogEntry, Store } from '../../src/store/types';
import type { Pick } from '../../src/text';
import { FakeLinear } from './fakeLinear';
import { MemoryStore } from './memoryStore';
import { ScriptedModel } from './fakeModel';
import { BOT_INFO, TelegramStub, type TelegramWorld, TEST_TOKEN, callback, user, type ShownMessage } from './telegram';

/** Sunday 8 November 2026, 13:00 in Berlin (CET, UTC+1). */
export const START_TIME = new Date('2026-11-08T12:00:00.000Z');

export const HOUR = 60 * 60 * 1000;
export const MINUTE = 60 * 1000;

/** The Superheroes group of the tests. */
export const GROUP_ID = -1001000000777;

/** The member chat of the door tests. */
export const MEMBER_GROUP_ID = -1001000000300;

/** The Telegram accounts of the tests. */
export const TG = {
  amina: user(7001, 'Amina', 'aminak'),
  bek: user(7002, 'Bek', 'bekzod_n'),
  /** Listed in people.json but no longer in the group. */
  dilnoza: user(7003, 'Dilnoza', 'dilnoza_s'),
  /** In the group but not in people.json. */
  member: user(8001, 'Member', 'plain_member'),
  stranger: user(9999, 'Stranger', 'some_stranger'),
  /** Door tests: no username, mentioned by a tg://user link. */
  hidden: user(7998, 'Hidden'),
  /** Door tests: a user id above 32 bits, as Telegram issues them. */
  bigId: user(5_123_456_789, 'Big', 'big_id_user'),
  /** Door tests: an administrator of the member chat. */
  admin: user(9001, 'Admin', 'group_admin'),
};

export const PEOPLE = new People([
  { name: 'Amina', telegramId: TG.amina.id, telegramUsername: 'aminak', linearEmail: 'amina@uzsu.example' },
  { name: 'Bek', telegramId: TG.bek.id, linearEmail: 'bek@uzsu.example' },
  { name: 'Dilnoza', telegramId: TG.dilnoza.id, linearEmail: 'dilnoza@uzsu.example' },
]);

let sharedPrisma: PrismaClient | null = null;

export function usingPrisma(): boolean {
  return process.env.TEST_STORE === 'prisma';
}

export function testPrisma(): PrismaClient {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is required for database tests');
  // Tests hold up to ten calls at a lock at once. Without a number the pool follows the processors of the machine, and
  // on a small one the calls wait for a connection instead.
  const address = new URL(url);
  address.searchParams.set('connection_limit', '15');
  sharedPrisma ??= new PrismaClient({ datasourceUrl: address.toString(), log: [] });
  return sharedPrisma;
}

const TABLES = ['pending_actions', 'action_log', 'usage_records', 'member_daily_usage', 'web_search_daily_usage', 'job_runs', 'knowledge_pages', 'mail_cursors', 'application_cursors', 'application_alert_deliveries', 'reminder_people', 'sent_reminders', 'issue_mutes', 'seen_issues', 'snoozes', 'honks', 'pings', 'department_boards', 'members', 'scheduled_deletions', 'chat_messages', 'saved_facts', 'register_people', 'member_details', 'polls', 'poll_answers', 'chat_reminders', 'group_memberships', 'structure_roles', 'forum_topics', 'status_asks', 'calendar_links', 'calendar_link_requests', 'calendar_meetings', 'ideas', 'idea_proposal_daily_usage', 'dev_messages', 'answer_pages', 'answer_page_tombstones', 'chat_id_counters', 'conversation_memory', 'conversations', 'memory_notes', 'memory_changes', 'memory_settings', 'skills', 'skill_schedules', 'routines', 'feedback_cases', 'feedback_senders', 'feedback_events', 'feedback_copies', 'feedback_notices', 'app_recaps', 'shared_tasks', 'questions', 'question_people', 'positions', 'position_requests', 'position_notices', 'position_invites', 'person_pictures', 'task_nudges', 'sticker_offs', 'sticker_sends', 'sticker_finishes', 'departures', 'group_leavings'];

/**
 * Empties every table. Only ever pointed at the throwaway test database. By DELETE, since TRUNCATE gives every table and
 * index a new file, and the next DROP DATABASE syncs all of them first: hundreds of thousands after a run of the suites.
 */
export async function truncateAll(prisma: PrismaClient, tries = 3): Promise<void> {
  const tables = TABLES.map((name) => `"${name}"`);
  // One statement for all deletes, so the order of the tables does not matter to their keys.
  const emptied = prisma.$transaction([
    prisma.$executeRawUnsafe(`LOCK TABLE ${tables.join(', ')} IN EXCLUSIVE MODE`),
    prisma.$executeRawUnsafe(`WITH ${tables.slice(1).map((table, at) => `d${at} AS (DELETE FROM ${table})`).join(', ')} DELETE FROM ${tables[0]}`),
  ]);
  // A write that a finished test left running can hold a table that this needs; PostgreSQL then ends one of the two.
  await emptied.catch((error: unknown) => {
    if (tries <= 1 || !String(error).includes('40P01')) throw error;
    return truncateAll(prisma, tries - 1);
  });
}

/** Everything the store of a harness holds, as text, whatever the shape of its parts; the invites are left out on request. */
export async function everythingStored(h: { rawStore: Store }, { invites = true } = {}): Promise<string> {
  if (!usingPrisma()) {
    const readable = (key: string, value: unknown): unknown =>
      !invites && key === 'positionInvites' ? undefined : value instanceof Map || value instanceof Set ? [...value] : typeof value === 'bigint' ? String(value) : value;
    return JSON.stringify(h.rawStore, readable);
  }
  const prisma = testPrisma();
  const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT table_name::text AS "name" FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`;
  const rows: unknown[] = [];
  for (const { name } of tables) {
    if (!invites && name === 'position_invites') continue;
    rows.push(name, await prisma.$queryRawUnsafe(`SELECT row_to_json(t)::text AS "row" FROM "${name}" t`));
  }
  return JSON.stringify(rows);
}

/**
 * Wraps a store so a test can make its next call of one method fail, as a
 * database outage would. Every other call goes to the store unchanged.
 */
export type StoreHook = (call: number) => void | Promise<void>;

function failableStore(store: Store): {
  store: Store;
  failNext: (method: keyof Store, times?: number) => void;
  onStore: (method: keyof Store, hook: StoreHook | null) => void;
  calls: string[];
} {
  const failing = new Map<string, number>();
  const hooks = new Map<string, StoreHook>();
  const counts = new Map<string, number>();
  const calls: string[] = [];
  const wrapped = new Proxy(store, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        const name = String(property);
        calls.push(name);
        const call = (counts.get(name) ?? 0) + 1;
        counts.set(name, call);
        const proceed = (): unknown => {
          const left = failing.get(name) ?? 0;
          if (left > 0) {
            failing.set(name, left - 1);
            return Promise.reject(new Error('store unavailable'));
          }
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
        const hook = hooks.get(name);
        return hook ? Promise.resolve().then(() => hook(call)).then(proceed) : proceed();
      };
    },
  });
  return {
    store: wrapped,
    failNext: (method, times = 1) => failing.set(method, (failing.get(method) ?? 0) + times),
    onStore: (method, hook) => (hook ? hooks.set(method, hook) : hooks.delete(method)),
    calls,
  };
}

export async function makeStore(): Promise<Store> {
  if (!usingPrisma()) return new MemoryStore();
  const prisma = testPrisma();
  await truncateAll(prisma);
  return new PrismaStore(prisma);
}

/** Stores the submitted details form of an invented person. */
export async function submitDetails(store: Store, telegramId: number): Promise<void> {
  await store.saveMemberDetails({ telegramId, fullName: `Person ${telegramId}`, email: `person${telegramId}@example.org`, position: 'Helper', now: START_TIME });
  // Asked for a position already, so that no answer is followed by the request for one.
  await store.positionRequests.claimPositionAsk(telegramId, START_TIME);
}

export interface Harness {
  app: App;
  tg: TelegramStub;
  model: ScriptedModel;
  linear: FakeLinear;
  store: Store;
  logs: string[];
  logger: Logger;
  now: { value: Date };
  /** Delivers one update and waits until every answer it started has finished. */
  send(update: Update): Promise<void>;
  /** Delivers one update and returns as soon as the update loop is done with it. */
  deliver(update: Update): Promise<void>;
  /** The next `times` calls of this store method fail (default 1). */
  failStore(method: keyof Store, times?: number): void;
  /**
   * Runs `hook` before every call of this store method, with the call's
   * 1-based number; it may wait or throw (the call then fails). Null removes it.
   */
  onStore(method: keyof Store, hook: StoreHook | null): void;
  /** The store without the test wrapper, for changing rows behind the bot's back. */
  rawStore: Store;
  /** Names of every store method called, in order. */
  storeCalls: string[];
  /** Every 429 wait the app asked for, in ms (tests never actually wait). */
  sleeps: number[];
  /** Runs `hook` during every 429 wait, before the wait ends; null removes it. */
  duringSleep(hook: (() => void | Promise<void>) | null): void;
  /** The person loses access: out of the group, and the membership cache has run out. */
  revoke(who: (typeof TG)[keyof typeof TG]): void;
  /** Moves the clock forward and runs one sweep, as the minute timer does. */
  advance(ms: number): Promise<void>;
  /** Presses a button of a card. */
  press(who: (typeof TG)[keyof typeof TG], card: ShownMessage, label: string): Promise<void>;
  /** The action log as the store holds it. */
  actionLog(): Promise<Omit<ActionLogEntry, 'at'>[]>;
  /** The card id, step, sent id and outcome of every audit row, in order. */
  auditIds(): Promise<{ actionId: string | null; step: number | null; writeId: string | null; outcome: string }[]>;
}

export interface HarnessOptions {
  /** The sticker pack of the bot; no sticker is sent without it. */
  stickers?: StickerConfig;
  /** Entries of people.json beside the usual ones. */
  people?: readonly Person[];
  now?: Date;
  monthlyBudgetUsd?: number;
  briefTimeoutMs?: number;
  memberMonthlyBudgetUsd?: number;
  /** Web searches per user and day; 0 (the default here) offers no web search. */
  webSearchDailyPerUser?: number;
  /** MODEL_DEFAULT as configured; absent means the built-in default. */
  defaultModel?: string;
  knowledge?: string | null;
  /** The member fact sheet, config/knowledge.members.md. */
  memberKnowledge?: string | null;
  /** Turns on the Notion knowledge tools and their prompt paragraph. */
  notion?: boolean;
  knowledgeIndex?: KnowledgeIndex;
  /** The Notion client of each workspace, for pasted links to pages the index does not hold. */
  notionSources?: readonly KnowledgeSource[];
  pick?: Pick;
  brief?: BriefProvider;
  briefHour?: number;
  briefTelegramId?: number;
  /** The validated mailbox map and its fake clients; both absent when mail is off. */
  mailboxes?: readonly Mailbox[];
  mailClientFor?: (mailbox: Mailbox) => MailClient;
  /** A client other than the default single-workspace fake, for multi-workspace tests. */
  linearClient?: LinearClient;
  /** Reuse a store as it is, as after a restart; otherwise a fresh, empty one. */
  store?: Store;
  /** Random source of the model joke; always the first name by default. */
  random?: () => number;
  /** Reuse the clock of an earlier harness. */
  clock?: { value: Date };
  /** Reuse the chat of an earlier harness, as after a restart. */
  world?: TelegramWorld;
  /** Turns the door features of the member chat on. */
  door?: DoorOptions;
  /** The access register; absent means the fallback without config/access.json. */
  register?: AccessRegister;
  /** departments.json; absent means no file. */
  departments?: DepartmentsConfig;
  /** The speech-to-text of voice messages; absent means no ElevenLabs key. */
  transcribe?: Transcriber;
  /** Turns the Google Calendar connection on, with a fake Google. */
  calendar?: CalendarOptions;
  /** Turns the code questions on, with a fake GitHub reader. */
  code?: { source: CodeSource; repos: readonly string[] };
  /** Turns feedback on. */
  feedback?: FeedbackOptions;
  /** The idea inbox owner; defaults to Amina. null turns the inbox off: no propose_idea tool, no /ideas. */
  ideasOwner?: number | null;
  /** Turns the recaps of the Mini App on, with `pages`. */
  recaps?: PrismaRecapStore;
  /** Turns the question about somebody who left a group on. */
  askLeft?: boolean;
  /** Turns the answer pages on: the public host and the Mini App short name. */
  pages?: { origin: string; shortName?: string };
  /** False switches the details form's rule off, as RAIS_DETAILS=off does. */
  detailsForm?: boolean;
  /** Leaves everyone without a submitted details form; by default every TG account submitted one, so the form never gates a test about something else. */
  newcomers?: boolean;
}

/** A bot on the offline Telegram stub, the scripted model and the fake Linear. */
export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const logs: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      logs.push(chunk.toString());
      callback();
    },
  });
  const logger = createLogger('trace', sink);
  const rawStore = options.store ?? (await makeStore());
  if (options.pages?.shortName !== undefined && options.newcomers !== true) {
    for (const who of Object.values(TG)) await submitDetails(rawStore, who.id);
  }
  const failable = failableStore(rawStore);
  const store = failable.store;
  const now = options.clock ?? { value: options.now ?? START_TIME };
  const tg = new TelegramStub(options.world);
  tg.clock = () => now.value;
  tg.setStatus(GROUP_ID, TG.amina.id, 'member');
  tg.setStatus(GROUP_ID, TG.bek.id, 'administrator');
  tg.setStatus(GROUP_ID, TG.dilnoza.id, 'left');
  tg.setStatus(GROUP_ID, TG.member.id, 'member');
  // Answers are HTML, so every harness allows it.
  tg.allowHtml = true;
  if (options.door) tg.setStatus(options.door.memberChatId, TG.admin.id, 'administrator');
  const sleeps: number[] = [];
  let sleepHook: (() => void | Promise<void>) | null = null;
  const model = new ScriptedModel();
  const linear = new FakeLinear();
  const linearClient = options.linearClient ?? linear;
  const app = createApp({
    ...(options.stickers === undefined ? {} : { stickers: options.stickers }),
    token: TEST_TOKEN,
    store,
    logger,
    groupChatId: GROUP_ID,
    people: options.people === undefined ? PEOPLE : new People([...PEOPLE.all, ...options.people]),
    knowledge: options.knowledge ?? null,
    memberKnowledge: options.memberKnowledge ?? null,
    notion: options.notion ?? false,
    ...(options.knowledgeIndex ? { knowledgeIndex: options.knowledgeIndex } : {}),
    ...(options.notionSources ? { notionSources: options.notionSources } : {}),
    model,
    linear: linearClient,
    doneStateName: 'In Review',
    monthlyBudgetUsd: options.monthlyBudgetUsd ?? 50,
    ...(options.briefTimeoutMs === undefined ? {} : { briefTimeoutMs: options.briefTimeoutMs }),
    memberMonthlyBudgetUsd: options.memberMonthlyBudgetUsd ?? 30,
    webSearchDailyPerUser: options.webSearchDailyPerUser ?? 0,
    ...(options.defaultModel ? { defaultModel: options.defaultModel } : {}),
    clock: () => now.value,
    random: options.random ?? (() => 0),
    botInfo: BOT_INFO,
    sleep: async (ms) => {
      sleeps.push(ms);
      await sleepHook?.();
    },
    transport: tg.transformer,
    fetchFile: tg.fetchFile,
    ...(options.transcribe ? { transcribe: options.transcribe } : {}),
    pick: options.pick ?? ((variants) => variants[0]!),
    ...(options.brief ? { brief: options.brief } : {}),
    ...(options.briefHour === undefined ? {} : { briefHour: options.briefHour }),
    ...(options.briefTelegramId !== undefined ? { briefTelegramId: options.briefTelegramId } : {}),
    ...(options.mailboxes ? { mailboxes: options.mailboxes } : {}),
    ...(options.mailClientFor ? { mailClientFor: options.mailClientFor } : {}),
    ...(options.door ? { door: options.door } : {}),
    ...(options.feedback ? { feedback: options.feedback } : {}),
    ...(options.register ? { register: options.register } : {}),
    ...(options.departments ? { departments: options.departments } : {}),
    ...(options.calendar ? { calendar: options.calendar } : {}),
    ...(options.code ? { code: options.code } : {}),
    ideasOwner: options.ideasOwner === undefined ? TG.amina.id : options.ideasOwner,
    ...(options.recaps ? { recaps: options.recaps } : {}),
    ...(options.askLeft ? { askLeft: options.askLeft } : {}),
    ...(options.pages ? { pages: options.pages } : {}),
    ...(options.detailsForm === undefined ? {} : { detailsForm: options.detailsForm }),
  });
  // Updates built without a date carry the test clock's time, as a real message carries the time it was sent.
  const dated = (update: Update): Update => {
    const seconds = Math.floor(now.value.getTime() / 1000);
    if (update.message?.date === 0) return { ...update, message: { ...update.message, date: seconds } };
    if (update.edited_message?.date === 0) return { ...update, edited_message: { ...update.edited_message, date: seconds } };
    return update;
  };
  // bot.handleUpdate rethrows middleware errors; the polling loop of
  // bot.start() hands them to the installed error handler instead. The
  // harness does the same, so tests exercise the production handler.
  const deliver = async (update: Update): Promise<void> => {
    try {
      await app.bot.handleUpdate(dated(update));
    } catch (error) {
      if (error instanceof BotError) await app.bot.errorHandler(error as BotError<BotContext>);
      else throw error;
    }
  };
  const send = async (update: Update): Promise<void> => {
    await deliver(update);
    // A message waits for its burst to go quiet; a test that sends one message at a time lets the window pass at once.
    app.flushBursts();
    await app.idle();
    expect(tg.payloadErrors).toEqual([]);
  };
  const advance = async (ms: number): Promise<void> => {
    now.value = new Date(now.value.getTime() + ms);
    await app.sweep();
  };
  const press = async (who: (typeof TG)[keyof typeof TG], card: ShownMessage, label: string): Promise<void> => {
    const data = card.buttons.find((b) => b.text === label)?.data;
    if (data === undefined) throw new Error(`the card has no button "${label}"`);
    await send(callback(who, card.chatId, data, card.messageId, undefined, card.buttons));
  };
  const actionLog = async (): Promise<Omit<ActionLogEntry, 'at'>[]> => {
    if (store instanceof MemoryStore) return store.actionLog.map(({ telegramUserId, kind, linearIdentifier, outcome }) => ({ telegramUserId, kind, linearIdentifier, outcome }));
    const rows = await testPrisma().actionLog.findMany({ orderBy: { id: 'asc' } });
    return rows.map((r) => ({
      telegramUserId: Number(r.telegramUserId),
      kind: r.kind as ActionLogEntry['kind'],
      linearIdentifier: r.linearIdentifier,
      outcome: r.outcome,
    }));
  };
  const auditIds = async (): Promise<{ actionId: string | null; step: number | null; writeId: string | null; outcome: string }[]> => {
    if (store instanceof MemoryStore) return store.actionLog.map((e) => ({ actionId: e.actionId ?? null, step: e.step ?? null, writeId: e.writeId ?? null, outcome: e.outcome }));
    return testPrisma().actionLog.findMany({ orderBy: { id: 'asc' }, select: { actionId: true, step: true, writeId: true, outcome: true } });
  };
  const revoke = (who: (typeof TG)[keyof typeof TG]): void => {
    tg.setStatus(GROUP_ID, who.id, 'left');
    now.value = new Date(now.value.getTime() + MINUTE + 1);
  };
  return {
    app,
    tg,
    model,
    linear,
    store,
    logs,
    logger,
    now,
    send,
    deliver,
    failStore: failable.failNext,
    onStore: failable.onStore,
    rawStore,
    storeCalls: failable.calls,
    sleeps,
    duringSleep: (hook) => {
      sleepHook = hook;
    },
    revoke,
    advance,
    press,
    actionLog,
    auditIds,
  };
}
