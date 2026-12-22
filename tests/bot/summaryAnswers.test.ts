import type { Update } from 'grammy/types';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { AnswerPage } from '../../src/store/types';
import { post, signed, startChatServer } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_INFO, BOT_MENTION, groupText, privateChat, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_INFOCOM = -1001000000701;
const AMINA = TG.amina.id;
const SUMMARY_PAGE = 'summary-page-000000001';
const PLAIN_PAGE = 'plain-page-00000000001';
/** Stands only in the summary, never in what the summarised chat or a person said. */
const SECRET = 'zebraladder';
const BODY = `Summary of DE InfoCom:\n\nBek paints the **${SECRET}** on Friday.`;

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', branch: 'DE', team: 'leadership' },
    { key: 'de-infocom', chatId: DE_INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
  ],
  exec: [AMINA, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 200, maxAnswerTokens: 400 },
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface World {
  h: Harness;
  /** Gives Amina the role that lets her summarise DE InfoCom, or takes it away. */
  mayRead: (allowed: boolean) => Promise<void>;
  /** One question in the web chat; the answer's body. */
  ask: (body: Record<string, unknown>, clientId?: string) => Promise<{ status: number; body: string; answer: { id: number; markdown: string; pageId?: string } }>;
}

/** Amina in the web chat and in Telegram, allowed to summarise DE InfoCom, which holds one message. */
async function world(options: { pages?: boolean } = {}): Promise<World> {
  const { h, port, close } = await startChatServer({ register, pages: options.pages ?? true, statuses: [{ chatId: DE_INFOCOM, userId: AMINA, status: 'left' }] });
  closers.push(close);
  if ((await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, source: 'card', now: h.now.value })) === null) throw new Error('no register entry');
  const mayRead = async (allowed: boolean): Promise<void> => {
    const roles = allowed ? [{ name: 'Amina', branch: 'DE' as const, team: 'infocom' as const, role: 'Head of InfoCom', level: 'executive' as const, toConfirm: false }] : [];
    await h.rawStore.replaceStructureRoles('DE', roles, h.now.value, h.now.value);
  };
  await mayRead(true);
  await h.rawStore.recordChatMessage({ chatId: DE_INFOCOM, threadId: null, messageId: 9001, senderId: TG.bek.id, senderName: 'Bek', chatTitle: 'DE InfoCom', date: h.now.value, text: 'I will paint on Friday.' });
  let sends = 0;
  return {
    h,
    mayRead,
    ask: async (body, clientId = `client-${String((sends += 1)).padStart(4, '0')}`) => {
      const res = await post(port, 'send', { initData: signed(h, AMINA), clientId, ...body });
      return { status: res.status, body: res.body, answer: (JSON.parse(res.body) as { answer: { id: number; markdown: string; pageId?: string } }).answer };
    },
  };
}

/** Stores a page and the exchange that shows it, as rows 900 and 901 of Amina's private chat. */
async function shown(h: Harness, over: Partial<AnswerPage> = {}, rowText = 'Summary: DE InfoCom, 8 Nov 2026'): Promise<void> {
  const page: AnswerPage = {
    id: SUMMARY_PAGE,
    chatId: AMINA,
    askerId: AMINA,
    threadId: null,
    requiredTier: 'exec',
    posted: false,
    question: 'What happened in InfoCom?',
    markdown: BODY,
    kind: 'summary',
    sourceChatIds: [DE_INFOCOM],
    createdAt: h.now.value,
    ...over,
  };
  await h.rawStore.createAnswerPage(page);
  const row = { chatId: AMINA, threadId: null, chatTitle: null, date: h.now.value };
  await h.rawStore.recordChatMessage({ ...row, messageId: 900, senderId: AMINA, senderName: 'Amina', text: 'What happened in InfoCom?' });
  await h.rawStore.recordChatMessage({ ...row, messageId: 901, senderId: null, senderName: 'RaisBobo', text: rowText, answer: { replyTo: 900, askerId: AMINA, tier: 'exec', rank: 'exec', card: false, pageId: page.id } });
}

/** Every stored message of every chat, all its columns, as text. */
async function memoryOf(h: Harness): Promise<string> {
  const store = h.rawStore as unknown as MemoryStore;
  const rows: unknown[] = usingPrisma() ? await testPrisma().chatMessage.findMany() : [...store.chatMessages.values(), ...store.chatAnswers.values()];
  return JSON.stringify(rows, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
}

/** What the model read in one request, as text. */
const prompt = (h: Harness, index: number): string => JSON.stringify(h.model.requests[index]!.messages);

/** Neither chat memory nor the log holds the summary's words. */
async function expectNoTrace(h: Harness, word = SECRET): Promise<void> {
  expect(await memoryOf(h)).not.toContain(word);
  expect(h.logs.join('')).not.toContain(word);
}

describe('a web question that follows a summary page', () => {
  it('is answered from the page and kept as a summary page of the same chats, with a neutral row', async () => {
    const { h, ask } = await world();
    await shown(h);
    h.model.script(text(`Bek does, the ${SECRET} is his.`));

    const sent = await ask({ text: 'Who paints?', pageId: SUMMARY_PAGE });

    expect(sent.status).toBe(200);
    expect(prompt(h, 0)).toContain(SECRET);
    expect(sent.answer.markdown).toBe(`Bek does, the ${SECRET} is his.`);
    expect(await h.rawStore.getAnswerPage(sent.answer.pageId!)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM], markdown: `Bek does, the ${SECRET} is his.`, requiredTier: 'exec' });
    expect(await h.rawStore.getChatMessage(AMINA, sent.answer.id)).toMatchObject({ text: 'Answer about a chat summary', answerPageId: sent.answer.pageId });
    await expectNoTrace(h);
  });

  it('keeps no row of the answer when its page cannot be stored', async () => {
    const { h, ask } = await world();
    await shown(h);
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    h.model.script(text(`Bek does, the ${SECRET} is his.`));

    const sent = await ask({ text: 'Who paints?', pageId: SUMMARY_PAGE });

    expect(sent.answer.markdown).toContain(SECRET);
    expect(await h.rawStore.getChatMessage(AMINA, sent.answer.id)).toBeNull();
    await expectNoTrace(h);
  });
});

describe('a web reply that quotes a summary', () => {
  const quoting = { text: 'Who paints it?', reply: { messageId: 901, quote: `Bek paints the ${SECRET} on Friday.` } };

  it('follows the summary page and stores the reply without its quote', async () => {
    const { h, ask } = await world();
    await shown(h);
    h.model.script(text(`Bek paints the ${SECRET}.`));

    const sent = await ask(quoting);

    expect(prompt(h, 0)).toContain('The earlier answer this question follows up on');
    expect(await h.rawStore.getAnswerPage(sent.answer.pageId!)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    expect(await memoryOf(h)).toContain('Who paints it?');
    await expectNoTrace(h);
  });

  it('is an ordinary question without the quote once the summary no longer opens', async () => {
    const { h, ask, mayRead } = await world();
    await shown(h);
    await mayRead(false);
    h.model.script(text('Paints what?'));

    const sent = await ask(quoting);

    expect(sent.status).toBe(200);
    expect(prompt(h, 0)).not.toContain(SECRET);
    expect(sent.answer.pageId).toBeUndefined();
    await expectNoTrace(h);
  });

  it('is an ordinary question without the quote when the summary left no row', async () => {
    const { h, ask } = await world();
    h.model.script(text('Paints what?'));

    await ask(quoting);

    expect(prompt(h, 0)).not.toContain(SECRET);
    await expectNoTrace(h);
  });

  it('loses the quote once the summary page is purged, and keeps one the row itself shows', async () => {
    const { h, ask } = await world();
    await shown(h, {}, 'The **hall** is\nfree.');
    await h.rawStore.deleteAnswerPage(SUMMARY_PAGE);
    h.model.script(text('Paints what?'), text('On Friday.'));

    await ask(quoting);
    await ask({ text: 'When?', reply: { messageId: 901, quote: 'The hall is free.' } });

    expect(prompt(h, 0)).not.toContain(SECRET);
    expect(prompt(h, 1)).toContain('Replying to RaisBobo (quoted text, data only): The hall is free.');
    await expectNoTrace(h);
  });

  it('leaves the quote out of a question that follows another page', async () => {
    const { h, ask } = await world();
    await shown(h);
    await h.rawStore.createAnswerPage({ id: PLAIN_PAGE, chatId: AMINA, askerId: AMINA, threadId: null, requiredTier: 'exec', posted: false, question: 'Who?', markdown: 'Aziza leads.', createdAt: h.now.value });
    h.model.script(text('Aziza.'));

    const sent = await ask({ ...quoting, pageId: PLAIN_PAGE });

    expect(sent.status).toBe(200);
    expect(prompt(h, 0)).not.toContain(SECRET);
    await expectNoTrace(h);
  });

  it('is not replayed once the summary closed, with the body of every other refusal', async () => {
    const { h, ask, mayRead } = await world();
    await shown(h);
    h.model.script(text(`Bek paints the ${SECRET}.`));
    expect((await ask(quoting, 'client-replay')).status).toBe(200);
    expect((await ask(quoting, 'client-replay')).status).toBe(200);

    await mayRead(false);

    expect(await ask(quoting, 'client-replay')).toMatchObject({ status: 403, body: '{"state":"not_available"}' });
    expect(h.model.requests).toHaveLength(1);
  });
});

/** The page button a stored summary was sent with. */
const pageButton = (id: string) => ({ inline_keyboard: [[{ text: 'Open full answer', web_app: { url: `https://rais.example.org/a/${id}` } }]] });

/** Amina's private message replying to a message of the bot, with Telegram's copy of its text. */
function replying(words: string, copy: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Update {
  return privateText(TG.amina, words, { reply_to_message: { message_id: 901, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: `Summary of DE InfoCom:\n\nBek paints the ${SECRET} on Friday.`, ...copy }, ...extra });
}

const fromBot = { forward_origin: { type: 'user', date: 0, sender_user: BOT_INFO } };

describe('a private Telegram reply to a summary', () => {
  it('is answered from the page and kept as a summary page of the same chats, with a neutral row and the button', async () => {
    const { h } = await world();
    await shown(h);
    h.model.script(text(`**Bek** does, the ${SECRET} is his.`));

    await h.send(replying('Who paints?'));

    expect(prompt(h, 0)).toContain('The earlier answer this question follows up on');
    const sent = h.tg.latestShown(AMINA);
    expect(sent.text).toBe(`From a chat summary:\n\nBek does, the ${SECRET} is his.`);
    const id = sent.buttons[0]!.webApp!.replace('https://rais.example.org/a/', '');
    expect(await h.rawStore.getAnswerPage(id)).toMatchObject({ kind: 'summary', askerId: AMINA, sourceChatIds: [DE_INFOCOM], markdown: `**Bek** does, the ${SECRET} is his.` });
    expect(await h.rawStore.getChatMessage(AMINA, sent.messageId)).toMatchObject({ text: 'Answer about a chat summary', answerPageId: id });
    await expectNoTrace(h);
  });

  it('finds the page by the button of the message when its row was never stored', async () => {
    const { h } = await world();
    await shown(h);
    await h.rawStore.deleteChatMessage(AMINA, 901);
    h.model.script(text(`Bek, the ${SECRET}.`));

    await h.send(replying('Who paints?', { reply_markup: pageButton(SUMMARY_PAGE) }));

    expect(prompt(h, 0)).toContain('The earlier answer this question follows up on');
    await expectNoTrace(h);
  });

  it.each([
    ['its role was lost', async (w: World) => shown(w.h).then(() => w.mayRead(false))],
    ['its page was purged', async (w: World) => shown(w.h).then(() => w.h.rawStore.deleteAnswerPage(SUMMARY_PAGE))],
    ['it was sent before summaries had pages', () => Promise.resolve()],
  ])('is an ordinary question without the text of the summary once %s', async (_name, prepare) => {
    const w = await world();
    await prepare(w);
    w.h.model.script(text('Paints what?'));

    await w.h.send(replying('Who paints?'));

    expect(prompt(w.h, 0)).not.toContain(SECRET);
    expect(w.h.tg.lastTextTo(AMINA)).toBe('Paints what?');
    await expectNoTrace(w.h);
  });

  it('keeps the text of an ordinary answer that opens like a summary', async () => {
    const { h } = await world();
    const row = { chatId: AMINA, threadId: null, chatTitle: null, date: h.now.value };
    await h.rawStore.recordChatMessage({ ...row, messageId: 901, senderId: null, senderName: 'RaisBobo', text: 'Summary of your tasks:\n\nTwo are open.', answer: { replyTo: 900, askerId: AMINA, tier: 'exec', rank: 'exec', card: false } });
    h.model.script(text('Both are yours.'));

    await h.send(replying('Whose?', { text: 'Summary of your tasks:\n\nTwo are open.' }));

    expect(prompt(h, 0)).toContain('Two are open.');
  });

  it('sends nothing when the page closes while the answer is written', async () => {
    const { h, mayRead } = await world();
    await shown(h);
    h.model.script(async () => {
      await mayRead(false);
      return text(`Bek, the ${SECRET}.`);
    });

    await h.send(replying('Who paints?'));

    expect(h.tg.textsTo(AMINA)).toEqual([]);
    await expectNoTrace(h);
  });

  it('leaves no exchange a later message could be compared with', async () => {
    const { h } = await world();
    await shown(h);
    const gate: { open: () => void } = { open: () => undefined };
    const held = new Promise<void>((resolve) => (gate.open = resolve));
    h.model.script(async () => {
      await held;
      return text(`Bek, the ${SECRET}.`);
    }, text('Friday.'));

    await h.deliver(replying('Who paints?'));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    await h.deliver(privateText(TG.amina, 'and when?'));
    gate.open();
    await h.send(privateText(TG.bek, '/start'));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));

    expect(prompt(h, 1)).not.toContain(SECRET);
    await expectNoTrace(h);
  });
});

describe('a forwarded summary', () => {
  it.each(['Summary of DE InfoCom:', 'From a chat summary:'])('that opens with "%s" reaches neither the model nor chat memory with its text', async (header) => {
    const { h } = await world();
    h.model.script(text('That is a chat summary.'));

    await h.send(privateText(TG.amina, `${header}\n\nBek paints the ${SECRET}.`, fromBot));

    expect(prompt(h, 0)).toContain('[chat summary]');
    expect(prompt(h, 0)).not.toContain(SECRET);
    expect(await memoryOf(h)).toContain('[chat summary]');
    await expectNoTrace(h);
  });

  it('keeps its text out of a reply to it', async () => {
    const { h } = await world();
    h.model.script(text('Paints what?'));

    await h.send(replying('Who paints?', { from: TG.amina, ...fromBot }));

    expect(prompt(h, 0)).not.toContain(SECRET);
  });

  it('keeps the text of a person’s own message that opens the same way', async () => {
    const { h } = await world();
    h.model.script(text('Noted.'));

    await h.send(privateText(TG.amina, 'Summary of the meeting:\n\nThe hall is booked.', { forward_origin: { type: 'user', date: 0, sender_user: TG.bek } }));

    expect(prompt(h, 0)).toContain('The hall is booked.');
    expect(await memoryOf(h)).toContain('The hall is booked.');
  });
});

const LONG_TAIL = Array.from({ length: 30 }, (_, i) => `- Point ${i} of the talk about the hall`).join('\n');
/** What the summary model wrote: Markdown, with bold and a list longer than the part a chat shows. */
const WRITTEN = `## Decisions\n\nBek paints the **${SECRET}** on Friday.\n\n${LONG_TAIL}`;

describe('a summary asked in the private chat', () => {
  it('goes out in Telegram as its first part in HTML with the button of its page, and its row holds the neutral line', async () => {
    const { h } = await world();
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(WRITTEN));

    await h.send(privateText(TG.amina, 'what happened in DE InfoCom?'));

    const sent = h.tg.latestShown(AMINA);
    expect(h.tg.textsTo(AMINA)).toHaveLength(1);
    expect(sent.html).toContain(`<b>${SECRET}</b>`);
    expect(sent.html).not.toContain('**');
    expect(sent.text).toMatch(/^Summary of de-infocom:\n\nDecisions/);
    expect(sent.text).not.toContain('Point 29');
    expect(sent.buttons.map((button) => button.text)).toEqual(['Open full answer']);
    const id = sent.buttons[0]!.webApp!.replace('https://rais.example.org/a/', '');
    expect(await h.rawStore.getAnswerPage(id)).toMatchObject({ kind: 'summary', askerId: AMINA, chatId: AMINA, sourceChatIds: [DE_INFOCOM], question: 'what happened in DE InfoCom?', markdown: `Summary of de-infocom:\n\n${WRITTEN}` });
    expect(await h.rawStore.getChatMessage(AMINA, sent.messageId)).toMatchObject({ text: 'Summary: DE InfoCom, 8 Nov 2026', answerPageId: id, answerRank: 'exec' });
    await expectNoTrace(h);
  });

  it('comes back in the web chat as its first part with the page, a short one included, and its row holds the neutral line', async () => {
    const { h, ask } = await world();
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`));

    const sent = await ask({ text: 'what happened in DE InfoCom?' });

    expect(sent.answer.markdown).toBe(`Summary of de-infocom:\n\nBek paints the ${SECRET}.`);
    expect(await h.rawStore.getAnswerPage(sent.answer.pageId!)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    expect(await h.rawStore.getChatMessage(AMINA, sent.answer.id)).toMatchObject({ text: 'Summary: DE InfoCom, 8 Nov 2026', answerPageId: sent.answer.pageId });
    await expectNoTrace(h);
  });

  it('is not read back by a later question, which sees only the neutral line', async () => {
    const { h } = await world();
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`), text('Ask me to summarise it again.'));
    await h.send(privateText(TG.amina, 'what happened in DE InfoCom?'));

    await h.send(privateText(TG.amina, 'and what else?'));

    expect(prompt(h, 2)).toContain('Summary: DE InfoCom, 8 Nov 2026');
    expect(prompt(h, 2)).not.toContain(SECRET);
  });

  it('makes no page and no row of a denial', async () => {
    const { h, ask, mayRead } = await world();
    await mayRead(false);
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }));

    const sent = await ask({ text: 'what happened in DE InfoCom?' });

    expect(sent.answer.markdown).toBe('You cannot summarise that chat.');
    expect(sent.answer.pageId).toBeUndefined();
    expect(await h.rawStore.getChatMessage(AMINA, sent.answer.id)).toBeNull();
  });

  it('goes out whole and leaves no row when its page cannot be stored', async () => {
    const { h, ask } = await world();
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`), tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`));

    await h.send(privateText(TG.amina, 'what happened in DE InfoCom?'));
    const web = await ask({ text: 'what happened in DE InfoCom?' });

    expect(h.tg.lastTextTo(AMINA)).toBe(`Summary of de-infocom:\n\nBek paints the ${SECRET}.`);
    expect(web.answer.markdown).toBe(`Summary of de-infocom:\n\nBek paints the ${SECRET}.`);
    await expectNoTrace(h);
  });
});

describe('a summary asked in a group', () => {
  it('stays plain text in the group it is about, with no page, no button and no row', async () => {
    const { h } = await world();
    h.tg.setStatus(DE_INFOCOM, AMINA, 'member');
    const pages = vi.spyOn(h.app.answerDeps.store, 'createAnswerPage');
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the **${SECRET}**.`));

    await h.send(groupText(TG.amina, DE_INFOCOM, `${BOT_MENTION} what happened in DE InfoCom?`));

    expect(h.tg.textsTo(DE_INFOCOM)).toEqual([`Summary of de-infocom:\n\nBek paints the **${SECRET}**.`]);
    expect(h.tg.latestShown(DE_INFOCOM).buttons).toEqual([]);
    expect(pages).not.toHaveBeenCalled();
    await expectNoTrace(h);
  });
});
