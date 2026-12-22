import { request as httpRequest } from 'node:http';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { Transcriber } from '../../src/model/transcribe';
import type { AnswerPage, Conversation, ConversationId } from '../../src/store/types';
import { FOLLOW_UP_TOOLS } from '../../src/tools/definitions';
import type { Raw } from '../helpers/answerPageWeb';
import { post, signed, startChatServer, type ChatServerOptions, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { privateText } from '../helpers/telegram';

// The separate conversations of the web chat, over its HTTP routes: which one a call reaches, how one is started, what a
// thread reads, and two of them at once.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register: AccessRegister = {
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

const AMINA = TG.amina.id;
const BEK = TG.bek.id;
const MEMBER = TG.stranger.id;

const TRIP = '11111111-1111-4111-8111-111111111111';
const BOAT = '22222222-2222-4222-8222-222222222222';
const BEKS = '33333333-3333-4333-8333-333333333333';
const GONE = '44444444-4444-4444-8444-444444444444';
const UNKNOWN = '99999999-9999-4999-8999-999999999999';
const PAGE_ID = 'Abcd1234Efgh5678Ijkl_-';
const DAY = 24 * 60 * 60 * 1000;

/** Ids of stored rows, away from those a turn or the harness's Telegram gives out. */
const MAIN_ROW = 900_001;
const TRIP_ROW = 900_003;
const BOAT_ROW = 900_005;

const REFUSED = [403, { state: 'not_available' }];
const REMOVED = [410, { state: 'removed' }];

let server: Started | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(options: Partial<ChatServerOptions> = {}): Promise<Started> {
  server = await startChatServer({ register, statuses: [{ chatId: MEMBERS, userId: MEMBER, status: 'member' }], ...options });
  return server;
}

const outcome = (res: Raw): [number, unknown] => [res.status, JSON.parse(res.body)];

const call = ({ h, port }: Started, action: string, body: object, userId = AMINA): Promise<Raw> => post(port, action, { initData: signed(h, userId), ...body });

const ask = (started: Started, question: string, body: object = {}, userId = AMINA): Promise<Raw> => call(started, 'send', { text: question, clientId: 'client-0001', ...body }, userId);

interface Answered {
  question: { id: number };
  answer: { id: number; markdown: string; pageId?: string } | null;
  notice?: string;
  conversation?: { id: string; kind: string; title: string };
}

/** The body of a send that went through. */
function answered(res: Raw): Answered {
  expect([res.status, res.body]).toEqual([200, expect.any(String)]);
  return JSON.parse(res.body) as Answered;
}

/** The conversation a first send started. */
async function started(server: Started, question: string, body: object, userId = AMINA): Promise<{ id: string; kind: string; title: string }> {
  const { conversation } = answered(await ask(server, question, body, userId));
  if (conversation === undefined) throw new Error('no conversation started');
  return conversation;
}

async function textsIn(server: Started, conversation: string | null, userId = AMINA): Promise<string[]> {
  const res = await call(server, 'history', conversation === null ? {} : { conversation }, userId);
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { rows: { markdown: string }[] }).rows.map((row) => row.markdown);
}

/** Sends a file or a recording with its headers, as the page does. */
function raw({ h, port }: Started, action: 'upload' | 'voice', headers: Record<string, string>, bytes: Buffer, userId = AMINA): Promise<Raw> {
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
async function uploaded(server: Started, words: string, conversation?: string): Promise<string> {
  const fileId = `00000000-0000-4000-8000-${String((files += 1)).padStart(12, '0')}`;
  const res = await raw(server, 'upload', { 'x-file-id': fileId, 'x-file-name': 'plan.txt', ...(conversation === undefined ? {} : { 'x-conversation': conversation }) }, Buffer.from(words));
  expect(res.status).toBe(200);
  return fileId;
}

const OGG = Buffer.from('OggS spoken words', 'latin1');
const speak = (server: Started, headers: Record<string, string> = {}): Promise<Raw> => raw(server, 'voice', { 'x-client-id': 'client-0001', 'x-voice-type': 'audio/ogg', ...headers }, OGG);
const heard = (words: string): { transcribe: Transcriber } => ({ transcribe: () => Promise.resolve({ text: words, seconds: 3 }) });

async function chat(h: Harness, id: string, userId: number, title: string): Promise<void> {
  await h.rawStore.createConversation({ id, userId, kind: 'chat', title, originPageId: null, originMessageId: null, parentConversationId: null, createdAt: new Date(h.now.value.getTime() - DAY) });
}

/** A question of 31 minutes ago and its answer a minute later. */
async function exchange(h: Harness, conversationId: ConversationId, id: number, words: string, userId = AMINA, answer: { rank?: 'exec' | 'officer' | 'member'; card?: boolean; pageId?: string } = {}): Promise<void> {
  const at = (minutes: number): Date => new Date(h.now.value.getTime() - minutes * 60_000);
  const { rank = 'exec', card = false, pageId } = answer;
  const row = { chatId: userId, conversationId, threadId: null, chatTitle: null };
  await h.rawStore.recordChatMessage({ ...row, messageId: id, senderId: userId, senderName: 'Someone', date: at(31), text: `${words} question` });
  await h.rawStore.recordChatMessage({
    ...row,
    messageId: id + 1,
    senderId: null,
    senderName: 'RaisBobo',
    date: at(30),
    text: `${words} answer`,
    answer: { replyTo: id, askerId: userId, tier: rank === 'exec' ? 'exec' : 'member', rank, card, ...(pageId === undefined ? {} : { pageId }) },
  });
}

/** Amina's main chat and two conversations with one exchange each, a deleted one, and one of Bek's. */
async function seed(h: Harness): Promise<void> {
  await chat(h, TRIP, AMINA, 'Harbour trip');
  await chat(h, BOAT, AMINA, 'Boat hire');
  await chat(h, BEKS, BEK, 'Lantern parade');
  await chat(h, GONE, AMINA, 'Old kites');
  await remove(h, GONE);
  await exchange(h, null, MAIN_ROW, 'ferry main');
  await exchange(h, TRIP, TRIP_ROW, 'ferry trip');
  await exchange(h, BOAT, BOAT_ROW, 'ferry boat');
}

/** Deletes a conversation as its person will be able to: softly, its rows still there. */
async function remove(h: Harness, id: string): Promise<void> {
  if (usingPrisma()) await testPrisma().conversation.update({ where: { id }, data: { deletedAt: h.now.value } });
  else (h.rawStore as MemoryStore).conversations.get(id)!.deletedAt = h.now.value;
}

const conversations = async (h: Harness): Promise<number> => (usingPrisma() ? testPrisma().conversation.count() : (h.rawStore as MemoryStore).conversations.size);

const conversation = async (h: Harness, id: string, userId = AMINA): Promise<Conversation> => {
  const found = await h.rawStore.getConversation(userId, id);
  if (found === null) throw new Error('no such conversation');
  return found;
};

function page(h: Harness, over: Partial<AnswerPage> = {}): AnswerPage {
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
  };
}

/** Which of the seeded texts a model call was given. */
const given = (request: unknown): string[] =>
  ['ferry main question', 'ferry main answer', 'ferry trip question', 'ferry trip answer', 'ferry boat question', 'ferry boat answer'].filter((words) => JSON.stringify(request).includes(words));

/** A model answer that waits until `finish`. */
function slow(words: string): { step: () => Promise<ReturnType<typeof text>>; finish: () => void } {
  let finish = (): void => undefined;
  const done = new Promise<void>((resolve) => (finish = resolve));
  return { step: () => done.then(() => text(words)), finish: () => finish() };
}

describe('the conversation a call names', () => {
  /** Every call that takes one, each valid for TRIP. */
  const calls: [string, (server: Started, conversation: unknown) => Promise<Raw>][] = [
    ['send', (s, conversation) => ask(s, 'when do we leave?', { conversation })],
    ['history', (s, conversation) => call(s, 'history', { conversation })],
    ['changes', (s, conversation) => call(s, 'changes', { conversation })],
    ['react', (s, conversation) => call(s, 'react', { conversation, messageId: TRIP_ROW + 1, emoji: '👍' })],
    ['post', (s, conversation) => call(s, 'post', { conversation, answerId: TRIP_ROW + 1, targetChatId: GROUP_ID })],
    ['unload', (s, conversation) => call(s, 'unload', { conversation })],
    ['upload', (s, conversation) => raw(s, 'upload', { 'x-file-id': '00000000-0000-4000-8000-00000000abcd', 'x-file-name': 'plan.txt', 'x-conversation': String(conversation) }, Buffer.from('plan'))],
    ['voice', (s, conversation) => speak(s, { 'x-conversation': String(conversation) })],
    ['the start of a thread from an answer in it', (s, conversation) => ask(s, 'and back?', { new: 'thread', conversation, messageId: TRIP_ROW + 1 })],
  ];

  it.each(calls)('is refused alike in %s when it is malformed, unknown, deleted or another person’s, and taken when it is the person’s own', async (_name, run) => {
    const s = await start(heard('when do we leave?'));
    await seed(s.h);
    for (const id of ['trip', TRIP.slice(1), `${TRIP}'`, UNKNOWN, GONE, BEKS]) expect(outcome(await run(s, id))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
    s.h.model.script(text('At noon.'));
    expect((await run(s, TRIP)).status).toBe(200);
  });

  it.each([['a number', 7], ['null', null], ['an object', { id: TRIP }]])('is refused in a body as %s', async (_name, conversation) => {
    const s = await start();
    await seed(s.h);
    expect(outcome(await call(s, 'history', { conversation }))).toEqual(REFUSED);
  });

  it('is the one whose history comes back, and the main chat without one', async () => {
    const s = await start();
    await seed(s.h);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('is named with its history, and the main chat’s history names none', async () => {
    const s = await start();
    await seed(s.h);
    expect(JSON.parse((await call(s, 'history', { conversation: TRIP })).body)).toMatchObject({ conversation: { id: TRIP, kind: 'chat', title: 'Harbour trip' } });
    expect(JSON.parse((await call(s, 'history', {})).body)).not.toHaveProperty('conversation');
  });

  it('is the one a question is read and stored in', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const body = answered(await ask(s, 'when does the ferry leave again?', { conversation: TRIP }));
    expect(body).not.toHaveProperty('conversation');
    expect(given(s.h.model.requests)).toEqual(['ferry trip question', 'ferry trip answer']);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer', 'when does the ferry leave again?', 'At noon.']);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('is the only one whose answers a reaction or a post reaches', async () => {
    const s = await start();
    await seed(s.h);
    const react = (body: object) => call(s, 'react', { emoji: '👍', ...body });
    const share = (body: object) => call(s, 'post', { targetChatId: GROUP_ID, ...body });
    expect(outcome(await react({ conversation: BOAT, messageId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await react({ messageId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await share({ conversation: BOAT, answerId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await share({ answerId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await react({ conversation: TRIP, messageId: TRIP_ROW + 1 }))).toEqual([200, { messageId: TRIP_ROW + 1, reaction: '👍' }]);
    expect((await share({ conversation: TRIP, answerId: TRIP_ROW + 1 })).status).toBe(200);
  });

  it('keeps the quote of a reply in it', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'which one?', { conversation: TRIP, reply: { messageId: TRIP_ROW + 1, quote: 'ferry trip answer' } }));
    const rows = (await call(s, 'history', { conversation: TRIP })).body;
    expect((JSON.parse(rows) as { rows: { reply?: unknown }[] }).rows[2]!.reply).toEqual({ messageId: TRIP_ROW + 1, quote: 'ferry trip answer' });
  });

  it('is the one whose mark changes with a new message', async () => {
    const s = await start();
    await seed(s.h);
    const marks = async () => Promise.all([{ conversation: TRIP }, { conversation: BOAT }, {}].map(async (body) => (JSON.parse((await call(s, 'changes', body)).body) as { mark: string }).mark));
    const [trip, boat, main] = await marks();
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'when?', { conversation: TRIP }));
    const now = await marks();
    expect([now[0] === trip, now[1] === boat, now[2] === main]).toEqual([false, true, true]);
  });

  it('is dated by its newest message and seen up to it once its history is read', async () => {
    const s = await start();
    await seed(s.h);
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);
    const asked = s.h.now.value;
    s.h.model.script(() => {
      s.h.now.value = new Date(asked.getTime() + 5_000);
      return text('At noon.');
    });
    answered(await ask(s, 'when?', { conversation: TRIP }));
    const answeredAt = new Date(asked.getTime() + 5_000);
    expect(await conversation(s.h, TRIP)).toMatchObject({ lastMessageAt: answeredAt, seenAt: null });
    await call(s, 'history', { conversation: TRIP, before: { at: answeredAt.toISOString(), id: 0 } });
    expect((await conversation(s.h, TRIP)).seenAt).toBeNull();
    await call(s, 'history', { conversation: TRIP });
    expect((await conversation(s.h, TRIP)).seenAt).toEqual(answeredAt);
    expect((await conversation(s.h, BOAT)).seenAt).toBeNull();
  });

  it('keeps an answer new that is being stored while its history is read', async () => {
    const s = await start();
    await seed(s.h);
    const asked = s.h.now.value;
    const answeredAt = new Date(asked.getTime() + 5_000);
    s.h.model.script(() => {
      s.h.now.value = answeredAt;
      return text('At noon.');
    });
    let shown: string[] = [];
    // The first row is the question's, the second the answer's.
    s.h.onStore('recordChatMessage', async (n) => {
      if (n === 2) shown = await textsIn(s, TRIP);
    });
    answered(await ask(s, 'when?', { conversation: TRIP }));
    expect(shown).toEqual(['ferry trip question', 'ferry trip answer', 'when?']);
    expect(await conversation(s.h, TRIP)).toMatchObject({ lastMessageAt: answeredAt, seenAt: asked });
  });

  it('shows its history when it cannot be marked as seen', async () => {
    const s = await start();
    await seed(s.h);
    s.h.failStore('seeConversation');
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
  });
});

describe('a new chat', () => {
  it('starts with its first question and is read apart from the main chat', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('Two events, then.'), text('The second in the hall.'));
    const { id, ...named } = await started(s, 'which ferry question did we settle?', { new: 'chat' });
    expect(named).toEqual({ kind: 'chat', title: 'which ferry question did we settle?' });
    answered(await ask(s, 'and the second?', { conversation: id, clientId: 'client-0002' }));
    expect(given(s.h.model.requests)).toEqual([]);
    expect(JSON.stringify(s.h.model.requests[1])).toContain('Two events, then.');
    expect(await textsIn(s, id)).toEqual(['which ferry question did we settle?', 'Two events, then.', 'and the second?', 'The second in the hall.']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('is not reached by another person', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'));
    const { id } = await started(s, 'plan January', { new: 'chat' });
    expect(outcome(await call(s, 'history', { conversation: id }, BEK))).toEqual(REFUSED);
  });

  it('offers the tools of the main chat', async () => {
    const s = await start();
    s.h.model.script(text('In the main chat.'), text('In a new one.'));
    answered(await ask(s, 'plan January', { clientId: 'client-0002' }));
    await started(s, 'plan January', { new: 'chat' });
    const [main, own] = s.h.model.requests.map((request) => request.tools?.map((offered) => ('name' in offered ? offered.name : '')));
    expect(main!.length).toBeGreaterThan(FOLLOW_UP_TOOLS.size);
    expect(own).toEqual(main);
  });

  it.each([
    ['cut at the last whole word within 60 characters', 'Please help me plan the two January events in the harbour hall with music', 'Please help me plan the two January events in the harbour'],
    ['whole at 60 characters', `${'a'.repeat(29)} ${'b'.repeat(30)}`, `${'a'.repeat(29)} ${'b'.repeat(30)}`],
    ['cut before the word that ends at 61', `${'a'.repeat(29)} ${'b'.repeat(31)}`, 'a'.repeat(29)],
    ['cut inside a first word that is longer', 'x'.repeat(70), 'x'.repeat(60)],
    ['on one line', 'Plan\n\n  the   party', 'Plan the party'],
  ])('is titled with the first words of its question, %s', async (_name, question, title) => {
    const s = await start();
    s.h.model.script(text('Fine.'));
    expect((await started(s, question, { new: 'chat' })).title).toBe(title);
  });

  it('from a file alone has a fixed title', async () => {
    const s = await start();
    s.h.model.script(text('A plan.'));
    const fileId = await uploaded(s, 'secret plan');
    expect((await started(s, '', { new: 'chat', files: [fileId] })).title).toBe('Question about a file');
  });

  it('from a recording is titled with what was heard', async () => {
    const s = await start(heard('where is the ladder?'));
    expect((await speak(s)).status).toBe(200);
    s.h.model.script(text('In the shed.'));
    const { conversation: made } = answered(await call(s, 'send', { new: 'chat', voice: true, clientId: 'client-0001' }));
    expect(made?.title).toBe('where is the ladder?');
  });

  it('never has its title or text in a log line', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'));
    await started(s, 'marzipan budget', { new: 'chat' });
    s.h.failStore('createConversation');
    expect((await ask(s, 'marzipan budget', { new: 'chat', clientId: 'client-0002' })).status).toBe(500);
    expect(s.h.logs.join('')).toContain('chat_request');
    expect(s.h.logs.join('')).not.toContain('marzipan');
  });

  it.each([
    ['a conversation', { conversation: TRIP }],
    ['a page', { pageId: PAGE_ID }],
    ['a message', { messageId: TRIP_ROW + 1 }],
  ])('cannot name %s it starts from', async (_name, body) => {
    const s = await start();
    await seed(s.h);
    expect((await ask(s, 'plan January', { new: 'chat', ...body })).status).toBe(400);
  });

  describe('is not there after a send that', () => {
    it('is over the daily limit', async () => {
      const s = await start();
      s.h.model.script(text('One.'), text('Two.'));
      answered(await ask(s, 'one', {}, MEMBER));
      answered(await ask(s, 'two', { clientId: 'client-0002' }, MEMBER));
      expect(outcome(await ask(s, 'three', { new: 'chat', clientId: 'client-0003' }, MEMBER))).toEqual([200, { answer: null, notice: 'limit' }]);
      expect(await conversations(s.h)).toBe(0);
    });

    it('waits for the details form', async () => {
      const s = await start({ pages: true, newcomers: true });
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(409);
      expect(await conversations(s.h)).toBe(0);
    });

    it('lost its access while the model worked', async () => {
      const s = await start();
      s.h.model.script(() => {
        s.h.revoke(TG.amina);
        return text('never shown');
      });
      expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
      expect(await conversations(s.h)).toBe(0);
    });

    it('failed after its question was stored', async () => {
      const s = await start();
      s.h.model.script(text('Two events, then.'));
      // The first id is the question's, the second the answer's.
      s.h.onStore('allocateChatMessageId', (n) => {
        if (n === 2) throw new Error('store unavailable');
      });
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(500);
      expect(await conversations(s.h)).toBe(0);
    });

    it('could not store its question', async () => {
      const s = await start();
      s.h.failStore('createConversation');
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(500);
      expect(s.h.model.requests).toEqual([]);
      expect(await conversations(s.h)).toBe(0);
    });
  });
});

describe('the same client id again', () => {
  it('returns the conversation it started, without asking again', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'));
    const first = await ask(s, 'plan January', { new: 'chat' });
    const again = await ask(s, 'plan January', { new: 'chat' });
    expect(answered(again)).toEqual(answered(first));
    expect(s.h.model.requests).toHaveLength(1);
    expect(await conversations(s.h)).toBe(1);
  });

  it('starts one conversation when two first sends race', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('A second answer.'));
    const [one, two] = (await Promise.all([ask(s, 'plan January', { new: 'chat' }), ask(s, 'plan January', { new: 'chat' })])).map(answered);
    expect(one!.conversation!.id).toBe(two!.conversation!.id);
    expect(s.h.model.requests).toHaveLength(1);
    expect(await conversations(s.h)).toBe(1);
  });

  it('starts one thread when two first sends race', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('A second answer.'));
    const [one, two] = (await Promise.all([1, 2].map(() => ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID })))).map(answered);
    expect(one!.conversation!.id).toBe(two!.conversation!.id);
    expect(s.h.model.requests).toHaveLength(1);
    expect(await conversations(s.h)).toBe(1);
  });

  it('comes back to the conversation it started when the first result is no longer held', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('As I said.'));
    const first = await started(s, 'plan January', { new: 'chat' });
    s.h.now.value = new Date(s.h.now.value.getTime() + 11 * 60_000);
    expect(await started(s, 'plan January', { new: 'chat' })).toEqual(first);
    expect(await conversations(s.h)).toBe(1);
  });

  it.each([
    ['its first result is still held', 0],
    ['its first result is no longer held', 11],
  ])('is refused once the conversation it started is deleted, while %s', async (_name, minutes) => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('never asked'));
    const { id } = await started(s, 'plan January', { new: 'chat' });
    await remove(s.h, id);
    s.h.now.value = new Date(s.h.now.value.getTime() + minutes * 60_000);
    expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('gives another person a conversation of their own', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('Three.'));
    const amina = await started(s, 'plan January', { new: 'chat' });
    const bek = await started(s, 'plan January', { new: 'chat' }, BEK);
    expect(bek.id).not.toBe(amina.id);
    expect(await textsIn(s, bek.id, BEK)).toEqual(['plan January', 'Three.']);
  });

  it.each([
    ['the main chat', {}],
    ['another conversation', { conversation: BOAT }],
    ['a new chat', { new: 'chat' }],
    ['a new thread', { new: 'thread', messageId: MAIN_ROW + 1 }],
  ])('is refused in %s after it was sent in one conversation', async (_name, body) => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'), text('never asked'));
    answered(await ask(s, 'when?', { conversation: TRIP }));
    expect(outcome(await ask(s, 'when?', body))).toEqual([400, { state: 'bad_request' }]);
    expect(s.h.model.requests).toHaveLength(1);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
  });
});

describe('two questions of one person at once', () => {
  it('run side by side in two conversations, each on its own rows', async () => {
    const s = await start();
    await seed(s.h);
    const trip = slow('By ferry.');
    const boat = slow('By boat.');
    // The two model calls may come in either order: each answers for the conversation it was given.
    s.h.model.repeat((request) => (given(request).includes('ferry trip answer') ? trip.step() : boat.step()));
    const sends = [ask(s, 'how do we travel there then?', { conversation: TRIP }), ask(s, 'what does it cost us then?', { conversation: BOAT, clientId: 'client-0002' })];
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(2));
    expect(s.h.model.requests.map(given).sort()).toEqual([
      ['ferry boat question', 'ferry boat answer'],
      ['ferry trip question', 'ferry trip answer'],
    ]);
    boat.finish();
    trip.finish();
    expect((await Promise.all(sends)).map((res) => answered(res).answer?.markdown)).toEqual(['By ferry.', 'By boat.']);
    expect((await textsIn(s, TRIP)).slice(2)).toEqual(['how do we travel there then?', 'By ferry.']);
    expect((await textsIn(s, BOAT)).slice(2)).toEqual(['what does it cost us then?', 'By boat.']);
  });

  it('show as running only in the conversation they were asked in', async () => {
    const s = await start();
    await seed(s.h);
    const trip = slow('By ferry.');
    s.h.model.script(trip.step);
    const running = async () =>
      Promise.all([{ conversation: TRIP }, { conversation: BOAT }, {}].map(async (body) => (JSON.parse((await call(s, 'changes', body)).body) as { answering?: true }).answering ?? false));
    const sent = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    expect(await running()).toEqual([true, false, false]);
    trip.finish();
    await sent;
    expect(await running()).toEqual([false, false, false]);
  });

  it('wait for each other in one conversation', async () => {
    const s = await start();
    await seed(s.h);
    const first = slow('By ferry.');
    s.h.model.script(first.step, text('At noon.'));
    const one = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const two = ask(s, 'when?', { conversation: TRIP, clientId: 'client-0002' });
    // The second question finds the lock taken: its turn has read the tier and waits.
    await call(s, 'changes', { conversation: TRIP });
    first.finish();
    await Promise.all([one, two]);
    expect(JSON.stringify(s.h.model.requests[1])).toContain('By ferry.');
  });

  it('leave Telegram free to answer while a conversation is busy', async () => {
    const s = await start();
    await seed(s.h);
    const trip = slow('By ferry.');
    s.h.model.repeat((request) => (given(request).includes('ferry trip answer') ? trip.step() : text('In the main chat.')));
    const sent = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    await s.h.send(privateText(TG.amina, 'and here?'));
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer', 'and here?', 'In the main chat.']);
    trip.finish();
    await sent;
  });

  it('count together against the daily limit', async () => {
    const s = await start();
    s.h.model.repeat(text('Fine.'));
    const results = await Promise.all(['client-0001', 'client-0002', 'client-0003'].map((clientId) => ask(s, 'how?', { new: 'chat', clientId }, MEMBER)));
    expect(results.map((res) => (JSON.parse(res.body) as Answered).notice ?? 'answered').sort()).toEqual(['answered', 'answered', 'limit']);
    expect(await conversations(s.h)).toBe(2);
  });
});

describe('a thread from a full answer', () => {
  const thread = (s: Started, question = 'who at night?', body: object = {}) => started(s, question, { new: 'thread', pageId: PAGE_ID, ...body });

  it('reads that answer and its own rows at every question, and nothing of the chat it came from', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const { id, ...named } = await thread(s, 'which ferry keeper works at night?');
    expect(named).toEqual({ kind: 'thread', title: 'which ferry keeper works at night?' });
    answered(await ask(s, 'and which ferry keeper by day?', { conversation: id, clientId: 'client-0002' }));
    const [first, second] = s.h.model.requests.map((request) => JSON.stringify(request));
    for (const request of [first, second]) {
      expect(request).toContain('Nilufar at night');
      expect(given(request)).toEqual([]);
    }
    expect(first).not.toContain('Nilufar.');
    expect(second).toContain('Nilufar.');
    expect(await textsIn(s, id)).toEqual(['which ferry keeper works at night?', 'Nilufar.', 'and which ferry keeper by day?', 'Otabek.']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('knows the answer and the chat it came from', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h));
    await exchange(s.h, TRIP, 900_011, 'keeper', AMINA, { pageId: PAGE_ID });
    s.h.model.script(text('Nilufar.'));
    const { id } = await thread(s, 'who at night?', { conversation: TRIP, messageId: 900_012 });
    expect(await conversation(s.h, id)).toMatchObject({ kind: 'thread', originPageId: PAGE_ID, originMessageId: 900_012, parentConversationId: TRIP });
    expect(JSON.parse((await call(s, 'history', { conversation: id })).body)).toMatchObject({
      conversation: { id, kind: 'thread', title: 'who at night?', parent: TRIP, pageId: PAGE_ID, messageId: 900_012, origin: 'Two keepers.\n\n- Nilufar at night\n- Otabek by day' },
    });
  });

  it('takes the page of an answer named by its message alone', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    await exchange(s.h, null, MAIN_ROW, 'keeper', AMINA, { pageId: PAGE_ID });
    s.h.model.script(text('Nilufar.'));
    const { id } = await started(s, 'who at night?', { new: 'thread', messageId: MAIN_ROW + 1 });
    expect((await conversation(s.h, id)).originPageId).toBe(PAGE_ID);
    expect(JSON.stringify(s.h.model.requests[0])).toContain('Nilufar at night');
  });

  it('offers only the local reads, at every question, and refuses any other tool', async () => {
    const s = await start({ webSearchDailyPerUser: 5 });
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), tool('create_reminder', { text: 'light', at: '2026-12-31T10:00' }), text('Not possible here.'));
    const { id } = await thread(s);
    answered(await ask(s, 'remind me', { conversation: id, clientId: 'client-0002' }));
    expect(s.h.model.requests).toHaveLength(3);
    for (const request of s.h.model.requests) for (const offered of request.tools ?? []) expect([...FOLLOW_UP_TOOLS]).toContain('name' in offered ? offered.name : '');
    expect(s.h.model.toolResults(2)[0]!.is_error).toBe(true);
    expect(s.h.tg.cardsIn(AMINA)).toEqual([]);
  });

  it('takes no files', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'));
    const { id } = await thread(s);
    const fileId = await uploaded(s, 'plan', id);
    expect((await ask(s, 'and this?', { conversation: id, files: [fileId], clientId: 'client-0002' })).status).toBe(400);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it.each([
    ['another person’s', { chatId: BEK, askerId: BEK }],
    ['another person’s, posted to a group of the asker', { chatId: GROUP_ID, askerId: BEK, posted: true }],
    ['expired', { createdAt: new Date(0) }],
    ['drawn from a chat the asker is not in', { sourceChatIds: [MEMBERS] }],
  ] as [string, Partial<AnswerPage>][])('is not started from a page that is %s', async (_name, over) => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    await s.h.rawStore.createAnswerPage(page(s.h, over));
    expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
    expect(await conversations(s.h)).toBe(0);
  });

  it('is not there after its page closed while the model worked', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(() => {
      s.h.tg.setStatus(MEMBERS, AMINA, 'left');
      return text('never shown');
    });
    expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
    expect(await conversations(s.h)).toBe(0);
  });

  describe('whose page no longer opens', () => {
    async function closed(over: Partial<AnswerPage>, close: (h: Harness) => void): Promise<{ s: Started; id: string }> {
      const s = await start();
      s.h.tg.setStatus(MEMBERS, AMINA, 'member');
      await s.h.rawStore.createAnswerPage(page(s.h, over));
      s.h.model.script(text('Nilufar.'), text('never shown'));
      const { id } = await thread(s);
      close(s.h);
      return { s, id };
    }

    it.each([
      ['the asker left a group it was drawn from', { sourceChatIds: [MEMBERS] }, (h: Harness) => h.tg.setStatus(MEMBERS, AMINA, 'left')],
      ['it expired', {}, (h: Harness) => (h.now.value = new Date(h.now.value.getTime() + 29 * DAY))],
    ] as [string, Partial<AnswerPage>, (h: Harness) => void][])('since %s says so, asks no model and shows none of its rows', async (_name, over, close) => {
      const { s, id } = await closed(over, close);
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
      expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(REMOVED);
      expect(s.h.model.requests).toHaveLength(1);
    });

    it('neither posts nor replays what it answered', async () => {
      const { s, id } = await closed({ sourceChatIds: [MEMBERS] }, (h) => h.tg.setStatus(MEMBERS, AMINA, 'left'));
      const [answer] = (await s.h.app.answerDeps.memory.dmHistory(AMINA, id, 'exec')).filter((row) => row.bot);
      expect(outcome(await call(s, 'post', { conversation: id, answerId: answer!.messageId, targetChatId: GROUP_ID }))).toEqual(REMOVED);
      expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
    });

    it('posts nothing when it closes while an answer is on its way to a group', async () => {
      const { s, id } = await closed({ sourceChatIds: [MEMBERS] }, () => undefined);
      const [answer] = (await s.h.app.answerDeps.memory.dmHistory(AMINA, id, 'exec')).filter((row) => row.bot);
      // The answer is read once the page has opened.
      s.h.onStore('getChatMessage', () => s.h.tg.setStatus(MEMBERS, AMINA, 'left'));
      expect(outcome(await call(s, 'post', { conversation: id, answerId: answer!.messageId, targetChatId: GROUP_ID }))).toEqual(REFUSED);
      expect(s.h.tg.calls.filter((made) => made.method === 'sendMessage' && made.payload['chat_id'] === GROUP_ID)).toEqual([]);
    });

    it('is refused as ever to a person without a tier', async () => {
      const { s, id } = await closed({}, (h) => {
        h.revoke(TG.amina);
        h.tg.setStatus(MEMBERS, AMINA, 'left');
      });
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(REFUSED);
      expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(REFUSED);
    });

    it('says so when it closes while the model works, and keeps nothing of the question', async () => {
      const s = await start();
      s.h.tg.setStatus(MEMBERS, AMINA, 'member');
      await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
      s.h.model.script(text('Nilufar.'), () => {
        s.h.tg.setStatus(MEMBERS, AMINA, 'left');
        return text('never shown');
      });
      const { id } = await thread(s);
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
      expect((await s.h.app.answerDeps.memory.dmHistory(AMINA, id, 'exec')).map((row) => row.text)).toEqual(['who at night?', 'Nilufar.']);
    });
  });

  it('without `new` stays a follow-up in the main chat', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'));
    expect(answered(await ask(s, 'who at night?', { pageId: PAGE_ID }))).not.toHaveProperty('conversation');
    expect(await textsIn(s, null)).toEqual(['who at night?', 'Nilufar.']);
    expect(await conversations(s.h)).toBe(0);
  });
});

describe('a thread from a short answer', () => {
  it('reads that answer’s text and nothing else of the chat it came from', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'), text('At two.'));
    const { id } = await started(s, 'which ferry question did we settle?', { new: 'thread', messageId: TRIP_ROW + 1, conversation: TRIP });
    answered(await ask(s, 'and which ferry goes back?', { conversation: id, clientId: 'client-0002' }));
    expect(s.h.model.requests.map(given)).toEqual([['ferry trip answer'], ['ferry trip answer']]);
    for (const offered of s.h.model.requests[1]!.tools ?? []) expect([...FOLLOW_UP_TOOLS]).toContain('name' in offered ? offered.name : '');
  });

  it.each([
    ['a question', TRIP_ROW],
    ['a message of another conversation', BOAT_ROW + 1],
    ['a card', 900_022],
    ['a message that is not stored', 900_099],
  ])('is not started from %s', async (_name, messageId) => {
    const s = await start();
    await seed(s.h);
    await exchange(s.h, TRIP, 900_021, 'card', AMINA, { card: true });
    expect(outcome(await ask(s, 'and back?', { new: 'thread', messageId, conversation: TRIP }))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
  });

  it('is not started from an answer that names another page', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h));
    expect(outcome(await ask(s, 'and back?', { new: 'thread', messageId: MAIN_ROW + 1, pageId: PAGE_ID }))).toEqual(REFUSED);
  });

  it('closes once that answer is gone', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const { id } = await started(s, 'when?', { new: 'thread', messageId: MAIN_ROW + 1 });
    await s.h.rawStore.deleteChatMessage(AMINA, null, MAIN_ROW + 1);
    expect(outcome(await ask(s, 'and back?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('closes with the conversation that answer is in', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const { id } = await started(s, 'when?', { new: 'thread', messageId: TRIP_ROW + 1, conversation: TRIP });
    await remove(s.h, TRIP);
    expect(outcome(await ask(s, 'and back?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('inside a thread closes with the page that thread was drawn from', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(text('Nilufar.'), text('Since May.'));
    const outer = answered(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }));
    const inner = await started(s, 'since when?', { new: 'thread', messageId: outer.answer!.id, conversation: outer.conversation!.id, clientId: 'client-0002' });
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect(outcome(await ask(s, 'and before?', { conversation: inner.id, clientId: 'client-0003' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(2);
  });
});

describe('a conversation deleted while its question is answered', () => {
  it('keeps neither the answer nor the question', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(async () => {
      await remove(s.h, TRIP);
      return text('never kept');
    });
    expect(outcome(await ask(s, 'when?', { conversation: TRIP }))).toEqual(REFUSED);
    expect((await s.h.app.answerDeps.memory.dmHistory(AMINA, TRIP, 'exec')).map((row) => row.text)).toEqual(['ferry trip question', 'ferry trip answer']);
  });

  it('neither stores nor returns an answer that was ready just before', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('never kept'));
    // The first id is the question's, the second the answer's.
    s.h.onStore('allocateChatMessageId', async (n) => {
      if (n === 2) await remove(s.h, TRIP);
    });
    expect(outcome(await ask(s, 'when?', { conversation: TRIP }))).toEqual(REFUSED);
    expect((await s.h.app.answerDeps.memory.dmHistory(AMINA, TRIP, 'exec')).map((row) => row.text)).toEqual(['ferry trip question', 'ferry trip answer', 'when?']);
  });

  it('is not started again by a retry of its first question', async () => {
    const s = await start();
    s.h.model.script(async () => {
      const [id] = usingPrisma() ? (await testPrisma().conversation.findMany()).map((row) => row.id) : [...(s.h.rawStore as MemoryStore).conversations.keys()];
      await remove(s.h, id!);
      return text('never kept');
    }, text('never asked'));
    expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
    expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('asks no model for a question that waited behind the running one', async () => {
    const s = await start();
    await seed(s.h);
    const first = slow('By ferry.');
    s.h.model.script(first.step, text('never asked'));
    const one = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const lookups = s.h.storeCalls.filter((name) => name === 'getConversation').length;
    const two = ask(s, 'when?', { conversation: TRIP, clientId: 'client-0002' });
    await vi.waitFor(() => expect(s.h.storeCalls.filter((name) => name === 'getConversation').length).toBeGreaterThan(lookups));
    await remove(s.h, TRIP);
    first.finish();
    expect((await Promise.all([one, two])).map(outcome)).toEqual([REFUSED, REFUSED]);
    expect(s.h.model.requests).toHaveLength(1);
  });
});

describe('a card asked for in a new chat', () => {
  it('is a message of the main chat, and the new chat keeps the question', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${GROUP_ID}:77` }), text('The card is in Telegram.'));
    await s.h.rawStore.recordChatMessage({ chatId: GROUP_ID, conversationId: null, threadId: null, messageId: 77, senderId: BEK, senderName: 'Bek', chatTitle: 'Team', date: s.h.now.value, text: 'The ferry leaves at noon.' });
    const sent = answered(await ask(s, 'save that', { new: 'chat' }));
    expect(sent).toMatchObject({ answer: null, notice: 'card_in_chat' });
    expect(s.h.tg.cardsIn(AMINA)).toHaveLength(1);
    expect(await textsIn(s, sent.conversation!.id)).toEqual(['save that']);
    expect(await textsIn(s, null)).toHaveLength(3);
  });
});

describe('a file or a recording', () => {
  it('is used only in the conversation it was sent for', async () => {
    const s = await start();
    await seed(s.h);
    const fileId = await uploaded(s, 'secret plan', TRIP);
    s.h.model.script(text('A plan.'));
    for (const body of [{ conversation: BOAT }, {}, { new: 'chat' }]) expect(outcome(await ask(s, 'what is it?', { ...body, files: [fileId] }))).toEqual([410, { state: 'files_gone' }]);
    expect(answered(await ask(s, 'what is it?', { conversation: TRIP, files: [fileId] })).answer?.markdown).toBe('A plan.');
  });

  it('can be asked about again in the new chat it started when a fixed line was the answer', async () => {
    const s = await start();
    const fileId = await uploaded(s, 'secret plan');
    s.h.model.script(new Error('model down'), text('A plan.'));
    const first = answered(await ask(s, 'what is it?', { new: 'chat', files: [fileId] }));
    expect(first).toMatchObject({ filesKept: true });
    const again = answered(await ask(s, 'what is it?', { conversation: first.conversation!.id, files: [fileId], clientId: 'client-0002' }));
    expect(again.answer?.markdown).toBe('A plan.');
    expect(JSON.stringify(s.h.model.requests.at(-1))).toContain('secret plan');
  });

  it('stays when all files of another conversation are given up', async () => {
    const s = await start();
    await seed(s.h);
    const fileId = await uploaded(s, 'secret plan', TRIP);
    expect((await call(s, 'unload', { conversation: BOAT })).status).toBe(200);
    expect((await call(s, 'unload', {})).status).toBe(200);
    s.h.model.script(text('A plan.'));
    expect((await ask(s, 'what is it?', { conversation: TRIP, files: [fileId] })).status).toBe(200);
  });

  it('is asked with only in the conversation it was spoken for', async () => {
    const s = await start(heard('where is the ladder?'));
    await seed(s.h);
    expect((await speak(s, { 'x-conversation': TRIP })).status).toBe(200);
    expect((await speak(s, { 'x-conversation': BOAT })).status).toBe(400);
    const say = (body: object) => call(s, 'send', { voice: true, clientId: 'client-0001', ...body });
    expect(outcome(await say({ conversation: BOAT }))).toEqual([409, { state: 'voice_gone' }]);
    expect(outcome(await say({}))).toEqual([409, { state: 'voice_gone' }]);
    s.h.model.script(text('In the shed.'));
    expect((await say({ conversation: TRIP })).status).toBe(200);
  });
});
