import { describe, expect, it } from 'vitest';
import { capDetails, INLINE_ANSWER_CHARS, parseAnswer, SourceCollector, sourcesLine } from '../../src/format/answer';
import { DETAILS_TTL_MS, DetailsStore, MAX_DETAILS_ENTRIES, parseDetailsData } from '../../src/format/detailsStore';

describe('parseAnswer', () => {
  const LONG = 'Detail line.\n'.repeat(100).trim();

  it('returns a short marker answer whole as the summary', () => {
    expect(parseAnswer('**4 people**, 2 open.\n---details---\n**Team**\n- Odil', 'exec')).toEqual({
      summary: '**4 people**, 2 open.\n\n**Team**\n- Odil',
      details: null,
    });
    expect(parseAnswer('**4 people**, 2 open.\n---details---\n**Team**\n- Odil', 'member').details).toBeNull();
  });

  it('splits a marker answer over 1200 characters at the marker', () => {
    expect(INLINE_ANSWER_CHARS).toBe(1200);
    expect(parseAnswer(`**4 people**, 2 open.\n---details---\n${LONG}`, 'exec')).toEqual({ summary: '**4 people**, 2 open.', details: LONG });
  });

  it('takes the first marker only', () => {
    expect(parseAnswer(`s\n---details---\na\n---details---\n${LONG}`, 'exec')).toEqual({ summary: 's', details: `a\n---details---\n${LONG}` });
  });

  it('has no details when nothing follows the marker', () => {
    expect(parseAnswer('summary\n---details---\n', 'exec')).toEqual({ summary: 'summary', details: null });
  });

  it('keeps a short answer whole', () => {
    expect(parseAnswer('One.\nTwo.\nThree.', 'exec')).toEqual({ summary: 'One.\nTwo.\nThree.', details: null });
  });

  it('returns a markerless answer of four or more lines whole while it stays under 1200 characters', () => {
    expect(parseAnswer('L1\nL2\nL3\nL4\n\nSecond paragraph', 'member')).toEqual({ summary: 'L1\nL2\nL3\nL4\n\nSecond paragraph', details: null });
    expect(parseAnswer('First.\n\nSecond.\n\nThird.\n\nFourth.', 'exec')).toEqual({ summary: 'First.\n\nSecond.\n\nThird.\n\nFourth.', details: null });
  });

  it('turns a markerless answer over 1200 characters into first paragraph and details', () => {
    expect(parseAnswer(`First.\n\n${LONG}`, 'exec')).toEqual({ summary: 'First.', details: LONG });
    expect(parseAnswer(`L1\nL2\nL3\nL4\n\n${LONG}`, 'member').summary).toBe('L1\nL2\nL3');
  });

  it('treats a short line count over 600 characters as long once past 1200', () => {
    const long = 'x'.repeat(1300);
    expect(parseAnswer(`${long}\n\nmore`, 'exec')).toEqual({ summary: long, details: 'more' });
  });

  it('returns 600 to 1200 characters in one paragraph whole', () => {
    const mid = 'x'.repeat(700);
    expect(parseAnswer(`${mid}\n\nmore`, 'exec')).toEqual({ summary: `${mid}\n\nmore`, details: null });
  });

  it('caps details at 3000 characters for execs and 800 for members, at a line boundary', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')}`).join('\n');
    const exec = parseAnswer(`s\n---details---\n${lines}`, 'exec').details!;
    const member = parseAnswer(`s\n---details---\n${lines}`, 'member').details!;
    expect(exec.length).toBeLessThanOrEqual(3000);
    expect(member.length).toBeLessThanOrEqual(800);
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

  it('renders one quiet line with escaped titles', () => {
    expect(sourcesLine([])).toBe('');
    expect(
      sourcesLine([
        { title: 'Event rules', url: 'https://n.example/r?a=1&b=2' },
        { title: 'Q&A <guide>', url: 'https://n.example/g' },
      ]),
    ).toBe('📄 <a href="https://n.example/r?a=1&amp;b=2">Event rules</a> · 📄 <a href="https://n.example/g">Q&amp;A &lt;guide&gt;</a>');
  });
});

describe('sources with two workspaces', () => {
  const hitsOf = (...items: [string, string, string][]): string =>
    JSON.stringify({ results: items.map(([title, url, workspace]) => ({ id: title, workspace, title, url, excerpt: 'e' })) });

  it('shows the country before the title when both workspaces are configured', () => {
    const sources = new SourceCollector(true);
    sources.note('search_knowledge', hitsOf(['Hall rules', 'https://n.example/1', 'DE'], ['Visa guide', 'https://n.example/2', 'UK']));
    expect(sourcesLine(sources.sources())).toBe(
      '📄 DE · <a href="https://n.example/1">Hall rules</a> · 📄 UK · <a href="https://n.example/2">Visa guide</a>',
    );
  });

  it('leaves the line unchanged with one workspace, even though the hits carry a label', () => {
    const sources = new SourceCollector(false);
    sources.note('search_knowledge', hitsOf(['Hall rules', 'https://n.example/1', 'DE']));
    expect(sourcesLine(sources.sources())).toBe('📄 <a href="https://n.example/1">Hall rules</a>');
  });

  it('labels an opened page and still escapes and filters links', () => {
    const sources = new SourceCollector(true);
    sources.note('get_knowledge_page', JSON.stringify({ workspace: 'UK', title: 'A <b>', url: 'https://n.example/a', text: 't', truncated: false }));
    sources.note('get_knowledge_page', JSON.stringify({ workspace: 'UK', title: 'Bad', url: 'javascript:alert(1)', text: 't', truncated: false }));
    expect(sourcesLine(sources.sources())).toBe('📄 UK · <a href="https://n.example/a">A &lt;b&gt;</a>');
  });
});

describe('DetailsStore', () => {
  const entry = { chatId: 1, askerId: 2, tier: 'exec' as const, origin: 'answer' as const, parts: ['a'] };

  it('keeps an entry for 24 hours', () => {
    const store = new DetailsStore();
    const id = store.add(entry, 1000);
    expect(store.get(id, 1000 + DETAILS_TTL_MS)?.parts).toEqual(['a']);
    expect(store.get(id, 1001 + DETAILS_TTL_MS)).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it('drops the oldest past 500 entries', () => {
    const store = new DetailsStore();
    const first = store.add(entry, 0);
    for (let i = 0; i < MAX_DETAILS_ENTRIES; i += 1) store.add(entry, 0);
    expect(store.size).toBe(MAX_DETAILS_ENTRIES);
    expect(store.get(first, 0)).toBeUndefined();
  });

  it('evicts expired entries and parses its callback data', () => {
    const store = new DetailsStore();
    const id = store.add(entry, 0);
    expect(store.evictExpired(DETAILS_TTL_MS + 1)).toBe(1);
    expect(parseDetailsData(`dt:${id}`)).toEqual({ id, part: 0 });
    expect(parseDetailsData(`dm:${id}:2`)).toEqual({ id, part: 2 });
    expect(parseDetailsData('do:abc')).toBeNull();
    expect(parseDetailsData('dm:abcd')).toBeNull();
  });
});

describe('parseAnswer inline limit per tier', () => {
  it('keeps member details over the member cap behind the button', () => {
    const rest = `${'x'.repeat(850)}`;
    expect(parseAnswer(`Short.\n---details---\n${rest}`, 'member').details).not.toBeNull();
    expect(parseAnswer(`Short.\n---details---\n${rest}`, 'exec')).toEqual({ summary: `Short.\n\n${rest}`, details: null });
  });
});

describe('parseAnswer inline boundaries', () => {
  const answer = (total: number) => {
    const summary = 'S.';
    const rest = 'd'.repeat(total - summary.length - 2);
    return { text: `${summary}\n---details---\n${rest}`, summary, rest };
  };
  it('sends an answer of exactly 1200 characters whole', () => {
    const { text, summary, rest } = answer(1200);
    expect(parseAnswer(text, 'exec')).toEqual({ summary: `${summary}\n\n${rest}`, details: null });
  });
  it('splits an answer of 1201 characters', () => {
    const { text, summary, rest } = answer(1201);
    expect(parseAnswer(text, 'exec')).toEqual({ summary, details: rest });
  });
  it('sends member details of exactly 800 characters inline and splits 801', () => {
    const at = 'm'.repeat(800);
    const over = 'm'.repeat(801);
    expect(parseAnswer(`S.\n---details---\n${at}`, 'member')).toEqual({ summary: `S.\n\n${at}`, details: null });
    expect(parseAnswer(`S.\n---details---\n${over}`, 'member')).toEqual({ summary: 'S.', details: `${'m'.repeat(799)}…` });
  });
  it('treats details with an empty summary as the whole answer', () => {
    expect(parseAnswer('---details---\nOnly details.', 'exec')).toEqual({ summary: 'Only details.', details: null });
  });
});
