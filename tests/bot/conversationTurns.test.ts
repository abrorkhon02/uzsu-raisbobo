import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn, SILENT_STATUS } from '../../src/bot/answerTurn';
import { cardStatus, DO_IT_BUTTON, forgetStatus, SAVE_FOR_EXECS_BUTTON, saveStatus } from '../../src/copy';
import { OLDER_MESSAGES, RECENT_MESSAGES } from '../../src/memory/chatMemory';
import { OTHER_CHATS_BLOCK } from '../../src/model/prompt';
import type { ConversationId, NewConversation } from '../../src/store/types';
import { FORGET_NOT_FOUND, newTurnPings } from '../../src/tools/runner';
import { post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

// What a whole turn, a card and the web chat reach of a person's separate conversations. The main chat is Telegram's
// private chat and today's web chat; a turn given a conversation reads and writes that conversation only, but for the
// recall, which finds messages of the person's other chats.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const TRIP = '11111111-1111-4111-8111-111111111111';
const MEMBERS = -1001000000400;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

const AMINA = TG.amina.id;
/** Ids of stored rows, away from those the harness's Telegram gives out. */
const MAIN_ROW = 900_001;
// A separate chat is written in the app alone, whose messages have ids below zero.
const TRIP_ROW = -2_000_000_003;

async function put(h: Harness, conversationId: ConversationId, messageId: number, words: string, minutesAgo = 30): Promise<void> {
  const date = new Date(h.now.value.getTime() - minutesAgo * 60_000);
  await h.rawStore.recordChatMessage({ chatId: AMINA, conversationId, threadId: null, messageId, senderId: AMINA, senderName: 'Amina', chatTitle: null, date, text: words });
}

/** One exchange in the main chat (the words "ferry main") and one in the trip conversation ("ferry trip"). */
async function seed(h: Harness): Promise<void> {
  const createdAt = h.now.value;
  await h.rawStore.createConversation({ id: TRIP, userId: AMINA, kind: 'chat', title: 'Harbour trip', originPageId: null, originMessageId: null, parentConversationId: null, createdAt });
  for (const [conversationId, id, word] of [[null, MAIN_ROW, 'main'], [TRIP, TRIP_ROW, 'trip']] as const) {
    await put(h, conversationId, id, `ferry ${word} question`, 31);
    await h.rawStore.recordChatMessage({
      chatId: AMINA,
      conversationId,
      threadId: null,
      messageId: id + 1,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: new Date(h.now.value.getTime() - 30 * 60_000),
      text: `ferry ${word} answer`,
      answer: { replyTo: id, askerId: AMINA, tier: 'exec', rank: 'exec', card: false },
    });
  }
}

async function harness(): Promise<Harness> {
  const h = await createHarness({ register });
  await seed(h);
  return h;
}

const ask = (h: Harness, conversationId: ConversationId, question: string) => answerTurn(h.app.answerDeps, { userId: AMINA, conversationId, senderName: 'Amina', text: question });

/** Which of the seeded texts any model call of the test was given. */
function given(h: Harness): string[] {
  const sent = JSON.stringify(h.model.requests);
  return ['ferry main question', 'ferry main answer', 'ferry trip question', 'ferry trip answer'].filter((words) => sent.includes(words));
}

const textsOf = async (h: Harness, conversationId: ConversationId) => (await h.app.answerDeps.memory.dmHistory(AMINA, conversationId, 'exec')).map((row) => row.text);

describe('what the model is given', () => {
  // The question is too short for the automatic recall, which reads the other conversations too.
  const script = (h: Harness) =>
    h.model.script(tool('ask_chat_history', { question: 'which ferry?', range: 'deep' }), text('The noon ferry.'), text('Noon.'));

  it('in a turn of a conversation is that conversation, and nothing of the main chat', async () => {
    const h = await harness();
    script(h);
    await ask(h, TRIP, 'which ferry?');
    expect(h.model.requests).toHaveLength(3);
    expect(given(h)).toEqual(['ferry trip question', 'ferry trip answer']);
  });

  it('in a Telegram turn is the main chat, and nothing of a conversation', async () => {
    const h = await harness();
    script(h);
    await h.send(privateText(TG.amina, 'which ferry?'));
    expect(h.model.requests).toHaveLength(3);
    expect(given(h)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it.each([
    ['a conversation', TRIP, 'trip', 'main'],
    ['the main chat', null, 'main', 'trip'],
  ] as [string, ConversationId, string, string][])('in the summary of the older part of %s is its own part only', async (_name, conversationId, own, other) => {
    const h = await harness();
    // The fillers hold more than 15,000 tokens together, so the seeded rows have left the history.
    // Only the older rows carry the words looked for below, so they reach the model through the summary alone.
    for (let index = 0; index < RECENT_MESSAGES; index += 1) {
      await put(h, null, 910_000 + index, `filler ${index} ${'a'.repeat(480)}`, 20);
      await put(h, TRIP, 920_000 + index, `filler ${index} ${'a'.repeat(480)}`, 20);
    }
    expect(OLDER_MESSAGES).toBeGreaterThanOrEqual(2);
    h.model.script(text('A short brief.'), text('The noon ferry.'));
    await ask(h, conversationId, 'which ferry?');
    expect(h.model.requests).toHaveLength(2);
    expect(given(h)).toEqual([`ferry ${own} question`, `ferry ${own} answer`]);
    expect(JSON.stringify(h.model.requests)).not.toContain(`ferry ${other}`);
  });

  it("holds, for a longer question, the messages found in the person's other chats, each with the chat's name", async () => {
    const h = await harness();
    h.model.script(text('At noon.'));
    await ask(h, null, 'which ferry trip question did we settle?');
    expect(JSON.stringify(h.model.requests[0])).toContain(JSON.stringify('your chat "Harbour trip", Amina] ferry trip question').slice(1, -1));
  });

  it("names the person's eight newest other separate chats beside the question, and none in a thread", async () => {
    const h = await harness();
    const day = (index: number) => new Date(Date.UTC(2026, 5, index, 22, 30));
    const start = (id: string, title: string, createdAt: Date, over: Partial<NewConversation> = {}) =>
      h.rawStore.createConversation({ id, userId: AMINA, kind: 'chat', title, originPageId: null, originMessageId: null, parentConversationId: null, createdAt, ...over });
    for (let index = 1; index <= 9; index += 1) await start(`0000000${index}-1111-4111-8111-111111111111`, `Plan ${index}`, day(index));
    const THREAD = '77777777-7777-4777-8777-777777777777';
    await start(THREAD, 'Boat price', day(11), { kind: 'thread', originMessageId: TRIP_ROW + 1, parentConversationId: TRIP });
    h.model.script(text('At noon.'), text('At one.'));
    await ask(h, TRIP, 'which ferry?');
    await ask(h, THREAD, 'which ferry?');
    const [chat, thread] = h.model.requests.map((request) => request.messages.flatMap(({ content }) => (typeof content === 'string' ? [] : content)).filter((block) => block.type === 'text' && block.text.includes('Plan 9')));
    // 22:30 UTC in June is the next day in Berlin.
    const lines = ['"Plan 9", 2026-06-10', '"Plan 8", 2026-06-09', '"Plan 7", 2026-06-08', '"Plan 6", 2026-06-07', '"Plan 5", 2026-06-06', '"Plan 4", 2026-06-05', '"Plan 3", 2026-06-04', '"Plan 2", 2026-06-03'];
    expect(chat).toEqual([{ type: 'text', text: `${OTHER_CHATS_BLOCK}\n${lines.join('\n')}` }]);
    expect(thread).toEqual([]);
    expect(h.model.requests).toHaveLength(2);
  });
});

describe("a member's turn in a conversation", () => {
  const MEMBER = TG.member.id;
  const BOAT = '55555555-5555-4555-8555-555555555555';

  async function memberSeeded() {
    const h = await createHarness({ register });
    h.tg.setStatus(MEMBERS, MEMBER, 'member');
    await h.rawStore.createConversation({ id: BOAT, userId: MEMBER, kind: 'chat', title: 'Boat hire', originPageId: null, originMessageId: null, parentConversationId: null, createdAt: h.now.value });
    for (const [conversationId, id, word] of [[null, MAIN_ROW, 'main'], [BOAT, TRIP_ROW, 'boat']] as const) {
      const date = new Date(h.now.value.getTime() - 30 * 60_000);
      await h.rawStore.recordChatMessage({ chatId: MEMBER, conversationId, threadId: null, messageId: id, senderId: MEMBER, senderName: 'Member', chatTitle: null, date, text: `ferry ${word} question` });
    }
    return h;
  }

  it('reads and stores that conversation only', async () => {
    const h = await memberSeeded();
    h.model.script(text('The noon ferry.'));
    const result = await answerTurn(h.app.answerDeps, { userId: MEMBER, conversationId: BOAT, senderName: 'Member', text: 'which ferry?' });
    if (result.kind !== 'answered') throw new Error(result.kind);
    expect(result.rank).not.toBe('exec');
    const sent = JSON.stringify(h.model.requests);
    expect(sent).toContain('ferry boat question');
    expect(sent).not.toContain('ferry main question');
    const stored = async (conversationId: ConversationId) => (await h.app.answerDeps.memory.dmHistory(MEMBER, conversationId, 'officer')).map((row) => row.text);
    expect(await stored(BOAT)).toEqual(['ferry boat question', 'which ferry?', 'The noon ferry.']);
    expect(await stored(null)).toEqual(['ferry main question']);
  });

  it('leaves that conversation out of a Telegram turn of the same member', async () => {
    const h = await memberSeeded();
    h.model.script(text('The noon ferry.'));
    await h.send(privateText(TG.member, 'which ferry?'));
    const sent = JSON.stringify(h.model.requests);
    expect(sent).toContain('ferry main question');
    expect(sent).not.toContain('ferry boat question');
  });
});

describe('the rows a turn stores', () => {
  it('are in the conversation the question was asked in, the reaction on the question too', async () => {
    const h = await harness();
    h.model.script(text('---react:🙏---\nThe noon ferry.'));
    await ask(h, TRIP, 'when do we leave?');
    const rows = await h.app.answerDeps.memory.dmHistory(AMINA, TRIP, 'exec');
    expect(rows.map((row) => [row.text, row.reaction ?? null])).toEqual([
      ['ferry trip question', null],
      ['ferry trip answer', null],
      ['when do we leave?', '🙏'],
      ['The noon ferry.', null],
    ]);
    expect(await textsOf(h, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('leave no question behind in the conversation when access is lost during the turn', async () => {
    const h = await harness();
    h.model.script(() => {
      h.revoke(TG.amina);
      return text('never shown');
    });
    expect(await ask(h, TRIP, 'when do we leave?')).toEqual({ kind: 'refused' });
    expect(await h.rawStore.getChatMessage(AMINA, TRIP, -2147483647)).toBeNull();
    expect((await h.rawStore.getChatMessage(AMINA, TRIP, TRIP_ROW))?.text).toBe('ferry trip question');
  });

  it('of a Telegram message and its answer are in the main chat', async () => {
    const h = await harness();
    h.model.script(text('At noon.'));
    await h.send(privateText(TG.amina, 'when do we leave?'));
    expect(await textsOf(h, null)).toEqual(['ferry main question', 'ferry main answer', 'when do we leave?', 'At noon.']);
    expect(await textsOf(h, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
  });
});

describe('a card about a private message', () => {
  const card = (h: Harness) => h.tg.cardsIn(AMINA).at(-1)!;

  it('forgets a message of the conversation it was asked in, on the press', async () => {
    const h = await harness();
    h.model.script(tool('forget_message', { ref: `${AMINA}:${TRIP_ROW}` }), text('Card posted.'));
    await ask(h, TRIP, 'forget that');
    await h.press(TG.amina, card(h), DO_IT_BUTTON);
    expect(h.tg.message(AMINA, card(h).messageId).text).toContain(forgetStatus.done);
    expect(await h.rawStore.getChatMessage(AMINA, TRIP, TRIP_ROW)).toBeNull();
    expect((await h.rawStore.getChatMessage(AMINA, null, MAIN_ROW))?.text).toBe('ferry main question');
  });

  it.each([
    ['the main chat', null, TRIP_ROW],
    ['a conversation', TRIP, MAIN_ROW],
  ] as [string, ConversationId, number][])('is not posted from %s for a message of the other', async (_name, conversationId, messageId) => {
    const h = await harness();
    h.model.script(tool('forget_message', { ref: `${AMINA}:${messageId}` }), tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${AMINA}:${messageId}` }), text('Not possible.'));
    await ask(h, conversationId, 'forget that');
    expect(h.tg.cardsIn(AMINA)).toEqual([]);
    expect(JSON.stringify(h.model.requests)).toContain(FORGET_NOT_FOUND);
  });

  it.each([
    ['chat', 'your chat "Harbour trip". It can be forgotten only from there, so nothing was done here. Tell the person to open that chat and ask for it there.'],
    ['thread', 'your thread "Harbour trip". A single message of a thread cannot be forgotten, so nothing was done. Tell the person that deleting the thread removes it.'],
  ] as const)('is not posted for a found message of another %s: the person is told what they can do', async (kind, line) => {
    const h = await harness();
    const BOAT = '55555555-5555-4555-8555-555555555555';
    await h.rawStore.createConversation({ id: BOAT, userId: AMINA, kind, title: 'Harbour trip', originPageId: null, originMessageId: kind === 'thread' ? MAIN_ROW : null, parentConversationId: null, createdAt: h.now.value });
    await put(h, BOAT, TRIP_ROW + 10, 'when is the oar race');
    h.model.script(tool('search_chat_memory', { query: 'oar race' }), tool('forget_message', { ref: `${AMINA}:${TRIP_ROW + 10}` }), text('Not here.'));
    await ask(h, null, 'forget that');
    expect(h.tg.cardsIn(AMINA)).toEqual([]);
    const results = h.model.requests.at(-1)!.messages.flatMap(({ content }) => (typeof content === 'string' ? [] : content)).filter((block) => block.type === 'tool_result');
    expect(JSON.parse(results.at(-2)!.content as string)).toMatchObject({ messages: [{ chat: `your ${kind} "Harbour trip"`, text: 'when is the oar race' }] });
    expect(JSON.parse(results.at(-1)!.content as string)).toEqual({ error: `That message is in another conversation of this person: ${line}` });
  });

  it('saves a fact from a message of the conversation it was asked in, on the press', async () => {
    const h = await harness();
    h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${AMINA}:${TRIP_ROW}` }), text('Card posted.'));
    await ask(h, TRIP, 'save that');
    await h.press(TG.amina, card(h), SAVE_FOR_EXECS_BUTTON);
    expect(h.tg.message(AMINA, card(h).messageId).text).toContain(saveStatus.exec);
    const facts = await h.rawStore.searchSavedFacts({ terms: ['ferry'], match: 'all', membersOnly: false, limit: 5 });
    expect(facts.map((fact) => [fact.text, fact.sourceMessageId])).toEqual([['The ferry leaves at noon.', TRIP_ROW]]);
  });

  /** Asks in the trip for a save card, presses it after `before`, and gives the card's text and the facts then saved. */
  async function pressedAfter(before: (h: Harness) => unknown): Promise<{ shown: string; facts: string[] }> {
    const h = await harness();
    h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${AMINA}:${TRIP_ROW}` }), text('Card posted.'));
    await ask(h, TRIP, 'save that');
    await before(h);
    await h.press(TG.amina, card(h), SAVE_FOR_EXECS_BUTTON);
    const facts = await h.rawStore.searchSavedFacts({ terms: ['ferry'], match: 'all', membersOnly: false, limit: 5 });
    return { shown: h.tg.message(AMINA, card(h).messageId).text, facts: facts.map((fact) => fact.text) };
  }

  it.each([
    ['the conversation of its message is deleted', (h: Harness) => h.rawStore.deleteConversation(AMINA, TRIP, h.now.value)],
    ['that conversation is deleted during the press', (h: Harness) => h.onStore('saveFactForAction', async () => void (await h.rawStore.deleteConversation(AMINA, TRIP, h.now.value)))],
  ])('saves nothing and is cancelled once %s', async (_name, before) => {
    const { shown, facts } = await pressedAfter(before);
    expect(facts).toEqual([]);
    expect(shown).toContain(cardStatus.cancelled);
  });

  it('is itself a row of the main chat, whatever conversation asked for it', async () => {
    const h = await harness();
    h.model.script(tool('forget_message', { ref: `${AMINA}:${TRIP_ROW}` }), text('Card posted.'));
    await ask(h, TRIP, 'forget that');
    const { messageId } = card(h);
    expect((await h.rawStore.getChatMessage(AMINA, null, messageId))?.text).toContain('Forget a stored message');
    expect(await h.rawStore.getChatMessage(AMINA, TRIP, messageId)).toBeNull();
  });
});

/**
 * A question of a conversation that replies to one stored message. The web chat has no such turn yet, so the assistant is
 * asked as answerTurn asks it, with the reply a Telegram turn would carry.
 */
async function askReplying(h: Harness, conversationId: ConversationId, repliedTo: number, question: string): Promise<void> {
  const person = await h.app.answerDeps.access.allowedPerson(AMINA);
  const stored: Promise<void>[] = [];
  await h.app.answerDeps.assistant.answer({
    text: question,
    deep: false,
    live: SILENT_STATUS,
    context: {
      tier: 'exec',
      asker: person!,
      placement: { chatId: AMINA },
      conversationId,
      chat: { id: AMINA, type: 'private' },
      turn: {
        messageId: 940_000,
        date: h.now.value,
        chatTitle: null,
        replyTo: { messageId: repliedTo, date: new Date(h.now.value.getTime() - 31 * 60_000) },
        stored,
        cards: { posted: 0 },
        pings: newTurnPings(),
        askerText: question,
      },
    },
  });
  await Promise.all(stored);
}

describe('a reply to a message, in a turn of a conversation', () => {
  const kept = async (h: Harness) => [(await h.rawStore.getChatMessage(AMINA, TRIP, TRIP_ROW))?.text ?? null, (await h.rawStore.getChatMessage(AMINA, null, MAIN_ROW))?.text ?? null];

  it('forgets the replied message of that conversation at once', async () => {
    const h = await harness();
    h.model.script(tool('forget_message', {}), text('Forgotten.'));
    await askReplying(h, TRIP, TRIP_ROW, 'forget that');
    expect(h.tg.cardsIn(AMINA)).toEqual([]);
    expect(await kept(h)).toEqual([null, 'ferry main question']);
  });

  it('does not forget a replied message of the main chat', async () => {
    const h = await harness();
    h.model.script(tool('forget_message', {}), text('Not possible.'));
    await askReplying(h, TRIP, MAIN_ROW, 'forget that');
    expect(JSON.stringify(h.model.requests)).toContain(FORGET_NOT_FOUND);
    expect(await kept(h)).toEqual(['ferry trip question', 'ferry main question']);
  });

  it('saves the replied message in the revision the card was posted for', async () => {
    const h = await harness();
    // Edited once, so the card has to carry the revision it read: 0 is what a message not stored yet would get.
    await h.rawStore.editChatMessage(AMINA, TRIP, TRIP_ROW, 'ferry trip question, edited');
    h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.' }), text('Card posted.'));
    await askReplying(h, TRIP, TRIP_ROW, 'save that');
    const card = h.tg.cardsIn(AMINA).at(-1)!;
    await h.press(TG.amina, card, SAVE_FOR_EXECS_BUTTON);
    expect(h.tg.message(AMINA, card.messageId).text).toContain(saveStatus.exec);
    const facts = await h.rawStore.searchSavedFacts({ terms: ['ferry'], match: 'all', membersOnly: false, limit: 5 });
    expect(facts.map((fact) => [fact.text, fact.sourceMessageId])).toEqual([['The ferry leaves at noon.', TRIP_ROW]]);
  });
});

describe('a card stored before conversations existed', () => {
  /** Cards of this harness are stored without the field that names the conversation. */
  function storeWithout(h: Harness, field: 'conversationId' | 'sourceConversationId'): void {
    const create = h.rawStore.createPending.bind(h.rawStore);
    h.rawStore.createPending = (action) => {
      const payload = { ...(action.payload as Record<string, unknown>) };
      delete payload[field];
      return create({ ...action, payload });
    };
  }

  it('forgets its message of the main chat on the press', async () => {
    const h = await harness();
    storeWithout(h, 'conversationId');
    h.model.script(tool('forget_message', { ref: `${AMINA}:${MAIN_ROW}` }), text('Card posted.'));
    await ask(h, null, 'forget that');
    const card = h.tg.cardsIn(AMINA).at(-1)!;
    await h.press(TG.amina, card, DO_IT_BUTTON);
    expect(h.tg.message(AMINA, card.messageId).text).toContain(forgetStatus.done);
    expect(await h.rawStore.getChatMessage(AMINA, null, MAIN_ROW)).toBeNull();
  });

  it('saves from its message of the main chat on the press', async () => {
    const h = await harness();
    storeWithout(h, 'sourceConversationId');
    h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${AMINA}:${MAIN_ROW}` }), text('Card posted.'));
    await ask(h, null, 'save that');
    const card = h.tg.cardsIn(AMINA).at(-1)!;
    await h.press(TG.amina, card, SAVE_FOR_EXECS_BUTTON);
    expect(h.tg.message(AMINA, card.messageId).text).toContain(saveStatus.exec);
    const facts = await h.rawStore.searchSavedFacts({ terms: ['ferry'], match: 'all', membersOnly: false, limit: 5 });
    expect(facts.map((fact) => fact.sourceMessageId)).toEqual([MAIN_ROW]);
  });
});

describe('the web chat as it is today', () => {
  let server: Started | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  async function start() {
    server = await startChatServer({ register });
    const { h, port } = server;
    await seed(h);
    const call = (action: string, body: object = {}) => post(port, action, { initData: signed(h, AMINA), ...body });
    return { h, call };
  }

  it('shows the main chat only, on opening and on catching up', async () => {
    const { h, call } = await start();
    const shown = async (body: object) => (JSON.parse((await call('history', body)).body) as { rows: { markdown: string }[] }).rows.map((row) => row.markdown);
    expect(await shown({})).toEqual(['ferry main question', 'ferry main answer']);
    const from = { at: new Date(h.now.value.getTime() - 60 * 60_000).toISOString(), id: MAIN_ROW };
    expect(await shown({ from })).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('keeps its mark, on opening and on checking for changes, when only a conversation changes', async () => {
    const { h, call } = await start();
    const marks = async () => [(JSON.parse((await call('history')).body) as { mark: string }).mark, (JSON.parse((await call('changes')).body) as { mark: string }).mark];
    const before = await marks();
    await put(h, TRIP, 930_000, 'a new trip row');
    expect(await marks()).toEqual(before);
    await put(h, null, 930_001, 'a new main row');
    const after = await marks();
    expect([after[0] === before[0], after[1] === before[1]]).toEqual([false, false]);
  });

  it('neither reacts to nor posts an answer of a conversation, and does both for one of the main chat', async () => {
    const { h, call } = await start();
    const both = async (id: number) => [(await call('react', { messageId: id, emoji: '❤️' })).status, (await call('post', { answerId: id, targetChatId: GROUP_ID })).status];
    expect(await both(TRIP_ROW + 1)).toEqual([403, 403]);
    expect(h.tg.textsTo(GROUP_ID)).toEqual([]);
    expect((await h.app.answerDeps.memory.dmHistory(AMINA, TRIP, 'exec')).map((row) => row.reaction ?? null)).toEqual([null, null]);
    expect(await both(MAIN_ROW + 1)).toEqual([200, 200]);
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['ferry main answer']);
  });
});
