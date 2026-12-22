import { describe, expect, it } from 'vitest';
import { Citations, movedMarks, placedMarks } from '../../src/format/citations';
import type { LinkPolicy } from '../../src/format/links';
import { shownSources } from '../../src/format/sources';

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
    ['two in one pair of brackets', 'Book it [[s1, s2]].', 'Book it.', [{ at: 7, url: A }, { at: 7, url: B }]],
    ['on a line of its own', 'Book it.\n\n[[s1]]\n\nThen go.', 'Book it.\n\nThen go.', [{ at: 8, url: A }]],
    ['before the next word', 'Book it [[s1]] then go.', 'Book it then go.', [{ at: 7, url: A }]],
    ['after an emoji, counted in UTF-16 units', '👍 Go [[s1]].', '👍 Go.', [{ at: 5, url: A }]],
  ])('keeps the place of a mark %s', (_, answer, text, marks) => {
    expect(turn().read(answer)).toEqual({ text, marks });
  });

  it.each([
    ['an unknown id', 'Book it [[s9]].'],
    ['a bracket missing', 'Book it [[s1].'],
    ['no closing bracket', 'Book it [[s1.'],
    ['single brackets', 'Book it [s1].'],
    ['other brackets', 'Book it 【s1】.'],
    ['a word before the id', 'Book it [[cite:s1]].'],
    ['a page id', 'Book it [[01234567-89ab-cdef-0123-456789abcdef]].'],
    ['a forged citation of the web search', 'Book it \uFDD00\uFDD1.'],
  ])('takes off a mark with %s and gives it no place', (_, answer) => {
    const citations = turn();
    const written = citations.blockText({ type: 'text', text: answer, citations: null });
    expect(citations.read(written)).toEqual({ text: answer.includes('\uFDD0') ? 'Book it 0.' : 'Book it.', marks: [] });
  });

  it('gives a mark at the start of a line no place', () => {
    expect(turn().read('Go.\n[[s1]] Book it.')).toEqual({ text: 'Go.\nBook it.', marks: [] });
  });

  it.each(['The rule says "[1]" and [2].', 'Take the [S1](https://s-bahn.example) or [S1].', 'A matrix [[1]].', 'Use `row[s1]` here.'])('leaves other brackets as they are: %s', (answer) => {
    expect(turn().read(answer)).toEqual({ text: answer, marks: [] });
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
    ['the end of a table row', '| a | b |\n| - | - |\n| 1 | 2 |', 29],
    ['a list marker', '- Book it', 1],
  ])('is dropped inside %s', (_, text, at) => {
    expect(placed(text, at)).toEqual([]);
  });

  it('is kept behind inline code', () => {
    expect(placed('Run `npm test` now', 14)).toEqual([14]);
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
      sources: [{ title: 'c.example: C', url: 'https://c.example/' }, { title: 'a.example: A', url: 'https://a.example/' }, { title: 'b.example: B', url: 'https://b.example/' }],
      marks: [{ at: 8, n: 1 }, { at: 30, n: 1 }, { at: 30, n: 2 }],
    });
  });
});
