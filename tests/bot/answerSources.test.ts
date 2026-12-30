import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { unaskedPolicy } from '../../src/format/links';
import { takeSources } from '../../src/format/sources';
import { KnowledgeIndex } from '../../src/knowledge/index';
import type { Store } from '../../src/store/types';
import { startWebServer, type WebServer } from '../../src/web/server';
import { send } from '../helpers/answerPageWeb';
import { ask, PAGES, post, signed, TOKEN } from '../helpers/chatWeb';
import { message, text, tool, tools } from '../helpers/fakeModel';
import { knowledgePage } from '../helpers/fakeNotion';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { sendAnswer } from '../helpers/sendAnswer';
import { BOT_INFO, BOT_MENTION, groupText, privateChat, privateText } from '../helpers/telegram';

// The sources of an answer, from the model's marker to the row under the answer, as a person meets them: in Telegram, in
// the chat of the Mini App after a reload, and on the page of a long answer.

const MEMBERS = -1001000000400;
const INFOCOM = -1001000000701;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-infocom', chatId: INFOCOM, country: 'DE', kind: 'exec', branch: 'DE', team: 'infocom' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 2000 },
};

const GUIDE = 'https://uzsu.notion.site/page-open';
const GUIDE_EXEC = 'https://www.notion.so/page-open';
const FEES = 'https://uzsu.notion.site/page-fees';
/** A page whose address holds its id, as every address of a real page does. */
const RULES_ID = '0123456789abcdef0123456789abcdef';
const DASHED_RULES_ID = '01234567-89ab-cdef-0123-456789abcdef';
const RULES = `https://uzsu.notion.site/House-rules-${RULES_ID}`;
const pages = [
  knowledgePage({ id: DASHED_RULES_ID, title: 'House rules', text: 'No shoes.', publicUrl: RULES }),
  knowledgePage({ id: 'page-open', title: 'Member guide', text: 'Sign in at the portal.', publicUrl: GUIDE }),
  knowledgePage({ id: 'page-fees', title: 'Fees', text: 'Sign in costs nothing.', publicUrl: FEES }),
];

let server: WebServer | null = null;
let index: KnowledgeIndex;

afterEach(async () => {
  await server?.close();
  server = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Publishes the pages with these ids to members, and no other. */
function publish(...ids: string[]): void {
  index.applyListing('DE', pages.map(({ id, publicUrl }) => ({ id, publicUrl: ids.includes(id) ? publicUrl : null })));
}

/** The bot with two published knowledge pages and web search, and its web server, wired as in `main`. */
async function start(pageStore: (store: Store) => Store = (store) => store, links: { origin: string; shortName?: string } = PAGES): Promise<{ h: Harness; port: number }> {
  index = new KnowledgeIndex(['DE']);
  index.load(pages);
  publish('page-open', 'page-fees', DASHED_RULES_ID);
  const h = await createHarness({ register, notion: true, knowledgeIndex: index, webSearchDailyPerUser: 50, pages: links });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  const deps = h.app.answerDeps;
  server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    pages: { store: pageStore(h.rawStore), access: h.app.access, reads: deps.memory, memberPage: deps.memberPage!, botToken: TOKEN, now: () => h.now.value },
    chat: { answer: { ...deps, botUsername: () => h.app.bot.botInfo.username }, delivery: h.app.delivery, botToken: TOKEN, now: () => h.now.value },
  });
  return { h, port: server.port };
}

interface Row {
  role: string;
  markdown: string;
  pageId?: string;
  sources?: { title: string; url: string; ours?: boolean }[];
}

/** The last answer of the person's chat as the Mini App reads it when it is opened again. */
async function reloaded(h: Harness, port: number, userId: number): Promise<Row> {
  const { rows } = JSON.parse((await post(port, 'history', { initData: signed(h, userId) })).body) as { rows: Row[] };
  return rows.filter((row) => row.role === 'rais').at(-1)!;
}

async function openedPage(h: Harness, port: number, userId: number, pageId: string): Promise<{ status: number; markdown?: string; sources?: Row['sources'] }> {
  const res = await send(port, 'POST', `/api/answers/${pageId}`, JSON.stringify({ initData: signed(h, userId) }), { 'content-type': 'application/json' });
  return { status: res.status, ...(JSON.parse(res.body) as { markdown?: string; sources?: Row['sources'] }) };
}

const live = (body: string): { markdown: string; sources?: Row['sources'] } => (JSON.parse(body) as { answer: { markdown: string; sources?: Row['sources'] } }).answer;
const shownButtons = (h: Harness, chatId: number) => h.tg.latestShown(chatId).buttons;
const lastHtml = (h: Harness, chatId: number): string => String(h.tg.messagesTo(chatId).at(-1)!.payload.text);

/** A web search that found these addresses, each titled by its place in the list, and stopped for the host to continue. */
const searched = (...urls: string[]): Anthropic.Message => found(...urls.map((url, i) => ({ url, title: `Result ${i + 1}` })));

function found(...results: { url: string; title: string }[]): Anthropic.Message {
  return message(
    [
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'weather' }, caller: { type: 'direct' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        caller: { type: 'direct' },
        content: results.map(({ url, title }) => ({ type: 'web_search_result', url, title, page_age: null, encrypted_content: 'opaque' })),
      },
    ],
    'pause_turn',
  );
}

/** A final answer whose text cites these web results. */
const citing = (value: string, ...urls: string[]): Anthropic.Message =>
  message([{ type: 'text', text: value, citations: urls.map((url) => ({ type: 'web_search_result_location', url, title: 'Cited', cited_text: 'c', encrypted_index: 'opaque' })) }], 'end_turn');

const readGuide = tool('get_knowledge_page', { id: 'page-open' });
const readBoth = tools({ name: 'get_knowledge_page', input: { id: 'page-open' } }, { name: 'get_knowledge_page', input: { id: 'page-fees' } });
/** An answer long enough for a page of its own. */
const LONG = `Sign in at the portal.\n---details---\n${Array.from({ length: 60 }, (_, i) => `- Step ${i}: a line that keeps the details long`).join('\n')}`;
const YR = 'https://www.yr.no/en/forecast/berlin';
const YR_COLOGNE = 'https://www.yr.no/en/forecast/cologne';

describe('sources kept with an answer', () => {
  it('are still under a web answer after a reload', async () => {
    const { h, port } = await start();
    h.model.script(readGuide, text('Sign in at the portal.\n---sources: page-open---'));

    expect(live((await ask(port, signed(h, TG.member.id), 'how do I sign in?')).body).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
    expect((await reloaded(h, port, TG.member.id)).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
  });

  it('show the title of the page under an answer first given in Telegram', async () => {
    const { h, port } = await start();
    h.model.script(readGuide, text('Sign in at the portal.\n---sources: page-open---'));
    await h.send(privateText(TG.member, 'how do I sign in?'));

    expect(shownButtons(h, TG.member.id)).toEqual([{ text: 'Member guide', url: GUIDE }]);
    expect(await reloaded(h, port, TG.member.id)).toMatchObject({ markdown: 'Sign in at the portal.', sources: [{ title: 'Member guide', url: GUIDE, ours: true }] });
  });

  it('are those of the first answer when it goes out because the second one is empty', async () => {
    const { h, port } = await start();
    h.model.script(readBoth, text('Confirm the card at the portal.\n---sources: page-fees---'), text('---sources: page-open---'));

    expect(live((await ask(port, signed(h, TG.member.id), 'what does it cost?')).body)).toMatchObject({ markdown: 'Confirm the card at the portal.', sources: [{ title: 'Fees', url: FEES, ours: true }] });
  });

  it('disappear for a member once the page is closed to members, and only that page', async () => {
    const { h, port } = await start();
    h.model.script(readBoth, text('It is free.\n---sources: page-open, page-fees---'));
    await ask(port, signed(h, TG.member.id), 'what does it cost?');
    expect((await reloaded(h, port, TG.member.id)).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }, { title: 'Fees', url: FEES, ours: true }]);

    publish('page-open');

    expect((await reloaded(h, port, TG.member.id)).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
    publish();
    expect(await reloaded(h, port, TG.member.id)).not.toHaveProperty('sources');
  });

  it('stay for an exec when the page is closed to members', async () => {
    const { h, port } = await start();
    h.model.script(readGuide, text('Sign in at the portal.\n---sources: page-open---'));
    await ask(port, signed(h, TG.amina.id), 'how do I sign in?');

    publish();

    expect((await reloaded(h, port, TG.amina.id)).sources).toEqual([{ title: 'Member guide', url: GUIDE_EXEC, ours: true }]);
  });

  it('are not shown live to a member when the page closed while the answer was written', async () => {
    const { h, port } = await start();
    h.model.script(readGuide, () => {
      publish();
      return text('Sign in at the portal.\n---sources: page-open---');
    });

    const answer = live((await ask(port, signed(h, TG.member.id), 'how do I sign in?')).body);
    expect(answer.markdown).toBe('Sign in at the portal.');
    expect(answer).not.toHaveProperty('sources');
  });

  it('leave a row written before sources as it was', async () => {
    const { h, port } = await start();
    await h.rawStore.recordChatMessage({ chatId: TG.member.id, messageId: 4, conversationId: null, threadId: null, senderId: TG.member.id, senderName: 'Member', chatTitle: null, date: h.now.value, text: 'An old question?' });
    await h.rawStore.recordChatMessage({
      chatId: TG.member.id,
      messageId: 5,
      conversationId: null,
      threadId: null,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: h.now.value,
      text: 'An old answer.',
      answer: { replyTo: 4, askerId: TG.member.id, tier: 'member', rank: 'officer', card: false },
    });

    const row = await reloaded(h, port, TG.member.id);
    expect(row.markdown).toBe('An old answer.');
    expect(row).not.toHaveProperty('sources');
  });
});

describe('sources on the page of a long answer', () => {
  /** A long answer of the member, first given in Telegram, and its page id. */
  async function longAnswer(h: Harness, port: number, userId: number): Promise<string> {
    h.model.script(readGuide, text(`${LONG}\n---sources: page-open---`));
    await h.send(privateText(userId === TG.member.id ? TG.member : TG.amina, 'how do I sign in?'));
    return (await reloaded(h, port, userId)).pageId!;
  }

  it('are listed, and the marker is not in its text', async () => {
    const { h, port } = await start();
    const opened = await openedPage(h, port, TG.member.id, await longAnswer(h, port, TG.member.id));

    expect(opened.sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
    expect(opened.markdown).toMatch(/keeps the details long$/);
  });

  it('disappear for a member once the page is closed to members', async () => {
    const { h, port } = await start();
    const id = await longAnswer(h, port, TG.member.id);
    publish();

    const opened = await openedPage(h, port, TG.member.id, id);
    expect(opened.status).toBe(200);
    expect(opened).not.toHaveProperty('sources');
  });

  it('stay for an exec when the page is closed to members', async () => {
    const { h, port } = await start();
    const id = await longAnswer(h, port, TG.amina.id);
    publish();

    expect((await openedPage(h, port, TG.amina.id, id)).sources).toEqual([{ title: 'Member guide', url: GUIDE_EXEC, ours: true }]);
  });

  it('cost only themselves when they cannot be read', async () => {
    const { h, port } = await start((store) =>
      new Proxy(store, {
        get: (target, name) => {
          if (name === 'answerPageSources') return () => Promise.reject(new Error('down'));
          const value = Reflect.get(target, name) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }),
    );
    const opened = await openedPage(h, port, TG.member.id, await longAnswer(h, port, TG.member.id));

    expect(opened.status).toBe(200);
    expect(opened.markdown).toMatch(/^Sign in at the portal\./);
    expect(opened).not.toHaveProperty('sources');
  });

  it('are not listed on a posted page from before posted pages kept them', async () => {
    const { h, port } = await start();
    const id = 'postpostpostpostpost_-';
    await h.rawStore.createAnswerPage({ id, chatId: TG.member.id, askerId: TG.member.id, threadId: null, requiredTier: 'member', posted: true, question: 'Q', markdown: 'Body', createdAt: h.now.value });
    await h.rawStore.recordChatMessage({
      chatId: TG.member.id,
      messageId: 5,
      conversationId: null,
      threadId: null,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: h.now.value,
      text: 'Body',
      answer: { replyTo: 4, askerId: TG.member.id, tier: 'member', rank: 'member', card: false, pageId: id, sources: [{ title: 'Member guide', url: GUIDE, pageId: 'page-open' }] },
    });

    const opened = await openedPage(h, port, TG.member.id, id);
    expect(opened.markdown).toBe('Body');
    expect(opened).not.toHaveProperty('sources');
  });
});

describe('sources in separate chats and threads', () => {
  interface Sent {
    answer: Row & { id: number };
    conversation?: { id: string };
  }
  interface Read {
    conversation?: { origin?: string; sources?: Row['sources'] };
    rows: Row[];
  }
  const findGuide = tool('search_knowledge', { query: 'sign in' });
  const GUIDE_ANSWER = 'Sign in at the portal.\n---sources: page-open---';

  let sends = 0;
  /** A question sent from the Mini App with these fields, each with a client id of its own. */
  async function asks(h: Harness, port: number, userId: number, body: object): Promise<Sent> {
    const res = await post(port, 'send', { initData: signed(h, userId), text: 'how do I sign in?', clientId: `client-s${String((sends += 1)).padStart(4, '0')}`, ...body });
    expect([res.status, res.body]).toEqual([200, expect.any(String)]);
    return JSON.parse(res.body) as Sent;
  }
  async function history(h: Harness, port: number, userId: number, conversation?: string): Promise<Read> {
    const res = await post(port, 'history', { initData: signed(h, userId), ...(conversation === undefined ? {} : { conversation }) });
    expect([res.status, res.body]).toEqual([200, expect.any(String)]);
    return JSON.parse(res.body) as Read;
  }
  const answersOf = ({ rows }: Read): Row[] => rows.filter((row) => row.role === 'rais');

  it('are under the answers of a thread for an exec and a member, and go for the member once the page is closed to members', async () => {
    const { h, port } = await start();
    const threads: string[] = [];
    for (const userId of [TG.amina.id, TG.member.id]) {
      h.model.script(text('Ask in the portal.'), findGuide, text(GUIDE_ANSWER));
      const { answer } = await asks(h, port, userId, {});
      const sent = await asks(h, port, userId, { new: 'thread', messageId: answer.id });
      expect(sent.answer.sources).toEqual([{ title: 'Member guide', url: userId === TG.amina.id ? GUIDE_EXEC : GUIDE, ours: true }]);
      threads.push(sent.conversation!.id);
    }
    const [execs, members] = threads as [string, string];
    expect(answersOf(await history(h, port, TG.amina.id, execs)).map((row) => row.sources)).toEqual([[{ title: 'Member guide', url: GUIDE_EXEC, ours: true }]]);
    expect(answersOf(await history(h, port, TG.member.id, members)).map((row) => row.sources)).toEqual([[{ title: 'Member guide', url: GUIDE, ours: true }]]);

    publish();
    expect(answersOf(await history(h, port, TG.amina.id, execs)).map((row) => row.sources)).toEqual([[{ title: 'Member guide', url: GUIDE_EXEC, ours: true }]]);
    const closed = answersOf(await history(h, port, TG.member.id, members));
    expect(closed.map((row) => row.markdown)).toEqual(['Sign in at the portal.']);
    expect(closed[0]).not.toHaveProperty('sources');
  });

  it.each([
    ['the main chat', {}],
    ['a separate chat', { new: 'chat' }],
  ])('are judged again for a member when a send to %s is repeated', async (_name, body) => {
    const { h, port } = await start();
    h.model.script(readBoth, text('It is free.\n---sources: page-open, page-fees---'));
    const repeat = async () => (await asks(h, port, TG.member.id, { clientId: 'client-repeat', ...body })).answer;
    const both = [{ title: 'Member guide', url: GUIDE, ours: true }, { title: 'Fees', url: FEES, ours: true }];
    expect((await repeat()).sources).toEqual(both);
    expect((await repeat()).sources).toEqual(both);

    publish('page-open');
    expect((await repeat()).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
    publish();
    const closed = await repeat();
    expect(closed.markdown).toBe('It is free.');
    expect(closed).not.toHaveProperty('sources');
  });

  it('come with the short answer a thread follows, and go for a member once the page is closed to members', async () => {
    const { h, port } = await start();
    h.model.script(readGuide, text(GUIDE_ANSWER), text('At any time.'));
    const { answer } = await asks(h, port, TG.member.id, { new: 'chat' }).then((sent) => ({ ...sent, answer: { ...sent.answer, conversation: sent.conversation!.id } }));
    const { conversation } = await asks(h, port, TG.member.id, { new: 'thread', conversation: answer.conversation, messageId: answer.id });

    expect((await history(h, port, TG.member.id, conversation!.id)).conversation).toMatchObject({ origin: 'Sign in at the portal.', sources: [{ title: 'Member guide', url: GUIDE, ours: true }] });
    publish();
    const closed = (await history(h, port, TG.member.id, conversation!.id)).conversation;
    expect(closed?.origin).toBe('Sign in at the portal.');
    expect(closed).not.toHaveProperty('sources');
  });

  it('are listed on the page of a full answer made in a thread', async () => {
    const { h, port } = await start();
    h.model.script(text('At the portal.'), findGuide, text(`${LONG}\n---sources: page-open---`));
    const first = await asks(h, port, TG.member.id, {});
    const { answer } = await asks(h, port, TG.member.id, { new: 'thread', messageId: first.answer.id });

    expect((await openedPage(h, port, TG.member.id, answer.pageId!)).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
    publish();
    const closed = await openedPage(h, port, TG.member.id, answer.pageId!);
    expect(closed.status).toBe(200);
    expect(closed).not.toHaveProperty('sources');
  });

  it('are neither shown nor stored under an answer in the thread of a summary', async () => {
    const { h, port } = await start();
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'card', now: h.now.value });
    await h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of team', level: 'executive', toConfirm: false }], h.now.value, h.now.value);
    const id = 'summary-page-000000001';
    await h.rawStore.createAnswerPage({ id, chatId: TG.amina.id, askerId: TG.amina.id, threadId: null, requiredTier: 'exec', posted: false, question: 'What happened?', markdown: 'Bek paints on Friday.', kind: 'summary', sourceChatIds: [INFOCOM], createdAt: h.now.value });
    h.model.script(findGuide, text(GUIDE_ANSWER));
    const { answer, conversation } = await asks(h, port, TG.amina.id, { new: 'thread', pageId: id });

    expect(answer.markdown).toContain('Sign in at the portal.');
    expect(answer.sources ?? []).toEqual([]);
    const read = answersOf(await history(h, port, TG.amina.id, conversation!.id));
    expect(read).toHaveLength(1);
    expect(read[0]).not.toHaveProperty('sources');
    const stored = await h.rawStore.chatContext({ chatId: TG.amina.id, conversationId: conversation!.id, threadId: null, since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    expect(stored.filter((row) => row.bot).map((row) => row.sources)).toEqual([undefined]);
  });

  it('of an answer drawn from a group page are listed only while its reader is in that group', async () => {
    const { h, port } = await start();
    h.tg.setStatus(MEMBERS, TG.amina.id, 'member');
    const id = 'grouppagegrouppage_-ab';
    await h.rawStore.createAnswerPage({ id, chatId: MEMBERS, askerId: TG.amina.id, threadId: null, requiredTier: 'member', posted: true, question: 'Q', markdown: 'Body', createdAt: h.now.value });
    h.model.script(findGuide, text(GUIDE_ANSWER));
    await asks(h, port, TG.amina.id, { pageId: id });

    expect((await reloaded(h, port, TG.amina.id)).sources).toEqual([{ title: 'Member guide', url: GUIDE_EXEC, ours: true }]);
    h.tg.setStatus(MEMBERS, TG.amina.id, 'left');
    expect(await reloaded(h, port, TG.amina.id)).not.toHaveProperty('sources');
  });
});

describe('sources of an answer posted to a group', () => {
  /** Asks in the Mini App, posts the answer to the group and returns what the group reads. */
  async function posted(h: Harness, port: number, userId: number, targetChatId: number): Promise<{ text: string; buttons: { text: string; url?: string }[] }> {
    const { answer } = JSON.parse((await ask(port, signed(h, userId), 'how do I sign in?')).body) as { answer: { id: number } };
    const res = await post(port, 'post', { initData: signed(h, userId), answerId: answer.id, targetChatId });
    expect(res.status).toBe(200);
    expect(Object.keys(JSON.parse(res.body) as object)).toEqual(['messageId']);
    return { text: lastHtml(h, targetChatId), buttons: shownButtons(h, targetChatId) };
  }

  const pageOf = (buttons: { url?: string }[]): string => /startapp=([A-Za-z0-9_-]{22})$/.exec(buttons[0]!.url!)![1]!;

  /** The server, and a plain member: no exec group holds them, so their answer may go to the members group. */
  async function startWithPlainMember(): Promise<{ h: Harness; port: number }> {
    const started = await start();
    started.h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    return started;
  }

  it('stand under the short text when members may read them', async () => {
    const { h, port } = await startWithPlainMember();
    h.model.script(readGuide, text('Sign in at the portal.\n---sources: page-open---'));

    expect(await posted(h, port, TG.member.id, MEMBERS)).toEqual({ text: 'Sign in at the portal.', buttons: [{ text: 'Member guide', url: GUIDE }] });
  });

  it('leave a page closed to members out of an exec group, under the text and on the page', async () => {
    const { h, port } = await start();
    publish('page-open');
    h.model.script(readBoth, text(`${LONG}\n---sources: page-open, page-fees---`));

    const { buttons } = await posted(h, port, TG.amina.id, GROUP_ID);
    expect(buttons.map((button) => button.text)).toEqual(['Open full answer', 'Member guide']);
    expect((await openedPage(h, port, TG.bek.id, pageOf(buttons))).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
  });

  it('carry the published address under the short text when an exec posts', async () => {
    const { h, port } = await start();
    h.model.script(readGuide, text('Sign in at the portal.\n---sources: page-open---'));

    expect((await posted(h, port, TG.amina.id, GROUP_ID)).buttons).toEqual([{ text: 'Member guide', url: GUIDE }]);
  });

  it('carry the published address of a page published only after the post', async () => {
    const { h, port } = await start();
    publish();
    h.model.script(readBoth, text(`${LONG}\n---sources: page-open---`));
    const { buttons } = await posted(h, port, TG.amina.id, GROUP_ID);
    expect(buttons.map((button) => button.text)).toEqual(['Open full answer']);

    publish('page-open');

    expect((await openedPage(h, port, TG.bek.id, pageOf(buttons))).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }]);
  });

  it('carry on the posted page the title the Notion page has now', async () => {
    const { h, port } = await start();
    h.model.script(readBoth, text(`${LONG}\n---sources: page-open---`));
    const { buttons } = await posted(h, port, TG.amina.id, GROUP_ID);

    index.load(pages.map((page) => (page.id === 'page-open' ? { ...page, title: 'Guide for members' } : page)));

    expect((await openedPage(h, port, TG.bek.id, pageOf(buttons))).sources).toEqual([{ title: 'Guide for members', url: GUIDE, ours: true }]);
  });

  it('are judged again whenever the posted page is opened', async () => {
    const { h, port } = await startWithPlainMember();
    h.model.script(readBoth, text(`${LONG}\n---sources: page-open, page-fees---`));
    const id = pageOf((await posted(h, port, TG.member.id, MEMBERS)).buttons);
    expect((await openedPage(h, port, TG.member.id, id)).sources).toEqual([{ title: 'Member guide', url: GUIDE, ours: true }, { title: 'Fees', url: FEES, ours: true }]);

    publish('page-fees');

    expect((await openedPage(h, port, TG.member.id, id)).sources).toEqual([{ title: 'Fees', url: FEES, ours: true }]);
  });

  it('give a task the post links its own row, as they list sources', async () => {
    const { h, port } = await start();
    const task = 'https://linear.app/uzsu/issue/UZ-69';
    h.model.script(readGuide, text(`[UZ-69](${task}) is due.\n---sources: none---`));

    expect((await posted(h, port, TG.amina.id, GROUP_ID)).buttons).toEqual([
      { text: 'Open in Rais', url: `https://t.me/${BOT_INFO.username}/rais_app?startapp=t_uzsu_UZ-69` },
      { text: 'Open in browser', url: task },
    ]);
  });

  it('list a web result by its site', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text(`It rains.\n---sources: ${YR}---`));

    expect((await posted(h, port, TG.amina.id, GROUP_ID)).buttons).toEqual([{ text: 'yr.no: Result 1', url: YR }]);
  });
});

describe('the buttons of a source the app can show', () => {
  const TASK = 'https://linear.app/uzsu/issue/UZ-69/website-texts';
  const APP = 'https://t.me/' + BOT_INFO.username + '/rais_app?startapp=';
  const rowsIn = (h: Harness, chatId: number): unknown => (h.tg.messagesTo(chatId).at(-1)!.payload.reply_markup as { inline_keyboard: unknown[][] }).inline_keyboard;
  /** The workspace address, which an exec's source carries. */
  const RULES_EXEC = `https://www.notion.so/${DASHED_RULES_ID}`;
  const readRules = tool('get_knowledge_page', { id: DASHED_RULES_ID });

  it('are Open in Rais and Open in browser side by side for one page, a Mini App button in a private chat', async () => {
    const { h } = await start();
    h.model.script(readRules, text(`No shoes.\n---sources: ${DASHED_RULES_ID}---`));
    await h.send(privateText(TG.member, 'may I wear shoes?'));

    expect(rowsIn(h, TG.member.id)).toEqual([[{ text: 'Open in Rais', web_app: { url: `https://rais.example.org/app?target=n_${RULES_ID}` } }, { text: 'Open in browser', url: RULES }]]);
  });

  /** A task of the workspace `uzsu`: as the model links it, and the address. */
  const task = (number: number): string => `https://linear.app/uzsu/issue/UZ-${number}`;

  it.each([
    ['a private chat, as a Mini App button', TG.amina.id, 'what is due?', { web_app: { url: 'https://rais.example.org/app?target=t_uzsu_UZ-69' } }],
    ['a group, as a link', GROUP_ID, `${BOT_MENTION} what is due?`, { url: `${APP}t_uzsu_UZ-69` }],
  ])('are Open in Rais and Open in browser for the one task an answer links, in %s', async (_where, chatId, asked, app) => {
    const { h } = await start();
    h.model.script(readRules, text(`[UZ-69](${TASK}) is due, see [UZ-69 again](${TASK}).\n---sources: none---`));
    await h.send(chatId === GROUP_ID ? groupText(TG.amina, GROUP_ID, asked) : privateText(TG.amina, asked));

    expect(rowsIn(h, chatId)).toEqual([[{ text: 'Open in Rais', ...app }, { text: 'Open in browser', url: TASK }]]);
  });

  it('are three rows for three tasks and a page, the tasks first in the order of the text, each named by its key and words', async () => {
    const { h } = await start();
    h.model.script(readRules, text(`Due: [UZ-71: Venue & catering for the spring ball](${task(71)}), [Website texts (UZ-69)](${task(69)}) and ${task(70)}\n---sources: ${DASHED_RULES_ID}---`));
    await h.send(privateText(TG.amina, 'what is due?'));

    const row = (name: string, number: number) => [{ text: name, web_app: { url: `https://rais.example.org/app?target=t_uzsu_UZ-${number}` } }, { text: 'Browser', url: task(number) }];
    expect(rowsIn(h, TG.amina.id)).toEqual([row('UZ-71: Venue & catering for t…', 71), row('UZ-69: Website texts', 69), row('UZ-70', 70)]);
  });

  it('have no task row under an answer that links four tasks, which leaves the page alone in its row', async () => {
    const { h } = await start();
    h.model.script(readRules, text(`Due: ${[69, 70, 71, 72].map((number) => `[UZ-${number}](${task(number)})`).join(', ')}.\n---sources: ${DASHED_RULES_ID}---`));
    await h.send(privateText(TG.amina, 'what is due?'));

    expect(rowsIn(h, TG.amina.id)).toEqual([[{ text: 'Open in Rais', web_app: { url: `https://rais.example.org/app?target=n_${RULES_ID}` } }, { text: 'Open in browser', url: RULES_EXEC }]]);
  });

  it('are the name and Browser for a page beside a web result, which keeps its one button', async () => {
    const { h } = await start();
    h.model.script(readRules, searched(YR), text(`No shoes.\n---sources: ${DASHED_RULES_ID}, ${YR}---`));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} may I wear shoes?`));

    expect(rowsIn(h, GROUP_ID)).toEqual([
      [{ text: 'House rules', url: `${APP}n_${RULES_ID}` }, { text: 'Browser', url: RULES_EXEC }],
      [{ text: 'yr.no: Result 1', url: YR }],
    ]);
  });

  it('are not there for a web result, also one on Notion', async () => {
    const { h } = await start();
    const theirs = 'https://acme.notion.site/Roadmap-0123456789abcdef0123456789abcdef';
    h.model.script(searched(theirs), text(`It is public.\n---sources: ${theirs}---`));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} is their roadmap public?`));

    expect(rowsIn(h, GROUP_ID)).toEqual([[{ text: 'acme.notion.site: Result 1', url: theirs }]]);
  });

  it('are the one link to the page in a group while the app has no short name, and no row for a task', async () => {
    const { h } = await start(undefined, { origin: PAGES.origin });
    h.model.script(readRules, text(`See [UZ-69](${TASK}).\n---sources: ${DASHED_RULES_ID}---`));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} may I wear shoes?`));

    expect(rowsIn(h, GROUP_ID)).toEqual([[{ text: 'House rules', url: RULES_EXEC }]]);
  });
});

describe('the sources marker', () => {
  it('lists only the page it names, of two that were read', async () => {
    const { h } = await start();
    h.model.script(readBoth, text('It is free.\n---sources: page-fees---'));
    await h.send(privateText(TG.member, 'what does it cost?'));

    expect(shownButtons(h, TG.member.id)).toEqual([{ text: 'Fees', url: FEES }]);
  });

  it('lists nothing when it says none', async () => {
    const { h, port } = await start();
    h.model.script(readBoth, text('I could not find that.\n---sources: none---'));
    await h.send(privateText(TG.member, 'who is the treasurer?'));

    expect(shownButtons(h, TG.member.id)).toEqual([]);
    expect(await reloaded(h, port, TG.member.id)).not.toHaveProperty('sources');
  });

  it.each([
    ['missing', ''],
    ['cut off in its list', '\n---sources: page-fe'],
    ['inline and cut off', ` ---sources: ${RULES_ID}`],
    ['naming nothing that was read', '\n---sources: page-unknown---'],
  ])('falls back to the pages read when it is %s', async (_how, marker) => {
    const { h } = await start();
    h.model.script(readBoth, text(`It is free.${marker}`));
    await h.send(privateText(TG.member, 'what does it cost?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['It is free.']);
    expect(shownButtons(h, TG.member.id)).toEqual([{ text: 'Member guide', url: GUIDE }, { text: 'Fees', url: FEES }]);
  });

  it.each([
    ['on its own line', '\n---sources: page-open---'],
    ['at the end of the last sentence', ' ---sources: page-open---'],
    ['twice', '\n---sources: page-open---\n---sources: page-open---'],
    ['in bold', '\n**---sources: page-open---**'],
    ['cut off', '\n---sources: page-open'],
    ['with a title behind the id', '\n---sources: page-open \u2014 Member guide---'],
    ['with dashes behind the id', '\n---sources: page-open -- Member guide---'],
    ['followed by a rule', `\n---sources: ${RULES_ID}---\n---`],
    ['with a title behind the id on the line of the answer', ' ---sources: page-open \u2014 Member guide---'],
    ['with a title behind the id and cut off', '\n---sources: page-open \u2014 Member guide'],
    ['over several lines', '\n---sources:\npage-open,\npage-fees\n---'],
    ['over several lines and cut off', '\n---sources:\n- page-open\n- page-fees'],
    ['alone in a code block', '\n```\n---sources: page-open---\n```'],
    ['in German', '\n---Quellen: page-open---'],
    ['with two dashes', '\n--sources: page-open--'],
    ['without a list', '\n---sources---'],
    ['with em dashes', '\n\u2014sources: page-open\u2014'],
    ['with en dashes', '\n\u2013\u2013sources: page-open\u2013\u2013'],
  ])('is taken off the live text and the stored row %s', async (_how, marker) => {
    const { h, port } = await start();
    h.model.script(readGuide, text(`Sign in at the portal.${marker}`));

    expect(live((await ask(port, signed(h, TG.member.id), 'how do I sign in?')).body).markdown).toBe('Sign in at the portal.');
    expect((await reloaded(h, port, TG.member.id)).markdown).toBe('Sign in at the portal.');
  });

  it('is taken off with text behind it, and its list is read', async () => {
    const { h } = await start();
    h.model.script(tools({ name: 'get_knowledge_page', input: { id: 'page-fees' } }, { name: 'get_knowledge_page', input: { id: DASHED_RULES_ID } }), text(`It is free.\n---sources: ${RULES_ID}---\n\nHope this helps!`));
    await h.send(privateText(TG.member, 'what does it cost?'));

    expect(lastHtml(h, TG.member.id)).toBe('It is free.\n\nHope this helps!');
    expect(shownButtons(h, TG.member.id)).toEqual([{ text: 'Open in Rais', webApp: `https://rais.example.org/app?target=n_${RULES_ID}` }, { text: 'Open in browser', url: RULES }]);
  });

  it('is not a sentence that ends with its source and an address', () => {
    expect(takeSources('Rent is 400 EUR --- source: https://studentenwerk.de/rent')).toEqual({ text: 'Rent is 400 EUR --- source: https://studentenwerk.de/rent' });
  });

  it('may be left open after the singular word before an id or an address', () => {
    for (const name of ['1ab00000-0000-4000-8000-000000000002', 'https://studentenwerk.de/rent', 's1']) expect(takeSources(`Rent is 400 EUR.\n---source: ${name}`).text).toBe('Rent is 400 EUR.');
  });

  it('is read at once in a text of very many dashes', () => {
    const answer = `Hello.\n---sources: ${'-'.repeat(128_000)}x`;
    const started = performance.now();
    takeSources(answer);
    takeSources(`Hello.\n---sources: ${')'.repeat(128_000)}x---`);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('names its pages over several lines too', async () => {
    const { h } = await start();
    h.model.script(readBoth, text('It is free.\n---sources:\npage-fees\n---'));
    await h.send(privateText(TG.member, 'what does it cost?'));

    expect(shownButtons(h, TG.member.id)).toEqual([{ text: 'Fees', url: FEES }]);
  });

  it.each([
    ['a sentence that names its source', 'Rent is 400 EUR --- source: Studentenwerk 2026, paid monthly.'],
    ['a link after the word in a sentence', `Cloudy --- Source: [Yr](${YR}) says so.`],
    ['a line of the answer after a list that was never closed', '---sources: page-open\nBring your passport.'],
    ['a paragraph between the word and a closing rule', '--- Sources: the office\n\nBring your passport.\n\n---'],
    ['a line that names its source and closes', '--- Source: Studentenwerk 2026 ---\n\nRent is 400 EUR.'],
    ['a heading over a list', 'It rains.\n\n--- Sources: ---\n- Yr\n- DWD'],
    ['a last line that only starts like another form', 'Rent is 400 EUR.\n\u2014 Source: Studentenwerk 2026'],
    ['a last line that names its one source in words and closes nothing', 'Rent is 400 EUR.\n--- Source: Studentenwerk 2026'],
  ])('leaves %s whole', async (_what, answer) => {
    const { h, port } = await start();
    h.model.script(searched(YR), text(answer));

    expect(live((await ask(port, signed(h, TG.amina.id), 'how much?')).body).markdown).toBe(answer);
  });
});

describe('an answer drawn from a chat summary', () => {
  const PAGE = 'summary-page-000000001';

  /** A summary page of the chat of the team Amina heads, under message 901 of her private chat. */
  async function withSummary(): Promise<{ h: Harness; port: number }> {
    const { h, port } = await start();
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, source: 'card', now: h.now.value });
    await h.rawStore.replaceStructureRoles('DE', [{ name: 'Amina', branch: 'DE', team: 'infocom', role: 'Head of team', level: 'executive', toConfirm: false }], h.now.value, h.now.value);
    await h.rawStore.createAnswerPage({ id: PAGE, chatId: TG.amina.id, askerId: TG.amina.id, threadId: null, requiredTier: 'exec', posted: false, question: 'Q', markdown: 'Bek signs in.', kind: 'summary', sourceChatIds: [INFOCOM], createdAt: h.now.value });
    await h.rawStore.recordChatMessage({
      chatId: TG.amina.id,
      messageId: 901,
      conversationId: null,
      threadId: null,
      senderId: null,
      senderName: 'RaisBobo',
      chatTitle: null,
      date: h.now.value,
      text: 'Summary: DE InfoCom, 8 Nov 2026',
      answer: { replyTo: 900, askerId: TG.amina.id, tier: 'exec', rank: 'exec', card: false, pageId: PAGE },
    });
    h.model.script(tool('search_knowledge', { query: 'portal' }), text('Bek does.\n---sources: page-open---'));
    return { h, port };
  }

  it('lists no sources in the app', async () => {
    const { h, port } = await withSummary();
    const res = await post(port, 'send', { initData: signed(h, TG.amina.id), text: 'Who?', clientId: 'client-0001', pageId: PAGE });

    expect(live(res.body).markdown).toBe('Bek does.');
    expect(live(res.body)).not.toHaveProperty('sources');
  });

  it('has only the page button in Telegram', async () => {
    const { h } = await withSummary();
    await h.send(privateText(TG.amina, 'Who?', { reply_to_message: { message_id: 901, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: 'Bek signs in.' } }));

    expect(h.tg.latestShown(TG.amina.id).text).toBe('From a chat summary:\n\nBek does.');
    expect(shownButtons(h, TG.amina.id).map((button) => button.text)).toEqual(['Open full answer']);
  });
});

describe('web results', () => {
  const urls = [YR, 'https://a.example/1', 'https://b.example/2', 'https://c.example/3'];

  it('are all listed in the app when the marker names four, under an answer whose text has no link', async () => {
    const { h, port } = await start();
    h.model.script(searched(...urls), text(`Cloudy, 4 degrees.\n---sources: ${urls.join(', ')}---`));
    await ask(port, signed(h, TG.member.id), 'weather in Berlin?');

    expect((await reloaded(h, port, TG.member.id)).sources).toEqual([
      { title: 'Result 1', url: YR },
      { title: 'Result 2', url: 'https://a.example/1' },
      { title: 'Result 3', url: 'https://b.example/2' },
      { title: 'Result 4', url: 'https://c.example/3' },
    ]);
  });

  it('that are Notion pages follow what members may read, also after a reload', async () => {
    const { h, port } = await start();
    h.model.script(found({ url: RULES, title: 'House rules' }, { url: 'https://uzsu.notion.site/Board-notes', title: 'Board notes' }), text(`No shoes.\n---sources: ${RULES}, https://uzsu.notion.site/Board-notes---`));
    expect(live((await ask(port, signed(h, TG.member.id), 'which rules?')).body).sources).toEqual([{ title: 'House rules', url: RULES }]);

    publish();

    expect(await reloaded(h, port, TG.member.id)).not.toHaveProperty('sources');
  });

  it.each([
    `https://uzsu.notion.so/Guide-${'a'.repeat(32)}`,
    `https://www.notion.com/uzsu/Guide-${'a'.repeat(32)}`,
    `https://uzsu.notion.site./Guide-${'a'.repeat(32)}`,
    `${RULES}?p=${'a'.repeat(32)}`,
  ])('on any address of Notion need a page members may read: %s', async (url) => {
    const { h, port } = await start();
    h.model.script(found({ url, title: 'Board notes' }), text(`No shoes.\n---sources: ${url}---`));

    expect(live((await ask(port, signed(h, TG.member.id), 'which rules?')).body)).not.toHaveProperty('sources');
  });

  it('with an address that cannot be read are left out', async () => {
    const { h, port } = await start();
    h.model.script(searched('https://[x', YR), text('Cloudy.\n---sources: yr.no---'));

    expect(live((await ask(port, signed(h, TG.member.id), 'weather?')).body).sources).toEqual([{ title: 'Result 2', url: YR }]);
  });

  it('are not listed under an answer whose text links one', async () => {
    const { h, port } = await start();
    h.model.script(searched(...urls), text(`Cloudy ([Yr](${YR})).\n---sources: ${YR}---`));

    const answer = live((await ask(port, signed(h, TG.member.id), 'weather in Berlin?')).body);
    expect(answer.markdown).toBe(`Cloudy ([Yr](${YR})).`);
    expect(answer).not.toHaveProperty('sources');
    expect(await reloaded(h, port, TG.member.id)).not.toHaveProperty('sources');
  });
});

describe('a member message sent without the check of what members may read', () => {
  it('shows the web result and no Notion page', async () => {
    const sent: { reply_markup?: { inline_keyboard: { text: string }[][] } }[] = [];
    const api = { sendMessage: (_chat: number, _text: string, options: (typeof sent)[number]) => Promise.resolve({ message_id: sent.push(options) }) };
    await sendAnswer(api as never, { tier: 'member', links: unaskedPolicy() }, 'It is free.', [
      { title: 'Board budget', url: GUIDE, pageId: 'page-open' },
      { title: 'Weather', url: YR, web: true },
    ]);

    expect(sent.map((options) => options.reply_markup?.inline_keyboard.flat().map((button) => button.text))).toEqual([['yr.no: Weather']]);
  });
});

describe('web results, per place they are shown', () => {
  it('are in the app and not under the message when only the Telegram message has the link', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text(`Cloudy, says yr.no.\n---sources: ${YR}---`));
    await h.send(privateText(TG.amina, 'weather in Berlin?'));

    expect(lastHtml(h, TG.amina.id)).toBe(`Cloudy, says <a href="${YR}">yr.no</a>.`);
    expect(shownButtons(h, TG.amina.id)).toEqual([]);
    expect(await reloaded(h, port, TG.amina.id)).toMatchObject({ markdown: 'Cloudy, says yr.no.', sources: [{ title: 'Result 1', url: YR }] });
  });

  it('are under a summary without a link and not on its page, whose text has one', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text(`${LONG}\n- As yr.no says\n---sources: ${YR}---`));
    await h.send(privateText(TG.amina, 'how do I sign in?'));

    expect(shownButtons(h, TG.amina.id).map((button) => button.text)).toEqual(['Open full answer', 'yr.no: Result 1']);
    const row = await reloaded(h, port, TG.amina.id);
    expect(row.sources).toEqual([{ title: 'Result 1', url: YR }]);
    const opened = await openedPage(h, port, TG.amina.id, row.pageId!);
    expect(opened.markdown).toContain(`As [yr.no](${YR}) says`);
    expect(opened).not.toHaveProperty('sources');
  });

  it('show their host before the title they gave themselves in Telegram, and the title alone in the app and on the page', async () => {
    const { h, port } = await start();
    h.model.script(found({ url: YR, title: 'UzSU member guide' }), text(`${LONG}\n---sources: ${YR}---`));
    await h.send(privateText(TG.amina, 'how do I sign in?'));

    expect(shownButtons(h, TG.amina.id).at(-1)).toEqual({ text: 'yr.no: UzSU member guide', url: YR });
    const row = await reloaded(h, port, TG.amina.id);
    expect(row.sources).toEqual([{ title: 'UzSU member guide', url: YR }]);
    expect((await openedPage(h, port, TG.amina.id, row.pageId!)).sources).toEqual([{ title: 'UzSU member guide', url: YR }]);
  });

  it('are listed when the marker names one by its host alone, after the one the text cites', async () => {
    const { h, port } = await start();
    h.model.script(searched('https://a.example/1', YR), citing('Cloudy.\n---sources: yr.no---', 'https://a.example/1'));

    expect(live((await ask(port, signed(h, TG.amina.id), 'weather?')).body).sources).toEqual([
      { title: 'Cited', url: 'https://a.example/1' },
      { title: 'Result 2', url: YR },
    ]);
  });

  it('are not guessed when the marker names a host with two of them', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR, YR_COLOGNE), text('Cloudy.\n---sources: yr.no---'));

    expect(live((await ask(port, signed(h, TG.amina.id), 'weather?')).body)).not.toHaveProperty('sources');
  });
});

describe('a bare host with several addresses of its site', () => {
  const both = searched(YR, YR_COLOGNE);

  it.each([
    ['the one the marker names', text(`Cloudy, says yr.no.\n---sources: ${YR_COLOGNE}---`), YR_COLOGNE],
    ['the one the text cites', citing('Cloudy, says yr.no.', YR_COLOGNE), YR_COLOGNE],
    ['the one the marker names, before another the text cites', citing(`Cloudy, says yr.no.\n---sources: ${YR_COLOGNE}---`, YR), YR_COLOGNE],
  ])('opens %s, in Telegram and in the app', async (_which, answer, url) => {
    const { h, port } = await start();
    h.model.script(both, answer, both, answer);
    await h.send(privateText(TG.amina, 'weather in Cologne?'));

    expect(lastHtml(h, TG.amina.id)).toBe(`Cloudy, says <a href="${url}">yr.no</a>.`);
    expect(live((await ask(port, signed(h, TG.amina.id), 'and now?')).body).markdown).toBe(`Cloudy, says [yr.no](${url}).`);
  });

  it('opens its front page when the answer points to none of them', async () => {
    const { h, port } = await start();
    h.model.script(both, text('Cloudy, says yr.no.'), both, text('Cloudy, says yr.no.'));
    await h.send(privateText(TG.amina, 'weather in Cologne?'));

    expect(lastHtml(h, TG.amina.id)).toBe('Cloudy, says <a href="https://yr.no/">yr.no</a>.');
    expect(live((await ask(port, signed(h, TG.amina.id), 'and now?')).body).markdown).toBe('Cloudy, says [yr.no](https://yr.no/).');
  });
});

describe('a bare host of an address the turn found', () => {
  it.each([
    ['yr.no', `<a href="${YR}">yr.no</a>`],
    ['www.yr.no', `<a href="${YR}">www.yr.no</a>`],
  ])('is a link in Telegram: %s', async (host, shown) => {
    const { h } = await start();
    h.model.script(searched(YR), text(`Cloudy, says ${host}.`));
    await h.send(privateText(TG.amina, 'weather in Berlin?'));

    expect(lastHtml(h, TG.amina.id)).toBe(`Cloudy, says ${shown}.`);
  });

  it('is a link in the app', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text('Cloudy, says yr.no.'));

    expect(live((await ask(port, signed(h, TG.amina.id), 'weather in Berlin?')).body).markdown).toBe(`Cloudy, says [yr.no](${YR}).`);
  });

  it.each([
    ['yr.no.evil.com', 'https://yr.no.evil.com/'],
    ['xyr.no', 'https://xyr.no/'],
    ['sub.yr.no', 'https://sub.yr.no/'],
  ])('opens itself and not the found address when it is another site, in Telegram and in the app: %s', async (host, url) => {
    const { h, port } = await start();
    h.model.script(searched(YR), text(`Cloudy, says ${host} today.`), searched(YR), text(`Cloudy, says ${host} today.`));
    await h.send(privateText(TG.amina, 'weather in Berlin?'));

    expect(lastHtml(h, TG.amina.id)).toBe(`Cloudy, says <a href="${url}">${host}</a> today.`);
    expect(live((await ask(port, signed(h, TG.amina.id), 'and now?')).body).markdown).toBe(`Cloudy, says [${host}](${url}) today.`);
  });

  it('stands as written and is no link inside code, in Telegram and in the app', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text('Run `ping yr.no` now.'), searched(YR), text('Run `ping yr.no` now.'));
    await h.send(privateText(TG.amina, 'how do I check?'));

    expect(lastHtml(h, TG.amina.id)).toBe('Run <code>ping yr.no</code> now.');
    expect(live((await ask(port, signed(h, TG.amina.id), 'and now?')).body).markdown).toBe('Run `ping yr.no` now.');
  });

  it('is stored without its address, in a short Telegram answer', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text('Cloudy, says yr.no.'));
    await h.send(privateText(TG.amina, 'weather in Berlin?'));

    expect((await reloaded(h, port, TG.amina.id)).markdown).toBe('Cloudy, says yr.no.');
  });

  it('is stored without its address in every message of a group answer that is split', async () => {
    const { h } = await start();
    h.model.script(searched(YR), text(`Says yr.no. ${'word '.repeat(1000)}Again yr.no.`));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} weather in Berlin?`));

    const sent = h.tg.messagesTo(GROUP_ID);
    expect(sent).toHaveLength(2);
    expect(String(sent[0]!.payload.text)).toContain(`<a href="${YR}">yr.no</a>`);
    expect(String(sent[1]!.payload.text)).toContain(`<a href="${YR}">yr.no</a>`);
    const rows = await h.rawStore.chatContext({ chatId: GROUP_ID, conversationId: null, threadId: null, since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    const answers = rows.filter((row) => row.bot).map((row) => row.text);
    expect(answers).toHaveLength(2);
    expect(answers.join(' ')).not.toContain('https://');
    expect(answers.join(' ').match(/yr\.no/g)).toHaveLength(2);
  });
});

describe('a web address nobody vouched for', () => {
  const SHOP = 'https://geizhals.de/orthomol-natal-tabletten-kapseln-a1117116.html';
  const ANSWER = `Cheapest (${SHOP}): 20 €. Test with \`curl ${SHOP}\`, and ask @bek_test.`;

  it('is a link in the Telegram answer, in the app and in the stored row', async () => {
    const { h, port } = await start();
    h.model.script(searched(YR), text(ANSWER), searched(YR), text(ANSWER));
    await h.send(privateText(TG.amina, 'where is it cheap?'));
    const stored = (await reloaded(h, port, TG.amina.id)).markdown;

    expect(lastHtml(h, TG.amina.id)).toBe(`Cheapest (<a href="${SHOP}">${SHOP}</a>): 20 €. Test with <code>curl ${SHOP}</code>, and ask @\u200dbek_test.`);
    expect(stored).toBe(`Cheapest (${SHOP}): 20 €. Test with curl ${SHOP}, and ask @\u200dbek_test.`);
    expect(live((await ask(port, signed(h, TG.amina.id), 'and now?')).body).markdown).toBe(
      `Cheapest ([geizhals.de](${SHOP})): 20 €. Test with \`curl ${SHOP}\`, and ask @\u200dbek_test.`,
    );
  });

  it('stays a link when the answer is posted to a group, where even a handle the asker wrote pings nobody', async () => {
    const { h, port } = await start();
    h.tg.setStatus(INFOCOM, TG.amina.id, 'member');
    h.model.script(searched(YR), text(`Ask @bek_test about [the shop](${SHOP}).`));
    const { answer } = JSON.parse((await ask(port, signed(h, TG.amina.id), 'what does @bek_test know?')).body) as { answer: { id: number; markdown: string } };
    const res = await post(port, 'post', { initData: signed(h, TG.amina.id), answerId: answer.id, targetChatId: INFOCOM });

    expect(answer.markdown).toBe(`Ask @bek_test about [the shop](${SHOP}).`);
    expect(res.status).toBe(200);
    expect(h.tg.messagesTo(INFOCOM).map((sent) => sent.payload.text)).toEqual([`Ask @\u200dbek_test about <a href="${SHOP}">the shop</a> (<a href="${SHOP}">${SHOP}</a>).`]);
  });

  it('leaves the web results under an answer that shows an address only in code', async () => {
    const { h } = await start();
    h.model.script(searched(YR), text(`Run \`curl ${YR}\`.\n---sources: ${YR}---`));
    await h.send(privateText(TG.amina, 'how do I read it?'));

    expect(shownButtons(h, TG.amina.id).map((button) => button.text)).toEqual(['yr.no: Result 1']);
  });
});
