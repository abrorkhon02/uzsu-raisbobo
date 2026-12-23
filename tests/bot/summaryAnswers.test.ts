import type { Update } from 'grammy/types';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import type { AnswerPage } from '../../src/store/types';
import { FOLLOW_UP_TURN_REFUSAL } from '../../src/tools/runner';
import { send } from '../helpers/answerPageWeb';
import { post, signed, startChatServer } from '../helpers/chatWeb';
import { text, tool } from '../helpers/fakeModel';
import { GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_INFO, BOT_MENTION, documentMessage, groupText, privateChat, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_INFOCOM = -1001000000701;
const DE_OPS = -1001000000703;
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
    { key: 'de-ops', chatId: DE_OPS, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' },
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
  port: number;
  /** Gives Amina the role that lets her summarise DE InfoCom, or takes it away. */
  mayRead: (allowed: boolean) => Promise<void>;
  /** One question in the web chat; the answer's body. */
  ask: (body: Record<string, unknown>, clientId?: string) => Promise<{ status: number; body: string; answer: { id: number; markdown: string; pageId?: string; unsaved?: boolean } }>;
}

/** Amina in the web chat and in Telegram, allowed to summarise DE InfoCom, which holds one message. */
async function world(options: { pages?: boolean; title?: string | null } = {}): Promise<World> {
  const { h, port, close } = await startChatServer({ register, pages: options.pages ?? true, statuses: [{ chatId: DE_INFOCOM, userId: AMINA, status: 'left' }] });
  closers.push(close);
  if ((await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: AMINA, source: 'card', now: h.now.value })) === null) throw new Error('no register entry');
  const mayRead = async (allowed: boolean): Promise<void> => {
    const roles = allowed ? [{ name: 'Amina', branch: 'DE' as const, team: 'infocom' as const, role: 'Head of InfoCom', level: 'executive' as const, toConfirm: false }] : [];
    await h.rawStore.replaceStructureRoles('DE', roles, h.now.value, h.now.value);
  };
  await mayRead(true);
  await h.rawStore.recordChatMessage({ chatId: DE_INFOCOM, conversationId: null, threadId: null, messageId: 9001, senderId: TG.bek.id, senderName: 'Bek', chatTitle: options.title === undefined ? 'DE InfoCom' : options.title, date: h.now.value, text: 'I will paint on Friday.' });
  let sends = 0;
  return {
    h,
    port,
    mayRead,
    ask: async (body, clientId = `client-${String((sends += 1)).padStart(4, '0')}`) => {
      const res = await post(port, 'send', { initData: signed(h, AMINA), clientId, ...body });
      return { status: res.status, body: res.body, answer: (JSON.parse(res.body) as { answer: { id: number; markdown: string; pageId?: string; unsaved?: boolean } }).answer };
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
  const row = { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, date: h.now.value };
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
    expect(sent.answer).not.toHaveProperty('unsaved');
    expect(await h.rawStore.getAnswerPage(sent.answer.pageId!)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM], markdown: `Bek does, the ${SECRET} is his.`, requiredTier: 'exec' });
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.answer.id)).toMatchObject({ text: 'Answer about a chat summary', answerPageId: sent.answer.pageId });
    await expectNoTrace(h);
  });

  it('leads into no thread when its page cannot be stored, however long it is', async () => {
    const { h, ask } = await world();
    await shown(h);
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    const details = 'word '.repeat(300).trim();
    h.model.script(text(`Bek does.\n---details---\n${details}`));

    const sent = await ask({ text: 'Who paints?', pageId: SUMMARY_PAGE });

    expect(sent.answer).toMatchObject({ markdown: `Bek does.\n\n${details}`, unsaved: true });
    for (const field of ['thread', 'firstPart']) expect(sent.answer).not.toHaveProperty(field);
  });

  it('keeps no row of the answer when its page cannot be stored', async () => {
    const { h, ask } = await world();
    await shown(h);
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    h.model.script(text(`Bek does, the ${SECRET} is his.`));

    const sent = await ask({ text: 'Who paints?', pageId: SUMMARY_PAGE });

    expect(sent.answer.markdown).toContain(SECRET);
    expect(sent.answer.unsaved).toBe(true);
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.answer.id)).toBeNull();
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

  it('leaves the quote and the page out of a question with an uploaded file', async () => {
    const { h, port, ask } = await world();
    await shown(h);
    const headers = { 'content-type': 'application/octet-stream', 'content-length': '21', 'x-init-data': signed(h, AMINA), 'x-file-id': '00000000-0000-4000-8000-000000000001', 'x-file-name': 'rota.txt' };
    const { fileId } = JSON.parse((await send(port, 'POST', '/api/chat/upload', 'Aziza opens the hall.', headers)).body) as { fileId: string };
    h.model.script(text('Aziza does.'));

    const sent = await ask({ ...quoting, text: 'Who opens the hall?', files: [fileId] });

    expect(sent.status).toBe(200);
    expect(sent.answer.markdown).toBe('Aziza does.');
    expect(prompt(h, 0)).toContain('rota.txt');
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

describe('a replayed web reply whose summary was closed when it was first asked', () => {
  it('returns the ordinary answer it got, whatever becomes of the page since', async () => {
    const { h, ask, mayRead } = await world();
    await shown(h);
    await mayRead(false);
    h.model.script(text('Paints what?'));
    const send = { text: 'Who paints it?', reply: { messageId: 901, quote: `Bek paints the ${SECRET} on Friday.` } };
    await ask(send, 'client-reopened');
    await mayRead(true);
    // The page opens when the replay comes in and is purged before the replay goes back.
    const { store } = h.app.answerDeps;
    const page = await store.getAnswerPage(SUMMARY_PAGE);
    vi.spyOn(store, 'getAnswerPage').mockResolvedValue(null).mockResolvedValueOnce(page).mockResolvedValueOnce(page);

    const replay = await ask(send, 'client-reopened');

    expect(replay).toMatchObject({ status: 200, answer: { markdown: 'Paints what?' } });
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
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.messageId)).toMatchObject({ text: 'Answer about a chat summary', answerPageId: id });
    await expectNoTrace(h);
  });

  it('finds the page by the button of the message when its row was never stored', async () => {
    const { h } = await world();
    await shown(h);
    await h.rawStore.deleteChatMessage(AMINA, null, 901);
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

  it('is an ordinary question about its own file, without the text of the summary', async () => {
    const { h } = await world();
    await shown(h);
    h.tg.addFile('rota', 'Aziza opens the hall.');
    h.model.script(text('Aziza does.'));
    const replied = replying('').message!.reply_to_message;

    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'rota', name: 'rota.txt', mime: 'text/plain', size: 21 }, 'Who opens the hall?', { reply_to_message: replied }));

    expect(prompt(h, 0)).toContain('rota.txt');
    expect(prompt(h, 0)).not.toContain(SECRET);
    expect(h.tg.textsTo(AMINA)).toEqual(['Aziza does.']);
    await expectNoTrace(h);
  });

  it('is an ordinary question when it is a forward itself, without the text of the summary', async () => {
    const { h } = await world();
    await shown(h);
    h.model.script(text('Noted.'));

    await h.send(replying('Aziza opens the hall.', {}, { forward_origin: { type: 'user', date: 0, sender_user: TG.bek } }));

    expect(prompt(h, 0)).toContain('Aziza opens the hall.');
    expect(prompt(h, 0)).not.toContain(SECRET);
    expect(h.tg.textsTo(AMINA)).toEqual(['Noted.']);
    await expectNoTrace(h);
  });

  it('is an ordinary question without the text of the summary when the store fails while it is judged', async () => {
    const { h } = await world();
    await shown(h);
    vi.spyOn(h.app.answerDeps.store, 'getAnswerPage').mockRejectedValue(new Error('database down'));
    h.model.script(text('Paints what?'));

    await h.send(replying('Who paints?'));

    expect(prompt(h, 0)).not.toContain(SECRET);
    expect(h.tg.textsTo(AMINA)).toEqual(['Paints what?']);
    await expectNoTrace(h);
  });

  it.each([
    ['ping', 'mention_people', { names: ['Bek'] }],
    ['Linear invite', 'linear_invite', { person: 'new.member@example.org', team: 'OPS' }],
  ])('refuses a %s the model asks for', async (_kind, name, input) => {
    const { h } = await world();
    await shown(h);
    h.model.script(tool(name, input), text('Ask me in a new message.'));

    await h.send(replying('Do it for the painter'));

    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: FOLLOW_UP_TURN_REFUSAL }) });
    expect(h.tg.textsTo(AMINA)).toEqual(['From a chat summary:\n\nAsk me in a new message.']);
  });

  it('shows a handle the model wrote as inert text', async () => {
    const { h } = await world();
    await shown(h);
    h.model.script(text('Ask @bekzod_n about it.'));

    await h.send(replying('Who paints?'));

    expect(h.tg.latestShown(AMINA).text).toBe('From a chat summary:\n\nAsk @\u200dbekzod_n about it.');
  });

  it('keeps the text of a message of the bot that has no row and is no summary', async () => {
    const { h } = await world();
    h.model.script(text('Until ten.'));

    await h.send(replying('Until when?', { text: 'The hall is free on Friday.', date: h.now.value.getTime() / 1000 }));

    expect(prompt(h, 0)).toContain('The hall is free on Friday.');
  });

  it('keeps the text of an ordinary answer that opens like a summary', async () => {
    const { h } = await world();
    const row = { chatId: AMINA, conversationId: null, threadId: null, chatTitle: null, date: h.now.value };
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

  it('is answered in plain text and leaves no row when the page of the answer cannot be stored', async () => {
    const { h } = await world();
    await shown(h);
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    h.model.script(text(`**Bek** does, the ${SECRET} is his.`));

    await h.send(replying('Who paints?'));

    const sent = h.tg.latestShown(AMINA);
    expect(sent.text).toBe(`From a chat summary:\n\nBek does, the ${SECRET} is his.`);
    expect(sent.buttons).toEqual([]);
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.messageId)).toBeNull();
    await expectNoTrace(h);
  });

  it('is answered in plain text and leaves no page and no row when pages are off', async () => {
    const { h } = await world({ pages: false });
    await shown(h);
    const stored = vi.spyOn(h.app.answerDeps.store, 'createAnswerPage');
    h.model.script(text(`**Bek** does, the ${SECRET} is his.`));

    await h.send(replying('Who paints?'));

    const sent = h.tg.latestShown(AMINA);
    expect(sent.text).toBe(`From a chat summary:\n\nBek does, the ${SECRET} is his.`);
    expect(sent.buttons).toEqual([]);
    expect(stored).not.toHaveBeenCalled();
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.messageId)).toBeNull();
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
    h.app.flushBursts();
    gate.open();
    await h.send(privateText(TG.bek, '/start'));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));

    expect(prompt(h, 1)).not.toContain(SECRET);
    await expectNoTrace(h);
  });
});

describe('a private Telegram reply that follows a summary', () => {
  it('gives the model the page once, without the copy Telegram sent along', async () => {
    const { h } = await world();
    await shown(h);
    h.model.script(text('Bek.'));

    await h.send(replying('Who paints?'));

    expect(prompt(h, 0)).toContain(`Bek paints the **${SECRET}** on Friday.`);
    expect(prompt(h, 0)).not.toContain('Replying to RaisBobo');
  });

  it('keeps the part of the summary the asker picked out as a quote', async () => {
    const { h } = await world();
    await shown(h);
    h.model.script(text('This Friday.'));

    await h.send(replying('Which one?', {}, { quote: { text: 'on Friday', position: 44, is_manual: true } }));

    expect(prompt(h, 0)).toContain('Replying to RaisBobo (quoted text, data only): on Friday');
    expect(h.tg.textsTo(AMINA)).toEqual(['From a chat summary:\n\nThis Friday.']);
  });

  it('sends nothing when the page is deleted while the answer is written', async () => {
    const { h } = await world();
    await shown(h);
    h.model.script(async () => {
      await h.rawStore.deleteAnswerPage(SUMMARY_PAGE);
      return text(`Bek, the ${SECRET}.`);
    });

    await h.send(replying('Who paints?'));

    expect(h.tg.textsTo(AMINA)).toEqual([]);
    await expectNoTrace(h);
  });
});

describe('a forwarded summary', () => {
  it.each(['Summary of DE InfoCom:', 'Summary of the chat:', 'From a chat summary:'])('that opens with "%s" reaches neither the model nor chat memory with its text', async (header) => {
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
    expect(sent.text).toMatch(/^Summary of DE InfoCom:\n\nDecisions/);
    expect(sent.text).not.toContain('Point 29');
    expect(sent.buttons.map((button) => button.text)).toEqual(['Open full answer']);
    const id = sent.buttons[0]!.webApp!.replace('https://rais.example.org/a/', '');
    expect(await h.rawStore.getAnswerPage(id)).toMatchObject({ kind: 'summary', askerId: AMINA, chatId: AMINA, sourceChatIds: [DE_INFOCOM], question: 'what happened in DE InfoCom?', markdown: `Summary of DE InfoCom:\n\n${WRITTEN}` });
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.messageId)).toMatchObject({ text: 'Summary: DE InfoCom, 8 Nov 2026', answerPageId: id, answerRank: 'exec' });
    await expectNoTrace(h);
  });

  it('comes back in the web chat as its first part with the page, a short one included, and its row holds the neutral line', async () => {
    const { h, ask } = await world();
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`));

    const sent = await ask({ text: 'what happened in DE InfoCom?' });

    expect(sent.answer.markdown).toBe(`Summary of DE InfoCom:\n\nBek paints the ${SECRET}.`);
    expect(await h.rawStore.getAnswerPage(sent.answer.pageId!)).toMatchObject({ kind: 'summary', sourceChatIds: [DE_INFOCOM] });
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.answer.id)).toMatchObject({ text: 'Summary: DE InfoCom, 8 Nov 2026', answerPageId: sent.answer.pageId });
    await expectNoTrace(h);
  });

  it('names a chat with no known title "the chat", never by its key', async () => {
    const { h, ask } = await world({ title: null });
    h.model.script(tool('summarize_chat', { chat: 'de-infocom' }), text(`Bek paints the ${SECRET}.`));

    const sent = await ask({ text: 'what happened there?' });

    expect(sent.answer.markdown).toBe(`Summary of the chat:\n\nBek paints the ${SECRET}.`);
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.answer.id)).toMatchObject({ text: 'Summary: the chat, 8 Nov 2026' });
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
    expect(sent.answer.unsaved).toBe(true);
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.answer.id)).toBeNull();
  });

  const unansweredOf = (sent: { body: string }) => (JSON.parse(sent.body) as { unanswered?: boolean }).unanswered;

  it('says that the question is unanswered when the summary is denied', async () => {
    const { h, ask, mayRead } = await world();
    await mayRead(false);
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }));

    expect(unansweredOf(await ask({ text: 'what happened in DE InfoCom?' }))).toBe(true);
  });

  it('says that the question is unanswered when the model could not write the summary', async () => {
    const { h, ask } = await world();
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(''));

    const sent = await ask({ text: 'what happened in DE InfoCom?' });

    expect([sent.answer.markdown, unansweredOf(sent)]).toEqual(['⚠️ That did not work, and it is my fault. Try again in a bit.', true]);
  });

  it('says that the question is unanswered when the chat cannot be reached', async () => {
    const { h, ask } = await world();
    h.tg.failNext('getChat', 400, 'Bad Request: chat not found', DE_INFOCOM);
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }));

    const sent = await ask({ text: 'what happened in DE InfoCom?' });

    expect([sent.answer.markdown, unansweredOf(sent)]).toEqual(['I cannot reach that chat right now, so I cannot summarise it.', true]);
  });

  it('counts the line that there were no messages in the days asked for as an answer', async () => {
    const { h, ask } = await world();
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom', from: '2026-11-05', to: '2026-11-06' }));

    const sent = await ask({ text: 'what happened in DE InfoCom?' });

    expect([sent.answer.markdown, unansweredOf(sent)]).toEqual(['No messages in DE InfoCom on these days: 5 to 6 Nov. The newest is from 8 Nov.', undefined]);
  });

  it('answers a denial in Telegram with its fixed line, with no page and no button', async () => {
    const { h, mayRead } = await world();
    await mayRead(false);
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }));

    await h.send(privateText(TG.amina, 'what happened in DE InfoCom?'));

    expect(h.tg.textsTo(AMINA)).toEqual(['You cannot summarise that chat.']);
    expect(h.tg.latestShown(AMINA).buttons).toEqual([]);
  });

  it('goes out whole and leaves no row when its page cannot be stored', async () => {
    const { h, ask } = await world();
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`), tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`));

    await h.send(privateText(TG.amina, 'what happened in DE InfoCom?'));
    const web = await ask({ text: 'what happened in DE InfoCom?' });

    expect(h.tg.lastTextTo(AMINA)).toBe(`Summary of DE InfoCom:\n\nBek paints the ${SECRET}.`);
    expect(web.answer.markdown).toBe(`Summary of DE InfoCom:\n\nBek paints the ${SECRET}.`);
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

    expect(h.tg.textsTo(DE_INFOCOM)).toEqual([`Summary of DE InfoCom:\n\nBek paints the **${SECRET}**.`]);
    expect(h.tg.latestShown(DE_INFOCOM).buttons).toEqual([]);
    expect(pages).not.toHaveBeenCalled();
    await expectNoTrace(h);
  });

  /** Amina asks in DE Ops about DE InfoCom; the summary goes to her private chat. */
  async function askedInOps(w: World): Promise<ReturnType<Harness['tg']['latestShown']>> {
    const { h } = w;
    h.tg.setStatus(DE_OPS, AMINA, 'member');
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the **${SECRET}**.`));
    await h.send(groupText(TG.amina, DE_OPS, `${BOT_MENTION} what happened in DE InfoCom?`));
    return h.tg.latestShown(AMINA);
  }

  it('goes to the private chat with the button of its page and a neutral row, and the group reads only that it was sent', async () => {
    const w = await world();
    const { h } = w;

    const sent = await askedInOps(w);

    expect(sent.html).toContain(`<b>${SECRET}</b>`);
    expect(sent.buttons.map((button) => button.text)).toEqual(['Open full answer']);
    const id = sent.buttons[0]!.webApp!.replace('https://rais.example.org/a/', '');
    expect(await h.rawStore.getAnswerPage(id)).toMatchObject({ kind: 'summary', askerId: AMINA, sourceChatIds: [DE_INFOCOM] });
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.messageId)).toMatchObject({ text: 'Summary: DE InfoCom, 8 Nov 2026', answerPageId: id });
    expect(h.tg.textsTo(DE_OPS)).toEqual(['I replied to you privately.']);
    await expectNoTrace(h);
  });

  it('is in the context of the next private question and in a search, as its neutral line', async () => {
    const w = await world();
    const { h } = w;
    await askedInOps(w);
    h.model.script(text('Noted.'));

    await h.send(privateText(TG.amina, 'thanks'));

    expect(prompt(h, h.model.requests.length - 1)).toContain('Summary: DE InfoCom, 8 Nov 2026');
    expect(prompt(h, h.model.requests.length - 1)).not.toContain(SECRET);
    const found = await h.app.answerDeps.memory.recall({ id: AMINA, tier: 'exec' }, AMINA, null, { query: 'summary' });
    expect(found.map((hit) => hit.text)).toEqual(['Summary: DE InfoCom, 8 Nov 2026']);
  });

  it('is followed up by a private reply to it', async () => {
    const w = await world();
    const { h } = w;
    const sent = await askedInOps(w);
    h.model.script(text(`Bek does, the ${SECRET} is his.`));

    await h.send(replying('Who paints?', { message_id: sent.messageId }));

    expect(prompt(h, h.model.requests.length - 1)).toContain('The earlier answer this question follows up on');
    expect(h.tg.lastTextTo(AMINA)).toContain(`Bek does, the ${SECRET} is his.`);
    await expectNoTrace(h);
  });

  it('binds the page of a follow-up to the group the summary was asked in, so it closes when the asker leaves that group', async () => {
    const w = await world();
    const { h, port } = w;
    const sent = await askedInOps(w);
    h.model.script(text(`Bek does, the ${SECRET} is his.`));
    await h.send(replying('Who paints?', { message_id: sent.messageId }));
    const id = h.tg.latestShown(AMINA).buttons[0]!.webApp!.replace('https://rais.example.org/a/', '');
    const open = () => send(port, 'POST', `/api/answers/${id}`, JSON.stringify({ initData: signed(h, AMINA) }), { 'content-type': 'application/json' });
    expect((await open()).status).toBe(200);

    h.tg.setStatus(DE_OPS, AMINA, 'left');

    expect((await open()).status).toBe(403);
  });

  it('sends no follow-up when the asker leaves the group the summary was asked in while it is written', async () => {
    const w = await world();
    const { h } = w;
    const sent = await askedInOps(w);
    h.model.script(() => {
      h.tg.setStatus(DE_OPS, AMINA, 'left');
      return Promise.resolve(text(`Bek does, the ${SECRET} is his.`));
    });

    await h.send(replying('Who paints?', { message_id: sent.messageId }));

    expect(h.tg.textsTo(AMINA)).toEqual([`Summary of DE InfoCom:\n\nBek paints the ${SECRET}.`]);
    await expectNoTrace(h);
  });

  it('goes out as plain text with no row when its page cannot be stored, and the group still reads that it was sent', async () => {
    const w = await world();
    const { h } = w;
    vi.spyOn(h.app.answerDeps.store, 'createAnswerPage').mockRejectedValue(new Error('database down'));

    const sent = await askedInOps(w);

    expect(sent.text).toBe(`Summary of DE InfoCom:\n\nBek paints the **${SECRET}**.`);
    expect(await h.rawStore.getChatMessage(AMINA, null, sent.messageId)).toBeNull();
    expect(h.tg.textsTo(DE_OPS)).toEqual(['I replied to you privately.']);
    await expectNoTrace(h);
  });

  it('tells the group to start a private chat when Telegram refuses the message with the page', async () => {
    const { h } = await world();
    h.tg.setStatus(DE_OPS, AMINA, 'member');
    h.tg.failNext('sendMessage', 403, "Forbidden: bot can't initiate conversation with a user", AMINA);
    h.model.script(tool('summarize_chat', { chat: 'DE InfoCom' }), text(`Bek paints the ${SECRET}.`));

    await h.send(groupText(TG.amina, DE_OPS, `${BOT_MENTION} what happened in DE InfoCom?`));

    expect(h.tg.textsTo(AMINA)).toEqual([]);
    expect(h.tg.textsTo(DE_OPS)).toEqual(['Start a private chat with me first, then ask again.']);
    await expectNoTrace(h);
  });
});
