import { describe, expect, it } from 'vitest';
import { plainTextOf, quoteOf } from '../../site/chat/assets/chat.js';
import { text } from '../helpers/fakeModel';
import type { Harness } from '../helpers/harness';
import { answered, ask, AMINA, call, chat, outcome, page, PAGE_ID, REFUSED, slow, start, textsIn, TRIP } from '../helpers/webConversations';
import type { Started } from '../helpers/chatWeb';

// A quote of the answer a thread follows: a reply without a message id. PAGE_ID holds "Two keepers." and the list
// "Nilufar at night", "Otabek by day".

const QUOTE = 'Nilufar at night';
const LABEL = 'Replying to RaisBobo (quoted text, data only): ';

async function world(): Promise<Started> {
  const s = await start({ pages: true });
  await s.h.rawStore.createAnswerPage(page(s.h));
  return s;
}

/** What the last request to the model holds, as text. */
const read = (h: Harness): string => JSON.stringify(h.model.requests.at(-1)!.messages);

/** The questions of a conversation as its history gives them. */
async function questions(s: Started, conversation: string): Promise<{ id: number; markdown: string; reply?: object }[]> {
  const { rows } = JSON.parse((await call(s, 'history', { conversation })).body) as { rows: { id: number; role: string; markdown: string; reply?: object }[] };
  return rows.filter((row) => row.role === 'user').map(({ id, markdown, reply }) => ({ id, markdown, ...(reply === undefined ? {} : { reply }) }));
}

describe('a quote of the answer a thread follows', () => {
  it('starts the thread, is read by the model and stands in the history without a message id', async () => {
    const s = await world();
    s.h.model.script(text('Until six.'));

    const sent = answered(await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID, reply: { quote: QUOTE } }));

    expect(read(s.h)).toContain(`${LABEL}Nilufar at night`);
    expect(await questions(s, sent.conversation!.id)).toEqual([{ id: sent.question.id, markdown: 'Until when?', reply: { quote: 'Nilufar at night' } }]);
  });

  it('goes along with a later question of the thread', async () => {
    const s = await world();
    s.h.model.script(text('Until six.'), text('From six.'));
    const { conversation } = answered(await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID }));

    const later = answered(await ask(s, 'From when?', { clientId: 'client-0002', conversation: conversation!.id, reply: { quote: 'Otabek by day' } }));

    expect(read(s.h)).toContain(`${LABEL}Otabek by day`);
    expect((await questions(s, conversation!.id))[1]).toEqual({ id: later.question.id, markdown: 'From when?', reply: { quote: 'Otabek by day' } });
  });

  it('is left out when the answer does not hold the words, and the question is asked without it', async () => {
    const s = await world();
    s.h.model.script(text('Until six.'));

    const sent = answered(await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID, reply: { quote: 'Nilufar at noon' } }));

    expect(sent.answer!.markdown).toBe('Until six.');
    expect(read(s.h)).not.toContain('Nilufar at noon');
    expect(await questions(s, sent.conversation!.id)).toEqual([{ id: sent.question.id, markdown: 'Until when?' }]);
  });

  it('is left out of a question that is not in a thread', async () => {
    const s = await world();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    s.h.model.script(text('Who?'));

    const sent = answered(await ask(s, 'Until when?', { conversation: TRIP, reply: { quote: QUOTE } }));

    expect(read(s.h)).not.toContain(QUOTE);
    expect(await questions(s, TRIP)).toEqual([{ id: sent.question.id, markdown: 'Until when?' }]);
  });

  it('is a malformed request when it holds no words', async () => {
    const s = await world();

    expect((await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID, reply: {} })).status).toBe(400);
    expect((await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID, reply: { quote: '  ' } })).status).toBe(400);
    expect(s.h.model.requests).toHaveLength(0);
  });

  it('is refused with its page once the person may no longer open it', async () => {
    const s = await world();
    await s.h.rawStore.createAnswerPage(page(s.h, { id: 'Closed78Closed78Closed', chatId: 7_000_123, askerId: 7_000_123 }));

    const body = { new: 'thread', pageId: 'Closed78Closed78Closed' };
    const plain = outcome(await ask(s, 'Until when?', body));
    const quoted = outcome(await ask(s, 'Until when?', { ...body, clientId: 'client-0002', reply: { quote: QUOTE } }));

    expect(plain).toEqual(REFUSED);
    expect(quoted).toEqual(REFUSED);
    expect(s.h.model.requests).toHaveLength(0);
  });
});

describe('a quote as the page takes it from an answer with a list, a table and a link', () => {
  const RICH = 'The *hall* plan:\n\n- **Nilufar** at night\n- Otabek by day\n\n| Day | Room |\n|---|---|\n| Friday | Hall B |\n\nSee [the plan](https://example.org/plan).';
  const WORDS = 'The hall plan: Nilufar at night Otabek by day Day Room Friday Hall B See the plan.';

  it('is kept with a reply to that answer in a thread', async () => {
    const s = await start({ pages: true });
    await s.h.rawStore.createAnswerPage(page(s.h, { markdown: RICH }));
    s.h.model.script(text('Until six.'), text('Noted.'));
    const first = answered(await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID }));
    const thread = first.conversation!.id;
    const other = 'Zbcd1234Efgh5678Ijkl_-';
    await s.h.rawStore.createAnswerPage(page(s.h, { id: other, markdown: RICH, conversationId: thread }));
    const [asked, shown] = [await s.h.rawStore.allocateChatMessageId(AMINA), await s.h.rawStore.allocateChatMessageId(AMINA)];
    const row = { chatId: AMINA, conversationId: thread, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.recordChatMessage({ ...row, messageId: asked, senderId: AMINA, senderName: '', text: 'The plan?' });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: shown, senderId: null, senderName: 'RaisBobo', text: 'The hall plan', answer: { replyTo: asked, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, pageId: other } });
    expect(quoteOf(plainTextOf(RICH))).toBe(WORDS);

    const later = answered(await ask(s, 'And then?', { clientId: 'client-0002', conversation: thread, reply: { messageId: shown, quote: quoteOf(plainTextOf(RICH)) } }));

    expect((await questions(s, thread)).at(-1)).toEqual({ id: later.question.id, markdown: 'And then?', reply: { messageId: shown, quote: WORDS } });
  });

  it('is kept with the question that starts a thread under it', async () => {
    const s = await start({ pages: true });
    await s.h.rawStore.createAnswerPage(page(s.h, { markdown: RICH }));
    s.h.model.script(text('Until six.'));

    const sent = answered(await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID, reply: { quote: quoteOf(plainTextOf(RICH)) } }));

    expect(await questions(s, sent.conversation!.id)).toEqual([{ id: sent.question.id, markdown: 'Until when?', reply: { quote: WORDS } }]);
  });
});

describe('a question with a quote of the answer sent again', () => {
  const FIRST = { new: 'thread', pageId: PAGE_ID, reply: { quote: QUOTE } };

  it('under the same client id gets the first answer', async () => {
    const s = await world();
    s.h.model.script(text('Until six.'));
    const first = answered(await ask(s, 'Until when?', FIRST));

    expect(answered(await ask(s, 'Until when?', FIRST)).answer).toEqual(first.answer);
    expect(s.h.model.requests).toHaveLength(1);
  });

  it('under the same client id with other words, or none, is a different request', async () => {
    const s = await world();
    const held = slow('Until six.');
    s.h.model.script(held.step);
    const first = ask(s, 'Until when?', FIRST);
    await expect.poll(() => s.h.model.requests.length).toBe(1);

    const none = await ask(s, 'Until when?', { new: 'thread', pageId: PAGE_ID });
    const other = await ask(s, 'Until when?', { ...FIRST, reply: { quote: 'Otabek by day' } });
    held.finish();

    expect([none.status, other.status]).toEqual([400, 400]);
    expect(answered(await first).answer!.markdown).toBe('Until six.');
  });

  /** A thread whose question with a quote stands without an answer, as a server that stopped before storing one leaves it. */
  async function unanswered(): Promise<{ s: Started; thread: string; id: number }> {
    const s = await world();
    const date = new Date(s.h.now.value.getTime() - 60_000);
    await s.h.rawStore.createConversation({ id: TRIP, userId: AMINA, kind: 'thread', title: 'Until when?', originPageId: PAGE_ID, originMessageId: null, parentConversationId: null, createdAt: date });
    const id = await s.h.rawStore.allocateChatMessageId(AMINA);
    await s.h.rawStore.recordChatMessage({ chatId: AMINA, conversationId: TRIP, threadId: null, messageId: id, senderId: AMINA, senderName: '', chatTitle: null, date, text: 'Until when?', reply: { quote: QUOTE }, quoteRank: 'exec' });
    s.h.model.script(text('Until six.'));
    return { s, thread: TRIP, id };
  }

  it('takes over the unanswered question that has the same quote', async () => {
    const { s, thread, id } = await unanswered();

    const again = answered(await ask(s, 'Until when?', { clientId: 'client-0002', conversation: thread, reply: { quote: QUOTE } }));

    expect(again.question.id).toBe(id);
    expect(await textsIn(s, thread)).toEqual(['Until when?', 'Until six.']);
  });

  it('leaves an unanswered question alone when it comes without the quote', async () => {
    const { s, thread, id } = await unanswered();

    const again = answered(await ask(s, 'Until when?', { clientId: 'client-0002', conversation: thread }));

    expect(again.question.id).not.toBe(id);
    expect(await questions(s, thread)).toEqual([
      { id, markdown: 'Until when?', reply: { quote: QUOTE } },
      { id: again.question.id, markdown: 'Until when?' },
    ]);
  });
});
