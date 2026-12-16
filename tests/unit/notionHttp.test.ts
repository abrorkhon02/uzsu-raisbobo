import { describe, expect, it } from 'vitest';
import { HttpNotionClient, MAX_BLOCK_DEPTH, NOTION_VERSION } from '../../src/notion/http';
import { NotionError } from '../../src/notion/types';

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

  it('does not expand a child page or a child database', async () => {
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
