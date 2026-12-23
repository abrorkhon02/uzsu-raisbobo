import { describe, expect, it, vi } from 'vitest';
import type { AnswerPage } from '../../src/store/types';
import { privateText } from '../helpers/telegram';
import type { Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { TG } from '../helpers/harness';
import { AMINA, answered, ask, call, chat, exchange, failLookups, MAIN_ROW, MEMBERS, page, start, started, TRIP } from '../helpers/webConversations';

// Whole answers in the main chat through the web calls: what comes with a send and with the history, and when the way
// into a thread stands under an answer.

const FOUR = '- one\n- two\n- three\n- four';
/** A page of `length` characters as its reader sees them, with a list of four items at its end. */
const listed = (length: number): string => `${'x'.repeat(length - 19)}\n\n${FOUR}`;
const id = (n: number): string => `whole-page-00000000${String(n).padStart(3, '0')}`;

interface Shown {
  id: number;
  role: string;
  markdown: string;
  pageId?: string;
  whole?: string;
  thread?: string;
  unproven?: true;
  sources?: { title: string }[];
  marks?: unknown;
  reply?: { messageId: number; quote?: string };
}
async function rows(s: Started, body: object = {}): Promise<Shown[]> {
  const res = await call(s, 'history', body);
  expect(res.status).toBe(200);
  return (JSON.parse(res.body) as { rows: Shown[] }).rows;
}
const answers = async (s: Started, body?: object): Promise<Shown[]> => (await rows(s, body)).filter(({ role }) => role === 'rais');
const threads = async (s: Started, body?: object) => (await answers(s, body)).map(({ thread }) => thread);

/** The `n`th exchange of Amina's main chat, whose answer has a page. */
async function paged(s: Started, n: number, markdown: string, over: Partial<AnswerPage> = {}): Promise<number> {
  await s.h.rawStore.createAnswerPage(page(s.h, { id: id(n), markdown, ...over }));
  await exchange(s.h, null, MAIN_ROW + 2 * n, `lamp ${n}`, AMINA, { pageId: id(n) });
  return MAIN_ROW + 2 * n + 1;
}
/** What the model writes for an answer of these two parts. */
const model = (summary: string, details: string) => text(`${summary}\n---details---\n${details}`);
const TABLE = `| Hall | Seats |\n| --- | --- |\n${Array.from({ length: 20 }, (_, i) => `| Hall ${i} | seats ${i} |`).join('\n')}`;

describe('an answer given in the main chat', () => {
  it('comes whole with a table, now and in every later history', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', TABLE));

    const { answer } = answered(await ask(s, 'which hall?'));

    expect(answer).toMatchObject({ markdown: 'Hall B is free.', whole: `Hall B is free.\n\n${TABLE}` });
    expect(answer).not.toHaveProperty('thread');
    expect((await answers(s))[0]).toMatchObject({ id: answer!.id, whole: `Hall B is free.\n\n${TABLE}` });
  });

  it.each([
    [1200, undefined],
    [1201, 'button'],
  ])('of %i characters has the way into a thread: %s', async (length, thread) => {
    const s = await start({ pages: true });
    // "Hall B is free." and the line break take 16 of them.
    s.h.model.script(model('Hall B is free.', 'x'.repeat(length - 16)));

    const { answer } = answered(await ask(s, 'which hall?')) as unknown as { answer: Shown };

    expect(answer.thread).toBe(thread);
    expect((answer.whole ?? answer.markdown).includes('xxx')).toBe(thread === undefined);
    expect(await threads(s)).toEqual([thread]);
  });

  it('is offered a thread when it is complex, and the next one is not', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', listed(700)), model('Hall C is free.', listed(700)), model('Hall D is free.', listed(700)));

    const given: unknown[] = [];
    for (const n of [1, 2, 3]) given.push((answered(await ask(s, 'which hall?', { clientId: `client-000${n}` })).answer as unknown as Shown).thread);

    expect(given).toEqual(['offer', undefined, 'offer']);
    expect(await threads(s)).toEqual(['offer', undefined, 'offer']);
  });

  it('is offered a thread again once one was started from the offer before, whose own offer goes', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', listed(700)), text('At nine.'), model('Hall C is free.', listed(700)));
    const first = answered(await ask(s, 'which hall?')).answer!;
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);
    await started(s, 'since when?', { clientId: 'client-0002', new: 'thread', messageId: first.id });
    s.h.now.value = new Date(s.h.now.value.getTime() + 60_000);

    const { answer } = answered(await ask(s, 'which other hall?', { clientId: 'client-0003' })) as unknown as { answer: Shown };

    expect(answer.thread).toBe('offer');
    expect(await threads(s)).toEqual([undefined, 'offer']);
  });

  it('still comes when what stands before it cannot be read', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', listed(700)));
    vi.spyOn(s.h.app.answerDeps.store, 'listConversations').mockRejectedValue(new Error('database down'));

    expect(answered(await ask(s, 'which hall?')).answer!.markdown).toContain('Hall B is free.');
  });
});

describe('an answer given outside the main chat', () => {
  it('comes whole at any length and without a way into a thread', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    s.h.model.script(model('Hall B is free.', listed(1600)), model('Hall C is free.', listed(700)));

    const long = answered(await ask(s, 'which hall?', { conversation: TRIP })).answer!;
    answered(await ask(s, 'which other?', { conversation: TRIP, clientId: 'client-0002' }));

    expect(long.whole).toBe(`Hall B is free.\n\n${listed(1600)}`);
    expect(long).not.toHaveProperty('thread');
    const shown = await answers(s, { conversation: TRIP });
    expect(shown[0]!.whole).toBe(`Hall B is free.\n\n${listed(1600)}`);
    expect(shown.map(({ thread }) => thread)).toEqual([undefined, undefined]);
  });
});

describe('the history of the main chat', () => {
  it('has neither text nor button for a page that is gone', async () => {
    const s = await start();
    await paged(s, 1, listed(1300));
    await paged(s, 2, 'Short and whole.');
    expect((await answers(s)).map(({ whole, thread }) => [whole, thread])).toEqual([[undefined, 'button'], ['Short and whole.', undefined]]);

    await s.h.rawStore.deleteAnswerPage(id(1));
    await s.h.rawStore.deleteAnswerPage(id(2));

    expect((await answers(s)).map(({ whole, thread }) => [whole, thread])).toEqual([[undefined, undefined], [undefined, undefined]]);
  });

  it('offers no thread by the stored part of an answer whose page is gone', async () => {
    const s = await start();
    const row = { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 900, senderId: AMINA, senderName: 'Amina', text: 'Which hall?' });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 901, senderId: null, senderName: 'RaisBobo', text: listed(700), answer: { replyTo: 900, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, pageId: id(1) } });

    const [shown] = await answers(s);

    expect(shown!.markdown).toBe(listed(700));
    expect(shown).not.toHaveProperty('thread');
  });

  it('has neither for a page closed to its reader, on the very next read', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await paged(s, 1, 'Short and whole.', { sourceChatIds: [MEMBERS] });
    await paged(s, 2, listed(1300), { sourceChatIds: [MEMBERS] });
    expect((await answers(s)).map(({ whole, thread }) => [whole, thread])).toEqual([['Short and whole.', undefined], [undefined, 'button']]);

    s.h.tg.setStatus(MEMBERS, AMINA, 'left');

    expect((await answers(s)).map(({ whole, thread }) => [whole, thread])).toEqual([[undefined, undefined], [undefined, undefined]]);
  });

  it('leaves a page that could not be judged unproven', async () => {
    const s = await start();
    await paged(s, 1, 'Short and whole.', { sourceChatIds: [MEMBERS] });
    failLookups(s.h, MEMBERS);

    const [shown] = await answers(s);

    expect(shown).toMatchObject({ markdown: 'lamp 1 answer', unproven: true });
    expect(shown).not.toHaveProperty('whole');
  });

  it('offers a thread on an answer without a page', async () => {
    const s = await start();
    const row = { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 900, senderId: AMINA, senderName: 'Amina', text: 'Which hall?' });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 901, senderId: null, senderName: 'RaisBobo', text: listed(700), answer: { replyTo: 900, askerId: AMINA, tier: 'exec', rank: 'exec', card: false } });

    const [shown] = await answers(s);

    expect(shown).toMatchObject({ markdown: listed(700), thread: 'offer' });
    expect(shown).not.toHaveProperty('whole');
  });

  it('gives an older page of itself the offers the whole has, with one read of answer pages', async () => {
    const s = await start();
    const ids = [await paged(s, 1, listed(700)), await paged(s, 2, listed(700)), await paged(s, 3, listed(700))];
    const [, , third] = await answers(s);
    s.h.storeCalls.length = 0;

    // Read again from the second answer on: the first, which had the offer, is not among the rows.
    const cut = await s.h.rawStore.getChatMessage(AMINA, null, ids[1]!);
    const from = { at: cut!.date.toISOString(), id: ids[1]! };

    expect((await answers(s, { from })).map(({ id: shown, thread }) => [shown, thread])).toEqual([[ids[1], undefined], [ids[2], 'offer']]);
    expect(third!.thread).toBe('offer');
    expect(s.h.storeCalls.filter((name) => ['listAnswerPages', 'listSummaryPages', 'getAnswerPage'].includes(name))).toEqual(['listAnswerPages']);
  });

  it('numbers the sources of an answer shown whole by the places in its whole text', async () => {
    const s = await start();
    await s.h.rawStore.createAnswerPage(page(s.h, { id: id(1), markdown: 'The hall is free.\n\nIt seats 120.' }));
    const sources = [
      { title: 'Seats', url: 'https://example.org/seats', pageMarks: [32] },
      { title: 'Halls', url: 'https://example.org/halls', marks: [16], pageMarks: [16] },
    ];
    const row = { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 900, senderId: AMINA, senderName: 'Amina', text: 'Which hall?' });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: 901, senderId: null, senderName: 'RaisBobo', text: 'The hall is free.', answer: { replyTo: 900, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, pageId: id(1), sources } });

    const [shown] = await answers(s);

    expect(shown!.whole).toBe('The hall is free.\n\nIt seats 120.');
    expect(shown!.sources!.map(({ title }) => title)).toEqual(['Halls', 'Seats']);
    expect(JSON.stringify(shown!.marks)).toContain('32');
  });
});

describe('a quote from an answer of the main chat shown whole', () => {
  it('goes along when only the whole text holds it, and is dropped when that does not', async () => {
    const s = await start();
    const messageId = await paged(s, 1, 'lamp 1 answer\n\nOtabek keeps the **spare lamp** in the cellar.');
    s.h.model.script(text('Since May.'), text('Since June.'));

    answered(await ask(s, 'since when?', { reply: { messageId, quote: 'keeps the spare lamp' } }));
    answered(await ask(s, 'and he?', { clientId: 'client-0002', reply: { messageId, quote: 'sold the spare lamp' } }));

    expect((await rows(s)).flatMap(({ reply }) => reply ?? [])).toEqual([{ messageId, quote: 'keeps the spare lamp' }, { messageId }]);
  });
});

describe('the same answer in Telegram', () => {
  it('of 1,300 characters is sent whole and without a page', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', `${'x'.repeat(1270)} the end`));

    await s.h.send(privateText(TG.amina, 'Which hall?'));

    expect((await answers(s))[0]).not.toHaveProperty('pageId');
    expect((await answers(s))[0]!.markdown).toContain('the end');
  });
});
