import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyedLock } from '../../src/keyedLock';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { startWebServer } from '../../src/web/server';
import { TOKEN, type Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, TG } from '../helpers/harness';
import { privateText } from '../helpers/telegram';
import { AMINA, answered, ask, BEK, BOAT, call, conversations, heard, MEMBER, OGG, open, outcome, page, PAGE_ID, raw, REFUSED, register, seed, slow, start, textsIn, TRIP, TRIP_ROW, uploaded } from '../helpers/webConversations';

// A question asked again after the server stopped while it was answered: the stored row is answered, and no other
// question of the same words is.

const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A new web server over the same store, which knows nothing of the turns, sends and files the one before it held. */
async function restarted(s: Started): Promise<Started> {
  const { h } = s;
  const now = (): Date => h.now.value;
  const answer = { ...h.app.answerDeps, lock: new KeyedLock(), botUsername: () => h.app.bot.botInfo.username };
  const server = await startWebServer({ port: 0, logger: h.logger, calendar: null, chat: { answer, delivery: h.app.delivery, botToken: TOKEN, now } });
  stops.push(server.close);
  return { ...s, port: server.port, close: server.close };
}

/** The server stops while the model works on what `send` asks; returns the one started after it, a minute later. */
async function killed(s: Started, send: () => Promise<unknown>): Promise<Started> {
  const asked = s.h.model.requests.length;
  s.h.model.script(() => new Promise<never>(() => undefined));
  const sent = send().catch(() => undefined);
  await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(asked + 1));
  await s.close();
  void sent;
  s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);
  return restarted(s);
}

const WORDS = 'when does the ferry leave again?';
const retry = (s: Started, body: object = {}, userId = AMINA) => ask(s, WORDS, { clientId: 'client-0002', ...body }, userId);

interface Shown {
  id: number;
  at: string;
  markdown: string;
}
const rowsOf = async (s: Started, body: object = {}): Promise<Shown[]> => (JSON.parse((await call(s, 'history', body)).body) as { rows: Shown[] }).rows;

/** Two invented pages anyone may name with "@". */
function pages(): KnowledgeIndex {
  const index = new KnowledgeIndex(['DE']);
  const listed = ['ferry-plan', 'crew-list'].map((id) => ({ id, title: id, workspace: 'DE' as const, url: `https://notion.example/${id}`, text: 'Some words', editedAt: new Date(0), syncedAt: new Date(0), publicUrl: null }));
  index.load(listed);
  index.applyListing('DE', listed);
  return index;
}
const FERRY_PLAN = { kind: 'page', id: 'ferry-plan' };
const CREW_LIST = { kind: 'page', id: 'crew-list' };
const NO_PAGE = { kind: 'page', id: 'no-such-page' };

describe('a question left without an answer by a server that stopped', () => {
  it.each([['the main chat', {}], ['a separate chat', { conversation: TRIP }]])('is stored once and answered when it is sent again in %s', async (_name, body) => {
    const s = await start();
    await seed(s.h);
    const next = await killed(s, () => ask(s, WORDS, body));
    const stood = (await rowsOf(next, body)).at(-1)!;
    expect(stood.markdown).toBe(WORDS);

    s.h.model.script(text('At noon.'));
    const reply = answered(await retry(next, body));

    expect(reply).toMatchObject({ question: { id: stood.id, at: stood.at }, answer: { markdown: 'At noon.' } });
    const rows = await rowsOf(next, body);
    expect(rows.slice(2).map((row) => row.markdown)).toEqual([WORDS, 'At noon.']);
    expect(rows[2]).toMatchObject({ id: stood.id, at: stood.at });
    // The model reads it as the question and not a second time as an earlier message.
    expect(JSON.stringify(s.h.model.requests.at(-1)).split(WORDS)).toHaveLength(2);
  });

  it('is taken over by one that names the same things, one of them left out both times', async () => {
    const s = await start({ knowledgeIndex: pages() });
    const mentions = [NO_PAGE, FERRY_PLAN];
    const next = await killed(s, () => ask(s, WORDS, { mentions }));
    const [stood] = await rowsOf(next);
    s.h.model.script(text('At noon.'));

    expect(answered(await retry(next, { mentions }))).toMatchObject({ question: { id: stood!.id, mentions: [{ id: 'ferry-plan' }] }, dropped: [0] });
    expect(await textsIn(next, null)).toEqual([WORDS, 'At noon.']);
  });

  it('is answered in the chat it started, which stays one', async () => {
    const s = await start();
    const next = await killed(s, () => ask(s, WORDS, { new: 'chat' }));
    s.h.model.script(text('At noon.'));

    const { conversation } = answered(await ask(next, WORDS, { new: 'chat' }));

    expect(await conversations(s.h)).toBe(1);
    expect(await textsIn(next, conversation!.id)).toEqual([WORDS, 'At noon.']);
  });

  it('is answered once and asked anew once when two devices send it again at the same time', async () => {
    const s = await start();
    await seed(s.h);
    const next = await killed(s, () => ask(s, WORDS, { conversation: TRIP }));
    const first = slow('At noon.');
    s.h.model.script(first.step, text('As I said, at noon.'));
    const asked = s.h.model.requests.length;

    const one = retry(next, { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(asked + 1));
    const two = retry(next, { conversation: TRIP, clientId: 'client-0003' });
    // By this answer the second send has read the tier and waits for the turn before it.
    await call(next, 'changes', { conversation: TRIP });
    s.h.now.value = new Date(s.h.now.value.getTime() + 1000);
    first.finish();
    const [a, b] = (await Promise.all([one, two])).map(answered);

    expect(a!.question.id).not.toBe(b!.question.id);
    expect((await textsIn(next, TRIP)).slice(2).sort()).toEqual([WORDS, WORDS, 'As I said, at noon.', 'At noon.'].sort());
  });

  it('stays when the person loses access while it is answered again', async () => {
    const s = await start();
    const next = await killed(s, () => ask(s, WORDS));
    s.h.model.script(() => {
      s.h.revoke(TG.amina);
      return text('never shown');
    });

    expect(outcome(await retry(next))).toEqual(REFUSED);

    const rows = await s.h.rawStore.chatContext({ chatId: AMINA, conversationId: null, threadId: null, since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    expect(rows.map((row) => row.text)).toEqual([WORDS]);
  });
});

describe('the same words are a question of their own', () => {
  it('once the first question has its answer', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'), text('Still at noon.'));
    const first = answered(await ask(s, WORDS, { conversation: TRIP }));
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);

    const second = answered(await retry(s, { conversation: TRIP }));

    expect(second.question.id).not.toBe(first.question.id);
    expect((await textsIn(s, TRIP)).slice(2)).toEqual([WORDS, 'At noon.', WORDS, 'Still at noon.']);
  });

  it('while the first question is still being answered', async () => {
    const s = await start();
    await seed(s.h);
    const first = slow('At noon.');
    s.h.model.script(first.step, text('Still at noon.'));
    const one = ask(s, WORDS, { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const two = retry(s, { conversation: TRIP });
    // By this answer the second send has read the tier and waits for the turn before it.
    await call(s, 'changes', { conversation: TRIP });
    expect(s.h.model.requests).toHaveLength(1);
    first.finish();

    const [a, b] = (await Promise.all([one, two])).map(answered);

    expect(a!.question.id).not.toBe(b!.question.id);
    expect(await rowsOf(s, { conversation: TRIP })).toHaveLength(6);
  });

  it('from another person', async () => {
    const s = await start();
    const next = await killed(s, () => ask(s, WORDS));
    s.h.model.script(text('At noon.'));

    answered(await retry(next, {}, BEK));

    expect(await textsIn(next, null, BEK)).toEqual([WORDS, 'At noon.']);
    expect(await textsIn(next, null, AMINA)).toEqual([WORDS]);
  });

  it.each([
    ['a separate chat', { conversation: TRIP }, {}],
    ['the main chat', {}, { conversation: TRIP }],
    ['another separate chat', { conversation: TRIP }, { conversation: BOAT }],
  ])('in another conversation than %s', async (_name, asked, again) => {
    const s = await start();
    await seed(s.h);
    const next = await killed(s, () => ask(s, WORDS, asked));
    s.h.model.script(text('At noon.'));

    answered(await retry(next, again));

    expect((await rowsOf(next, asked)).slice(2).map((row) => row.markdown)).toEqual([WORDS]);
    expect((await rowsOf(next, again)).slice(2).map((row) => row.markdown)).toEqual([WORDS, 'At noon.']);
  });

  it('when they quote another message, or none', async () => {
    const s = await start();
    await seed(s.h);
    const next = await killed(s, () => ask(s, WORDS, { conversation: TRIP, reply: { messageId: TRIP_ROW + 1, quote: 'ferry trip' } }));
    s.h.model.script(new Error('model down'), text('At noon.'));
    answered(await retry(next, { conversation: TRIP, reply: { messageId: TRIP_ROW + 1, quote: 'trip answer' } }));
    answered(await retry(next, { conversation: TRIP, clientId: 'client-0003' }));

    expect((await textsIn(next, TRIP)).filter((words) => words === WORDS)).toHaveLength(3);
  });

  it.each([
    ['another page', [CREW_LIST]],
    ['one page more', [FERRY_PLAN, CREW_LIST]],
    ['nothing', []],
  ])('when they name %s with "@"', async (_name, mentions) => {
    const s = await start({ knowledgeIndex: pages() });
    const next = await killed(s, () => ask(s, WORDS, { mentions: [FERRY_PLAN] }));
    s.h.model.script(text('At noon.'));

    answered(await retry(next, { mentions }));

    expect(await textsIn(next, null)).toEqual([WORDS, WORDS, 'At noon.']);
  });

  it('with a file, which may be another one under the same name', async () => {
    const s = await start();
    await seed(s.h);
    const file = await uploaded(s, 'plan of May', TRIP);
    const next = await killed(s, () => ask(s, WORDS, { conversation: TRIP, files: [file] }));
    const other = await uploaded(next, 'plan of June', TRIP);
    s.h.model.script(text('At noon.'));

    answered(await retry(next, { conversation: TRIP, files: [other] }));

    const rows = (await textsIn(next, TRIP)).slice(2);
    expect(rows).toHaveLength(3);
    expect([rows[0], rows[2]]).toEqual([rows[1], 'At noon.']);
  });

  it('when they are spoken', async () => {
    const s = await start(heard(WORDS));
    await seed(s.h);
    const speakTo = (to: Started, clientId: string) => raw(to, 'voice', { 'x-client-id': clientId, 'x-voice-type': 'audio/ogg', 'x-conversation': TRIP }, OGG);
    const spoken = (to: Started, clientId: string) => call(to, 'send', { voice: true, conversation: TRIP, clientId });
    expect((await speakTo(s, 'client-0001')).status).toBe(200);
    const next = await killed(s, () => spoken(s, 'client-0001'));
    expect((await speakTo(next, 'client-0002')).status).toBe(200);
    s.h.model.script(text('At noon.'));

    answered(await spoken(next, 'client-0002'));

    const rows = (await textsIn(next, TRIP)).slice(2);
    expect(rows).toHaveLength(3);
    expect([rows[0], rows[2]]).toEqual([rows[1], 'At noon.']);
  });

  it('after a question from Telegram, whose own turn may still answer it', async () => {
    const s = await start();
    const next = await killed(s, () => s.h.send(privateText(TG.amina, WORDS)));
    s.h.model.script(text('At noon.'));

    answered(await retry(next));

    expect(await textsIn(next, null)).toEqual([WORDS, WORDS, 'At noon.']);
  });

  it('after a question Rais answered with a reaction alone', async () => {
    const s = await start();
    const next = await killed(s, () => ask(s, WORDS));
    const [stood] = await rowsOf(next);
    await s.h.rawStore.setChatReaction(AMINA, null, stood!.id, '👍');
    s.h.model.script(text('At noon.'));

    answered(await retry(next));

    expect(await textsIn(next, null)).toEqual([WORDS, WORDS, 'At noon.']);
  });

  it('in a separate chat whose question was answered with a card in the main chat', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.recordChatMessage({ chatId: GROUP_ID, conversationId: null, threadId: null, messageId: 77, senderId: BEK, senderName: 'Bek', chatTitle: 'Team', date: s.h.now.value, text: 'The ferry leaves at noon.' });
    s.h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${GROUP_ID}:77` }), text('The card is in Telegram.'), text('There is a card already.'));
    expect(answered(await ask(s, 'save that', { conversation: TRIP }))).toMatchObject({ answer: null, notice: 'card_in_chat' });
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);

    answered(await ask(s, 'save that', { conversation: TRIP, clientId: 'client-0002' }));

    expect((await textsIn(s, TRIP)).slice(2)).toEqual(['save that', 'save that', 'There is a card already.']);
  });
});

describe('the history before a place still to come', () => {
  it('is the newest rows, for the largest id a page can name', async () => {
    const s = await start();
    await seed(s.h);
    const before = { at: new Date(s.h.now.value.getTime() + 24 * 60 * 60_000).toISOString(), id: Number.MAX_SAFE_INTEGER };
    expect((await rowsOf(s, { conversation: TRIP, before })).map((row) => row.markdown)).toEqual(['ferry trip question', 'ferry trip answer']);
  });
});

describe('an open answer page', () => {
  const holder = async (s: Started, userId = AMINA, pageId = PAGE_ID) => {
    const res = await open(s, pageId, userId);
    expect(res.status).toBe(200);
    return (JSON.parse(res.body) as { conversation?: string }).conversation;
  };
  const start_ = () => start({ pages: true, register });
  const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  /** Stores the page as the answer to a question of this person in this conversation. */
  const answerIn = async (s: Started, conversationId: string | null, userId = AMINA): Promise<void> => {
    const row = { chatId: userId, conversationId, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.createAnswerPage(page(s.h, { ...(conversationId === null ? {} : { conversationId }), askerId: userId, chatId: userId }));
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 910_001, senderId: userId, senderName: 'Someone', text: 'Who runs the lighthouse?' });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 910_002, senderId: null, senderName: 'RaisBobo', text: 'Two keepers.', answer: { replyTo: 910_001, askerId: userId, tier: 'exec', rank: 'exec', card: false, pageId: PAGE_ID } });
  };

  it('names the separate chat its answer is in', async () => {
    const s = await start_();
    await seed(s.h);
    await answerIn(s, TRIP);
    expect(await holder(s)).toBe(TRIP);
  });

  it('names the chat above the thread its answer is in', async () => {
    const s = await start_();
    await seed(s.h);
    await s.h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'thread', title: 'Keepers', originPageId: null, originMessageId: TRIP_ROW + 1, parentConversationId: TRIP, createdAt: s.h.now.value });
    await answerIn(s, THREAD);
    expect(await holder(s)).toBe(TRIP);
  });

  /** The page is the answer in a thread of TRIP; the reader follows up on it with the chat the page names. */
  const followed = async (s: Started) => {
    await seed(s.h);
    await s.h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'thread', title: 'Keepers', originPageId: null, originMessageId: TRIP_ROW + 1, parentConversationId: TRIP, createdAt: s.h.now.value });
    await answerIn(s, THREAD);
    const conversation = await holder(s);
    return () => ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID, conversation });
  };

  it('of a thread starts its own thread in the chat it names', async () => {
    const s = await start_();
    const send = await followed(s);
    s.h.model.script(text('Nilufar.'));

    const { answer, conversation: made } = answered(await send());

    expect([answer?.markdown, made?.kind]).toEqual(['Nilufar.', 'thread']);
    expect(await s.h.rawStore.getConversation(AMINA, made!.id)).toMatchObject({ originPageId: PAGE_ID, parentConversationId: TRIP });
    expect(await textsIn(s, made!.id)).toEqual(['who at night?', 'Nilufar.']);
  });

  it('of a thread deleted since starts none', async () => {
    const s = await start_();
    const send = await followed(s);
    s.h.model.script(text('never asked'));
    expect((await call(s, 'delete', { conversation: THREAD })).status).toBe(200);

    expect(outcome(await send())).toEqual(REFUSED);

    expect(s.h.model.requests).toEqual([]);
  });

  it('names none for an answer of the main chat', async () => {
    const s = await start_();
    await seed(s.h);
    await answerIn(s, null);
    expect(await holder(s)).toBeUndefined();
  });
});

describe('the chat of an answer page', () => {
  it('is told to the person of that chat alone, and to nobody once it is deleted', async () => {
    const s = await start();
    await seed(s.h);
    const row = { chatId: AMINA, conversationId: TRIP, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.createAnswerPage(page(s.h, { conversationId: TRIP }));
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 910_002, senderId: null, senderName: 'RaisBobo', text: 'Two keepers.', answer: { replyTo: TRIP_ROW, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, pageId: PAGE_ID } });
    const told = () => Promise.all([AMINA, BEK, MEMBER].map((id) => s.h.rawStore.answerPageChat(id, PAGE_ID)));
    expect(await told()).toEqual([TRIP, null, null]);

    expect((await call(s, 'delete', { conversation: TRIP })).status).toBe(200);

    expect(await told()).toEqual([null, null, null]);
  });
});

describe('the send that started a thread, repeated after a restart', () => {
  it('comes back to that thread, also while the person has a newer one of the page', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    const first = { new: 'thread', pageId: PAGE_ID };
    s.h.model.script(text('At noon.'), text('At noon again.'));
    const { conversation: own } = answered(await ask(s, WORDS, first));
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);
    await s.h.rawStore.createConversation({ id: BOAT, userId: AMINA, kind: 'thread', title: 'Newer', originPageId: PAGE_ID, originMessageId: null, parentConversationId: null, createdAt: s.h.now.value });
    await s.close();
    const next = await restarted(s);

    const { conversation } = answered(await ask(next, WORDS, first));

    expect(conversation).toEqual({ id: own!.id, kind: 'thread', title: 'Who runs the lighthouse?' });
    expect(await conversations(s.h)).toBe(2);
    expect(await textsIn(next, BOAT)).toEqual([]);
    expect((await textsIn(next, own!.id)).slice(-2)).toEqual([WORDS, 'At noon again.']);
  });

  it('is refused once that thread is deleted, and does not go into the newer thread of the page', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    const first = { new: 'thread', pageId: PAGE_ID };
    s.h.model.script(text('At noon.'), text('Otabek.'), text('never asked'));
    const { conversation: gone } = answered(await ask(s, WORDS, first));
    expect((await call(s, 'delete', { conversation: gone!.id })).status).toBe(200);
    const { conversation: newer } = answered(await ask(s, 'and by day?', { ...first, clientId: 'client-0003' }));
    await s.close();
    const next = await restarted(s);

    expect(outcome(await ask(next, WORDS, first))).toEqual(REFUSED);

    expect(await textsIn(next, newer!.id)).toEqual(['and by day?', 'Otabek.']);
    expect(s.h.model.requests).toHaveLength(2);
  });
});
