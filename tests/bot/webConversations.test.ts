import { describe, expect, it, vi } from 'vitest';
import type { AnswerPage } from '../../src/store/types';
import { FOLLOW_UP_TOOLS } from '../../src/tools/definitions';
import type { Raw } from '../helpers/answerPageWeb';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { privateText } from '../helpers/telegram';
import { MEMBERS, AMINA, BEK, MEMBER, TRIP, BOAT, BEKS, GONE, UNKNOWN, PAGE_ID, DAY, MAIN_ROW, TRIP_ROW, BOAT_ROW, REFUSED, REMOVED, BUSY, CROWDED, failLookups, register, start, outcome, call, ask, type Answered, answered, started, textsIn, raw, uploaded, speak, heard, exchange, seed, remove, chat, conversations, conversation, page, given, slow, open, long } from '../helpers/webConversations';

// The separate conversations of the web chat, over its HTTP routes: which one a call reaches, how one is started, what a
// thread reads, and two of them at once.

describe('the conversation a call names', () => {
  /** Every call that takes one, each valid for TRIP. */
  const calls: [string, (server: Started, conversation: unknown) => Promise<Raw>][] = [
    ['send', (s, conversation) => ask(s, 'when do we leave?', { conversation })],
    ['history', (s, conversation) => call(s, 'history', { conversation })],
    ['changes', (s, conversation) => call(s, 'changes', { conversation })],
    ['react', (s, conversation) => call(s, 'react', { conversation, messageId: TRIP_ROW + 1, emoji: '👍' })],
    ['post', (s, conversation) => call(s, 'post', { conversation, answerId: TRIP_ROW + 1, targetChatId: GROUP_ID })],
    ['unload', (s, conversation) => call(s, 'unload', { conversation })],
    ['upload', (s, conversation) => raw(s, 'upload', { 'x-file-id': '00000000-0000-4000-8000-00000000abcd', 'x-file-name': 'plan.txt', 'x-conversation': String(conversation) }, Buffer.from('plan'))],
    ['voice', (s, conversation) => speak(s, { 'x-conversation': String(conversation) })],
    ['the start of a thread from an answer in it', (s, conversation) => ask(s, 'and back?', { new: 'thread', conversation, messageId: TRIP_ROW + 1 })],
  ];

  it.each(calls)('is refused alike in %s when it is malformed, unknown, deleted or another person’s, and taken when it is the person’s own', async (_name, run) => {
    const s = await start(heard('when do we leave?'));
    await seed(s.h);
    for (const id of ['trip', TRIP.slice(1), `${TRIP}'`, UNKNOWN, GONE, BEKS]) expect(outcome(await run(s, id))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
    s.h.model.script(text('At noon.'));
    expect((await run(s, TRIP)).status).toBe(200);
  });

  it.each([['a number', 7], ['null', null], ['an object', { id: TRIP }]])('is refused in a body as %s', async (_name, conversation) => {
    const s = await start();
    await seed(s.h);
    expect(outcome(await call(s, 'history', { conversation }))).toEqual(REFUSED);
  });

  it('is the one whose history comes back, and the main chat without one', async () => {
    const s = await start();
    await seed(s.h);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('is named with its history, and the main chat’s history names none', async () => {
    const s = await start();
    await seed(s.h);
    expect(JSON.parse((await call(s, 'history', { conversation: TRIP })).body)).toMatchObject({ conversation: { id: TRIP, kind: 'chat', title: 'Harbour trip' } });
    expect(JSON.parse((await call(s, 'history', {})).body)).not.toHaveProperty('conversation');
  });

  it('is the one a question is read and stored in', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const body = answered(await ask(s, 'which ferry, again?', { conversation: TRIP }));
    expect(body).not.toHaveProperty('conversation');
    expect(given(s.h.model.requests)).toEqual(['ferry trip question', 'ferry trip answer']);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer', 'which ferry, again?', 'At noon.']);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('is the only one whose answers a reaction or a post reaches', async () => {
    const s = await start();
    await seed(s.h);
    const react = (body: object) => call(s, 'react', { emoji: '👍', ...body });
    const share = (body: object) => call(s, 'post', { targetChatId: GROUP_ID, ...body });
    expect(outcome(await react({ conversation: BOAT, messageId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await react({ messageId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await share({ conversation: BOAT, answerId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await share({ answerId: TRIP_ROW + 1 }))).toEqual(REFUSED);
    expect(outcome(await react({ conversation: TRIP, messageId: TRIP_ROW + 1 }))).toEqual([200, { messageId: TRIP_ROW + 1, reaction: '👍' }]);
    expect((await share({ conversation: TRIP, answerId: TRIP_ROW + 1 })).status).toBe(200);
  });

  it('keeps the quote of a reply in it', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'which one?', { conversation: TRIP, reply: { messageId: TRIP_ROW + 1, quote: 'ferry trip answer' } }));
    const rows = (await call(s, 'history', { conversation: TRIP })).body;
    expect((JSON.parse(rows) as { rows: { reply?: unknown }[] }).rows[2]!.reply).toEqual({ messageId: TRIP_ROW + 1, quote: 'ferry trip answer' });
  });

  it('is the one whose mark changes with a new message', async () => {
    const s = await start();
    await seed(s.h);
    const marks = async () => Promise.all([{ conversation: TRIP }, { conversation: BOAT }, {}].map(async (body) => (JSON.parse((await call(s, 'changes', body)).body) as { mark: string }).mark));
    const [trip, boat, main] = await marks();
    s.h.model.script(text('At noon.'));
    answered(await ask(s, 'when?', { conversation: TRIP }));
    const now = await marks();
    expect([now[0] === trip, now[1] === boat, now[2] === main]).toEqual([false, true, true]);
  });

  it('is dated by its newest message and seen up to it once its newest history is read', async () => {
    const s = await start();
    await seed(s.h);
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);
    const asked = s.h.now.value;
    s.h.model.script(() => {
      s.h.now.value = new Date(asked.getTime() + 5_000);
      return text('At noon.');
    });
    answered(await ask(s, 'when?', { conversation: TRIP }));
    const answeredAt = new Date(asked.getTime() + 5_000);
    expect(await conversation(s.h, TRIP)).toMatchObject({ lastMessageAt: answeredAt, seenAt: null });
    await call(s, 'history', { conversation: TRIP });
    expect((await conversation(s.h, TRIP)).seenAt).toEqual(answeredAt);
    const newer = new Date(answeredAt.getTime() + 60_000);
    await s.h.rawStore.touchConversation(AMINA, TRIP, newer);
    await call(s, 'history', { conversation: TRIP, before: { at: newer.toISOString(), id: 0 } });
    expect((await conversation(s.h, TRIP)).seenAt).toEqual(answeredAt);
    await call(s, 'history', { conversation: TRIP });
    expect((await conversation(s.h, TRIP)).seenAt).toEqual(newer);
    expect((await conversation(s.h, BOAT)).seenAt).toBeNull();
  });

  it('keeps an answer new that is being stored while its history is read', async () => {
    const s = await start();
    await seed(s.h);
    const asked = s.h.now.value;
    const answeredAt = new Date(asked.getTime() + 5_000);
    s.h.model.script(() => {
      s.h.now.value = answeredAt;
      return text('At noon.');
    });
    let shown: string[] = [];
    let seenAt: Date | null = null;
    // The first row is the question's, the second the answer's.
    s.h.onStore('recordChatMessage', async (n) => {
      if (n !== 2) return;
      shown = await textsIn(s, TRIP);
      ({ seenAt } = await conversation(s.h, TRIP));
    });
    answered(await ask(s, 'when?', { conversation: TRIP }));
    expect(shown).toEqual(['ferry trip question', 'ferry trip answer', 'when?']);
    expect(seenAt).toEqual(asked);
    expect((await conversation(s.h, TRIP)).lastMessageAt).toEqual(answeredAt);
  });

  it('shows its history when it cannot be marked as seen', async () => {
    const s = await start();
    await seed(s.h);
    s.h.failStore('seeConversation');
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer']);
  });
});

describe('a new chat', () => {
  it('starts with its first question and is read apart from the main chat', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('Two events, then.'), text('The second in the hall.'));
    const { id, ...named } = await started(s, 'which ferry then?', { new: 'chat' });
    expect(named).toEqual({ kind: 'chat', title: 'which ferry then?' });
    answered(await ask(s, 'and the second?', { conversation: id, clientId: 'client-0002' }));
    expect(given(s.h.model.requests)).toEqual([]);
    expect(JSON.stringify(s.h.model.requests[1])).toContain('Two events, then.');
    expect(await textsIn(s, id)).toEqual(['which ferry then?', 'Two events, then.', 'and the second?', 'The second in the hall.']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('is not reached by another person', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'));
    const { id } = await started(s, 'plan January', { new: 'chat' });
    expect(outcome(await call(s, 'history', { conversation: id }, BEK))).toEqual(REFUSED);
  });

  it('offers the tools of the main chat', async () => {
    const s = await start();
    s.h.model.script(text('In the main chat.'), text('In a new one.'));
    answered(await ask(s, 'plan January', { clientId: 'client-0002' }));
    await started(s, 'plan January', { new: 'chat' });
    const [main, own] = s.h.model.requests.map((request) => request.tools?.map((offered) => ('name' in offered ? offered.name : '')));
    expect(main!.length).toBeGreaterThan(FOLLOW_UP_TOOLS.size);
    expect(own).toEqual(main);
  });

  it.each([
    ['cut at the last whole word within 60 characters', 'Please help me plan the two January events in the harbour hall with music', 'Please help me plan the two January events in the harbour'],
    ['whole at 60 characters', `${'a'.repeat(29)} ${'b'.repeat(30)}`, `${'a'.repeat(29)} ${'b'.repeat(30)}`],
    ['cut before the word that ends at 61', `${'a'.repeat(29)} ${'b'.repeat(31)}`, 'a'.repeat(29)],
    ['cut inside a first word that is longer', 'x'.repeat(70), 'x'.repeat(60)],
    ['on one line', 'Plan\n\n  the   party', 'Plan the party'],
  ])('is titled with the first words of its question, %s', async (_name, question, title) => {
    const s = await start();
    s.h.model.script(text('Fine.'));
    expect((await started(s, question, { new: 'chat' })).title).toBe(title);
  });

  it('keeps its own first question as the title when it is a separate chat', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    expect((await started(s, 'when is the harbour fair?', { new: 'chat' })).title).toBe('when is the harbour fair?');
  });

  it('from a file alone has a fixed title', async () => {
    const s = await start();
    s.h.model.script(text('A plan.'));
    const fileId = await uploaded(s, 'secret plan');
    expect((await started(s, '', { new: 'chat', files: [fileId] })).title).toBe('Question about a file');
  });

  it('from a recording is titled with what was heard', async () => {
    const s = await start(heard('where is the ladder?'));
    expect((await speak(s)).status).toBe(200);
    s.h.model.script(text('In the shed.'));
    const { conversation: made } = answered(await call(s, 'send', { new: 'chat', voice: true, clientId: 'client-0001' }));
    expect(made?.title).toBe('where is the ladder?');
  });

  it('never has its title or text in a log line', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'));
    await started(s, 'marzipan budget', { new: 'chat' });
    s.h.failStore('createConversation');
    expect((await ask(s, 'marzipan budget', { new: 'chat', clientId: 'client-0002' })).status).toBe(500);
    expect(s.h.logs.join('')).toContain('chat_request');
    expect(s.h.logs.join('')).not.toContain('marzipan');
  });

  it.each([
    ['a conversation', { conversation: TRIP }],
    ['a page', { pageId: PAGE_ID }],
    ['a message', { messageId: TRIP_ROW + 1 }],
  ])('cannot name %s it starts from', async (_name, body) => {
    const s = await start();
    await seed(s.h);
    expect((await ask(s, 'plan January', { new: 'chat', ...body })).status).toBe(400);
  });

  describe('is not there after a send that', () => {
    it('is over the daily limit', async () => {
      const s = await start();
      s.h.model.script(text('One.'), text('Two.'));
      answered(await ask(s, 'one', {}, MEMBER));
      answered(await ask(s, 'two', { clientId: 'client-0002' }, MEMBER));
      expect(outcome(await ask(s, 'three', { new: 'chat', clientId: 'client-0003' }, MEMBER))).toEqual([200, { answer: null, notice: 'limit' }]);
      expect(await conversations(s.h)).toBe(0);
    });

    it('waits for the details form', async () => {
      const s = await start({ pages: true, newcomers: true });
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(409);
      expect(await conversations(s.h)).toBe(0);
    });

    it('lost its access while the model worked', async () => {
      const s = await start();
      s.h.model.script(() => {
        s.h.revoke(TG.amina);
        return text('never shown');
      });
      expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
      expect(await conversations(s.h)).toBe(0);
    });

    it('failed after its question was stored', async () => {
      const s = await start();
      const failsAfterTheModel = () => {
        // The bot's name is read while the answer is made ready to be stored.
        vi.spyOn(s.h.app.bot, 'botInfo', 'get').mockImplementationOnce(() => {
          throw new Error('store unavailable');
        });
        return text('Two events, then.');
      };
      s.h.model.script(failsAfterTheModel);
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(500);
      expect(s.h.model.requests).toHaveLength(1);
      expect(await conversations(s.h)).toBe(0);
    });

    it('failed, and is still being answered until it is taken back', async () => {
      const s = await start();
      const failsAfterTheModel = () => {
        // The bot's name is read while the answer is made ready to be stored.
        vi.spyOn(s.h.app.bot, 'botInfo', 'get').mockImplementationOnce(() => {
          throw new Error('store unavailable');
        });
        return text('Two events, then.');
      };
      s.h.model.script(failsAfterTheModel);
      let state: unknown;
      s.h.onStore('discardEmptyConversation', async () => {
        const [left] = await s.h.rawStore.listConversations(AMINA, 10);
        state = JSON.parse((await call(s, 'changes', { conversation: left!.id })).body);
      });
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(500);
      expect(state).toMatchObject({ answering: true });
      expect(await conversations(s.h)).toBe(0);
    });

    it('could not store its question', async () => {
      const s = await start();
      s.h.failStore('createConversation');
      expect((await ask(s, 'plan January', { new: 'chat' })).status).toBe(500);
      expect(s.h.model.requests).toEqual([]);
      expect(await conversations(s.h)).toBe(0);
    });
  });
});

describe('the same client id again', () => {
  it('returns the conversation it started, without asking again', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'));
    const first = await ask(s, 'plan January', { new: 'chat' });
    const again = await ask(s, 'plan January', { new: 'chat' });
    expect(answered(again)).toEqual(answered(first));
    expect(s.h.model.requests).toHaveLength(1);
    expect(await conversations(s.h)).toBe(1);
  });

  it('starts one conversation when two first sends race', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('A second answer.'));
    const [one, two] = (await Promise.all([ask(s, 'plan January', { new: 'chat' }), ask(s, 'plan January', { new: 'chat' })])).map(answered);
    expect(one!.conversation!.id).toBe(two!.conversation!.id);
    expect(s.h.model.requests).toHaveLength(1);
    expect(await conversations(s.h)).toBe(1);
  });

  it('starts one thread when two first sends race', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('A second answer.'));
    const [one, two] = (await Promise.all([1, 2].map(() => ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID })))).map(answered);
    expect(one!.conversation!.id).toBe(two!.conversation!.id);
    expect(s.h.model.requests).toHaveLength(1);
    expect(await conversations(s.h)).toBe(1);
  });

  it('comes back to the conversation it started when the first result is no longer held', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('As I said.'));
    const first = await started(s, 'plan January', { new: 'chat' });
    s.h.now.value = new Date(s.h.now.value.getTime() + 11 * 60_000);
    expect(await started(s, 'plan January', { new: 'chat' })).toEqual(first);
    expect(await conversations(s.h)).toBe(1);
  });

  it.each([
    ['its first result is still held', 0],
    ['its first result is no longer held', 11],
  ])('is refused once the conversation it started is deleted, while %s', async (_name, minutes) => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('never asked'));
    const { id } = await started(s, 'plan January', { new: 'chat' });
    await remove(s.h, id);
    s.h.now.value = new Date(s.h.now.value.getTime() + minutes * 60_000);
    expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it.each([
    ['page', (s: Started) => s.h.rawStore.deleteAnswerPage(PAGE_ID)],
    ['conversation', (s: Started, id: string) => call(s, 'delete', { conversation: id })],
  ] as [string, (s: Started, id: string) => Promise<unknown>][])('asks no model for a thread whose %s was deleted, once its first result is no longer held', async (_name, take) => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('never asked'));
    const { id } = await started(s, 'who at night?', { new: 'thread', pageId: PAGE_ID });
    s.h.now.value = new Date(s.h.now.value.getTime() + 11 * 60_000);
    await take(s, id);
    expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('gives another person a conversation of their own', async () => {
    const s = await start();
    s.h.model.script(text('Two events, then.'), text('Three.'));
    const amina = await started(s, 'plan January', { new: 'chat' });
    const bek = await started(s, 'plan January', { new: 'chat' }, BEK);
    expect(bek.id).not.toBe(amina.id);
    expect(await textsIn(s, bek.id, BEK)).toEqual(['plan January', 'Three.']);
  });

  it.each([
    ['the main chat', {}],
    ['another conversation', { conversation: BOAT }],
    ['a new chat', { new: 'chat' }],
    ['a new thread', { new: 'thread', messageId: MAIN_ROW + 1 }],
  ])('is refused in %s after it was sent in one conversation', async (_name, body) => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'), text('never asked'));
    answered(await ask(s, 'when?', { conversation: TRIP }));
    expect(outcome(await ask(s, 'when?', body))).toEqual([400, { state: 'bad_request' }]);
    expect(s.h.model.requests).toHaveLength(1);
    expect(await textsIn(s, BOAT)).toEqual(['ferry boat question', 'ferry boat answer']);
  });
});

describe('two questions of one person at once', () => {
  it('run side by side in two conversations, each on its own rows', async () => {
    const s = await start();
    await seed(s.h);
    const trip = slow('By ferry.');
    const boat = slow('By boat.');
    // The two model calls may come in either order: each answers for the conversation it was given.
    s.h.model.repeat((request) => (given(request).includes('ferry trip answer') ? trip.step() : boat.step()));
    const sends = [ask(s, 'how do we travel there then?', { conversation: TRIP }), ask(s, 'what does it cost us then?', { conversation: BOAT, clientId: 'client-0002' })];
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(2));
    expect(s.h.model.requests.map(given).sort()).toEqual([
      ['ferry boat question', 'ferry boat answer'],
      ['ferry trip question', 'ferry trip answer'],
    ]);
    boat.finish();
    trip.finish();
    expect((await Promise.all(sends)).map((res) => answered(res).answer?.markdown)).toEqual(['By ferry.', 'By boat.']);
    expect((await textsIn(s, TRIP)).slice(2)).toEqual(['how do we travel there then?', 'By ferry.']);
    expect((await textsIn(s, BOAT)).slice(2)).toEqual(['what does it cost us then?', 'By boat.']);
  });

  it('show as running only in the conversation they were asked in', async () => {
    const s = await start();
    await seed(s.h);
    const trip = slow('By ferry.');
    s.h.model.script(trip.step);
    const running = async () =>
      Promise.all([{ conversation: TRIP }, { conversation: BOAT }, {}].map(async (body) => (JSON.parse((await call(s, 'changes', body)).body) as { answering?: true }).answering ?? false));
    const sent = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    expect(await running()).toEqual([true, false, false]);
    trip.finish();
    await sent;
    expect(await running()).toEqual([false, false, false]);
  });

  it('names a chat still without an id to the check as soon as its question is stored', async () => {
    const s = await start();
    const first = slow('By ferry.');
    s.h.model.script(first.step);
    const sent = ask(s, 'how do we travel?', { new: 'chat', clientId: 'client-new-chat' });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const { conversation } = JSON.parse((await call(s, 'changes', { clientId: 'client-new-chat' })).body) as { conversation?: { id: string; title: string } };
    first.finish();
    expect(conversation).toMatchObject({ id: answered(await sent).conversation!.id, title: 'how do we travel?' });
  });

  it('wait for each other in one conversation', async () => {
    const s = await start();
    await seed(s.h);
    const first = slow('By ferry.');
    s.h.model.script(first.step, text('At noon.'));
    const one = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const two = ask(s, 'when?', { conversation: TRIP, clientId: 'client-0002' });
    // The second question finds the lock taken: its turn has read the tier and waits.
    await call(s, 'changes', { conversation: TRIP });
    first.finish();
    await Promise.all([one, two]);
    expect(JSON.stringify(s.h.model.requests[1])).toContain('By ferry.');
  });

  it('leave Telegram free to answer while a conversation is busy', async () => {
    const s = await start();
    await seed(s.h);
    const trip = slow('By ferry.');
    s.h.model.repeat((request) => (given(request).includes('ferry trip answer') ? trip.step() : text('In the main chat.')));
    const sent = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    await s.h.send(privateText(TG.amina, 'and here?'));
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer', 'and here?', 'In the main chat.']);
    trip.finish();
    await sent;
  });

  describe('are at most three', () => {
    const four = { ...register, members: { dailyRequests: 4, maxAnswerTokens: 400 } };
    /** Three questions of a member being answered: one in the main chat, two in chats of their own. */
    async function three(s: Started): Promise<{ sent: Promise<Raw>[]; finish: () => void }> {
      const { step, finish } = slow('Fine.');
      s.h.model.script(step, step, step, text('Fourth.'), text('Fifth.'));
      const sent = [{}, { new: 'chat' }, { new: 'chat' }].map((body, index) => ask(s, `question ${index}`, { ...body, clientId: `running-${index}` }, MEMBER));
      await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(3));
      return { sent, finish };
    }

    it('and a fourth is busy, takes no request slot and is answered once one has ended', async () => {
      const s = await start({ register: four });
      const { sent, finish } = await three(s);
      const fourth = (): Promise<Raw> => ask(s, 'and this?', { new: 'chat', clientId: 'client-0004' }, MEMBER);
      expect(outcome(await fourth())).toEqual(CROWDED);
      expect(s.h.model.requests).toHaveLength(3);
      expect(await conversations(s.h)).toBe(2);
      finish();
      (await Promise.all(sent)).map(answered);
      expect(answered(await fourth()).answer?.markdown).toBe('Fourth.');
      expect(answered(await ask(s, 'one more?', { new: 'chat', clientId: 'client-0005' }, MEMBER)).notice).toBe('limit');
    });

    it('and one more in a conversation that is busy waits there', async () => {
      const s = await start({ register: four });
      const { sent, finish } = await three(s);
      const waits = ask(s, 'and this?', { clientId: 'client-0004' }, MEMBER);
      // Sent after it and refused: the one before has passed the same check while all three were still running.
      expect(outcome(await ask(s, 'and that?', { new: 'chat', clientId: 'client-0005' }, MEMBER))).toEqual(CROWDED);
      finish();
      await Promise.all(sent);
      expect(answered(await waits).answer?.markdown).toBe('Fourth.');
    });

    it('and none of another person is held up by them', async () => {
      const s = await start({ register: four });
      const { sent, finish } = await three(s);
      expect(answered(await ask(s, 'and this?', { new: 'chat' })).answer?.markdown).toBe('Fourth.');
      finish();
      await Promise.all(sent);
    });

    it('and a recording for a fourth is busy before it is heard', async () => {
      const transcribe = vi.fn(heard('and this?').transcribe);
      const s = await start({ transcribe });
      await seed(s.h);
      const { step, finish } = slow('Fine.');
      s.h.model.script(step, step, step);
      const sent = [{ conversation: BOAT }, { new: 'chat' }, { new: 'chat' }].map((body, index) => ask(s, `question ${index}`, { ...body, clientId: `running-${index}` }));
      await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(3));
      expect(outcome(await speak(s, { 'x-conversation': TRIP }))).toEqual(CROWDED);
      expect(transcribe).not.toHaveBeenCalled();
      finish();
      await Promise.all(sent);
    });

    it('with one from Telegram counted as the main chat', async () => {
      const s = await start();
      await seed(s.h);
      const { step, finish } = slow('Fine.');
      s.h.model.script(step, step, step, text('never asked'));
      const telegram = s.h.send(privateText(TG.amina, 'and here?'));
      const sent = [TRIP, BOAT].map((id) => ask(s, 'how?', { conversation: id, clientId: `running-${id.slice(0, 4)}` }));
      await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(3));
      expect(outcome(await ask(s, 'and this?', { new: 'chat' }))).toEqual(CROWDED);
      finish();
      await Promise.all([telegram, ...sent]);
    });
  });

  it('count together against the daily limit', async () => {
    const s = await start();
    s.h.model.repeat(text('Fine.'));
    const results = await Promise.all(['client-0001', 'client-0002', 'client-0003'].map((clientId) => ask(s, 'how?', { new: 'chat', clientId }, MEMBER)));
    expect(results.map((res) => (JSON.parse(res.body) as Answered).notice ?? 'answered').sort()).toEqual(['answered', 'answered', 'limit']);
    expect(await conversations(s.h)).toBe(2);
  });
});

describe('a thread from a full answer', () => {
  const UNDER_BOAT = '55555555-5555-4555-8555-555555555555';
  const thread = (s: Started, question = 'who at night?', body: object = {}) => started(s, question, { new: 'thread', pageId: PAGE_ID, ...body });

  it('is titled with the question of its page, cut as a chat title is, and keeps it when its first question goes', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h, { question: 'Please tell me who runs the lighthouse on the north pier during the winter months' }));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const { conversation: made, question } = answered(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }));
    expect(made?.title).toBe('Please tell me who runs the lighthouse on the north pier');
    answered(await ask(s, 'and by day?', { conversation: made!.id, clientId: 'client-0002' }));
    expect((await call(s, 'remove', { conversation: made!.id, message: question.id })).status).toBe(200);
    expect((await conversation(s.h, made!.id)).title).toBe('Please tell me who runs the lighthouse on the north pier');
  });

  it.each([
    ['in the main chat', null, {}],
    ['in another chat', BOAT, {}],
    ['in a thread of another chat', UNDER_BOAT, {}],
    ['in a group', null, { chatId: MEMBERS, askerId: BEK, posted: true }],
  ] as [string, string | null, Partial<AnswerPage>][])('is refused in a chat that names a page made %s, before the model is asked and a request is taken', async (_name, madeIn, over) => {
    const s = await start();
    await chat(s.h, TRIP, MEMBER, 'Harbour trip');
    await chat(s.h, BOAT, MEMBER, 'Boat hire');
    await exchange(s.h, BOAT, BOAT_ROW, 'ferry boat', MEMBER, { rank: 'member' });
    await s.h.rawStore.createConversation({ id: UNDER_BOAT, userId: MEMBER, kind: 'thread', title: 'Keepers', originPageId: null, originMessageId: BOAT_ROW + 1, parentConversationId: BOAT, createdAt: s.h.now.value });
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: MEMBER, askerId: MEMBER, requiredTier: 'member', ...(madeIn === null ? {} : { conversationId: madeIn }), ...over }));
    if (over.chatId === undefined) await exchange(s.h, madeIn, 900_011, 'keeper', MEMBER, { rank: 'member', pageId: PAGE_ID });
    s.h.model.repeat(text('Nilufar.'));
    const naming = (conversation: string, clientId: string) => ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID, conversation, clientId }, MEMBER);

    expect([outcome(await naming(TRIP, 'client-0001')), outcome(await naming(TRIP, 'client-0002'))]).toEqual([REFUSED, REFUSED]);

    expect([s.h.model.requests.length, await conversations(s.h)]).toEqual([0, 3]);
    // The same page without a chat named is answered, with the first of the two requests of the day.
    expect(answered(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID, clientId: 'client-0003' }, MEMBER)).answer?.markdown).toBe('Nilufar.');
    expect(answered(await ask(s, 'and by day?', { clientId: 'client-0004' }, MEMBER)).answer?.markdown).toBe('Nilufar.');
    expect(answered(await ask(s, 'and at noon?', { clientId: 'client-0005' }, MEMBER)).notice).toBe('limit');
  });

  it('from a short answer is titled with the question that answer replied to', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('Nilufar.'));
    const { title } = await started(s, 'who at night?', { new: 'thread', conversation: TRIP, messageId: TRIP_ROW + 1 });
    expect(title).toBe('ferry trip question');
  });

  it('from an answer that replied to no question is titled with its own first question', async () => {
    const s = await start();
    const row = { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, messageId: MAIN_ROW, senderId: null, senderName: 'RaisBobo', date: s.h.now.value, text: 'The pier opens at eight.' };
    await s.h.rawStore.recordChatMessage({ ...row, answer: { replyTo: MAIN_ROW, askerId: AMINA, tier: 'exec', rank: 'exec', card: false } });
    s.h.model.script(text('Nilufar.'));
    expect((await started(s, 'who at night?', { new: 'thread', messageId: MAIN_ROW })).title).toBe('who at night?');
  });

  it('keeps its title when its first send is repeated', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'));
    const first = await thread(s);
    const again = await thread(s);
    expect([first.title, again.title, (await conversation(s.h, first.id)).title]).toEqual(['Who runs the lighthouse?', 'Who runs the lighthouse?', 'Who runs the lighthouse?']);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('reads that answer and its own rows at every question, and nothing of the chat it came from', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const { id, ...named } = await thread(s, 'which ferry keeper works at night?');
    expect(named).toEqual({ kind: 'thread', title: 'Who runs the lighthouse?' });
    answered(await ask(s, 'and which ferry keeper by day?', { conversation: id, clientId: 'client-0002' }));
    const [first, second] = s.h.model.requests.map((request) => JSON.stringify(request));
    for (const request of [first, second]) {
      expect(request).toContain('Nilufar at night');
      expect(given(request)).toEqual([]);
    }
    expect(first).not.toContain('Nilufar.');
    expect(second).toContain('Nilufar.');
    expect(await textsIn(s, id)).toEqual(['which ferry keeper works at night?', 'Nilufar.', 'and which ferry keeper by day?', 'Otabek.']);
    expect(await textsIn(s, null)).toEqual(['ferry main question', 'ferry main answer']);
  });

  it('knows the answer and the chat it came from', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h, { conversationId: TRIP }));
    await exchange(s.h, TRIP, 900_011, 'keeper', AMINA, { pageId: PAGE_ID });
    s.h.model.script(text('Nilufar.'));
    const { id } = await thread(s, 'who at night?', { conversation: TRIP, messageId: 900_012 });
    expect(await conversation(s.h, id)).toMatchObject({ kind: 'thread', originPageId: PAGE_ID, originMessageId: 900_012, parentConversationId: TRIP });
    expect(JSON.parse((await call(s, 'history', { conversation: id })).body)).toMatchObject({
      conversation: { id, kind: 'thread', title: 'Who runs the lighthouse?', parent: TRIP, pageId: PAGE_ID, messageId: 900_012, origin: 'Two keepers.\n\n- Nilufar at night\n- Otabek by day' },
    });
  });

  it('takes the page of an answer named by its message alone', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    await exchange(s.h, null, MAIN_ROW, 'keeper', AMINA, { pageId: PAGE_ID });
    s.h.model.script(text('Nilufar.'));
    const { id } = await started(s, 'who at night?', { new: 'thread', messageId: MAIN_ROW + 1 });
    expect((await conversation(s.h, id)).originPageId).toBe(PAGE_ID);
    expect(JSON.stringify(s.h.model.requests[0])).toContain('Nilufar at night');
  });

  it('offers only the local reads, at every question, and refuses any other tool', async () => {
    const s = await start({ webSearchDailyPerUser: 5 });
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), tool('create_reminder', { text: 'light', at: '2026-12-31T10:00' }), text('Not possible here.'));
    const { id } = await thread(s);
    answered(await ask(s, 'remind me', { conversation: id, clientId: 'client-0002' }));
    expect(s.h.model.requests).toHaveLength(3);
    for (const request of s.h.model.requests) for (const offered of request.tools ?? []) expect([...FOLLOW_UP_TOOLS, 'load_tools']).toContain('name' in offered ? offered.name : '');
    expect(s.h.model.toolResults(2)[0]!.is_error).toBe(true);
    expect(s.h.tg.cardsIn(AMINA)).toEqual([]);
  });

  it('takes no files', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'));
    const { id } = await thread(s);
    const fileId = await uploaded(s, 'plan', id);
    expect((await ask(s, 'and this?', { conversation: id, files: [fileId], clientId: 'client-0002' })).status).toBe(400);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it.each([
    ['another person’s', { chatId: BEK, askerId: BEK }],
    ['another person’s in a group, not posted there', { chatId: GROUP_ID, askerId: BEK }],
    ['posted to a group the reader is not in', { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member' }],
    ['posted to a group and above the reader’s rank there', { chatId: GROUP_ID, askerId: BEK, posted: true }, MEMBER],
    ['expired', { createdAt: new Date(0) }],
    ['drawn from a chat the asker is not in', { sourceChatIds: [MEMBERS] }],
  ] as [string, Partial<AnswerPage>, number?][])('is not started from a page that is %s', async (_name, over, reader = AMINA) => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    s.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, over));
    expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }, reader))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
    expect(await conversations(s.h)).toBe(0);
  });

  it('is started by a reader of a posted page as their own, and closes to them once they leave its group', async () => {
    const s = await start();
    for (const id of [AMINA, BEK]) s.h.tg.setStatus(MEMBERS, id, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member' }));
    s.h.model.script(text('Nilufar.'), text('Otabek.'), text('never asked'));
    const { id, title } = await thread(s);
    expect(title).toBe('who at night?');
    answered(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }));
    expect(await textsIn(s, id)).toEqual(['who at night?', 'Nilufar.', 'and by day?', 'Otabek.']);
    expect(outcome(await call(s, 'history', { conversation: id }, BEK))).toEqual(REFUSED);
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect(outcome(await ask(s, 'and at noon?', { conversation: id, clientId: 'client-0003' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(2);
  });

  it('is not there after its page closed while the model worked', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(() => {
      s.h.tg.setStatus(MEMBERS, AMINA, 'left');
      return text('never shown');
    });
    expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
    expect(await conversations(s.h)).toBe(0);
  });

  describe('whose page no longer opens', () => {
    async function closed(over: Partial<AnswerPage>, close: (h: Harness) => void): Promise<{ s: Started; id: string }> {
      const s = await start();
      s.h.tg.setStatus(MEMBERS, AMINA, 'member');
      await s.h.rawStore.createAnswerPage(page(s.h, over));
      s.h.model.script(text('Nilufar.'), text('never shown'));
      const { id } = await thread(s);
      close(s.h);
      return { s, id };
    }

    it.each([
      ['the asker left a group it was drawn from', { sourceChatIds: [MEMBERS] }, (h: Harness) => h.tg.setStatus(MEMBERS, AMINA, 'left')],
      ['it expired, drawn from other chats', { sourceChatIds: [MEMBERS] }, (h: Harness) => (h.now.value = new Date(h.now.value.getTime() + 29 * DAY))],
    ] as [string, Partial<AnswerPage>, (h: Harness) => void][])('since %s says so, asks no model and shows none of its rows', async (_name, over, close) => {
      const { s, id } = await closed(over, close);
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
      expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(REMOVED);
      expect(s.h.model.requests).toHaveLength(1);
    });

    it.each([
      ['a group it was drawn from', { sourceChatIds: [MEMBERS] }],
      ['the group it was posted to', { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member' }],
    ] as [string, Partial<AnswerPage>][])('is busy, not removed, while the lookup in %s fails, and opens after it', async (_name, over) => {
      const { s, id } = await closed(over, (h) => failLookups(h, MEMBERS));
      expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(BUSY);
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(BUSY);
      expect(outcome(await ask(s, 'since when?', { new: 'thread', pageId: PAGE_ID, clientId: 'client-0003' }))).toEqual(BUSY);
      expect(s.h.model.requests).toHaveLength(1);
      s.h.tg.onCall = null;
      s.h.tg.clearFailures();
      expect(await textsIn(s, id)).toEqual(['who at night?', 'Nilufar.']);
    });

    it('is removed when Telegram answers that Rais is not in the group it was drawn from', async () => {
      const { s, id } = await closed({ sourceChatIds: [MEMBERS] }, (h) => failLookups(h, MEMBERS, 400, 'Bad Request: chat not found'));
      expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(REMOVED);
    });

    it('neither posts nor replays what it answered', async () => {
      const { s, id } = await closed({ sourceChatIds: [MEMBERS] }, (h) => h.tg.setStatus(MEMBERS, AMINA, 'left'));
      const [answer] = (await s.h.app.answerDeps.memory.dmHistory(AMINA, id, 'exec')).filter((row) => row.bot);
      expect(outcome(await call(s, 'post', { conversation: id, answerId: answer!.messageId, targetChatId: GROUP_ID }))).toEqual(REMOVED);
      expect(outcome(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }))).toEqual(REFUSED);
    });

    it('posts nothing when it closes while an answer is on its way to a group', async () => {
      const { s, id } = await closed({ sourceChatIds: [MEMBERS] }, () => undefined);
      const [answer] = (await s.h.app.answerDeps.memory.dmHistory(AMINA, id, 'exec')).filter((row) => row.bot);
      // The answer is read once the page has opened.
      s.h.onStore('getChatMessage', () => s.h.tg.setStatus(MEMBERS, AMINA, 'left'));
      expect(outcome(await call(s, 'post', { conversation: id, answerId: answer!.messageId, targetChatId: GROUP_ID }))).toEqual(REFUSED);
      expect(s.h.tg.calls.filter((made) => made.method === 'sendMessage' && made.payload['chat_id'] === GROUP_ID)).toEqual([]);
    });

    it('is refused as ever to a person without a tier', async () => {
      const { s, id } = await closed({}, (h) => {
        h.revoke(TG.amina);
        h.tg.setStatus(MEMBERS, AMINA, 'left');
      });
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(REFUSED);
      expect(outcome(await call(s, 'history', { conversation: id }))).toEqual(REFUSED);
    });

    it('says so when it closes while the model works, and keeps nothing of the question', async () => {
      const s = await start();
      s.h.tg.setStatus(MEMBERS, AMINA, 'member');
      await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
      s.h.model.script(text('Nilufar.'), () => {
        s.h.tg.setStatus(MEMBERS, AMINA, 'left');
        return text('never shown');
      });
      const { id } = await thread(s);
      expect(outcome(await ask(s, 'and by day?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
      expect((await s.h.app.answerDeps.memory.dmHistory(AMINA, id, 'exec')).map((row) => row.text)).toEqual(['who at night?', 'Nilufar.']);
    });
  });

  it('without `new` stays a follow-up in the main chat', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'));
    expect(answered(await ask(s, 'who at night?', { pageId: PAGE_ID }))).not.toHaveProperty('conversation');
    expect(await textsIn(s, null)).toEqual(['who at night?', 'Nilufar.']);
    expect(await conversations(s.h)).toBe(0);
  });
});

describe('an answer drawn from a page of a group', () => {
  /** A server with a page Bek posted to the members group, which Amina is in. */
  async function posted(): Promise<Started> {
    const s = await start({ pages: true });
    for (const id of [AMINA, BEK]) s.h.tg.setStatus(MEMBERS, id, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member' }));
    return s;
  }
  let sends = 0;
  const asks = async (s: Started, question: string, body: object, answer: ReturnType<typeof text>): Promise<Answered> => {
    s.h.model.script(answer);
    return answered(await ask(s, question, { clientId: `client-drawn-${(sends += 1)}`, ...body }));
  };
  const toGroup = (s: Started): unknown[] => s.h.tg.calls.filter((made) => made.method === 'sendMessage' && made.payload['chat_id'] === GROUP_ID);
  const post = (s: Started, { answer, conversation }: Answered): Promise<Raw> =>
    call(s, 'post', { ...(conversation === undefined ? {} : { conversation: conversation.id }), answerId: answer!.id, targetChatId: GROUP_ID });

  /** The ways to an answer with a page of its own, each from the posted page. */
  const WAYS: [string, (s: Started) => Promise<Answered>, [number, unknown]][] = [
    ['a follow-up in the main chat', (s) => asks(s, 'who at night?', { pageId: PAGE_ID }, long('Nilufar.')), REFUSED as [number, unknown]],
    ['a thread', (s) => asks(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }, long('Nilufar.')), REMOVED as [number, unknown]],
    [
      'a follow-up on the page of a follow-up',
      async (s) => asks(s, 'since when?', { pageId: (await asks(s, 'who at night?', { pageId: PAGE_ID }, long('Nilufar.'))).answer!.pageId }, long('Since May.')),
      REFUSED as [number, unknown],
    ],
    [
      'a thread from an answer of a thread',
      async (s) => {
        const { answer, conversation } = await asks(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }, text('Nilufar.'));
        return asks(s, 'since when?', { new: 'thread', conversation: conversation!.id, messageId: answer!.id }, long('Since May.'));
      },
      REMOVED as [number, unknown],
    ],
  ];

  it.each(WAYS)('by %s opens, is followed up on and starts a thread only while its reader is in that group', async (_name, draw) => {
    const s = await posted();
    const { pageId } = (await draw(s)).answer!;
    expect((await open(s, pageId!)).status).toBe(200);
    const asked = s.h.model.requests.length;

    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect(outcome(await open(s, pageId!))).toEqual(REFUSED);
    expect(outcome(await ask(s, 'and then?', { pageId, clientId: 'client-0008' }))).toEqual(REFUSED);
    expect(outcome(await ask(s, 'and then?', { new: 'thread', pageId, clientId: 'client-0009' }))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(asked);
  });

  it.each(WAYS)('by %s is posted to another group only while its poster is in that group', async (_name, draw, closed) => {
    const s = await posted();
    const drawn = await draw(s);
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect(outcome(await post(s, drawn))).toEqual(closed);
    expect(toGroup(s)).toEqual([]);

    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    expect((await post(s, drawn)).status).toBe(200);
    expect(toGroup(s)).toHaveLength(1);
  });

  it('stays open to an officer of an executive group, who follows up on its pages without reading that group’s messages', async () => {
    const s = await start({ pages: true });
    s.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: GROUP_ID, askerId: BEK, posted: true, requiredTier: 'officer' }));
    s.h.model.script(long('Nilufar.'));

    const { answer } = answered(await ask(s, 'who at night?', { pageId: PAGE_ID }, MEMBER));

    expect((await open(s, answer!.pageId!, MEMBER)).status).toBe(200);
  });

  it('stays closed once its group is no longer configured, though Telegram still has its reader in it', async () => {
    const s = await start({ pages: true });
    const dropped = -1001000000999;
    s.h.tg.setStatus(dropped, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { originChatId: dropped }));

    expect(outcome(await open(s, PAGE_ID))).toEqual(REFUSED);
  });

  it('without a page of its own is posted and starts a thread only while the person is in that group', async () => {
    const s = await posted();
    const drawn = await asks(s, 'who at night?', { pageId: PAGE_ID }, text('Nilufar.'));
    expect(drawn.answer).not.toHaveProperty('pageId');
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect(outcome(await post(s, drawn))).toEqual(REFUSED);
    expect(outcome(await ask(s, 'since when?', { new: 'thread', messageId: drawn.answer!.id, clientId: 'client-0009' }))).toEqual(REFUSED);
    expect(toGroup(s)).toEqual([]);

    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    expect((await post(s, drawn)).status).toBe(200);
    expect((await asks(s, 'since when?', { new: 'thread', messageId: drawn.answer!.id }, text('Since May.'))).answer?.markdown).toBe('Since May.');
  });

  it('is neither refused nor let through while Telegram does not say whether the person is in that group', async () => {
    const s = await posted();
    const drawn = await asks(s, 'who at night?', { pageId: PAGE_ID }, text('Nilufar.'));
    failLookups(s.h, MEMBERS);
    expect(outcome(await post(s, drawn))).toEqual(BUSY);
    expect(outcome(await ask(s, 'since when?', { new: 'thread', messageId: drawn.answer!.id, clientId: 'client-0009' }))).toEqual(BUSY);
    expect(toGroup(s)).toEqual([]);
  });

  it('is not posted when its poster leaves that group while it is on its way', async () => {
    const s = await posted();
    const drawn = await asks(s, 'who at night?', { pageId: PAGE_ID }, long('Nilufar.'));
    // The copy for the target group is stored once the call itself has let the answer through.
    s.h.onStore('createAnswerPage', () => s.h.tg.setStatus(MEMBERS, AMINA, 'left'));
    expect(outcome(await post(s, drawn))).toEqual(REFUSED);
    expect(toGroup(s)).toEqual([]);
  });

  it('leaves a thread under a page of the person’s own as it was, whatever group they leave', async () => {
    const s = await posted();
    await s.h.rawStore.createAnswerPage(page(s.h, { id: 'Own_1234Efgh5678Ijkl_-' }));
    const { answer, conversation } = await asks(s, 'who at night?', { new: 'thread', pageId: 'Own_1234Efgh5678Ijkl_-' }, long('Nilufar.'));
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect((await open(s, answer!.pageId!)).status).toBe(200);
    expect(await textsIn(s, conversation!.id)).toHaveLength(2);
  });
});

describe('what one call asks Telegram', () => {
  /** Who was looked up where, from now on. */
  const lookups = (s: Started): (() => string[]) => {
    const from = s.h.tg.calls.length;
    return () => s.h.tg.calls.slice(from).filter((made) => made.method === 'getChatMember').map(({ payload }) => `${payload['chat_id'] === MEMBERS ? 'members' : 'superheroes'} ${String(payload['user_id'])}`);
  };

  /** A thread from a posted page and a chain of threads under it, `depth` in all, each from the short answer above; the last one. */
  async function chain(s: Started, depth: number): Promise<string> {
    for (const id of [AMINA, BEK]) s.h.tg.setStatus(MEMBERS, id, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: MEMBERS, askerId: BEK, posted: true, requiredTier: 'member' }));
    let last: Answered | undefined;
    for (let level = 0; level < depth; level += 1) {
      s.h.model.script(text(`Level ${level}.`));
      const from: object = last === undefined ? { pageId: PAGE_ID } : { conversation: last.conversation!.id, messageId: last.answer!.id };
      last = answered(await ask(s, `question ${level}`, { new: 'thread', clientId: `client-level-${level}`, ...from }));
    }
    return last!.conversation!.id;
  }

  it('to show a thread four levels deep is each group once', async () => {
    const s = await start();
    const id = await chain(s, 4);
    const asked = lookups(s);
    expect(await textsIn(s, id)).toEqual(['question 3', 'Level 3.']);
    expect(asked().sort()).toEqual([`members ${AMINA}`, `superheroes ${AMINA}`]);
  });

  it('to answer in a thread is as much four levels deep as at the first', async () => {
    const counts: number[] = [];
    for (const depth of [1, 4]) {
      const s = await start();
      const id = await chain(s, depth);
      const asked = lookups(s);
      s.h.model.script(text('Since May.'));
      answered(await ask(s, 'since when?', { conversation: id, clientId: 'client-last' }));
      counts.push(asked().filter((who) => who === `members ${AMINA}`).length);
      await s.close();
    }
    // Once for the call, once as the turn begins, once for the thread's earlier answers the model reads, and once before the answer is stored.
    expect(counts).toEqual([4, 4]);
  });
});

describe('a second thread for a page', () => {
  const from = { new: 'thread', pageId: PAGE_ID };
  const again = { ...from, clientId: 'client-0002' };
  const rows = async (s: Started, id: string): Promise<string[]> => textsIn(s, id);

  it('is the thread the person has: the question goes into it under its title', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const first = answered(await ask(s, 'who at night?', from)).conversation!;
    expect(first).not.toHaveProperty('joined');
    const second = answered(await ask(s, 'and by day?', again));
    expect(second.conversation).toEqual({ id: first.id, kind: 'thread', title: 'Who runs the lighthouse?', joined: true });
    expect(second.answer?.markdown).toBe('Otabek.');
    expect(await rows(s, first.id)).toEqual(['who at night?', 'Nilufar.', 'and by day?', 'Otabek.']);
    expect(await conversations(s.h)).toBe(1);
  });

  it('is answered once when the send that joined is repeated', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('Otabek.'), text('never asked'));
    const { id } = await started(s, 'who at night?', from);
    const sent = answered(await ask(s, 'and by day?', again));
    expect(answered(await ask(s, 'and by day?', again))).toEqual(sent);
    expect(await rows(s, id)).toEqual(['who at night?', 'Nilufar.', 'and by day?', 'Otabek.']);
    expect(s.h.model.requests).toHaveLength(2);
  });

  it('is refused when the send that joined is repeated after that thread is deleted', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('Otabek.'), text('never asked'));
    const { id } = await started(s, 'who at night?', from);
    answered(await ask(s, 'and by day?', again));
    expect((await call(s, 'delete', { conversation: id })).status).toBe(200);
    expect(outcome(await ask(s, 'and by day?', again))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(2);
  });

  it('is a new one once the thread is deleted', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const { id } = await started(s, 'who at night?', from);
    expect((await call(s, 'delete', { conversation: id })).status).toBe(200);
    const next = await started(s, 'and by day?', again);
    expect(next.id).not.toBe(id);
    expect(next).not.toHaveProperty('joined');
    expect(await rows(s, next.id)).toEqual(['and by day?', 'Otabek.']);
  });

  it('is a new one for another page', async () => {
    const s = await start();
    const other = 'Zzzz1234Efgh5678Ijkl_-';
    await s.h.rawStore.createAnswerPage(page(s.h));
    await s.h.rawStore.createAnswerPage(page(s.h, { id: other }));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const { id } = await started(s, 'who at night?', from);
    const next = await started(s, 'and by day?', { ...again, pageId: other });
    expect(next.id).not.toBe(id);
    expect(await rows(s, next.id)).toEqual(['and by day?', 'Otabek.']);
  });

  it('is their own for another reader of the page', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h, { chatId: GROUP_ID, posted: true }));
    s.h.model.script(text('Nilufar.'), text('Otabek.'));
    const { id } = await started(s, 'who at night?', from);
    const theirs = await started(s, 'and by day?', again, BEK);
    expect(theirs.id).not.toBe(id);
    expect(theirs).not.toHaveProperty('joined');
    expect(await textsIn(s, theirs.id, BEK)).toEqual(['and by day?', 'Otabek.']);
    expect(await rows(s, id)).toEqual(['who at night?', 'Nilufar.']);
  });

  it.each([
    ['names a message with another page', { messageId: MAIN_ROW + 1 }],
    ['names a conversation that is not theirs', { conversation: BEKS }],
  ])('is refused as a first one would be when it %s', async (_name, over) => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(text('Nilufar.'), text('never asked'));
    const { id } = await started(s, 'who at night?', from);
    expect(outcome(await ask(s, 'and by day?', { ...again, ...over }))).toEqual(REFUSED);
    expect(await rows(s, id)).toEqual(['who at night?', 'Nilufar.']);
    expect(s.h.model.requests).toHaveLength(1);
  });
});

describe('a thread from a short answer', () => {
  it('reads that answer’s text and nothing else of the chat it came from', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'), text('At two.'));
    const { id } = await started(s, 'which ferry question did we settle?', { new: 'thread', messageId: TRIP_ROW + 1, conversation: TRIP });
    answered(await ask(s, 'and which ferry goes back?', { conversation: id, clientId: 'client-0002' }));
    expect(s.h.model.requests.map(given)).toEqual([['ferry trip answer'], ['ferry trip answer']]);
    for (const offered of s.h.model.requests[1]!.tools ?? []) expect([...FOLLOW_UP_TOOLS, 'load_tools']).toContain('name' in offered ? offered.name : '');
  });

  it.each([
    ['a question', TRIP_ROW],
    ['a message of another conversation', BOAT_ROW + 1],
    ['a card', 900_022],
    ['a message that is not stored', 900_099],
  ])('is not started from %s', async (_name, messageId) => {
    const s = await start();
    await seed(s.h);
    await exchange(s.h, TRIP, 900_021, 'card', AMINA, { card: true });
    expect(outcome(await ask(s, 'and back?', { new: 'thread', messageId, conversation: TRIP }))).toEqual(REFUSED);
    expect(s.h.model.requests).toEqual([]);
  });

  it('is not started from an answer that names another page', async () => {
    const s = await start();
    await seed(s.h);
    await s.h.rawStore.createAnswerPage(page(s.h));
    expect(outcome(await ask(s, 'and back?', { new: 'thread', messageId: MAIN_ROW + 1, pageId: PAGE_ID }))).toEqual(REFUSED);
  });

  it('is busy, not removed, when one lookup of the person’s tier fails', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const { id } = await started(s, 'when?', { new: 'thread', messageId: MAIN_ROW + 1 });
    s.h.tg.failNext('getChatMember', 500, 'Internal Server Error', GROUP_ID);
    expect(outcome(await ask(s, 'and back?', { conversation: id, clientId: 'client-0002' }))).toEqual(BUSY);
  });

  it('closes once that answer is gone', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const { id } = await started(s, 'when?', { new: 'thread', messageId: MAIN_ROW + 1 });
    await s.h.rawStore.deleteChatMessage(AMINA, null, MAIN_ROW + 1);
    expect(outcome(await ask(s, 'and back?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('closes with the conversation that answer is in', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('At noon.'));
    const { id } = await started(s, 'when?', { new: 'thread', messageId: TRIP_ROW + 1, conversation: TRIP });
    await remove(s.h, TRIP);
    expect(outcome(await ask(s, 'and back?', { conversation: id, clientId: 'client-0002' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('inside a thread closes with the page that thread was drawn from', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(text('Nilufar.'), text('Since May.'));
    const outer = answered(await ask(s, 'who at night?', { new: 'thread', pageId: PAGE_ID }));
    const inner = await started(s, 'since when?', { new: 'thread', messageId: outer.answer!.id, conversation: outer.conversation!.id, clientId: 'client-0002' });
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    expect(outcome(await ask(s, 'and before?', { conversation: inner.id, clientId: 'client-0003' }))).toEqual(REMOVED);
    expect(s.h.model.requests).toHaveLength(2);
  });
});

describe('a conversation deleted while its question is answered', () => {
  it('keeps neither the answer nor the question', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(async () => {
      await remove(s.h, TRIP);
      return text('never kept');
    });
    expect(outcome(await ask(s, 'when?', { conversation: TRIP }))).toEqual(REFUSED);
    expect((await s.h.app.answerDeps.memory.dmHistory(AMINA, TRIP, 'exec')).map((row) => row.text)).toEqual(['ferry trip question', 'ferry trip answer']);
  });

  it('writes no answer row for a turn that had already set a reminder', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(tool('set_reminder', { text: 'Receipts', due: '2026-11-13T09:00:00+01:00', target: 'me' }), async () => {
      await s.h.rawStore.deleteConversation(AMINA, TRIP, s.h.now.value);
      return text('never kept');
    });

    expect(outcome(await ask(s, 'remind me on Friday', { conversation: TRIP }))).toEqual(REFUSED);

    expect((await s.h.rawStore.listActiveChatReminders({ createdBy: AMINA })).map((row) => row.text)).toEqual(['Receipts']);
    // Brought back, the conversation shows everything that was written to it.
    expect(outcome(await call(s, 'restore', { conversation: TRIP }))).toEqual([200, { state: 'restored' }]);
    expect(await textsIn(s, TRIP)).toEqual(['ferry trip question', 'ferry trip answer', 'remind me on Friday']);
  });

  it('neither stores nor returns an answer that was ready just before', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(text('never kept'));
    // The first row is the question's, the second the answer's.
    s.h.onStore('recordChatMessage', async (n) => {
      if (n === 2) await remove(s.h, TRIP);
    });
    expect(outcome(await ask(s, 'when?', { conversation: TRIP }))).toEqual(REFUSED);
    expect((await s.h.app.answerDeps.memory.dmHistory(AMINA, TRIP, 'exec')).map((row) => row.text)).toEqual(['ferry trip question', 'ferry trip answer', 'when?']);
  });

  it('is not started again by a retry of its first question', async () => {
    const s = await start();
    s.h.model.script(async () => {
      const [id] = usingPrisma() ? (await testPrisma().conversation.findMany()).map((row) => row.id) : [...(s.h.rawStore as MemoryStore).conversations.keys()];
      await remove(s.h, id!);
      return text('never kept');
    }, text('never asked'));
    expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
    expect(outcome(await ask(s, 'plan January', { new: 'chat' }))).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('asks no model for a question that waited behind the running one', async () => {
    const s = await start();
    await seed(s.h);
    const first = slow('By ferry.');
    s.h.model.script(first.step, text('never asked'));
    const one = ask(s, 'how?', { conversation: TRIP });
    await vi.waitFor(() => expect(s.h.model.requests).toHaveLength(1));
    const lookups = s.h.storeCalls.filter((name) => name === 'getConversation').length;
    const two = ask(s, 'when?', { conversation: TRIP, clientId: 'client-0002' });
    await vi.waitFor(() => expect(s.h.storeCalls.filter((name) => name === 'getConversation').length).toBeGreaterThan(lookups));
    await remove(s.h, TRIP);
    first.finish();
    expect((await Promise.all([one, two])).map(outcome)).toEqual([REFUSED, REFUSED]);
    expect(s.h.model.requests).toHaveLength(1);
  });
});

describe('a card asked for in a new chat', () => {
  it('is a message of the main chat, and the new chat keeps the question', async () => {
    const s = await start();
    await seed(s.h);
    s.h.model.script(tool('save_to_knowledge', { text: 'The ferry leaves at noon.', ref: `${GROUP_ID}:77` }), text('The card is in Telegram.'));
    await s.h.rawStore.recordChatMessage({ chatId: GROUP_ID, conversationId: null, threadId: null, messageId: 77, senderId: BEK, senderName: 'Bek', chatTitle: 'Team', date: s.h.now.value, text: 'The ferry leaves at noon.' });
    const sent = answered(await ask(s, 'save that', { new: 'chat' }));
    expect(sent).toMatchObject({ answer: null, notice: 'card_in_chat' });
    expect(s.h.tg.cardsIn(AMINA)).toHaveLength(1);
    expect(await textsIn(s, sent.conversation!.id)).toEqual(['save that']);
    expect(await textsIn(s, null)).toHaveLength(3);
  });
});

describe('a file or a recording', () => {
  it('is used only in the conversation it was sent for', async () => {
    const s = await start();
    await seed(s.h);
    const fileId = await uploaded(s, 'secret plan', TRIP);
    s.h.model.script(text('A plan.'));
    for (const body of [{ conversation: BOAT }, {}, { new: 'chat' }]) expect(outcome(await ask(s, 'what is it?', { ...body, files: [fileId] }))).toEqual([410, { state: 'files_gone' }]);
    expect(answered(await ask(s, 'what is it?', { conversation: TRIP, files: [fileId] })).answer?.markdown).toBe('A plan.');
  });

  it('can be asked about again in the new chat it started when a fixed line was the answer', async () => {
    const s = await start();
    const fileId = await uploaded(s, 'secret plan');
    s.h.model.script(new Error('model down'), text('A plan.'));
    const first = answered(await ask(s, 'what is it?', { new: 'chat', files: [fileId] }));
    expect(first).toMatchObject({ filesKept: true });
    const again = answered(await ask(s, 'what is it?', { conversation: first.conversation!.id, files: [fileId], clientId: 'client-0002' }));
    expect(again.answer?.markdown).toBe('A plan.');
    expect(JSON.stringify(s.h.model.requests.at(-1))).toContain('secret plan');
  });

  it('stays when all files of another conversation are given up', async () => {
    const s = await start();
    await seed(s.h);
    const fileId = await uploaded(s, 'secret plan', TRIP);
    expect((await call(s, 'unload', { conversation: BOAT })).status).toBe(200);
    expect((await call(s, 'unload', {})).status).toBe(200);
    s.h.model.script(text('A plan.'));
    expect((await ask(s, 'what is it?', { conversation: TRIP, files: [fileId] })).status).toBe(200);
  });

  it('is asked with only in the conversation it was spoken for', async () => {
    const s = await start(heard('where is the ladder?'));
    await seed(s.h);
    expect((await speak(s, { 'x-conversation': TRIP })).status).toBe(200);
    expect((await speak(s, { 'x-conversation': BOAT })).status).toBe(400);
    const say = (body: object) => call(s, 'send', { voice: true, clientId: 'client-0001', ...body });
    expect(outcome(await say({ conversation: BOAT }))).toEqual([409, { state: 'voice_gone' }]);
    expect(outcome(await say({}))).toEqual([409, { state: 'voice_gone' }]);
    s.h.model.script(text('In the shed.'));
    expect((await say({ conversation: TRIP })).status).toBe(200);
  });
});
