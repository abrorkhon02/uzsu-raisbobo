import { describe, expect, it } from 'vitest';
import type { ChatReplyRef, StoredSource } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { GROUP_ID } from '../helpers/harness';
import { AMINA, answered, ask, BUSY, call, chat, DAY, exchange, failLookups, MAIN_ROW, MEMBERS, outcome, page, PAGE_ID, REFUSED, register, REMOVED, start, started, TRIP, TRIP_ROW } from '../helpers/webConversations';

// Answers without a page, drawn from a chat their reader may leave, over the HTTP routes of the web chat: what is left of
// them in the history, in a thread, in a post and in a quote.

const CLOSED = 'Answer drawn from a group chat';
const SOURCES: StoredSource[] = [{ title: 'Lamp budget', url: 'https://docs.google.com/document/d/lamps', marks: [23] }];
/** Long enough for the offer of a thread below it. */
const BUDGET = `The lamp budget is 40.\n\n${Array.from({ length: 10 }, (_, i) => `- Lamp ${i} hangs over the pier and burns all night, and its keeper counts the oil`).join('\n')}`;
const FROM = { sourceChatIds: [MEMBERS] };
const [QUESTION, ANSWER] = [TRIP_ROW, TRIP_ROW + 1];

interface Row {
  id: number;
  markdown: string;
  reply?: ChatReplyRef;
  [key: string]: unknown;
}

/** Amina, in the members group and the exec group, with a separate chat of her own. */
async function setup(options: Parameters<typeof start>[0] = {}): Promise<Started> {
  const s = await start(options);
  s.h.tg.setStatus(MEMBERS, AMINA, 'member');
  s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
  await chat(s.h, TRIP, AMINA, 'Harbour trip');
  return s;
}

/** Telegram answers again after `failLookups`. */
function recover(s: Started): void {
  s.h.tg.onCall = null;
  s.h.tg.clearFailures();
}

const leave = (s: Started): void => s.h.tg.setStatus(MEMBERS, AMINA, 'left');

async function history(s: Started, conversation: string | null): Promise<{ mark?: string; rows: Row[] }> {
  const res = await call(s, 'history', conversation === null ? {} : { conversation });
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as { mark?: string; rows: Row[] };
}

const rowOf = async (s: Started, conversation: string | null, id: number): Promise<Row> => (await history(s, conversation)).rows.find((row) => row.id === id)!;

describe('the history', () => {
  it.each([
    ['the files of a chat', FROM],
    ['the page of a group', { originChatId: MEMBERS }],
  ])('shows an answer drawn from %s with its sources and its thread, and only a neutral line once its reader left that chat', async (_what, from) => {
    const s = await setup();
    await exchange(s.h, null, MAIN_ROW, 'lamps', AMINA, { text: BUDGET, sources: SOURCES, ...from });
    expect(await rowOf(s, null, MAIN_ROW + 1)).toMatchObject({ markdown: BUDGET, sources: [{ title: 'Lamp budget' }], thread: 'offer' });

    leave(s);

    expect(await rowOf(s, null, MAIN_ROW + 1)).toEqual({ id: MAIN_ROW + 1, role: 'rais', at: '2026-11-08T11:30:00.000Z', markdown: CLOSED, summary: true, closed: true });
  });

  it('says that an answer is unproven, not closed, while Telegram does not answer, and gives it again after', async () => {
    const s = await setup();
    await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: BUDGET, ...FROM });
    failLookups(s.h, MEMBERS);

    const read = await history(s, TRIP);

    expect(read.rows[1]).toEqual({ id: ANSWER, role: 'rais', at: '2026-11-08T11:30:00.000Z', markdown: CLOSED, summary: true, unproven: true });
    expect(read).not.toHaveProperty('mark');
    recover(s);
    expect((await rowOf(s, TRIP, ANSWER)).markdown).toBe(BUDGET);
  });

  it('asks Telegram about a chat once for all the answers drawn from it, and never for answers drawn from nowhere', async () => {
    const s = await setup();
    const asked = async (): Promise<number> => {
      const lookups = (): number => s.h.tg.calls.filter(({ method, payload }) => method === 'getChatMember' && (payload as { chat_id: number }).chat_id === MEMBERS).length;
      const before = lookups();
      await history(s, TRIP);
      return lookups() - before;
    };
    await exchange(s.h, TRIP, QUESTION, 'ropes');
    expect(await asked()).toBe(0);

    for (const id of [10, 20, 30]) await exchange(s.h, TRIP, QUESTION + id, 'lamps', AMINA, { sources: SOURCES, ...FROM });

    expect(await asked()).toBe(1);
  });
});

describe('a thread started from an answer without a page', () => {
  async function threaded(): Promise<{ s: Started; id: string }> {
    const s = await setup();
    await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    s.h.model.script(text('From the pier fund.'));
    const { id } = await started(s, 'who pays?', { new: 'thread', conversation: TRIP, messageId: ANSWER });
    return { s, id };
  }

  it('closes with that answer once its reader left the chat', async () => {
    const { s, id } = await threaded();
    leave(s);

    expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(REMOVED);
    expect(outcome(await ask(s, 'and the ropes?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
  });

  it('is not removed while Telegram does not answer', async () => {
    const { s, id } = await threaded();
    failLookups(s.h, MEMBERS);

    expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(BUSY);
  });

  it('is refused once its reader left the chat', async () => {
    const s = await setup();
    await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, FROM);
    leave(s);

    expect(outcome(await ask(s, 'who pays?', { new: 'thread', conversation: TRIP, messageId: ANSWER }))).toEqual(REFUSED);
  });

  it('hands the chats of its answer on to its own answers, and those of both to a thread under it', async () => {
    const { s, id } = await threaded();
    const [asked, given] = (await history(s, id)).rows;
    expect(await s.h.rawStore.getChatMessage(AMINA, id, given!.id)).toMatchObject({ answerReplyTo: asked!.id, answerSourceChatIds: [MEMBERS] });

    await exchange(s.h, id, MAIN_ROW, 'ropes', AMINA, { sourceChatIds: [GROUP_ID] });
    s.h.model.script(text('Nine.'));
    const below = await started(s, 'how many?', { new: 'thread', conversation: id, messageId: MAIN_ROW + 1, clientId: 'client-0003' });

    const last = (await history(s, below.id)).rows.at(-1)!;
    expect((await s.h.rawStore.getChatMessage(AMINA, below.id, last.id))!.answerSourceChatIds!.toSorted((a, b) => a - b)).toEqual([GROUP_ID, MEMBERS]);
  });
});

describe('Post to chat of an answer without a page', () => {
  const share = (s: Started) => call(s, 'post', { conversation: TRIP, answerId: ANSWER, targetChatId: GROUP_ID });

  it('gives the page it makes the chats of the answer', async () => {
    const s = await setup({ pages: true });
    await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: `${BUDGET}\n\n${'word '.repeat(900)}`, ...FROM });

    expect((await share(s)).status).toBe(200);

    const sent = JSON.stringify(s.h.tg.messagesTo(GROUP_ID).at(-1)!.payload);
    expect(await s.h.rawStore.getAnswerPage(/startapp=([A-Za-z0-9_-]{22})/.exec(sent)![1]!)).toMatchObject({ chatId: GROUP_ID, posted: true, sourceChatIds: [MEMBERS] });
  });

  it('is refused once its reader left one of those chats, and only put off while Telegram does not answer', async () => {
    const s = await setup();
    await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, FROM);
    failLookups(s.h, MEMBERS);
    expect(outcome(await share(s))).toEqual(BUSY);
    recover(s);
    leave(s);

    expect(outcome(await share(s))).toEqual(REFUSED);

    expect(s.h.tg.messagesTo(GROUP_ID)).toEqual([]);
  });
});

describe('a quote of an answer', () => {
  const REPLY = { messageId: ANSWER, quote: 'The lamp budget is 40.' };

  async function quoted(shut: (s: Started) => void, conversation: string | null = TRIP, paged = false): Promise<{ heard: string; stored: ChatReplyRef | undefined }> {
    const s = await setup();
    if (paged) await s.h.rawStore.createAnswerPage(page(s.h, { ...FROM, markdown: 'The lamp budget is 40.\n\nIt covers the pier.' }));
    await exchange(s.h, conversation, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM, ...(paged ? { pageId: PAGE_ID } : {}) });
    shut(s);
    s.h.model.script(text('Yes.'));
    const { question } = answered(await ask(s, 'is that enough?', { ...(conversation === null ? {} : { conversation }), reply: REPLY }));
    const heard = JSON.stringify(s.h.model.requests.at(-1));
    recover(s);
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    return { heard, stored: (await rowOf(s, conversation, question.id)).reply };
  }

  it('goes along with a question while the answer is open', async () => {
    const { heard, stored } = await quoted(() => undefined);
    expect(heard).toContain('The lamp budget is 40.');
    expect(stored).toEqual(REPLY);
  });

  it.each([
    ['its reader left the chat', leave],
    ['Telegram does not answer', (s: Started) => failLookups(s.h, MEMBERS)],
  ])('is left out of the question, for the model and in its row, when %s', async (_when, shut) => {
    const { heard, stored } = await quoted(shut);
    expect(heard).not.toContain('The lamp budget is 40.');
    expect(stored).toEqual({ messageId: ANSWER });
  });

  it.each([
    ['the main chat', null],
    ['a separate chat', TRIP],
  ])('is left out as well in %s when the answer has a page', async (_where, conversation) => {
    const { heard, stored } = await quoted(leave, conversation, true);
    expect(heard).not.toContain('The lamp budget is 40.');
    expect(stored).toEqual({ messageId: ANSWER });
  });

  /** A question that quotes the answer `ANSWER`, stored while that was open. */
  async function asked(s: Started, daysAgo = 0): Promise<void> {
    await s.h.rawStore.recordChatMessage({
      chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, messageId: ANSWER + 10, senderId: AMINA, senderName: 'Amina',
      date: new Date(s.h.now.value.getTime() - daysAgo * DAY), text: 'is that enough?', reply: REPLY, quoteRank: 'exec',
    });
  }

  it('that a stored question holds is gone from the history while the answer is not open', async () => {
    const s = await setup();
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    await asked(s);
    const reply = async () => (await rowOf(s, null, ANSWER + 10)).reply;
    expect(await reply()).toEqual(REPLY);

    failLookups(s.h, MEMBERS);
    expect(await reply()).toEqual({ messageId: ANSWER });
    expect(await history(s, null)).not.toHaveProperty('mark');

    recover(s);
    leave(s);
    expect(await reply()).toEqual({ messageId: ANSWER });
  });

  it('of a chat summary stays with someone who may summarise the chat without being in it', async () => {
    const s = await setup({ register: { ...register, globalRoles: [{ telegramId: AMINA, level: 'chairperson', team: 'leadership' }] } });
    await exchange(s.h, null, QUESTION, 'news', AMINA, { text: 'Summary: Crew, 12 Dec 2026', ...FROM });
    await asked(s);
    leave(s);

    expect((await rowOf(s, null, ANSWER + 10)).reply).toEqual(REPLY);
  });

  it.each([
    ['purged', async (s: Started) => void (await s.h.rawStore.purgeChatMessages(new Date(s.h.now.value.getTime() - DAY)))],
    ['forgotten', async (s: Started) => void (await s.h.rawStore.deleteChatMessage(AMINA, null, ANSWER))],
  ])('goes for good when the answer is %s', async (_how, remove) => {
    const s = await setup();
    const now = s.h.now.value;
    s.h.now.value = new Date(now.getTime() - 2 * DAY);
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    s.h.now.value = now;
    await asked(s);
    expect((await rowOf(s, null, ANSWER + 10)).reply).toEqual(REPLY);

    await remove(s);

    expect((await history(s, null)).rows.map(({ id, reply }) => [id, reply])).toContainEqual([ANSWER + 10, { messageId: ANSWER }]);
    expect(await s.h.rawStore.getChatMessage(AMINA, null, ANSWER)).toBeNull();
  });
});
