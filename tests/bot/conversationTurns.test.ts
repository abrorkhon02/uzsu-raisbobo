import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { answerTurn } from '../../src/bot/answerTurn';
import { DO_IT_BUTTON, forgetStatus, SAVE_FOR_EXECS_BUTTON, saveStatus } from '../../src/copy';
import { OLDER_MESSAGES, RECENT_MESSAGES } from '../../src/memory/chatMemory';
import type { ConversationId } from '../../src/store/types';
import { FORGET_NOT_FOUND } from '../../src/tools/runner';
import { post, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

// What a whole turn, a card and the web chat reach of a person's separate conversations. The main chat is Telegram's
// private chat and today's web chat; a turn given a conversation reads and writes that conversation only.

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
const TRIP_ROW = 900_003;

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
  // The question has words enough for the automatic recall, and both tools read the history on top of it.
  const script = (h: Harness) =>
    h.model.script(tool('search_chat_memory', { query: 'ferry' }), tool('ask_chat_history', { question: 'which ferry?', range: 'deep' }), text('The noon ferry.'), text('Noon.'));

  it('in a turn of a conversation is that conversation, and nothing of the main chat', async () => {
    const h = await harness();
    script(h);
    await ask(h, TRIP, 'which ferry question did we settle?');
    expect(h.model.requests).toHaveLength(4);
    expect(given(h)).toEqual(['ferry trip question', 'ferry trip answer']);
  });

  it('in a Telegram turn is the main chat, and nothing of a conversation', async () => {
    const h = await harness();
    script(h);
    await h.send(privateText(TG.amina, 'which ferry question did we settle?'));
    expect(h.model.requests).toHaveLength(4);
    expect(given(h)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it.each([
    ['a conversation', TRIP, 'trip', 'main'],
    ['the main chat', null, 'main', 'trip'],
  ] as [string, ConversationId, string, string][])('in the summary of the older part and the recalled messages of %s is its own part only', async (_name, conversationId, own, other) => {
    const h = await harness();
    // Only the older rows carry the words looked for below, so they reach the model through the summary and the recall alone.
    for (let index = 0; index < RECENT_MESSAGES; index += 1) {
      await put(h, null, 910_000 + index, `filler ${index}`, 20);
      await put(h, TRIP, 920_000 + index, `filler ${index}`, 20);
    }
    expect(OLDER_MESSAGES).toBeGreaterThanOrEqual(2);
    h.model.script(text('A short brief.'), text('The noon ferry.'));
    await ask(h, conversationId, 'which ferry question did we settle?');
    expect(h.model.requests).toHaveLength(2);
    expect(given(h)).toEqual([`ferry ${own} question`, `ferry ${own} answer`]);
    expect(JSON.stringify(h.model.requests)).not.toContain(`ferry ${other}`);
  });
});

describe('the rows a turn stores', () => {
  it('are in the conversation the question was asked in, the reaction on the question too', async () => {
    const h = await harness();
    h.model.script(text('The noon ferry.'));
    const result = await ask(h, TRIP, 'when do we leave?');
    if (result.kind !== 'answered') throw new Error(result.kind);
    expect(await textsOf(h, TRIP)).toEqual(['ferry trip question', 'ferry trip answer', 'when do we leave?', 'The noon ferry.']);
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

  it('saves a fact from a message of the conversation it was asked in, on the press', async () => {
    const h = await harness();
    h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${AMINA}:${TRIP_ROW}` }), text('Card posted.'));
    await ask(h, TRIP, 'save that');
    await h.press(TG.amina, card(h), SAVE_FOR_EXECS_BUTTON);
    expect(h.tg.message(AMINA, card(h).messageId).text).toContain(saveStatus.exec);
    const facts = await h.rawStore.searchSavedFacts({ terms: ['ferry'], match: 'all', membersOnly: false, limit: 5 });
    expect(facts.map((fact) => [fact.text, fact.sourceMessageId])).toEqual([['The ferry leaves at noon.', TRIP_ROW]]);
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

  it('keeps its mark when only a conversation changes', async () => {
    const { h, call } = await start();
    const before = (await call('changes')).body;
    await put(h, TRIP, 930_000, 'a new trip row');
    expect((await call('changes')).body).toBe(before);
    await put(h, null, 930_001, 'a new main row');
    expect((await call('changes')).body).not.toBe(before);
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
