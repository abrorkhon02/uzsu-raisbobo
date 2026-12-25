import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { MentionPick, Store } from '../../src/store/types';
import { makeStore, testPrisma, usingPrisma } from '../helpers/harness';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const ASKER = 42;
const OTHER = 43;
const TRIP = '11111111-1111-4111-8111-111111111111';
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 22, 9, minute));
const page = (id: string): MentionPick => ({ kind: 'page', id });

let store: Store;

beforeEach(async () => {
  store = await makeStore();
});

async function question(messageId: number, mentions: MentionPick[] | undefined, options: { userId?: number; conversationId?: string } = {}): Promise<void> {
  const userId = options.userId ?? ASKER;
  await store.recordChatMessage({ chatId: userId, conversationId: options.conversationId ?? null, messageId, threadId: null, senderId: userId, senderName: 'Asker', chatTitle: null, date: at(messageId), text: `question ${messageId}`, ...(mentions === undefined ? {} : { mentions }) });
}

describe('the groups of a person', () => {
  const CLUB = -100501;
  const CREW = -100502;
  const said = (chatId: number, messageId: number, minute: number, chatTitle: string | null): Promise<unknown> =>
    store.recordChatMessage({ chatId, conversationId: null, messageId, threadId: null, senderId: OTHER, senderName: 'Someone', chatTitle, date: at(minute), text: 'hello' });

  it('have the newest title stored for each, whatever order the messages came in', async () => {
    await said(CLUB, 1, 1, 'Old club');
    await said(CLUB, 5, 9, 'New club');
    await said(CLUB, 6, 9, 'Newest club');
    await said(CLUB, 7, 4, 'Older club');
    await said(CLUB, 8, 12, null);
    await said(CREW, 1, 2, 'Crew');
    await said(-100503, 1, 2, null);
    expect([...(await store.chatTitles([CLUB, CREW, CLUB, -100503, -100504]))].sort()).toEqual([
      [CLUB, 'Newest club'],
      [CREW, 'Crew'],
    ]);
  });

  it('are read for this person alone, left ones included', async () => {
    const event = { source: 'import' as const, at: at(1), allowNewPerson: false };
    await store.recordGroupMembership({ ...event, chatId: CREW, telegramId: ASKER, status: 'left' });
    await store.recordGroupMembership({ ...event, chatId: CLUB, telegramId: ASKER, status: 'member' });
    await store.recordGroupMembership({ ...event, chatId: CLUB, telegramId: OTHER, status: 'member' });
    expect((await store.listMembershipsOf(ASKER)).map((row) => [row.chatId, row.telegramId, row.status])).toEqual([
      [CREW, ASKER, 'left'],
      [CLUB, ASKER, 'member'],
    ]);
  });
});

describe('what a question names with "@"', () => {
  it('comes back with the question, and not at all on one that named nothing', async () => {
    const quoted: MentionPick = { kind: 'page', id: 'a', quote: { text: 'red "boats"', rank: 'officer' } };
    await question(1, [quoted, { kind: 'person', search: 'malika' }]);
    await question(2, undefined);
    const rows = await store.chatContext({ chatId: ASKER, conversationId: null, threadId: null, since: at(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    expect(rows.map((row) => [row.messageId, row.mentions]).sort()).toEqual([
      [1, [{ kind: 'page', id: 'a', quote: { text: 'red "boats"', rank: 'officer' } }, { kind: 'person', search: 'malika' }]],
      [2, undefined],
    ]);
  });

  it('is listed from the newest questions that named something, newest first, of this person alone', async () => {
    await question(1, [page('oldest')]);
    await question(2, [page('a'), page('b')]);
    await question(3, [page('c')]);
    await question(4, undefined);
    await question(5, [page('foreign')], { userId: OTHER });
    expect(await store.recentMentions(ASKER, 2)).toEqual([page('c'), page('a'), page('b')]);
  });

  it('is not listed from a deleted conversation', async () => {
    await store.createConversation({ id: TRIP, userId: ASKER, kind: 'chat', title: 'Trip', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: at(0) });
    await question(1, [page('kept')]);
    await question(2, [page('deleted')], { conversationId: TRIP });
    expect(await store.recentMentions(ASKER, 5)).toEqual([page('deleted'), page('kept')]);
    expect(await store.deleteConversation(ASKER, TRIP, at(10))).toBe(true);
    expect(await store.recentMentions(ASKER, 5)).toEqual([page('kept')]);
  });
});
