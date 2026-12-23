import { describe, expect, it } from 'vitest';
import type { AnswerPage } from '../../src/store/types';
import type { Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import type { Harness } from '../helpers/harness';
import { AMINA, answered, ask, call, chat, DAY, exchange, long, MEMBERS, page, PAGE_ID, start, TRIP, TRIP_ROW } from '../helpers/webConversations';

// The answers of a thread, which its person reads whole, through the web calls. The thread is Amina's, under the page
// of an answer in the main chat, with one long answer in it whose page is LATER.

const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROW = 900_011;
const LATER = 'later-page-00000000001';
const WHOLE = 'keeper answer\n\nOtabek keeps the **spare lamp** in the cellar.';

async function thread(h: Harness, over: Partial<AnswerPage> = {}): Promise<void> {
  await h.rawStore.createAnswerPage(page(h));
  await h.rawStore.createConversation({ id: THREAD, userId: AMINA, kind: 'thread', title: 'Night keeper', originPageId: PAGE_ID, originMessageId: null, parentConversationId: null, createdAt: new Date(h.now.value.getTime() - DAY) });
  await later(h, ROW, LATER, over);
}
/** An exchange of the thread whose answer has the page `id`. */
async function later(h: Harness, row: number, id: string, over: Partial<AnswerPage> = {}): Promise<void> {
  await h.rawStore.createAnswerPage(page(h, { id, conversationId: THREAD, markdown: WHOLE, ...over }));
  await exchange(h, THREAD, row, 'keeper', AMINA, { pageId: id });
}

interface Shown {
  id: number;
  markdown: string;
  whole?: string;
  reply?: { messageId: number; quote?: string };
}
async function rows(s: Started, conversation?: string): Promise<Shown[]> {
  const res = await call(s, 'history', conversation === undefined ? {} : { conversation });
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { rows: Shown[] }).rows;
}

const LAST_LINE = '- Note 39: padding that keeps the details long';

describe('a long answer in a thread', () => {
  it('comes whole with the send and with every later history', async () => {
    const s = await start({ pages: true });
    await thread(s.h);
    s.h.model.script(long('Nilufar at night.'));

    const { answer } = answered(await ask(s, 'who?', { conversation: THREAD }));

    expect(answer!.markdown).not.toContain(LAST_LINE);
    expect(answer!.whole!.startsWith('Nilufar at night.')).toBe(true);
    expect(answer!.whole!.endsWith(LAST_LINE)).toBe(true);
    const shown = (await rows(s, THREAD)).at(-1)!;
    expect(shown.id).toBe(answer!.id);
    expect(shown.whole!.startsWith('Nilufar at night.')).toBe(true);
    expect(shown.whole!.endsWith(LAST_LINE)).toBe(true);
  });

  it('comes whole with the first question of the thread', async () => {
    const s = await start({ pages: true });
    await s.h.rawStore.createAnswerPage(page(s.h));
    s.h.model.script(long('Nilufar at night.'));

    const { answer } = answered(await ask(s, 'who?', { new: 'thread', pageId: PAGE_ID }));

    expect(answer!.whole!.endsWith(LAST_LINE)).toBe(true);
  });

  it('comes without its text once its page is gone', async () => {
    const s = await start();
    await thread(s.h);
    expect((await rows(s, THREAD))[1]).toMatchObject({ markdown: 'keeper answer', whole: WHOLE });

    await s.h.rawStore.deleteAnswerPage(LATER);

    expect((await rows(s, THREAD))[1]).not.toHaveProperty('whole');
  });

  it('comes without its text once its reader is out of a chat it was drawn from', async () => {
    const s = await start();
    await thread(s.h, { sourceChatIds: [MEMBERS] });
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    expect((await rows(s, THREAD))[1]!.whole).toBe(WHOLE);

    s.h.tg.setStatus(MEMBERS, AMINA, 'left');

    expect((await rows(s, THREAD))[1]).not.toHaveProperty('whole');
  });

  /** What the last question sent to the model. */
  const heard = (s: Started): string => JSON.stringify(s.h.model.requests.at(-1)!.messages);

  it('is followed by a short answer that the model hears only while its reader is in the chats of the page', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(text('Since the first of May.'), text('No.'), text('No.'));
    answered(await ask(s, 'since when?', { pageId: PAGE_ID }));
    answered(await ask(s, 'and he?', { clientId: 'client-0008' }));
    expect(heard(s)).toContain('Since the first of May.');

    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    answered(await ask(s, 'and she?', { clientId: 'client-0009' }));

    expect(heard(s)).not.toContain('Since the first of May.');
  });

  it('is read with all others of the thread at once', async () => {
    const s = await start();
    await thread(s.h);
    await later(s.h, ROW + 2, 'later-page-00000000002');
    await later(s.h, ROW + 4, 'later-page-00000000003');
    s.h.storeCalls.length = 0;

    expect((await rows(s, THREAD)).flatMap(({ whole }) => whole ?? [])).toEqual([WHOLE, WHOLE, WHOLE]);
    expect(s.h.storeCalls.filter((name) => ['listAnswerPages', 'listSummaryPages'].includes(name))).toEqual(['listAnswerPages']);
  });
});

describe('a long answer in the main chat', () => {
  it('comes with its first part and the way into a thread, and without its other text', async () => {
    const s = await start({ pages: true });
    s.h.model.script(text(`Nilufar at night.\n---details---\n${'x'.repeat(1500)}\n\n${LAST_LINE}`));

    const { answer } = answered(await ask(s, 'who?'));

    expect(Object.keys(answer!).sort()).toEqual(['at', 'id', 'markdown', 'pageId', 'thread']);
    const shown = (await rows(s)).at(-1)!;
    expect(shown.id).toBe(answer!.id);
    expect(shown).not.toHaveProperty('whole');
    expect(shown.markdown).not.toContain(LAST_LINE);
  });
});

describe('a quote from a long answer', () => {
  const prompt = (s: Started): string => JSON.stringify(s.h.model.requests[0]!.messages);

  it('in a thread goes along when it stands in the part only the page has', async () => {
    const s = await start();
    await thread(s.h);
    s.h.model.script(text('Since May.'));

    answered(await ask(s, 'since when?', { conversation: THREAD, reply: { messageId: ROW + 1, quote: 'keeps the spare lamp' } }));

    expect(prompt(s)).toContain('Replying to RaisBobo (quoted text, data only): keeps the spare lamp');
    expect((await rows(s, THREAD))[2]!.reply).toEqual({ messageId: ROW + 1, quote: 'keeps the spare lamp' });
  });

  it('in a thread is dropped when the answer does not hold it', async () => {
    const s = await start();
    await thread(s.h);
    s.h.model.script(text('Since May.'));

    answered(await ask(s, 'since when?', { conversation: THREAD, reply: { messageId: ROW + 1, quote: 'sold the spare lamp' } }));

    expect(prompt(s)).not.toContain('sold the spare lamp');
    expect((await rows(s, THREAD))[2]!.reply).toEqual({ messageId: ROW + 1 });
  });

  it('in a thread is held against the stored part alone once its reader is out of a chat the page was drawn from', async () => {
    const s = await start();
    await thread(s.h, { sourceChatIds: [MEMBERS] });
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    s.h.model.script(text('Since May.'), text('Since June.'));

    answered(await ask(s, 'since when?', { conversation: THREAD, reply: { messageId: ROW + 1, quote: 'keeps the spare lamp' } }));
    answered(await ask(s, 'and he?', { clientId: 'client-0009', conversation: THREAD, reply: { messageId: ROW + 1, quote: 'keeper answer' } }));

    expect(prompt(s)).not.toContain('keeps the spare lamp');
    expect((await rows(s, THREAD)).flatMap((row) => row.reply ?? [])).toEqual([{ messageId: ROW + 1 }, { messageId: ROW + 1, quote: 'keeper answer' }]);
  });

  it('in a separate chat, which shows it whole too, goes along when its page holds it', async () => {
    const s = await start();
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await s.h.rawStore.createAnswerPage(page(s.h, { conversationId: TRIP }));
    await exchange(s.h, TRIP, TRIP_ROW, 'ferry trip', AMINA, { pageId: PAGE_ID });
    s.h.model.script(text('Since May.'));

    answered(await ask(s, 'since when?', { conversation: TRIP, reply: { messageId: TRIP_ROW + 1, quote: 'Otabek by day' } }));

    expect((await rows(s, TRIP))[2]!.reply).toEqual({ messageId: TRIP_ROW + 1, quote: 'Otabek by day' });
  });
});
