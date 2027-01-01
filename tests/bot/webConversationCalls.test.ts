import { describe, expect, it, vi } from 'vitest';
import { OLDER_MESSAGES, RECENT_MESSAGES } from '../../src/memory/chatMemory';
import { purgeAnswerPages } from '../../src/pages/answerPages';
import type { ConversationId } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { AMINA, answered, ask, BEK, BEKS, BOAT, BOAT_ROW, call, chat, DAY, exchange, GONE, MAIN_ROW, MEMBER, MEMBERS, outcome, page, PAGE_ID, open, REFUSED, REMOVED, seed, slow, start, textsIn, TRIP, TRIP_ROW, UNKNOWN } from '../helpers/webConversations';

// The calls that keep a person's conversations, over their HTTP routes: the list, a title, delete and its undo, the
// removal of one message, and what the purges take. Conversations, rows and pages are seeded as a turn stores them.

const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NESTED = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FROM_PAGE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const THREAD_ROW = 900_011;
const NESTED_ROW = 900_013;
const DAY_ROW = 900_015;
const MINUTE = 60_000;

const ago = (h: Harness, ms: number): Date => new Date(h.now.value.getTime() - ms);
const pass = (h: Harness, ms: number): void => void (h.now.value = new Date(h.now.value.getTime() + ms));

/** A thread started from an answer, named by its page, its message or both. */
async function thread(h: Harness, id: string, title: string, origin: { pageId?: string; messageId?: number; parent?: string }): Promise<void> {
  await h.rawStore.createConversation({ id, userId: AMINA, kind: 'thread', title, originPageId: origin.pageId ?? null, originMessageId: origin.messageId ?? null, parentConversationId: origin.parent ?? null, createdAt: ago(h, DAY) });
}

/** The seed, where the trip's answer has a page, and threads: under that answer, under the thread's own answer, and from the page alone. */
async function seedThreads(h: Harness): Promise<void> {
  await chat(h, TRIP, AMINA, 'Harbour trip');
  await chat(h, BOAT, AMINA, 'Boat hire');
  await h.rawStore.createAnswerPage({ ...page(h), conversationId: TRIP });
  await exchange(h, TRIP, TRIP_ROW, 'ferry trip', AMINA, { pageId: PAGE_ID });
  await exchange(h, BOAT, BOAT_ROW, 'ferry boat');
  await exchange(h, null, MAIN_ROW, 'ferry main');
  await thread(h, THREAD, 'Night keeper', { pageId: PAGE_ID, messageId: TRIP_ROW + 1, parent: TRIP });
  await exchange(h, THREAD, THREAD_ROW, 'keeper');
  await thread(h, NESTED, 'Lamp oil', { messageId: THREAD_ROW + 1, parent: THREAD });
  await exchange(h, NESTED, NESTED_ROW, 'lamp');
  await thread(h, FROM_PAGE, 'Day keeper', { pageId: PAGE_ID });
  await exchange(h, FROM_PAGE, DAY_ROW, 'daylight');
}

interface Listed {
  id: string;
  kind: string;
  title: string;
  unread: boolean;
  startedBy?: string;
}
async function list(s: Started, userId = AMINA): Promise<Listed[]> {
  const res = await call(s, 'conversations', {}, userId);
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { conversations: Listed[] }).conversations;
}
const listed = async (s: Started, userId = AMINA): Promise<string[]> => (await list(s, userId)).map((row) => row.id).sort();
const titleOf = async (s: Started, id: string): Promise<string | undefined> => (await list(s)).find((row) => row.id === id)?.title;

/** The text of a row as the table holds it, one of a deleted conversation included, which the store itself no longer returns. */
async function stored(h: Harness, conversationId: ConversationId, messageId: number, chatId = AMINA): Promise<string | undefined> {
  const row = usingPrisma()
    ? await testPrisma().chatMessage.findFirst({ where: { chatId: BigInt(chatId), messageId } })
    : (h.rawStore as MemoryStore).chatMessages.get(`${chatId}:${messageId}`);
  return row?.conversationId === conversationId ? row.text : undefined;
}

const purgePages = (h: Harness) => purgeAnswerPages({ store: h.rawStore, logger: h.logger, clock: () => h.now.value });

/** Rows no call and no purge of Amina's conversations may take: her main chat, a group and Bek's chats, under the ids of her own rows. */
async function seedOthers(h: Harness, minutesAgo = 30): Promise<() => Promise<(string | undefined)[]>> {
  const date = ago(h, minutesAgo * MINUTE);
  await chat(h, BEKS, BEK, 'Lantern parade');
  for (const id of [MAIN_ROW, TRIP_ROW, TRIP_ROW + 1]) {
    await h.rawStore.recordChatMessage({ chatId: GROUP_ID, conversationId: null, threadId: null, messageId: id, senderId: AMINA, senderName: 'Amina', chatTitle: 'Superheroes', date, text: `group ${id}` });
    await h.rawStore.recordChatMessage({ chatId: BEK, conversationId: id === MAIN_ROW ? null : BEKS, threadId: null, messageId: id, senderId: BEK, senderName: 'Bek', chatTitle: null, date, text: `bek ${id}` });
  }
  return async () => [
    ...(await Promise.all([MAIN_ROW, TRIP_ROW, TRIP_ROW + 1].map((id) => stored(h, null, id, GROUP_ID)))),
    ...(await Promise.all([MAIN_ROW, TRIP_ROW, TRIP_ROW + 1].map((id) => stored(h, id === MAIN_ROW ? null : BEKS, id, BEK)))),
  ];
}
const OTHERS = ['group 900001', 'group 900003', 'group 900004', 'bek 900001', 'bek 900003', 'bek 900004'];

describe('the list of conversations', () => {
  it('names the person’s own standing ones, newest last message first', async () => {
    const s = await start();
    await seed(s.h);
    const at = ago(s.h, MINUTE);
    await s.h.rawStore.touchConversation(AMINA, BOAT, at);
    expect(outcome(await call(s, 'conversations', {}))).toEqual([
      200,
      {
        conversations: [
          { id: BOAT, kind: 'chat', title: 'Boat hire', at: at.toISOString(), unread: true },
          { id: TRIP, kind: 'chat', title: 'Harbour trip', at: ago(s.h, DAY).toISOString(), unread: true },
        ],
        tasks: true,
        // The menu's Questions row, which an exec always has, with the number that waits for their answer.
        questions: true,
        toAnswer: 0,
      },
    ]);
    expect(await listed(s, BEK)).toEqual([BEKS]);
  });

  it('counts on the Questions row only what waits for this person’s answer, not what they answered or asked others', async () => {
    const s = await start();
    const { questions } = s.h.rawStore;
    const asked = async (n: number, from: number, to: number): Promise<string> => {
      const id = `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
      await questions.create({ id, askerId: from, text: `Question ${n}`, files: [], createdAt: ago(s.h, n * MINUTE) }, [to], { since: new Date(0), limit: 10 });
      await questions.claimSend(id, to);
      await questions.markSent(id, to, 950_000 + n);
      return id;
    };
    await asked(1, BEK, AMINA);
    const done = await asked(2, BEK, AMINA);
    await questions.saveAnswer(done, AMINA, { text: 'Yes', files: [] }, ago(s.h, MINUTE));
    await asked(3, AMINA, BEK);

    const [, body] = outcome(await call(s, 'conversations', {})) as [number, { toAnswer?: number }];

    expect(body.toAnswer).toBe(1);
  });

  it('keeps the Questions row of a member with a question to them when the open questions cannot be read', async () => {
    const s = await start();
    const { questions } = s.h.rawStore;
    const id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await questions.create({ id, askerId: BEK, text: 'Which hall?', files: [], createdAt: ago(s.h, MINUTE) }, [MEMBER], { since: new Date(0), limit: 10 });
    await questions.claimSend(id, MEMBER);
    await questions.markSent(id, MEMBER, 950_009);
    const failing = vi.spyOn(questions, 'listOpenFor').mockRejectedValue(new Error('connection lost'));

    const during = await call(s, 'conversations', {}, MEMBER);
    // An exec has the row either way, and only its number is missing.
    const [status, exec] = outcome(await call(s, 'conversations', {})) as [number, { questions?: true; toAnswer?: number }];
    failing.mockRestore();
    const [, after] = outcome(await call(s, 'conversations', {}, MEMBER)) as [number, { questions?: true; toAnswer?: number }];

    // No list without the row is handed out: the page keeps what it has and asks again.
    expect([during.status, status, exec.questions, exec.toAnswer, after.questions, after.toAnswer]).toEqual([500, 200, true, undefined, true, 1]);
  });

  it('names the answer a thread started from and the chat that is in', async () => {
    const s = await start();
    await seedThreads(s.h);
    const { conversations } = JSON.parse((await call(s, 'conversations', {})).body) as { conversations: Listed[] };
    expect(conversations.find((row) => row.id === THREAD)).toEqual({ id: THREAD, kind: 'thread', title: 'Night keeper', at: ago(s.h, DAY).toISOString(), unread: true, parent: TRIP, pageId: PAGE_ID, messageId: TRIP_ROW + 1, messages: 2 });
    expect(conversations.find((row) => row.id === FROM_PAGE)).toEqual({ id: FROM_PAGE, kind: 'thread', title: 'Day keeper', at: ago(s.h, DAY).toISOString(), unread: true, pageId: PAGE_ID, messages: 2 });
  });

  it('names a thread whose answer closed, without a word of that answer', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(text('Nilufar.'));
    const started = answered(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID })).conversation!;
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect((await call(s, 'history', { conversation: started.id })).status).toBe(410);
    const { body } = await call(s, 'conversations', {});
    expect(JSON.parse(body)).toMatchObject({ conversations: [{ id: started.id, title: 'Who runs the lighthouse?' }] });
    expect(body).not.toMatch(/keepers|Nilufar|Otabek/);
  });

  it('shows one as unread from a new message until its history is read', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const unread = async () => (await list(s))[0]!.unread;
    await call(s, 'history', { conversation: TRIP });
    expect(await unread()).toBe(false);
    await s.h.rawStore.touchConversation(AMINA, TRIP, s.h.now.value);
    expect(await unread()).toBe(true);
    await call(s, 'history', { conversation: TRIP });
    expect(await unread()).toBe(false);
  });

  it('shows one as new after an answer until its history is read, waited for or not', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'when?', { conversation: TRIP }));
    expect((await list(s))[0]!.unread).toBe(true);
    await call(s, 'history', { conversation: TRIP });
    expect((await list(s))[0]!.unread).toBe(false);
  });

  it('names the send that started a chat from its first question on until ten minutes later', async () => {
    const s = await start();
    await seed(s.h);
    const { step, finish } = slow('At noon.');
    s.h.model.script(step);
    const asked = ask(s, 'when?', { new: 'chat', clientId: 'client-when' });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const starts = async () => (await list(s)).map(({ title, unread, startedBy }) => [title, unread, startedBy]);

    expect((await starts())[0]).toEqual(['when?', false, 'client-when']);
    expect((await list(s, BEK)).map(({ id, startedBy }) => [id, startedBy])).toEqual([[BEKS, undefined]]);

    finish();
    answered(await asked);
    pass(s.h, 10 * MINUTE - 1);
    expect(await starts()).toEqual([['when?', true, 'client-when'], ['Harbour trip', true, undefined], ['Boat hire', true, undefined]]);
    pass(s.h, 1);
    expect((await starts())[0]).toEqual(['when?', true, undefined]);
  });

  it('names the send that started each of two chats asked at once', async () => {
    const s = await start();
    const one = slow('At noon.');
    const two = slow('At noon.');
    s.h.model.script(one.step, two.step);
    const asked = [ask(s, 'when?', { new: 'chat', clientId: 'client-when' }), ask(s, 'where?', { new: 'chat', clientId: 'client-where' })];
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(2));

    expect((await list(s)).map(({ title, startedBy }) => [title, startedBy]).sort()).toEqual([['when?', 'client-when'], ['where?', 'client-where']]);
    one.finish();
    two.finish();
    await Promise.all(asked);
  });

  it('names the send that started a thread once it is answered', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'));
    answered(await ask(s, 'who?', { new: 'thread', pageId: PAGE_ID, clientId: 'client-who' }));
    expect((await list(s)).map(({ kind, startedBy }) => [kind, startedBy])).toEqual([['thread', 'client-who']]);
  });

  it('holds the newest 200', async () => {
    const s = await start();
    const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    for (let n = 0; n <= 200; n += 1) {
      await s.h.rawStore.createConversation({ id: id(n), userId: AMINA, kind: 'chat', title: `Chat ${n}`, originPageId: null, originMessageId: null, parentConversationId: null, createdAt: ago(s.h, n * MINUTE) });
    }
    const ids = (await list(s)).map((row) => row.id);
    expect(ids).toHaveLength(200);
    expect([ids[0], ids[199]]).toEqual([id(0), id(199)]);
  });

  it('asks Telegram nothing while the person’s tier is known', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    await thread(s.h, FROM_PAGE, 'Day keeper', { pageId: PAGE_ID });
    await list(s);
    const before = s.h.tg.calls.length;
    expect(await listed(s)).toEqual([FROM_PAGE]);
    expect(s.h.tg.calls.slice(before)).toEqual([]);
  });

  it('is refused to a person without a tier', async () => {
    const s = await start();
    await seed(s.h);
    s.h.tg.setStatus(MEMBERS, MEMBER, 'left');
    expect(outcome(await call(s, 'conversations', {}, MEMBER))).toEqual(REFUSED);
  });
});

describe('a call that changes a conversation', () => {
  const calls: [string, object][] = [
    ['rename', { title: 'Kites' }],
    ['delete', {}],
    ['restore', {}],
    ['remove', { message: TRIP_ROW }],
  ];

  it.each(calls)('is refused alike in %s when it names one that is malformed, unknown, another person’s or gone for good, and changes nothing', async (action, body) => {
    const s = await start();
    await seed(s.h);
    await exchange(s.h, BEKS, TRIP_ROW, 'bek', BEK);
    for (const conversation of ['trip', null, 7, UNKNOWN, GONE, BEKS]) expect(outcome(await call(s, action, { ...body, conversation }))).toEqual(REFUSED);
    expect(await list(s, BEK)).toMatchObject([{ id: BEKS, title: 'Lantern parade' }]);
    expect(await stored(s.h, BEKS, TRIP_ROW, BEK)).toBe('bek question');
  });

  it.each(calls.slice(0, 3))('is refused in %s without a conversation, and the main chat stays', async (action, body) => {
    const s = await start();
    await seed(s.h);
    expect(outcome(await call(s, action, body))).toEqual(REFUSED);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it.each(calls)('is refused in %s to a person who lost their tier', async (action, body) => {
    const s = await start();
    await chat(s.h, TRIP, MEMBER, 'Harbour trip');
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip', MEMBER, { rank: 'member' });
    if (action === 'restore') await s.h.rawStore.deleteConversation(MEMBER, TRIP, s.h.now.value);
    // The tier is known from here on, so only a fresh look sees it go.
    await list(s, MEMBER);
    s.h.tg.setStatus(MEMBERS, MEMBER, 'left');
    expect(outcome(await call(s, action, { ...body, conversation: TRIP }, MEMBER))).toEqual(REFUSED);
    expect((await s.h.rawStore.listConversations(MEMBER, 5)).map((row) => row.title)).toEqual(action === 'restore' ? [] : ['Harbour trip']);
    expect(await stored(s.h, TRIP, TRIP_ROW, MEMBER)).toBe('ferry trip question');
  });

  it('leaves no title and no word of a message in a log line', async () => {
    const s = await start();
    await seed(s.h);
    await call(s, 'rename', { conversation: TRIP, title: 'Secret kites' });
    await call(s, 'conversations', {});
    await call(s, 'remove', { conversation: TRIP, message: TRIP_ROW });
    await call(s, 'delete', { conversation: BOAT });
    await call(s, 'restore', { conversation: BOAT });
    await call(s, 'delete', { conversation: BOAT });
    pass(s.h, 10 * MINUTE);
    await s.h.app.memory.sweepDeleted();
    expect(s.h.logs.join('')).toContain('conversations_swept');
    expect(s.h.logs.join('')).not.toMatch(/Secret kites|Harbour trip|Boat hire|ferry/);
  });
});

describe('a new title', () => {
  it.each([
    ['of one character', 'K', 'K'],
    ['of 60 characters', 'k'.repeat(60), 'k'.repeat(60)],
    ['of 60 characters between spaces', `  ${'k'.repeat(60)}\n`, 'k'.repeat(60)],
    ['with control characters, without them', 'Har\u0000bour\u0007\n\t trip\u007f', 'Harbour trip'],
  ])('%s is taken', async (_name, title, taken) => {
    const s = await start();
    await seed(s.h);
    expect(outcome(await call(s, 'rename', { conversation: TRIP, title }))).toEqual([200, { conversation: TRIP, title: taken }]);
    expect(await titleOf(s, TRIP)).toBe(taken);
    expect(await titleOf(s, BOAT)).toBe('Boat hire');
  });

  it.each([
    ['empty', ''],
    ['of spaces', '   '],
    ['of control characters', '\u0000\u0007'],
    ['of 61 characters', 'k'.repeat(61)],
    ['half a character', 'kite \ud83d'],
    ['a number', 7],
    ['missing', undefined],
  ])('that is %s is turned down and the old one stays', async (_name, title) => {
    const s = await start();
    await seed(s.h);
    expect((await call(s, 'rename', { conversation: TRIP, title })).status).toBe(400);
    expect(await titleOf(s, TRIP)).toBe('Harbour trip');
  });
});

describe('a deleted conversation', () => {
  it('goes with every thread under it, and nothing else does', async () => {
    const s = await start();
    await seedThreads(s.h);
    expect(outcome(await call(s, 'delete', { conversation: TRIP }))).toEqual([200, { state: 'deleted' }]);
    expect(await listed(s)).toEqual([BOAT]);
    for (const conversation of [TRIP, THREAD, NESTED, FROM_PAGE]) expect(outcome(await call(s, 'history', { conversation }))).toEqual(REFUSED);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('comes back with the threads its delete took', async () => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'delete', { conversation: TRIP });
    expect(outcome(await call(s, 'restore', { conversation: TRIP }))).toEqual([200, { state: 'restored' }]);
    expect(await listed(s)).toEqual([TRIP, BOAT, THREAD, NESTED, FROM_PAGE].sort());
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
    expect(await textsIn(s, NESTED)).toEqual(['lamp question', 'lamp answer']);
  });

  it('comes back without a thread that was deleted before it', async () => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'delete', { conversation: THREAD });
    pass(s.h, MINUTE);
    await call(s, 'delete', { conversation: TRIP });
    expect(outcome(await call(s, 'restore', { conversation: NESTED }))).toEqual(REFUSED);
    await call(s, 'restore', { conversation: TRIP });
    expect(await listed(s)).toEqual([TRIP, BOAT, FROM_PAGE].sort());
    await call(s, 'restore', { conversation: THREAD });
    expect(await listed(s)).toEqual([TRIP, BOAT, THREAD, NESTED, FROM_PAGE].sort());
  });

  it('comes back until a millisecond before 10 minutes, though the sweep ran', async () => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'delete', { conversation: TRIP });
    pass(s.h, 10 * MINUTE - 1);
    await s.h.app.memory.sweepDeleted();
    await s.h.app.memory.purge();
    await purgePages(s.h);
    expect(outcome(await call(s, 'restore', { conversation: TRIP }))).toEqual([200, { state: 'restored' }]);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
    expect(await textsIn(s, FROM_PAGE)).toEqual(['daylight question', 'daylight answer']);
    expect(await s.h.rawStore.getAnswerPage(PAGE_ID)).toMatchObject({ question: 'Who runs the lighthouse?' });
  });

  it('does not come back after 10 minutes, though nothing swept it yet', async () => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'delete', { conversation: TRIP });
    pass(s.h, 10 * MINUTE);
    expect(outcome(await call(s, 'restore', { conversation: TRIP }))).toEqual(REFUSED);
    expect(await listed(s)).toEqual([BOAT]);
  });

  it.each([
    ['the sweep', (h: Harness) => h.app.memory.sweepDeleted()],
    ['the daily purge', (h: Harness) => h.app.memory.purge()],
  ] as [string, (h: Harness) => Promise<unknown>][])('is removed for good after 10 minutes by %s, with its messages, threads and page, and nothing else is', async (_name, run) => {
    const s = await start();
    await seedThreads(s.h);
    const others = await seedOthers(s.h);
    await call(s, 'delete', { conversation: TRIP });
    pass(s.h, 10 * MINUTE);
    await run(s.h);
    expect(await Promise.all([stored(s.h, TRIP, TRIP_ROW), stored(s.h, TRIP, TRIP_ROW + 1), stored(s.h, THREAD, THREAD_ROW), stored(s.h, NESTED, NESTED_ROW)])).toEqual([undefined, undefined, undefined, undefined]);
    expect(await s.h.rawStore.getAnswerPage(PAGE_ID)).toBeNull();
    expect(await s.h.rawStore.getAnswerPageTombstone(PAGE_ID)).toMatchObject({ askerId: AMINA, deletedAt: s.h.now.value });
    // A row of it, had one stayed, would now be refused by its missing conversation.
    expect(await s.h.rawStore.createConversation({ id: TRIP, userId: AMINA, kind: 'chat', title: 'Anew', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: s.h.now.value })).toBe(true);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
    expect(await others()).toEqual(OTHERS);
  });

  it('is deleted once by two deletes at once, and one undo brings it all back', async () => {
    const s = await start();
    await seedThreads(s.h);
    const both = await Promise.all([call(s, 'delete', { conversation: TRIP }), call(s, 'delete', { conversation: TRIP })]);
    expect(both.map((res) => res.status).sort()).toEqual([200, 403]);
    await call(s, 'restore', { conversation: TRIP });
    expect(await listed(s)).toEqual([TRIP, BOAT, THREAD, NESTED, FROM_PAGE].sort());
  });

  it('and a thread under it, deleted at once, are both gone and both come back', async () => {
    const s = await start();
    await seedThreads(s.h);
    await Promise.all([call(s, 'delete', { conversation: THREAD }), call(s, 'delete', { conversation: TRIP })]);
    expect(await listed(s)).toEqual([BOAT]);
    await call(s, 'restore', { conversation: TRIP });
    await call(s, 'restore', { conversation: THREAD });
    expect(await listed(s)).toEqual([TRIP, BOAT, THREAD, NESTED, FROM_PAGE].sort());
  });

  it.each([
    ['it', TRIP, 'ferry trip'],
    ['a thread under it', THREAD, 'keeper'],
  ])('stores nothing of a question being answered in %s', async (_name, conversation, words) => {
    const s = await start();
    await seedThreads(s.h);
    const { step, finish } = slow('never shown');
    s.h.model.script(step);
    const asked = ask(s, 'when?', { conversation });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    expect((await call(s, 'delete', { conversation: TRIP })).status).toBe(200);
    finish();
    expect(outcome(await asked)).toEqual(REFUSED);
    await call(s, 'restore', { conversation: TRIP });
    expect(await textsIn(s, conversation)).toEqual([`${words} question`, `${words} answer`]);
  });

  it('keeps the answer of a question that was running when the delete was undone', async () => {
    const s = await start();
    await seedThreads(s.h);
    const { step, finish } = slow('At noon.');
    s.h.model.script(step);
    const asked = ask(s, 'when?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    await call(s, 'delete', { conversation: TRIP });
    await call(s, 'restore', { conversation: TRIP });
    finish();
    expect(answered(await asked).answer?.markdown).toBe('At noon.');
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer', 'when?', 'At noon.']);
  });

  it.each([
    ['started in', THREAD],
    ['took its page from', FROM_PAGE],
  ])('that is a thread does not come back while the chat it %s is deleted too, and does after that one', async (_name, id) => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'delete', { conversation: id });
    pass(s.h, MINUTE);
    await call(s, 'delete', { conversation: TRIP });
    expect(outcome(await call(s, 'restore', { conversation: id }))).toEqual(REFUSED);
    expect(await listed(s)).toEqual([BOAT]);
    expect((await call(s, 'restore', { conversation: TRIP })).status).toBe(200);
    expect((await call(s, 'restore', { conversation: id })).status).toBe(200);
    expect(await listed(s)).toContain(id);
  });

  it('starts no thread from an answer in it and has no page to open or follow up on, until the undo', async () => {
    const s = await start({ pages: true });
    await seedThreads(s.h);
    const uses = async (clientId: string): Promise<[string, number][]> => [
      ['the page', (await open(s, PAGE_ID)).status],
      ['a follow-up on it', (await ask(s, 'who?', { pageId: PAGE_ID, clientId: `${clientId}-1` })).status],
      ['a thread from it', (await ask(s, 'who?', { new: 'thread', pageId: PAGE_ID, clientId: `${clientId}-2` })).status],
      ['a thread from the answer', (await ask(s, 'who?', { new: 'thread', conversation: TRIP, messageId: TRIP_ROW + 1, clientId: `${clientId}-3` })).status],
    ];
    await call(s, 'delete', { conversation: TRIP });
    expect(await uses('client-gone')).toEqual([['the page', 403], ['a follow-up on it', 403], ['a thread from it', 403], ['a thread from the answer', 403]]);
    expect(await listed(s)).toEqual([BOAT]);
    expect(s.h.model.requests).toEqual([]);

    await call(s, 'restore', { conversation: TRIP });
    s.h.model.script(text('Nilufar.'), text('Nilufar.'), text('Nilufar.'));
    expect(await uses('client-back')).toEqual([['the page', 200], ['a follow-up on it', 200], ['a thread from it', 200], ['a thread from the answer', 200]]);
  });

  it('that was new and whose first question was withdrawn does not come back empty', async () => {
    const s = await start();
    const { step, finish } = slow('never shown');
    s.h.model.script(step);
    const asked = ask(s, 'when?', { new: 'chat' });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const [id] = await listed(s);
    await call(s, 'delete', { conversation: id });
    finish();
    expect(outcome(await asked)).toEqual(REFUSED);
    expect(outcome(await call(s, 'restore', { conversation: id }))).toEqual(REFUSED);
    expect(await listed(s)).toEqual([]);
  });
});

describe('a removed message', () => {
  const places: [string, ConversationId, number][] = [
    ['a chat', TRIP, TRIP_ROW],
    ['the main chat', null, MAIN_ROW],
  ];
  const at = (conversation: ConversationId): object => (conversation === null ? {} : { conversation });

  it.each(places)('that is an answer in %s goes alone', async (_name, conversation, row) => {
    const s = await start();
    await seed(s.h);
    const others = await seedOthers(s.h);
    const question = (await textsIn(s, conversation))[0];
    expect(outcome(await call(s, 'remove', { ...at(conversation), message: row + 1 }))).toEqual([200, { removed: [row + 1] }]);
    expect(await textsIn(s, conversation)).toEqual([question]);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await others()).toEqual(OTHERS);
  });

  it.each(places)('that is a question in %s takes its answer with it', async (_name, conversation, row) => {
    const s = await start();
    await seed(s.h);
    const others = await seedOthers(s.h);
    const res = await call(s, 'remove', { ...at(conversation), message: row });
    expect(res.status).toBe(200);
    expect((JSON.parse(res.body) as { removed: number[] }).removed.sort()).toEqual([row, row + 1]);
    expect(await textsIn(s, conversation)).toEqual([]);
    expect(await textsIn(s, conversation === null ? TRIP : null)).toHaveLength(2);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await others()).toEqual(OTHERS);
  });

  describe('is in nothing the model is given afterwards', () => {
    /** An exchange to remove, one that stays, and a message of the person that quotes the first one's answer. */
    async function seedQuoted(h: Harness, conversation: ConversationId): Promise<void> {
      await chat(h, TRIP, AMINA, 'Harbour trip');
      await exchange(h, conversation, 900_021, 'ferry wrong');
      await exchange(h, conversation, 900_023, 'ferry right');
      await h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: conversation, threadId: null, messageId: 900_025, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: ago(h, 29 * MINUTE), text: 'ferry quoting', reply: { messageId: 900_022, quote: 'ferry wrong answer' }, quoteRank: 'exec' });
    }
    const words = (h: Harness): string[] => ['ferry wrong question', 'ferry wrong answer', 'ferry right question', 'ferry right answer', 'ferry quoting'].filter((each) => JSON.stringify(h.model.requests).includes(each));

    it.each([
      ['an answer of a chat', TRIP, 900_022, ['ferry wrong question']],
      ['an answer of the main chat', null, 900_022, ['ferry wrong question']],
      ['a question of a chat', TRIP, 900_021, []],
      ['a question of the main chat', null, 900_021, []],
    ] as [string, ConversationId, number, string[]][])('as the recent messages, a search or the read of the whole history, %s', async (_name, conversation, message, left) => {
      const s = await start();
      await seedQuoted(s.h, conversation);
      expect((await call(s, 'remove', { ...at(conversation), message })).status).toBe(200);
      s.h.model.script(tool('search_chat_memory', { query: 'ferry' }), tool('ask_chat_history', { question: 'which ferry?', range: 'deep' }), text('The noon ferry.'), text('Noon.'));
      answered(await ask(s, 'which ferry question did we settle?', at(conversation)));
      expect(s.h.model.requests).toHaveLength(4);
      expect(words(s.h)).toEqual([...left, 'ferry right question', 'ferry right answer', 'ferry quoting']);
    });

    it.each([
      ['a chat', TRIP],
      ['the main chat', null],
    ] as [string, ConversationId][])('as the summary of the older part and the recalled messages of %s', async (_name, conversation) => {
      const s = await start();
      await seedQuoted(s.h, conversation);
      for (let index = 0; index < RECENT_MESSAGES; index += 1) {
        await s.h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: conversation, threadId: null, messageId: 910_000 + index, senderId: AMINA, senderName: 'Amina', chatTitle: null, date: ago(s.h, 20 * MINUTE), text: `filler ${index} ${'a'.repeat(480)}` });
      }
      expect(OLDER_MESSAGES).toBeGreaterThanOrEqual(5);
      await call(s, 'remove', { ...at(conversation), message: 900_021 });
      s.h.model.script(text('A short brief.'), text('The noon ferry.'));
      answered(await ask(s, 'which ferry question did we settle?', at(conversation)));
      expect(s.h.model.requests).toHaveLength(2);
      expect(words(s.h)).toEqual(['ferry right question', 'ferry right answer', 'ferry quoting']);
    });
  });

  it('is quoted by no message of the page any more', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'sure?', { conversation: TRIP, reply: { messageId: TRIP_ROW + 1, quote: 'ferry trip answer' } }));
    expect((await call(s, 'history', { conversation: TRIP })).body.match(/ferry trip answer/g)).toHaveLength(2);
    await call(s, 'remove', { conversation: TRIP, message: TRIP_ROW + 1 });
    expect((await call(s, 'history', { conversation: TRIP })).body).not.toContain('ferry trip answer');
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'sure?', 'At noon.']);
  });

  it('is quoted by no reply that waited behind another question while it was removed', async () => {
    const s = await start();
    await seed(s.h);
    const { step, finish } = slow('At noon.');
    s.h.model.script(step, text('Yes.'));
    const first = ask(s, 'when?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    // The reply has read the answer it quotes and waits for its turn.
    const read = new Promise<void>((resolve) => s.h.onStore('getChatMessage', () => resolve()));
    const reply = ask(s, 'sure?', { conversation: TRIP, clientId: 'client-0002', reply: { messageId: TRIP_ROW + 1, quote: 'ferry trip answer' } });
    await read;
    await call(s, 'remove', { conversation: TRIP, message: TRIP_ROW + 1 });
    finish();
    answered(await first);
    answered(await reply);
    expect((await call(s, 'history', { conversation: TRIP })).body).not.toContain('ferry trip answer');
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'when?', 'At noon.', 'sure?', 'Yes.']);
  });

  it.each([
    ['a chat', TRIP],
    ['the main chat', null],
  ] as [string, ConversationId][])('that is a question of %s leaves the card it asked for in the main chat', async (_name, conversation) => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const row = { chatId: AMINA, threadId: null, chatTitle: null };
    await s.h.rawStore.recordChatMessage({ ...row, conversationId: conversation, messageId: 900_021, senderId: AMINA, senderName: 'Amina', date: ago(s.h, 3 * MINUTE), text: 'remind me' });
    await s.h.rawStore.recordChatMessage({ ...row, conversationId: null, messageId: 900_022, senderId: null, senderName: 'RaisBobo', date: ago(s.h, 2 * MINUTE), text: 'Reminder card', answer: { replyTo: 900_021, askerId: AMINA, tier: 'exec', rank: 'exec', card: true } });
    expect(outcome(await call(s, 'remove', { ...at(conversation), message: 900_021 }))).toEqual([200, { removed: [900_021] }]);
    expect(await textsIn(s, null)).toEqual(['Reminder card']);
    expect(outcome(await call(s, 'remove', { message: 900_022 }))).toEqual(REFUSED);
    expect(await textsIn(s, null)).toEqual(['Reminder card']);
  });

  it('that is an answer takes its page and the threads from it, which no undo brings back', async () => {
    const s = await start();
    await seedThreads(s.h);
    expect((await call(s, 'remove', { conversation: TRIP, message: TRIP_ROW + 1 })).status).toBe(200);
    expect(await listed(s)).toEqual([TRIP, BOAT].sort());
    expect(await s.h.rawStore.getAnswerPage(PAGE_ID)).toBeNull();
    for (const conversation of [THREAD, NESTED, FROM_PAGE]) expect(outcome(await call(s, 'restore', { conversation }))).toEqual(REFUSED);
    pass(s.h, 10 * MINUTE);
    await s.h.app.memory.sweepDeleted();
    expect(await stored(s.h, THREAD, THREAD_ROW)).toBeUndefined();
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question']);
  });

  it('that is an answer takes its page from a reader’s thread too, which then says so', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member' }));
    await exchange(s.h, null, MAIN_ROW, 'keeper', BEK, { pageId: PAGE_ID });
    await thread(s.h, FROM_PAGE, 'Day keeper', { pageId: PAGE_ID });
    expect((await call(s, 'history', { conversation: FROM_PAGE })).status).toBe(200);
    expect((await call(s, 'remove', { message: MAIN_ROW + 1 }, BEK)).status).toBe(200);
    expect(outcome(await call(s, 'history', { conversation: FROM_PAGE }))).toEqual(REMOVED);
    expect(await listed(s)).toEqual([FROM_PAGE]);
  });

  it('that is a short answer takes the threads from it', async () => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'remove', { conversation: THREAD, message: THREAD_ROW });
    expect(await listed(s)).toEqual([TRIP, BOAT, THREAD, FROM_PAGE].sort());
  });

  it('takes a thread that was deleted before it out of reach of an undo', async () => {
    const s = await start();
    await seedThreads(s.h);
    await call(s, 'delete', { conversation: THREAD });
    await call(s, 'remove', { conversation: TRIP, message: TRIP_ROW + 1 });
    expect(outcome(await call(s, 'restore', { conversation: THREAD }))).toEqual(REFUSED);
    expect(await listed(s)).toEqual([TRIP, BOAT].sort());
  });

  it.each([
    ['of another conversation', { conversation: TRIP, message: BOAT_ROW }],
    ['of the main chat, asked for in a chat', { conversation: TRIP, message: MAIN_ROW }],
    ['of a chat, asked for in the main chat', { message: TRIP_ROW }],
    ['nobody stored', { conversation: TRIP, message: 5 }],
  ])('%s is refused and stays', async (_name, body) => {
    const s = await start();
    await seed(s.h);
    expect(outcome(await call(s, 'remove', body))).toEqual(REFUSED);
    expect([...(await textsIn(s, null)), ...(await textsIn(s, TRIP)), ...(await textsIn(s, BOAT))]).toHaveLength(6);
  });

  it.each([
    ['another chat', BOAT_ROW],
    ['the main chat', MAIN_ROW],
  ])('is not found by the store in a chat when it is one of %s', async (_name, message) => {
    const s = await start();
    await seed(s.h);
    expect(await s.h.rawStore.removeChatMessage(AMINA, TRIP, message, s.h.now.value)).toBeNull();
    expect(await stored(s.h, message === MAIN_ROW ? null : BOAT, message)).toBe(message === MAIN_ROW ? 'ferry main question' : 'ferry boat question');
  });

  it.each([['a word', 'x'], ['missing', undefined], ['a fraction', 1.5]])('named by %s is a bad request', async (_name, message) => {
    const s = await start();
    await seed(s.h);
    expect((await call(s, 'remove', { conversation: TRIP, message })).status).toBe(400);
  });

  it('above the person’s rank now is refused and stays', async () => {
    const s = await start();
    await chat(s.h, TRIP, MEMBER, 'Harbour trip');
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip', MEMBER, { rank: 'exec' });
    expect(outcome(await call(s, 'remove', { conversation: TRIP, message: TRIP_ROW + 1 }, MEMBER))).toEqual(REFUSED);
    expect(await stored(s.h, TRIP, TRIP_ROW + 1, MEMBER)).toBe('ferry trip answer');
  });

  describe('of a send', () => {
    it.each([
      ['a chat', TRIP],
      ['the main chat', null],
    ] as [string, ConversationId][])('that is still running in %s keeps its answer from being stored or shown, now and on a retry', async (_name, conversation) => {
      const s = await start();
      await chat(s.h, TRIP, AMINA, 'Harbour trip');
      const { step, finish } = slow('never shown');
      s.h.model.script(step);
      const asked = ask(s, 'when?', at(conversation));
      await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
      const { rows } = JSON.parse((await call(s, 'history', at(conversation))).body) as { rows: { id: number }[] };
      expect(outcome(await call(s, 'remove', { ...at(conversation), message: rows[0]!.id }))).toEqual([200, { removed: [rows[0]!.id] }]);
      finish();
      expect(outcome(await asked)).toEqual(REFUSED);
      expect(outcome(await ask(s, 'when?', at(conversation)))).toEqual(REFUSED);
      expect(await textsIn(s, conversation)).toEqual([]);
      expect(s.h.model.requests).toHaveLength(1);
    });

    it('that failed is not asked again by a retry after its question was removed', async () => {
      const s = await start();
      await chat(s.h, TRIP, AMINA, 'Harbour trip');
      s.h.model.script(() => {
        // The bot's name is read while the answer is made ready to be stored.
        vi.spyOn(s.h.app.bot, 'botInfo', 'get').mockImplementationOnce(() => {
          throw new Error('store unavailable');
        });
        return text('never stored');
      }, text('never asked'));
      expect((await ask(s, 'when?', { conversation: TRIP })).status).toBe(500);
      const { rows } = JSON.parse((await call(s, 'history', { conversation: TRIP })).body) as { rows: { id: number; markdown: string }[] };
      expect(rows.map((row) => row.markdown)).toEqual(['when?']);
      expect((await call(s, 'remove', { conversation: TRIP, message: rows[0]!.id })).status).toBe(200);
      expect(outcome(await ask(s, 'when?', { conversation: TRIP }))).toEqual(REFUSED);
      expect(s.h.model.requests).toHaveLength(1);
      expect(await textsIn(s, TRIP)).toEqual([]);
    });

    it.each(['question', 'answer'] as const)('does not come back by a retry after its %s was removed', async (part) => {
      const s = await start();
      await chat(s.h, TRIP, AMINA, 'Harbour trip');
      s.h.model.script(text('At noon.'));
      const sent = answered(await ask(s, 'when?', { conversation: TRIP }));
      await call(s, 'remove', { conversation: TRIP, message: sent[part]!.id });
      expect(outcome(await ask(s, 'when?', { conversation: TRIP }))).toEqual(REFUSED);
      expect(await textsIn(s, TRIP)).toEqual(part === 'answer' ? ['when?'] : []);
      expect(s.h.model.requests).toHaveLength(1);
    });
  });
});

describe('the title of a chat', () => {
  const FIRST = 900_021;
  const SECOND = 900_023;
  /** A chat titled from its first question, with a second one after it. */
  async function titled(s: Started, title = 'ferry first question'): Promise<void> {
    await chat(s.h, TRIP, AMINA, title);
    await exchange(s.h, TRIP, FIRST, 'ferry first');
    pass(s.h, MINUTE);
    await exchange(s.h, TRIP, SECOND, 'ferry second');
  }
  const ways: [string, (s: Started, message: number) => Promise<unknown>][] = [
    ['removed', (s, message) => call(s, 'remove', { conversation: TRIP, message })],
    ['forgotten', (s, message) => s.h.app.memory.forget({ id: AMINA, tier: 'exec' }, AMINA, TRIP, AMINA, message)],
  ];

  it.each(ways)('comes from the next question once its own was %s, and names nothing once all were', async (_name, take) => {
    const s = await start();
    await titled(s);
    await take(s, FIRST);
    expect(await titleOf(s, TRIP)).toBe('ferry second question');
    await take(s, SECOND);
    expect(await titleOf(s, TRIP)).toBe('New chat');
  });

  it.each(ways)('stays when it was chosen, whatever question was %s', async (_name, take) => {
    const s = await start();
    await titled(s);
    await call(s, 'rename', { conversation: TRIP, title: 'Harbour trip' });
    await take(s, FIRST);
    await take(s, SECOND);
    expect(await titleOf(s, TRIP)).toBe('Harbour trip');
  });

  it('stays when a later question or an answer is removed', async () => {
    const s = await start();
    // Not what its first question would give, so a title made anew shows.
    await titled(s, 'Ferry times');
    await call(s, 'remove', { conversation: TRIP, message: SECOND });
    await call(s, 'remove', { conversation: TRIP, message: FIRST + 1 });
    expect(await titleOf(s, TRIP)).toBe('Ferry times');
  });

  async function emptied(s: Started): Promise<void> {
    await titled(s);
    for (const message of [FIRST, SECOND]) await call(s, 'remove', { conversation: TRIP, message });
  }

  it('that was emptied comes from the next question, and not from the one after it', async () => {
    const s = await start();
    await emptied(s);
    s.h.model.script(text('At noon.'), text('Yes.'));
    answered(await ask(s, 'when does it leave?', { conversation: TRIP }));
    expect(await titleOf(s, TRIP)).toBe('when does it leave?');
    answered(await ask(s, 'is that sure?', { conversation: TRIP, clientId: 'client-0002' }));
    expect(await titleOf(s, TRIP)).toBe('when does it leave?');
  });

  it('that was emptied stays the chosen one, also when that is the name of an empty chat', async () => {
    const s = await start();
    await emptied(s);
    await call(s, 'rename', { conversation: TRIP, title: 'New chat' });
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'when does it leave?', { conversation: TRIP }));
    expect(await titleOf(s, TRIP)).toBe('New chat');
  });

  it('that began with the words of an empty one stays at the second question', async () => {
    const s = await start();
    s.h.model.script(text('Hello.'), text('At noon.'));
    const { id } = answered(await ask(s, 'New chat', { new: 'chat' })).conversation!;
    answered(await ask(s, 'when does it leave?', { conversation: id, clientId: 'client-0002' }));
    expect(await titleOf(s, id)).toBe('New chat');
  });
});

describe('what the purges keep and take', () => {
  /** Moves the clock so that the last message of the trip is `age` old. */
  async function aged(s: Started, age: number): Promise<void> {
    await s.h.rawStore.touchConversation(AMINA, TRIP, ago(s.h, 30 * MINUTE));
    pass(s.h, age - 30 * MINUTE);
  }

  it('keeps a conversation until a millisecond before 180 days after its last message', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip');
    await aged(s, 180 * DAY - 1);
    await s.h.app.memory.purge();
    expect(await listed(s)).toEqual([TRIP]);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
  });

  it('takes a conversation 180 days after its last message, with its messages and page', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await s.h.rawStore.createAnswerPage({ ...page(s.h), conversationId: TRIP });
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip', AMINA, { pageId: PAGE_ID });
    await aged(s, 180 * DAY);
    await s.h.app.memory.purge();
    expect(await listed(s)).toEqual([]);
    expect([await stored(s.h, TRIP, TRIP_ROW), await stored(s.h, TRIP, TRIP_ROW + 1)]).toEqual([undefined, undefined]);
    expect(await s.h.rawStore.getAnswerPage(PAGE_ID)).toBeNull();
  });

  it('takes no conversation while a message newer than that is in it, whatever its date says', async () => {
    const s = await start();
    await seed(s.h);
    pass(s.h, 180 * DAY);
    await exchange(s.h, TRIP, 900_021, 'late');
    await s.h.app.memory.purge();
    expect(await listed(s)).toEqual([TRIP]);
    expect(await textsIn(s, TRIP)).toHaveLength(4);
  });

  it('takes messages of the main chat and of groups by their own age, and those of a standing conversation never', async () => {
    const s = await start();
    await seed(s.h);
    const others = await seedOthers(s.h);
    pass(s.h, 180 * DAY - 31 * MINUTE);
    for (const [userId, id] of [[AMINA, TRIP], [BEK, BEKS]] as const) await s.h.rawStore.touchConversation(userId, id, s.h.now.value);
    // The main question is 180 days old to the millisecond and stays; a millisecond later it is past them.
    await s.h.app.memory.purge();
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
    expect(await others()).toEqual(OTHERS);
    pass(s.h, DAY);
    await s.h.app.memory.purge();
    expect([await stored(s.h, null, MAIN_ROW), await stored(s.h, null, MAIN_ROW + 1)]).toEqual([undefined, undefined]);
    expect(await others()).toEqual([undefined, undefined, undefined, undefined, 'bek 900003', 'bek 900004']);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
  });

  it('takes nothing of the main chat, a group or another person with an old conversation', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip');
    pass(s.h, 180 * DAY);
    await exchange(s.h, null, MAIN_ROW, 'ferry main');
    const others = await seedOthers(s.h);
    await s.h.app.memory.purge();
    expect(await listed(s)).toEqual([]);
    expect(await stored(s.h, TRIP, TRIP_ROW)).toBeUndefined();
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
    expect(await others()).toEqual(OTHERS);
    expect(await listed(s, BEK)).toEqual([BEKS]);
  });

  it('leaves the card a question asked for in the main chat', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip');
    await s.h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: null, threadId: null, messageId: 900_022, senderId: null, senderName: 'RaisBobo', chatTitle: null, date: s.h.now.value, text: 'Reminder card', answer: { replyTo: TRIP_ROW, askerId: AMINA, tier: 'exec', rank: 'exec', card: true } });
    await call(s, 'delete', { conversation: TRIP });
    pass(s.h, 10 * MINUTE);
    await s.h.app.memory.sweepDeleted();
    expect(await stored(s.h, TRIP, TRIP_ROW)).toBeUndefined();
    expect(await textsIn(s, null)).toEqual(['Reminder card']);
  });

  it('leaves a thread from a short answer open as long as the chat of that answer stands', async () => {
    const s = await start();
    await seedThreads(s.h);
    pass(s.h, 181 * DAY);
    for (const id of [THREAD, NESTED, TRIP]) await s.h.rawStore.touchConversation(AMINA, id, s.h.now.value);
    await s.h.app.memory.purge();
    expect(await textsIn(s, NESTED)).toEqual(['lamp question', 'lamp answer']);
    s.h.model.script(text('Whale oil.'));
    expect(answered(await ask(s, 'which oil?', { conversation: NESTED })).answer?.markdown).toBe('Whale oil.');
  });

  it('leaves a chat while a thread from the page of its answer is in use', async () => {
    const s = await start();
    await seedThreads(s.h);
    pass(s.h, 180 * DAY);
    await s.h.rawStore.touchConversation(AMINA, FROM_PAGE, s.h.now.value);
    await s.h.app.memory.purge();
    await purgePages(s.h);
    expect(await listed(s)).toEqual([TRIP, FROM_PAGE].sort());
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
    s.h.model.script(text('Otabek.'));
    expect(answered(await ask(s, 'who by day?', { conversation: FROM_PAGE })).answer?.markdown).toBe('Otabek.');
    expect(JSON.stringify(s.h.model.requests)).toContain('Otabek by day');
  });

  it('leaves every chat above a thread in use, and takes them with it once it is unused too', async () => {
    const s = await start();
    await seedThreads(s.h);
    pass(s.h, 180 * DAY);
    await s.h.rawStore.touchConversation(AMINA, NESTED, s.h.now.value);
    await s.h.app.memory.purge();
    expect(await listed(s)).toEqual([TRIP, THREAD, NESTED].sort());
    expect(await textsIn(s, NESTED)).toEqual(['lamp question', 'lamp answer']);

    pass(s.h, 180 * DAY);
    await s.h.app.memory.purge();
    expect(await listed(s)).toEqual([]);
    expect(await stored(s.h, TRIP, TRIP_ROW)).toBeUndefined();
  });

  describe('of pages past 30 days', () => {
    /** The page of a main chat answer, 31 days old, and a thread from it whose last message is a day old. */
    async function old(s: Started, sourceChatIds?: number[]): Promise<void> {
      s.h.tg.setStatus(MEMBERS, AMINA, 'member');
      await s.h.rawStore.createAnswerPage(page(s.h, { createdAt: ago(s.h, 31 * DAY), ...(sourceChatIds === undefined ? {} : { sourceChatIds }) }));
      await thread(s.h, FROM_PAGE, 'Day keeper', { pageId: PAGE_ID });
    }
    const kept = async (h: Harness): Promise<boolean> => (await h.rawStore.getAnswerPage(PAGE_ID)) !== null;

    it('keeps one with a living thread, which still opens', async () => {
      const s = await start();
      await old(s);
      await purgePages(s.h);
      expect((await call(s, 'history', { conversation: FROM_PAGE })).status).toBe(200);
    });

    it('takes one drawn from other chats, its thread or not', async () => {
      const s = await start();
      await old(s, [MEMBERS]);
      expect((await call(s, 'history', { conversation: FROM_PAGE })).status).toBe(410);
      await purgePages(s.h);
      expect(await kept(s.h)).toBe(false);
    });

    /** A page Bek posted to the members group 31 days ago, and Amina's own thread from it. */
    async function readers(s: Started, sourceChatIds?: number[]): Promise<void> {
      for (const id of [AMINA, BEK]) s.h.tg.setStatus(MEMBERS, id, 'member');
      await s.h.rawStore.createAnswerPage(page(s.h, { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member', createdAt: ago(s.h, 31 * DAY), ...(sourceChatIds === undefined ? {} : { sourceChatIds }) }));
      await thread(s.h, FROM_PAGE, 'Day keeper', { pageId: PAGE_ID });
    }

    it('keeps a posted one with the living thread of a reader, open to that reader alone', async () => {
      const s = await start();
      await readers(s);
      await purgePages(s.h);
      expect((await call(s, 'history', { conversation: FROM_PAGE })).status).toBe(200);
      expect(outcome(await ask(s, 'who by day?', { new: 'thread', pageId: PAGE_ID }, BEK))).toEqual(REFUSED);
      await call(s, 'delete', { conversation: FROM_PAGE });
      pass(s.h, 60 * MINUTE);
      await s.h.app.memory.sweepDeleted();
      await purgePages(s.h);
      expect(await kept(s.h)).toBe(false);
    });

    it('takes a posted one drawn from other chats, whatever thread a reader has', async () => {
      const s = await start();
      await readers(s, [MEMBERS]);
      expect(outcome(await call(s, 'history', { conversation: FROM_PAGE }))).toEqual(REMOVED);
      await purgePages(s.h);
      expect(await kept(s.h)).toBe(false);
    });

    it('takes one without a thread', async () => {
      const s = await start();
      await s.h.rawStore.createAnswerPage(page(s.h, { createdAt: ago(s.h, 31 * DAY) }));
      await purgePages(s.h);
      expect(await kept(s.h)).toBe(false);
    });

    it('keeps one while the delete of its thread can be undone, and takes it once the thread is gone', async () => {
      const s = await start();
      await old(s);
      await call(s, 'delete', { conversation: FROM_PAGE });
      await purgePages(s.h);
      expect(await kept(s.h)).toBe(true);
      expect(outcome(await ask(s, 'who by day?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
      pass(s.h, 60 * MINUTE);
      await s.h.app.memory.sweepDeleted();
      await purgePages(s.h);
      expect(await kept(s.h)).toBe(false);
    });
  });

  describe('of pages nobody can reach', () => {
    it.each([
      ['takes one of a conversation an hour after it was made without a message', { conversationId: TRIP }, 60 * MINUTE + 1, false],
      ['keeps it until then', { conversationId: TRIP }, 60 * MINUTE, true],
      ['keeps one of the main chat', {}, 60 * MINUTE + 1, true],
    ] as [string, object, number, boolean][])('%s', async (_name, over, age, kept) => {
      const s = await start();
      await seed(s.h);
      await s.h.rawStore.createAnswerPage({ ...page(s.h, { createdAt: ago(s.h, age) }), ...over });
      await purgePages(s.h);
      expect((await s.h.rawStore.getAnswerPage(PAGE_ID)) !== null).toBe(kept);
    });

    it('keeps one its answer still names', async () => {
      const s = await start();
      await chat(s.h, TRIP, AMINA, 'Harbour trip');
      await s.h.rawStore.createAnswerPage({ ...page(s.h), conversationId: TRIP });
      await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip', AMINA, { pageId: PAGE_ID });
      await purgePages(s.h);
      expect(await s.h.rawStore.getAnswerPage(PAGE_ID)).not.toBeNull();
    });
  });
});

