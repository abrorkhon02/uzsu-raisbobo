import { describe, expect, it } from 'vitest';
import { capDetails, parseAnswer, FOLD_DETAILS_CHARS, SourceCollector, sourceButtons } from '../../src/format/answer';
import { toTelegramHtml } from '../../src/format/html';
import { withoutOldFaces } from '../../src/format/oldFaces';

describe('parseAnswer', () => {
  const LONG = 'Detail line.\n'.repeat(100).trim();

  it('returns a short marker answer whole as the summary', () => {
    expect(parseAnswer('**4 people**, 2 open.\n---details---\n**Team**\n- Odil', 'exec')).toEqual({
      summary: '**4 people**, 2 open.\n\n**Team**\n- Odil',
      details: null,
    });
    expect(parseAnswer('**4 people**, 2 open.\n---details---\n**Team**\n- Odil', 'member').details).toBeNull();
  });

  it('splits a long marker answer at the marker', () => {
    expect(parseAnswer(`**4 people**, 2 open.\n---details---\n${LONG}`, 'exec')).toEqual({ summary: '**4 people**, 2 open.', details: LONG });
  });

  it('takes the first marker only', () => {
    expect(parseAnswer(`s\n---details---\na\n---details---\n${LONG}`, 'exec')).toEqual({ summary: 's', details: `a\n---details---\n${LONG}` });
  });

  it('has no details when nothing follows the marker', () => {
    expect(parseAnswer('summary\n---details---\n', 'exec')).toEqual({ summary: 'summary', details: null });
  });

  it('keeps the details whole when the cap is Infinity and cuts them at the tier cap otherwise', () => {
    const long = 'Detail line.\n'.repeat(400).trim();
    const text = `Summary.\n---details---\n${long}`;
    expect(parseAnswer(text, 'exec', Infinity).details).toBe(long);
    expect(parseAnswer(text, 'exec').details!.length).toBeLessThanOrEqual(3000);
    expect(parseAnswer(text, 'exec', 100).details!.length).toBeLessThanOrEqual(100);
  });

  it('treats details with an empty summary as the whole answer', () => {
    expect(parseAnswer('---details---\nOnly details.', 'exec')).toEqual({ summary: 'Only details.', details: null });
  });

  it('turns a long markerless answer into first paragraph and details', () => {
    expect(parseAnswer(`First.\n\n${LONG}`, 'exec')).toEqual({ summary: 'First.', details: LONG });
    expect(parseAnswer(`L1\nL2\nL3\nL4\n\n${LONG}`, 'member').summary).toBe('L1\nL2\nL3');
  });

  describe('fences', () => {
    const ROWS = ['  Root', '  ├─ DE', '  ├─ UK', '  ├─ FR', '  ├─ IT', '  ├─ ES', '  ├─ PL', '  └─ US'];
    const CHART = ['```', ...ROWS, '```'].join('\n');
    const TAIL = 'Follow-up sentence about the team and its work. '.repeat(10).trim();
    const PRE = `<pre>${ROWS.join('\n')}</pre>`;

    it('keeps an eight-line chart whole when it lands in the details', () => {
      const parts = parseAnswer(`**Org**\n${CHART}\n\n${TAIL}`, 'exec');
      expect(parts.summary).toBe('**Org**');
      expect(parts.details).toContain(CHART);
      expect(toTelegramHtml(parts.summary)).not.toContain('<pre>');
      const html = toTelegramHtml(parts.details!);
      expect(html).toContain(PRE);
      expect(html.match(/<pre>/g)).toHaveLength(1);
    });

    it('keeps an eight-line chart whole when it lands in the summary', () => {
      const parts = parseAnswer(`${CHART}\n\n${TAIL}`, 'exec');
      expect(parts.details).toBe(TAIL);
      const html = toTelegramHtml(parts.summary);
      expect(html).toBe(PRE);
      expect(toTelegramHtml(parts.details!)).not.toContain('<pre>');
    });

    it('moves a cut before the opening fence line when text precedes the chart in the same paragraph', () => {
      const parts = parseAnswer(`**Org**\n${CHART}\n${TAIL}`, 'exec');
      expect(parts.summary).toBe('**Org**');
      const html = toTelegramHtml(parts.details!);
      expect(html).toContain(PRE);
      expect(html.match(/<pre>/g)).toHaveLength(1);
      expect(html).toContain('Follow-up sentence');
    });

    it('does not cut at a blank line inside a fence', () => {
      const rows = ['  Root', '', '  ├─ DE', '  └─ UK', ''];
      const chart = ['```', ...rows, '```'].join('\n');
      const parts = parseAnswer(`**Org**\n${chart}\n\n${TAIL}`, 'exec');
      expect(parts.summary).toBe('**Org**');
      expect(toTelegramHtml(parts.details!)).toContain(`<pre>${rows.join('\n')}</pre>`);
    });

    it('ignores a details marker inside a fence', () => {
      const inner = ['  Root', '---details---', '  └─ UK'];
      const chart = ['```', ...inner, '```'].join('\n');
      const parts = parseAnswer(`${chart}\n\n${TAIL}`, 'exec');
      expect(parts.details).toBe(TAIL);
      expect(toTelegramHtml(parts.summary)).toBe(`<pre>${inner.join('\n')}</pre>`);
    });
  });

  it('has no details for a long answer that is one short paragraph', () => {
    const one = 'word '.repeat(80).trim();
    expect(parseAnswer(one, 'exec')).toEqual({ summary: one, details: null });
  });

  describe('the 350 character fold threshold', () => {
    it('is 350', () => expect(FOLD_DETAILS_CHARS).toBe(350));

    const markerless = (rest: number): string => `${'a'.repeat(10)}\n\n${'b'.repeat(rest)}`;
    it('sends an answer whole while the part after its first paragraph is at most 350 characters', () => {
      expect(parseAnswer(markerless(350), 'exec')).toEqual({ summary: markerless(350), details: null });
      expect(parseAnswer(markerless(351), 'exec')).toEqual({ summary: 'a'.repeat(10), details: 'b'.repeat(351) });
    });

    const marked = (details: number): string => `S.\n---details---\n${'d'.repeat(details)}`;
    it('folds the details of a marker answer only past 350 characters', () => {
      expect(parseAnswer(marked(350), 'exec')).toEqual({ summary: `S.\n\n${'d'.repeat(350)}`, details: null });
      expect(parseAnswer(marked(351), 'exec')).toEqual({ summary: 'S.', details: 'd'.repeat(351) });
    });

    it('sends the reported 480 character answer as one message', () => {
      const answer = [
        "I can't see Rukhshona's own question. Her message isn't in what I stored. Only my replies are there.",
        '---details---',
        "What I can see, as of 16 December 2026: at 08:11 in the Supreme People's Council chat, I answered someone with \"You are Rukhshona, Secretary-General of UzSU Germany\". So the question was probably something like \"who am I?\". I'm guessing that from my answer, though. Treat it as a hint and not a quote.",
      ].join('\n');
      expect(parseAnswer(answer, 'exec').details).toBeNull();
    });
  });

  it('caps details at 3000 characters for execs and 1200 for members, at a line boundary', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')}`).join('\n');
    const exec = parseAnswer(`s\n---details---\n${lines}`, 'exec').details!;
    const member = parseAnswer(`s\n---details---\n${lines}`, 'member').details!;
    expect(exec.length).toBeLessThanOrEqual(3000);
    expect(member.length).toBeLessThanOrEqual(1200);
    expect(exec.endsWith('…')).toBe(true);
    expect(member).toMatch(/line \d{3}…$/);
    expect(capDetails('abc', 10)).toBe('abc');
    expect(capDetails('aaaa bbbb', 6)).toBe('aaaa…');
  });
});

describe('sources', () => {
  const page = (title: string, url: string): string => JSON.stringify({ title, url, text: 't', truncated: false });
  const hits = (...items: [string, string][]): string => JSON.stringify({ results: items.map(([title, url]) => ({ id: title, title, url, excerpt: 'e' })) });

  it('prefers opened pages, dedupes by url and keeps three', () => {
    const sources = new SourceCollector();
    sources.note('search_knowledge', hits(['Hit', 'https://n.example/hit']));
    sources.note('get_knowledge_page', page('A', 'https://n.example/a'));
    sources.note('get_knowledge_page', page('A again', 'https://n.example/a'));
    sources.note('get_knowledge_page', page('B', 'https://n.example/b'));
    sources.note('get_knowledge_page', page('C', 'https://n.example/c'));
    sources.note('get_knowledge_page', page('D', 'https://n.example/d'));
    expect(sources.sources().map((s) => s.title)).toEqual(['A', 'B', 'C']);
  });

  it('falls back to the top search hits when no page was opened', () => {
    const sources = new SourceCollector();
    sources.note('search_knowledge', hits(['One', 'https://n.example/1'], ['Two', 'https://n.example/2'], ['Three', 'https://n.example/3'], ['Four', 'https://n.example/4']));
    expect(sources.sources().map((s) => s.title)).toEqual(['One', 'Two', 'Three']);
  });

  it('ignores other tools, bad json and links that are not http', () => {
    const sources = new SourceCollector();
    sources.note('list_issues', page('X', 'https://n.example/x'));
    sources.note('get_knowledge_page', 'not json');
    sources.note('get_knowledge_page', page('Bad', 'javascript:alert(1)'));
    expect(sources.sources()).toEqual([]);
  });

  it('names a page without a title by its host, and a web result without one by its host alone', () => {
    expect(
      sourceButtons([
        { title: ' ', url: 'https://www.n.example/1', pageId: 'p1' },
        { title: '', url: 'https://www.yr.no/en', web: true },
      ]).map((button) => button.text),
    ).toEqual(['n.example', 'yr.no']);
  });

  it('builds one URL button per source and drops unsafe urls', () => {
    expect(sourceButtons([])).toEqual([]);
    expect(
      sourceButtons([
        { title: 'Event rules', url: 'https://n.example/r?a=1&b=2', pageId: 'p1' },
        { title: 'Q&A <guide>', url: 'https://n.example/g', pageId: 'p2' },
        { title: 'Bad', url: 'javascript:alert(1)' },
        { title: 'Insecure', url: 'http://n.example/i' },
      ]),
    ).toEqual([
      { text: 'Event rules', url: 'https://n.example/r?a=1&b=2' },
      { text: 'Q&A <guide>', url: 'https://n.example/g' },
    ]);
  });

  it('cuts a button label to about 30 characters and keeps at most three', () => {
    const buttons = sourceButtons([
      { title: 'A very long page title that keeps going on and on', url: 'https://n.example/1', pageId: 'p1' },
      { title: 'Two', url: 'https://n.example/2' },
      { title: 'Three', url: 'https://n.example/3' },
      { title: 'Four', url: 'https://n.example/4' },
    ]);
    expect(buttons).toHaveLength(3);
    expect(buttons[0]!.text).toBe('A very long page title that k…');
    expect(buttons[0]!.text.length).toBeLessThanOrEqual(30);
  });
});

describe('sources with two workspaces', () => {
  const hitsOf = (...items: [string, string, string][]): string =>
    JSON.stringify({ results: items.map(([title, url, workspace]) => ({ id: title, workspace, title, url, excerpt: 'e' })) });

  it('shows the country before the title when both workspaces are configured', () => {
    const sources = new SourceCollector(true);
    sources.note('search_knowledge', hitsOf(['Hall rules', 'https://n.example/1', 'DE'], ['Visa guide', 'https://n.example/2', 'UK']));
    expect(sourceButtons(sources.sources())).toEqual([
      { text: 'DE · Hall rules', url: 'https://n.example/1' },
      { text: 'UK · Visa guide', url: 'https://n.example/2' },
    ]);
  });

  it('leaves the label without a country with one workspace, even though the hits carry a label', () => {
    const sources = new SourceCollector(false);
    sources.note('search_knowledge', hitsOf(['Hall rules', 'https://n.example/1', 'DE']));
    expect(sourceButtons(sources.sources())).toEqual([{ text: 'Hall rules', url: 'https://n.example/1' }]);
  });

  it('labels an opened page and drops an unsafe source', () => {
    const sources = new SourceCollector(true);
    sources.note('get_knowledge_page', JSON.stringify({ workspace: 'UK', title: 'A <b>', url: 'https://n.example/a', text: 't', truncated: false }), { id: 'p1' });
    sources.note('get_knowledge_page', JSON.stringify({ workspace: 'UK', title: 'Bad', url: 'javascript:alert(1)', text: 't', truncated: false }));
    expect(sourceButtons(sources.sources())).toEqual([{ text: 'UK · A <b>', url: 'https://n.example/a' }]);
  });
});

describe('the old faces', () => {
  it.each([
    ['at the start of a line', 'Ready.\n\u{1F474} Done.', 'Ready.\nDone.'],
    ['before punctuation', 'Done \u{1F475}.', 'Done.'],
    ['inside bold', 'Done **\u{1F9D3}** now.', 'Done now.'],
    ['at the end of bold text', '**Done \u{1F473}**', '**Done**'],
    ['repeated', 'A \u{1F474}\u{1F475} \u{1F474} b', 'A b'],
    ['with a skin tone', 'Hi \u{1F474}\u{1F3FD} there', 'Hi there'],
    ['with joined parts', 'Hi \u{1F473}\u{1F3FE}\u200D\u2640\uFE0F there', 'Hi there'],
    ['but keeps the detective and ordinary double spaces', 'Rais \u{1F575}\uFE0F on  it.', 'Rais \u{1F575}\uFE0F on  it.'],
  ])('are taken out %s', (_, answer, shown) => {
    expect(withoutOldFaces(answer)).toBe(shown);
  });
});
