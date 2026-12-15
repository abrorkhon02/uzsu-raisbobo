import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ChatMessageQuery, ChatMessageRecord, NewSavedFact, SavedFactQuery } from '../../src/store/types';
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
    ...over,
  };
}

function query(over: Partial<ChatMessageQuery> = {}): ChatMessageQuery {
  return { chatIds: [CHAT], terms: [], match: 'all', since: at(-10_000), limit: 50, ...over };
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
    expect(await store.getChatMessage(CHAT, 1)).toEqual(msg(1, 'new schedule'));
    expect(ids(await store.searchChatMessages(query({ terms: ['sched'] })))).toEqual([1]);
    expect(await store.searchChatMessages(query({ terms: ['budg'] }))).toEqual([]);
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

  it('rejects a visibility the migration check does not allow', async () => {
    await expect(store.saveFact(fact('bad', { visibility: 'public' as unknown as 'exec' }))).rejects.toThrow(/saved_facts_visibility_check/);
    expect(await store.searchSavedFacts(factQuery())).toEqual([]);
  });
});
