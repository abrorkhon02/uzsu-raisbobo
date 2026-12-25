import { describe, expect, it } from 'vitest';
import { KnowledgeIndex } from '../../src/knowledge/index';
import type { MentionPick, RegisterCountry } from '../../src/store/types';
import { NotionError, type NotionTreeNode, type NotionValue } from '../../src/notion/types';
import type { ChatServerOptions, Started } from '../helpers/chatWeb';
import { text } from '../helpers/fakeModel';
import { FakeNotion, knowledgePage } from '../helpers/fakeNotion';
import { AMINA, answered, ask as send, BEK, BUSY, call, DAY, MEMBER, MEMBERS, outcome, REFUSED, register, start } from '../helpers/webConversations';

/** Every person and page here is invented. The harness starts on Sunday 8 November 2026, 13:00 in Berlin. */
const EDITED = '2026-11-01T10:00:00.000Z';
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [TOP, START, TEAM, WEEK1, WEEK2, EVENTS, GALA, PICNIC, ACCOUNTS, INSTAGRAM, CODES, EMPTY, IDEAS, LOST] = Array.from({ length: 14 }, (_, n) => id(n + 1)) as [string, string, string, string, string, string, string, string, string, string, string, string, string, string];
const [UK_TOP, UK_RENT] = [id(101), id(102)];

const page = (at: string, title: string, parent: NotionTreeNode['parent'], values: NotionValue[] = [], icon: string | null = null): NotionTreeNode => ({ kind: 'page', id: at, title, url: `https://www.notion.so/${at}`, icon, parent, lastEditedTime: new Date(EDITED), values });
const database = (at: string, title: string, parent: string, icon: string | null = null): NotionTreeNode => ({ ...page(at, title, { type: 'page', id: parent }, [], icon), kind: 'database' });
const under = (parent: string): NotionTreeNode['parent'] => ({ type: 'page', id: parent });
const rowOf = (parent: string): NotionTreeNode['parent'] => ({ type: 'database', id: parent });

const germany = (): NotionTreeNode[] => [
  page(TOP, 'UzSU Germany', { type: 'workspace' }),
  page(START, 'Start here', under(TOP), [], '👋'),
  page(TEAM, 'Onboarding', under(TOP), [], '🧭'),
  page(WEEK2, 'Week 2 [Pending]', under(TEAM)),
  page(WEEK1, 'Week 1', under(TEAM)),
  database(EVENTS, 'Events', TOP, '🎪'),
  page(PICNIC, 'Barbecue', rowOf(EVENTS), [{ name: 'Date', type: 'date', text: '3 Jul 2026', start: '2026-07-03' }]),
  page(GALA, 'Gala', rowOf(EVENTS), [
    { name: 'City', type: 'select', text: 'Berlin' },
    { name: 'Date', type: 'date', text: '20 Nov 2026', start: '2026-11-20' },
    { name: 'Status', type: 'status', text: 'Planned' },
    { name: 'Tickets', type: 'url', text: 'https://tickets.example/gala', url: 'https://tickets.example/gala' },
    { name: 'Account', type: 'relation', text: '', pages: [INSTAGRAM] },
    { name: 'After', type: 'relation', text: '', pages: [PICNIC] },
  ]),
  database(ACCOUNTS, ' Access register [Pending]', TOP, '🔑'),
  page(INSTAGRAM, 'Instagram', rowOf(ACCOUNTS), [{ name: 'Holder', type: 'people', text: 'Bek N.' }]),
  page(CODES, 'Recovery codes', under(INSTAGRAM)),
  page(EMPTY, 'Old notes', under(TOP)),
  database(IDEAS, 'Ideas', TOP),
  page(LOST, 'Of a list that is not told', rowOf(id(99))),
];
const TEXTS: Record<string, string> = {
  [TOP]: 'Page: Start here',
  [START]: 'Welcome to the team. Read this first.',
  [TEAM]: 'Page: Week 1\nPage: Week 2 [Pending]',
  [WEEK1]: 'Write to lola@uzsu.example for the keys. Then come by.',
  [WEEK2]: 'Meet the lighthouse keepers',
  [CODES]: 'lighthouse',
  [PICNIC]: '',
  [GALA]: '',
  [INSTAGRAM]: '',
  [EMPTY]: '',
};

async function branches(options: Partial<ChatServerOptions> = {}): Promise<{ server: Started; de: FakeNotion; uk: FakeNotion }> {
  const [de, uk] = [new FakeNotion(), new FakeNotion()];
  de.tree = germany();
  uk.tree = [page(UK_TOP, 'UzSU UK', { type: 'workspace' }), page(UK_RENT, 'Renting a lighthouse', under(UK_TOP))];
  for (const [at, text] of Object.entries(TEXTS)) de.texts.set(at, text);
  uk.texts.set(UK_RENT, 'Ask for the contract.');
  const server = await start({ notionSources: [{ workspace: 'DE', notion: de }, { workspace: 'UK', notion: uk }], ...options });
  const store = server.h.rawStore;
  for (const [at, text] of Object.entries(TEXTS)) await store.upsertKnowledgePage(knowledgePage({ id: at, text }));
  await store.upsertKnowledgePage(knowledgePage({ id: UK_RENT, workspace: 'UK', text: 'Ask for the contract.' }));
  return { server, de, uk };
}

const registered = async ({ h }: Started, telegramId: number, country: RegisterCountry | null): Promise<unknown> => h.rawStore.insertRegisterPerson({ name: `Person ${telegramId}`, telegramId, country, source: 'card', now: h.now.value });
const ask = async (server: Started, action: string, body: object = {}, userId = MEMBER): Promise<[number, unknown]> => outcome(await call(server, action, body, userId));
const opened = async (server: Started, at: string, userId = MEMBER): Promise<unknown> => {
  const [status, body] = (await ask(server, 'notion_page', { id: at }, userId)) as [number, { state: string; page?: { title: string } }];
  return status === 200 ? (body.page?.title ?? body.state) : status;
};
const keysOf = async (server: Started, userId: number): Promise<unknown> => {
  const [, body] = (await ask(server, 'pages', {}, userId)) as [number, { state: string; branches?: { key: string }[] }];
  return body.branches?.map(({ key }) => key) ?? body.state;
};

const card = (at: string, title: string, line: string, more: object = {}): object => ({ id: at, title, icon: null, line, edited: EDITED, ...more });
const START_CARD = card(START, 'Start here', 'Welcome to the team.', { icon: '👋' });
const GERMANY = {
  key: 'DE',
  name: 'Germany',
  home: START_CARD,
  groups: [
    { id: EVENTS, title: 'Events', icon: '🎪', count: 2, kind: 'rows' },
    { id: TEAM, title: 'Onboarding', icon: '🧭', count: 2, kind: 'pages' },
  ],
  pages: [START_CARD],
};

describe('the Notion pages in the app', () => {
  it('are those of the own branch, and every other one is refused alike', async () => {
    const { server, de, uk } = await branches();
    await registered(server, MEMBER, 'DE');
    await registered(server, BEK, 'UK');

    expect(await ask(server, 'pages')).toEqual([200, { state: 'ok', branches: [GERMANY] }]);
    expect(await keysOf(server, BEK)).toEqual(['UK']);
    expect([await opened(server, WEEK1), await opened(server, UK_RENT, BEK)]).toEqual(['Week 1', 'Renting a lighthouse']);

    de.readErrors.set(WEEK2, new NotionError('Notion answered HTTP 404', 404, 'object_not_found'));
    expect(await ask(server, 'notion_page', { id: UK_RENT })).toEqual(REFUSED);
    expect(await ask(server, 'pages_group', { id: UK_TOP })).toEqual(REFUSED);
    expect(await ask(server, 'notion_page', { id: START }, BEK)).toEqual(REFUSED);
    expect(await ask(server, 'notion_page', { id: id(77) })).toEqual(REFUSED);
    expect(await ask(server, 'notion_page', { id: WEEK2 })).toEqual(REFUSED);
    expect(uk.viewReads).toEqual(['tree', UK_RENT]);
  });

  it('are those of both branches for Global, by the register or by a global role', async () => {
    const { server } = await branches({ register: { ...register, globalRoles: [{ telegramId: BEK, level: 'executive', team: 'it' }] } });
    await registered(server, MEMBER, 'Global');
    await registered(server, BEK, 'UK');

    expect([await keysOf(server, MEMBER), await keysOf(server, BEK)]).toEqual([['DE', 'UK'], ['UK', 'DE']]);
    expect([await opened(server, UK_RENT), await opened(server, WEEK1, BEK)]).toEqual(['Renting a lighthouse', 'Week 1']);
  });

  it('are nobody\'s without a country, without a proven entry and after leaving', async () => {
    const { server, de } = await branches();
    const { rawStore, now, tg } = server.h;
    await registered(server, AMINA, null);
    await registered(server, BEK, 'DE');
    await rawStore.insertRegisterPerson({ name: 'Lola', telegramUsername: 'lola_t', country: 'Global', source: 'card', now: now.value });
    await rawStore.recordGroupMembership({ chatId: MEMBERS, telegramId: MEMBER, status: 'member', source: 'join', profile: { name: 'Lola', username: 'lola_t' }, at: now.value, allowNewPerson: true });
    expect(await rawStore.findRegisterPersonByContact({ telegramId: MEMBER })).toMatchObject({ country: 'Global', telegramIdByUsername: true });

    for (const person of [AMINA, MEMBER]) {
      expect([await ask(server, 'pages', {}, person), await ask(server, 'pages_search', { query: 'start' }, person)]).toEqual([[200, { state: 'none' }], [200, { state: 'none' }]]);
      expect(await ask(server, 'notion_page', { id: START }, person)).toEqual(REFUSED);
      const [, list] = (await ask(server, 'conversations', {}, person)) as [number, Record<string, unknown>];
      expect('pages' in list).toBe(false);
    }
    expect(de.viewReads).toEqual([]);

    expect(await opened(server, START, BEK)).toBe('Start here');
    const [, withBranch] = (await ask(server, 'conversations', {}, BEK)) as [number, Record<string, unknown>];
    expect(withBranch.pages).toBe(true);
    for (const { chatId } of register.groups) tg.setStatus(chatId, BEK, 'left');
    expect(await ask(server, 'pages', {}, BEK)).toEqual(REFUSED);
    expect(await ask(server, 'notion_page', { id: START }, BEK)).toEqual(REFUSED);
  });

  it('keep the access register, all below it and what cannot be placed for execs', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    await registered(server, AMINA, 'DE');
    const link = { plain_text: 'the account', href: `/${INSTAGRAM.replaceAll('-', '')}` };
    de.blocks.set(START, [
      { block: { id: 'b1', type: 'paragraph', paragraph: { rich_text: [link] } }, children: [] },
      { block: { id: ACCOUNTS, type: 'child_database', child_database: { title: 'Access register' } }, children: [] },
    ]);
    const seen = async (userId: number): Promise<unknown> => {
      const [, start] = (await ask(server, 'notion_page', { id: START }, userId)) as [number, { page: { blocks: unknown } }];
      const [, gala] = (await ask(server, 'notion_page', { id: GALA }, userId)) as [number, { page: { props: { name: string }[] } }];
      const [, found] = (await ask(server, 'pages_search', { query: 'lighthouse' }, userId)) as [number, { items: { title: string }[] }];
      const pages = [];
      for (const at of [INSTAGRAM, CODES, LOST]) pages.push(await opened(server, at, userId));
      const [group] = await ask(server, 'pages_group', { id: ACCOUNTS }, userId);
      return { group, pages, found: found.items.map(({ title }) => title), account: gala.page.props.some(({ name }) => name === 'Account'), blocks: start.page.blocks };
    };

    expect(await seen(MEMBER)).toEqual({
      group: 403,
      pages: [403, 403, 403],
      found: ['Week 2'],
      account: false,
      blocks: [{ type: 'text', text: [{ t: 'the account' }] }, { type: 'page', title: 'Access register', icon: null }],
    });
    expect(await seen(AMINA)).toEqual({
      group: 200,
      pages: ['Instagram', 'Recovery codes', 'Of a list that is not told'],
      found: ['Recovery codes', 'Week 2'],
      account: true,
      blocks: [{ type: 'text', text: [{ t: 'the account', a: { page: INSTAGRAM } }] }, { type: 'page', id: ACCOUNTS, group: true, title: 'Access register', icon: '🔑' }],
    });
  });

  it('show the rows of a database newest first, each with its properties and the way on', async () => {
    const { server } = await branches();
    await registered(server, MEMBER, 'DE');

    expect(await ask(server, 'pages_group', { id: EVENTS })).toEqual([
      200,
      { state: 'ok', title: 'Events', icon: '🎪', items: [card(GALA, 'Gala', '20 Nov 2026 · Berlin · Planned'), card(PICNIC, 'Barbecue', '3 Jul 2026')] },
    ]);
    expect(await ask(server, 'pages_group', { id: TEAM })).toEqual([
      200,
      { state: 'ok', title: 'Onboarding', icon: '🧭', items: [card(WEEK1, 'Week 1', 'Write to for the keys.'), card(WEEK2, 'Week 2', 'Meet the lighthouse keepers', { draft: true })] },
    ]);
    expect(await ask(server, 'notion_page', { id: GALA })).toEqual([
      200,
      {
        state: 'ok',
        page: {
          id: GALA,
          title: 'Gala',
          icon: null,
          url: `https://www.notion.so/${GALA}`,
          edited: EDITED,
          minutes: 1,
          back: { id: EVENTS, title: 'Events' },
          next: { id: PICNIC, title: 'Barbecue', icon: null },
          props: [
            { name: 'City', type: 'select', text: 'Berlin' },
            { name: 'Date', type: 'date', text: '20 Nov 2026' },
            { name: 'Status', type: 'status', text: 'Planned' },
            { name: 'Tickets', type: 'url', text: 'https://tickets.example/gala', url: 'https://tickets.example/gala' },
            { name: 'After', type: 'relation', text: 'Barbecue' },
          ],
          blocks: [],
        },
      },
    ]);
  });

  it('are found by title first, then by text, in the branches of the person', async () => {
    const { server } = await branches();
    await registered(server, MEMBER, 'Global');

    expect(await ask(server, 'pages_search', { query: ' Lighthouse ' })).toEqual([
      200,
      {
        state: 'ok',
        items: [card(UK_RENT, 'Renting a lighthouse', 'Ask for the contract.', { branch: 'UK' }), card(WEEK2, 'Week 2', 'Meet the lighthouse keepers', { draft: true, branch: 'Germany' })],
      },
    ]);
    expect((await ask(server, 'pages_search', { query: 'x'.repeat(100) }))[0]).toBe(200);
    for (const query of ['x'.repeat(101), '  ', 7]) expect((await ask(server, 'pages_search', { query }))[0]).toBe(400);
  });

  it('keep a settled page for a day, the tree and an unsettled page for ten minutes, and warm each home page', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    const { now } = server.h;
    const first = now.value.getTime();
    const MINUTE = 60_000;
    // Edited a minute before its first read: not settled yet, so only ten minutes.
    de.tree = germany().map((node) => (node.id === WEEK1 ? { ...node, lastEditedTime: new Date(first - MINUTE) } : node));
    const at = async (ms: number): Promise<unknown> => {
      now.value = new Date(first + ms);
      const [, listed] = (await ask(server, 'pages')) as [number, { state: string; branches?: { stale?: true }[] }];
      const [, read] = (await ask(server, 'notion_page', { id: START })) as [number, { state: string; stale?: true }];
      return [listed.state, listed.branches?.[0]?.stale, read.state, read.stale];
    };

    // The list reads the home page ahead, and the page asked for next takes that read.
    now.value = new Date(first);
    de.viewReads.length = 0;
    const [, listed0] = (await ask(server, 'pages')) as [number, { state: string; branches?: { stale?: true }[] }];
    const warmed = [...de.viewReads];
    const [, read0] = (await ask(server, 'notion_page', { id: START })) as [number, { state: string; stale?: true }];
    expect([listed0.state, listed0.branches?.[0]?.stale, read0.state, read0.stale, warmed, [...de.viewReads]]).toEqual(['ok', undefined, 'ok', undefined, ['tree', START], ['tree', START]]);
    de.viewReads.length = 0;
    await ask(server, 'pages');
    expect(de.viewReads).toEqual([]);

    expect(await opened(server, WEEK1)).toBe('Week 1');
    expect(de.viewReads).toEqual([WEEK1]);
    de.viewReads.length = 0;

    // After ten minutes the tree is read again, the settled home page is not, and the unsettled page is.
    expect(await at(10 * MINUTE)).toEqual(['ok', undefined, 'ok', undefined]);
    expect(de.viewReads).toEqual(['tree']);
    de.viewReads.length = 0;
    expect(await opened(server, WEEK1)).toBe('Week 1');
    expect(de.viewReads).toEqual([WEEK1]);
    de.viewReads.length = 0;

    // The settled home page is still served after a whole day away from Notion, then read anew when that day ends.
    expect(await at(23 * 60 * MINUTE)).toEqual(['ok', undefined, 'ok', undefined]);
    expect(de.viewReads).toEqual(['tree']);
    de.viewReads.length = 0;
    now.value = new Date(first + DAY);
    de.viewReads.length = 0;
    const [, listedDay] = (await ask(server, 'pages')) as [number, { state: string; branches?: { stale?: true }[] }];
    const refreshed = [...de.viewReads];
    const [, readDay] = (await ask(server, 'notion_page', { id: START })) as [number, { state: string; stale?: true }];
    expect([listedDay.state, listedDay.branches?.[0]?.stale, readDay.state, readDay.stale, refreshed, [...de.viewReads]]).toEqual(['ok', undefined, 'ok', undefined, ['tree', START], ['tree', START]]);
    de.viewReads.length = 0;

    de.viewError = new NotionError('Notion could not be reached');
    server.h.logs.length = 0;
    expect(await at(DAY + 10 * MINUTE - 1)).toEqual(['ok', undefined, 'ok', undefined]);
    expect(de.viewReads).toEqual([]);
    expect(await at(DAY + 10 * MINUTE)).toEqual(['ok', true, 'ok', true]);
    expect(de.viewReads).toEqual(['tree']);
    de.viewReads.length = 0;
    expect(await at(DAY + DAY)).toEqual(['ok', true, 'ok', true]);
    expect(de.viewReads).toEqual(['tree', START]);
    expect(server.h.logs.join('')).toContain('notion_page_failed');
    de.viewReads.length = 0;
    expect(await at(DAY + DAY + 1)).toEqual(['down', undefined, 'down', undefined]);

    de.viewError = null;
    expect(await at(DAY + DAY + MINUTE)).toEqual(['ok', undefined, 'ok', undefined]);
    expect(de.viewReads).toEqual(['tree', START]);
    de.viewReads.length = 0;

    // An edit is shown as soon as the tree tells of it, however fresh the kept page is.
    now.value = new Date(first + 2 * DAY + 6 * MINUTE);
    expect(await opened(server, WEEK1)).toBe('Week 1');
    de.tree = germany().map((node) => (node.id === WEEK1 ? { ...node, lastEditedTime: new Date('2026-11-10T12:00:00.000Z') } : node));
    now.value = new Date(first + 2 * DAY + 11 * MINUTE);
    de.viewReads.length = 0;
    expect(await opened(server, WEEK1)).toBe('Week 1');
    expect(de.viewReads).toEqual(['tree', WEEK1]);

    // The list answers while the home page it reads ahead still waits for Notion.
    now.value = new Date(first + 3 * DAY + 2 * MINUTE);
    de.viewReads.length = 0;
    const listed = de.listTree.bind(de);
    let release = (): void => {};
    de.listTree = async () => {
      const tree = await listed();
      de.viewGate = new Promise<void>((resolve) => (release = resolve));
      return tree;
    };
    const [, pending] = (await ask(server, 'pages')) as [number, { state: string }];
    const waited = [...de.viewReads];
    release();
    de.viewGate = Promise.resolve();
    de.listTree = listed;
    expect([pending.state, waited]).toEqual(['ok', ['tree', START]]);
  });

  it('are read once for everybody who asks at the same time, two at most for one person', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    await registered(server, BEK, 'DE');
    await ask(server, 'pages');
    let open = (): void => undefined;
    de.viewGate = new Promise((resolve) => (open = resolve));

    const own = [1, 2, 3].map(() => ask(server, 'notion_page', { id: WEEK1 }));
    const other = ask(server, 'notion_page', { id: WEEK1 }, BEK);
    // One of the three is refused while the two others still wait for Notion.
    expect((await Promise.race(own))[0]).toBe(429);
    open();
    const statuses = (await Promise.all([...own, other])).map(([status]) => status).sort();

    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(de.viewReads).toEqual(['tree', START, WEEK1]);
  });

  it('are opened 30 times a minute by one person', async () => {
    const { server } = await branches();
    await registered(server, MEMBER, 'DE');
    const { now } = server.h;
    for (let n = 0; n < 30; n += 1) expect(await opened(server, START)).toBe('Start here');

    expect(await opened(server, START)).toBe(429);
    now.value = new Date(now.value.getTime() + 60_000);
    expect(await opened(server, START)).toBe('Start here');
  });

  it('leave no title, text or search in the log', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    server.h.logs.length = 0;
    await ask(server, 'pages');
    await ask(server, 'pages_group', { id: EVENTS });
    await ask(server, 'pages_search', { query: 'lighthouse' });
    await ask(server, 'notion_page', { id: START });
    de.viewError = new Error('Start here: Welcome to the team');
    await ask(server, 'notion_page', { id: WEEK1 });
    const logged = server.h.logs.join('');

    expect(logged).toContain('notion_page_failed');
    expect(logged).toContain('"count":3');
    expect(logged).not.toMatch(/Start here|Welcome|Events|Gala|Week|lighthouse|00000000-0000/i);
  });
});

describe('a page Ask Rais is pressed on', () => {
  /** The branches, with every page of Germany in the search index and none of them published to the web, and a member of Germany. */
  const world = async (): ReturnType<typeof branches> => {
    const knowledgeIndex = new KnowledgeIndex(['DE', 'UK']);
    const pages = germany().filter(({ kind }) => kind === 'page').map(({ id: at, title }) => knowledgePage({ id: at, title, text: TEXTS[at] ?? '' }));
    knowledgeIndex.load(pages);
    knowledgeIndex.applyListing('DE', pages);
    const made = await branches({ knowledgeIndex, register: { ...register, members: { dailyRequests: 10, maxAnswerTokens: 400 } } });
    await registered(made.server, MEMBER, 'DE');
    return made;
  };
  const named = (...ids: string[]): { mentions: MentionPick[] } => ({ mentions: ids.map((at) => ({ kind: 'page', id: at })) });
  const promptOf = ({ h }: Started): string[] => (h.model.requests.at(-1)!.messages[0]!.content as { text?: string }[]).flatMap((block) => block.text ?? []);
  const pickedLines = (server: Started): unknown[] =>
    promptOf(server)
      .filter((block) => block.startsWith('What the person picked with'))
      .flatMap((block) => block.split('\n').slice(1))
      .map((line) => JSON.parse(line) as unknown);
  const inHistory = async (server: Started, userId = MEMBER): Promise<unknown> => {
    const [, body] = (await ask(server, 'history', {}, userId)) as [number, { rows: { role: string; mentions?: unknown }[] }];
    return body.rows.filter(({ role }) => role === 'user').map(({ mentions }) => mentions);
  };

  it('reaches the model with the text its member can read in the app, and leaves only its kind and id behind', async () => {
    const { server, de } = await world();
    const { h } = server;
    de.tree!.push(page(id(50), 'Packing list', under(TOP)));
    de.texts.set(id(50), 'Bring a raincoat');
    expect(await opened(server, WEEK2)).toBe('Week 2');
    h.model.script(text('Meet the keepers.'));
    h.logs.length = 0;

    const body = answered(await send(server, 'what do I do in my second week?', named(WEEK2, GALA, id(50)), MEMBER));

    expect(pickedLines(server)).toEqual([
      { kind: 'page', id: WEEK2, title: 'Week 2', workspace: 'DE', text: 'Meet the lighthouse keepers', truncated: false },
      { kind: 'page', id: GALA, title: 'Gala', workspace: 'DE', text: 'City: Berlin\nDate: 20 Nov 2026\nStatus: Planned\nTickets: https://tickets.example/gala\nAfter: Barbecue', truncated: false },
      { kind: 'page', id: id(50), title: 'Packing list', workspace: 'DE', text: 'Bring a raincoat', truncated: false },
    ]);
    const week = { kind: 'page', id: WEEK2, name: 'Week 2', second: 'DE', url: `https://www.notion.so/${WEEK2}` };
    expect(body).toMatchObject({ question: { mentions: [week, { name: 'Gala' }, { name: 'Packing list' }] }, answer: { markdown: 'Meet the keepers.' } });
    expect(body).not.toHaveProperty('dropped');
    expect(await h.rawStore.recentMentions(MEMBER, 5)).toEqual(named(WEEK2, GALA, id(50)).mentions);
    expect(JSON.stringify(await h.rawStore.getChatMessage(MEMBER, null, body.question.id))).not.toMatch(/lighthouse|raincoat|Week 2|Gala/);
    expect(h.logs.join('')).not.toMatch(/lighthouse|raincoat|Week 2|Gala/);
  });

  it('is left out like an unknown one when the app does not open it for the person', async () => {
    const { server } = await world();
    const { h } = server;
    await h.rawStore.insertRegisterPerson({ name: 'Lola', telegramUsername: 'lola_t', country: 'DE', source: 'card', now: h.now.value });
    await h.rawStore.recordGroupMembership({ chatId: MEMBERS, telegramId: BEK, status: 'member', source: 'join', profile: { name: 'Lola', username: 'lola_t' }, at: h.now.value, allowNewPerson: true });
    h.tg.setStatus(MEMBERS, BEK, 'member');
    h.tg.setStatus(register.groups[0]!.chatId, BEK, 'left');
    h.model.script(text('Which one?'), text('Which one?'));

    const closed = [UK_RENT, INSTAGRAM, CODES, LOST, id(77)];
    const member = answered(await send(server, 'what is this?', named(...closed), MEMBER));
    const byUsername = answered(await send(server, 'what is this?', { ...named(START), clientId: 'client-0002' }, BEK));

    expect(member).toMatchObject({ dropped: [0, 1, 2, 3, 4] });
    expect(byUsername).toMatchObject({ dropped: [0] });
    for (const body of [member, byUsername]) expect(body.question).not.toHaveProperty('mentions');
    expect(JSON.stringify(h.model.requests)).not.toMatch(/What the person picked|Renting|Instagram|Recovery|not told|Welcome to the team/);
    expect([...(await h.rawStore.recentMentions(MEMBER, 5)), ...(await h.rawStore.recentMentions(BEK, 5))]).toEqual([]);
  });

  it('is in no "@" list of the member, not even after it was named', async () => {
    const { server } = await world();
    server.h.model.script(text('Meet the keepers.'));
    answered(await send(server, 'what is this?', named(WEEK2), MEMBER));

    expect(await ask(server, 'mentions', { query: 'week' })).toMatchObject([200, { rows: [], kinds: [] }]);
    expect(await ask(server, 'mentions', { query: '' })).toMatchObject([200, { rows: [], kinds: [] }]);
  });

  it('fails the send while Notion is down and nothing is kept, and shows as unchecked in the history', async () => {
    const { server, de } = await world();
    const { h } = server;
    h.model.script(text('Meet the keepers.'));
    de.viewError = new Error('Notion is down');

    expect(outcome(await send(server, 'what is this?', named(WEEK2), MEMBER))).toEqual(BUSY);
    expect([h.model.requests.length, await inHistory(server)]).toEqual([0, []]);

    de.viewError = null;
    h.now.value = new Date(h.now.value.getTime() + 60_000);
    answered(await send(server, 'what is this?', named(WEEK2), MEMBER));
    expect(await inHistory(server)).toMatchObject([[{ id: WEEK2, name: 'Week 2' }]]);

    de.viewError = new Error('Notion is down');
    h.now.value = new Date(h.now.value.getTime() + DAY + 60_000);
    expect(await inHistory(server)).toEqual([[{ kind: 'page', id: WEEK2, unchecked: true }]]);
  });
});
