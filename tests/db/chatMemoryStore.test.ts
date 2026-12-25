import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ActionFactSave, ChatAnswerOf, ChatMessageQuery, ChatMessageRecord, ChatContextQuery, NewSavedFact, SavedFactQuery } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const T0 = new Date('2026-12-01T10:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const CHAT = -1001234567890;
const OTHER_CHAT = -1009876543210;

function msg(messageId: number, text: string, over: Partial<ChatMessageRecord> = {}): ChatMessageRecord {
  return {
    chatId: CHAT,
    conversationId: null,
    threadId: null,
    messageId,
    senderId: 5_123_456_789,
    senderName: 'Amina',
    chatTitle: 'Exec',
    date: at(messageId),
    text,
    revision: 0,
    ...over,
  };
}

function query(over: Partial<ChatMessageQuery> = {}): ChatMessageQuery {
  return { chatIds: [CHAT], privateRows: { only: null }, terms: [], match: 'all', since: at(-10_000), limit: 50, includeExecRows: true, ...over };
}

const ids = (rows: ChatMessageRecord[]) => rows.map((row) => row.messageId);

describe('recordChatMessage', () => {
  it('inserts a message and reads it back with every field', async () => {
    const stored = msg(7, 'The budget is approved', { threadId: 12, chatTitle: null });
    expect(await store.recordChatMessage(stored)).toBe(true);
    expect(await store.getChatMessage(CHAT, null, 7)).toEqual(stored);
    expect(await store.getChatMessage(CHAT, null, 8)).toBeNull();
  });

  it('ignores a duplicate insert and keeps the first text', async () => {
    expect(await store.recordChatMessage(msg(1, 'first text'))).toBe(true);
    expect(await store.recordChatMessage(msg(1, 'second text'))).toBe(false);
    expect((await store.getChatMessage(CHAT, null, 1))?.text).toBe('first text');
  });

  it('keys by chat and message id together', async () => {
    await store.recordChatMessage(msg(1, 'in chat one'));
    expect(await store.recordChatMessage(msg(1, 'in chat two', { chatId: OTHER_CHAT }))).toBe(true);
    expect((await store.getChatMessage(OTHER_CHAT, null, 1))?.text).toBe('in chat two');
  });
});

describe('editChatMessage', () => {
  it('updates the text of an existing row and keeps the other fields', async () => {
    await store.recordChatMessage(msg(1, 'old budget'));
    expect(await store.editChatMessage(CHAT, null, 1, 'new schedule')).toBe(true);
    expect(await store.getChatMessage(CHAT, null, 1)).toEqual(msg(1, 'new schedule', { revision: 1 }));
    expect(ids(await store.searchChatMessages(query({ terms: ['sched'] })))).toEqual([1]);
    expect(await store.searchChatMessages(query({ terms: ['budg'] }))).toEqual([]);
  });

  it('adds one to the revision on every edit, and a write never sets it', async () => {
    await store.recordChatMessage(msg(1, 'first', { revision: 7 }));
    expect((await store.getChatMessage(CHAT, null, 1))?.revision).toBe(0);
    await store.editChatMessage(CHAT, null, 1, 'second');
    await store.editChatMessage(CHAT, null, 1, 'third');
    expect((await store.getChatMessage(CHAT, null, 1))?.revision).toBe(2);
  });

  it('never inserts a missing row', async () => {
    expect(await store.editChatMessage(CHAT, null, 99, 'ghost')).toBe(false);
    expect(await store.getChatMessage(CHAT, null, 99)).toBeNull();
    expect(await store.searchChatMessages(query())).toEqual([]);
  });
});

describe('deleteChatMessage', () => {
  it('deletes one row and reports whether it existed', async () => {
    await store.recordChatMessage(msg(1, 'a'));
    await store.recordChatMessage(msg(2, 'b'));
    expect(await store.deleteChatMessage(CHAT, null, 1)).toBe(true);
    expect(await store.deleteChatMessage(CHAT, null, 1)).toBe(false);
    expect(ids(await store.searchChatMessages(query()))).toEqual([2]);
  });
});

describe('setChatReaction', () => {
  const window: ChatContextQuery = { chatId: CHAT, conversationId: null, threadId: null, since: at(-10_000), excludeMessageId: null, limit: 10, includeExecRows: true };
  const read = async () => (await store.chatContext(window)).map((row) => [row.messageId, row.reaction ?? null]);

  it('stores one emoji on one row, replaces and removes it, and leaves the revision', async () => {
    await store.recordChatMessage(msg(1, 'a'));
    await store.recordChatMessage(msg(2, 'b'));

    expect(await store.setChatReaction(CHAT, null, 1, '❤️')).toBe(true);
    expect(await read()).toEqual([[2, null], [1, '❤️']]);
    await store.setChatReaction(CHAT, null, 1, '🤝');
    expect(await read()).toEqual([[2, null], [1, '🤝']]);
    await store.setChatReaction(CHAT, null, 1, null);
    expect(await read()).toEqual([[2, null], [1, null]]);
    expect((await store.getChatMessage(CHAT, null, 1))?.revision).toBe(0);
  });

  it('reports a missing row and stores nothing', async () => {
    expect(await store.setChatReaction(CHAT, null, 9, '👍')).toBe(false);
    expect(await store.getChatMessage(CHAT, null, 9)).toBeNull();
  });
});

describe('searchChatMessages', () => {
  beforeEach(async () => {
    await store.recordChatMessage(msg(1, 'The budget for the trip'));
    await store.recordChatMessage(msg(2, 'Trip schedule is ready'));
    await store.recordChatMessage(msg(3, 'Budget and schedule review'));
    await store.recordChatMessage(msg(4, 'Lunch tomorrow'));
  });

  it('finds a word by its prefix', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ['budg'] })))).toEqual([3, 1]);
  });

  it('leaves out the bot rows stored under the exec tier unless asked to include them', async () => {
    const bot = { senderId: null, senderName: 'RaisBobo' };
    await store.recordChatMessage(msg(5, 'Budget answer for an exec', { ...bot, answer: { replyTo: 3, askerId: 7001, tier: 'exec', rank: 'exec', card: false } }));
    await store.recordChatMessage(msg(6, 'Budget answer for a member', { ...bot, answer: { replyTo: 3, askerId: 7001, tier: 'member', rank: 'member', card: false } }));
    await store.recordChatMessage(msg(7, 'Budget answer to a forgotten question', { ...bot, answer: { replyTo: 99, askerId: 7001, tier: 'member', rank: 'member', card: false } }));

    expect(ids(await store.searchChatMessages(query({ terms: ['budg'] })))).toEqual([6, 5, 3, 1]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budg'], includeExecRows: false })))).toEqual([6, 3, 1]);
  });

  it('leaves out the bot rows of the officer rank unless officer rows are asked for', async () => {
    const bot = { senderId: null, senderName: 'RaisBobo' };
    await store.recordChatMessage(msg(5, 'Budget answer for an officer', { ...bot, answer: { replyTo: 3, askerId: 7001, tier: 'member', rank: 'officer', card: false } }));
    await store.recordChatMessage(msg(6, 'Budget answer for a member', { ...bot, answer: { replyTo: 3, askerId: 7001, tier: 'member', rank: 'member', card: false } }));

    expect(ids(await store.searchChatMessages(query({ terms: ['budg'], includeOfficerRows: false })))).toEqual([6, 3, 1]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budg'], includeOfficerRows: true })))).toEqual([6, 5, 3, 1]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budg'] })))).toEqual([6, 5, 3, 1]);
  });

  it('does not match a prefix inside a word', async () => {
    expect(await store.searchChatMessages(query({ terms: ['udget'] }))).toEqual([]);
  });

  it('requires every term for match all', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ['budget', 'sched'], match: 'all' })))).toEqual([3]);
  });

  it('accepts any term for match any', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ['budget', 'sched'], match: 'any' })))).toEqual([3, 2, 1]);
  });

  it('matches every text when there are no terms', async () => {
    expect(ids(await store.searchChatMessages(query()))).toEqual([4, 3, 2, 1]);
  });

  it('is case insensitive', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ['LUNCH'] })))).toEqual([4]);
  });

  describe('by senderIds', () => {
    const RUKH = 7_003;
    beforeEach(async () => {
      await store.recordChatMessage(msg(10, 'Когда отчёт?', { senderId: RUKH, senderName: 'Р' }));
      await store.recordChatMessage(msg(11, 'Ещё вопрос', { senderId: RUKH, senderName: 'Р' }));
      await store.recordChatMessage(msg(12, '', { senderId: RUKH, senderName: 'Р' }));
      await store.recordChatMessage(msg(13, 'Другой автор', { senderId: 7_004, senderName: 'Bek' }));
    });

    it('returns only those senders, newest first, without requiring terms', async () => {
      expect(ids(await store.searchChatMessages(query({ senderIds: [RUKH] })))).toEqual([11, 10]);
      expect(ids(await store.searchChatMessages(query({ senderIds: [RUKH, 7_004] })))).toEqual([13, 11, 10]);
      expect(await store.searchChatMessages(query({ senderIds: [] }))).toEqual([]);
      expect(await store.searchChatMessages(query({ senderIds: [123] }))).toEqual([]);
    });

    it('stays inside the listed chats and the since bound', async () => {
      await store.recordChatMessage(msg(1, 'в другом чате', { chatId: OTHER_CHAT, senderId: RUKH }));
      expect(ids(await store.searchChatMessages(query({ senderIds: [RUKH], since: at(11) })))).toEqual([11]);
      expect((await store.searchChatMessages(query({ senderIds: [RUKH], chatIds: [OTHER_CHAT] }))).map((row) => row.text)).toEqual(['в другом чате']);
    });

    it('flags bot=true only for the bot\'s own rows, not for a sender-less chat row', async () => {
      await store.recordChatMessage(
        msg(20, 'bot answer', { senderId: null, senderName: 'RaisBobo', answer: { replyTo: 10, askerId: RUKH, tier: 'member', rank: 'member', card: false } }),
      );
      await store.recordChatMessage(msg(21, 'on behalf of a chat', { senderId: null, senderName: 'RaisBobo' }));
      const rows = await store.searchChatMessages(query({ terms: [] }));
      expect(rows.filter((row) => [10, 13, 20, 21].includes(row.messageId)).map((row) => [row.messageId, row.bot]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
        [10, false],
        [13, false],
        [20, true],
        [21, false],
      ]);
    });

    it('never returns the bot rows, which have no sender', async () => {
      await store.recordChatMessage(
        msg(14, 'bot answer', { senderId: null, senderName: 'RaisBobo', answer: { replyTo: 10, askerId: RUKH, tier: 'member', rank: 'member', card: false } }),
      );
      expect(ids(await store.searchChatMessages(query({ senderIds: [RUKH] })))).toEqual([11, 10]);
    });

    it('keeps the exec-tier and forgotten-question rules for an answer row carrying a sender id', async () => {
      await store.recordChatMessage(msg(15, 'exec tier row', { senderId: RUKH, answer: { replyTo: 10, askerId: RUKH, tier: 'exec', rank: 'exec', card: false } }));
      await store.recordChatMessage(msg(16, 'member tier row', { senderId: RUKH, answer: { replyTo: 10, askerId: RUKH, tier: 'member', rank: 'member', card: false } }));
      await store.recordChatMessage(msg(17, 'forgotten question row', { senderId: RUKH, answer: { replyTo: 99, askerId: RUKH, tier: 'member', rank: 'member', card: false } }));
      expect(ids(await store.searchChatMessages(query({ senderIds: [RUKH] })))).toEqual([16, 15, 11, 10]);
      expect(ids(await store.searchChatMessages(query({ senderIds: [RUKH], includeExecRows: false })))).toEqual([16, 11, 10]);
    });
  });

  it('returns only the listed chats', async () => {
    await store.recordChatMessage(msg(1, 'budget elsewhere', { chatId: OTHER_CHAT }));
    expect(await store.searchChatMessages(query({ chatIds: [], terms: ['budget'] }))).toEqual([]);
    const rows = await store.searchChatMessages(query({ chatIds: [OTHER_CHAT], terms: ['budget'] }));
    expect(rows.map((row) => [row.chatId, row.text])).toEqual([[OTHER_CHAT, 'budget elsewhere']]);
    const both = await store.searchChatMessages(query({ chatIds: [CHAT, OTHER_CHAT], terms: ['budget'] }));
    expect(both.map((row) => `${row.chatId}:${row.messageId}`).sort()).toEqual([`${CHAT}:1`, `${CHAT}:3`, `${OTHER_CHAT}:1`].sort());
  });

  it('applies the since bound inclusively', async () => {
    expect(ids(await store.searchChatMessages(query({ since: at(3) })))).toEqual([4, 3]);
  });

  it('applies the until bound inclusively', async () => {
    expect(ids(await store.searchChatMessages(query({ until: at(2) })))).toEqual([2, 1]);
    expect(ids(await store.searchChatMessages(query({ since: at(2), until: at(3) })))).toEqual([3, 2]);
  });

  it('returns newest first and cuts at the limit', async () => {
    expect(ids(await store.searchChatMessages(query({ limit: 2 })))).toEqual([4, 3]);
    expect(await store.searchChatMessages(query({ limit: 0 }))).toEqual([]);
  });

  it('orders messages with the same time by message id, newest first', async () => {
    await store.recordChatMessage(msg(10, 'same moment', { date: at(20) }));
    await store.recordChatMessage(msg(11, 'same moment', { date: at(20) }));
    expect(ids(await store.searchChatMessages(query({ terms: ['moment'] })))).toEqual([11, 10]);
  });
});

describe('tsquery special characters in terms', () => {
  beforeEach(async () => {
    await store.recordChatMessage(msg(1, 'The budget for the trip'));
    await store.recordChatMessage(msg(2, 'Lunch tomorrow'));
    await store.recordChatMessage(msg(3, "Mike's plan"));
  });

  it.each(['&', '|', '!', ':', '*', '(', ')', "'"])('does not error on a term containing %s', async (character) => {
    await expect(store.searchChatMessages(query({ terms: [`budg${character}`] }))).resolves.toBeDefined();
    await expect(store.searchChatMessages(query({ terms: [`${character}budg${character}`], match: 'any' }))).resolves.toBeDefined();
  });

  it('drops the syntax characters and keeps the letters', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ["bud&|!:*()'get"] })))).toEqual([1]);
  });

  it('does not let a negation or operator widen the result', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ['!budget'] })))).toEqual([1]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budget|lunch'], match: 'all' })))).toEqual([]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budget&lunch'], match: 'all' })))).toEqual([]);
  });

  it('ignores a term of syntax characters only next to a real term', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ['budget', "&|!:*()'"], match: 'any' })))).toEqual([1]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budget', "&|!:*()'"], match: 'all' })))).toEqual([1]);
  });

  it('treats a lone syntax-only term as no condition (matches every text)', async () => {
    expect(ids(await store.searchChatMessages(query({ terms: ["&|!:*()'"] })))).toEqual([3, 2, 1]);
  });
});

describe('Uzbek text', () => {
  it('finds oʻquv by its prefix', async () => {
    await store.recordChatMessage(msg(1, 'Yangi oʻquv yili boshlandi'));
    await store.recordChatMessage(msg(2, 'Lunch tomorrow'));
    const byPrefix = await store.searchChatMessages(query({ terms: ['oʻq'] }));
    const whole = await store.searchChatMessages(query({ terms: ['oʻquv'] }));
    expect(ids(byPrefix)).toEqual([1]);
    expect(ids(whole)).toEqual([1]);
  });
});

describe('purgeChatMessages', () => {
  it('deletes only rows before the cutoff and returns the count', async () => {
    await store.recordChatMessage(msg(1, 'old one', { date: at(1) }));
    await store.recordChatMessage(msg(2, 'old two', { date: at(2) }));
    await store.recordChatMessage(msg(3, 'at the cutoff', { date: at(3) }));
    await store.recordChatMessage(msg(4, 'after', { date: at(4) }));
    await store.recordChatMessage(msg(1, 'other chat old', { chatId: OTHER_CHAT, date: at(1) }));
    expect(await store.purgeChatMessages(at(3))).toBe(3);
    expect(ids(await store.searchChatMessages(query()))).toEqual([4, 3]);
    expect(await store.getChatMessage(OTHER_CHAT, null, 1)).toBeNull();
    expect(await store.purgeChatMessages(at(3))).toBe(0);
  });
});

describe('saved facts', () => {
  function fact(text: string, over: Partial<NewSavedFact> = {}): NewSavedFact {
    return {
      text,
      savedBy: 5_123_456_789,
      sourceChatId: CHAT,
      sourceMessageId: 42,
      sourceChatTitle: 'Exec',
      sourceDate: at(0),
      savedAt: at(100),
      visibility: 'exec',
      ...over,
    };
  }
  function factQuery(over: Partial<SavedFactQuery> = {}): SavedFactQuery {
    return { terms: [], match: 'all', membersOnly: false, limit: 50, ...over };
  }

  it('saves a fact with a generated id and returns it as stored', async () => {
    const saved = await store.saveFact(fact('Dues are 50000 per term', { sourceMessageId: null, sourceChatTitle: null }));
    expect(saved.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(await store.searchSavedFacts(factQuery({ terms: ['dues'] }))).toEqual([saved]);
  });

  it('filters by visibility: membersOnly returns only members facts', async () => {
    await store.saveFact(fact('exec only budget', { visibility: 'exec', sourceDate: at(1) }));
    const open = await store.saveFact(fact('members budget', { visibility: 'members', sourceDate: at(2) }));
    const all = await store.searchSavedFacts(factQuery({ terms: ['budget'] }));
    expect(all.map((row) => row.text)).toEqual(['members budget', 'exec only budget']);
    expect(await store.searchSavedFacts(factQuery({ terms: ['budget'], membersOnly: true }))).toEqual([open]);
  });

  it('matches by prefix, all versus any, and orders newest source first with a limit', async () => {
    await store.saveFact(fact('budget alpha', { sourceDate: at(1) }));
    await store.saveFact(fact('schedule beta', { sourceDate: at(2) }));
    await store.saveFact(fact('budget schedule gamma', { sourceDate: at(3) }));
    const texts = async (over: Partial<SavedFactQuery>) => (await store.searchSavedFacts(factQuery(over))).map((row) => row.text);
    expect(await texts({ terms: ['budg'] })).toEqual(['budget schedule gamma', 'budget alpha']);
    expect(await texts({ terms: ['budget', 'sched'], match: 'all' })).toEqual(['budget schedule gamma']);
    expect(await texts({ terms: ['budget', 'sched'], match: 'any' })).toEqual(['budget schedule gamma', 'schedule beta', 'budget alpha']);
    expect(await texts({ limit: 1 })).toEqual(['budget schedule gamma']);
    expect(await texts({ limit: 0 })).toEqual([]);
  });

  it('does not error on tsquery syntax in terms', async () => {
    await store.saveFact(fact('budget alpha'));
    expect((await store.searchSavedFacts(factQuery({ terms: ["bud&|!:*()'get"] }))).map((row) => row.text)).toEqual(['budget alpha']);
  });

  const ACTION = '3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f607';
  async function runningAction(id = ACTION): Promise<void> {
    await store.createPending({ id, telegramUserId: 5_123_456_789, chatId: CHAT, kind: 'save_fact', payload: {}, createdAt: at(90), expiresAt: at(200) });
    expect(await store.claimPending(id, at(95))).toBe(true);
  }
  function actionSave(over: Partial<ActionFactSave> = {}): ActionFactSave {
    return { actionId: ACTION, sourceConversationId: null, fact: { ...fact('Gala budget is 900'), sourceMessageId: 42 }, sourceRevision: 0, sourceSince: at(-10), now: at(100), ...over };
  }

  it('saveFactForAction saves the fact and ends the action done in one step', async () => {
    await store.recordChatMessage(msg(42, 'The gala budget is 900'));
    await runningAction();

    expect(await store.saveFactForAction(actionSave())).toBe('saved');

    expect((await store.searchSavedFacts(factQuery({ terms: ['gala'] }))).map((f) => f.text)).toEqual(['Gala budget is 900']);
    expect(await store.getPending(ACTION)).toMatchObject({ state: 'done', resolvedAt: at(100) });
  });

  it('saveFactForAction saves nothing and ends the action cancelled when the source is gone, edited or too old', async () => {
    for (const [index, prepare] of [
      async () => {},
      async () => {
        await store.recordChatMessage(msg(42, 'The gala budget is 900'));
        await store.editChatMessage(CHAT, null, 42, 'The gala budget is 1200');
      },
      async () => store.recordChatMessage(msg(42, 'The gala budget is 900', { date: at(-11) })),
    ].entries()) {
      await truncateAll(prisma);
      await prepare();
      await runningAction();

      expect(await store.saveFactForAction(actionSave()), `case ${index}`).toBe('source_gone');

      expect(await store.searchSavedFacts(factQuery())).toEqual([]);
      expect(await store.getPending(ACTION)).toMatchObject({ state: 'cancelled', resolvedAt: at(100) });
    }
  });

  it('saveFactForAction changes nothing for an action that is not running', async () => {
    await store.recordChatMessage(msg(42, 'The gala budget is 900'));
    await store.createPending({ id: ACTION, telegramUserId: 5_123_456_789, chatId: CHAT, kind: 'save_fact', payload: {}, createdAt: at(90), expiresAt: at(200) });

    expect(await store.saveFactForAction(actionSave())).toBe('not_running');

    expect(await store.searchSavedFacts(factQuery())).toEqual([]);
    expect((await store.getPending(ACTION))?.state).toBe('pending');
    expect(await store.saveFactForAction(actionSave({ actionId: '00000000-0000-4000-8000-000000000000' }))).toBe('not_running');
  });

  it('saves at most one fact per action: a second save with the same action id is refused and rolled back', async () => {
    await store.recordChatMessage(msg(42, 'The gala budget is 900'));
    await runningAction();
    expect(await store.saveFactForAction(actionSave())).toBe('saved');
    // The same action running again (as a replay would leave it) still cannot save a second fact.
    await prisma.pendingAction.update({ where: { id: ACTION }, data: { state: 'running' } });

    await expect(store.saveFactForAction(actionSave())).rejects.toThrow(/saved_facts_action_id_key|Unique constraint|23505/);

    expect(await store.searchSavedFacts(factQuery())).toHaveLength(1);
    expect((await store.getPending(ACTION))?.state).toBe('running');
  });

  it('rejects a visibility the migration check does not allow', async () => {
    await expect(store.saveFact(fact('bad', { visibility: 'public' as unknown as 'exec' }))).rejects.toThrow(/saved_facts_visibility_check/);
    expect(await store.searchSavedFacts(factQuery())).toEqual([]);
  });
});

describe('reply columns', () => {
  it('returns a stored quote in the chat context only, never from a search or a single message read', async () => {
    await store.recordChatMessage(msg(77, 'the quoted answer', { date: at(-20_000) }));
    await store.recordChatMessage(msg(1, 'plain question', { reply: { messageId: 77, quote: 'zebraquote forbidden' }, quoteRank: 'member' }));

    expect(await store.searchChatMessages(query({ terms: ['zebraquote'] }))).toEqual([]);
    const read = [...(await store.searchChatMessages(query({ terms: ['plain'] }))), await store.getChatMessage(CHAT, null, 1)];
    expect(read.map((row) => row?.text)).toEqual(['plain question', 'plain question']);
    expect(JSON.stringify(read)).not.toContain('zebraquote');
    expect(await store.chatContext({ chatId: CHAT, conversationId: null, threadId: null, since: at(-10_000), excludeMessageId: null, limit: 50, includeExecRows: true })).toEqual([
      {
        messageId: 1,
        date: at(1),
        senderId: 5_123_456_789,
        senderName: 'Amina',
        text: 'plain question',
        bot: false,
        card: false,
        reply: { messageId: 77, quote: 'zebraquote forbidden' },
      },
    ]);
  });

  it('keeps a quote that names no message, and returns nothing of the reply to a reader below its rank', async () => {
    const asker = 5_123_456_789;
    const conversationId = '11111111-1111-4111-8111-111111111111';
    await store.createConversation({ id: conversationId, userId: asker, kind: 'chat', title: 'Ladder', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: at(0) });
    await store.recordChatMessage(msg(1, 'exec question', { chatId: asker, conversationId, reply: { quote: 'words of the answer' }, quoteRank: 'exec' }));
    const replies = async (includeExecRows: boolean) =>
      (await store.chatContext({ chatId: asker, conversationId, threadId: null, since: at(-10_000), excludeMessageId: null, limit: 50, includeExecRows })).map(({ text, reply }) => ({ text, reply }));

    expect(await prisma.$queryRaw`SELECT "quoted_message_id", "quote_text", "quote_rank" FROM "chat_messages"`).toEqual([{ quoted_message_id: null, quote_text: 'words of the answer', quote_rank: 'exec' }]);
    expect(await replies(true)).toEqual([{ text: 'exec question', reply: { quote: 'words of the answer' } }]);
    expect(await replies(false)).toEqual([{ text: 'exec question', reply: undefined }]);
  });

  it('stores no quote that names no message outside a conversation, where nothing would ever clear it', async () => {
    expect(await store.recordChatMessage(msg(1, 'plain question', { reply: { quote: 'words of the answer' }, quoteRank: 'exec' }))).toBe(true);

    expect(await prisma.$queryRaw`SELECT "text", "quote_text", "quote_rank" FROM "chat_messages"`).toEqual([{ text: 'plain question', quote_text: null, quote_rank: null }]);
  });

  it('returns a stored quote only to a reader who may see answers of its rank, and keeps the reply id for everyone', async () => {
    for (const id of [71, 72, 73, 74]) await store.recordChatMessage(msg(id, 'a quoted answer', { date: at(-20_000) }));
    await store.recordChatMessage(msg(1, 'exec reply', { reply: { messageId: 71, quote: 'exec quote' }, quoteRank: 'exec' }));
    await store.recordChatMessage(msg(2, 'officer reply', { reply: { messageId: 72, quote: 'officer quote' }, quoteRank: 'officer' }));
    await store.recordChatMessage(msg(3, 'member reply', { reply: { messageId: 73, quote: 'member quote' }, quoteRank: 'member' }));
    await store.recordChatMessage(msg(4, 'unranked reply', { reply: { messageId: 74, quote: 'unranked quote' } }));
    const replies = async (includeExecRows: boolean, includeOfficerRows: boolean) =>
      (await store.chatContext({ chatId: CHAT, conversationId: null, threadId: null, since: at(-10_000), excludeMessageId: null, limit: 50, includeExecRows, includeOfficerRows })).map(
        (row) => row.reply,
      );

    expect(await replies(true, true)).toEqual([{ messageId: 74 }, { messageId: 73, quote: 'member quote' }, { messageId: 72, quote: 'officer quote' }, { messageId: 71, quote: 'exec quote' }]);
    expect(await replies(false, true)).toEqual([{ messageId: 74 }, { messageId: 73, quote: 'member quote' }, { messageId: 72, quote: 'officer quote' }, { messageId: 71 }]);
    expect(await replies(false, false)).toEqual([{ messageId: 74 }, { messageId: 73, quote: 'member quote' }, { messageId: 72 }, { messageId: 71 }]);
  });
});

describe('chatContext', () => {
  const ASKER = 7001;
  const BOT = { senderId: null, senderName: 'RaisBobo' };
  const answered = (replyTo: number, over: Partial<ChatAnswerOf> = {}): ChatAnswerOf => ({ replyTo, askerId: ASKER, tier: 'exec', rank: 'exec', card: false, ...over });
  const context = (over: Partial<ChatContextQuery> = {}) =>
    store.chatContext({ chatId: CHAT, conversationId: null, threadId: null, since: at(-10_000), excludeMessageId: null, limit: 50, includeExecRows: true, ...over });
  const ids = async (over: Partial<ChatContextQuery> = {}) => (await context(over)).map((row) => row.messageId);
  const question = (id: number, text: string, over: Partial<ChatMessageRecord> = {}) => store.recordChatMessage(msg(id, text, { senderId: ASKER, ...over }));
  const reply = (id: number, text: string, replyTo: number, over: Partial<ChatMessageRecord> = {}, answer: Partial<ChatAnswerOf> = {}) =>
    store.recordChatMessage(msg(id, text, { ...BOT, answer: answered(replyTo, answer), ...over }));

  it('returns the messages of every sender and the bot, newest first, with who sent them', async () => {
    await question(1, 'first question');
    await reply(2, 'first answer', 1);
    await store.recordChatMessage(msg(3, 'a message of someone else', { senderId: 9, senderName: 'Bek' }));

    expect(await context()).toEqual([
      { messageId: 3, date: at(3), senderId: 9, senderName: 'Bek', text: 'a message of someone else', bot: false, card: false },
      { messageId: 2, date: at(2), senderId: null, senderName: 'RaisBobo', text: 'first answer', bot: true, card: false, rank: 'exec' },
      { messageId: 1, date: at(1), senderId: ASKER, senderName: 'Amina', text: 'first question', bot: false, card: false },
    ]);
  });

  it('reads the present state of the action behind a card, and none once the action is gone', async () => {
    const id = '7a1d1c52-3f0e-4a53-9d55-0c8f6c1b2a10';
    await question(1, 'pin this');
    await reply(2, 'Pin this message', 1, {}, { card: true });
    await store.createPending({ id, telegramUserId: ASKER, chatId: CHAT, kind: 'pin_message', payload: { kind: 'pin_message' }, createdAt: at(2), expiresAt: at(12) });
    await store.setCardMessage(id, 2);
    const cards = async () => (await context()).filter((row) => row.card).map((row) => row.cardState);

    expect(await cards()).toEqual(['pending']);
    expect((await context()).filter((row) => row.card).map((row) => row.cardAskerId)).toEqual([ASKER]);
    await store.claimPending(id, at(3));
    expect(await cards()).toEqual(['running']);
    const ended = async () => (await context()).filter((row) => row.card).map((row) => row.cardEndedAt);
    expect(await ended()).toEqual([undefined]);
    await store.finishPending(id, 'done', at(4));
    expect(await ended()).toEqual([at(4)]);
    await prisma.pendingAction.deleteMany();
    expect(await cards()).toEqual([undefined]);
  });

  it('names what an answer replied to only when the answer itself is read', async () => {
    await question(1, 'q');
    await reply(2, 'a', 1);

    expect(await store.getChatMessage(CHAT, null, 2)).toEqual({ ...msg(2, 'a', BOT), answerTier: 'exec', answerRank: 'exec', answerReplyTo: 1 });
    expect((await store.searchChatMessages(query({ terms: ['a'] }))).map((row) => row.answer)).toEqual([undefined]);
  });

  it('leaves out a bot row whose question is gone, a row older than the window and an empty text', async () => {
    await reply(2, 'answer to a forgotten question', 1);
    await question(3, 'someone else asks', { senderId: 9 });
    await question(5, 'too old', { date: at(-500) });
    await question(7, 'fine');
    await question(9, '');

    expect(await ids({ since: at(-100) })).toEqual([7, 3]);
  });

  it('applies the since bound to each message by its own date', async () => {
    await question(1, 'recent question', { date: at(-50) });
    await reply(2, 'answer dated before the window', 1, { date: at(-500) });
    await reply(4, 'answer inside the window', 1, { date: at(-30) });

    expect(await ids({ since: at(-100) })).toEqual([4, 1]);
  });

  it('includes a message dated exactly at the since bound', async () => {
    await question(1, 'on the bound', { date: at(-100) });
    await question(2, 'one minute before', { date: at(-101) });

    expect(await ids({ since: at(-100) })).toEqual([1]);
  });

  it('never joins an answer to a question of another chat with the same message id', async () => {
    await store.recordChatMessage(msg(1, 'same id in another chat', { chatId: OTHER_CHAT, senderId: ASKER }));
    await reply(2, 'answer whose question is in another chat', 1);

    expect(await ids()).toEqual([]);
  });

  it('orders rows with the same time by message id, newest first', async () => {
    await question(1, 'q1', { date: at(1) });
    await question(3, 'q3', { date: at(1) });
    await reply(2, 'a1', 1, { date: at(5) });
    await reply(4, 'a3', 3, { date: at(5) });

    expect(await ids()).toEqual([4, 2, 3, 1]);
  });

  it('matches the chat and the thread (null included)', async () => {
    await question(1, 'plain', { threadId: null });
    await reply(2, 'plain answer', 1, { threadId: null });
    await question(3, 'topic', { threadId: 7 });
    await reply(4, 'topic answer', 3, { threadId: 7 });
    await store.recordChatMessage(msg(1, 'other chat question', { chatId: OTHER_CHAT, senderId: ASKER }));
    await store.recordChatMessage(msg(2, 'other chat answer', { chatId: OTHER_CHAT, ...BOT, answer: answered(1) }));

    expect(await ids()).toEqual([2, 1]);
    expect(await ids({ threadId: 7 })).toEqual([4, 3]);
    expect(await ids({ chatId: OTHER_CHAT })).toEqual([2, 1]);
  });

  it('leaves out every exec-tier bot row when the exec rows are not included, and keeps people and member-tier rows', async () => {
    await question(1, 'as exec');
    await reply(2, 'exec answer', 1);
    await question(3, 'as member');
    await reply(4, 'member answer', 3, {}, { tier: 'member', rank: 'member' });

    expect(await ids({ includeExecRows: true })).toEqual([4, 3, 2, 1]);
    expect(await ids({ includeExecRows: false })).toEqual([4, 3, 1]);
  });

  it('leaves out the bot rows of the officer rank unless officer rows are asked for, and keeps people and member rows', async () => {
    await question(1, 'as officer');
    await reply(2, 'officer answer', 1, {}, { tier: 'member', rank: 'officer' });
    await question(3, 'as member');
    await reply(4, 'member answer', 3, {}, { tier: 'member', rank: 'member' });

    expect(await ids({ includeOfficerRows: false })).toEqual([4, 3, 1]);
    expect(await ids({ includeOfficerRows: true })).toEqual([4, 3, 2, 1]);
    expect(await ids({})).toEqual([4, 3, 2, 1]);
  });

  it('leaves out the excluded message and obeys the row limit, newest rows first', async () => {
    for (const id of [1, 2, 3]) await question(id, `q${id}`);

    expect(await ids({ excludeMessageId: 3 })).toEqual([2, 1]);
    expect(await ids({ limit: 2 })).toEqual([3, 2]);
    expect(await ids({ limit: 0 })).toEqual([]);
  });

  it('marks card rows, and shows a card at its edited text', async () => {
    await question(1, 'move it');
    await reply(2, 'Move due date', 1, {}, { card: true });
    await store.editChatMessage(CHAT, null, 2, 'Move due date\n\nDone');

    expect((await context()).map((row) => ({ id: row.messageId, text: row.text, bot: row.bot, card: row.card }))).toEqual([
      { id: 2, text: 'Move due date\n\nDone', bot: true, card: true },
      { id: 1, text: 'move it', bot: false, card: false },
    ]);
  });

  it('drops the answers when the question is deleted', async () => {
    await question(1, 'q');
    await reply(2, 'a', 1);
    await store.deleteChatMessage(CHAT, null, 1);

    expect(await ids()).toEqual([]);
  });

  it('rejects a tier the migration check does not allow', async () => {
    await question(1, 'q');
    await expect(reply(2, 'a', 1, {}, { tier: 'owner' as unknown as 'exec' })).rejects.toThrow(/chat_messages_tier_check/);
  });
});

describe('chatMark', () => {
  const mark = (since = at(0)) => store.chatMark(CHAT, null, since);

  it('stays the same while nothing in the chat changes', async () => {
    await store.recordChatMessage(msg(1, 'one'));

    expect(await mark()).toBe(await mark());
  });

  it('changes for a new row', async () => {
    await store.recordChatMessage(msg(1, 'one'));
    const before = await mark();
    await store.recordChatMessage(msg(2, 'two'));

    expect(await mark()).not.toBe(before);
  });

  it('changes when one row goes and another comes', async () => {
    await store.recordChatMessage(msg(1, 'one'));
    const before = await mark();
    await store.deleteChatMessage(CHAT, null, 1);
    await store.recordChatMessage(msg(2, 'two'));

    expect(await mark()).not.toBe(before);
  });

  it('changes for an edited text', async () => {
    await store.recordChatMessage(msg(1, 'one'));
    const before = await mark();
    await store.editChatMessage(CHAT, null, 1, 'one, edited');

    expect(await mark()).not.toBe(before);
  });

  it('changes for a reaction, and returns to the old mark when it is taken off', async () => {
    await store.recordChatMessage(msg(1, 'one'));
    const before = await mark();
    await store.setChatReaction(CHAT, null, 1, '👍');
    const reacted = await mark();
    await store.setChatReaction(CHAT, null, 1, null);

    expect(reacted).not.toBe(before);
    expect(await mark()).toBe(before);
  });

  it('ignores other chats, topics and rows before the date, and counts a row on the date', async () => {
    await store.recordChatMessage(msg(5, 'five'));
    const before = await mark(at(5));
    await store.recordChatMessage(msg(4, 'a minute too old'));
    await store.recordChatMessage(msg(6, 'elsewhere', { chatId: OTHER_CHAT }));
    await store.recordChatMessage(msg(7, 'in a topic', { threadId: 12 }));

    expect(await mark(at(5))).toBe(before);
    expect(await mark(at(6))).not.toBe(before);
  });
});

describe('searchChatMessages with filesOnly', () => {
  it('finds without a word every message that ends in the marker of a file, newest first', async () => {
    const texts = [
      '[photo]',
      'Our poster\n[image: poster.png]',
      'Ops transcript 21.12\nsecond line\n[PDF: ops [final].pdf]',
      '[file: members.xlsx]',
      'plain words',
      'see [photo] above',
      'glued to the words [PDF: ops.pdf]',
      '[PDF: ops.pdf]\nand more words',
      '[file: broken\nname.pdf]',
      '[voice]',
    ];
    for (const [index, text] of texts.entries()) await store.recordChatMessage(msg(index + 1, text));

    expect(ids(await store.searchChatMessages(query({ filesOnly: true })))).toEqual([4, 3, 2, 1]);
  });

  it('finds with a word only the files whose message has it', async () => {
    await store.recordChatMessage(msg(1, 'Ops transcript\n[PDF: ops.pdf]'));
    await store.recordChatMessage(msg(2, 'Budget\n[PDF: budget.pdf]'));
    await store.recordChatMessage(msg(3, 'The transcript is late'));

    expect(ids(await store.searchChatMessages(query({ filesOnly: true, terms: ['transcript'] })))).toEqual([1]);
  });

  it('leaves out an answer of the bot that ends like a marker', async () => {
    await store.recordChatMessage(msg(1, 'Ops transcript\n[PDF: ops.pdf]'));
    await store.recordChatMessage(msg(2, 'It is\n[PDF: ops.pdf]', { senderId: null, answer: { replyTo: 1, askerId: 5_123_456_789, tier: 'exec', rank: 'exec', card: false } }));

    expect(ids(await store.searchChatMessages(query({ filesOnly: true })))).toEqual([1]);
  });

  it('stays inside the chats of the query', async () => {
    await store.recordChatMessage(msg(1, '[PDF: ops.pdf]', { chatId: OTHER_CHAT }));

    expect(await store.searchChatMessages(query({ filesOnly: true }))).toEqual([]);
  });
});

const DM = 7_001;
const INVITE = 'newcomer@example.test';
const SHOWN_INVITE = `Invited Newcomer Test (${INVITE}) to team Operations.`;
const REDACTED_INVITE = 'Invited Newcomer Test ([email]) to team Operations.';

function cardMsg(messageId: number, text: string, over: Partial<ChatMessageRecord> = {}): ChatMessageRecord {
  return {
    chatId: DM,
    conversationId: null,
    threadId: null,
    messageId,
    senderId: null,
    senderName: 'RaisBobo',
    chatTitle: null,
    date: at(messageId),
    text,
    revision: 0,
    answer: { replyTo: 1, askerId: DM, tier: 'exec', rank: 'exec', card: true },
    ...over,
  };
}

const rawShown = async (chatId: number, messageId: number) =>
  (
    await prisma.$queryRaw<{ text: string; shown_text: string | null }[]>`
      SELECT "text", "shown_text" FROM "chat_messages" WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId}`
  )[0];

const addressesLeft = async (address: string) =>
  Number(
    (
      await prisma.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "chat_messages" WHERE "text" LIKE ${`%${address}%`} OR "shown_text" LIKE ${`%${address}%`}`
    )[0]?.count ?? 0,
  );

describe('card shown text', () => {
  it('keeps the app text apart from the redacted text, for the asker\'s private card only', async () => {
    expect(await store.recordChatMessage(cardMsg(1, REDACTED_INVITE), SHOWN_INVITE)).toBe(true);
    expect(await rawShown(DM, 1)).toEqual({ text: REDACTED_INVITE, shown_text: SHOWN_INVITE });

    const stored = await store.getChatMessage(DM, null, 1);
    expect(stored?.text).toBe(REDACTED_INVITE);
    expect('shownText' in (stored ?? {})).toBe(false);
    expect(JSON.stringify(stored)).not.toContain(INVITE);

    const context = await store.chatContext({ chatId: DM, conversationId: null, threadId: null, since: at(-10_000), excludeMessageId: null, limit: 10, includeExecRows: true });
    expect(context.map((row) => row.text)).toEqual([REDACTED_INVITE]);
    expect(JSON.stringify(context)).not.toContain(INVITE);

    const found = await store.searchChatMessages(query({ chatIds: [DM], terms: ['Invited'] }));
    expect(found.map((row) => row.messageId)).toEqual([1]);
    expect(JSON.stringify(found)).not.toContain(INVITE);

    expect(await store.cardShownTexts(DM, [1])).toEqual(new Map([[1, SHOWN_INVITE]]));
    expect(await store.cardShownTexts(DM + 1, [1])).toEqual(new Map());
    expect(await store.cardShownTexts(DM, [99])).toEqual(new Map());

    expect(await store.editChatMessage(DM, null, 1, REDACTED_INVITE, null)).toBe(true);
    expect(await rawShown(DM, 1)).toEqual({ text: REDACTED_INVITE, shown_text: null });
    expect(await store.cardShownTexts(DM, [1])).toEqual(new Map());
    expect(await store.editChatMessage(DM, null, 1, REDACTED_INVITE, SHOWN_INVITE)).toBe(true);
    expect(await store.cardShownTexts(DM, [1])).toEqual(new Map([[1, SHOWN_INVITE]]));

    await store.recordChatMessage(msg(2, REDACTED_INVITE, { chatId: DM }), SHOWN_INVITE);
    expect((await rawShown(DM, 2))?.shown_text).toBeNull();
    await store.recordChatMessage(cardMsg(3, REDACTED_INVITE, { chatId: CHAT }), SHOWN_INVITE);
    expect((await rawShown(CHAT, 3))?.shown_text).toBeNull();
  });

  it('leaves no address in the table when a card message or its conversation is deleted or purged', async () => {
    await store.recordChatMessage(cardMsg(1, REDACTED_INVITE), SHOWN_INVITE);
    expect(await addressesLeft(INVITE)).toBe(1);
    expect(await store.deleteChatMessage(DM, null, 1)).toBe(true);
    expect(await addressesLeft(INVITE)).toBe(0);
    expect(await rawShown(DM, 1)).toBeUndefined();

    const conversationId = '22222222-2222-4222-8222-222222222222';
    await store.createConversation({ id: conversationId, userId: DM, kind: 'chat', title: 'Invite', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: at(0) });
    await store.recordChatMessage(cardMsg(10, REDACTED_INVITE, { conversationId }), SHOWN_INVITE);
    expect(await addressesLeft(INVITE)).toBe(1);
    expect(await store.deleteConversation(DM, conversationId, at(30))).toBe(true);
    expect((await store.purgeConversations({ deletedUpTo: at(60), now: at(60) })).messages).toBe(1);
    expect(await addressesLeft(INVITE)).toBe(0);
    expect(await rawShown(DM, 10)).toBeUndefined();

    await store.recordChatMessage(cardMsg(20, REDACTED_INVITE, { date: at(1) }), SHOWN_INVITE);
    expect(await addressesLeft(INVITE)).toBe(1);
    expect(await store.purgeChatMessages(at(5))).toBe(1);
    expect(await addressesLeft(INVITE)).toBe(0);
  });
});
