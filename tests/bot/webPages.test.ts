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
const MINUTE = 60_000;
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

  it('are what a link to them leads to for a person who may open them, and nothing otherwise', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    const at = async (address: string): Promise<unknown> => ask(server, 'link_target', { url: address });
    const linkTo = (page: string): string => `https://www.notion.so/Some-words-${page.replaceAll('-', '')}`;

    expect(await at(linkTo(WEEK1))).toEqual([200, { state: 'ok', kind: 'page', id: WEEK1, title: 'Week 1', line: 'Notion page' }]);
    // A page of another branch, one kept for execs, an unknown one and addresses that name no one page are refused alike.
    for (const url of [linkTo(UK_RENT), linkTo(INSTAGRAM), linkTo(id(77)), `${linkTo(WEEK1)}?p=${UK_RENT.replaceAll('-', '')}`, 'https://www.notion.so/no-id-here', 'https://notion.so.example/00000000000040008000000000000005']) {
      expect([url, await at(url)]).toEqual([url, REFUSED]);
    }
    expect(de.viewReads).toEqual(['tree']);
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

  it('close a page or database called an access register, however it is written, also through pages the listing lacks', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    await registered(server, AMINA, 'DE');
    const [plainPage, belowPage, list, row, hidden, belowHidden, stray, unplaced, ofUnplaced, loose, placed, ofPlaced, joined] = Array.from({ length: 13 }, (_, n) => id(n + 60));
    const above = (at: string, title: string, parent: NotionTreeNode['parent']): NotionTreeNode => ({ ...page(at, title, parent), unlisted: true });
    de.tree!.push(
      page(plainPage!, '🔑 ACCESS  Register 2026', under(TOP)),
      page(belowPage!, 'Below a page', under(plainPage!)),
      database(list!, 'Our access-register (old)', TOP),
      page(row!, 'Row', rowOf(list!)),
      above(hidden!, 'Access register', under(TOP)),
      page(belowHidden!, 'Below an unlisted one', under(hidden!)),
      page(stray!, 'Its parent is not known', under(id(98))),
      above(unplaced!, '', { type: 'unknown' }),
      page(ofUnplaced!, 'Below a trashed one', under(unplaced!)),
      page(loose!, 'Loose', { type: 'workspace' }),
      above(placed!, 'Placed', under(TOP)),
      page(ofPlaced!, 'Below a placed one', under(placed!)),
      page(joined!, "Access'register", under(TOP)),
    );
    const all = [plainPage!, belowPage!, row!, belowHidden!, stray!, ofUnplaced!, loose!, ofPlaced!, placed!, joined!];
    const seen = async (userId: number): Promise<unknown[]> => {
      const titles = [];
      for (const at of all) titles.push(await opened(server, at, userId));
      return titles;
    };

    expect(await seen(MEMBER)).toEqual([403, 403, 403, 403, 403, 403, 'Loose', 'Below a placed one', 403, 403]);
    expect(await seen(AMINA)).toEqual(['🔑 ACCESS Register 2026', 'Below a page', 'Row', 'Below an unlisted one', 'Its parent is not known', 'Below a trashed one', 'Loose', 'Below a placed one', 403, "Access'register"]);
    expect(server.h.logs.join('')).not.toContain('notion_access_register_missing');

    // The shared top page itself may stand below one Notion does not know. A branch without a register is told once a read.
    de.tree = [page(TOP, 'UzSU Germany', under(id(97))), page(START, 'Start here', under(TOP)), page(TEAM, 'Onboarding', under(TOP)), page(stray!, 'Its parent is not known', under(id(98)))];
    server.h.now.value = new Date(server.h.now.value.getTime() + 10 * MINUTE);
    expect([await opened(server, TOP), await opened(server, START), await opened(server, stray!)]).toEqual(['UzSU Germany', 'Start here', 403]);
    // Half of the tree is not most of it.
    de.tree = [page(TOP, 'UzSU Germany', under(id(97))), page(START, 'Start here', under(TOP)), page(stray!, 'Its parent is not known', under(id(98))), page(loose!, 'Below the stray one', under(stray!))];
    server.h.now.value = new Date(server.h.now.value.getTime() + 10 * MINUTE);
    expect([await opened(server, TOP), await opened(server, stray!)]).toEqual([403, 403]);
    const warned = server.h.logs.join('').split('\n').filter((line) => line.includes('notion_access_register_missing'));
    expect(warned).toHaveLength(2);
    expect(JSON.parse(warned[0]!)).toMatchObject({ event: 'notion_access_register_missing', workspace: 'DE' });
    expect(warned[0]).not.toMatch(/UzSU Germany|Start here|Onboarding/);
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
    const { server, de } = await branches();
    de.tree!.push(page(id(70), 'O\u02BBzbek Straße', under(TOP)), page(id(71), ' ', under(TOP)));
    await registered(server, MEMBER, 'Global');

    expect(await ask(server, 'pages_search', { query: ' Lighthouse ' })).toEqual([
      200,
      {
        state: 'ok',
        items: [card(UK_RENT, 'Renting a lighthouse', 'Ask for the contract.', { branch: 'UK' }), card(WEEK2, 'Week 2', 'Meet the lighthouse keepers', { draft: true, branch: 'Germany' })],
      },
    ]);
    for (const query of ["o'zbek", 'ozbek strasse', 'untitled']) {
      const [, found] = (await ask(server, 'pages_search', { query })) as [number, { items: { title: string }[] }];
      expect(found.items.map(({ title }) => title)).toEqual([query === 'untitled' ? 'Untitled' : 'O\u02BBzbek Straße']);
    }
    expect((await ask(server, 'pages_search', { query: 'x'.repeat(100) }))[0]).toBe(200);
    for (const query of ['x'.repeat(101), '  ', 7]) expect((await ask(server, 'pages_search', { query }))[0]).toBe(400);
  });

  it('keep a settled page for a day, the tree and an unsettled page for ten minutes, and show an edit once the tree tells of it', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    const { now } = server.h;
    const first = now.value.getTime();
    // Edited a minute before its first read: not settled yet.
    const editedAt = (at: string, edited: Date): NotionTreeNode[] => germany().map((node) => (node.id === at ? { ...node, lastEditedTime: edited } : node));
    de.tree = editedAt(WEEK1, new Date(first - MINUTE));
    const readsAt = async (ms: number): Promise<string[]> => {
      now.value = new Date(first + ms);
      de.viewReads.length = 0;
      expect([await opened(server, START), await opened(server, WEEK1)]).toEqual(['Start here', 'Week 1']);
      return [...de.viewReads];
    };

    expect(await readsAt(0)).toEqual(['tree', START, WEEK1]);
    expect(await readsAt(10 * MINUTE - 1)).toEqual([]);
    expect(await readsAt(10 * MINUTE)).toEqual(['tree', WEEK1]);
    expect(await readsAt(DAY - 1)).toEqual(['tree']);
    expect(await readsAt(DAY)).toEqual([START]);
    de.tree = editedAt(START, new Date(first + DAY - 5 * MINUTE));
    expect(await readsAt(DAY + 10 * MINUTE)).toEqual(['tree', START, WEEK1]);
  });

  it('read the home page ahead with the list, which does not wait for it', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    let release = (): void => undefined;
    const listed = de.listTree.bind(de);
    de.listTree = async () => {
      const tree = await listed();
      de.viewGate = new Promise((resolve) => (release = resolve));
      return tree;
    };

    expect((await ask(server, 'pages'))[0]).toBe(200);
    expect(de.viewReads).toEqual(['tree', START]);
    release();
    expect(await opened(server, START)).toBe('Start here');
    await ask(server, 'pages');
    expect(de.viewReads).toEqual(['tree', START]);
  });

  it('are served as kept for a day while Notion does not answer, and the whole branch is left alone for 30 seconds', async () => {
    const { server, de } = await branches();
    await registered(server, MEMBER, 'DE');
    const { now } = server.h;
    const first = now.value.getTime();
    const at = async (ms: number, page = START): Promise<unknown> => {
      now.value = new Date(first + ms);
      de.viewReads.length = 0;
      const [, body] = (await ask(server, 'notion_page', { id: page })) as [number, { state: string; stale?: true }];
      return [body.state, body.stale, ...de.viewReads];
    };
    expect(await at(0)).toEqual(['ok', undefined, 'tree', START]);

    de.viewError = new NotionError('Notion could not be reached');
    expect(await at(MINUTE, WEEK1)).toEqual(['down', undefined, WEEK1]);
    expect(await at(MINUTE + 29_999, WEEK2)).toEqual(['down', undefined]);
    expect(await at(MINUTE + 30_000, WEEK2)).toEqual(['down', undefined, WEEK2]);
    expect(await at(10 * MINUTE)).toEqual(['ok', true, 'tree']);
    expect(await at(DAY)).toEqual(['ok', true, 'tree']);
    expect(await at(DAY + 1)).toEqual(['down', undefined]);
    expect(server.h.logs.join('')).toContain('notion_tree_failed');

    // An answer about one page says nothing of the others.
    de.viewError = null;
    de.readErrors.set(WEEK1, new NotionError('Notion answered HTTP 500', 500));
    expect(await at(DAY + MINUTE, WEEK1)).toEqual(['down', undefined, 'tree', WEEK1]);
    expect(await at(DAY + MINUTE, WEEK2)).toEqual(['ok', undefined, WEEK2]);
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
  const promptOf = ({ h }: Started): string[] => (h.model.requests.at(-1)!.messages.at(-1)!.content as { text?: string }[]).flatMap((block) => block.text ?? []);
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

  it('is told as last read for the app, else as stored when that is of the last edit, else live, else as stored', async () => {
    const { server, de } = await world();
    await server.h.rawStore.upsertKnowledgePage(knowledgePage({ id: WEEK1, text: 'Stored before the edit', editedAt: new Date('2026-10-01T10:00:00.000Z') }));
    de.texts.set(WEEK1, 'Live after the edit');
    de.texts.set(WEEK2, 'Live words');
    const told = async (at: string, n: number): Promise<unknown> => {
      server.h.model.script(text('Yes.'));
      answered(await send(server, 'what is this?', { ...named(at), clientId: `client-010${n}` }, MEMBER));
      return (pickedLines(server)[0] as { text: string }).text;
    };

    de.readErrors.set(WEEK1, new NotionError('Notion answered HTTP 500', 500));
    expect(await told(WEEK1, 1)).toBe('Stored before the edit');
    de.readErrors.clear();
    server.h.now.value = new Date(server.h.now.value.getTime() + MINUTE);
    expect(await told(WEEK1, 2)).toBe('Live after the edit');
    expect(await told(WEEK2, 3)).toBe('Meet the lighthouse keepers');
    expect(await opened(server, WEEK2)).toBe('Week 2');
    expect(await told(WEEK2, 4)).toBe('Live words');

    // Longer than a live read takes: the stored text of the same edit is whole, and without one the model is told.
    de.texts.set(START, `Live start${'\n'.repeat(700)}`);
    expect(await opened(server, START)).toBe('Start here');
    expect(await told(START, 5)).toContain('Welcome to the team');
    expect(pickedLines(server)[0]).toMatchObject({ truncated: true });
    // Also once that read is no longer fresh.
    server.h.now.value = new Date(server.h.now.value.getTime() + 25 * 60 * MINUTE);
    expect(await told(START, 7)).toContain('Welcome to the team');
    expect(pickedLines(server)[0]).toMatchObject({ truncated: true });
    de.texts.set(GALA, `Live gala${'\n'.repeat(700)}`);
    await server.h.rawStore.upsertKnowledgePage(knowledgePage({ id: GALA, text: 'Old gala', editedAt: new Date('2026-10-01T10:00:00.000Z') }));
    server.h.now.value = new Date(server.h.now.value.getTime() + 11 * MINUTE);
    expect(await told(GALA, 6)).toContain('Live gala');
    expect(pickedLines(server)[0]).toMatchObject({ truncated: true });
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

  describe('with words selected on it', () => {
    const KEEPERS = { page: WEEK2, quote: 'the lighthouse  keepers' };
    const WEEK = { kind: 'page', id: WEEK2, name: 'Week 2', second: 'DE', url: `https://www.notion.so/${WEEK2}` };
    const quoteStored = async ({ h }: Started, userId = MEMBER): Promise<boolean> => (await h.rawStore.recentMentions(userId, 5)).some((pick) => 'quote' in pick);

    it('tells the model so and shows them beside the page, also in the history, and logs none of them', async () => {
      const { server } = await world();
      server.h.model.script(text('Two of them.'));
      server.h.logs.length = 0;

      const body = answered(await send(server, 'who are they?', { ...named(WEEK2), reply: KEEPERS }, MEMBER));

      expect(pickedLines(server)).toEqual([{ kind: 'page', id: WEEK2, title: 'Week 2', workspace: 'DE', selected: 'the lighthouse  keepers', text: 'Meet the lighthouse keepers', truncated: false }]);
      expect(promptOf(server).join('')).toContain('The person selected the words under selected on that very page');
      expect(body.question).toMatchObject({ mentions: [{ ...WEEK, quote: 'the lighthouse  keepers' }] });
      expect(await inHistory(server)).toEqual([[{ ...WEEK, quote: 'the lighthouse  keepers' }]]);
      expect(server.h.logs.map((line) => JSON.parse(line) as object)).toContainEqual(expect.objectContaining({ event: 'mentions_read', kinds: ['page'], dropped: 0, quote: 'kept' }));
      expect(server.h.logs.join('')).not.toMatch(/lighthouse|Week 2/);
    });

    it.each([
      ['the send does not name the page', {}, KEEPERS],
      ['the send names another page, which holds them', named(START), { page: WEEK2, quote: 'Read this first' }],
      ['the page does not hold them', named(WEEK2), { page: WEEK2, quote: 'the lighthouse cats' }],
      ['the page does not open for the person', named(CODES), { page: CODES, quote: 'lighthouse' }],
    ])('is asked without them when %s', async (_name, picks, reply) => {
      const { server } = await world();
      server.h.model.script(text('Who?'));
      expect(answered(await send(server, 'who are they?', { ...picks, reply }, MEMBER))).toMatchObject({ answer: { markdown: 'Who?' } });
      expect(JSON.stringify([server.h.model.requests, await inHistory(server)])).not.toMatch(/selected|"quote"/);
      expect(await quoteStored(server)).toBe(false);
    });

    it.each([
      ['with a message beside the page', { ...KEEPERS, messageId: 5 }],
      ['without words', { page: WEEK2 }],
      ['with 501 characters', { page: WEEK2, quote: 'a'.repeat(501) }],
      ['with half a character', { page: WEEK2, quote: 'keepers \ud83d' }],
    ])('is refused %s', async (_name, reply) => {
      const { server } = await world();
      expect((await send(server, 'who are they?', { ...named(WEEK2), reply }, MEMBER)).status).toBe(400);
    });

    it('loses them with its name once it closes to the person, in the history and in a repeated send, and while Notion is down', async () => {
      const { server, de } = await world();
      const { h } = server;
      const asked = { ...named(WEEK2), reply: KEEPERS };
      h.model.script(text('Two of them.'));
      expect(await opened(server, WEEK2)).toBe('Week 2');
      h.now.value = new Date(h.now.value.getTime() + 5 * MINUTE);
      answered(await send(server, 'who are they?', asked, MEMBER));
      expect(answered(await send(server, 'who are they?', asked, MEMBER)).question).toMatchObject({ mentions: [{ ...WEEK, quote: 'the lighthouse  keepers' }] });

      // The tree and a repeated send are each kept 10 minutes: only the tree is past that now.
      de.tree = germany().map((node) => (node.id === WEEK2 ? { ...node, parent: rowOf(ACCOUNTS) } : node));
      h.now.value = new Date(h.now.value.getTime() + 6 * MINUTE);
      const gone = [{ kind: 'page', id: WEEK2, gone: true }];
      expect(answered(await send(server, 'who are they?', asked, MEMBER)).question).toMatchObject({ mentions: gone });
      expect(await inHistory(server)).toEqual([gone]);

      de.viewError = new Error('Notion is down');
      h.now.value = new Date(h.now.value.getTime() + DAY + MINUTE);
      expect(await inHistory(server)).toEqual([[{ kind: 'page', id: WEEK2, unchecked: true }]]);
    });

    it('keeps them from their person below the rank they were selected in, though the page is still open', async () => {
      const { server } = await world();
      const { h } = server;
      await registered(server, BEK, 'DE');
      h.model.script(text('Two of them.'));
      answered(await send(server, 'who are they?', { ...named(WEEK2), reply: KEEPERS }, BEK));
      expect(await inHistory(server, BEK)).toMatchObject([[{ id: WEEK2, quote: 'the lighthouse  keepers' }]]);

      h.tg.setStatus(register.groups[0]!.chatId, BEK, 'left');
      h.tg.setStatus(MEMBERS, BEK, 'member');
      expect(await inHistory(server, BEK)).toEqual([[WEEK]]);
    });

    it('takes them from the text it was found with, and asks Notion only for words that one lacks', async () => {
      const { server, de } = await world();
      await registered(server, BEK, 'DE');
      const rich = (words: string): object => ({ rich_text: [{ plain_text: words }] });
      de.blocks.set(WEEK2, [
        { block: { id: 'a', type: 'callout', callout: { ...rich('Bring a lamp'), icon: { type: 'emoji', emoji: '💡' } } }, children: [] },
        { block: { id: 'b', type: 'bookmark', bookmark: { url: 'https://boats.example/red' } }, children: [] },
        { block: { id: 'c', type: 'paragraph', paragraph: rich('Then row') }, children: [] },
      ]);
      const quoteOf = async (quote: string, n: number): Promise<unknown> => {
        server.h.model.script(text('Yes.'));
        const { question } = answered(await send(server, 'what is this?', { ...named(WEEK2), reply: { page: WEEK2, quote }, clientId: `client-020${n}` }, BEK));
        return (question as { mentions?: { quote?: string }[] }).mentions?.[0]?.quote;
      };

      expect(await quoteOf('lighthouse keepers', 1)).toBe('lighthouse keepers');
      expect(de.viewReads).toEqual([]);
      expect(await opened(server, WEEK2, BEK)).toBe('Week 2');
      expect(await quoteOf('💡 Bring a lamp boats.example Then row', 2)).toBe('💡 Bring a lamp boats.example Then row');
      de.viewError = new Error('Notion is down');
      server.h.now.value = new Date(server.h.now.value.getTime() + 2 * DAY);
      expect(await quoteOf('Then row', 3)).toBeUndefined();
    });
  });
});
