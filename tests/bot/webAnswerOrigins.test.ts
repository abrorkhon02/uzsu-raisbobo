import { describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { ChatReplyRef, PendingKind, StoredSource } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, MINUTE, TG } from '../helpers/harness';
import { confirmLabel } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, BUSY, call, chat, DAY, exchange, failLookups, heard, MAIN_ROW, MEMBERS, outcome, page, PAGE_ID, REFUSED, register, REMOVED, speak, start, started, TRIP, TRIP_ROW, uploaded } from '../helpers/webConversations';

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
const REPLY = { messageId: ANSWER, quote: 'The lamp budget is 40.' };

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
      const LEFT_OFF = 'Not done: create "Pay 40 for the lamps"';
      const BATCH = tool('linear_batch', {
        steps: [
          { action: 'create', team: 'OPS', title: 'Order badges' },
          { action: 'create', team: 'Space', title: 'Pay 40 for the lamps' },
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
      async function lineOf(s: Started, body: object, question = 'is that enough?'): Promise<{ markdown: string; stored: Record<string, unknown> }> {
        const { answer, conversation } = answered(await ask(s, question, body));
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

        expect((await lineOf(s, { reply: REPLY }, 'remind me about the receipts on Friday')).stored).toMatchObject({ answerSourceChatIds: [MEMBERS] });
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

    it('puts a repeated send off while Telegram does not answer for that chat, and gives the answer again after', async () => {
      const s = await setup();
      await exchange(s.h, TRIP, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
      s.h.model.script(text('Yes, 40 is enough.'));
      const send = () => ask(s, 'is that enough?', { conversation: TRIP, reply: REPLY });
      await send();
      failLookups(s.h, MEMBERS);

      expect(outcome(await send())).toEqual(BUSY);

      recover(s);
      expect(answered(await send()).answer!.markdown).toBe('Yes, 40 is enough.');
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

describe('a card drawn from a chat', () => {
  const ISSUE = { issueId: 'issue-OPS-12', identifier: 'OPS-12', title: 'Spend the 40 on lamps', url: 'https://linear.app/example/issue/OPS-12' };
  const DUE = { kind: 'set_due_date' as const, askerName: 'Amina', ...ISSUE, dueDate: '2026-11-30' };
  const step = (title: string) => ({ action: 'create', title, description: null, teamId: 'team-ops', teamName: 'Operations', assigneeId: null, assigneeName: null, dueDate: null });
  const LIST = { kind: 'linear_batch' as const, askerName: 'Amina', steps: [step('Buy lamps'), step('Hang lamps')] };
  const CHANGED = { what: 'Change a task in Linear', title: 'Spend the 40 on lamps', identifier: 'OPS-12', url: ISSUE.url, state: 'done' };

  let made = 0;
  /** A waiting card of the main chat whose row is bound to the members group, or to what `from` says. */
  async function waiting({ h }: Started, payload: { kind: PendingKind } & Record<string, unknown> = DUE, from: { sourceChatIds?: number[]; originChatId?: number } = FROM, userId = AMINA): Promise<{ id: string; messageId: number }> {
    const at = MAIN_ROW + 100 + 2 * (made += 1);
    await exchange(h, null, at, 'lamps', userId, { text: 'Move OPS-12 to 30 Nov', card: true, ...from });
    const id = `99999999-9999-4999-8999-${String(made).padStart(12, '0')}`;
    await h.rawStore.createPending({ id, telegramUserId: userId, chatId: userId, kind: payload.kind, payload, createdAt: h.now.value, expiresAt: new Date(h.now.value.getTime() + 10 * MINUTE) });
    await h.rawStore.setCardMessage(id, at + 1);
    return { id, messageId: at + 1 };
  }

  const checked = async (s: Started): Promise<{ cards?: Record<string, unknown>[]; cardsUnknown?: true }> => {
    const [status, body] = outcome(await call(s, 'changes', {}));
    expect(status).toBe(200);
    return body as { cards?: Record<string, unknown>[]; cardsUnknown?: true };
  };
  const cardsRead = async (s: Started): Promise<unknown> => (await history(s, null) as { cards?: unknown }).cards;
  const confirm = async (s: Started, body: object) => outcome(await call(s, 'confirm', body));
  const asked = ({ h }: Started, chatId: number): number => h.tg.callsOf('getChatMember').filter(({ payload }) => payload.chat_id === chatId).length;

  it.each([
    ['the files of a chat', FROM],
    ['the page of a group', { originChatId: MEMBERS }],
  ])('that waits, from %s, is listed with its text, and not at all once its asker left that chat', async (_what, from) => {
    const s = await setup();
    const { id } = await waiting(s, DUE, from);
    expect((await checked(s)).cards).toMatchObject([{ id, state: 'waiting', items: [{ title: 'Spend the 40 on lamps' }] }]);
    expect(await cardsRead(s)).toMatchObject([{ id }]);

    leave(s);

    expect(await checked(s)).not.toHaveProperty('cards');
    expect(await cardsRead(s)).toBeUndefined();
  });

  it('that ended tells its results, and only how it ended once its asker left that chat', async () => {
    const s = await setup();
    const { id, messageId } = await waiting(s);
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    const ended = { id, messageId, kind: 'set_due_date', state: 'done' };
    expect((await checked(s)).cards).toEqual([{ ...ended, results: [CHANGED] }]);

    leave(s);

    expect((await checked(s)).cards).toEqual([ended]);
    expect(await cardsRead(s)).toEqual([ended]);
  });

  it('that ended keeps its results to itself beside a waiting card that is open', async () => {
    const s = await setup();
    const { id, messageId } = await waiting(s);
    await confirm(s, { own: id });
    const other = await waiting(s, DUE, {});
    leave(s);

    expect((await checked(s)).cards).toEqual([{ id, messageId, kind: 'set_due_date', state: 'done' }, expect.objectContaining({ id: other.id, title: expect.any(String) as string })]);
  });

  it('that runs tells only that it runs once its asker left that chat', async () => {
    const s = await setup();
    const { id, messageId } = await waiting(s);
    await s.h.rawStore.claimPending(id, s.h.now.value);
    expect((await checked(s)).cards).toMatchObject([{ id, state: 'running', items: [{ title: 'Spend the 40 on lamps' }] }]);

    leave(s);

    expect((await checked(s)).cards).toEqual([{ id, messageId, kind: 'set_due_date', state: 'running' }]);
  });

  it.each([
    ['waits', false],
    ['runs', true],
  ])('that %s is unknown while Telegram does not answer for that chat', async (_what, runs) => {
    const s = await setup();
    const { id } = await waiting(s);
    if (runs) await s.h.rawStore.claimPending(id, s.h.now.value);
    failLookups(s.h, MEMBERS);

    const state = await checked(s);

    expect(state).not.toHaveProperty('cards');
    expect(state.cardsUnknown).toBe(true);
    expect(outcome(await call(s, 'history', {}))).toEqual(BUSY);
  });

  it('that ended tells only how it ended while Telegram does not answer for that chat', async () => {
    const s = await setup();
    const { id, messageId } = await waiting(s);
    await confirm(s, { own: id });
    failLookups(s.h, MEMBERS);

    expect((await checked(s)).cards).toEqual([{ id, messageId, kind: 'set_due_date', state: 'done' }]);
  });

  it('is judged with one lookup for all cards of a check, and one from no chat with none', async () => {
    const s = await setup();
    await waiting(s, DUE, {});
    await checked(s);
    expect(asked(s, MEMBERS)).toBe(0);
    await waiting(s);
    await waiting(s);

    expect((await checked(s)).cards).toHaveLength(3);

    expect(asked(s, MEMBERS)).toBe(1);
  });

  it('is judged with one lookup for all cards of a press', async () => {
    const s = await setup();
    const [first, second] = [await waiting(s), await waiting(s, LIST)];

    expect(await confirm(s, { cards: [first.id, second.id] })).toEqual([200, { cards: [{ id: first.id, state: 'done' }, { id: second.id, state: 'done' }] }]);

    expect(asked(s, MEMBERS)).toBe(1);
  });

  it('is unknown to a check at once when Telegram limits the lookup', async () => {
    const s = await setup();
    await waiting(s);
    await checked(s);
    // The judge asks for the asker's rank first, then for the chat.
    s.h.tg.rateLimitNext('getChatMember', 5, 2);

    const state = await checked(s);

    expect(state.cardsUnknown).toBe(true);
    expect(s.h.sleeps).toEqual([]);
  });

  describe('pressed in the app once its asker left that chat', () => {
    const forms: [string, (id: string) => object][] = [
      ['as one of several', (id) => ({ cards: [id] })],
      ['to skip it', (id) => ({ skip: [id] })],
      ['on its own', (id) => ({ own: id })],
    ];

    it.each(forms)('%s, answers as a card of somebody else and does nothing', async (_what, body) => {
      const s = await setup();
      const strange = await waiting(s, DUE, {}, BEK);
      const { id } = await waiting(s);
      leave(s);

      expect(await confirm(s, body(strange.id))).toEqual([200, { cards: [{ id: strange.id, state: 'refused' }] }]);
      expect(await confirm(s, body(id))).toEqual([200, { cards: [{ id, state: 'refused' }] }]);

      expect(s.h.linear.mutations).toEqual([]);
      expect(await s.h.actionLog()).toEqual([]);
      expect((await s.h.rawStore.getPending(id))!.state).toBe('pending');
    });

    it('without a step it does not have, answers as a card of somebody else, not that there is no such step', async () => {
      const s = await setup();
      const { id } = await waiting(s, LIST);
      const body = { own: id, without: { [id]: [3] } };
      expect((await confirm(s, body))[0]).toBe(400);

      leave(s);

      expect(await confirm(s, body)).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    });
  });

  it.each([
    ['as one of several', (id: string) => ({ cards: [id] })],
    ['to skip it', (id: string) => ({ skip: [id] })],
    ['on its own', (id: string) => ({ own: id })],
  ])('pressed %s while Telegram does not answer for that chat, still waits and can be pressed again', async (_what, body) => {
    const s = await setup();
    const { id } = await waiting(s);
    failLookups(s.h, MEMBERS);

    expect(await confirm(s, body(id))).toEqual([200, { cards: [{ id, state: 'failed', again: true }] }]);

    expect(s.h.linear.mutations).toEqual([]);
    expect((await s.h.rawStore.getPending(id))!.state).toBe('pending');
    recover(s);
    expect(await confirm(s, { own: id })).toEqual([200, { cards: [{ id, state: 'done' }] }]);
  });

  it.each([
    ['a press', (id: string) => ({ own: id })],
    ['a skip', (id: string) => ({ skip: [id] })],
  ])('given back by a press in Telegram, answers %s that waited for it as a card of somebody else once its asker left', async (_what, body) => {
    const s = await setup();
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    s.h.model.script(tool('forget_message', { ref: `${AMINA}:${QUESTION}` }), text('Card is up.'));
    await ask(s, 'forget what I asked there', { reply: REPLY });
    const [{ id }] = (await checked(s)).cards as [{ id: string }];
    let arrive!: () => void;
    let release!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    s.h.onStore('getChatMessage', async () => {
      s.h.onStore('getChatMessage', null);
      arrive();
      await gate;
      throw new Error('store unavailable');
    });
    const press = s.h.press(TG.amina, s.h.tg.latestShown(AMINA), confirmLabel(s.h.tg.latestShown(AMINA)));
    await arrived;
    leave(s);
    const read = new Promise<void>((resolve) => s.h.onStore('getPending', () => (resolve(), Promise.resolve())));
    const answer = confirm(s, body(id));
    await read;
    release();
    await press;
    await s.h.app.idle();

    expect(await answer).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect((await s.h.rawStore.getPending(id))!.state).toBe('pending');
  });

  /** A card made of the quoted answer, and the row ids of what a new version of it leaves. */
  async function newVersion(s: Started, words: string, body: (card: { id: string }) => object): Promise<{ answerId: number; cards: { id: string; messageId: number }[] }> {
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps' }), text('Card is up.'));
    await ask(s, 'make a task of that', { reply: REPLY });
    const [old] = (await checked(s)).cards as [{ id: string }];
    s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps', due_date: '2026-11-30' }), text('Not done: the lamp budget of 40 stays as it is.'));
    const { answer } = answered(await ask(s, words, { clientId: 'client-0002', ...body(old) }));
    return { answerId: answer!.id, cards: (await checked(s)).cards as { id: string; messageId: number }[] };
  }

  it.each([
    ['the page names', 'due 30 November', (card: { id: string }) => ({ change: card.id })],
    ['the words correct', 'no, make it due 30 November', () => ({})],
  ] as const)('that %s passes its chats on to the new card and to the answer', async (_how, words, body) => {
    const s = await setup();

    const { answerId, cards } = await newVersion(s, words, body);

    expect(cards).toMatchObject([{ state: 'changed', replacedBy: cards[1]!.id }, { state: 'waiting' }]);
    leave(s);
    expect((await checked(s)).cards).toEqual([{ id: cards[0]!.id, messageId: cards[0]!.messageId, kind: 'create_issue', state: 'changed', replaced: true, replacedBy: cards[1]!.id }]);
    expect(await rowOf(s, null, answerId)).toMatchObject({ markdown: CLOSED, closed: true });
  });

  it.each([
    ['closed', leave],
    ['unknown', (s: Started) => failLookups(s.h, MEMBERS)],
  ])('that the words correct passes its chats on although they are %s by the time the new card is made, since the model read it', async (_what, shut) => {
    const s = await setup();
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps' }), text('Card is up.'));
    answered(await ask(s, 'make a task of that', { reply: REPLY }));
    s.h.model.script(() => {
      shut(s);
      return tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps', due_date: '2026-11-30' });
    }, text('Card is up.'));
    await ask(s, 'no, make it due 30 November', { clientId: 'client-0002' });
    recover(s);
    leave(s);

    const { cards } = await checked(s);

    expect(cards).toHaveLength(1);
    expect(cards![0]).toMatchObject({ state: 'changed', replaced: true });
    expect(JSON.stringify(cards)).not.toContain('Spend the 40');
  });

  it('is not told to a turn that corrects it while quoting an answer of another group, since that turn could not be bound to both', async () => {
    const s = await setup();
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', originChatId: MEMBERS });
    s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps' }), text('Card is up.'));
    answered(await ask(s, 'make a task of that', { reply: REPLY }));
    await exchange(s.h, null, QUESTION + 10, 'hall', AMINA, { text: 'The hall is free on 5 December.', originChatId: GROUP_ID });
    s.h.model.script(text('Which one?'));

    answered(await ask(s, 'no, make it that day', { clientId: 'client-0009', reply: { messageId: QUESTION + 11, quote: 'The hall is free on 5 December.' } }));

    expect(JSON.stringify(s.h.model.requests.at(-1)!.messages)).not.toContain('The last card you sent this person');
  });

  it('passes its chats on to a new card that stands beside it, since the model read it', async () => {
    const s = await setup();
    const { id } = await waiting(s);
    s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40' }), text('Card is up.'));
    answered(await ask(s, 'and one for the 40', { change: id }));
    expect((await checked(s)).cards!.map(({ state }) => state)).toEqual(['waiting', 'waiting']);

    leave(s);

    expect(await checked(s)).not.toHaveProperty('cards');
  });

  it.each([
    ['closed to its asker', leave],
    ['unknown', (s: Started) => failLookups(s.h, MEMBERS)],
  ])('that is changed while its chats are %s never reaches the model', async (_what, shut) => {
    const s = await setup();
    const { id } = await waiting(s);
    shut(s);
    s.h.model.script(text('Which one?'));

    expect(answered(await ask(s, 'the 28th instead', { change: id })).answer!.markdown).toBe('Which one?');

    expect(JSON.stringify(s.h.model.requests)).not.toContain('Spend the 40 on lamps');
    expect((await s.h.rawStore.getPending(id))!.state).toBe('pending');
  });

  it('of another person never reaches the model of who names it, and stays as it is', async () => {
    const s = await setup();
    const { id } = await waiting(s, DUE, {}, BEK);
    s.h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-28' }), text('Card is up.'));

    answered(await ask(s, 'the 28th', { change: id }));

    expect(JSON.stringify(s.h.model.requests)).not.toContain('Spend the 40 on lamps');
    expect((await s.h.rawStore.getPending(id))!.state).toBe('pending');
  });

  it('that no process holds in memory is replaced all the same', async () => {
    const s = await setup();
    const { id } = await waiting(s);
    s.h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-28' }), text('Card is up.'));

    answered(await ask(s, 'the 28th', { change: id }));

    const cards = (await checked(s)).cards!;
    expect(cards).toHaveLength(2);
    const now = cards.find((card) => card.id !== id)!;
    expect(now).toMatchObject({ kind: 'set_due_date', state: 'waiting' });
    expect(cards.find((card) => card.id === id)).toMatchObject({ state: 'changed', replaced: true, replacedBy: now.id });
  });

  it('gives the answer to its change no second time once its asker left that chat', async () => {
    const s = await setup();
    const { id } = await waiting(s);
    s.h.model.script(text('Spend the 40 on lamps it is.'));
    const send = () => ask(s, 'keep it so', { change: id });
    expect(answered(await send()).answer!.markdown).toBe('Spend the 40 on lamps it is.');

    leave(s);

    expect(outcome(await send())).toEqual(REFUSED);
  });

  it('keeps the answer to its change back when its asker left that chat while the model worked', async () => {
    const s = await setup();
    const { id } = await waiting(s);
    s.h.model.script(() => {
      leave(s);
      return text('Spend the 40 on lamps it is.');
    });

    expect(outcome(await ask(s, 'keep it so', { change: id }))).toEqual(REFUSED);
  });

  it('puts a repeated send of its change off while Telegram does not answer for its chat, and gives the answer again after', async () => {
    const s = await setup();
    const { id } = await waiting(s);
    s.h.model.script(text('Kept as it is.'));
    const send = () => ask(s, 'keep it so', { change: id });
    answered(await send());
    failLookups(s.h, MEMBERS);

    expect(outcome(await send())).toEqual(BUSY);

    recover(s);
    expect(answered(await send()).answer!.markdown).toBe('Kept as it is.');
    expect(s.h.model.requests).toHaveLength(1);
  });

  /** A card on OPS-12 made of the quoted answer. */
  async function madeOf(s: Started, from: object = FROM): Promise<{ id: string; messageId: number }> {
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...from });
    s.h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    answered(await ask(s, 'move OPS-12 as it says there', { reply: REPLY }));
    return ((await checked(s)).cards as [{ id: string; messageId: number }])[0];
  }
  const toldReplaced = (s: Started): unknown => s.h.model.toolResults(s.h.model.requests.length - 1).map((result) => (JSON.parse(result.content as string) as { replaced?: unknown }).replaced);

  it.each([
    ['closed', leave, () => undefined],
    ['unknown', (s: Started) => failLookups(s.h, MEMBERS), recover],
  ])('leaves its place to a new request of its asker while its chats are %s, and binds that one to nothing', async (_what, shut, back) => {
    const s = await setup();
    const old = await madeOf(s);
    shut(s);
    s.h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-05' }), text('Card is up.'));

    answered(await ask(s, 'set OPS-12 due 5 December', { clientId: 'client-0009' }));

    expect(toldReplaced(s)).toEqual([[CLOSED]]);
    const cards = (await checked(s)).cards!;
    expect(cards).toMatchObject([{ id: old.id, state: 'changed', replaced: true, replacedBy: cards[1]!.id }, { state: 'waiting' }]);
    back(s);
    expect(await confirm(s, { own: cards[1]!.id })).toEqual([200, { cards: [{ id: cards[1]!.id, state: 'done' }] }]);
  });

  it('that is changed and closes to its asker while the model works is replaced, and told by the neutral line', async () => {
    const s = await setup();
    const { id } = await waiting(s);
    s.h.model.script(() => {
      leave(s);
      return tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-28' });
    }, text('Card is up.'));

    await ask(s, 'the 28th', { change: id });

    expect(toldReplaced(s)).toEqual([[CLOSED]]);
    expect((await s.h.rawStore.getPending(id))!.state).toBe('cancelled');
    // The model read the changed card while it was open, so the new one stays bound to its chats.
    expect((await checked(s)).cards).toMatchObject([{ id, state: 'changed', replaced: true }]);
  });

  it('stays beside a new card that is bound to another group', async () => {
    const s = await setup();
    const old = await madeOf(s, { originChatId: MEMBERS });
    await exchange(s.h, null, QUESTION + 10, 'hall', AMINA, { text: 'The hall is free on 5 December.', originChatId: GROUP_ID });
    s.h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-05' }), text('Card is up.'));

    answered(await ask(s, 'move OPS-12 as it says there', { clientId: 'client-0009', reply: { messageId: QUESTION + 11, quote: 'The hall is free on 5 December.' } }));

    const cards = (await checked(s)).cards!;
    expect(cards).toMatchObject([{ id: old.id, state: 'waiting' }, { state: 'waiting' }]);
  });

  it('is still pressed in Telegram, where its message shows the text', async () => {
    const s = await setup();
    await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...FROM });
    s.h.model.script(tool('create_issue', { team: 'OPS', title: 'Spend the 40 on lamps' }), text('Card is up.'));
    await ask(s, 'make a task of that', { reply: REPLY });
    leave(s);

    await s.h.press(TG.amina, s.h.tg.latestShown(AMINA), confirmLabel(s.h.tg.latestShown(AMINA)));
    await s.h.app.idle();

    // The second one is the note under the new task that says who asked for it.
    expect(s.h.linear.mutations).toMatchObject([{ method: 'createIssue', args: [{ title: 'Spend the 40 on lamps' }] }, { method: 'addComment' }]);
  });

  describe('of several pages in Telegram', () => {
    const STALE = 'This button no longer works.';
    const UNCHECKED = 'I could not check the message just now. Press again in a moment.';
    /** A list of forty new tasks asked for on the quoted answer, which was drawn from the members group or from `from`; pressed when `ended`. */
    async function long(ended: boolean, from: { sourceChatIds?: number[] } = FROM): Promise<Started> {
      const s = await setup();
      await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'The lamp budget is 40.', ...from });
      const steps = Array.from({ length: 40 }, (_, i) => ({ action: 'create', team: 'OPS', title: `Lamp ${i + 1} ${'x'.repeat(80)}` }));
      s.h.model.script(tool('linear_batch', { steps }), text('Card is up.'));
      await ask(s, 'make tasks of that', { reply: REPLY });
      if (ended) await s.h.press(TG.amina, s.h.tg.latestShown(AMINA), confirmLabel(s.h.tg.latestShown(AMINA)));
      await s.h.app.idle();
      return s;
    }
    const shown = (s: Started): string => s.h.tg.latestShown(AMINA).text;
    async function turn(s: Started, button = 'Next ›'): Promise<string | undefined> {
      await s.h.press(TG.amina, s.h.tg.latestShown(AMINA), button);
      await s.h.app.idle();
      return s.h.tg.toasts.at(-1);
    }

    it.each([
      ['that waits', false],
      ['that ended', true],
    ])('%s turns no page once its asker left that chat', async (_what, ended) => {
      const s = await long(ended);
      const before = shown(s);
      expect(before).toContain('Lamp 1 ');
      leave(s);

      expect(await turn(s)).toBe(STALE);

      expect(shown(s)).toBe(before);
    });

    it.each([
      ['that waits', false],
      ['that ended', true],
    ])('%s turns no page while Telegram does not answer for that chat, and turns it after', async (_what, ended) => {
      const s = await long(ended);
      const before = shown(s);
      failLookups(s.h, MEMBERS);

      expect(await turn(s)).toBe(UNCHECKED);

      expect(shown(s)).toBe(before);
      recover(s);
      expect(await turn(s)).toBeUndefined();
      expect(shown(s)).toMatch(/\b2 of \d/);
      expect(shown(s)).not.toContain('Lamp 1 ');
    });

    it('turns its page without a lookup of any chat it was not drawn from', async () => {
      const s = await long(false, {});
      const before = asked(s, MEMBERS);

      expect(await turn(s)).toBeUndefined();

      expect(shown(s)).not.toContain('Lamp 1 ');
      expect(asked(s, MEMBERS)).toBe(before);
    });

    it('goes by what it was drawn from when its message is not in the history', async () => {
      const s = await long(false);
      await s.h.rawStore.deleteChatMessage(AMINA, null, s.h.tg.latestShown(AMINA).messageId);
      expect(await turn(s)).toBeUndefined();
      const second = shown(s);
      expect(second).not.toContain('Lamp 1 ');
      leave(s);

      expect(await turn(s, '‹ Previous')).toBe(STALE);

      expect(shown(s)).toBe(second);
    });

    it('turns no page when nothing says any more what it was drawn from', async () => {
      const s = await setup();
      const { id, messageId } = await waiting(s, { ...LIST, steps: Array.from({ length: 40 }, (_, i) => step(`Lamp ${i + 1} ${'x'.repeat(80)}`)) }, {});
      const press = async (): Promise<string | undefined> => {
        await s.h.press(TG.amina, { chatId: AMINA, messageId, text: '', html: '', buttons: [{ text: 'Next ›', data: `act:pg:${id}:2` }] }, 'Next ›');
        await s.h.app.idle();
        return s.h.tg.toasts.at(-1);
      };
      expect(await press()).toBeUndefined();
      await s.h.rawStore.deleteChatMessage(AMINA, null, messageId);

      expect(await press()).toBe(STALE);
    });
  });

  describe('that the asker takes back', () => {
    /** A register card made of the quoted answer, then the correction of it. */
    async function corrected(gone: boolean): Promise<Started> {
      const s = await setup();
      await exchange(s.h, null, QUESTION, 'lamps', AMINA, { text: 'Timur keeps the lamps.', ...FROM });
      const add = (team: string) => tool('update_person', { name: 'Timur Aliev', country: 'DE', team, role: 'Lampkeeper' });
      s.h.model.script(add('Events'), text('Card is up.'));
      await ask(s, 'add him to the people register', { reply: { messageId: ANSWER, quote: 'Timur keeps the lamps.' } });
      if (gone) leave(s);
      s.h.model.script(add('InfoCom'), text('Card is up.'));
      answered(await ask(s, 'no, infocom not events', { clientId: 'client-0002' }));
      return s;
    }
    const lastCard = (s: Started): string => /<card>\n([^]*)\n<\/card>/.exec(s.h.model.requests.flatMap(({ messages }) => messages).flatMap(({ content }) => (typeof content === 'string' ? [] : content)).flatMap((block) => (block.type === 'text' && block.text.startsWith('The last card you sent') ? [block.text] : [])).at(-1)!)![1]!;
    const replaced = (s: Started): unknown => s.h.model.toolResults(s.h.model.requests.length - 1).map((result) => (JSON.parse(result.content as string) as { replaced?: unknown }).replaced);
    const WORDS = 'Add to the people register\n\nTimur Aliev\nName: Timur Aliev\nCountry: DE\nTeam: Events\nRole: Lampkeeper';

    it.each([
      ['with its fields', false, WORDS],
      ['by a neutral line once they left that chat', true, CLOSED],
    ])('is named to the model %s', async (_what, gone, words) => {
      expect(lastCard(await corrected(gone))).toBe(words);
    });

    it.each([
      ['with its fields', false, WORDS],
      ['by a neutral line once they left that chat', true, CLOSED],
    ])('is told to the model as replaced %s', async (_what, gone, words) => {
      expect(replaced(await corrected(gone))).toEqual([[words]]);
    });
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
