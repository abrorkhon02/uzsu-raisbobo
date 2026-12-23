import { request as httpRequest } from 'node:http';
import { afterAll, afterEach, expect } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { Transcriber } from '../../src/model/transcribe';
import type { AnswerPage, Conversation, ConversationId, StoredSource } from '../../src/store/types';
import { send, type Raw } from './answerPageWeb';
import { post, signed, startChatServer, type ChatServerOptions, type Started } from './chatWeb';
import { text } from './fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from './harness';
import type { MemoryStore } from './memoryStore';

// Calls and rows for the tests of the web chat's separate conversations. Importing it closes the server after each test.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

export const MEMBERS = -1001000000400;
export const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 2, maxAnswerTokens: 400 },
};

export const AMINA = TG.amina.id;
export const BEK = TG.bek.id;
export const MEMBER = TG.stranger.id;

export const TRIP = '11111111-1111-4111-8111-111111111111';
export const BOAT = '22222222-2222-4222-8222-222222222222';
export const BEKS = '33333333-3333-4333-8333-333333333333';
export const GONE = '44444444-4444-4444-8444-444444444444';
export const UNKNOWN = '99999999-9999-4999-8999-999999999999';
export const PAGE_ID = 'Abcd1234Efgh5678Ijkl_-';
export const DAY = 24 * 60 * 60 * 1000;

/** Ids of stored rows, away from those a turn or the harness's Telegram gives out. */
export const MAIN_ROW = 900_001;
export const TRIP_ROW = 900_003;
export const BOAT_ROW = 900_005;

export const REFUSED = [403, { state: 'not_available' }];
export const REMOVED = [410, { state: 'removed' }];
export const BUSY = [503, { state: 'busy' }];
/** Busy because the person has three questions running already. */
export const CROWDED = [503, { state: 'busy', reason: 'crowded' }];

let server: Started | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

export async function start(options: Partial<ChatServerOptions> = {}): Promise<Started> {
  server = await startChatServer({ register, statuses: [{ chatId: MEMBERS, userId: MEMBER, status: 'member' }], ...options });
  return server;
}

export const outcome = (res: Raw): [number, unknown] => [res.status, JSON.parse(res.body)];

export const call = ({ h, port }: Started, action: string, body: object, userId = AMINA): Promise<Raw> => post(port, action, { initData: signed(h, userId), ...body });

export const ask = (started: Started, question: string, body: object = {}, userId = AMINA): Promise<Raw> => call(started, 'send', { text: question, clientId: 'client-0001', ...body }, userId);

/** Opens an answer page as its reader does; the server serves pages when started with `pages`. */
export const open = ({ h, port }: Started, pageId: string, userId = AMINA): Promise<Raw> =>
  send(port, 'POST', `/api/answers/${pageId}`, JSON.stringify({ initData: signed(h, userId) }), { 'content-type': 'application/json' });

/** A model answer long enough for a page of its own. */
export const long = (words: string): ReturnType<typeof text> => text(`${words}\n---details---\n${Array.from({ length: 40 }, (_, i) => `- Note ${i}: padding that keeps the details long`).join('\n')}`);

export interface Answered {
  question: { id: number };
  answer: { id: number; markdown: string; whole?: string; pageId?: string } | null;
  notice?: string;
  conversation?: { id: string; kind: string; title: string };
}

/** From now on Telegram answers every membership lookup in this chat with an error. */
export function failLookups(h: Harness, chatId: number, code = 500, description = 'Internal Server Error'): void {
  h.tg.onCall = (method) => {
    if (method === 'getChatMember') h.tg.failNext('getChatMember', code, description, chatId);
  };
}

/** The body of a send that went through. */
export function answered(res: Raw): Answered {
  expect([res.status, res.body]).toEqual([200, expect.any(String)]);
  return JSON.parse(res.body) as Answered;
}

/** The conversation a first send started. */
export async function started(server: Started, question: string, body: object, userId = AMINA): Promise<{ id: string; kind: string; title: string }> {
  const { conversation } = answered(await ask(server, question, body, userId));
  if (conversation === undefined) throw new Error('no conversation started');
  return conversation;
}

export async function textsIn(server: Started, conversation: string | null, userId = AMINA): Promise<string[]> {
  const res = await call(server, 'history', conversation === null ? {} : { conversation }, userId);
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { rows: { markdown: string }[] }).rows.map((row) => row.markdown);
}

/** Sends a file or a recording with its headers, as the page does. */
export function raw({ h, port }: Started, action: 'upload' | 'voice', headers: Record<string, string>, bytes: Buffer, userId = AMINA): Promise<Raw> {
  const all = { connection: 'close', 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), 'x-init-data': signed(h, userId), ...headers };
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: `/api/chat/${action}`, headers: all }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(bytes);
  });
}

let files = 0;
/** Uploads a text file and returns its id. */
export async function uploaded(server: Started, words: string, conversation?: string): Promise<string> {
  const fileId = `00000000-0000-4000-8000-${String((files += 1)).padStart(12, '0')}`;
  const res = await raw(server, 'upload', { 'x-file-id': fileId, 'x-file-name': 'plan.txt', ...(conversation === undefined ? {} : { 'x-conversation': conversation }) }, Buffer.from(words));
  expect(res.status).toBe(200);
  return fileId;
}

export const OGG = Buffer.from('OggS spoken words', 'latin1');
export const speak = (server: Started, headers: Record<string, string> = {}): Promise<Raw> => raw(server, 'voice', { 'x-client-id': 'client-0001', 'x-voice-type': 'audio/ogg', ...headers }, OGG);
export const heard = (words: string): { transcribe: Transcriber } => ({ transcribe: () => Promise.resolve({ text: words, seconds: 3 }) });

export async function chat(h: Harness, id: string, userId: number, title: string): Promise<void> {
  await h.rawStore.createConversation({ id, userId, kind: 'chat', title, originPageId: null, originMessageId: null, parentConversationId: null, createdAt: new Date(h.now.value.getTime() - DAY) });
}

/** A question of 31 minutes ago and its answer a minute later. */
export async function exchange(h: Harness, conversationId: ConversationId, id: number, words: string, userId = AMINA, answer: { rank?: 'exec' | 'officer' | 'member'; card?: boolean; pageId?: string; sourceChatIds?: number[]; originChatId?: number; sources?: StoredSource[]; text?: string } = {}): Promise<void> {
  const at = (minutes: number): Date => new Date(h.now.value.getTime() - minutes * 60_000);
  const { rank = 'exec', card = false, pageId, text: said = `${words} answer`, ...drawn } = answer;
  const row = { chatId: userId, conversationId, threadId: null, chatTitle: null };
  await h.rawStore.recordChatMessage({ ...row, messageId: id, senderId: userId, senderName: 'Someone', date: at(31), text: `${words} question` });
  await h.rawStore.recordChatMessage({
    ...row,
    messageId: id + 1,
    senderId: null,
    senderName: 'RaisBobo',
    date: at(30),
    text: said,
    answer: { replyTo: id, askerId: userId, tier: rank === 'exec' ? 'exec' : 'member', rank, card, ...(pageId === undefined ? {} : { pageId }), ...drawn },
  });
}

/** Amina's main chat and two conversations with one exchange each, a deleted one, and one of Bek's. */
export async function seed(h: Harness): Promise<void> {
  await chat(h, TRIP, AMINA, 'Harbour trip');
  await chat(h, BOAT, AMINA, 'Boat hire');
  await chat(h, BEKS, BEK, 'Lantern parade');
  await chat(h, GONE, AMINA, 'Old kites');
  await remove(h, GONE);
  await exchange(h, null, MAIN_ROW, 'ferry main');
  await exchange(h, TRIP, TRIP_ROW, 'ferry trip');
  await exchange(h, BOAT, BOAT_ROW, 'ferry boat');
}

/** Marks a conversation deleted behind the back of a running turn, its rows still there. */
export async function remove(h: Harness, id: string): Promise<void> {
  if (usingPrisma()) await testPrisma().conversation.update({ where: { id }, data: { deletedAt: h.now.value } });
  else (h.rawStore as MemoryStore).conversations.get(id)!.deletedAt = h.now.value;
}

export const conversations = async (h: Harness): Promise<number> => (usingPrisma() ? testPrisma().conversation.count() : (h.rawStore as MemoryStore).conversations.size);

export const conversation = async (h: Harness, id: string, userId = AMINA): Promise<Conversation> => {
  const found = await h.rawStore.getConversation(userId, id);
  if (found === null) throw new Error('no such conversation');
  return found;
};

export function page(h: Harness, over: Partial<AnswerPage> = {}): AnswerPage {
  return {
    id: PAGE_ID,
    chatId: AMINA,
    askerId: AMINA,
    threadId: null,
    requiredTier: 'exec',
    posted: false,
    question: 'Who runs the lighthouse?',
    markdown: 'Two keepers.\n\n- Nilufar at night\n- Otabek by day',
    createdAt: new Date(h.now.value.getTime() - 2 * DAY),
    ...over,
  } as AnswerPage;
}

/** Which of the seeded texts a model call was given. */
export const given = (request: unknown): string[] =>
  ['ferry main question', 'ferry main answer', 'ferry trip question', 'ferry trip answer', 'ferry boat question', 'ferry boat answer'].filter((words) => JSON.stringify(request).includes(words));

/** A model answer that waits until `finish`. */
export function slow(words: string): { step: () => Promise<ReturnType<typeof text>>; finish: () => void } {
  let finish = (): void => undefined;
  const done = new Promise<void>((resolve) => (finish = resolve));
  return { step: () => done.then(() => text(words)), finish: () => finish() };
}
