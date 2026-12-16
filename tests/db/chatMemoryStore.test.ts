import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ActionFactSave, ChatAnswerOf, ChatMessageQuery, ChatMessageRecord, ChatWindowQuery, NewSavedFact, SavedFactQuery } from '../../src/store/types';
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
  return { chatIds: [CHAT], terms: [], match: 'all', since: at(-10_000), limit: 50, includeExecRows: true, ...over };
}

const ids = (rows: ChatMessageRecord[]) => rows.map((row) => row.messageId);

describe('recordChatMessage', () => {
  it('inserts a message and reads it back with every field', async () => {
    const stored = msg(7, 'The budget is approved', { threadId: 12, chatTitle: null });
    expect(await store.recordChatMessage(stored)).toBe(true);
    expect(await store.getChatMessage(CHAT, 7)).toEqual(stored);
    expect(await store.getChatMessage(CHAT, 8)).toBeNull();
  });

  it('ignores a duplicate insert and keeps the first text', async () => {
    expect(await store.recordChatMessage(msg(1, 'first text'))).toBe(true);
    expect(await store.recordChatMessage(msg(1, 'second text'))).toBe(false);
    expect((await store.getChatMessage(CHAT, 1))?.text).toBe('first text');
  });

  it('keys by chat and message id together', async () => {
    await store.recordChatMessage(msg(1, 'in chat one'));
    expect(await store.recordChatMessage(msg(1, 'in chat two', { chatId: OTHER_CHAT }))).toBe(true);
    expect((await store.getChatMessage(OTHER_CHAT, 1))?.text).toBe('in chat two');
  });
});

describe('editChatMessage', () => {
  it('updates the text of an existing row and keeps the other fields', async () => {
    await store.recordChatMessage(msg(1, 'old budget'));
    expect(await store.editChatMessage(CHAT, 1, 'new schedule')).toBe(true);
    expect(await store.getChatMessage(CHAT, 1)).toEqual(msg(1, 'new schedule', { revision: 1 }));
    expect(ids(await store.searchChatMessages(query({ terms: ['sched'] })))).toEqual([1]);
    expect(await store.searchChatMessages(query({ terms: ['budg'] }))).toEqual([]);
  });

  it('adds one to the revision on every edit, and a write never sets it', async () => {
    await store.recordChatMessage(msg(1, 'first', { revision: 7 }));
    expect((await store.getChatMessage(CHAT, 1))?.revision).toBe(0);
    await store.editChatMessage(CHAT, 1, 'second');
    await store.editChatMessage(CHAT, 1, 'third');
    expect((await store.getChatMessage(CHAT, 1))?.revision).toBe(2);
  });

  it('never inserts a missing row', async () => {
    expect(await store.editChatMessage(CHAT, 99, 'ghost')).toBe(false);
    expect(await store.getChatMessage(CHAT, 99)).toBeNull();
    expect(await store.searchChatMessages(query())).toEqual([]);
  });
});

describe('deleteChatMessage', () => {
  it('deletes one row and reports whether it existed', async () => {
    await store.recordChatMessage(msg(1, 'a'));
    await store.recordChatMessage(msg(2, 'b'));
    expect(await store.deleteChatMessage(CHAT, 1)).toBe(true);
    expect(await store.deleteChatMessage(CHAT, 1)).toBe(false);
    expect(ids(await store.searchChatMessages(query()))).toEqual([2]);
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
    await store.recordChatMessage(msg(5, 'Budget answer for an exec', { ...bot, answer: { replyTo: 3, askerId: 7001, tier: 'exec', card: false } }));
    await store.recordChatMessage(msg(6, 'Budget answer for a member', { ...bot, answer: { replyTo: 3, askerId: 7001, tier: 'member', card: false } }));

    expect(ids(await store.searchChatMessages(query({ terms: ['budg'] })))).toEqual([6, 5, 3, 1]);
    expect(ids(await store.searchChatMessages(query({ terms: ['budg'], includeExecRows: false })))).toEqual([6, 3, 1]);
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
    expect(await store.getChatMessage(OTHER_CHAT, 1)).toBeNull();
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
    return { actionId: ACTION, fact: { ...fact('Gala budget is 900'), sourceMessageId: 42 }, sourceRevision: 0, sourceSince: at(-10), now: at(100), ...over };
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
        await store.editChatMessage(CHAT, 42, 'The gala budget is 1200');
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

describe('chatWindow', () => {
  const ASKER = 7001;
  const BOT = { senderId: null, senderName: 'RaisBobo' };
  const answered = (replyTo: number, over: Partial<ChatAnswerOf> = {}): ChatAnswerOf => ({ replyTo, askerId: ASKER, tier: 'exec', card: false, ...over });
  const window = (over: Partial<ChatWindowQuery> = {}) =>
    store.chatWindow({ chatId: CHAT, threadId: null, askerId: ASKER, tier: 'exec', since: at(-10_000), excludeMessageId: null, limit: 50, includeExecRows: true, ...over });
  const question = (id: number, text: string, over: Partial<ChatMessageRecord> = {}) => store.recordChatMessage(msg(id, text, { senderId: ASKER, ...over }));
  const reply = (id: number, text: string, replyTo: number, over: Partial<ChatMessageRecord> = {}, answer: Partial<ChatAnswerOf> = {}) =>
    store.recordChatMessage(msg(id, text, { ...BOT, answer: answered(replyTo, answer), ...over }));

  it('returns the bot rows with the question they answer, newest first', async () => {
    await question(1, 'first question');
    await reply(2, 'first answer', 1);
    await question(3, 'second question');
    await reply(4, 'second answer', 3);

    expect(await window()).toEqual([
      { questionId: 3, question: 'second question', answerId: 4, answer: 'second answer', card: false },
      { questionId: 1, question: 'first question', answerId: 2, answer: 'first answer', card: false },
    ]);
  });

  it('keeps the exchange columns out of every read path', async () => {
    await question(1, 'q');
    await reply(2, 'a', 1);

    expect(await store.getChatMessage(CHAT, 2)).toEqual({ ...msg(2, 'a', BOT), answerTier: 'exec' });
    expect((await store.searchChatMessages(query({ terms: ['a'] }))).map((row) => row.answer)).toEqual([undefined]);
  });

  it('leaves out a row whose question is gone, not the asker or older than the window', async () => {
    await reply(2, 'answer to a forgotten question', 1);
    await question(3, 'someone else asks', { senderId: 9 });
    await reply(4, 'answer to someone else', 3);
    await question(5, 'too old', { date: at(-500) });
    await reply(6, 'answer to the old question', 5);
    await question(7, 'fine');
    await reply(8, 'fine answer', 7);

    expect((await window({ since: at(-100) })).map((row) => row.answerId)).toEqual([8]);
  });

  it('applies the since bound to the answer as well as to the question', async () => {
    await question(1, 'recent question', { date: at(-50) });
    await reply(2, 'answer dated before the window', 1, { date: at(-500) });
    await question(3, 'another recent question', { date: at(-40) });
    await reply(4, 'answer inside the window', 3, { date: at(-30) });

    expect((await window({ since: at(-100) })).map((row) => row.answerId)).toEqual([4]);
  });

  it('never joins the answer to a question of another sender with the same message id', async () => {
    await question(1, 'asked by someone else', { senderId: 9 });
    await reply(2, 'answer to the asker', 1);
    await store.recordChatMessage(msg(1, 'same id in another chat', { chatId: OTHER_CHAT, senderId: ASKER }));

    expect(await window()).toEqual([]);
  });

  it('orders rows with the same time by answer id, newest first', async () => {
    await question(1, 'q1', { date: at(1) });
    await question(3, 'q3', { date: at(1) });
    await reply(2, 'a1', 1, { date: at(5) });
    await reply(4, 'a3', 3, { date: at(5) });

    expect((await window()).map((row) => row.answerId)).toEqual([4, 2]);
  });

  it('matches the chat, the thread (null included), the asker and the tier', async () => {
    await question(1, 'plain', { threadId: null });
    await reply(2, 'plain answer', 1, { threadId: null });
    await question(3, 'topic', { threadId: 7 });
    await reply(4, 'topic answer', 3, { threadId: 7 });
    await question(5, 'as member');
    await reply(6, 'member answer', 5, {}, { tier: 'member' });
    await store.recordChatMessage(msg(1, 'other chat question', { chatId: OTHER_CHAT, senderId: ASKER }));
    await store.recordChatMessage(msg(2, 'other chat answer', { chatId: OTHER_CHAT, ...BOT, answer: answered(1) }));

    expect((await window()).map((row) => row.answerId)).toEqual([2]);
    expect((await window({ threadId: 7 })).map((row) => row.answerId)).toEqual([4]);
    expect((await window({ tier: 'member' })).map((row) => row.answerId)).toEqual([6]);
    expect(await window({ askerId: 12345 })).toEqual([]);
    expect((await window({ chatId: OTHER_CHAT })).map((row) => row.answerId)).toEqual([2]);
  });

  it('leaves out the exec-tier answers when the exec rows are not included, and keeps the member-tier ones', async () => {
    await question(1, 'as exec');
    await reply(2, 'exec answer', 1);
    await question(3, 'as member');
    await reply(4, 'member answer', 3, {}, { tier: 'member' });

    expect((await window({ includeExecRows: true })).map((row) => row.answerId)).toEqual([2]);
    expect(await window({ includeExecRows: false })).toEqual([]);
    expect((await window({ tier: 'member', includeExecRows: false })).map((row) => row.answerId)).toEqual([4]);
  });

  it('leaves out the exchange of the excluded message and obeys the row limit, newest rows first', async () => {
    for (const id of [1, 3, 5]) {
      await question(id, `q${id}`);
      await reply(id + 1, `a${id}`, id);
    }

    expect((await window({ excludeMessageId: 5 })).map((row) => row.questionId)).toEqual([3, 1]);
    expect((await window({ limit: 2 })).map((row) => row.questionId)).toEqual([5, 3]);
    expect(await window({ limit: 0 })).toEqual([]);
  });

  it('marks card rows, and shows a card at its edited text', async () => {
    await question(1, 'move it');
    await reply(2, 'Move due date', 1, {}, { card: true });
    await store.editChatMessage(CHAT, 2, 'Move due date\n\nDone');

    expect(await window()).toEqual([{ questionId: 1, question: 'move it', answerId: 2, answer: 'Move due date\n\nDone', card: true }]);
  });

  it('drops the exchange when the question is deleted', async () => {
    await question(1, 'q');
    await reply(2, 'a', 1);
    await store.deleteChatMessage(CHAT, 1);

    expect(await window()).toEqual([]);
  });

  it('rejects a tier the migration check does not allow', async () => {
    await question(1, 'q');
    await expect(reply(2, 'a', 1, {}, { tier: 'owner' as unknown as 'exec' })).rejects.toThrow(/chat_messages_tier_check/);
  });
});
