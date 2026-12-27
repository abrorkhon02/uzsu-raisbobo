import { describe, expect, it } from 'vitest';
import { HttpNotionClient, MAX_BLOCK_DEPTH, NOTION_VERSION } from '../../src/notion/http';
import { NotionError, NotionPartialWriteError } from '../../src/notion/types';

const TOKEN = 'ntn_not_a_real_notion_token_000000';

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

function client(answers: (Response | Error)[]) {
  const sent: Sent[] = [];
  const sleeps: number[] = [];
  const fetchStub = (url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: String(url),
      method: String(init?.method),
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? init.body : null,
    });
    const next = answers.shift();
    if (!next) return Promise.reject(new Error('no answer'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const notion = new HttpNotionClient({
    token: TOKEN,
    fetch: fetchStub,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
  return { notion, sent, sleeps };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function page(id: string, title: string, edited = '2026-11-01T10:00:00.000Z') {
  return {
    object: 'page',
    id,
    url: `https://www.notion.so/${id}`,
    last_edited_time: edited,
    properties: { Name: { type: 'title', title: [{ plain_text: title }] } },
  };
}

function textBlock(id: string, type: string, value: unknown, hasChildren = false) {
  return { object: 'block', id, type, has_children: hasChildren, [type]: value };
}

describe('HttpNotionClient', () => {
  it('keeps the public_url of a page only when it is a non-empty string', async () => {
    const { notion } = client([
      json({
        results: [
          { ...page('published', 'Published'), public_url: 'https://uzsu.notion.site/Published-1' },
          { ...page('null-url', 'Null'), public_url: null },
          page('missing', 'Missing'),
          { ...page('empty', 'Empty'), public_url: '' },
          { ...page('number', 'Number'), public_url: 42 },
        ],
        has_more: false,
        next_cursor: null,
      }),
    ]);

    const pages = await notion.listPages();

    expect(pages.map((p) => [p.id, p.publicUrl])).toEqual([
      ['published', 'https://uzsu.notion.site/Published-1'],
      ['null-url', null],
      ['missing', null],
      ['empty', null],
      ['number', null],
    ]);
  });

  it('sends the token and version, and pages through the search results', async () => {
    const { notion, sent } = client([
      json({ results: [page('p1', 'Budget')], has_more: true, next_cursor: 'c1' }),
      json({ results: [page('p2', 'Contact list')], has_more: false, next_cursor: null }),
    ]);

    const pages = await notion.listPages();

    expect(pages.map((p) => [p.id, p.title, p.url, p.lastEditedTime.toISOString()])).toEqual([
      ['p1', 'Budget', 'https://www.notion.so/p1', '2026-11-01T10:00:00.000Z'],
      ['p2', 'Contact list', 'https://www.notion.so/p2', '2026-11-01T10:00:00.000Z'],
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.url).toBe('https://api.notion.com/v1/search');
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(sent[0]!.headers['Notion-Version']).toBe(NOTION_VERSION);
    expect(JSON.parse(sent[0]!.body!)).toEqual({ filter: { property: 'object', value: 'page' }, page_size: 100 });
    expect(JSON.parse(sent[1]!.body!)).toEqual({
      filter: { property: 'object', value: 'page' },
      page_size: 100,
      start_cursor: 'c1',
    });
  });

  it('pages through a page\'s blocks and renders them', async () => {
    const { notion, sent } = client([
      json({
        results: [
          textBlock('b1', 'paragraph', { rich_text: [{ plain_text: 'Hello' }] }),
          textBlock('b2', 'heading_1', { rich_text: [{ plain_text: 'Next' }] }),
        ],
        has_more: true,
        next_cursor: 'c2',
      }),
      json({
        results: [textBlock('b3', 'to_do', { rich_text: [{ plain_text: 'Do it' }], checked: true })],
        has_more: false,
        next_cursor: null,
      }),
    ]);

    const text = await notion.pageText('page-1');

    expect(text).toBe('Hello\n\nNext\n[x] Do it');
    expect(sent.map((s) => s.method)).toEqual(['GET', 'GET']);
    expect(sent[0]!.url).toBe('https://api.notion.com/v1/blocks/page-1/children?page_size=100');
    expect(sent[1]!.url).toBe('https://api.notion.com/v1/blocks/page-1/children?page_size=100&start_cursor=c2');
  });

  it('reads children at most three levels below the page', async () => {
    const answers: Response[] = [
      json({ results: [textBlock('a', 'toggle', { rich_text: [{ plain_text: 'A' }] }, true)], has_more: false }),
      json({ results: [textBlock('b', 'toggle', { rich_text: [{ plain_text: 'B' }] }, true)], has_more: false }),
      json({ results: [textBlock('c', 'toggle', { rich_text: [{ plain_text: 'C' }] }, true)], has_more: false }),
      json({ results: [textBlock('d', 'toggle', { rich_text: [{ plain_text: 'D' }] }, true)], has_more: false }),
    ];
    const { notion, sent } = client(answers);

    const text = await notion.pageText('page-1');

    expect(MAX_BLOCK_DEPTH).toBe(3);
    expect(text).toBe('A\nB\nC\nD');
    // Page children plus A, B and C; D is at the depth limit and is not expanded.
    expect(sent).toHaveLength(4);
    expect(sent.some((s) => s.url.includes('/blocks/d/children'))).toBe(false);
  });

  it('does not expand a child page or a child database, and leaves out the copy of a synced block', async () => {
    const { notion, sent } = client([
      json({
        results: [
          textBlock('b1', 'paragraph', { rich_text: [{ plain_text: 'Intro' }] }),
          textBlock('b2', 'child_page', { title: 'Budget' }, true),
          textBlock('b3', 'child_database', { title: 'Tasks' }, true),
        ],
        has_more: false,
        next_cursor: null,
      }),
    ]);

    const text = await notion.pageText('page-1');

    // The child page still names its title; neither block's children are read.
    expect(text).toBe('Intro\nPage: Budget');
    expect(sent).toHaveLength(1);
    expect(sent.some((s) => s.url.includes('/blocks/b2/children') || s.url.includes('/blocks/b3/children'))).toBe(false);

    const answers = () => [
      json({
        results: [textBlock('copy', 'synced_block', { synced_from: { type: 'block_id', block_id: 'elsewhere' } }, true), textBlock('original', 'synced_block', { synced_from: null }, true)],
        has_more: false,
        next_cursor: null,
      }),
      json({ results: [textBlock('own', 'paragraph', { rich_text: [{ plain_text: 'Own words' }] })], has_more: false, next_cursor: null }),
    ];
    const app = client(answers());
    const sync = client(answers());

    expect((await app.notion.pageBlocks('page', 600)).nodes.map(({ block, children }) => [block.id, ...children.map((child) => child.block.id)])).toEqual([['original', 'own']]);
    expect(await sync.notion.pageText('page')).toBe('Own words');
    expect([app, sync].map(({ sent }) => sent[1]!.url)).toEqual(Array(2).fill('https://api.notion.com/v1/blocks/original/children?page_size=100'));
  });

  it('skips a nested block refused with 403 or 404 and keeps the rest of the page', async () => {
    const { notion, sent } = client([
      json({
        results: [
          textBlock('b1', 'paragraph', { rich_text: [{ plain_text: 'Before' }] }),
          textBlock('b2', 'toggle', { rich_text: [{ plain_text: 'Locked' }] }, true),
          textBlock('b3', 'paragraph', { rich_text: [{ plain_text: 'After' }] }),
        ],
        has_more: false,
      }),
      json({ object: 'error', code: 'object_not_found', message: 'gone' }, 404),
    ]);

    expect(await notion.pageText('page-1')).toBe('Before\nLocked\nAfter');
    expect(sent.map((s) => s.url)).toContain('https://api.notion.com/v1/blocks/b2/children?page_size=100');
  });

  it('fails the page when its own first level is refused with 403 or 404', async () => {
    const { notion } = client([json({ object: 'error', code: 'object_not_found', message: 'gone' }, 403)]);

    const error = (await notion.pageText('page-1').catch((e: unknown) => e)) as NotionError;

    expect(error).toBeInstanceOf(NotionError);
    expect(error.status).toBe(403);
  });

  it('probes only the page\'s own first level', async () => {
    const { notion, sent } = client([
      json({ results: [textBlock('b1', 'toggle', { rich_text: [] }, true)], has_more: false }),
    ]);

    await notion.probePage('page-1');

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://api.notion.com/v1/blocks/page-1/children?page_size=100');

    const refused = client([json({ object: 'error', code: 'object_not_found', message: 'gone' }, 404)]);
    const error = (await refused.notion.probePage('page-1').catch((e: unknown) => e)) as NotionError;
    expect(error).toBeInstanceOf(NotionError);
    expect(error.status).toBe(404);
  });

  it('reads one page by id with the same mapping as the listing', async () => {
    const { notion, sent } = client([json({ ...page('0123abcd-0123-4abc-8abc-0123456789ab', 'Plan'), public_url: 'https://uzsu.notion.site/x' })]);

    const found = await notion.getPage('0123abcd-0123-4abc-8abc-0123456789ab');

    expect(found).toEqual({
      id: '0123abcd-0123-4abc-8abc-0123456789ab',
      url: 'https://www.notion.so/0123abcd-0123-4abc-8abc-0123456789ab',
      title: 'Plan',
      lastEditedTime: new Date('2026-11-01T10:00:00.000Z'),
      publicUrl: 'https://uzsu.notion.site/x',
    });
    expect(sent[0]).toMatchObject({ method: 'GET', url: 'https://api.notion.com/v1/pages/0123abcd-0123-4abc-8abc-0123456789ab' });
  });

  it('fails a page read Notion refuses, with its status', async () => {
    const { notion } = client([json({ code: 'object_not_found' }, 404)]);

    await expect(notion.getPage('0123abcd-0123-4abc-8abc-0123456789ab')).rejects.toMatchObject({ status: 404, code: 'object_not_found' });
  });

  it('reads the workspace name from the bot identity endpoint', async () => {
    const { notion, sent } = client([json({ object: 'user', type: 'bot', bot: { workspace_name: 'UzSU UK' } })]);
    expect(await notion.workspaceName()).toBe('UzSU UK');
    expect(sent[0]!.url).toBe('https://api.notion.com/v1/users/me');
    expect(sent[0]!.method).toBe('GET');
    expect(await client([json({ object: 'user', type: 'bot', bot: {} })]).notion.workspaceName()).toBe('');
  });

  it('waits out one 429 and fails on a second', async () => {
    const { notion, sleeps } = client([
      new Response('', { status: 429, headers: { 'retry-after': '2' } }),
      json({ results: [], has_more: false }),
    ]);
    expect(await notion.listPages()).toEqual([]);
    expect(sleeps).toContain(2000);

    const limited = client([
      new Response('', { status: 429, headers: { 'retry-after': '1' } }),
      new Response('', { status: 429, headers: { 'retry-after': '1' } }),
    ]);
    const error = (await limited.notion.listPages().catch((e: unknown) => e)) as NotionError;
    expect(error).toBeInstanceOf(NotionError);
    expect(error.status).toBe(429);
  });

  it('keeps the token out of every error', async () => {
    const network = client([new Error(`connect failed with ${TOKEN}`)]);
    const error = (await network.notion.pageText('page-1').catch((e: unknown) => e)) as NotionError;
    expect(error).toBeInstanceOf(NotionError);
    expect(error.message).toBe('Notion could not be reached');
    expect(JSON.stringify(error)).not.toContain(TOKEN);

    const refused = client([json({ object: 'error', code: 'object_not_found', message: 'nope' }, 404)]);
    const refusedError = (await refused.notion.pageText('page-1').catch((e: unknown) => e)) as NotionError;
    expect(refusedError).toMatchObject({ status: 404, code: 'object_not_found' });
    expect(refusedError.message).not.toContain(TOKEN);
  });
});

const BASE = 'https://api.notion.com/v1';
const text1 = (content: string) => [{ type: 'text', text: { content } }];
const para = (n: number) => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: text1(`p${n}`) } }) as const;

describe('HttpNotionClient writes', () => {
  it('creates a page with a POST /pages carrying the parent, the title and the blocks', async () => {
    const { notion, sent } = client([json(page('new-page', 'Sponsor checklist'))]);

    const created = await notion.createPage('parent-1', 'Sponsor checklist', [para(1), para(2)]);

    expect(created).toEqual({ id: 'new-page', url: 'https://www.notion.so/new-page' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('POST');
    expect(sent[0]!.url).toBe(`${BASE}/pages`);
    expect(sent[0]!.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' });
    expect(JSON.parse(sent[0]!.body!)).toEqual({
      parent: { page_id: 'parent-1' },
      properties: { title: { title: text1('Sponsor checklist') } },
      children: [para(1), para(2)],
    });
  });

  it('sends the first 100 blocks with the page and appends the rest in requests of 100', async () => {
    const blocks = Array.from({ length: 250 }, (_, i) => para(i));
    const { notion, sent } = client([json(page('new-page', 'Big')), json({ results: [] }), json({ results: [] })]);

    await notion.createPage('parent-1', 'Big', blocks);

    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ['POST', `${BASE}/pages`],
      ['PATCH', `${BASE}/blocks/new-page/children`],
      ['PATCH', `${BASE}/blocks/new-page/children`],
    ]);
    expect((JSON.parse(sent[0]!.body!) as { children: unknown }).children).toEqual(blocks.slice(0, 100));
    expect(JSON.parse(sent[1]!.body!)).toEqual({ children: blocks.slice(100, 200) });
    expect(JSON.parse(sent[2]!.body!)).toEqual({ children: blocks.slice(200, 250) });
  });

  it('reports a created page as partly written when a later batch fails, carrying the page', async () => {
    const blocks = Array.from({ length: 250 }, (_, i) => para(i));
    const { notion } = client([json(page('new-page', 'Big')), json({ results: [] }), json({ object: 'error', code: 'rate_limited' }, 500)]);

    const error = (await notion.createPage('parent-1', 'Big', blocks).catch((e: unknown) => e)) as NotionPartialWriteError;

    expect(error).toBeInstanceOf(NotionPartialWriteError);
    expect(error.page).toEqual({ id: 'new-page', url: 'https://www.notion.so/new-page' });
    expect(error.status).toBe(500);
  });

  it('reports a failure of the first body batch of a created page as partly written too', async () => {
    const blocks = Array.from({ length: 150 }, (_, i) => para(i));
    const { notion } = client([json(page('new-page', 'Big')), json({ object: 'error' }, 500)]);

    const error = (await notion.createPage('parent-1', 'Big', blocks).catch((e: unknown) => e)) as NotionPartialWriteError;

    expect(error).toBeInstanceOf(NotionPartialWriteError);
    expect(error.page?.id).toBe('new-page');
  });

  it('fails a create whose own request fails as a plain NotionError, and an append whose first batch fails the same', async () => {
    const created = (await client([json({ object: 'error' }, 500)]).notion.createPage('parent-1', 'T', [para(1)]).catch((e: unknown) => e)) as Error;
    expect(created).toBeInstanceOf(NotionError);
    expect(created).not.toBeInstanceOf(NotionPartialWriteError);
    const appended = (await client([json({ object: 'error' }, 500)]).notion.appendBlocks('page-1', [para(1)]).catch((e: unknown) => e)) as Error;
    expect(appended).not.toBeInstanceOf(NotionPartialWriteError);
  });

  it('reports an append as partly written when a batch after the first fails, with no new page', async () => {
    const blocks = Array.from({ length: 201 }, (_, i) => para(i));
    const { notion } = client([json({ results: [] }), json({ object: 'error' }, 500)]);

    const error = (await notion.appendBlocks('page-1', blocks).catch((e: unknown) => e)) as NotionPartialWriteError;

    expect(error).toBeInstanceOf(NotionPartialWriteError);
    expect(error.page).toBeNull();
  });

  it('sends one request for exactly 100 blocks and none after the page for 100', async () => {
    const { notion, sent } = client([json(page('new-page', 'Full'))]);

    await notion.createPage('parent-1', 'Full', Array.from({ length: 100 }, (_, i) => para(i)));

    expect(sent).toHaveLength(1);
  });

  it('appends blocks with PATCH /blocks/{id}/children, 100 per request', async () => {
    const blocks = Array.from({ length: 101 }, (_, i) => para(i));
    const { notion, sent } = client([json({ results: [] }), json({ results: [] })]);

    await notion.appendBlocks('page-1', blocks);

    expect(sent.map((s) => [s.method, s.url])).toEqual([
      ['PATCH', `${BASE}/blocks/page-1/children`],
      ['PATCH', `${BASE}/blocks/page-1/children`],
    ]);
    expect(JSON.parse(sent[0]!.body!)).toEqual({ children: blocks.slice(0, 100) });
    expect(JSON.parse(sent[1]!.body!)).toEqual({ children: [blocks[100]] });
  });

  it('sends nothing when there are no blocks to append', async () => {
    const { notion, sent } = client([]);

    await notion.appendBlocks('page-1', []);

    expect(sent).toEqual([]);
  });

  it('removes a block with DELETE and changes one with PATCH carrying only its rich text, so a tick and an icon stay', async () => {
    const { notion, sent } = client([json({ object: 'block' }), json({ object: 'block' }), json({ object: 'block' })]);

    await notion.deleteBlock('block-1');
    await notion.updateBlockText('block-2', 'to_do', text1('Book hall'));
    await notion.updateBlockText('block-3', 'callout', text1('Bring kites'));

    expect(sent.map((s) => [s.method, s.url, s.body === null ? null : (JSON.parse(s.body) as unknown)])).toEqual([
      ['DELETE', `${BASE}/blocks/block-1`, null],
      ['PATCH', `${BASE}/blocks/block-2`, { to_do: { rich_text: text1('Book hall') } }],
      ['PATCH', `${BASE}/blocks/block-3`, { callout: { rich_text: text1('Bring kites') } }],
    ]);
  });

  it('reads one block alone with GET /blocks/{id}', async () => {
    const { notion, sent } = client([json(textBlock('block-1', 'paragraph', { rich_text: [{ plain_text: 'Now' }] }))]);

    expect(await notion.getBlock('block-1')).toMatchObject({ id: 'block-1', type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Now' }] } });
    expect(sent.map((s) => [s.method, s.url])).toEqual([['GET', `${BASE}/blocks/block-1`]]);
  });

  it.each<[string, Response | Error]>([
    ['a server error', json({ object: 'error' }, 500)],
    ['no answer at all', new Error('socket hang up')],
  ])('does not repeat a removal after %s, since it may have landed', async (_what, answer) => {
    const { notion, sent } = client([answer, json({ object: 'block' })]);

    await expect(notion.deleteBlock('block-1')).rejects.toBeInstanceOf(NotionError);

    expect(sent).toHaveLength(1);
  });

  it('changes properties with PATCH /pages/{id} carrying only the properties object', async () => {
    const { notion, sent } = client([json(page('page-1', 'Row'))]);

    await notion.updateProperties('page-1', { Status: { status: { name: 'Done' } } });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe('PATCH');
    expect(sent[0]!.url).toBe(`${BASE}/pages/page-1`);
    expect(JSON.parse(sent[0]!.body!)).toEqual({ properties: { Status: { status: { name: 'Done' } } } });
  });

  it('turns a Notion refusal of a write into a NotionError with the status and code', async () => {
    const { notion } = client([json({ object: 'error', code: 'validation_error', message: 'bad' }, 400)]);

    const error = (await notion.updateProperties('page-1', {}).catch((e: unknown) => e)) as NotionError;

    expect(error).toBeInstanceOf(NotionError);
    expect(error).toMatchObject({ message: 'Notion answered HTTP 400', status: 400, code: 'validation_error' });
  });

  it('reads the properties of a database row: the page, then its database for the options', async () => {
    const { notion, sent } = client([
      json({
        ...page('row-1', 'Poster'),
        parent: { type: 'database_id', database_id: 'db-1' },
        properties: {
          Name: { type: 'title', title: [{ plain_text: 'Poster' }] },
          Status: { type: 'status', status: { name: 'Doing' } },
          Area: { type: 'select', select: null },
          Due: { type: 'date', date: { start: '2026-12-01', end: '2026-12-05' } },
          Approved: { type: 'checkbox', checkbox: true },
          Budget: { type: 'number', number: 250 },
          Notes: { type: 'rich_text', rich_text: [{ plain_text: 'hi' }] },
          Owner: { type: 'people', people: [] },
        },
      }),
      json({
        properties: {
          Status: { type: 'status', status: { options: [{ name: 'Todo' }, { name: 'Doing' }, { name: 'Done' }] } },
          Area: { type: 'select', select: { options: [{ name: 'Events' }, { name: 'Media' }] } },
        },
      }),
    ]);

    const properties = await notion.getPageProperties('row-1');

    expect(sent.map((s) => [s.method, s.url, s.body])).toEqual([
      ['GET', `${BASE}/pages/row-1`, null],
      ['GET', `${BASE}/databases/db-1`, null],
    ]);
    expect(properties).toEqual([
      { name: 'Name', type: 'title', current: 'Poster', options: [] },
      { name: 'Status', type: 'status', current: 'Doing', options: ['Todo', 'Doing', 'Done'] },
      { name: 'Area', type: 'select', current: null, options: ['Events', 'Media'] },
      { name: 'Due', type: 'date', current: '2026-12-01 to 2026-12-05', options: [] },
      { name: 'Approved', type: 'checkbox', current: 'checked', options: [] },
      { name: 'Budget', type: 'number', current: '250', options: [] },
      { name: 'Notes', type: 'rich_text', current: 'hi', options: [] },
      { name: 'Owner', type: 'people', current: null, options: [] },
    ]);
  });

  it('gives no options and reads no database for a page whose parent is not a database', async () => {
    const { notion, sent } = client([
      json({
        ...page('plain-1', 'Plain'),
        parent: { type: 'page_id', page_id: 'p-0' },
        properties: { title: { type: 'title', title: [{ plain_text: 'Plain' }] }, Status: { type: 'status', status: { name: 'Doing' } } },
      }),
    ]);

    const properties = await notion.getPageProperties('plain-1');

    expect(sent.map((s) => [s.method, s.url])).toEqual([['GET', `${BASE}/pages/plain-1`]]);
    expect(properties).toEqual([
      { name: 'title', type: 'title', current: 'Plain', options: [] },
      { name: 'Status', type: 'status', current: 'Doing', options: [] },
    ]);
  });
});

describe('HttpNotionClient reads for the app', () => {
  it('reads the pages and databases with their places, icons and filled properties', async () => {
    const { notion, sent } = client([
      json({
        results: [
          { ...page('top', 'Top'), parent: { type: 'workspace', workspace: true }, icon: { type: 'emoji', emoji: '🏠' } },
          { ...page('list', ''), object: 'database', title: [{ plain_text: 'Events' }], parent: { type: 'page_id', page_id: 'top' }, icon: { type: 'external', external: { url: 'https://x.example/i.png' } } },
          { ...page('gone', 'Gone'), parent: { type: 'page_id', page_id: 'top' }, archived: true },
        ],
        has_more: true,
        next_cursor: 'more',
      }),
      json({
        results: [
          {
            ...page('gala', 'Gala'),
            parent: { type: 'database_id', database_id: 'list' },
            properties: {
              Name: { type: 'title', title: [{ plain_text: 'Gala' }] },
              Date: { type: 'date', date: { start: '2026-11-20T18:00:00.000+01:00', end: '2026-11-21' } },
              City: { type: 'select', select: { name: 'Berlin' } },
              Tags: { type: 'multi_select', multi_select: [{ name: 'Big' }, { name: 'Free' }] },
              Lead: { type: 'people', people: [{ id: 'u1', name: 'Lola T.' }, { id: 'u2' }] },
              Guests: { type: 'number', number: 0 },
              Done: { type: 'checkbox', checkbox: false },
              Site: { type: 'url', url: 'javascript:alert(1)' },
              Mail: { type: 'email', email: 'info@uni.example' },
              Account: { type: 'relation', relation: [{ id: 'row' }] },
              Holder: { type: 'rollup', rollup: { type: 'array', array: [{ type: 'title', title: [{ plain_text: 'Bek' }] }] } },
              Empty: { type: 'rich_text', rich_text: [] },
            },
          },
          { ...page('inside', 'Inside a toggle'), parent: { type: 'block_id', block_id: 'toggle' } },
          { ...page('beside', 'Beside it'), parent: { type: 'block_id', block_id: 'toggle' } },
          { ...page('hidden', 'Hidden'), parent: { type: 'block_id', block_id: 'refused' } },
        ],
        has_more: false,
        next_cursor: null,
      }),
      json({ object: 'block', id: 'toggle', parent: { type: 'block_id', block_id: 'column' } }),
      json({ object: 'block', id: 'column', parent: { type: 'page_id', page_id: 'top' } }),
      json({ code: 'validation_error' }, 400),
    ]);
    const at = { lastEditedTime: new Date('2026-11-01T10:00:00.000Z'), icon: null, values: [] };

    expect(await notion.listTree()).toEqual([
      { ...at, kind: 'page', id: 'top', title: 'Top', url: 'https://www.notion.so/top', icon: '🏠', parent: { type: 'workspace' } },
      { ...at, kind: 'database', id: 'list', title: 'Events', url: 'https://www.notion.so/list', parent: { type: 'page', id: 'top' } },
      {
        ...at,
        kind: 'page',
        id: 'gala',
        title: 'Gala',
        url: 'https://www.notion.so/gala',
        parent: { type: 'database', id: 'list' },
        values: [
          { name: 'Date', type: 'date', text: '20 Nov 2026, 18:00 to 21 Nov 2026', start: '2026-11-20T18:00:00.000+01:00' },
          { name: 'City', type: 'select', text: 'Berlin' },
          { name: 'Tags', type: 'multi_select', text: 'Big, Free' },
          { name: 'Lead', type: 'people', text: 'Lola T.' },
          { name: 'Guests', type: 'number', text: '0' },
          { name: 'Done', type: 'checkbox', text: 'No' },
          { name: 'Site', type: 'url', text: 'javascript:alert(1)' },
          { name: 'Mail', type: 'email', text: 'info@uni.example', url: 'mailto:info@uni.example' },
          { name: 'Account', type: 'relation', text: '', pages: ['row'] },
        ],
      },
      { ...at, kind: 'page', id: 'inside', title: 'Inside a toggle', url: 'https://www.notion.so/inside', parent: { type: 'page', id: 'top' } },
      { ...at, kind: 'page', id: 'beside', title: 'Beside it', url: 'https://www.notion.so/beside', parent: { type: 'page', id: 'top' } },
      { ...at, kind: 'page', id: 'hidden', title: 'Hidden', url: 'https://www.notion.so/hidden', parent: { type: 'unknown' } },
    ]);
    expect(sent.map(({ url }) => url.replace('https://api.notion.com/v1', ''))).toEqual(['/search', '/search', '/blocks/toggle', '/blocks/column', '/blocks/refused']);
  });

  it('looks up each unlisted page above a listed one once, five steps up at most, and leaves out one Notion does not know', async () => {
    const below = (id: string, parent: string) => ({ ...page(id, id), parent: { type: 'page_id', page_id: parent } });
    const listed = [{ ...page('top', 'top'), parent: { type: 'workspace' } }, below('a', 'found'), below('a2', 'found'), below('b', 'trashed'), below('c', 'refused'), below('d', 'absent'), below('d2', 'absent'), below('e', 'invalid'), below('f', 'up1')];
    const { notion, sent } = client([
      json({ results: listed, has_more: false, next_cursor: null }),
      json(below('found', 'top')),
      json({ ...below('trashed', 'top'), in_trash: true }),
      json({ code: 'restricted_resource' }, 403),
      json({ code: 'object_not_found' }, 404),
      json({ code: 'validation_error' }, 400),
      ...[1, 2, 3, 4, 5].map((n) => json(below(`up${n}`, `up${n + 1}`))),
    ]);

    const nodes = await notion.listTree();

    expect(nodes.filter(({ unlisted }) => !unlisted).map(({ id }) => id)).toEqual(['top', 'a', 'a2', 'b', 'c', 'd', 'd2', 'e', 'f']);
    expect(nodes.filter(({ unlisted }) => unlisted).map(({ id, title, parent }) => [id, title, 'id' in parent ? parent.id : parent.type])).toEqual([
      ['found', 'found', 'top'],
      ['trashed', '', 'unknown'],
      ['refused', '', 'unknown'],
      ['invalid', '', 'unknown'],
      ['up1', 'up1', 'up2'],
      ['up2', 'up2', 'up3'],
      ['up3', 'up3', 'up4'],
      ['up4', 'up4', 'up5'],
      ['up5', 'up5', 'up6'],
      ['up6', '', 'unknown'],
    ]);
    expect(sent.slice(1).map(({ url }) => url.replace('https://api.notion.com/v1/pages/', ''))).toEqual(['found', 'trashed', 'refused', 'absent', 'invalid', 'up1', 'up2', 'up3', 'up4', 'up5']);
    await expect(client([json({ results: [below('a', 'found')], has_more: false, next_cursor: null }), json({}, 401)]).notion.listTree()).rejects.toMatchObject({ status: 401 });
  });

  it('reads the first blocks of a page in reading order and says when there are more', async () => {
    const answers = () => [
      json({ results: [textBlock('a', 'toggle', {}, true), textBlock('d', 'paragraph', {})], has_more: false, next_cursor: null }),
      json({ results: [textBlock('b', 'paragraph', {}), textBlock('c', 'paragraph', {})], has_more: false, next_cursor: null }),
    ];
    const read = async (max: number): Promise<unknown> => {
      const { nodes, cut, skipped } = await client(answers()).notion.pageBlocks('page', max);
      return { ids: nodes.map(({ block, children }) => [block.id, ...children.map((child) => child.block.id)]), cut, skipped };
    };

    expect(await read(4)).toEqual({ ids: [['a', 'b', 'c'], ['d']], cut: false, skipped: false });
    expect(await read(3)).toEqual({ ids: [['a', 'b', 'c']], cut: true, skipped: false });
    expect(await read(2)).toEqual({ ids: [['a', 'b']], cut: true, skipped: false });

    // A page may take 60 requests: its own level and 59 toggles. What Notion will not give of one toggle leaves the others.
    const toggles = (count: number) => Array.from({ length: count }, (_, n) => textBlock(`t${n}`, 'toggle', {}, true));
    const said = (n: number) => (n === 0 ? json({ code: 'validation_error' }, 400) : json({ results: [textBlock(`in${n}`, 'paragraph', {})], has_more: false, next_cursor: null }));
    for (const [count, requests, filled, cut] of [[59, 60, 58, false], [60, 60, 58, true]] as const) {
      const { notion, sent } = client([json({ results: toggles(count), has_more: false, next_cursor: null }), ...Array.from({ length: count }, (_, n) => said(n))]);
      const found = await notion.pageBlocks('page', 600);
      expect([sent.length, found.nodes.length, found.nodes.filter(({ children }) => children.length > 0).length, found.cut, found.skipped]).toEqual([requests, count, filled, cut, true]);
    }
  });

  it('reads blocks three levels below the page, not counting columns', async () => {
    const one = (id: string, type: string, more = true) => json({ results: [textBlock(id, type, {}, more)], has_more: false, next_cursor: null });
    const { notion, sent } = client([one('list', 'column_list'), one('column', 'column'), one('l0', 'toggle'), one('l1', 'toggle'), one('l2', 'toggle'), one('l3', 'toggle')]);

    const { nodes, cut } = await notion.pageBlocks('page', 600);

    expect(sent).toHaveLength(6);
    expect(nodes[0]?.children[0]?.children[0]?.children[0]?.children[0]?.children[0]).toMatchObject({ block: { id: 'l3' }, children: [] });
    expect(cut).toBe(true);
  });
});
