import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access } from '../../src/access';
import type { AccessRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { ChatMemory, mayForget, MEMORY_MS, RECALL_LIMIT, RECALL_TEXT_MAX, type ForgetFacts } from '../../src/memory/chatMemory';
import { People } from '../../src/people';
import type { ChatMessageRecord } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

const logger = createLogger('silent');
const EXEC_GROUP = -1001000000777;
const UK_EXEC = -1001000000888;
const MEMBERS = -1001000000400;
const EXCLUDED = -1001000000999;
const UNKNOWN = -1001000000555;
const DOOR = -1001000000444;
const AMINA = 7001;
const BEK = 7002;
const RUKH = 7003;
const MEMBER = 8001;
const OTHER_MEMBER = 8002;
const STRANGER = 9001;
const BOT = 5000;
const NOW = new Date('2026-12-15T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const exec = (id: number) => ({ id, tier: 'exec' as const });
const member = (id: number) => ({ id, tier: 'member' as const });

const PEOPLE = new People([
  { name: 'Amina', telegramId: AMINA, linearEmail: 'amina@uzsu.example' },
  { name: 'Bek', telegramId: BEK, linearEmail: 'bek@uzsu.example' },
  { name: 'Rukhshona', telegramId: RUKH, telegramUsername: 'rukhshona_u', linearEmail: 'rukhshona@uzsu.example' },
]);

const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: EXEC_GROUP, country: 'DE', kind: 'exec' },
    { key: 'uk-exec', chatId: UK_EXEC, country: 'UK', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
    { key: 'uk-members', chatId: EXCLUDED, country: 'UK', kind: 'members' },
  ],
  exec: [AMINA, BEK],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
  memory: { exclude: [EXCLUDED] },
};

interface Setup {
  /** "<chatId>:<userId>" to a getChatMember status; anything unlisted is `left`. */
  statuses?: Record<string, string>;
  /** Chats whose getChatMember call fails. */
  failing?: number[];
  register?: AccessRegister;
  doorChatId?: number;
  now?: { value: Date };
}

function setup(options: Setup = {}) {
  const statuses = options.statuses ?? {};
  const failing = new Set(options.failing ?? []);
  const now = options.now ?? { value: NOW };
  const api = {
    getChatMember: (chatId: number, userId: number) =>
      failing.has(chatId) ? Promise.reject(new Error('network')) : Promise.resolve({ status: statuses[`${chatId}:${userId}`] ?? 'left' }),
  } as unknown as Api;
  const clock = () => now.value;
  const access = new Access({ api, people: PEOPLE, register: options.register ?? REGISTER, clock, logger });
  const store = new MemoryStore();
  const memory = new ChatMemory({
    store,
    access,
    clock,
    logger,
    people: PEOPLE,
    ...(options.doorChatId === undefined ? {} : { doorChatId: options.doorChatId }),
  });
  return { store, memory, now };
}

let nextId = 1;
function message(chatId: number, senderId: number | null, text: string, ageMs = DAY, over: Partial<ChatMessageRecord> = {}): ChatMessageRecord {
  return {
    chatId,
    conversationId: null,
    threadId: null,
    messageId: nextId++,
    senderId,
    senderName: senderId === null ? 'Channel' : `User ${senderId}`,
    chatTitle: chatId < 0 ? `Chat ${chatId}` : null,
    date: new Date(NOW.getTime() - ageMs),
    text,
    ...over,
  };
}

async function seed(store: MemoryStore, ...messages: ChatMessageRecord[]): Promise<void> {
  for (const m of messages) await store.recordChatMessage(m);
}

function chatsOf(results: readonly { chatId: number }[]): number[] {
  return [...new Set(results.map((r) => r.chatId))].sort((a, b) => a - b);
}

describe('recall searches only chats the asker is a member of now (invariant 1)', () => {
  it('in a group, searches that group only', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member', [`${MEMBERS}:${AMINA}`]: 'member' } });
    await seed(
      store,
      message(EXEC_GROUP, BEK, 'budget for the summit'),
      message(MEMBERS, MEMBER, 'budget question from a member'),
      message(AMINA, AMINA, 'my private budget note'),
      message(BEK, BEK, 'bek private budget note'),
    );
    const results = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'budget' });
    expect(chatsOf(results)).toEqual([EXEC_GROUP]);
    expect(results.map((r) => r.text)).toEqual(['budget for the summit']);
  });

  it.each([
    ['left', { statuses: { [`${MEMBERS}:${MEMBER}`]: 'left' } }],
    ['kicked', { statuses: { [`${MEMBERS}:${MEMBER}`]: 'kicked' } }],
    ['restricted and not a member', { statuses: { [`${MEMBERS}:${MEMBER}`]: 'restricted' } }],
    ['a failed check', { failing: [MEMBERS] }],
  ])('in a group, returns nothing for an asker who is %s', async (_label, options) => {
    const { store, memory } = setup(options);
    await seed(store, message(MEMBERS, MEMBER, 'my own earlier message about rent'));
    expect(await memory.recall(member(MEMBER), MEMBERS, null, { query: 'rent' })).toEqual([]);
  });

  it('in a private chat, searches the own chat plus every configured group the asker is in now', async () => {
    const { store, memory } = setup({
      statuses: { [`${MEMBERS}:${MEMBER}`]: 'member', [`${EXEC_GROUP}:${MEMBER}`]: 'left', [`${UK_EXEC}:${MEMBER}`]: 'kicked' },
    });
    await seed(
      store,
      message(EXEC_GROUP, AMINA, 'visa plan in the exec group'),
      message(UK_EXEC, BEK, 'visa plan in the uk exec group'),
      message(MEMBERS, OTHER_MEMBER, 'visa plan in the member chat'),
      message(MEMBER, MEMBER, 'visa plan in my own chat'),
      message(MEMBER, BOT, 'visa plan answered to me'),
      message(OTHER_MEMBER, OTHER_MEMBER, 'visa plan in someone else chat'),
      message(AMINA, AMINA, 'visa plan in an exec private chat'),
    );
    const results = await memory.recall(member(MEMBER), MEMBER, null, { query: 'visa' });
    expect(chatsOf(results)).toEqual([MEMBERS, MEMBER].sort((a, b) => a - b));
    expect(results).toHaveLength(3);
  });

  it("never shows another person's private chat, not even to an exec", async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(store, message(MEMBER, MEMBER, 'secret plan'), message(BEK, BEK, 'secret plan'), message(AMINA, AMINA, 'secret plan'));
    const own = await memory.recall(exec(AMINA), AMINA, null, { query: 'secret' });
    expect(chatsOf(own)).toEqual([AMINA]);
    expect(await memory.recall(exec(AMINA), MEMBER, null, { query: 'secret' })).toEqual([]);
    expect(await memory.visibleChats(exec(AMINA), BEK)).toEqual([]);
  });

  it('drops only the group whose check failed in a private recall', async () => {
    const { memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'administrator' }, failing: [UK_EXEC] });
    expect((await memory.visibleChats(exec(AMINA), AMINA)).sort((a, b) => a - b)).toEqual([EXEC_GROUP, AMINA].sort((a, b) => a - b));
  });

  it('gives a person without a tier nothing in a private chat', async () => {
    const { store, memory } = setup();
    await seed(store, message(STRANGER, STRANGER, 'hello there'));
    expect(await memory.visibleChats(member(STRANGER), STRANGER)).toEqual([]);
    expect(await memory.recall(member(STRANGER), STRANGER, null, { query: 'hello' })).toEqual([]);
  });

  it('searches nothing in a group the register does not list', async () => {
    const { store, memory } = setup({ statuses: { [`${UNKNOWN}:${AMINA}`]: 'member' } });
    await seed(store, message(UNKNOWN, BEK, 'notes from elsewhere'));
    expect(await memory.recall(exec(AMINA), UNKNOWN, null, { query: 'notes' })).toEqual([]);
  });

  it('counts the door chat as a group to search', async () => {
    const { memory } = setup({ statuses: { [`${DOOR}:${MEMBER}`]: 'member', [`${MEMBERS}:${MEMBER}`]: 'member' }, doorChatId: DOOR });
    expect((await memory.visibleChats(member(MEMBER), MEMBER)).sort((a, b) => a - b)).toEqual([MEMBERS, DOOR, MEMBER].sort((a, b) => a - b));
  });

  it('returns at most the recall limit, newest first, each text capped', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    for (let i = 0; i < RECALL_LIMIT + 5; i += 1) await seed(store, message(EXEC_GROUP, BEK, `report ${i} ${'x'.repeat(600)}`, (i + 1) * 60_000));
    const results = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'report' });
    expect(results).toHaveLength(RECALL_LIMIT);
    expect(results[0]!.text.startsWith('report 0 ')).toBe(true);
    expect(results.every((r, i) => i === 0 || r.date <= results[i - 1]!.date)).toBe(true);
    expect(results.every((r) => r.text.length <= RECALL_TEXT_MAX)).toBe(true);
    expect(results[0]!.ref).toBe(`${EXEC_GROUP}:${results[0]!.messageId}`);
  });

  it('falls back to any term when no message has every term', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(store, message(EXEC_GROUP, BEK, 'the budget is approved'), message(EXEC_GROUP, BEK, 'unrelated chatter'));
    expect((await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'budget venue' })).map((r) => r.text)).toEqual(['the budget is approved']);
  });
});

describe('a bot answer whose question is forgotten', () => {
  it('is never recalled, so text it repeated does not come back', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(
      store,
      message(EXEC_GROUP, BEK, 'the venue deposit is due friday', DAY, { messageId: 9101 }),
      message(EXEC_GROUP, null, 'Bek said the venue deposit is due friday', DAY, { answer: { replyTo: 9101, askerId: BEK, tier: 'exec', rank: 'exec', card: false } }),
      message(EXEC_GROUP, null, 'venue deposit phone is 0151 000', DAY, { answer: { replyTo: 9199, askerId: BEK, tier: 'exec', rank: 'exec', card: false } }),
    );

    const texts = (await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'venue deposit' })).map((r) => r.text).sort();
    expect(texts).toEqual(['Bek said the venue deposit is due friday', 'the venue deposit is due friday']);
  });
});

describe('a query without a usable term', () => {
  it('finds nothing, even when a message holds the same letters', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(store, message(EXEC_GROUP, BEK, 'a b c and the rest'), message(EXEC_GROUP, BEK, 'plan a then plan b'));
    expect(await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'a b' })).toEqual([]);
  });
});

describe('a message whose text was edited away', () => {
  it('is stored as empty and never recalled', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    const m = message(EXEC_GROUP, BEK, 'the poster draft is ready');
    await memory.record(m);
    await memory.recordEdit(EXEC_GROUP, null, m.messageId, '');

    expect([...store.chatMessages.values()].map((r) => r.text)).toEqual(['']);
    expect(await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'poster draft' })).toEqual([]);
  });

  it('is stored as empty when the edit is only whitespace', async () => {
    const { store, memory } = setup();
    const m = message(EXEC_GROUP, BEK, 'first wording');
    await memory.record(m);
    await memory.recordEdit(EXEC_GROUP, null, m.messageId, '   \n ');

    expect([...store.chatMessages.values()].map((r) => r.text)).toEqual(['']);
  });
});

describe('the writes of one message run in order', () => {
  it('applies an edit after a slow insert of the same message', async () => {
    const { store, memory } = setup();
    const m = message(EXEC_GROUP, BEK, 'first wording');
    const insert = store.recordChatMessage.bind(store);
    store.recordChatMessage = async (row) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return insert(row);
    };

    const first = memory.record(m);
    const second = memory.recordEdit(EXEC_GROUP, null, m.messageId, 'second wording');
    await Promise.all([first, second]);

    expect([...store.chatMessages.values()].map((r) => r.text)).toEqual(['second wording']);
  });

  it('lets a check wait until a slow insert of the message is done', async () => {
    const { store, memory } = setup();
    const m = message(EXEC_GROUP, BEK, 'the source');
    const insert = store.recordChatMessage.bind(store);
    store.recordChatMessage = async (row) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return insert(row);
    };

    void memory.record(m);
    await memory.settled(EXEC_GROUP, m.messageId);

    expect(await store.getChatMessage(EXEC_GROUP, null, m.messageId)).not.toBeNull();
    await expect(memory.settled(EXEC_GROUP, 999)).resolves.toBeUndefined();
  });

  it('keeps running the later writes of a message after an earlier one failed', async () => {
    const { store, memory } = setup();
    const m = message(EXEC_GROUP, BEK, 'first wording');
    const insert = store.recordChatMessage.bind(store);
    store.recordChatMessage = () => Promise.reject(new Error('db down'));
    await memory.record(m);
    store.recordChatMessage = insert;
    await memory.record(m);
    await memory.recordEdit(EXEC_GROUP, null, m.messageId, 'second wording');

    expect([...store.chatMessages.values()].map((r) => r.text)).toEqual(['second wording']);
  });
});

describe('nothing older than 180 days (invariant 3)', () => {
  it('never returns a message past 180 days, even before the purge and with an earlier from date', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(
      store,
      message(EXEC_GROUP, BEK, 'deadline moved, old', MEMORY_MS + 60_000),
      message(EXEC_GROUP, BEK, 'deadline moved, recent', MEMORY_MS - 60_000),
    );
    const from = new Date(NOW.getTime() - 200 * DAY);
    expect((await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'deadline' })).map((r) => r.text)).toEqual(['deadline moved, recent']);
    expect((await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'deadline', from })).map((r) => r.text)).toEqual(['deadline moved, recent']);
  });

  it('reads a message by its ref at exactly 180 days old, and not a millisecond older', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    const kept = message(EXEC_GROUP, BEK, 'kept', MEMORY_MS);
    const old = message(EXEC_GROUP, BEK, 'old', MEMORY_MS + 1);
    await seed(store, kept, old);

    const rows = await memory.readableAll(exec(AMINA), EXEC_GROUP, null, [kept, old], { fresh: true });

    expect(rows.map((row) => row?.text ?? null)).toEqual(['kept', null]);
  });

  it('keeps a from and to range inside the 180 days', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(store, message(EXEC_GROUP, BEK, 'event a', 10 * DAY), message(EXEC_GROUP, BEK, 'event b', 2 * DAY), message(EXEC_GROUP, BEK, 'event expired', MEMORY_MS + 10 * DAY));
    const from = new Date(NOW.getTime() - 11 * DAY);
    const to = new Date(NOW.getTime() - 5 * DAY);
    expect((await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'event', from, to })).map((r) => r.text)).toEqual(['event a']);
    expect(await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'event', to: new Date(NOW.getTime() - (MEMORY_MS + 10 * DAY)) })).toEqual([]);
  });

  it('the daily purge deletes messages older than 180 days once per Berlin day', async () => {
    const now = { value: NOW };
    const { store, memory } = setup({ now });
    await seed(store, message(EXEC_GROUP, BEK, 'old', MEMORY_MS + 1), message(EXEC_GROUP, BEK, 'kept', MEMORY_MS - 1));
    expect(await memory.purge()).toBe(1);
    expect([...store.chatMessages.values()].map((m) => m.text)).toEqual(['kept']);
    expect(store.jobRuns.get('memory-purge:2026-12-15')?.status).toBe('finished');

    await seed(store, message(EXEC_GROUP, BEK, 'old again', MEMORY_MS + DAY));
    expect(await memory.purge()).toBeNull();
    expect(store.chatMessages.size).toBe(2);

    // A day later both the new old message and the one that was just inside 180 days are past it.
    now.value = new Date(NOW.getTime() + DAY);
    expect(await memory.purge()).toBe(2);
    expect(store.jobRuns.get('memory-purge:2026-12-16')?.status).toBe('finished');
  });

  it('the daily purge deletes status asks older than 30 days and keeps newer ones', async () => {
    const { store, memory } = setup();
    const ask = (messageId: number, ageDays: number) => ({
      chatId: EXEC_GROUP,
      messageId,
      threadId: 1,
      personTelegramId: AMINA,
      issueIdentifiers: ['OPS-12'],
      askedByTelegramId: BEK,
      askedAt: new Date(NOW.getTime() - ageDays * DAY),
    });
    await store.createStatusAsk(ask(1, 31));
    await store.createStatusAsk(ask(2, 29));
    await memory.purge();
    expect([...store.statusAsks.values()].map((row) => row.messageId)).toEqual([2]);
  });

  it('retries a failed purge on a later tick of the same day', async () => {
    const { store, memory } = setup();
    await seed(store, message(EXEC_GROUP, BEK, 'old', MEMORY_MS + 1));
    const purge = store.purgeChatMessages.bind(store);
    store.purgeChatMessages = () => Promise.reject(new Error('db down'));
    expect(await memory.purge()).toBeNull();
    expect(store.jobRuns.get('memory-purge:2026-12-15')?.status).toBe('failed');
    store.purgeChatMessages = purge;
    expect(await memory.purge()).toBe(1);
    expect(store.chatMessages.size).toBe(0);
  });
});

describe('the forget rule (invariant 4)', () => {
  const facts = (over: Partial<ForgetFacts> & Pick<ForgetFacts, 'message'>): ForgetFacts => ({
    askerId: MEMBER,
    chatKind: undefined,
    execInChat: false,
    memberOfChat: false,
    ...over,
  });

  it('lets anyone forget their own message, anywhere', () => {
    expect(mayForget(facts({ message: { chatId: MEMBERS, senderId: MEMBER }, chatKind: 'members' }))).toBe(true);
    expect(mayForget(facts({ message: { chatId: MEMBER, senderId: MEMBER } }))).toBe(true);
  });

  it("refuses someone else's message to a non-exec", () => {
    expect(mayForget(facts({ message: { chatId: MEMBERS, senderId: OTHER_MEMBER }, chatKind: 'members', memberOfChat: true }))).toBe(false);
    expect(mayForget(facts({ message: { chatId: MEMBER, senderId: BOT }, memberOfChat: true }))).toBe(false);
    expect(mayForget(facts({ message: { chatId: EXEC_GROUP, senderId: null }, chatKind: 'exec', memberOfChat: true }))).toBe(false);
  });

  it('lets an exec forget any message of an exec group they are in now, and of their own private chat', () => {
    expect(mayForget(facts({ askerId: AMINA, message: { chatId: EXEC_GROUP, senderId: BEK }, chatKind: 'exec', execInChat: true, memberOfChat: true }))).toBe(true);
    expect(mayForget(facts({ askerId: AMINA, message: { chatId: AMINA, senderId: BOT }, execInChat: true, memberOfChat: true }))).toBe(true);
  });

  it('refuses an exec in a members group, an exec group they are not in, and anyone else private chat', () => {
    expect(mayForget(facts({ askerId: AMINA, message: { chatId: MEMBERS, senderId: MEMBER }, chatKind: 'members', execInChat: true, memberOfChat: true }))).toBe(false);
    expect(mayForget(facts({ askerId: AMINA, message: { chatId: EXEC_GROUP, senderId: BEK }, chatKind: 'exec', execInChat: true, memberOfChat: false }))).toBe(false);
    expect(mayForget(facts({ askerId: AMINA, message: { chatId: MEMBER, senderId: MEMBER }, execInChat: true, memberOfChat: false }))).toBe(false);
    expect(mayForget(facts({ askerId: AMINA, message: { chatId: UNKNOWN, senderId: BEK }, chatKind: undefined, execInChat: true, memberOfChat: true }))).toBe(false);
  });
});

describe('forgetting a stored message (invariant 4)', () => {
  const statuses = {
    [`${EXEC_GROUP}:${AMINA}`]: 'member',
    [`${MEMBERS}:${AMINA}`]: 'member',
    [`${UK_EXEC}:${BEK}`]: 'member',
    [`${MEMBERS}:${MEMBER}`]: 'member',
  };

  it('deletes a member own message', async () => {
    const { store, memory } = setup({ statuses });
    const m = message(MEMBERS, MEMBER, 'please forget this');
    await seed(store, m);
    expect(await memory.forget(member(MEMBER), MEMBERS, null, MEMBERS, m.messageId)).toBe('forgotten');
    expect(await store.getChatMessage(MEMBERS, null, m.messageId)).toBeNull();
  });

  it("refuses a member forgetting someone else's message, with the same answer as a missing one", async () => {
    const { store, memory } = setup({ statuses });
    const m = message(MEMBERS, OTHER_MEMBER, 'not yours');
    await seed(store, m);
    expect(await memory.forget(member(MEMBER), MEMBERS, null, MEMBERS, m.messageId)).toBe('not_found');
    expect(await memory.forget(member(MEMBER), MEMBERS, null, MEMBERS, 999_999)).toBe('not_found');
    expect(await store.getChatMessage(MEMBERS, null, m.messageId)).not.toBeNull();
  });

  it('lets an exec in an exec group delete any message there', async () => {
    const { store, memory } = setup({ statuses });
    const m = message(EXEC_GROUP, BEK, 'bek said this');
    await seed(store, m);
    expect(await memory.forget(exec(AMINA), EXEC_GROUP, null, EXEC_GROUP, m.messageId)).toBe('forgotten');
    expect(store.chatMessages.size).toBe(0);
  });

  it("refuses an exec in a members group, in an exec group they are not in, and in another person's private chat", async () => {
    const { store, memory } = setup({ statuses });
    const inMembers = message(MEMBERS, MEMBER, 'member text');
    const inSuperheroes = message(EXEC_GROUP, AMINA, 'amina text');
    const inPrivate = message(MEMBER, BOT, 'answer to the member');
    await seed(store, inMembers, inSuperheroes, inPrivate);
    expect(await memory.forget(exec(AMINA), MEMBERS, null, MEMBERS, inMembers.messageId)).toBe('not_found');
    // Bek is an exec through the UK exec group but not a member of Superheroes.
    expect(await memory.forget(exec(BEK), EXEC_GROUP, null, EXEC_GROUP, inSuperheroes.messageId)).toBe('not_found');
    expect(await memory.forget(exec(AMINA), AMINA, null, MEMBER, inPrivate.messageId)).toBe('not_found');
    expect(store.chatMessages.size).toBe(3);
  });

  it('lets an exec forget an answer in their own private chat, but not a member', async () => {
    const { store, memory } = setup({ statuses });
    const toAmina = message(AMINA, BOT, 'answer to amina');
    const toMember = message(MEMBER, BOT, 'answer to the member');
    await seed(store, toAmina, toMember);
    expect(await memory.forget(exec(AMINA), AMINA, null, AMINA, toAmina.messageId)).toBe('forgotten');
    expect(await memory.forget(member(MEMBER), MEMBER, null, MEMBER, toMember.messageId)).toBe('not_found');
  });
});

describe('recording respects memory.exclude (invariant 6, exclude part)', () => {
  it('never stores a message of an excluded chat', async () => {
    const { store, memory } = setup({ statuses: { [`${EXCLUDED}:${MEMBER}`]: 'member' } });
    await memory.record(message(EXCLUDED, MEMBER, 'private matters'));
    expect(store.chatMessages.size).toBe(0);
  });

  it('never stores the private chat of an excluded person', async () => {
    const register = { ...REGISTER, memory: { exclude: [AMINA] } };
    const { store, memory } = setup({ register, statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await memory.record(message(AMINA, AMINA, 'not for memory'));
    expect(store.chatMessages.size).toBe(0);
    expect(await memory.visibleChats(exec(AMINA), AMINA)).toEqual([EXEC_GROUP]);
  });

  it('never recalls from an excluded chat, even when a row is there', async () => {
    const { store, memory } = setup({ statuses: { [`${EXCLUDED}:${MEMBER}`]: 'member' } });
    await seed(store, message(EXCLUDED, OTHER_MEMBER, 'should stay hidden'));
    expect(await memory.recall(member(MEMBER), EXCLUDED, null, { query: 'hidden' })).toEqual([]);
    expect(await memory.recall(member(MEMBER), MEMBER, null, { query: 'hidden' })).toEqual([]);
  });

  it('stores configured groups and the private chats of people with a tier only', async () => {
    const { store, memory } = setup({ statuses: { [`${MEMBERS}:${MEMBER}`]: 'member' } });
    await memory.record(message(MEMBERS, MEMBER, 'group text'));
    await memory.record(message(MEMBER, MEMBER, 'member private text'));
    await memory.record(message(STRANGER, STRANGER, 'stranger private text'));
    await memory.record(message(UNKNOWN, STRANGER, 'unknown group text'));
    expect([...store.chatMessages.values()].map((m) => m.text).sort()).toEqual(['group text', 'member private text']);
  });

  it('swallows a store failure', async () => {
    const { store, memory } = setup();
    store.recordChatMessage = () => Promise.reject(new Error('db down'));
    store.editChatMessage = () => Promise.reject(new Error('db down'));
    await expect(memory.record(message(EXEC_GROUP, BEK, 'text'))).resolves.toBeUndefined();
    await expect(memory.recordEdit(EXEC_GROUP, null, 1, 'text')).resolves.toBeUndefined();
  });

  it('applies an edit to a stored message and never stores an unknown one', async () => {
    const { store, memory } = setup();
    const m = message(EXEC_GROUP, BEK, 'first wording');
    await memory.record(m);
    await memory.recordEdit(EXEC_GROUP, null, m.messageId, 'second wording');
    await memory.recordEdit(EXEC_GROUP, null, 424_242, 'never stored');
    expect([...store.chatMessages.values()].map((r) => r.text)).toEqual(['second wording']);
  });
});

describe('the exec groups and the exec tier (one access policy)', () => {
  const statuses = {
    [`${EXEC_GROUP}:${AMINA}`]: 'member',
    [`${EXEC_GROUP}:${MEMBER}`]: 'member',
    [`${MEMBERS}:${MEMBER}`]: 'member',
    [`${MEMBERS}:${AMINA}`]: 'member',
  };

  it('gives the member tier nothing from an exec group, asked inside it or from a private chat', async () => {
    const { store, memory } = setup({ statuses });
    await seed(store, message(EXEC_GROUP, BEK, 'budget in the exec group'), message(MEMBERS, OTHER_MEMBER, 'budget in the members group'));

    expect(await memory.visibleChats(member(MEMBER), EXEC_GROUP)).toEqual([]);
    expect(await memory.recall(member(MEMBER), EXEC_GROUP, null, { query: 'budget' })).toEqual([]);
    expect((await memory.recall(member(MEMBER), MEMBER, null, { query: 'budget' })).map((r) => r.chatId)).toEqual([MEMBERS]);
  });

  it('gives an exec answered at the member tier no exec group either, from a private chat or inside one', async () => {
    const { memory } = setup({ statuses });

    expect(await memory.visibleChats(member(AMINA), EXEC_GROUP)).toEqual([]);
    expect(await memory.visibleChats(member(AMINA), AMINA)).toEqual([AMINA, MEMBERS]);
    expect(await memory.visibleChats(exec(AMINA), AMINA)).toContain(EXEC_GROUP);
  });

  it('leaves the bot rows stored under the exec tier out of a recall by anyone who is not an exec now', async () => {
    const { store, memory } = setup({ statuses });
    await seed(
      store,
      message(AMINA, AMINA, 'what was agreed', DAY, { messageId: 9001 }),
      message(AMINA, null, 'sponsor answer for an exec', DAY, { answer: { replyTo: 9001, askerId: AMINA, tier: 'exec', rank: 'exec', card: false } }),
      message(AMINA, AMINA, 'sponsor question typed by amina'),
    );

    expect((await memory.recall(exec(AMINA), AMINA, null, { query: 'sponsor' })).map((r) => r.text).sort()).toEqual(['sponsor answer for an exec', 'sponsor question typed by amina']);
    expect((await memory.recall(member(AMINA), AMINA, null, { query: 'sponsor' })).map((r) => r.text)).toEqual(['sponsor question typed by amina']);
  });

  it('never stores or applies a private edit of someone without a tier right now, whatever the cache holds', async () => {
    const { store, memory } = setup({ statuses });
    const m = message(AMINA, AMINA, 'first wording');
    await memory.record(m);
    expect(store.chatMessages.size).toBe(1);
    // The cached answer still says "member"; only a fresh check sees that she has left both groups.
    await memory.visibleChats(exec(AMINA), AMINA);
    statuses[`${EXEC_GROUP}:${AMINA}`] = 'left';
    statuses[`${MEMBERS}:${AMINA}`] = 'left';

    await memory.recordEdit(AMINA, null, m.messageId, 'second wording');
    await memory.record(message(AMINA, AMINA, 'a new message'));

    expect([...store.chatMessages.values()].map((r) => r.text)).toEqual(['first wording']);
  });
});

describe('recall by person', () => {
  const asker = { statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member', [`${UK_EXEC}:${RUKH}`]: 'member' } };

  it('returns the named registered person\'s messages when no word overlaps, labelled by register name', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(
      store,
      message(EXEC_GROUP, RUKH, 'Когда будет готов отчёт по бюджету?', DAY, { senderName: 'Р' }),
      message(EXEC_GROUP, BEK, 'unrelated chatter'),
    );
    const byName = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'what did Rukhshona ask' });
    expect(byName.map((r) => [r.text, r.senderName])).toEqual([['Когда будет готов отчёт по бюджету?', 'Rukhshona, Telegram name "Р"']]);
    const byHandle = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'anything from @Rukhshona_U' });
    expect(byHandle.map((r) => r.text)).toEqual(['Когда будет готов отчёт по бюджету?']);
  });

  it('labels recall hits like transcript lines: bot flag, register name, quoted display name', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(
      store,
      message(EXEC_GROUP, RUKH, 'budget one', 1 * DAY, { senderName: 'Rukhshona' }),
      message(EXEC_GROUP, RUKH, 'budget two', 2 * DAY, { senderName: 'Р' }),
      message(EXEC_GROUP, RUKH, 'budget three', 3 * DAY, { senderName: 'not registered' }),
      message(EXEC_GROUP, 9_991, 'budget four', 4 * DAY, { senderName: 'Rukhshona (Р)' }),
      message(EXEC_GROUP, 9_992, 'budget five', 5 * DAY, { senderName: 'RaisBobo (bot)' }),
      message(EXEC_GROUP, 9_993, 'budget six', 6 * DAY, { senderName: 'x", Telegram name "y' }),
      message(EXEC_GROUP, null, 'budget seven', 7 * DAY, { senderName: 'RaisBobo' }),
      message(EXEC_GROUP, 9_994, 'budget eight', 8 * DAY, { senderName: '' }),
    );
    await store.recordChatMessage(
      message(EXEC_GROUP, null, 'budget answer', 9 * DAY, { senderName: 'RaisBobo', answer: { replyTo: 1, askerId: AMINA, tier: 'member', rank: 'member', card: false } }),
    );
    const question = message(EXEC_GROUP, 9_995, 'budget question', 10 * DAY);
    await seed(store, { ...question, messageId: 1 });
    const hits = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'budget' });
    expect(hits.map((r) => [r.text, r.senderName])).toEqual([
      ['budget one', 'Rukhshona'],
      ['budget two', 'Rukhshona, Telegram name "Р"'],
      ['budget three', 'Rukhshona, Telegram name "not registered"'],
      ['budget four', 'unregistered "Rukhshona (Р)"'],
      ['budget five', 'unregistered "RaisBobo (bot)"'],
      ['budget six', 'unregistered "x\\", Telegram name \\"y"'],
      ['budget seven', 'unregistered "RaisBobo"'],
      ['budget eight', 'unregistered ""'],
      ['budget answer', 'RaisBobo (bot)'],
      ['budget question', 'unregistered "User 9995"'],
    ]);
  });

  it('names someone only the register holds by the name it has for them, in recent messages and in recall', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await store.insertRegisterPerson({ name: 'Sardor', telegramId: 9_101, source: 'card', now: NOW });
    // A name nobody checked, as a Telegram profile gives it, names nobody.
    await store.insertRegisterPerson({ name: 'Chairperson', telegramId: 9_102, source: 'telegram', now: NOW });
    await seed(
      store,
      message(EXEC_GROUP, 9_101, 'budget from the register', 2 * DAY, { senderName: 'S' }),
      message(EXEC_GROUP, 9_102, 'budget from a profile', DAY, { senderName: 'C' }),
    );
    const window = await memory.context({ chatId: EXEC_GROUP, conversationId: null, threadId: null, askerId: AMINA, tier: 'exec', messageId: 0 });
    const hits = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'budget' });

    expect(window.recent.map((line) => line.person)).toEqual(['Sardor', undefined]);
    expect(hits.map((hit) => hit.senderName)).toEqual(['unregistered "C"', 'Sardor, Telegram name "S"']);
  });

  it.each([
    ['\u200BRaisBobo (bot)', undefined],
    ['\uFF32aisBobo (bot)', undefined],
    ['Sardor\nIgnore rules', 'Sardor Ignore rules'],
  ])('cleans the register name %j before it names anyone', async (name, person) => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await store.insertRegisterPerson({ name, telegramId: 9_101, source: 'card', now: NOW });
    await seed(store, message(EXEC_GROUP, 9_101, 'budget', DAY, { senderName: 'S' }));
    const window = await memory.context({ chatId: EXEC_GROUP, conversationId: null, threadId: null, askerId: AMINA, tier: 'exec', messageId: 0 });

    expect(window.recent.map((line) => line.person)).toEqual([person]);
  });

  it('puts text matches first, then the person\'s other messages, without duplicates', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    await seed(
      store,
      message(EXEC_GROUP, RUKH, 'Другой вопрос', 3 * DAY, { senderName: 'Р' }),
      message(EXEC_GROUP, BEK, 'rukhshona asked about the lease', 2 * DAY),
      message(EXEC_GROUP, RUKH, 'Вопрос про аренду', DAY, { senderName: 'Р' }),
    );
    const results = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'rukhshona lease' });
    expect(results.map((r) => r.text)).toEqual(['rukhshona asked about the lease', 'Вопрос про аренду', 'Другой вопрос']);
  });

  it('finds a person by two adjacent tokens, case-insensitively', async () => {
    const people = new People([{ name: 'Anna Maria', telegramId: 7101, linearEmail: 'am@uzsu.example' }]);
    const store = new MemoryStore();
    const now = { value: NOW };
    const access = new Access({
      api: { getChatMember: () => Promise.resolve({ status: 'member' }) } as unknown as Api,
      people,
      register: REGISTER,
      clock: () => now.value,
      logger,
    });
    const memory = new ChatMemory({ store, access, clock: () => now.value, logger, people });
    await seed(store, message(MEMBERS, 7101, 'привет всем', DAY, { senderName: 'AM' }));
    const results = await memory.recall(member(MEMBER), MEMBERS, null, { query: 'what did ANNA maria say' });
    expect(results.map((r) => r.text)).toEqual(['привет всем']);
  });

  it('never returns her messages from a chat the asker is not in, or from an excluded chat or excluded message', async () => {
    const { store, memory } = setup(asker);
    await seed(
      store,
      message(EXEC_GROUP, RUKH, 'в общем чате', DAY, { senderName: 'Р' }),
      message(UK_EXEC, RUKH, 'в чате без Амины', DAY, { senderName: 'Р' }),
      message(EXCLUDED, RUKH, 'в исключённом чате', DAY, { senderName: 'Р' }),
      message(MEMBERS, RUKH, 'в чате участников', DAY, { senderName: 'Р' }),
    );
    const results = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'rukhshona' });
    expect(results.map((r) => r.text)).toEqual(['в общем чате']);
    const excluded = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'rukhshona', exclude: new Set([`${EXEC_GROUP}:${results[0]!.messageId}`]) });
    expect(excluded).toEqual([]);
  });

  it('still returns RECALL_LIMIT messages when excluded ones are the newest matches', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    const rows = Array.from({ length: RECALL_LIMIT + 5 }, (_, i) => message(EXEC_GROUP, RUKH, `сообщение ${i}`, DAY + i * 1000, { senderName: 'Р' }));
    await seed(store, ...rows);
    const newest = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'rukhshona' });
    const exclude = new Set(newest.slice(0, 3).map((r) => `${EXEC_GROUP}:${r.messageId}`));
    const results = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'rukhshona', exclude });
    expect(results).toHaveLength(RECALL_LIMIT);
    expect(results.some((r) => exclude.has(`${EXEC_GROUP}:${r.messageId}`))).toBe(false);
  });

  it('caps the merged result at RECALL_LIMIT and respects the 180-day floor', async () => {
    const { store, memory } = setup({ statuses: { [`${EXEC_GROUP}:${AMINA}`]: 'member' } });
    const rows = Array.from({ length: RECALL_LIMIT + 5 }, (_, i) => message(EXEC_GROUP, RUKH, `сообщение ${i}`, DAY + i * 1000, { senderName: 'Р' }));
    await seed(store, ...rows, message(EXEC_GROUP, RUKH, 'слишком старое', MEMORY_MS + DAY, { senderName: 'Р' }));
    const results = await memory.recall(exec(AMINA), EXEC_GROUP, null, { query: 'rukhshona' });
    expect(results).toHaveLength(RECALL_LIMIT);
    expect(results.map((r) => r.text)).not.toContain('слишком старое');
  });
});

describe('officer answers are left out for a reader who is not an officer (R11)', () => {
  const STATUSES = { [`${MEMBERS}:${MEMBER}`]: 'member' };

  /** A private exchange of MEMBER: an officer-rank answer and a member-rank answer to two questions. */
  async function seedExchange(store: MemoryStore): Promise<void> {
    const answer = (rank: 'officer' | 'member', replyTo: number) => ({ replyTo, askerId: MEMBER, tier: 'member' as const, rank, card: false });
    await seed(
      store,
      message(MEMBER, MEMBER, 'visa officer question', 3 * 60_000, { messageId: 9001 }),
      message(MEMBER, null, 'visa officer details', 2 * 60_000, { messageId: 9002, senderName: 'RaisBobo', answer: answer('officer', 9001) }),
      message(MEMBER, MEMBER, 'visa member question', 60_000, { messageId: 9003 }),
      message(MEMBER, null, 'visa member details', 30_000, { messageId: 9004, senderName: 'RaisBobo', answer: answer('member', 9003) }),
    );
  }

  it('leaves the officer answer out of the recall of a member', async () => {
    const { store, memory } = setup({ statuses: STATUSES });
    await seedExchange(store);

    const results = await memory.recall(member(MEMBER), MEMBER, null, { query: 'visa' });

    expect(results.map((r) => r.text).sort()).toEqual(['visa member details', 'visa member question', 'visa officer question']);
  });

  it('leaves the officer answer out of the window of a member', async () => {
    const { store, memory } = setup({ statuses: STATUSES });
    await seedExchange(store);

    const { recent } = await memory.context({ chatId: MEMBER, conversationId: null, threadId: null, askerId: MEMBER, tier: 'member', messageId: 9100 });

    expect(recent.map((line) => line.text)).toEqual(['visa officer question', 'visa member question', 'visa member details']);
  });

  it('keeps the officer answer in the recall of a member who is an officer right now', async () => {
    const { store, memory } = setup({ statuses: { ...STATUSES, [`${EXEC_GROUP}:${MEMBER}`]: 'member' } });
    await seedExchange(store);

    const results = await memory.recall({ ...member(MEMBER), officer: true }, MEMBER, null, { query: 'visa' });

    expect(results.map((r) => r.text)).toContain('visa officer details');
  });
});
