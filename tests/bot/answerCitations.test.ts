import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { startWebServer, type WebServer } from '../../src/web/server';
import { send } from '../helpers/answerPageWeb';
import { ask, PAGES, post, signed, TOKEN } from '../helpers/chatWeb';
import { message, text, tools } from '../helpers/fakeModel';
import { knowledgePage } from '../helpers/fakeNotion';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

// The numbers in an answer, from the marks the model writes to what the Mini App gets: live, in the history and on the page.

const register: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 2000 },
};

const MEMBERS_ID = -1002000000300;
const EXTRA = ['p4', 'p5', 'p6', 'p7', 'p8', 'p9'];
const pages = ['rooms', 'fees', 'keys', ...EXTRA].map((name) => knowledgePage({ id: `page-${name}`, title: `About ${name}`, text: `All on ${name}.`, publicUrl: `https://uzsu.notion.site/${name}` }));
const ROOMS = { title: 'About rooms', url: 'https://uzsu.notion.site/rooms', ours: true };
const FEES = { title: 'About fees', url: 'https://uzsu.notion.site/fees', ours: true };
const KEYS = { title: 'About keys', url: 'https://uzsu.notion.site/keys', ours: true };

let server: WebServer | null = null;
let index: KnowledgeIndex;

afterEach(async () => {
  await server?.close();
  server = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Publishes the pages with these names to members, and no other. */
const publish = (...names: string[]): void => index.applyListing('DE', pages.map(({ id, publicUrl }) => ({ id, publicUrl: names.includes(id.slice(5)) ? publicUrl : null })));

async function start(): Promise<{ h: Harness; port: number }> {
  index = new KnowledgeIndex(['DE']);
  index.load(pages);
  publish('rooms', 'fees', 'keys', ...EXTRA);
  const h = await createHarness({ register, notion: true, knowledgeIndex: index, webSearchDailyPerUser: 50, pages: PAGES });
  const deps = h.app.answerDeps;
  server = await startWebServer({
    port: 0,
    logger: h.logger,
    calendar: null,
    pages: { store: h.rawStore, access: h.app.access, reads: deps.memory, memberPage: deps.memberPage!, botToken: TOKEN, now: () => h.now.value },
    chat: { answer: { ...deps, botUsername: () => h.app.bot.botInfo.username }, delivery: h.app.delivery, botToken: TOKEN, now: () => h.now.value },
  });
  return { h, port: server.port };
}

interface Shown {
  id: number;
  role?: string;
  markdown: string;
  pageId?: string;
  sources?: { title: string; url: string; ours?: boolean }[];
  reaction?: string;
  marks?: { at: number; n: number }[];
}

const live = async (h: Harness, port: number, userId: number, clientId?: string): Promise<Shown> => {
  const res = await ask(port, signed(h, userId), 'what now?', clientId);
  expect([res.status, res.body]).toEqual([200, expect.any(String)]);
  return (JSON.parse(res.body) as { answer: Shown }).answer;
};

async function reloaded(h: Harness, port: number, userId: number): Promise<Shown> {
  const { rows } = JSON.parse((await post(port, 'history', { initData: signed(h, userId) })).body) as { rows: Shown[] };
  return rows.filter((row) => row.role === 'rais').at(-1)!;
}

async function openedPage(h: Harness, port: number, userId: number, pageId: string): Promise<Shown> {
  const res = await send(port, 'POST', `/api/answers/${pageId}`, JSON.stringify({ initData: signed(h, userId) }), { 'content-type': 'application/json' });
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as Shown;
}

/** What a reader gets of the sources, without the rest of the answer. */
const cited = ({ markdown, sources, marks }: Shown) => ({ markdown, sources, marks });

/** Opens the pages in this order, so rooms is s1, fees s2 and keys s3. */
const readAll = tools(...['rooms', 'fees', 'keys'].map((name) => ({ name: 'get_knowledge_page', input: { id: `page-${name}` } })));
const ALL = '\n---sources: page-rooms, page-fees, page-keys---';

const searched = (...urls: string[]): Anthropic.ContentBlock[] => [
  { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'weather' }, caller: { type: 'direct' } },
  { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', caller: { type: 'direct' }, content: urls.map((url) => ({ type: 'web_search_result', url, title: 'Weather', page_age: null, encrypted_content: 'opaque' })) },
];
const block = (value: string, ...urls: string[]): Anthropic.TextBlock => ({
  type: 'text',
  text: value,
  citations: urls.length === 0 ? null : urls.map((url) => ({ type: 'web_search_result_location', url, title: 'Weather', cited_text: 'c', encrypted_index: 'opaque' })),
});

const DETAILS = Array.from({ length: 60 }, (_, i) => `- Step ${i}: a line that keeps the details long`).join('\n');

describe('the rule for the marks', () => {
  it.each([
    { rank: 'exec' as const, who: TG.amina, chat: null },
    { rank: 'officer' as const, who: TG.member, chat: GROUP_ID },
    { rank: 'member' as const, who: TG.stranger, chat: MEMBERS_ID },
  ])('is in the instructions of a turn of the rank $rank', async ({ rank, who, chat }) => {
    const h = await createHarness({ register: { ...register, groups: [...register.groups, { key: 'members', chatId: MEMBERS_ID, country: 'DE', kind: 'members' }] } });
    if (chat !== null) h.tg.setStatus(chat, who.id, 'member');
    expect((await h.app.access.tier(who.id)).kind).toBe(rank);
    h.model.script(text('Hello.'));

    await h.send(privateText(who, 'what now?'));

    expect(JSON.stringify(h.model.requests[0]!.system)).toContain('Right behind each sentence that rests on such a page, write its id in double square brackets');
  });
});

describe('numbers in an answer', () => {
  it('come from the ids code put beside the pages of the turn', async () => {
    const { h, port } = await start();
    h.model.script(readAll, (request) => {
      const results = request.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
      expect(results.map((result) => (JSON.parse(result.content as string) as { cite: string }).cite)).toEqual(['s1', 's2', 's3']);
      return text(`Book a room [[s1]]. It is free [[s2]].${ALL}`);
    });

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'Book a room. It is free.', sources: [ROOMS, FEES, KEYS], marks: [{ at: 11, n: 1 }, { at: 23, n: 2 }] });
  });

  it('come from the ids of the pages looked up before the model was asked', async () => {
    const { h, port } = await start();
    h.model.script((request) => {
      expect(JSON.stringify(request.messages.at(-1)!.content)).toContain('\\"cite\\":\\"s1\\"');
      return text('Book a room [[s1]].\n---sources: page-rooms, page-fees---');
    });
    const res = await ask(port, signed(h, TG.member.id), 'all rooms fees');
    const shown = (JSON.parse(res.body) as { answer: Shown }).answer;

    expect(h.model.requests).toHaveLength(1);
    // The lookup ranks the page on fees first, so it is s1.
    expect(cited(shown)).toEqual({ markdown: 'Book a room.', sources: [FEES, ROOMS], marks: [{ at: 11, n: 1 }] });
  });

  it('stay behind their words when a note on a step left off the card goes in front', async () => {
    const { h, port } = await start();
    const steps = [
      { action: 'create', team: 'OPS', title: 'Order keys' },
      { action: 'create', team: 'OPS', title: 'Order tea', assignee: 'Zorro Nobody' },
    ];
    h.model.script(readAll, tools({ name: 'linear_batch', input: { steps } }), text(`Book a room [[s1]]. It is free [[s2]].\n\nThe card waits for you.${ALL}`));
    const answer = await live(h, port, TG.amina.id);
    const opened = answer.pageId === undefined ? answer : await openedPage(h, port, TG.amina.id, answer.pageId);

    const note = 'Not done: step 2 (create "Order tea"): no person "Zorro Nobody"';
    expect(opened.markdown.startsWith(`${note}\nBook a room. It is free.`)).toBe(true);
    expect(opened.marks).toEqual([{ at: note.length + 12, n: 1 }, { at: note.length + 24, n: 2 }]);
  });

  it('follow the first appearance in the text, live and in the history, and a source without a mark comes last', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`It has a key [[s3]]. It is free [[s2]]. The key is at the desk [[s3]].${ALL}`));

    const expected = { markdown: 'It has a key. It is free. The key is at the desk.', sources: [KEYS, FEES, ROOMS], marks: [{ at: 12, n: 1 }, { at: 24, n: 2 }, { at: 48, n: 1 }] };
    expect(cited(await live(h, port, TG.member.id))).toEqual(expected);
    expect(cited(await reloaded(h, port, TG.member.id))).toEqual(expected);
  });

  it('are not made from an id the turn did not give', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Book a room [[s1]]. It is free [[s7]].${ALL}`));

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'Book a room. It is free.', sources: [ROOMS, FEES, KEYS], marks: [{ at: 11, n: 1 }] });
  });

  it('are made for a page the sources line does not name', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text('Book a room [[s1]]. It is free [[s2]]. Ask for a key [[s3]].\n---sources: s1, s3---'));

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'Book a room. It is free. Ask for a key.', sources: [ROOMS, FEES, KEYS], marks: [{ at: 11, n: 1 }, { at: 23, n: 2 }, { at: 38, n: 3 }] });
  });

  it('are made without a sources line, and then a page that was only read is no source', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text('Ask for a key [[s3]]. It is free [[s2]].'));

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'Ask for a key. It is free.', sources: [KEYS, FEES], marks: [{ at: 13, n: 1 }, { at: 25, n: 2 }] });
  });

  it('go up to eight in the app, and the first three of them stand in Telegram', async () => {
    const { h, port } = await start();
    const names = ['rooms', 'fees', 'keys', ...EXTRA];
    const read = tools(...names.map((name) => ({ name: 'get_knowledge_page', input: { id: `page-${name}` } })));
    // The marks run backwards, so the page read last is number 1. The line names only the ninth page, which has no mark.
    const answer = text(`${names.slice(1).map((_, i) => `Fact ${i} [[s${9 - i}]].`).join(' ')}\n---sources: s1---`);
    h.model.script(read, answer, read, answer);
    const shown = await live(h, port, TG.amina.id);
    expect(shown.sources!.map(({ title }) => title)).toEqual(['About p9', 'About p8', 'About p7', 'About p6', 'About p5', 'About p4', 'About keys', 'About fees']);
    expect(shown.marks).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ at: 6 + (n - 1) * 8, n })));

    await h.send(privateText(TG.amina, 'what now?'));
    expect(h.tg.latestShown(TG.amina.id).buttons.map((button) => button.text)).toEqual(['About p9', 'About p8', 'About p7']);
  });

  it('are in no reminder and on no card, where addresses are written normally', async () => {
    const { h } = await start();
    h.model.script(readAll, tools({ name: 'set_reminder', input: { text: 'Book a room with anna[@]example[.]com [[s1]]', due: '2026-11-13T09:00:00+01:00', target: 'me' } }, { name: 'create_issue', input: { team: 'OPS', title: 'Order keys [[s3]]' } }), text(''));
    await h.send(privateText(TG.amina, 'remind me to book a room, and create a task to order keys'));

    expect((await h.rawStore.listActiveChatReminders({ createdBy: TG.amina.id })).map((reminder) => reminder.text)).toEqual(['Book a room with anna@example.com']);
    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toBe('Create issue in Operations\n\nOrder keys');
  });

  it('stand where the web search cites a result, and not where the model writes a mark for one', async () => {
    const { h, port } = await start();
    const [cologne, berlin] = ['https://www.yr.no/cologne', 'https://www.yr.no/berlin'];
    h.model.script(
      message([...searched(cologne, berlin), block('Today: '), block('Berlin is cold', berlin), block('. '), block('Cologne is mild', cologne), block(` [[s1]].\n---sources: ${cologne}, ${berlin}---`)], 'end_turn'),
    );

    expect(cited(await live(h, port, TG.member.id))).toEqual({
      markdown: 'Today: Berlin is cold. Cologne is mild.',
      sources: [{ title: 'Weather', url: berlin }, { title: 'Weather', url: cologne }],
      marks: [{ at: 21, n: 1 }, { at: 38, n: 2 }],
    });
  });

  it('come with a Notion page of someone else that is not marked as ours', async () => {
    const { h, port } = await start();
    const foreign = 'https://other.notion.site/Fees-0123456789abcdef0123456789abcdef';
    h.model.script(readAll, message([...searched(foreign), block('Book a room [[s1]]. '), block('It is free', foreign), block(`.\n---sources: page-rooms, ${foreign}---`)], 'end_turn'));

    // An exec, since no member sees a Notion page that is not published to members.
    expect(cited(await live(h, port, TG.amina.id))).toEqual({
      markdown: 'Book a room. It is free.',
      sources: [{ title: 'About rooms', url: expect.any(String) as string, ours: true }, { title: 'Weather', url: foreign }],
      marks: [{ at: 11, n: 1 }, { at: 23, n: 2 }],
    });
  });

  it('stand in an answer that opens with a copied time and a reaction', async () => {
    const { h, port } = await start();
    h.model.script(text('Hello.'), readAll, text(`[2026-11-08 13:00] ---react:👍---\nBook a room [[s1]]. It is free [[s2]].${ALL}`));
    await live(h, port, TG.member.id);

    expect(cited(await live(h, port, TG.member.id, 'client-0002'))).toEqual({ markdown: 'Book a room. It is free.', sources: [ROOMS, FEES, KEYS], marks: [{ at: 11, n: 1 }, { at: 23, n: 2 }] });
    const { rows } = JSON.parse((await post(port, 'history', { initData: signed(h, TG.member.id) })).body) as { rows: Shown[] };
    expect(rows.filter((row) => row.role === 'user').at(-1)!.reaction).toBe('👍');
  });

  it('are taken from the text of a tool, whose own brackets stay', async () => {
    const { h } = await start();
    h.model.script(tools({ name: 'create_issue', input: { team: 'OPS', title: 'Rooms [s1] and [s2] are closed' } }), text(''));
    await h.send(privateText(TG.amina, 'create a task that rooms [s1] and [s2] are closed'));

    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toBe('Create issue in Operations\n\nRooms [s1] and [s2] are closed');
  });

  it('are left out under a single source, and without any source', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text('Book a room [[s1]].\n---sources: page-rooms---'), readAll, text('Ask at the desk [[s9]].\n---sources: none---'));

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'Book a room.', sources: [ROOMS], marks: undefined });
    expect(cited(await live(h, port, TG.member.id, 'client-0002'))).toEqual({ markdown: 'Ask at the desk.', sources: undefined, marks: undefined });
  });

  it('leave a "[1]" the answer quotes as it is', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`The page says "see [1]" on fees [[s2]].${ALL}`));

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'The page says "see [1]" on fees.', sources: [FEES, ROOMS, KEYS], marks: [{ at: 31, n: 1 }] });
  });

  it('stay behind their words when the link rule writes an address before them as a link', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Use https://x.example/a for a room [[s1]]. It is free [[s2]].${ALL}`));

    expect(cited(await live(h, port, TG.member.id))).toEqual({
      markdown: 'Use [x.example](https://x.example/a) for a room. It is free.',
      sources: [ROOMS, FEES, KEYS],
      marks: [{ at: 47, n: 1 }, { at: 59, n: 2 }],
    });
  });

  it('are gone from what is stored as text and from what the model reads in the next turn', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Book a room [[s1]]. It is free [[s2]].${ALL}`), text('You are welcome.'));
    await live(h, port, TG.member.id);
    await live(h, port, TG.member.id, 'client-0002');

    const stored = await h.rawStore.chatContext({ chatId: TG.member.id, conversationId: null, threadId: null, since: new Date(0), excludeMessageId: null, limit: 10, includeExecRows: true });
    expect(stored.filter((row) => row.bot).map((row) => row.text)).toContain('Book a room. It is free.');
    const next = JSON.stringify(h.model.requests.at(-1)!.messages);
    expect(next).toContain('Book a room. It is free.');
    expect(next).not.toContain('[[s');
  });

  it('are kept when the first answer goes out because the second one is empty', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Confirm the card [[s2]]. Then go [[s1]].${ALL}`), text('---sources: page-keys---'));

    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: 'Confirm the card. Then go.', sources: [FEES, ROOMS, KEYS], marks: [{ at: 16, n: 1 }, { at: 25, n: 2 }] });
  });
});

describe('numbers and a page the reader may not see', () => {
  const ANSWER = `Book a room [[s1]]. It is free [[s2]]. Ask for a key [[s3]].${ALL}`;
  const TEXT = 'Book a room. It is free. Ask for a key.';
  const WITHOUT_ROOMS = { markdown: TEXT, sources: [FEES, KEYS], marks: [{ at: 23, n: 1 }, { at: 38, n: 2 }] };

  it('go for a member in the history once the page is closed, and the rest is numbered again', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(ANSWER));
    await live(h, port, TG.member.id);
    publish('fees', 'keys');

    expect(cited(await reloaded(h, port, TG.member.id))).toEqual(WITHOUT_ROOMS);
  });

  it('go live when the page closed while the answer was written, and when the send is repeated later', async () => {
    const { h, port } = await start();
    h.model.script(readAll, () => {
      publish('fees', 'keys');
      return text(ANSWER);
    });

    expect(cited(await live(h, port, TG.member.id))).toEqual(WITHOUT_ROOMS);
    publish('rooms', 'keys');
    expect(cited(await live(h, port, TG.member.id))).toEqual({ markdown: TEXT, sources: [ROOMS, KEYS], marks: [{ at: 11, n: 1 }, { at: 38, n: 2 }] });
  });

  it('go on the page of a long answer', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Book a room [[s1]]. It is free [[s2]].\n---details---\n${DETAILS}\n\nAsk for a key [[s3]].${ALL}`));
    const { pageId } = await live(h, port, TG.member.id);
    publish('fees', 'keys');

    const opened = await openedPage(h, port, TG.member.id, pageId!);
    expect(opened.sources).toEqual([FEES, KEYS]);
    expect(opened.marks).toEqual([{ at: 23, n: 1 }, { at: 26 + DETAILS.length + 2 + 13, n: 2 }]);
  });

  it('stay for an exec', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(ANSWER));
    await live(h, port, TG.amina.id);
    publish('fees', 'keys');

    expect((await reloaded(h, port, TG.amina.id)).marks).toEqual([{ at: 11, n: 1 }, { at: 23, n: 2 }, { at: 38, n: 3 }]);
  });
});

describe('numbers in a long answer', () => {
  const LONG = `Book a room [[s2]].\n---details---\n${DETAILS}\n\nAsk for a key [[s3]].${ALL}`;
  const END = 14 + DETAILS.length + 2 + 13;

  it('are those of its first part in the chat, and all of them on its page', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(LONG));
    const answer = await live(h, port, TG.member.id);

    expect(cited(answer)).toEqual({ markdown: 'Book a room.', sources: [FEES, KEYS, ROOMS], marks: [{ at: 11, n: 1 }] });
    expect(cited(await reloaded(h, port, TG.member.id))).toEqual(cited(answer));
    const opened = await openedPage(h, port, TG.member.id, answer.pageId!);
    expect(opened.markdown.slice(0, 11)).toBe('Book a room');
    expect(opened.markdown.slice(END - 13, END)).toBe('Ask for a key');
    expect(cited(opened)).toEqual({ markdown: `Book a room.\n\n${DETAILS}\n\nAsk for a key.`, sources: [FEES, KEYS, ROOMS], marks: [{ at: 11, n: 1 }, { at: END, n: 2 }] });
  });

  it('without a page are all of them beside its first part, on top of its thread and on the page a group gets', async () => {
    const { h, port } = await start();
    const details = DETAILS.split('\n').slice(0, 27).join('\n');
    const end = 14 + details.length + 2 + 13;
    const marks = [{ at: 11, n: 1 }, { at: end, n: 2 }];
    h.model.script(readAll, text(`Book a room [[s2]].\n---details---\n${details}\n\nAsk for a key [[s3]].${ALL}`), text('At nine.'));

    const answer = (await live(h, port, TG.amina.id)) as Shown & { firstPart: string };
    // The first part ends at the last line within 600 characters.
    const steps = details.split('\n').slice(0, 12).join('\n');
    expect(answer).toMatchObject({ firstPart: `Book a room.\n\n${steps}…`, markdown: `Book a room.\n\n${details}\n\nAsk for a key.`, marks });
    expect(answer).not.toHaveProperty('pageId');
    expect((await reloaded(h, port, TG.amina.id)).marks).toEqual(marks);

    const started = await post(port, 'send', { initData: signed(h, TG.amina.id), text: 'since when?', clientId: 'client-0002', new: 'thread', messageId: answer.id });
    const { conversation } = JSON.parse(started.body) as { conversation: { id: string } };
    const thread = JSON.parse((await post(port, 'history', { initData: signed(h, TG.amina.id), conversation: conversation.id })).body) as { conversation: { marks: unknown } };
    expect(thread.conversation.marks).toEqual(marks);

    expect((await post(port, 'post', { initData: signed(h, TG.amina.id), answerId: answer.id, targetChatId: GROUP_ID })).status).toBe(200);
    const pageId = /startapp=([A-Za-z0-9_-]{22})/.exec(JSON.stringify(h.tg.messagesTo(GROUP_ID).at(-1)!.payload))![1]!;
    expect((await openedPage(h, port, TG.amina.id, pageId)).marks).toEqual(marks);
  });

  it('given in a thread, which shows it whole, are all of them at once', async () => {
    const { h, port } = await start();
    // A thread only searches; found in this order, rooms is s1, fees s2 and keys s3 again.
    const findAll = tools(...['rooms', 'fees', 'keys'].map((query) => ({ name: 'search_knowledge', input: { query } })));
    h.model.script(text('Ask at the desk.'), findAll, text(LONG));
    const first = await live(h, port, TG.member.id);

    const res = await post(port, 'send', { initData: signed(h, TG.member.id), text: 'and then?', clientId: 'client-0002', new: 'thread', messageId: first.id });

    const { answer } = JSON.parse(res.body) as { answer: Shown & { whole: string } };
    expect(answer.whole.slice(END - 13, END)).toBe('Ask for a key');
    expect(answer.marks).toEqual([{ at: 11, n: 1 }, { at: END, n: 2 }]);
  });

  it('stay behind their words when addresses in the older form are written normally, in Telegram and on the page', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Write to anna[@]example[.]com[[s2]].\n---details---\n${DETAILS}\n\nOr to bob[@]example[.]com [[s3]].${ALL}`));
    await h.send(privateText(TG.member, 'what now?'));

    expect(h.tg.messagesTo(TG.member.id).at(-1)!.payload.text).toBe('Write to <code>anna@example.com</code>.');
    const opened = await openedPage(h, port, TG.member.id, (await reloaded(h, port, TG.member.id)).pageId!);
    expect(opened.markdown).toBe(`Write to anna@example.com.\n\n${DETAILS}\n\nOr to bob@example.com.`);
    expect(opened.marks!.map(({ at }) => opened.markdown.slice(at - 12, at))).toEqual(['@example.com', '@example.com']);
  });

  it('are none in Telegram and in the row of its message, and stand on the page', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(LONG));
    await h.send(privateText(TG.member, 'what now?'));

    const { text: sent, buttons } = { text: String(h.tg.messagesTo(TG.member.id).at(-1)!.payload.text), buttons: h.tg.latestShown(TG.member.id).buttons };
    expect(sent).toBe('Book a room.');
    expect(buttons.map((button) => button.text)).toEqual(['Open full answer', 'About fees', 'About keys', 'About rooms']);
    const row = await reloaded(h, port, TG.member.id);
    expect(cited(row)).toEqual({ markdown: 'Book a room.', sources: [FEES, KEYS, ROOMS], marks: undefined });
    expect((await openedPage(h, port, TG.member.id, row.pageId!)).marks).toEqual([{ at: 11, n: 1 }, { at: END, n: 2 }]);
  });

  it('stand on the page of the group the answer is posted to, and not in the group text', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(LONG));
    const { id } = await live(h, port, TG.amina.id);
    expect((await post(port, 'post', { initData: signed(h, TG.amina.id), answerId: id, targetChatId: GROUP_ID })).status).toBe(200);

    expect(String(h.tg.messagesTo(GROUP_ID).at(-1)!.payload.text)).toBe('Book a room.');
    const pageId = /startapp=([A-Za-z0-9_-]{22})$/.exec(h.tg.latestShown(GROUP_ID).buttons[0]!.url!)![1]!;
    const opened = await openedPage(h, port, TG.bek.id, pageId);
    expect({ sources: opened.sources, marks: opened.marks }).toEqual({ sources: [FEES, KEYS, ROOMS], marks: [{ at: 11, n: 1 }, { at: END, n: 2 }] });
  });
});

describe('numbers of stored answers', () => {
  it('stand in the answer a thread follows', async () => {
    const { h, port } = await start();
    h.model.script(readAll, text(`Book a room [[s1]]. It is free [[s2]].${ALL}`), text('At any time.'));
    const { id } = await live(h, port, TG.member.id);
    const sent = JSON.parse((await post(port, 'send', { initData: signed(h, TG.member.id), text: 'when?', clientId: 'client-0002', new: 'thread', messageId: id })).body) as { conversation: { id: string } };
    const read = JSON.parse((await post(port, 'history', { initData: signed(h, TG.member.id), conversation: sent.conversation.id })).body) as { conversation: { origin: string } & Shown };

    expect({ origin: read.conversation.origin, sources: read.conversation.sources, marks: read.conversation.marks }).toEqual({ origin: 'Book a room. It is free.', sources: [ROOMS, FEES, KEYS], marks: [{ at: 11, n: 1 }, { at: 23, n: 2 }] });
  });

  it('are missing under an answer from before marks, whose sources stay', async () => {
    const { h, port } = await start();
    const row = { chatId: TG.member.id, conversationId: null, threadId: null, chatTitle: null, date: h.now.value };
    await h.rawStore.recordChatMessage({ ...row, messageId: 4, senderId: TG.member.id, senderName: 'Member', text: 'An old question?' });
    await h.rawStore.recordChatMessage({
      ...row,
      messageId: 5,
      senderId: null,
      senderName: 'RaisBobo',
      text: 'An old answer.',
      answer: { replyTo: 4, askerId: TG.member.id, tier: 'member', rank: 'member', card: false, sources: [{ title: 'About rooms', url: ROOMS.url, pageId: 'page-rooms' }, { title: 'About fees', url: FEES.url, pageId: 'page-fees' }] },
    });

    expect(cited(await reloaded(h, port, TG.member.id))).toEqual({ markdown: 'An old answer.', sources: [ROOMS, FEES], marks: undefined });
  });
});
