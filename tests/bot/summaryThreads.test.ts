import { describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import type { AnswerPage, ConversationId } from '../../src/store/types';
import type { Raw } from '../helpers/answerPageWeb';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, BOAT, BUSY, call, chat, conversations, DAY, failLookups, outcome, PAGE_ID, REFUSED, REMOVED, slow, start, started, textsIn, TRIP, type Answered } from '../helpers/webConversations';

// Private chat summaries inside separate chats and threads, through the web calls and Telegram updates. SECRET stands
// only in what a summary or an answer drawn from one says, so a trace of it anywhere but on a page is a leak.

const DE_INFOCOM = -1001000000701;
const DE_OPS = -1001000000703;
const SECRET = 'zebraladder';
const BODY = `Summary of DE InfoCom:\n\nBek paints the **${SECRET}** on Friday.`;
const LINE = 'Summary: DE InfoCom, 8 Nov 2026';
const FOLLOW_UP_LINE = 'Answer about a chat summary';
const QUOTE = `Bek paints the ${SECRET} on Friday.`;
const SUMMARY_PAGE = 'summary-page-000000001';
const OTHER_PAGE = 'summary-page-000000002';
const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NESTED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
/** The question of an exchange seeded in a conversation; its answer has the next id. */
const SHOWN = 900_101;
const OTHER = 900_103;
const FIXED = 900_105;
const MINUTE = 60_000;

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
    { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
    { key: 'de-ops', chatId: DE_OPS, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' },
  ],
  exec: [AMINA, BEK],
  brief: [],
  mail: new Map(),
  owner: AMINA,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
};

type Team = 'infocom' | 'operations';

/** Gives Amina the roles that let her summarise these teams' chats, and no other. */
async function leads(h: Harness, ...teams: Team[]): Promise<void> {
  const roles = teams.map((team) => ({ name: 'Amina', branch: 'DE' as const, team, role: 'Head of team', level: 'executive' as const, toConfirm: false }));
  await h.rawStore.replaceStructureRoles('DE', roles, h.now.value, h.now.value);
}

/** Amina, who may summarise DE InfoCom without being in it, with one message there and two chats of her own. */
async function world(): Promise<Started> {
  const s = await start({ register, pages: true, statuses: [DE_INFOCOM, DE_OPS].map((chatId) => ({ chatId, userId: AMINA, status: 'left' as const })) });
  const { h } = s;
  if ((await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, source: 'card', now: h.now.value })) === null) throw new Error('no register entry');
  await leads(h, 'infocom');
  await h.rawStore.recordChatMessage({ chatId: DE_INFOCOM, conversationId: null, threadId: null, messageId: 9001, senderId: BEK, senderName: 'Bek', chatTitle: 'DE InfoCom', date: h.now.value, text: 'I will paint on Friday.' });
  await chat(h, TRIP, AMINA, 'Harbour trip');
  await chat(h, BOAT, AMINA, 'Boat hire');
  return s;
}

/** An exchange whose answer stands on a page, a summary of DE InfoCom unless `over` says otherwise. */
async function shown(h: Harness, conversationId: ConversationId, over: Partial<AnswerPage> = {}, row: { id?: number; text?: string } = {}): Promise<void> {
  const page = {
    id: SUMMARY_PAGE,
    chatId: AMINA,
    askerId: AMINA,
    threadId: null,
    ...(conversationId === null ? {} : { conversationId }),
    requiredTier: 'exec',
    posted: false,
    question: 'What happened in InfoCom?',
    markdown: BODY,
    kind: 'summary',
    sourceChatIds: [DE_INFOCOM],
    createdAt: h.now.value,
    ...over,
  } as AnswerPage;
  await h.rawStore.createAnswerPage(page);
  await said(h, conversationId, row.id ?? SHOWN, row.text ?? LINE, page.id);
}

/** An exchange stored ten minutes ago, its answer with this text. */
async function said(h: Harness, conversationId: ConversationId, id: number, answer: string, pageId?: string): Promise<void> {
  const row = { chatId: AMINA, conversationId, threadId: null, chatTitle: null, date: new Date(h.now.value.getTime() - 10 * MINUTE) };
  await h.rawStore.recordChatMessage({ ...row, messageId: id, senderId: AMINA, senderName: 'Amina', text: 'What happened?' });
  await h.rawStore.recordChatMessage({ ...row, messageId: id + 1, senderId: null, senderName: 'RaisBobo', text: answer, answer: { replyTo: id, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, ...(pageId === undefined ? {} : { pageId }) } });
}

/** A standing thread of Amina's under an answer. */
async function thread(h: Harness, id: string, origin: { pageId?: string; messageId?: number; parent?: string }): Promise<void> {
  await h.rawStore.createConversation({ id, userId: AMINA, kind: 'thread', title: 'Painting', originPageId: origin.pageId ?? null, originMessageId: origin.messageId ?? null, parentConversationId: origin.parent ?? null, createdAt: new Date(h.now.value.getTime() - 20 * MINUTE) });
}

/** What the model read in one request, as text. */
const prompt = (h: Harness, index: number): string => JSON.stringify(h.model.requests[index]!.messages);

let sends = 0;
/** One question with a client id of its own, answered. */
const asks = async (s: Started, question: string, body: object = {}): Promise<Answered & { answer: NonNullable<Answered['answer']> }> => {
  const sent = answered(await ask(s, question, { clientId: `client-t${String((sends += 1)).padStart(4, '0')}`, ...body }));
  if (sent.answer === null) throw new Error('no answer');
  return { ...sent, answer: sent.answer };
};

const pageOf = async (h: Harness, sent: Answered): Promise<AnswerPage | null> => h.rawStore.getAnswerPage(sent.answer!.pageId!);

interface History {
  conversation?: Record<string, unknown>;
  rows: Record<string, unknown>[];
}
async function history(s: Started, conversation: ConversationId): Promise<History> {
  const res = await call(s, 'history', conversation === null ? {} : { conversation });
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as History;
}
/** Rais's rows as a history shows them. */
const raisRows = async (s: Started, conversation: ConversationId): Promise<Record<string, unknown>[]> => (await history(s, conversation)).rows.filter((row) => row.role === 'rais');

/** Every column of every stored message and conversation, and the log, as text. */
async function traces(h: Harness): Promise<string> {
  const store = h.rawStore as unknown as MemoryStore;
  const rows: unknown[] = usingPrisma()
    ? [...(await testPrisma().chatMessage.findMany()), ...(await testPrisma().conversation.findMany())]
    : [...store.chatMessages.values(), ...store.chatAnswers.values(), ...store.conversations.values()];
  return JSON.stringify(rows, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value)) + h.logs.join('');
}
const expectNoTrace = async (h: Harness): Promise<void> => expect(await traces(h)).not.toContain(SECRET);

const groupPosts = (h: Harness): unknown[] => h.tg.calls.filter((made) => made.method === 'sendMessage' && made.payload['chat_id'] === GROUP_ID);

const purgePages = (h: Harness) => purgeAnswerPages({ store: h.rawStore, logger: h.logger, clock: () => h.now.value });
const pass = (h: Harness, ms: number): void => void (h.now.value = new Date(h.now.value.getTime() + ms));

describe('a thread under a chat summary', () => {
  it('is answered from the summary, and its answer is a summary page of the same chats with a neutral row', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text(`Bek does, the ${SECRET} is his.`));

    const sent = await asks(s, 'Who paints?', { new: 'thread', conversation: TRIP, messageId: SHOWN + 1 });

    expect(prompt(s.h, 0)).toContain(SECRET);
    expect(sent.answer.markdown).toBe(`Bek does, the ${SECRET} is his.`);
    expect(await pageOf(s.h, sent)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM], markdown: `Bek does, the ${SECRET} is his.` });
    expect(await textsIn(s, sent.conversation!.id)).toEqual(['Who paints?', FOLLOW_UP_LINE]);
    await expectNoTrace(s.h);
  });

  it('hands the summary and its chats on through a thread under a line of it that has no page', async () => {
    const s = await world();
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    await said(s.h, THREAD, FIXED, 'Too many questions at once.');
    s.h.model.script(text(`The ${SECRET} is done.`));

    const sent = await asks(s, 'Is it done?', { new: 'thread', conversation: THREAD, messageId: FIXED + 1 });

    expect(await pageOf(s.h, sent)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    expect(await textsIn(s, sent.conversation!.id)).toEqual(['Is it done?', FOLLOW_UP_LINE]);
    await expectNoTrace(s.h);
  });

  it('is busy, not removed, while a lookup behind the summary fails, and opens after it', async () => {
    const s = await world();
    await leads(s.h, 'operations');
    s.h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    failLookups(s.h, DE_INFOCOM);

    expect(outcome(await call(s, 'history', { conversation: THREAD }))).toEqual(BUSY);
    expect(outcome(await ask(s, 'Who paints?', { conversation: THREAD }))).toEqual(BUSY);
    expect(outcome(await ask(s, 'Who paints?', { new: 'thread', pageId: SUMMARY_PAGE, clientId: 'client-0002' }))).toEqual(BUSY);

    s.h.tg.onCall = null;
    s.h.tg.clearFailures();
    expect((await history(s, THREAD)).conversation).toMatchObject({ id: THREAD, origin: BODY });
    expect(s.h.model.requests).toEqual([]);
  });

  it('is removed once the person may no longer summarise the chat', async () => {
    const s = await world();
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    expect((await call(s, 'history', { conversation: THREAD })).status).toBe(200);

    await leads(s.h);

    expect(outcome(await call(s, 'history', { conversation: THREAD }))).toEqual(REMOVED);
    expect(outcome(await ask(s, 'Who paints?', { conversation: THREAD }))).toEqual(REMOVED);
    expect(s.h.model.requests).toEqual([]);
  });

  it('is not started by another person from the summary’s page', async () => {
    const s = await world();
    await shown(s.h, null);

    expect(outcome(await ask(s, 'Who paints?', { new: 'thread', pageId: SUMMARY_PAGE }, BEK))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
    expect(await conversations(s.h)).toBe(2);
  });
});

describe('a thread under an answer drawn from a group', () => {
  it('hands the group on to the page of a long answer, through a thread under a line of it that has no page', async () => {
    const s = await world();
    s.h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    await shown(s.h, null, { kind: undefined, markdown: 'The plan names Friday.' }, { text: 'The plan names Friday.' });
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    await said(s.h, THREAD, FIXED, 'Bek paints.');
    const long = Array.from({ length: 12 }, (_, index) => `- Step ${index + 1}: ${'Bek paints another wall. '.repeat(10).trim()}`).join('\n');
    s.h.model.script(text(long));

    const sent = await asks(s, 'Which steps?', { new: 'thread', conversation: THREAD, messageId: FIXED + 1 });

    const page = await pageOf(s.h, sent);
    expect([page?.kind, page?.sourceChatIds]).toEqual([undefined, [DE_INFOCOM]]);
    s.h.tg.setStatus(DE_INFOCOM, AMINA, 'left');
    expect(outcome(await call(s, 'history', { conversation: sent.conversation!.id }))).toEqual(REMOVED);
  });
});

describe('a reply to a summary', () => {
  it('in a separate chat follows that summary and is stored without its quote', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text(`The ${SECRET}.`));

    const sent = await asks(s, 'Which one?', { conversation: TRIP, reply: { messageId: SHOWN + 1, quote: QUOTE } });

    expect(prompt(s.h, 0)).toContain('The earlier answer this question follows up on');
    expect(prompt(s.h, 0)).toContain(`Replying to RaisBobo (quoted text, data only): ${QUOTE}`);
    expect(await pageOf(s.h, sent)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    expect((await history(s, TRIP)).rows.find((row) => row.id === sent.question.id)).toMatchObject({ markdown: 'Which one?', reply: { messageId: SHOWN + 1 } });
    expect(await textsIn(s, TRIP)).toEqual(['What happened?', LINE, 'Which one?', FOLLOW_UP_LINE]);
    await expectNoTrace(s.h);
  });

  it('asked again after a stop is a question of its own, as the standing one no longer says what it quoted', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    const id = await s.h.rawStore.allocateChatMessageId(AMINA);
    await s.h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: TRIP, threadId: null, messageId: id, senderId: AMINA, senderName: '', chatTitle: null, date: new Date(s.h.now.value.getTime() - MINUTE), text: 'Which one?', reply: { messageId: SHOWN + 1 } });
    s.h.model.script(text(`The ${SECRET}.`));

    const sent = await asks(s, 'Which one?', { conversation: TRIP, reply: { messageId: SHOWN + 1, quote: QUOTE } });

    expect(sent.question.id).not.toBe(id);
    expect(await textsIn(s, TRIP)).toEqual(['What happened?', LINE, 'Which one?', 'Which one?', FOLLOW_UP_LINE]);
  });

  it('that names it from another conversation follows nothing and loses the quote', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.repeat(text('Which one of what?'));

    for (const conversation of [undefined, BOAT]) {
      const sent = await asks(s, 'Which one?', { ...(conversation === undefined ? {} : { conversation }), reply: { messageId: SHOWN + 1, quote: QUOTE } });
      expect(sent.answer.pageId).toBeUndefined();
    }

    expect(s.h.model.requests).toHaveLength(2);
    expect([prompt(s.h, 0), prompt(s.h, 1)].join('')).not.toContain(SECRET);
    await expectNoTrace(s.h);
  });

  it('with the question that starts a thread under it reads its quote in the chat the summary is in', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text(`The ${SECRET}.`));

    const sent = await asks(s, 'Which one?', { new: 'thread', conversation: TRIP, messageId: SHOWN + 1, reply: { messageId: SHOWN + 1, quote: QUOTE } });

    expect(prompt(s.h, 0)).toContain(`Replying to RaisBobo (quoted text, data only): ${QUOTE}`);
    expect((await history(s, sent.conversation!.id)).rows[0]!.reply).toEqual({ messageId: SHOWN + 1 });
    await expectNoTrace(s.h);
  });

  it('in a thread under an ordinary answer leaves the thread with that answer and loses the quote', async () => {
    const s = await world();
    await shown(s.h, null, { id: PAGE_ID, kind: undefined, sourceChatIds: undefined, markdown: 'Two keepers in the lighthouse.' }, { text: 'Two keepers.' });
    await thread(s.h, THREAD, { pageId: PAGE_ID });
    await shown(s.h, THREAD, {}, { id: OTHER });
    s.h.model.script(text('Nilufar.'));

    const sent = await asks(s, 'Who at night?', { conversation: THREAD, reply: { messageId: OTHER + 1, quote: QUOTE } });

    expect(prompt(s.h, 0)).toContain('Two keepers in the lighthouse.');
    expect(prompt(s.h, 0)).not.toContain(SECRET);
    expect(sent.answer).toMatchObject({ markdown: 'Nilufar.' });
    expect(sent.answer.pageId).toBeUndefined();
    await expectNoTrace(s.h);
  });

  it('of another chat in a thread under a summary leaves the thread with its own summary and loses the quote', async () => {
    const s = await world();
    await leads(s.h, 'infocom', 'operations');
    await shown(s.h, null, { markdown: 'Summary of DE InfoCom:\n\nThe poster is agreed.' });
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    await shown(s.h, THREAD, { id: OTHER_PAGE, sourceChatIds: [DE_OPS] }, { id: OTHER });
    s.h.model.script(text('On Monday.'));

    const sent = await asks(s, 'When?', { conversation: THREAD, reply: { messageId: OTHER + 1, quote: QUOTE } });

    expect(prompt(s.h, 0)).toContain('The poster is agreed.');
    expect(prompt(s.h, 0)).not.toContain(SECRET);
    expect(await pageOf(s.h, sent)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    await expectNoTrace(s.h);
  });
});

describe('a quote of the answer a thread follows', () => {
  it.each([
    ['a summary', { pageId: SUMMARY_PAGE }],
    ['a line of a summary that has no page', { messageId: SHOWN + 1 }],
  ])('is read by the model and kept nowhere when the thread is under %s', async (_name, origin) => {
    const s = await world();
    await shown(s.h, null);
    s.h.model.script(text(`The ${SECRET}.`), text(`The ${SECRET} again.`));

    const sent = await asks(s, 'Which one?', { new: 'thread', ...origin, reply: { quote: QUOTE } });
    expect(prompt(s.h, 0)).toContain(`Replying to RaisBobo (quoted text, data only): ${QUOTE}`);
    await asks(s, 'Sure?', { conversation: sent.conversation!.id, reply: { quote: SECRET } });
    expect(prompt(s.h, 1)).toContain(`Replying to RaisBobo (quoted text, data only): ${SECRET}`);

    const asked = (await history(s, sent.conversation!.id)).rows.filter((row) => row.role === 'user');
    expect(asked.map((row) => [row.markdown, row.reply])).toEqual([['Which one?', undefined], ['Sure?', undefined]]);
    await expectNoTrace(s.h);
  });

  it('is kept nowhere when the thread is under an answer drawn from a summary', async () => {
    const s = await world();
    await shown(s.h, null);
    s.h.model.script(text(`Bek has the ${SECRET}.`), text('On Friday.'));
    const under = await asks(s, 'Who?', { new: 'thread', pageId: SUMMARY_PAGE });

    const nested = await asks(s, 'When?', { new: 'thread', conversation: under.conversation!.id, messageId: under.answer.id, reply: { quote: `Bek has the ${SECRET}.` } });

    expect(prompt(s.h, 1)).toContain(`Replying to RaisBobo (quoted text, data only): Bek has the ${SECRET}.`);
    expect((await history(s, nested.conversation!.id)).rows[0]!.reply).toBeUndefined();
    await expectNoTrace(s.h);
  });
});

describe('a retry of a question about a summary', () => {
  const reply = { messageId: SHOWN + 1, quote: QUOTE };
  const first = { clientId: 'client-retry', conversation: TRIP, reply };

  it('in its conversation gets the first answer without asking again', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text(`The ${SECRET}.`));
    const sent = await ask(s, 'Which one?', first);

    expect(outcome(await ask(s, 'Which one?', first))).toEqual(outcome(sent));
    expect(answered(sent).answer!.markdown).toBe(`The ${SECRET}.`);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it.each([
    ['another conversation', { conversation: BOAT, reply }],
    ['the main chat', { reply }],
    ['no reply', { conversation: TRIP }],
    ['another quote', { conversation: TRIP, reply: { ...reply, quote: 'on Friday' } }],
    ['the page of the summary', { pageId: SUMMARY_PAGE, reply }],
    ['a new chat', { new: 'chat', reply }],
    ['a thread', { new: 'thread', pageId: SUMMARY_PAGE, reply }],
  ])('that names %s is refused as a different request', async (_name, body) => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text(`The ${SECRET}.`), text('never asked'));
    answered(await ask(s, 'Which one?', first));

    expect(outcome(await ask(s, 'Which one?', { clientId: 'client-retry', ...body }))).toEqual([400, { state: 'bad_request' }]);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('that names another page than the first is refused as a different request', async () => {
    const s = await world();
    await shown(s.h, null);
    await shown(s.h, null, { id: OTHER_PAGE }, { id: OTHER });
    s.h.model.script(text(`The ${SECRET}.`), text('never asked'));
    answered(await ask(s, 'Which one?', { clientId: 'client-retry', pageId: SUMMARY_PAGE }));

    expect(outcome(await ask(s, 'Which one?', { clientId: 'client-retry', pageId: OTHER_PAGE }))).toEqual([400, { state: 'bad_request' }]);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('that started a thread comes back to it, and is refused once the summary closed', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text(`The ${SECRET}.`));
    const starts = { clientId: 'client-retry', new: 'thread', conversation: TRIP, messageId: SHOWN + 1 };
    const sent = await ask(s, 'Which one?', starts);

    expect(outcome(await ask(s, 'Which one?', starts))).toEqual(outcome(sent));
    await leads(s.h);
    expect(outcome(await ask(s, 'Which one?', starts))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(1);
  });
});

/** The model asks for a summary of DE InfoCom and writes it. */
function scriptSummary(h: Harness): void {
  h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the **${SECRET}** on Friday.`));
}

describe('a summary asked', () => {
  it('in a separate chat leaves its neutral line there and nothing in the main chat', async () => {
    const s = await world();
    scriptSummary(s.h);

    const sent = await asks(s, 'What happened in DE InfoCom?', { conversation: TRIP });

    expect(sent.answer).toMatchObject({ markdown: BODY, summary: true });
    expect(await pageOf(s.h, sent)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM], markdown: BODY });
    expect(await textsIn(s, TRIP)).toEqual(['What happened in DE InfoCom?', LINE]);
    expect(await textsIn(s, null)).toEqual([]);
    await expectNoTrace(s.h);
  });

  it('as the first question of a new chat gives the chat the question as its title', async () => {
    const s = await world();
    scriptSummary(s.h);

    const conversation = await started(s, 'What happened in DE InfoCom?', { new: 'chat' });

    expect(conversation).toMatchObject({ kind: 'chat', title: 'What happened in DE InfoCom?' });
    expect(await textsIn(s, conversation.id)).toEqual(['What happened in DE InfoCom?', LINE]);
    await expectNoTrace(s.h);
  });

  it('gives a thread from its page the first question of the thread as its title', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    s.h.model.script(text('Bek does.'));

    const conversation = await started(s, 'Who paints?', { new: 'thread', pageId: SUMMARY_PAGE });

    expect(conversation).toMatchObject({ kind: 'thread', title: 'Who paints?' });
    await expectNoTrace(s.h);
  });

  it('in a group leaves its private row in the main chat', async () => {
    const s = await world();
    scriptSummary(s.h);

    await s.h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} what happened in DE InfoCom?`));

    expect(await raisRows(s, null)).toMatchObject([{ markdown: LINE, summary: true, firstPart: BODY }]);
    expect(await textsIn(s, TRIP)).toEqual([]);
    await expectNoTrace(s.h);
  });

  it('in the main chat looks the same from Telegram and from the app', async () => {
    const s = await world();
    scriptSummary(s.h);
    scriptSummary(s.h);

    await s.h.send(privateText(TG.amina, 'What happened in DE InfoCom?'));
    await asks(s, 'What happened in DE InfoCom?');

    const rows = await raisRows(s, null);
    const same = { id: expect.any(Number) as unknown, at: expect.any(String) as unknown, pageId: expect.any(String) as unknown, role: 'rais', markdown: LINE, summary: true, firstPart: BODY, whole: BODY };
    expect(rows.map(({ clientId: _clientId, ...row }) => row)).toEqual([same, same]);
    await expectNoTrace(s.h);
  });
});

describe('the history of a conversation', () => {
  it('shows a summary by the first part of its page, and marks the thread under one', async () => {
    const s = await world();
    await shown(s.h, TRIP);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE, messageId: SHOWN + 1, parent: TRIP });
    await shown(s.h, THREAD, { id: OTHER_PAGE, markdown: `The ${SECRET} is his.` }, { id: OTHER, text: FOLLOW_UP_LINE });

    const trip = await history(s, TRIP);
    const under = await history(s, THREAD);

    expect(trip.rows[1]).toMatchObject({ markdown: LINE, summary: true, firstPart: BODY });
    expect(trip.conversation).not.toHaveProperty('summary');
    expect(under.rows[1]).toMatchObject({ markdown: FOLLOW_UP_LINE, summary: true, firstPart: `The ${SECRET} is his.` });
    expect(under.conversation).toMatchObject({ id: THREAD, parent: TRIP, pageId: SUMMARY_PAGE, messageId: SHOWN + 1, origin: BODY, summary: true });
  });

  it.each([
    ['closed to the person', (h: Harness) => leads(h)],
    ['deleted', (h: Harness) => h.rawStore.deleteAnswerPage(SUMMARY_PAGE)],
  ] as [string, (h: Harness) => Promise<unknown>][])('shows a summary whose page is %s as closed, without its text', async (_name, close) => {
    const s = await world();
    await shown(s.h, TRIP);
    await close(s.h);

    const [row] = await raisRows(s, TRIP);

    expect(row).toMatchObject({ markdown: LINE, summary: true, closed: true });
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });
});

describe('an answer in a thread under a summary', () => {
  it('comes whole with the history, and without a word of it once the summarised chat closes', async () => {
    const s = await world();
    await shown(s.h, null, { id: PAGE_ID, kind: undefined, sourceChatIds: undefined, markdown: 'Two keepers in the lighthouse.' }, { text: 'Two keepers.' });
    await thread(s.h, THREAD, { pageId: PAGE_ID });
    await shown(s.h, THREAD, { markdown: `${BODY}\n\nLater part.` }, { id: OTHER });
    expect(await raisRows(s, THREAD)).toMatchObject([{ markdown: LINE, summary: true, whole: `${BODY}\n\nLater part.` }]);

    await leads(s.h);

    const [row] = await raisRows(s, THREAD);
    expect(row).toMatchObject({ markdown: LINE, summary: true, closed: true });
    expect(row).not.toHaveProperty('whole');
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });

  it('comes whole as it is given', async () => {
    const s = await world();
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    const steps = Array.from({ length: 24 }, (_, index) => `- Step ${index + 1}: Bek paints another wall of the hall`).join('\n');
    s.h.model.script(text(`On Friday.\n---details---\n${steps}`));

    const sent = await asks(s, 'When?', { conversation: THREAD });

    expect(sent.answer).toMatchObject({ summary: true });
    expect(sent.answer.markdown).not.toContain('Step 24');
    expect(sent.answer.whole).toContain('- Step 24: Bek paints another wall of the hall');
  });
});

describe('Post to chat', () => {
  /** Amina is in the summarised chat too, so that no other rule of a post stands in the way. */
  async function threads(): Promise<Started> {
    const s = await world();
    s.h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    await said(s.h, THREAD, FIXED, 'It is painted on Friday.');
    await thread(s.h, NESTED, { messageId: FIXED + 1, parent: THREAD });
    await said(s.h, NESTED, OTHER, 'And dry on Sunday.');
    await said(s.h, TRIP, SHOWN + 20, 'The ferry leaves at noon.');
    return s;
  }
  const posts = (s: Started, conversation: string, answerId: number): Promise<Raw> => call(s, 'post', { conversation, answerId, targetChatId: GROUP_ID });

  it.each([
    ['a thread under a summary', THREAD, FIXED + 1],
    ['a thread under an answer of such a thread', NESTED, OTHER + 1],
  ])('refuses every answer in %s, one without a page too', async (_name, conversation, answerId) => {
    const s = await threads();

    expect(outcome(await posts(s, conversation, answerId))).toEqual(REFUSED);

    expect(groupPosts(s.h)).toEqual([]);
    expect((await posts(s, TRIP, SHOWN + 21)).status).toBe(200);
    expect(groupPosts(s.h)).toHaveLength(1);
  });

  it('refuses a summary shown in a separate chat', async () => {
    const s = await threads();
    await shown(s.h, BOAT, { id: OTHER_PAGE }, { id: SHOWN + 30 });

    expect(outcome(await posts(s, BOAT, SHOWN + 31))).toEqual(REFUSED);
    expect(groupPosts(s.h)).toEqual([]);
  });
});

describe('a later question in a thread under a summary', () => {
  /** A thread under the summary that already holds one answer, on this page. */
  async function withEarlier(over: Partial<AnswerPage> = {}): Promise<Started> {
    const s = await world();
    await shown(s.h, null, { markdown: 'Summary of DE InfoCom:\n\nThe poster is agreed.' });
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    await shown(s.h, THREAD, { id: OTHER_PAGE, question: 'Who paints?', markdown: `Bek, the ${SECRET} is his.`, ...over }, { id: OTHER, text: FOLLOW_UP_LINE });
    return s;
  }

  it('is given the earlier answers from their pages', async () => {
    const s = await withEarlier();
    s.h.model.script(text('On Friday.'));

    await asks(s, 'And when?', { conversation: THREAD });

    expect(s.h.model.requests).toHaveLength(1);
    expect(prompt(s.h, 0)).toContain('The poster is agreed.');
    expect(prompt(s.h, 0)).toContain(`Question: Who paints?\\nAnswer:\\nBek, the ${SECRET} is his.`);
  });

  it.each([
    ['is closed to the person now', { sourceChatIds: [DE_INFOCOM, DE_OPS] }, ['infocom']],
    ['was drawn from a chat the summary does not name', { sourceChatIds: [DE_INFOCOM, DE_OPS] }, ['infocom', 'operations']],
    ['was drawn from another chat alone', { sourceChatIds: [DE_OPS] }, ['infocom', 'operations']],
    ['is past its 30 days', { createdAt: new Date(0) }, ['infocom']],
  ] as [string, Partial<AnswerPage>, Team[]][])('is not given an earlier answer that %s', async (_name, over, teams) => {
    const s = await withEarlier(over);
    await leads(s.h, ...teams);
    s.h.model.script(text('On Friday.'));

    await asks(s, 'And when?', { conversation: THREAD });

    expect(prompt(s.h, 0)).toContain('The poster is agreed.');
    expect(prompt(s.h, 0)).not.toContain(SECRET);
  });

  it('is given none and answered with none when the chat closes just before they are read', async () => {
    const s = await withEarlier();
    s.h.onStore('listSummaryPages', () => leads(s.h));
    s.h.model.script(text(`The ${SECRET}.`));

    expect(outcome(await ask(s, 'And when?', { conversation: THREAD }))).toEqual(REMOVED);

    expect(JSON.stringify(s.h.model.requests)).not.toContain(SECRET);
    await expectNoTrace(s.h);
  });
});

describe('a summary with a thread under it', () => {
  it('opens with the thread to the last instant of its 30 days and says removed a millisecond later', async () => {
    const s = await world();
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    pass(s.h, 29 * DAY);
    s.h.model.script(text(`The ${SECRET}.`), text('never asked'));
    await asks(s, 'Which one?', { conversation: THREAD });
    pass(s.h, DAY);
    expect((await call(s, 'history', { conversation: THREAD })).status).toBe(200);

    pass(s.h, 1);

    expect(outcome(await call(s, 'history', { conversation: THREAD }))).toEqual(REMOVED);
    expect(outcome(await ask(s, 'And when?', { conversation: THREAD }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('goes with the purge after 30 days, and the thread still says removed', async () => {
    const s = await world();
    await shown(s.h, null);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE });
    pass(s.h, 30 * DAY);
    await purgePages(s.h);
    expect(await s.h.rawStore.getAnswerPage(SUMMARY_PAGE)).not.toBeNull();

    // The purge runs once an hour.
    pass(s.h, 60 * MINUTE);
    await purgePages(s.h);

    expect(await s.h.rawStore.getAnswerPage(SUMMARY_PAGE)).toBeNull();
    expect(outcome(await call(s, 'history', { conversation: THREAD }))).toEqual(REMOVED);
  });
});

describe('the page of a summary in a separate chat', () => {
  const summaryIn = async (): Promise<Started> => {
    const s = await world();
    await shown(s.h, TRIP);
    await thread(s.h, THREAD, { pageId: SUMMARY_PAGE, messageId: SHOWN + 1, parent: TRIP });
    await shown(s.h, THREAD, { id: OTHER_PAGE, markdown: `The ${SECRET} is his.` }, { id: OTHER, text: FOLLOW_UP_LINE });
    return s;
  };
  const pages = async (h: Harness): Promise<(string | undefined)[]> => (await Promise.all([SUMMARY_PAGE, OTHER_PAGE].map((id) => h.rawStore.getAnswerPage(id)))).map((page) => page?.id);

  it('is missing from the delete of its chat until the undo, and so are those of a reply and of an answer in the thread under it', async () => {
    const s = await world();
    scriptSummary(s.h);
    s.h.model.script(text(`The ${SECRET}.`), text(`His ${SECRET}.`));
    const summary = await asks(s, 'What happened in DE InfoCom?', { conversation: TRIP });
    const replied = await asks(s, 'Which one?', { conversation: TRIP, reply: { messageId: summary.answer.id } });
    const under = await asks(s, 'Whose?', { new: 'thread', conversation: TRIP, messageId: summary.answer.id });
    const kept = async (): Promise<boolean[]> => (await Promise.all([summary, replied, under].map((sent) => pageOf(s.h, sent)))).map((page) => page !== null);

    expect((await call(s, 'delete', { conversation: TRIP })).status).toBe(200);
    expect(outcome(await call(s, 'history', { conversation: under.conversation!.id }))).toEqual(REFUSED);
    expect(await kept()).toEqual([false, false, false]);
    expect(await s.h.rawStore.listSummaryPages([summary, replied, under].map((sent) => sent.answer.pageId!))).toEqual([]);

    expect((await call(s, 'restore', { conversation: TRIP })).status).toBe(200);
    expect(await kept()).toEqual([true, true, true]);
  });

  it('goes for good with a deleted chat that nothing brought back', async () => {
    const s = await summaryIn();
    await call(s, 'delete', { conversation: TRIP });
    pass(s.h, 10 * MINUTE);
    await s.h.app.memory.sweepDeleted();
    expect((await Promise.all([SUMMARY_PAGE, OTHER_PAGE].map((id) => s.h.rawStore.getAnswerPageTombstone(id)))).map((gone) => gone?.askerId)).toEqual([AMINA, AMINA]);
  });

  it('opens again, with the thread, when the delete is undone', async () => {
    const s = await summaryIn();
    await call(s, 'delete', { conversation: TRIP });

    expect((await call(s, 'restore', { conversation: TRIP })).status).toBe(200);

    expect((await raisRows(s, TRIP))[0]).toMatchObject({ summary: true, firstPart: BODY });
    expect((await raisRows(s, THREAD))[0]).toMatchObject({ summary: true, firstPart: `The ${SECRET} is his.` });
  });

  it('goes with its removed answer and takes the thread under it', async () => {
    const s = await summaryIn();

    expect(outcome(await call(s, 'remove', { conversation: TRIP, message: SHOWN + 1 }))).toEqual([200, { removed: [SHOWN + 1] }]);

    expect(await s.h.rawStore.getAnswerPage(SUMMARY_PAGE)).toBeNull();
    expect(outcome(await call(s, 'history', { conversation: THREAD }))).toEqual(REFUSED);
    expect(await textsIn(s, TRIP)).toEqual(['What happened?']);
  });

  it('stays when an answer of the thread under it is removed, whose own page goes', async () => {
    const s = await summaryIn();

    await call(s, 'remove', { conversation: THREAD, message: OTHER + 1 });

    expect(await pages(s.h)).toEqual([SUMMARY_PAGE, undefined]);
    expect(await textsIn(s, THREAD)).toEqual(['What happened?']);
    expect((await raisRows(s, TRIP))[0]).toMatchObject({ summary: true, firstPart: BODY });
  });

  it('stays through a purge while its answer names it', async () => {
    const s = await summaryIn();
    pass(s.h, 2 * 60 * MINUTE);

    await purgePages(s.h);

    expect(await pages(s.h)).toEqual([SUMMARY_PAGE, OTHER_PAGE]);
  });
});

describe('the text of a summary', () => {
  it('is in no message, title or log line after a summary, a reply, a thread and a thread in it', async () => {
    const s = await world();
    scriptSummary(s.h);
    s.h.model.script(text(`Bek, the ${SECRET} is his.`), text(`The ${SECRET} again.`), text(`Only the ${SECRET}.`), text(`Yes, the ${SECRET}.`));

    const { conversation, answer } = await asks(s, 'What happened in DE InfoCom?', { new: 'chat' });
    const chatId = conversation!.id;
    await asks(s, 'Who?', { conversation: chatId, reply: { messageId: answer.id, quote: QUOTE } });
    const under = await asks(s, 'Which one?', { new: 'thread', conversation: chatId, messageId: answer.id });
    const quote = `The ${SECRET} again.`;
    const nested = await asks(s, 'Only that?', { new: 'thread', conversation: under.conversation!.id, messageId: under.answer.id, reply: { messageId: under.answer.id, quote } });
    await asks(s, 'Sure?', { conversation: nested.conversation!.id, reply: { messageId: nested.answer.id, quote: `Only the ${SECRET}.` } });

    expect(s.h.model.requests).toHaveLength(6);
    expect(await pageOf(s.h, nested)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    expect(await textsIn(s, nested.conversation!.id)).toEqual(['Only that?', FOLLOW_UP_LINE, 'Sure?', FOLLOW_UP_LINE]);
    await call(s, 'remove', { conversation: chatId, message: under.question.id });
    await call(s, 'delete', { conversation: under.conversation!.id });
    await call(s, 'restore', { conversation: under.conversation!.id });
    await expectNoTrace(s.h);
  });

  it('is nowhere when the page of an answer in a thread cannot be stored', async () => {
    const s = await world();
    await shown(s.h, null);
    vi.spyOn(s.h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    s.h.model.script(text(`The ${SECRET}.`));

    const sent = await asks(s, 'Which one?', { new: 'thread', pageId: SUMMARY_PAGE });

    expect(sent.answer).toMatchObject({ markdown: `The ${SECRET}.`, summary: true });
    expect(await textsIn(s, sent.conversation!.id)).toEqual(['Which one?']);
    await expectNoTrace(s.h);
  });
});

describe('the greeting of a person Rais does not know', () => {
  it('takes no place among the three questions they may have running once they are let in', async () => {
    const s = await world();
    const { h } = s;
    let greeted = (): void => undefined;
    const held = new Promise<void>((resolve) => (greeted = resolve));
    const greeting = vi.fn();
    h.tg.onCall = (method) => {
      if (method !== 'sendMessage') return;
      greeting();
      return held;
    };
    await h.deliver(privateText(TG.stranger, 'hello'));
    await vi.waitFor(() => expect(greeting).toHaveBeenCalledTimes(1));
    h.tg.setStatus(GROUP_ID, TG.stranger.id, 'member');
    const { step, finish } = slow('Fine.');
    h.model.script(step, step, step);

    const sent = [1, 2, 3].map((index) => ask(s, `question ${index}`, { new: 'chat', clientId: `running-${index}` }, TG.stranger.id));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(3));
    greeted();
    finish();

    expect((await Promise.all(sent)).map((res) => answered(res).answer!.markdown)).toEqual(['Fine.', 'Fine.', 'Fine.']);
  });
});
