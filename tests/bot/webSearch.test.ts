import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { answerTurn } from '../../src/bot/answerTurn';
import { FILE_TURN_REFUSAL } from '../../src/tools/runner';
import { message, text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupChat, groupText, privateText } from '../helpers/telegram';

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

  it('keeps max_uses 5 near the cap while at least one search is left', async () => {
    const h = await harness();
    await h.rawStore.addWebSearches(TG.amina.id, DAY, 47);
    h.model.script(text('hello'));

    await h.send(privateText(TG.amina, 'what is new'));

    expect(searchTool(h.model.requests[0]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  });

  it('keeps the search tool entries byte-identical as the day runs down, and omits the tool at 0 left', async () => {
    const h = await harness();
    h.model.script(text('first'), text('second'), text('third'));

    await h.send(privateText(TG.amina, 'one'));
    await h.rawStore.addWebSearches(TG.amina.id, DAY, 48);
    await h.send(privateText(TG.amina, 'two'));
    await h.rawStore.addWebSearches(TG.amina.id, DAY, 2);
    await h.send(privateText(TG.amina, 'three'));

    const first = searchTool(h.model.requests[0]!);
    const second = searchTool(h.model.requests[1]!);
    expect(first).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(searchTool(h.model.requests[2]!)).toBeUndefined();
  });

  it('keeps the tools of a turn the same when the day runs out during it', async () => {
    const h = await harness();
    h.model.script(tool('list_teams', {}), text('done'));
    const create = h.model.createMessage.bind(h.model);
    h.model.createMessage = async (request) => {
      const response = await create(request);
      await h.rawStore.addWebSearches(TG.amina.id, DAY, 50);
      return response;
    };

    await h.send(privateText(TG.amina, 'which teams are there'));

    expect(h.model.requests).toHaveLength(2);
    expect(searchTool(h.model.requests[1]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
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
    // 6 allowed, 2 used in round one: round two still offers the stable tool entry.
    expect(searchTool(h.model.requests[1]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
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

  it('links the web results in the summary of a paged answer as in a short one', async () => {
    const h = await createHarness({ webSearchDailyPerUser: 50, pages: { origin: 'rais.example.org', shortName: 'rais_app' } });
    const results = ['https://en.wikipedia.org/wiki/Berlin_(city)', 'https://www.weather25.com/europe/germany'];
    const summary = `See ${results[0]} or [the forecast](${results[1]}), not [this](https://evil.example.com/a).`;
    const details = Array.from({ length: 24 }, (_, i) => `- Note ${i}: padding that keeps the details long enough for a page`).join('\n');
    h.model.script(searched(results, 1), text(summary), searched(results, 1), text(`${summary}\n---details---\n${details}`));

    await h.send(privateText(TG.amina, 'how is the weather?'));
    await h.send(privateText(TG.amina, 'how is the weather?'));

    const [short, paged] = h.tg.messagesTo(TG.amina.id).map((sent) => sent.payload.text);
    expect(h.tg.latestShown(TG.amina.id).buttons[0]).toMatchObject({ text: 'Open full answer' });
    expect(paged).toBe(
      'See <a href="https://en.wikipedia.org/wiki/Berlin_(city)">https://en.wikipedia.org/wiki/Berlin_(city)</a> or <a href="https://www.weather25.com/europe/germany">the forecast</a> (<a href="https://www.weather25.com/europe/germany">https://www.weather25.com/europe/germany</a>), not <a href="https://evil.example.com/a">this</a> (<a href="https://evil.example.com/a">https://evil.example.com/a</a>).',
    );
    expect(paged).toBe(short);
  });

  it('links every web address, returned or not, with the address written after its label', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/paper?id=1'], 1), text(ANSWER));

    await h.send(privateText(TG.amina, 'search for it'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual([
      [
        'Read <a href="https://example.org/paper?id=1">the page</a> (<a href="https://example.org/paper?id=1">https://example.org/paper?id=1</a>).',
        'Not found: <a href="https://example.org/paper?id=2">other query</a> (<a href="https://example.org/paper?id=2">https://example.org/paper?id=2</a>) and <a href="https://evil.example/x">elsewhere</a> (<a href="https://evil.example/x">https://evil.example/x</a>).',
        'Plain http: <a href="http://example.org/paper?id=1">insecure</a> (<a href="http://example.org/paper?id=1">http://example.org/paper?id=1</a>).',
      ].join('\n'),
    ]);
  });

  it('keeps returned addresses clickable in the web chat, bare and in parentheses too, and stores the same text for a reload', async () => {
    const h = await harness();
    const wmo = 'https://worldweather.wmo.int/en/city.html?cityId=57';
    const weather25 = 'https://www.weather25.com/europe/germany/berlin?page=today';
    const answer = `Berlin is cloudy, 4 °C ([WMO](${wmo}), [Weather25](${weather25})). More (${wmo}).`;
    h.model.script(searched([wmo, weather25], 1), text(answer));

    const result = await answerTurn(h.app.answerDeps, { userId: TG.amina.id, senderName: 'Amina', conversationId: null, text: 'weather in Berlin?' });

    if (result.kind !== 'answered' || result.answer === null) throw new Error('expected an answer');
    const shown = `Berlin is cloudy, 4 °C ([WMO](${wmo}), [Weather25](${weather25})). More ([worldweather.wmo.int](${wmo})).`;
    expect(result.answer.markdown).toBe(shown);
    expect((await h.rawStore.getChatMessage(TG.amina.id, null, result.answer.id))?.text).toBe(shown);
  });

  it('does not carry a returned address into a later turn that searched nothing', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/paper?id=1'], 1), text('See example.org.'), text('See example.org.'));

    await h.send(privateText(TG.amina, 'search for it'));
    await h.send(privateText(TG.amina, 'and again'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual([
      'See <a href="https://example.org/paper?id=1">example.org</a>.',
      'See <a href="https://example.org/">example.org</a>.',
    ]);
  });
});

describe('the answer text of a searching turn', () => {
  it('takes only the text after the last search block and joins its blocks without a separator', async () => {
    const h = await harness();
    h.model.script(
      message(
        [
          { type: 'text', text: 'Let me look that up.', citations: null },
          { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
          { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', caller: { type: 'direct' }, content: [] },
          { type: 'text', text: 'Paris is', citations: null },
          { type: 'text', text: ' the capital', citations: null },
          { type: 'text', text: ' of France.', citations: null },
        ],
        'end_turn',
        usage(1),
      ),
    );

    await h.send(privateText(TG.amina, 'capital of France?'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual(['Paris is the capital of France.']);
  });

  it('keeps joining the text blocks of a turn without search with a newline', async () => {
    const h = await harness();
    h.model.script(
      message(
        [
          { type: 'text', text: 'First line.', citations: null },
          { type: 'text', text: 'Second line.', citations: null },
        ],
        'end_turn',
      ),
    );

    await h.send(privateText(TG.amina, 'hello'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual(['First line.\nSecond line.']);
  });
});

describe('the daily cap across turns in flight', () => {
  it('shares what is left between two turns of one asker that run at the same time', async () => {
    const h = await harness(7);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const held = async (): Promise<Anthropic.Message> => {
      await gate;
      return text('done');
    };
    h.model.script(held, held);

    const first = h.send(privateText(TG.amina, 'one'));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(1));
    const second = h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} two`));
    await vi.waitFor(() => expect(h.model.requests).toHaveLength(2));
    open();
    await Promise.all([first, second]);

    expect(searchTool(h.model.requests[0]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
    expect(searchTool(h.model.requests[1]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  });

  it('gives the held searches back when the spend check fails', async () => {
    const h = await harness(5);
    const costSince = h.store.costSince.bind(h.store);
    let fail = true;
    h.store.costSince = async (...args: Parameters<typeof costSince>) => {
      if (fail) {
        fail = false;
        throw new Error('db down');
      }
      return costSince(...args);
    };
    h.model.script(text('two'));

    await h.send(privateText(TG.amina, 'one'));
    await h.send(privateText(TG.amina, 'two'));

    expect(searchTool(h.model.requests.at(-1)!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  });

  it('gives the held searches back once a call is over', async () => {
    const h = await harness(7);
    h.model.script(text('one'), text('two'));

    await h.send(privateText(TG.amina, 'one'));
    await h.send(privateText(TG.amina, 'two'));

    expect(searchTool(h.model.requests[1]!)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  });
});

describe('links to Telegram and bare text after a web search', () => {
  it('defangs a search result on a Telegram subdomain written with a trailing dot', async () => {
    const h = await harness();
    h.model.script(searched(['https://sub.t.me./+AbCdEfGh12'], 1), text('[a](https://sub.t.me./+AbCdEfGh12)'));

    await h.send(privateText(TG.amina, 'search for it'));

    const sent = h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text);
    expect(sent).toEqual(['a (https[:]//sub[.]t[.]me[.]/+AbCdEfGh12)']);
  });

  it('defangs a search result on t.me, telegram.me and telegram.dog', async () => {
    const h = await harness();
    h.model.script(
      searched(['https://t.me/+AbCdEfGh12', 'https://telegram.me/somebot?start=pay', 'https://telegram.dog/somebot?startapp=x', 'https://sub.t.me/x'], 1),
      text(
        [
          '[a](https://t.me/+AbCdEfGh12)',
          '[b](https://telegram.me/somebot?start=pay)',
          '[c](https://telegram.dog/somebot?startapp=x)',
          '[d](https://sub.t.me/x)',
        ].join('\n'),
      ),
    );

    await h.send(privateText(TG.amina, 'search for it'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual([
      [
        'a (https[:]//t[.]me/+AbCdEfGh12)',
        'b (https[:]//telegram[.]me/somebot?start=pay)',
        'c (https[:]//telegram[.]dog/somebot?startapp=x)',
        'd (https[:]//sub[.]t[.]me/x)',
      ].join('\n'),
    ]);
  });

  it('opens a bare address over https, never over http as Telegram would by itself', async () => {
    const h = await harness();
    h.model.script(searched(['https://example.org/paper?id=1'], 1), text('Bare: example.org/paper?id=1 and written: https://example.org/paper?id=1'));

    await h.send(privateText(TG.amina, 'search for it'));

    expect(h.tg.messagesTo(TG.amina.id).map((m) => m.payload.text)).toEqual([
      'Bare: <a href="https://example.org/paper?id=1">example.org/paper?id=1</a> and written: <a href="https://example.org/paper?id=1">https://example.org/paper?id=1</a>',
    ]);
  });
});

describe('tools in a turn that received search results', () => {
  const DUE = '2026-11-08T18:00:00+01:00';

  it('refuses a write that runs at once, as in a file turn', async () => {
    const h = await harness();
    const callId = 'toolu_search_turn';
    h.model.script(
      message(
        [
          { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
          {
            type: 'web_search_tool_result',
            tool_use_id: 'srvtoolu_1',
            caller: { type: 'direct' },
            content: [{ type: 'web_search_result', url: 'https://example.org/a', title: 'A page', page_age: null, encrypted_content: 'opaque' }],
          },
          { type: 'tool_use', id: callId, name: 'set_reminder', input: { text: 'Pay rent', due: DUE, target: 'me' }, caller: { type: 'direct' } },
        ],
        'tool_use',
        usage(1),
      ),
      text('Not set.'),
    );

    await h.send(privateText(TG.amina, 'search and remind me'));

    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: FILE_TURN_REFUSAL }) });
    expect(await h.rawStore.listActiveChatReminders({ chatId: TG.amina.id })).toHaveLength(0);
  });

  it('refuses to forget a document that is replied to once the turn has searched', async () => {
    const h = await harness();
    h.tg.addFile('d1', 'Hello');
    const found = searched(['https://example.org/a'], 1, 'tool_use');
    const [forget] = tool('forget_message', {}).content;
    h.model.script({ ...found, content: [...found.content, forget!] }, text('Done.'));

    await h.send(
      groupText(TG.amina, GROUP_ID, `${BOT_MENTION} forget this`, {
        reply_to_message: { message_id: 1, date: 0, chat: groupChat(GROUP_ID), from: TG.amina, document: { file_id: 'd1', file_unique_id: 'd1', file_name: 'a.txt', mime_type: 'text/plain', file_size: 5 } },
      }),
    );

    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: FILE_TURN_REFUSAL }) });
  });

  it('still lets a turn without search results set a reminder', async () => {
    const h = await harness();
    h.model.script(tool('set_reminder', { text: 'Pay rent', due: DUE, target: 'me' }), text('Set.'));

    await h.send(privateText(TG.amina, 'remind me to pay rent'));

    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toMatchObject({ status: 'set' });
    expect(await h.rawStore.listActiveChatReminders({ chatId: TG.amina.id })).toHaveLength(1);
  });
});
