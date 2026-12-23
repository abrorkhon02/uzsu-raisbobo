import { describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { ChatReplyRef, StoredSource } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID } from '../helpers/harness';
import { AMINA, answered, ask, BUSY, call, chat, DAY, exchange, failLookups, heard, MAIN_ROW, MEMBERS, outcome, page, PAGE_ID, REFUSED, register, REMOVED, speak, start, started, TRIP, TRIP_ROW, uploaded } from '../helpers/webConversations';

// Answers without a page, drawn from a chat their reader may leave, over the HTTP routes of the web chat: what is left of
// them in the history, in a thread, in a post and in a quote.

const CLOSED = 'Answer drawn from a group chat';
const SOURCES: StoredSource[] = [{ title: 'Lamp budget', url: 'https://docs.google.com/document/d/lamps', marks: [23] }];
/** Long enough for the offer of a thread below it. */
const BUDGET = `The lamp budget is 40.\n\n${Array.from({ length: 10 }, (_, i) => `- Lamp ${i} hangs over the pier and burns all night, and its keeper counts the oil`).join('\n')}`;
/** Amina may summarise a chat without being in it. */
const CHAIR: AccessRegister = { ...register, globalRoles: [{ telegramId: AMINA, level: 'chairperson', team: 'leadership' }] };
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
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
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
    ['its reader, still in the chat, no longer holds the rank it was given at', (s: Started) => s.h.tg.setStatus(GROUP_ID, AMINA, 'left')],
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

  describe('that is open', () => {
    const PAGED = 'The lamp budget is 40.\n\nIt covers the pier.';

    /** The question of `quoted` in the separate chat, answered with "Yes."; the answer it quotes is as `store` leaves it. */
    async function takenOn(store: (s: Started) => Promise<unknown>): Promise<{ s: Started; id: number }> {
      const s = await setup();
      await store(s);
      s.h.model.script(text('Yes.'));
      const { answer } = answered(await ask(s, 'is that enough?', { conversation: TRIP, reply: REPLY }));
      return { s, id: answer!.id };
    }

    it.each([
      ['the files of a chat, by its row', FROM, undefined, { answerSourceChatIds: [MEMBERS] }],
      ['the page of a group, by its row', { originChatId: MEMBERS }, undefined, { answerOriginChatId: MEMBERS }],
      ['the files of a chat, by its page', {}, FROM, { answerSourceChatIds: [MEMBERS] }],
      ['the files of two chats, by its row and its page', FROM, { sourceChatIds: [GROUP_ID] }, { answerSourceChatIds: [MEMBERS, GROUP_ID] }],
    ])('hands on to the new answer that it was drawn from %s', async (_what, row, onPage, bound) => {
      const { s, id } = await takenOn(async ({ h }) => {
        if (onPage !== undefined) await h.rawStore.createAnswerPage(page(h, { ...onPage, markdown: PAGED }));
        await exchange(h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...row, ...(onPage === undefined ? {} : { pageId: PAGE_ID }) });
      });
      expect(await s.h.rawStore.getChatMessage(AMINA, TRIP, id)).toMatchObject({ text: 'Yes.', ...bound });

      leave(s);

      expect(await rowOf(s, TRIP, id)).toMatchObject({ markdown: CLOSED, closed: true });
    });

    it('leaves the new answer open to someone who left a chat neither was drawn from', async () => {
      const { s, id } = await takenOn(({ h }) => exchange(h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.' }));

      leave(s);

      expect((await rowOf(s, TRIP, id)).markdown).toBe('Yes.');
    });

    it('gives no answer to someone who leaves the chat while it is made', async () => {
      const s = await setup();
      await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(() => {
        leave(s);
        return text('Yes, 40 is enough.');
      });

      expect(outcome(await ask(s, 'is that enough?', { conversation: TRIP, reply: REPLY }))).toEqual(REFUSED);

      expect((await history(s, TRIP)).rows.map(({ id }) => id)).toEqual([QUESTION, ANSWER]);
    });

    it.each([
      ['main chat, whose question is stored before the answer is made', null, {}],
      ['thread, whose question is stored with the answer', TRIP, { new: 'thread', conversation: TRIP, messageId: ANSWER }],
    ])('puts the send off when Telegram stops answering while it is made, and answers the repeated one, in a %s', async (_where, conversation, into) => {
      const s = await setup();
      await exchange(s.h, conversation, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(
        () => {
          failLookups(s.h, MEMBERS);
          return text('Dropped.');
        },
        text('Yes, 40 is enough.'),
      );
      const send = () => ask(s, 'is that enough?', { ...into, reply: REPLY });
      expect(outcome(await send())).toEqual(BUSY);
      recover(s);

      const { answer, conversation: begun } = answered(await send());

      expect(answer!.markdown).toBe('Yes, 40 is enough.');
      const rows = (await history(s, begun?.id ?? null)).rows.map(({ markdown }) => markdown);
      expect(rows.slice(-2)).toEqual(['is that enough?', 'Yes, 40 is enough.']);
      expect(rows.filter((markdown) => markdown === 'is that enough?')).toHaveLength(1);
    });

    it('leaves the question in the history when Telegram stops answering while the answer is made', async () => {
      const s = await setup();
      await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(() => {
        failLookups(s.h, MEMBERS);
        return text('Dropped.');
      });

      await ask(s, 'is that enough?', { reply: REPLY });

      recover(s);
      expect((await history(s, null)).rows.map(({ markdown }) => markdown)).toEqual(['lamps question', 'The lamp budget is 40.', 'is that enough?']);
    });

    it('tells what the turn did, once, when Telegram stops answering after it', async () => {
      const s = await setup();
      await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(tool('set_reminder', { text: 'Receipts', due: '2026-11-13T09:00:00+01:00', target: 'me' }), () => {
        failLookups(s.h, MEMBERS);
        return text('Set.');
      });
      const send = async () => answered(await ask(s, 'remind me of that', { reply: REPLY })).answer!.markdown;
      const first = await send();
      recover(s);

      const told = 'Already done: your private reminder for 13 Nov 2026, 09:00 Berlin is set.\n⚠️ The rest did not work, and it is my fault.';
      expect([first, await send()]).toEqual([told, told]);
      expect(s.h.model.requests).toHaveLength(2);
    });

    describe('and whose turn posted a card, left a step off it and cannot go on', () => {
      const FAILED = '⚠️ The rest did not work, and it is my fault.';
      const LEFT_OFF = 'Not done: step 2 (create "Pay 40 for the lamps")';
      const BATCH = tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Order badges' },
          { action: 'create', team: 'OPS', title: 'Pay 40 for the lamps', assignee: 'Zorro Nobody' },
        ],
      });

      /** The line the turn ends with and its stored row; `stop` runs once the card is posted. */
      async function endingOf(stop: (s: Started) => void): Promise<{ s: Started; line: string; stored: unknown }> {
        const s = await setup();
        await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
        s.h.model.script(BATCH, () => {
          stop(s);
          return text('Two tasks for the 40.');
        });
        const { answer } = answered(await ask(s, 'make tasks of that', { conversation: TRIP, reply: REPLY }));
        return { s, line: answer!.markdown, stored: await s.h.rawStore.getChatMessage(AMINA, TRIP, answer!.id) };
      }

      it.each<[string, (s: Started) => void]>([
        ['the person left its chat', leave],
        ['Telegram stops answering', ({ h }) => failLookups(h, MEMBERS)],
      ])('names no step when %s, and binds the line to the chat', async (_why, stop) => {
        const { line, stored } = await endingOf(stop);

        expect(line).toBe(FAILED);
        expect(stored).toMatchObject({ text: FAILED, answerSourceChatIds: [MEMBERS] });
      });

      it('names the step while the answer is open, and no longer once its reader left the chat', async () => {
        const { s, line, stored } = await endingOf(({ h }) => h.failStore('getConversation'));
        expect(line).toContain(LEFT_OFF);
        expect(stored).toMatchObject({ answerSourceChatIds: [MEMBERS] });

        leave(s);

        expect((await history(s, TRIP)).rows.at(-1)).toMatchObject({ markdown: CLOSED, closed: true });
      });
    });

    it('stores a question with a file once when Telegram stops answering and the send is repeated', async () => {
      const s = await setup();
      await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      const file = await uploaded(s, 'plan words');
      s.h.model.script(() => {
        failLookups(s.h, MEMBERS);
        return text('Dropped.');
      }, text('Yes, 40 is enough.'));
      const send = () => ask(s, 'is that enough?', { reply: REPLY, files: [file] });
      expect(outcome(await send())).toEqual(BUSY);
      recover(s);
      expect(answered(await send()).answer!.markdown).toBe('Yes, 40 is enough.');

      const rows = (await history(s, null)).rows.map(({ markdown }) => markdown);

      expect(rows.filter((markdown) => markdown.includes('is that enough?'))).toHaveLength(1);
      expect(rows.at(-1)).toBe('Yes, 40 is enough.');
    });

    describe('and gets a fixed line in place of an answer', () => {
      /** The stored row of the line that answers a question about the quoted answer. */
      async function lineOf(s: Started, body: object): Promise<{ markdown: string; stored: Record<string, unknown> }> {
        const { answer, conversation } = answered(await ask(s, 'is that enough?', body));
        const row = await s.h.rawStore.getChatMessage(AMINA, conversation?.id ?? null, answer!.id);
        return { markdown: answer!.markdown, stored: { ...row } };
      }

      it.each([
        ['a quote', { reply: REPLY }],
        ['a thread under it', { new: 'thread', messageId: ANSWER }],
      ])('does not bind the line to the chats of the answer, after %s', async (_what, body) => {
        const s = await setup();
        await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM, originChatId: MEMBERS });
        s.h.model.script(new Error('overloaded'));

        const { markdown, stored } = await lineOf(s, body);

        expect(markdown).toBe('⚠️ That did not work, and it is my fault. Try again in a bit.');
        expect(stored).toMatchObject({ text: markdown });
        expect(stored).not.toHaveProperty('answerSourceChatIds');
        expect(stored).not.toHaveProperty('answerOriginChatId');
      });

      it('does not bind the line of a failed code question either', async () => {
        const down = () => Promise.reject(new Error('down'));
        const s = await setup({ code: { source: { tree: down, read: down, search: down, recent: down }, repos: ['example-org/verifier-app'] } });
        await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
        s.h.model.script(tool('ask_code', { question: 'How does the scan work?' }), new Error('overloaded'));

        const { markdown, stored } = await lineOf(s, { reply: REPLY });

        expect(markdown).toBe('The code could not be read right now.');
        expect(stored).not.toHaveProperty('answerSourceChatIds');
      });

      it('binds a line that also tells what the turn did', async () => {
        const s = await setup();
        await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
        s.h.model.script(tool('set_reminder', { text: 'Receipts', due: '2026-11-13T09:00:00+01:00', target: 'me' }), new Error('overloaded'));

        expect((await lineOf(s, { reply: REPLY })).stored).toMatchObject({ answerSourceChatIds: [MEMBERS] });
      });
    });

    it('gives a repeated send its answer again, and no longer once its reader left the chat', async () => {
      const s = await setup();
      await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(text('Yes, 40 is enough.'));
      const send = () => ask(s, 'is that enough?', { conversation: TRIP, reply: REPLY });
      await send();
      expect(answered(await send()).answer!.markdown).toBe('Yes, 40 is enough.');

      leave(s);

      expect(outcome(await send())).toEqual(REFUSED);
      expect(s.h.model.requests).toHaveLength(1);
    });

    it('is left out of a thread under an answer bound to another group', async () => {
      const s = await setup();
      await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', originChatId: GROUP_ID });
      await exchange(s.h, TRIP, QUESTION + 10, 'ropes', AMINA, { text: 'The ropes are new.', originChatId: MEMBERS });
      s.h.model.script(text('Yes.'));

      const { id } = await started(s, 'is that enough?', { new: 'thread', conversation: TRIP, messageId: ANSWER + 10, reply: REPLY });

      expect(JSON.stringify(s.h.model.requests.at(-1))).not.toContain('The lamp budget is 40.');
      expect(await s.h.rawStore.getChatMessage(AMINA, id, (await history(s, id)).rows[1]!.id)).toMatchObject({ text: 'Yes.', answerOriginChatId: MEMBERS });
    });

    it('is left out of a thread under a summary of another chat', async () => {
      const s = await setup({ register: CHAIR });
      await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      await s.h.rawStore.createAnswerPage(page(s.h, { kind: 'summary', sourceChatIds: [GROUP_ID], markdown: 'The crew met.' }));
      await exchange(s.h, TRIP, QUESTION + 10, 'news', AMINA, { text: 'Summary: Crew, 12 Dec 2026', sourceChatIds: [GROUP_ID], pageId: PAGE_ID });
      s.h.model.script(text('Yes.'));

      await started(s, 'is that enough?', { new: 'thread', conversation: TRIP, messageId: ANSWER + 10, reply: REPLY });

      const heard = JSON.stringify(s.h.model.requests.at(-1));
      expect(heard).toContain('The crew met.');
      expect(heard).not.toContain('The lamp budget is 40.');
    });

    it('binds the card proposed from it too', async () => {
      const s = await setup();
      await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps' }), text('Card is up.'));
      await ask(s, 'make a task of that', { reply: REPLY });
      const card = s.h.tg.latestShown(AMINA).messageId;
      expect((await rowOf(s, null, card)).markdown).toContain('Spend the 40 on lamps');

      leave(s);

      expect((await rowOf(s, null, card)).markdown).toBe(CLOSED);
    });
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
    const s = await setup({ register: CHAIR });
    await exchange(s.h, null, QUESTION, 'news', AMINA, { text: 'Summary: Crew, 12 Dec 2026', ...FROM });
    await asked(s);
    leave(s);

    expect((await rowOf(s, null, ANSWER + 10)).reply).toEqual(REPLY);
  });
});

describe('a question that quotes nothing', () => {
  it('is put off, and stays, when Telegram can no longer say who asked once the answer is made', async () => {
    const s = await setup();
    s.h.model.script(() => {
      s.h.now.value = new Date(s.h.now.value.getTime() + 5 * 60_000);
      failLookups(s.h, GROUP_ID);
      return text('Dropped.');
    }, text('In the cellar.'));
    const send = () => ask(s, 'where is the ladder?');
    expect(outcome(await send())).toEqual(BUSY);
    recover(s);

    expect(answered(await send()).answer!.markdown).toBe('In the cellar.');

    expect((await history(s, null)).rows.map(({ markdown }) => markdown)).toEqual(['where is the ladder?', 'In the cellar.']);
  });

  it('is stored once when it was spoken, put off and sent again', async () => {
    const s = await setup(heard('where is the ladder?'));
    await speak(s);
    s.h.model.script(() => {
      s.h.now.value = new Date(s.h.now.value.getTime() + 5 * 60_000);
      failLookups(s.h, GROUP_ID);
      return text('Dropped.');
    }, text('In the cellar.'));
    const send = () => call(s, 'send', { clientId: 'client-0001', voice: true });
    expect(outcome(await send())).toEqual(BUSY);
    recover(s);
    expect(answered(await send()).answer!.markdown).toBe('In the cellar.');

    const rows = (await history(s, null)).rows.map(({ markdown }) => markdown);

    expect(rows).toEqual([expect.stringContaining('where is the ladder?'), 'In the cellar.']);
  });
});
