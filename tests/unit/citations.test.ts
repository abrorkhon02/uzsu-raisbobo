import { describe, expect, it } from 'vitest';
import { Citations, movedMarks, placedMarks } from '../../src/format/citations';
import { filterMarkdownLinks, type LinkPolicy } from '../../src/format/links';
import { listedSources, parseStoredSources, shownSources, storedSources } from '../../src/format/sources';

// The marks of a model answer: which are read, what is left of the text, and where they stand after the text changed.

const A = 'https://uzsu.notion.site/a';
const B = 'https://uzsu.notion.site/b';

/** A turn in which a search gave two pages, s1 and s2. */
function turn(): Citations {
  const citations = new Citations();
  citations.withIds('search_knowledge', JSON.stringify({ results: [{ id: 'a', title: 'A', url: A }, { id: 'b', title: 'B', url: B }] }));
  return citations;
}

describe('the ids of a turn', () => {
  it('stay the same when a page comes again', () => {
    const page = turn().withIds('get_knowledge_page', JSON.stringify({ title: 'B', url: B, text: 'Body' }));
    expect(JSON.parse(page)).toEqual({ cite: 's2', title: 'B', url: B, text: 'Body' });
  });

  it('are not given to the result of another tool', () => {
    expect(new Citations().withIds('search_issues', `{"results":[{"title":"A","url":"${A}"}]}`)).toBe(`{"results":[{"title":"A","url":"${A}"}]}`);
  });
});

describe('reading the marks', () => {
  it.each([
    ['before the full stop', 'Book it [[s1]]. Then go.', 'Book it. Then go.', [{ at: 7, url: A }]],
    ['after the full stop', 'Book it. [[s1]] Then go.', 'Book it. Then go.', [{ at: 8, url: A }]],
    ['two behind one sentence', 'Book it [[s2]][[s1]].', 'Book it.', [{ at: 7, url: B }, { at: 7, url: A }]],
    ['two with a comma between', 'Book it [[s1]], [[s2]].', 'Book it.', [{ at: 7, url: A }, { at: 7, url: B }]],
    ['with a word before the id', 'Book it [[cite:s1]].', 'Book it.', [{ at: 7, url: A }]],
    ['two in one pair of brackets', 'Book it [[s1, s2]].', 'Book it.', [{ at: 7, url: A }, { at: 7, url: B }]],
    ['on a line of its own', 'Book it.\n\n[[s1]]\n\nThen go.', 'Book it.\n\nThen go.', [{ at: 8, url: A }]],
    ['before the next word', 'Book it [[s1]] then go.', 'Book it then go.', [{ at: 7, url: A }]],
    ['written against the next word', 'Book it [[s1]]then go.', 'Book it then go.', [{ at: 7, url: A }]],
    ['after an emoji, counted in UTF-16 units', '👍 Go [[s1]].', '👍 Go.', [{ at: 5, url: A }]],
    ['between two links', '[a](https://a.de) [[s1]][b](https://b.de)', '[a](https://a.de) [b](https://b.de)', [{ at: 17, url: A }]],
    ['before a link in brackets', '[a](https://a.de) [[s1]]([b](https://b.de))', '[a](https://a.de) ([b](https://b.de))', [{ at: 17, url: A }]],
    ['before a long row of marks, read at once', 'Book it [[s1]]************************************', 'Book it************************************', [{ at: 7, url: A }]],
    ['before a link in emphasis', '[a](https://a.de) [[s1]]**[b](https://b.de)**', '[a](https://a.de) **[b](https://b.de)**', [{ at: 17, url: A }]],
    ['that is the whole list behind a label, which goes with it', 'Book it.\n\n**Sources:** (s1)', 'Book it.', []],
    ['in brackets behind a label, which goes with it', 'Book it.\nSources: ([[s1]])', 'Book it.', []],
  ])('keeps the place of a mark %s', (_, answer, text, marks) => {
    expect(turn().read(answer)).toEqual({ text, marks });
  });

  it.each([
    ['an unknown id', 'Book it [[s9]].'],
    ['a bracket missing', 'Book it [[s1].'],
    ['no closing bracket', 'Book it [[s1.'],
    ['single brackets', 'Book it [s1].'],
    ['other brackets', 'Book it 【s1】.'],
    ['a page id', 'Book it [[01234567-89ab-cdef-0123-456789abcdef]].'],
    ['a forged citation of the web search', 'Book it \uFDD00\uFDD1.'],
  ])('takes off a mark with %s and gives it no place', (_, answer) => {
    const citations = turn();
    const written = citations.blockText({ type: 'text', text: answer, citations: null });
    expect(citations.read(written)).toEqual({ text: answer.includes('\uFDD0') ? 'Book it 0.' : 'Book it.', marks: [] });
  });

  // `at` is the place of the numbers: only ids in double brackets make one.
  it.each([
    ['[[s1]]', [A]],
    ['[[^s1]]', [A]],
    ['[[s1|Room]]', [A]],
    ['[[s1]][[s2]]', [A, B]],
    ['[[s1 s2]]', [A, B]],
    ['[[s1 and s2]]', [A, B]],
    ['[[s1, s9]]', [A]],
    ['[[[s1]]]', [A]],
    ['[s1]', []],
    ['[s1][s2]', []],
    ['[s1, s2]', []],
    ['(s1)', []],
  ])('leaves nothing of %s', (mark, urls) => {
    expect(turn().read(`Book it ${mark}. Then go.`)).toEqual({ text: 'Book it. Then go.', marks: urls.map((url) => ({ at: 7, url })) });
  });

  it.each(['Rooms [s1] and [s2] are closed (s1).', 'Exits [s1, s2].'])('leaves single brackets as they are when the turn gave no source: %s', (answer) => {
    expect(new Citations().read(answer)).toEqual({ text: answer, marks: [] });
  });

  it('leaves single brackets with an id the turn did not give among them', () => {
    expect(turn().read('Take exit [s1, s9] or (s9).')).toEqual({ text: 'Take exit [s1, s9] or (s9).', marks: [] });
  });

  it('keeps a call and an index written right behind a word, a number or an underscore', () => {
    const written = 'Use strcmp(s1, s2) and rows[s1], not 3(s2) or row_[s1].';
    expect(turn().read(written)).toEqual({ text: written, marks: [] });
  });

  it('takes double brackets written right behind a word', () => {
    expect(turn().read('Book it[[s1]].')).toEqual({ text: 'Book it.', marks: [{ at: 7, url: A }] });
  });

  it('takes from code only double brackets with an id of the turn', () => {
    expect(turn().read('Run `go [[s1]]` or `df[[s9]]`.')).toEqual({ text: 'Run `go` or `df[[s9]]`.', marks: [{ at: 7, url: A }] });
  });

  // Read from every bracket to the end, these characters would take far longer than the time a test has.
  it('reads 200,000 characters of nothing but opening brackets in one go', () => {
    const answer = '[['.repeat(100_000);
    expect(turn().read(answer).text === answer).toBe(true);
  });

  it('gives a mark at the start of a line no place', () => {
    expect(turn().read('Go.\n[[s1]] Book it.')).toEqual({ text: 'Go.\nBook it.', marks: [] });
  });

  it.each(['The rule says "[1]" and [2].', 'Take the [S1](https://s-bahn.example) or [S1].', 'A matrix [[1]].', 'Use `[s1]` here.', 'Use `if [[s1` here.'])('leaves other brackets as they are: %s', (answer) => {
    expect(turn().read(answer)).toEqual({ text: answer, marks: [] });
  });
});

describe('the place of a citation of the web search', () => {
  const cited = (text: string) => ({ type: 'text' as const, text, citations: [{ type: 'web_search_result_location' as const, url: 'https://yr.example/', title: 'W', cited_text: 'c', encrypted_index: 'x' }] });

  it.each([
    ['a reaction line', 'It rains.\n---react:👍---', 'It rains.\n---react:👍---'],
    ['a reaction line and a sources line', 'It rains.\n---react:👍---\n---sources: none---', 'It rains.\n---react:👍---\n---sources: none---'],
    ['a sources line and a reaction line', 'It rains.\n---sources: none---\n---react:👍---', 'It rains.\n---sources: none---\n---react:👍---'],
  ])('is before %s that ends the block', (_, written, left) => {
    const citations = new Citations();
    expect(citations.read(citations.blockText(cited(written)))).toEqual({ text: left, marks: [{ at: 9, url: 'https://yr.example/' }] });
  });

  it('stays at the end of a block whose last reaction line is code', () => {
    const citations = new Citations();
    const written = 'Run:\n```\n---react:👍---';
    expect(citations.read(citations.blockText(cited(written)))).toEqual({ text: written, marks: [{ at: written.length, url: 'https://yr.example/' }] });
  });

  /** CPU time of a run in milliseconds, which a busy machine does not stretch as it does the clock. */
  const spentOn = (run: () => void): number => {
    const from = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(from);
    return (user + system) / 1000;
  };

  it('is found before 100,000 characters of reaction lines in well under a second', () => {
    const citations = new Citations();
    const written = `It rains.\n${'---react:👍---\n'.repeat(7_000)}`;
    let block = '';
    expect(spentOn(() => (block = citations.blockText(cited(written))))).toBeLessThan(200);
    expect(citations.read(block).marks).toEqual([{ at: 9, url: 'https://yr.example/' }]);
  });
});

describe('a text the model writes for a tool', () => {
  it('has no mark, however deep it stands in the input, and keeps everything else', () => {
    expect(turn().withoutMarks({ title: 'Book it [[s1]].', due: 5, me: true, team: null, blocks: [{ text: 'Go [[s2]][[s1]] now' }, 'Pay (s1)', 'Row [1]'] })).toEqual({
      title: 'Book it.',
      due: 5,
      me: true,
      team: null,
      blocks: [{ text: 'Go now' }, 'Pay (s1)', 'Row [1]'],
    });
  });

  it('keeps its own brackets word for word when the turn gave no source', () => {
    const input = { title: 'Rooms [s1] and [s2] are closed', text: 'Seat map [[S2]], x <- df[[s1]]' };
    expect(new Citations().withoutMarks(input)).toEqual(input);
  });

  it('keeps brackets with an id the turn did not give', () => {
    expect(turn().withoutMarks('Seat map [[s9]] [[s1]]')).toBe('Seat map [[s9]]');
  });

  it('keeps single and round brackets around ids of the turn', () => {
    const written = 'Fix strcmp(s1, s2) and rooms [s1] and [s2] (s1).';
    expect(turn().withoutMarks(written)).toBe(written);
  });

  it('keeps double brackets that hold more than ids', () => {
    const written = 'Gate [[Halle S1 Gleis 2]], seat [[s1|Room]], train [[S1 to s2 late]].';
    expect(turn().withoutMarks(written)).toBe(written);
  });

  it('keeps a list in double brackets with an id the turn did not give among them', () => {
    expect(turn().withoutMarks('Seat map [[s1, s9]].')).toBe('Seat map [[s1, s9]].');
  });

  it('has no list of ids of the turn in double brackets', () => {
    expect(turn().withoutMarks('Seat map [[s1, s2]].')).toBe('Seat map.');
  });

  it('has no page id of the turn in double brackets, and keeps any other', () => {
    const citations = new Citations();
    citations.withIds('search_knowledge', JSON.stringify({ results: [{ id: '01234567-89ab-cdef-0123-456789abcdef', title: 'A', url: A }] }));
    expect(citations.withoutMarks('Book it [[01234567-89ab-cdef-0123-456789abcdef]], [[11234567-89ab-cdef-0123-456789abcdef]].')).toBe('Book it, [[11234567-89ab-cdef-0123-456789abcdef]].');
  });
});

const policy: LinkPolicy = { telegram: { chatIds: new Set(), usernames: new Set() }, asker: '', open: true } as unknown as LinkPolicy;
const placed = (text: string, ...marks: number[]): readonly number[] => placedMarks([{ marks }], text, policy, 'exec')[0]!.marks ?? [];

describe('the place of a mark in the text that is shown', () => {
  it('is behind a link the rule wrote from a bare address before it', () => {
    // Shown as "See [x.example](https://x.example/a) now."
    expect(placed('See https://x.example/a now.', 23)).toEqual([36]);
    expect(placed('See https://x.example/a now.', 27)).toEqual([40]);
  });

  it.each([
    ['a word', 'Booking', 4],
    ['a number, before its point', 'It costs 3.50 euros', 10],
    ['a number, behind its point', 'It costs 3.50 euros', 11],
    ['the label of a link', 'See [the form](https://x.example/a).', 8],
    ['the address of a link', 'See [the form](https://x.example/a).', 25],
    ['inline code', 'Run `npm test` now', 8],
    ['a code block', 'Run:\n```\nnpm test\n```\nDone', 13],
    ['the closing fence of a code block', 'Run:\n```\nnpm test\n```\nDone', 21],
    ['the last line of a code block that is never closed', 'Run:\n```\nnpm test', 17],
    ['the end of a table row', '| a | b |\n| - | - |\n| 1 | 2 |', 29],
    ['a list marker', '- Book it', 1],
  ])('is dropped inside %s', (_, text, at) => {
    expect(placed(text, at)).toEqual([]);
  });

  it('is kept behind inline code', () => {
    expect(placed('Run `npm test` now', 14)).toEqual([14]);
  });

  it('is kept for the marks around one that is dropped', () => {
    // Shown as "Go to [x.example](https://x.example/a) now. Then pay."
    expect(placed('Go to https://x.example/a now. Then pay.', 5, 15, 29, 39)).toEqual([5, 42, 52]);
    // The place at the start of the second line is dropped, and the same words stand before it and behind it.
    expect(placed('Go.\nGo.\nGo.', 4, 6)).toEqual([6]);
  });

  it('is kept behind links that touch, which the rule parts with a space', () => {
    // Shown as "See [a](https://x.example/a) [b](https://y.example/b) now."
    expect(placed('See [a](https://x.example/a)[b](https://y.example/b) now.', 28, 56)).toEqual([28, 57]);
  });

  it('puts the sources in the order of their first marks, those without one last', () => {
    expect(placedMarks([{ id: 'a' }, { id: 'b', marks: [16] }, { id: 'c' }, { id: 'd', marks: [7, 16] }], 'Book it. Then go.', policy, 'exec')).toEqual([{ id: 'd', marks: [7, 16] }, { id: 'b', marks: [16] }, { id: 'a' }, { id: 'c' }]);
  });

  // Before, every mark cost a run over the text in front of it, 25 to 50 runs in all.
  it.each([
    ['sentences with addresses', 'See https://x.example/a or z.example at noon.\n'],
    ['opening brackets', '[['],
  ])('costs less than 8 runs of the link rule for 40 marks in 20,000 characters: %s', (_, unit) => {
    const text = unit.repeat(20_000 / unit.length + 1).slice(0, 20_000);
    const marks = Array.from({ length: 40 }, (_, i) => (i + 1) * 500);
    // CPU time, and the two in turns: on a busy machine the clock on the wall charges the longer run for every wait.
    const spent = (run: () => unknown): number => {
      const from = process.cpuUsage();
      run();
      const { user, system } = process.cpuUsage(from);
      return user + system;
    };
    const turns = Array.from({ length: 8 }, () => ({ marked: spent(() => placed(text, ...marks)), once: spent(() => filterMarkdownLinks(text, policy)) }));
    expect(Math.min(...turns.map(({ marked }) => marked)) / Math.min(...turns.map(({ once }) => once))).toBeLessThan(8);
  });

  it('moves over the details marker', () => {
    const details = 'More words here. '.repeat(30).trim();
    // The marker line and its breaks (15) become one blank line (2).
    expect(placed(`Book it.\n---details---\n${details}`, 8, 23 + 16)).toEqual([8, 10 + 16]);
  });

  it('moves with text put before it, and goes when its words are not there', () => {
    expect(movedMarks([{ marks: [7] }], 'Book it.', 'Note.\nBook it.\n---details---\n')).toEqual([{ marks: [13] }]);
    expect(movedMarks([{ marks: [7] }], 'Book it.', 'Not done: the card.')).toEqual([{}]);
  });
});

describe('the numbers of stored marks', () => {
  const stored = [
    { title: 'A', url: 'https://a.example/', marks: [30] },
    { title: 'B', url: 'https://b.example/' },
    { title: 'C', url: 'https://c.example/', marks: [8, 30, 31] },
  ];

  it('follow the first mark of each source, then come those without one, and none stands past the text', () => {
    expect(shownSources(stored, { tier: 'exec', memberPage: undefined }, 'x'.repeat(30), 'marks')).toEqual({
      sources: [{ title: 'C', url: 'https://c.example/' }, { title: 'A', url: 'https://a.example/' }, { title: 'B', url: 'https://b.example/' }],
      marks: [{ at: 8, n: 1 }, { at: 30, n: 1 }, { at: 30, n: 2 }],
    });
  });

  it('count at most eight sources, and no mark of a ninth', () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ title: `T${i + 1}`, url: `https://t${i + 1}.example/`, marks: [i + 1] }));
    const { sources, marks } = shownSources(nine, { tier: 'exec', memberPage: undefined }, 'x'.repeat(30), 'marks');
    expect(sources!.map(({ url }) => url)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `https://t${n}.example/`));
    expect(marks).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ at: n, n })));
  });

  it('name in Telegram the first three the reader may see', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ title: id, url: `https://uzsu.notion.site/${id}`, pageId: id }));
    const memberPage = (id: string) => (id === 'b' ? null : { title: id, url: `https://uzsu.notion.site/${id}` });
    expect(listedSources(five, { tier: 'member', memberPage }, 'Book it.').map(({ title }) => title)).toEqual(['a', 'c', 'd']);
  });
});

describe('marks in the stored row', () => {
  const answer = [{ title: 'A', url: A, pageId: 'a', marks: [7, 40] }, { title: 'B', url: B, pageId: 'b' }];

  it('come back as they were stored, those of the row and those of the page', () => {
    expect(parseStoredSources(JSON.parse(JSON.stringify(storedSources(answer, { row: 'Book it.', page: true }))))).toEqual([
      { title: 'A', url: A, pageId: 'a', marks: [7], pageMarks: [7, 40] },
      { title: 'B', url: B, pageId: 'b' },
    ]);
  });

  it.each([['no list', '7'], ['a place that is no number', [7, '9']], ['a place before the text', [-1]], ['half a place', [1.5]]])('are left out when they are %s, and their source stays', (_, marks) => {
    expect(parseStoredSources([{ title: 'A', url: A, pageId: 'a', marks, pageMarks: marks }])).toEqual([{ title: 'A', url: A, pageId: 'a' }]);
  });
});
