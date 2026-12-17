import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import { message, text } from '../helpers/fakeModel';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** The Berlin date of the harness clock. */
const DAY = '2026-11-08';
const NEXT_DAY = new Date('2026-11-09T12:00:00.000Z');

const usage = (searches: number): Partial<Anthropic.Usage> => ({ server_tool_use: { web_fetch_requests: 0, web_search_requests: searches } });

function searchTool(request: Anthropic.MessageCreateParamsNonStreaming): Anthropic.ToolUnion | undefined {
  return (request.tools ?? []).find((tool) => tool.type === 'web_search_20250305');
}

/** A model response that searched `searches` times and got these result addresses, then stopped for the host to continue. */
function searched(urls: string[], searches: number, stop: Anthropic.StopReason = 'pause_turn'): Anthropic.Message {
  return message(
    [
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'private query text' }, caller: { type: 'direct' } },
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        caller: { type: 'direct' },
        content: urls.map((url) => ({ type: 'web_search_result', url, title: 'A page', page_age: null, encrypted_content: 'opaque' })),
      },
    ],
    stop,
    usage(searches),
  );
}

async function harness(cap = 50): Promise<Harness> {
  return createHarness({ webSearchDailyPerUser: cap });
}

describe('web search offer and daily cap', () => {
  it('offers the search tool below the cap with max_uses 5', async () => {
    const h = await harness();
    h.model.script(text('hello'));

    await h.send(privateText(TG.amina, 'what is new'));

    expect(searchTool(h.model.requests[0]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  });

  it('omits the search tool when the asker has used the whole day', async () => {
    const h = await harness();
    await h.rawStore.addWebSearches(TG.amina.id, DAY, 50);
    h.model.script(text('hello'));

    await h.send(privateText(TG.amina, 'what is new'));

    expect(searchTool(h.model.requests[0]!)).toBeUndefined();
  });

  it('lowers max_uses to what is left near the cap', async () => {
    const h = await harness();
    await h.rawStore.addWebSearches(TG.amina.id, DAY, 47);
    h.model.script(text('hello'));

    await h.send(privateText(TG.amina, 'what is new'));

    expect(searchTool(h.model.requests[0]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 3 });
  });

  it('offers no search tool when the cap is 0', async () => {
    const h = await harness(0);
    h.model.script(text('hello'));

    await h.send(privateText(TG.amina, 'what is new'));

    expect(searchTool(h.model.requests[0]!)).toBeUndefined();
  });

  it('counts the searches of one asker only, and only for the Berlin day they happened on', async () => {
    const h = await harness();
    await h.rawStore.addWebSearches(TG.amina.id, DAY, 50);
    h.model.script(text('for bek'), text('for amina next day'));

    await h.send(privateText(TG.bek, 'hi'));
    expect(searchTool(h.model.requests[0]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });

    h.now.value = NEXT_DAY;
    await h.send(privateText(TG.amina, 'hi'));
    expect(searchTool(h.model.requests[1]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
    expect(await h.rawStore.webSearchesUsed(TG.amina.id, DAY)).toBe(50);
    expect(await h.rawStore.webSearchesUsed(TG.amina.id, '2026-11-09')).toBe(0);
  });
});

describe('web search counting', () => {
  it('records the searches reported in usage and adds them across the rounds of one turn', async () => {
    const h = await harness(6);
    h.model.script(searched(['https://example.org/a'], 2), text('done', usage(3)));

    await h.send(privateText(TG.amina, 'search for it'));

    expect(h.model.requests).toHaveLength(2);
    expect(searchTool(h.model.requests[0]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
    // 6 allowed, 2 used in round one: round two may use 4.
    expect(searchTool(h.model.requests[1]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 4 });
    expect(await h.rawStore.webSearchesUsed(TG.amina.id, DAY)).toBe(5);
    expect(await h.rawStore.webSearchesUsed(TG.bek.id, DAY)).toBe(0);
  });

  it('never writes the query or a result address to the log', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/secret-path'], 1), text('x'));

    await h.send(privateText(TG.amina, 'search for it'));

    const log = h.logs.join('');
    expect(log).toContain('"event":"web_search"');
    expect(log).not.toContain('private query text');
    expect(log).not.toContain('secret-path');
  });

  it('adds the searches to the stored spend: tokens plus USD 10 per 1,000 searches', async () => {
    const h = await harness();
    h.model.script(text('answer', usage(2)));

    await h.send(privateText(TG.amina, 'search for it'));

    // 1000 input * 0.10 + 100 output * 0.50 = 150 micro-USD of tokens, plus 2 * 10,000.
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(20_150);
  });

  it('keeps the server tool blocks in the next request when the turn pauses', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/a'], 1), text('done'));

    await h.send(privateText(TG.amina, 'search for it'));

    const second = h.model.requests[1]!.messages;
    const assistant = second.at(-1)!;
    expect(assistant.role).toBe('assistant');
    const blocks = assistant.content as Anthropic.ContentBlockParam[];
    expect(blocks.map((b) => b.type)).toEqual(['server_tool_use', 'web_search_tool_result']);
    expect(blocks[0]).toMatchObject({ id: 'srvtoolu_1', name: 'web_search' });
    expect(blocks[1]).toMatchObject({ tool_use_id: 'srvtoolu_1', content: [{ url: 'https://example.org/a' }] });
  });
});

describe('links in an answer after a web search', () => {
  const ANSWER = [
    'Read [the page](https://example.org/paper?id=1).',
    'Not found: [other query](https://example.org/paper?id=2) and [elsewhere](https://evil.example/x).',
    'Plain http: [insecure](http://example.org/paper?id=1).',
  ].join('\n');

  it('keeps a returned address clickable and defangs every other address', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/paper?id=1'], 1), text(ANSWER));

    await h.send(privateText(TG.amina, 'search for it'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual([
      [
        'Read <a href="https://example.org/paper?id=1">the page</a>.',
        'Not found: other query (https[:]//example[.]org/paper?id=2) and elsewhere (https[:]//evil[.]example/x).',
        'Plain http: insecure (http[:]//example[.]org/paper?id=1).',
      ].join('\n'),
    ]);
  });

  it('does not carry a returned address into a later turn that searched nothing', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/paper?id=1'], 1), text('first'), text('See [the page](https://example.org/paper?id=1).'));

    await h.send(privateText(TG.amina, 'search for it'));
    await h.send(privateText(TG.amina, 'and again'));

    expect(h.tg.messagesTo(TG.amina.id).at(-1)!.payload.text).toBe('See the page (https[:]//example[.]org/paper?id=1).');
  });
});
