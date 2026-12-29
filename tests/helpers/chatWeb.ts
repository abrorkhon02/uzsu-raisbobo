import { createHmac } from 'node:crypto';
import type { AccessRegister } from '../../src/accessRegister';
import type { CodeSource } from '../../src/github/code';
import { AnswerDelivery } from '../../src/bot/answerDelivery';
import { startWebServer } from '../../src/web/server';
import type { KnowledgeIndex } from '../../src/knowledge/index';
import type { Transcriber } from '../../src/model/transcribe';
import { send, type Raw } from './answerPageWeb';
import { createHarness, type Harness, type HarnessOptions } from './harness';

export const TOKEN = '123456:TEST-token-for-chat-api';
export const PAGES = { origin: 'rais.example.org', shortName: 'rais_app' };

type Status = Parameters<Harness['tg']['setStatus']>[2];

export interface Started {
  h: Harness;
  port: number;
  /** Reads of the chat routes' clock, the sign-in check and the replay window included. */
  clockReads: { count: number; onRead?: () => void };
  close: () => Promise<void>;
}

export interface ChatServerOptions extends Pick<HarnessOptions, 'calendar' | 'notion' | 'knowledgeIndex' | 'notionSources' | 'defaultModel' | 'brief' | 'linearClient' | 'people' | 'departments' | 'stickers'> {
  register: AccessRegister;
  webSearchDailyPerUser?: number;
  /** BRIEF_HOUR; absent, the pages show no brief. */
  briefHour?: number;
  /** The Notion pages; the knowledge tools are on with them. */
  knowledgeIndex?: KnowledgeIndex;
  /** Absent, nobody can be heard. */
  transcribe?: Transcriber;
  /** Turns the code questions on. */
  code?: { source: CodeSource; repos: readonly string[] };
  chat?: boolean;
  pages?: boolean;
  /** With `pages`: nobody submitted the details form. */
  newcomers?: boolean;
  siteDir?: string;
  sleep?: (ms: number) => Promise<void>;
  /** Membership answers seeded before the server starts. */
  statuses?: ReadonlyArray<{ chatId: number; userId: number; status: Status }>;
}

/** A web server over the test harness, wired to the chat API with the follow-up and page deps. */
export async function startChatServer(options: ChatServerOptions): Promise<Started> {
  const h = await createHarness({
    register: options.register,
    ...(options.stickers === undefined ? {} : { stickers: options.stickers }),
    ...(options.departments === undefined ? {} : { departments: options.departments }),
    ...(options.webSearchDailyPerUser === undefined ? {} : { webSearchDailyPerUser: options.webSearchDailyPerUser }),
    ...(options.knowledgeIndex === undefined ? {} : { notion: true, knowledgeIndex: options.knowledgeIndex }),
    ...(options.transcribe === undefined ? {} : { transcribe: options.transcribe }),
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.pages === true ? { pages: PAGES } : {}),
    ...(options.defaultModel === undefined ? {} : { defaultModel: options.defaultModel }),
    ...(options.brief === undefined ? {} : { brief: options.brief }),
    ...(options.linearClient === undefined ? {} : { linearClient: options.linearClient }),
    ...(options.people === undefined ? {} : { people: options.people }),
    ...(options.briefHour === undefined ? {} : { briefHour: options.briefHour }),
    ...(options.newcomers === undefined ? {} : { newcomers: options.newcomers }),
    ...(options.calendar === undefined ? {} : { calendar: options.calendar }),
    ...(options.notion === undefined ? {} : { notion: options.notion }),
    ...(options.knowledgeIndex === undefined ? {} : { knowledgeIndex: options.knowledgeIndex }),
    ...(options.notionSources === undefined ? {} : { notionSources: options.notionSources }),
  });
  for (const { chatId, userId, status } of options.statuses ?? []) h.tg.setStatus(chatId, userId, status);
  const clockReads: Started['clockReads'] = { count: 0 };
  const now = (): Date => {
    clockReads.count += 1;
    clockReads.onRead?.();
    return h.now.value;
  };
  // A test that waits out a 429 differently from the harness gets its own delivery on the same transport and clock.
  const delivery =
    options.sleep === undefined
      ? h.app.delivery
      : new AnswerDelivery({ api: h.app.bot.api, access: h.app.access, store: h.app.answerDeps.store, clock: () => h.now.value, logger: h.logger, sleep: options.sleep });
  const server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    ...(options.siteDir === undefined ? {} : { siteDir: options.siteDir }),
    ...(options.pages === true ? { pages: { store: h.app.answerDeps.store, access: h.app.access, reads: h.app.answerDeps.memory, botToken: TOKEN, now } } : {}),
    ...(options.chat === false
      ? {}
      : { chat: { answer: { ...h.app.answerDeps, ...(options.briefHour === undefined ? {} : { briefHour: options.briefHour }), botUsername: () => h.app.bot.botInfo.username }, delivery, botToken: TOKEN, now } }),
  });
  return { h, port: server.port, clockReads, close: () => server.close() };
}

/** initData as Telegram signs it for the Mini App, issued a minute before the harness clock. */
export function signed(h: Harness, userId: number, token = TOKEN, username?: string): string {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(h.now.value.getTime() / 1000) - 60),
    user: JSON.stringify({ id: userId, first_name: 'Webuser', ...(username === undefined ? {} : { username }) }),
  };
  const check = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

export const post = (port: number, action: string, body: unknown): Promise<Raw> =>
  send(port, 'POST', `/api/chat/${action}`, JSON.stringify(body), { 'content-type': 'application/json' });

export const ask = (port: number, initData: string, question: string, clientId = 'client-0001'): Promise<Raw> => post(port, 'send', { initData, text: question, clientId });
