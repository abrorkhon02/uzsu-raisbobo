import { describe, expect, it, vi } from 'vitest';
import { answerTurn, openFollowUp } from '../../src/bot/answerTurn';
import type { AnswerPage } from '../../src/store/types';
import { privateChat, privateText, voiceMessage } from '../helpers/telegram';
import type { Started } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, TG } from '../helpers/harness';
import { AMINA, answered, ask, call, chat, DAY, exchange, failLookups, MAIN_ROW, MEMBER, MEMBERS, open, page, PAGE_ID, start, started, TRIP } from '../helpers/webConversations';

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
  firstPart?: string;
  thread?: string;
  unproven?: true;
  sources?: { title: string }[];
  marks?: unknown;
  reply?: { messageId: number; quote?: string };
}
async function rows(s: Started, body: object = {}, userId = AMINA): Promise<Shown[]> {
  const res = await call(s, 'history', body, userId);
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

    expect(answer).toMatchObject({ markdown: `Hall B is free.\n\n${TABLE}` });
    for (const field of ['thread', 'firstPart', 'pageId']) expect(answer).not.toHaveProperty(field);
    expect((await answers(s))[0]).toMatchObject({ id: answer!.id, markdown: `Hall B is free.\n\n${TABLE}` });
  });

  it.each([
    [1200, undefined, undefined],
    [1201, 'button', 'Hall B is free.…'],
  ])('of %i characters has the way into a thread %s and the first part %s', async (length, thread, firstPart) => {
    const s = await start({ pages: true });
    // "Hall B is free." and the line break take 16 of them.
    s.h.model.script(model('Hall B is free.', 'x'.repeat(length - 16)));

    const { answer } = answered(await ask(s, 'which hall?')) as unknown as { answer: Shown };

    expect(answer.thread).toBe(thread);
    expect(answer.firstPart).toBe(firstPart);
    expect((await answers(s)).map((row) => [row.thread, row.firstPart])).toEqual([[thread, firstPart]]);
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

describe('a long answer in the main chat without a page', () => {
  const REST = `${'x'.repeat(1270)} the end`;
  const give = async (s: Started): Promise<Shown> => {
    s.h.model.script(model('Hall B is free.', REST));
    return answered(await ask(s, 'which hall?')).answer as unknown as Shown;
  };

  it('opens a thread with the whole of it on top', async () => {
    const s = await start({ pages: true });
    const given = await give(s);
    s.h.model.script(text('At nine.'));

    const { conversation } = answered(await ask(s, 'since when?', { clientId: 'client-0002', new: 'thread', messageId: given.id }));

    const res = await call(s, 'history', { conversation: conversation!.id });
    expect((JSON.parse(res.body) as { conversation: { origin: string } }).conversation.origin).toBe(`Hall B is free.\n\n${REST}`);
  });

  it('keeps a quote from the part that only its thread shows', async () => {
    const s = await start({ pages: true });
    const given = await give(s);
    s.h.model.script(text('Yes.'));

    answered(await ask(s, 'really?', { clientId: 'client-0002', reply: { messageId: given.id, quote: 'the end' } }));

    expect((await rows(s)).flatMap(({ reply }) => reply ?? [])).toEqual([{ messageId: given.id, quote: 'the end' }]);
  });

  it('is cut at a word when it is one long paragraph', async () => {
    const s = await start({ pages: true });
    s.h.model.script(text('seats '.repeat(300).trim()));

    const { answer } = answered(await ask(s, 'which hall?'));

    expect(answer).toMatchObject({ firstPart: `${'seats '.repeat(99).trim()}…`, thread: 'button' });
  });

  it('starts with the text under its heading, not with the heading alone', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('## Hall costs\n\nHall B costs 200 euros a day.', `${'x'.repeat(1290)} the end`));

    expect(answered(await ask(s, 'which hall?')).answer).toMatchObject({ firstPart: '## Hall costs\n\nHall B costs 200 euros a day.…', thread: 'button' });
  });
});

describe('the page of an answer in the main chat', () => {
  it.each([
    [1500, false],
    [1501, true],
  ])('of %i characters is stored: %s', async (length, stored) => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', 'x'.repeat(length - 15)));

    expect(answered(await ask(s, 'which hall?')).answer!.pageId !== undefined).toBe(stored);
  });

  it('is not stored for an answer shown whole whose addresses alone make it long', async () => {
    const s = await start({ pages: true });
    const address = `https://www.notion.so/${'y'.repeat(700)}`;
    s.h.model.script(model('Hall B is free.', `[One](${address}), [two](${address}) and [three](${address}).${' More words.'.repeat(30)}`));

    const { answer } = answered(await ask(s, 'which hall?'));

    expect(answer).not.toHaveProperty('pageId');
    expect(answer!.markdown.split(address)).toHaveLength(4);
    expect(answer!.markdown).toMatch(/More words\.$/);
  });

  it('is stored also for a short table drawn from the page of other chats, and closes with them', async () => {
    const s = await start({ pages: true });
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { sourceChatIds: [MEMBERS] }));
    s.h.model.script(model('Hall B is free.', TABLE));

    const { pageId } = answered(await ask(s, 'which hall?', { pageId: PAGE_ID })).answer!;
    expect((await open(s, pageId!)).status).toBe(200);
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');

    expect((await open(s, pageId!)).status).toBe(403);
  });
});

describe('an answer drawn from a page that can close', () => {
  const END = 'the far end';
  const LONG = `${'word '.repeat(255)}${END}`;
  const FROM_CHATS: Partial<AnswerPage> = { sourceChatIds: [MEMBERS] };
  const FROM_GROUP: Partial<AnswerPage> = { chatId: MEMBERS, posted: true, requiredTier: 'member' };
  const cases = [
    ['1,300 characters', 'other chats', 'the main chat', LONG, FROM_CHATS, null],
    ['1,300 characters', 'other chats', 'a separate chat', LONG, FROM_CHATS, TRIP],
    ['1,300 characters', 'a group', 'the main chat', LONG, FROM_GROUP, null],
    ['1,300 characters', 'a group', 'a separate chat', LONG, FROM_GROUP, TRIP],
    ['a short table', 'other chats', 'the main chat', `${TABLE}\n\n${END}`, FROM_CHATS, null],
    ['a short table', 'other chats', 'a separate chat', `${TABLE}\n\n${END}`, FROM_CHATS, TRIP],
    ['a short table', 'a group', 'the main chat', `${TABLE}\n\n${END}`, FROM_GROUP, null],
    ['a short table', 'a group', 'a separate chat', `${TABLE}\n\n${END}`, FROM_GROUP, TRIP],
  ] as const;

  /** Amina, in the members group, gets this answer to a question about that page. */
  async function drawn(reply: ReturnType<typeof text>, from: Partial<AnswerPage>, conversationId: string | null) {
    const s = await start({ pages: true });
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await s.h.rawStore.createAnswerPage(page(s.h, from));
    s.h.model.script(reply);
    const deps = s.h.app.answerDeps;
    const followUp = await openFollowUp(deps, AMINA, PAGE_ID, () => s.h.now.value);
    if (typeof followUp === 'string') throw new Error(followUp);
    const result = await answerTurn(deps, { userId: AMINA, conversationId, senderName: 'Amina', text: 'which hall?', claim: { counted: false }, followUp });
    if (result.kind !== 'answered' || result.answer === null) throw new Error(result.kind);
    return { s, answer: result.answer };
  }

  async function give(details: string, from: Partial<AnswerPage>, conversationId: string | null): Promise<{ s: Started; body: object; answerId: number }> {
    const { s, answer } = await drawn(model('Hall B is free.', details), from, conversationId);
    const body = conversationId === null ? {} : { conversation: conversationId };
    expect((await answers(s, body)).at(-1)!.whole ?? (await open(s, answer.pageId!)).body).toContain(END);
    return { s, body, answerId: answer.id };
  }

  /** `row`: whether the row is still open to its reader, so that the history shows its text and the model finds it. */
  async function expectGone({ s, body, answerId }: Awaited<ReturnType<typeof give>>, row: boolean): Promise<void> {
    const history = await call(s, 'history', body);
    expect(history.body.includes('Hall B is free.')).toBe(row);
    expect(history.body).not.toContain(END);
    // After 31 days the model reads the row only when it searches for it.
    s.h.model.script(tool('search_chat_memory', { query: 'Hall' }), text('No.'));
    answered(await ask(s, 'and what else?', { ...body, clientId: 'client-0002' }));
    const heard = JSON.stringify(s.h.model.requests.at(-1));
    expect(heard.includes('Hall B is free.')).toBe(row);
    expect(heard).not.toContain(END);
    expect((await call(s, 'post', { ...body, answerId, targetChatId: GROUP_ID })).status).toBe(403);
    expect(s.h.tg.messagesTo(GROUP_ID)).toEqual([]);
  }

  it.each([
    [1200, false],
    [1201, true],
  ])('of %i characters without a table is stored as a page: %s', async (length, stored) => {
    // "Hall B is free." and the line break take 16 of them.
    const { answer } = await drawn(model('Hall B is free.', 'x'.repeat(length - 16)), FROM_GROUP, TRIP);

    expect(answer.pageId !== undefined).toBe(stored);
  });

  it.each(cases)('of %s from %s in %s is gone from the history and from what the model reads once its reader left the group', async (_what, _from, _where, details, from, conversationId) => {
    const given = await give(details, from, conversationId);

    given.s.h.tg.setStatus(MEMBERS, AMINA, 'left');

    await expectGone(given, false);
  });

  it('hands its chats to the page Post to chat makes of it', async () => {
    const { s, answer } = await drawn(model('Hall B is free.', 'word '.repeat(900)), FROM_CHATS, TRIP);

    expect((await call(s, 'post', { conversation: TRIP, answerId: answer.id, targetChatId: GROUP_ID })).status).toBe(200);

    const sent = JSON.stringify(s.h.tg.messagesTo(GROUP_ID).at(-1)!.payload);
    expect(await s.h.rawStore.getAnswerPage(/startapp=([A-Za-z0-9_-]{22})/.exec(sent)![1]!)).toMatchObject({ chatId: GROUP_ID, posted: true, sourceChatIds: [MEMBERS] });
  });

  it.each(cases)('of %s from %s in %s is only its first part after 31 days', async (_what, _from, _where, details, from, conversationId) => {
    const given = await give(details, from, conversationId);

    given.s.h.now.value = new Date(given.s.h.now.value.getTime() + 31 * DAY);

    await expectGone(given, true);
  });
});

describe('what Rais remembers of an answer shown in the app', () => {
  /** Whether the last question reached the model with these words. */
  const heard = (s: Started, words: string): boolean => JSON.stringify(s.h.model.requests.at(-1)).includes(words);

  it('is the table of a short answer in the main chat', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', TABLE), text('Seven.'));
    answered(await ask(s, 'which hall?'));

    answered(await ask(s, 'and row seven?', { clientId: 'client-0002' }));

    expect(heard(s, '| Hall 7 | seats 7 |')).toBe(true);
  });

  it('is the end of a long answer in a separate chat', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    s.h.model.script(model('Hall B is free.', `${'x'.repeat(2970)} the far end`), text('Yes.'));
    answered(await ask(s, 'which hall?', { conversation: TRIP }));

    answered(await ask(s, 'really?', { conversation: TRIP, clientId: 'client-0002' }));

    expect(heard(s, 'the far end')).toBe(true);
  });

  it('is the end of an answer of 1,300 characters in the main chat, also after 31 days', async () => {
    const s = await start({ pages: true });
    s.h.model.script(model('Hall B is free.', `${'x'.repeat(1270)} the far end`), text('Yes.'), text('Still.'));
    const { answer } = answered(await ask(s, 'which hall?'));
    answered(await ask(s, 'really?', { clientId: 'client-0002' }));
    expect(heard(s, 'the far end')).toBe(true);

    s.h.now.value = new Date(s.h.now.value.getTime() + 31 * DAY);
    await s.h.rawStore.purgeAnswerPages(s.h.now.value, new Date(0), s.h.now.value);
    answered(await ask(s, 'and now?', { clientId: 'client-0003', reply: { messageId: answer!.id } }));

    expect(heard(s, 'the far end')).toBe(true);
    expect((await answers(s))[0]!.markdown).toMatch(/the far end$/);
  });
});

describe('Post to chat of a long answer without a page', () => {
  it('gives the group its first part and a page of its own with the whole answer under the question', async () => {
    const s = await start({ pages: true });
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const details = `${'word '.repeat(900)}the far end`;
    s.h.model.script(model('Hall B is free.', details));
    const { answer } = answered(await ask(s, 'which hall?', { conversation: TRIP }));

    expect((await call(s, 'post', { conversation: TRIP, answerId: answer!.id, targetChatId: GROUP_ID })).status).toBe(200);

    const sent = s.h.tg.messagesTo(GROUP_ID).at(-1)!.payload;
    const pageId = /startapp=([A-Za-z0-9_-]{22})/.exec(JSON.stringify(sent))![1]!;
    expect(sent.text).toContain('Hall B is free.');
    expect(sent.text).not.toContain('the far end');
    expect(await s.h.rawStore.getAnswerPage(pageId)).toMatchObject({ chatId: GROUP_ID, posted: true, question: 'which hall?', markdown: `Hall B is free.\n\n${details}` });
  });
});

describe('the page Post to chat makes of an answer without one', () => {
  it.each([
    ['[voice message] which hall?', 'which hall?'],
    ['[PDF: plan.pdf]\n[photo]\nwhich hall?', 'which hall?'],
    ['[PDF: plan.pdf]', 'What is this?'],
    ['which hall?\n[PDF: plan.pdf]', 'which hall?'],
    ['which hall?\n[photo]', 'which hall?'],
    ['which hall?\n[voice message] the big one', 'which hall?\nthe big one'],
    ['[forwarded from Bek] my salary is 900', 'What is this?'],
    ['[forwarded from Bek] my salary is 900\n[PDF: contract.pdf]', 'What is this?'],
    ['[forwarded from Bek] [voice message] my salary is 900\nplease keep it quiet', 'What is this?'],
  ])('is headed for the question %j with %j', async (stored, heading) => {
    const s = await start({ pages: true });
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const row = { chatId: AMINA, conversationId: TRIP, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.recordChatMessage({ ...row, messageId: MAIN_ROW, senderId: AMINA, senderName: 'Amina', text: stored });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: MAIN_ROW + 1, senderId: null, senderName: 'RaisBobo', text: `Hall B is free.\n\n${'word '.repeat(400)}`, answer: { replyTo: MAIN_ROW, askerId: AMINA, tier: 'exec', rank: 'exec', card: false } });

    expect((await call(s, 'post', { conversation: TRIP, answerId: MAIN_ROW + 1, targetChatId: GROUP_ID })).status).toBe(200);

    const pageId = /startapp=([A-Za-z0-9_-]{22})/.exec(JSON.stringify(s.h.tg.messagesTo(GROUP_ID).at(-1)!.payload))![1]!;
    expect((await s.h.rawStore.getAnswerPage(pageId))!.question).toBe(heading);
  });
});

describe('Post to chat', () => {
  /** What the group got of a stored answer: its texts, and whether a page came with it. */
  async function posted(s: Started, answerId: number, body: object, userId = AMINA, targetChatId = GROUP_ID): Promise<{ texts: unknown[]; paged: boolean }> {
    s.h.tg.setStatus(targetChatId, userId, 'member');
    expect((await call(s, 'post', { ...body, answerId, targetChatId }, userId)).status).toBe(200);
    const sent = s.h.tg.messagesTo(targetChatId).map(({ payload }) => payload);
    return { texts: sent.map((payload) => payload.text), paged: JSON.stringify(sent).includes('startapp=') };
  }
  /** A stored exchange with this answer, which has no page; Amina's unless another asker is given. */
  async function stored(s: Started, conversationId: string | null, answer: string, askerId = AMINA, tier: 'exec' | 'member' = 'exec'): Promise<number> {
    const row = { chatId: askerId, conversationId, threadId: null, chatTitle: null, date: s.h.now.value };
    await s.h.rawStore.recordChatMessage({ ...row, messageId: MAIN_ROW, senderId: askerId, senderName: 'Amina', text: 'which hall?' });
    await s.h.rawStore.recordChatMessage({ ...row, messageId: MAIN_ROW + 1, senderId: null, senderName: 'RaisBobo', text: answer, answer: { replyTo: MAIN_ROW, askerId, tier, rank: tier, card: false } });
    return MAIN_ROW + 1;
  }

  it('gives the group the same first part as the main chat shows, an opinion with its TL;DR', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const opinion = () => model('TL;DR\n\nTake Hall B, it is the bigger one.', `${'x'.repeat(1600)} the end`);
    s.h.model.script(opinion());
    const { answer } = answered(await ask(s, 'which hall?', { conversation: TRIP }));

    expect(await posted(s, answer!.id, { conversation: TRIP })).toEqual({ texts: ['TL;DR\n\nTake Hall B, it is the bigger one.…'], paged: true });
  });

  it('stores no page of an answer with a code block, which may be a code answer', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const answerId = await stored(s, TRIP, `The scan checks the pass.\n\n\`\`\`ts\nconst seat = 1;\n\`\`\`\n\n${'word '.repeat(400)}the end`);

    const { texts, paged } = await posted(s, answerId, { conversation: TRIP });

    expect(paged).toBe(false);
    expect(texts.join('\n')).toContain('the end');
  });

  it('stores no page of a long answer from Telegram that has none there, whose code would show no block', async () => {
    const s = await start({ pages: true });
    const answerId = await stored(s, null, `The scan checks the pass.\n\nconst seat = 1;\n\n${'word '.repeat(400)}the end`);

    const { texts, paged } = await posted(s, answerId, {});

    expect(paged).toBe(false);
    expect(texts.join('\n')).toContain('the end');
  });

  it('gives an exec group the last words of an answer without a page that is longer than 3,000 characters', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const answerId = await stored(s, TRIP, `Run this.\n\n\`\`\`\nnpm run fair\n\`\`\`\n\n${'open the hall\n'.repeat(220)}and lock the doors at nine.`);

    const { texts, paged } = await posted(s, answerId, { conversation: TRIP });

    expect(paged).toBe(false);
    expect(String(texts.at(-1))).toMatch(/open the hall\nand lock the doors at nine\.<\/blockquote>$/);
  });

  it('gives a member group the last words of an answer from Telegram that is longer than 1,200 characters', async () => {
    const s = await start({ pages: true });
    const answerId = await stored(s, null, `Run this.\n\n${'open the hall\n'.repeat(90)}and lock the doors at nine.`, MEMBER, 'member');

    const { texts, paged } = await posted(s, answerId, {}, MEMBER, MEMBERS);

    expect(paged).toBe(false);
    expect(String(texts.at(-1))).toMatch(/open the hall\nand lock the doors at nine\.<\/blockquote>$/);
  });

  it('keeps a code block a code block in both messages when it is split between them', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const lines = Array.from({ length: 300 }, (_, i) => `  seat(${1000 + i}, "b");`);
    const answerId = await stored(s, TRIP, `Run this.\n\n\`\`\`\n${lines.join('\n')}\n\`\`\``);

    const { texts } = await posted(s, answerId, { conversation: TRIP });

    expect(texts).toHaveLength(2);
    const [first, second] = texts.map(String);
    expect(first).toMatch(/<pre> {2}seat\(1000, "b"\);\n[^<]*<\/pre><\/blockquote>$/);
    expect(second).toMatch(/^<blockquote expandable><pre> {2}seat\([^<]* {2}seat\(1299, "b"\);<\/pre><\/blockquote>$/);
    expect(texts.join('').match(/seat\(/g)).toHaveLength(300);
  });

  it('says that only a part went out when Telegram stops it after the first message', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    const answerId = await stored(s, TRIP, `Run this.\n\n\`\`\`\n${'open the hall\n'.repeat(500)}\`\`\``);
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    s.h.tg.failNext('sendMessage', 403, 'Forbidden: bot was kicked', GROUP_ID, 1);

    const { status, body } = await call(s, 'post', { conversation: TRIP, answerId, targetChatId: GROUP_ID }, AMINA);

    expect([status, body]).toEqual([200, '{"state":"partial"}']);
  });
});

describe('a thread under the answer to a forwarded message', () => {
  it('is not named with the words of that message', async () => {
    const s = await start({ pages: true });
    s.h.model.script(text('It is about pay.'), text('Yes.'));
    await s.h.send(privateText(TG.amina, 'my salary is 900', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
    const [answer] = await answers(s);

    const { conversation } = answered(await ask(s, 'really?', { new: 'thread', messageId: answer!.id }));

    expect(conversation!.title).toBe('Question about a file');
  });
});

describe('a thread under the answer to a sent audio file', () => {
  it('is not named with what is said in it, by its message or by its page', async () => {
    const s = await start({ pages: true, transcribe: () => Promise.resolve({ text: 'my salary is 900' }) });
    s.h.tg.addFile('a1', Buffer.from('OggS-audio'));
    s.h.model.script(text(`The hall is free.\n\n${'It seats 120 people.\n\n'.repeat(250)}`), text('Yes.'));
    await s.h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'a1', duration: 5 }, undefined, {}, 'audio'));
    const [answer] = await answers(s);
    expect((await s.h.rawStore.getAnswerPage(answer!.pageId!))!.question).toBe('What is this?');
    const shown = (await rows(s)).find(({ role }) => role === 'user')!;
    expect(shown.markdown).toBe('[voice message] my salary is 900');

    const { conversation } = answered(await ask(s, 'really?', { new: 'thread', messageId: answer!.id }));

    expect(conversation!.title).toBe('What is this?');
  });
});

describe('an answer given outside the main chat', () => {
  it('comes whole at any length and without a way into a thread', async () => {
    const s = await start({ pages: true });
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    s.h.model.script(model('Hall B is free.', listed(1600)), model('Hall C is free.', listed(700)));

    const long = answered(await ask(s, 'which hall?', { conversation: TRIP })).answer!;
    answered(await ask(s, 'which other?', { conversation: TRIP, clientId: 'client-0002' }));

    expect(long.markdown).toBe(`Hall B is free.\n\n${listed(1600)}`);
    for (const field of ['thread', 'firstPart', 'pageId']) expect(long).not.toHaveProperty(field);
    const shown = await answers(s, { conversation: TRIP });
    expect(shown[0]!.markdown).toBe(`Hall B is free.\n\n${listed(1600)}`);
    expect(shown.map(({ thread, firstPart }) => [thread, firstPart])).toEqual([[undefined, undefined], [undefined, undefined]]);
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

  it('asks Telegram once whether its reader is in a group, for their tier and for the pages drawn from it', async () => {
    const s = await start();
    for (const n of [1, 2]) {
      await s.h.rawStore.createAnswerPage(page(s.h, { id: id(n), chatId: MEMBER, askerId: MEMBER, requiredTier: 'member', markdown: 'Short and whole.', sourceChatIds: [MEMBERS] }));
      await exchange(s.h, null, MAIN_ROW + 2 * n, `lamp ${n}`, MEMBER, { rank: 'member', pageId: id(n) });
    }
    s.h.tg.calls.length = 0;

    expect((await rows(s, {}, MEMBER)).flatMap(({ whole }) => whole ?? [])).toEqual(['Short and whole.', 'Short and whole.']);

    expect(s.h.tg.calls.filter(({ method, payload }) => method === 'getChatMember' && payload['chat_id'] === MEMBERS)).toHaveLength(1);
  });

  it('takes the offer away when a thread was started from the page itself', async () => {
    const s = await start();
    await paged(s, 1, listed(700));
    expect(await threads(s)).toEqual(['offer']);

    await s.h.rawStore.createConversation({ id: TRIP, userId: AMINA, kind: 'thread', title: 'Lamp', originPageId: id(1), originMessageId: null, parentConversationId: null, createdAt: s.h.now.value });

    expect(await threads(s)).toEqual([undefined]);
  });

  it('passes over a card between two answers when it looks for an ignored offer', async () => {
    const s = await start();
    await paged(s, 1, listed(700));
    await exchange(s.h, null, MAIN_ROW + 4, 'invite', AMINA, { card: true });
    await paged(s, 3, listed(700));

    expect(await threads(s)).toEqual(['offer', undefined, undefined]);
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
    expect(shown!.marks).toEqual([{ at: 16, n: 1 }, { at: 32, n: 2 }]);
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

describe('a quote that nothing shown can tell', () => {
  it('goes along as sent from a long answer in the main chat, also once its page is closed', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    const messageId = await paged(s, 1, listed(1300), { sourceChatIds: [MEMBERS] });
    s.h.model.script(text('Since May.'), text('Since June.'));

    answered(await ask(s, 'since when?', { reply: { messageId, quote: 'words of its first part' } }));
    s.h.tg.setStatus(MEMBERS, AMINA, 'left');
    answered(await ask(s, 'and he?', { clientId: 'client-0002', reply: { messageId, quote: 'words once shown' } }));

    expect((await rows(s)).flatMap(({ reply }) => reply ?? [])).toEqual([{ messageId, quote: 'words of its first part' }, { messageId, quote: 'words once shown' }]);
  });

  it('goes along as sent in a separate chat while Telegram does not say whether the page is open', async () => {
    const s = await start();
    s.h.tg.setStatus(MEMBERS, AMINA, 'member');
    await chat(s.h, TRIP, AMINA, 'Harbour trip');
    await s.h.rawStore.createAnswerPage(page(s.h, { id: id(1), conversationId: TRIP, sourceChatIds: [MEMBERS] }));
    await exchange(s.h, TRIP, MAIN_ROW + 2, 'ferry', AMINA, { pageId: id(1) });
    failLookups(s.h, MEMBERS);
    s.h.model.script(text('At nine.'));

    answered(await ask(s, 'since when?', { conversation: TRIP, reply: { messageId: MAIN_ROW + 3, quote: 'words of its page' } }));

    expect((await rows(s, { conversation: TRIP })).flatMap(({ reply }) => reply ?? [])).toEqual([{ messageId: MAIN_ROW + 3, quote: 'words of its page' }]);
  });
});

describe('a question that replies to a summary', () => {
  it('asks Telegram about the summarised chat once for the reply and the page together', async () => {
    const s = await start();
    s.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await s.h.rawStore.createAnswerPage(page(s.h, { id: id(1), kind: 'summary', sourceChatIds: [GROUP_ID] }));
    await exchange(s.h, null, MAIN_ROW, 'lamp', AMINA, { pageId: id(1) });
    s.h.tg.calls.length = 0;
    const askedOfGroup = () => s.h.tg.calls.filter(({ method, payload }) => method === 'getChatMember' && payload['chat_id'] === GROUP_ID).length;
    s.h.model.script(text('Since May.'));

    answered(await ask(s, 'since when?', { reply: { messageId: MAIN_ROW + 1 } }));

    expect(askedOfGroup()).toBe(5);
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
