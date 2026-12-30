import { describe, expect, it } from 'vitest';
import { answerText, quoteAt } from '../../site/chat/assets/quote.js';
import { holdsQuote, pageHoldsQuote } from '../../src/format/quotedWords';

describe('a quote of an answer', () => {
  it.each([
    ['bold text and a link', 'Ask **Nilufar** at [the desk](https://example.org/a_(b)) today.', 'Nilufar at the desk today'],
    ['cells of a table', '| Day | Hours |\n|---|---|\n| Mon | 10:30 to 12 |\n| Tue | 9 |', 'Mon 10:30 to 12 Tue 9'],
    ['items of a nested list', '- Boats\n  1. Red\n  2. Blue\n- Kites', 'Red Blue Kites'],
    ['code with marks in it', '```\nrate = 2 ** 3 | 1_000\n```', 'rate = 2 ** 3 | 1_000'],
    ['a figure partly in bold', 'Up **1**0 points', 'Up 10 points'],
    ['a title that lost its colon', '**Opening hours:**\n\nFrom noon', 'Opening hours From noon'],
    ['a title right under a list', '- Food is open\n**Next steps:**\n\nNilufar calls the caterer.', 'Next steps Nilufar calls'],
    ['a quoted list, without its signs', 'They wrote:\n> **Bring:**\n> - chairs\n> - a **ladder**', 'wrote: Bring chairs a ladder'],
    ['a title with a symbol', '## ✨ Boats 2 #3\n\nRed', '✨ Boats 2 #3'],
    ['a sign indented by four spaces, which is shown', '    > hello', '> hello'],
    ['a sign behind a tab, which is shown', '\t> hello', '> hello'],
    ['a sign far inside a quote, which is shown', '>     > hello', '> hello'],
  ])('is held for %s', (_name, markdown, quote) => {
    expect(holdsQuote(markdown, quote)).toBe(true);
  });

  it.each([
    ['a time without its colon', 'Opens at 10:30.', '1030'],
    ['a time the answer writes as one number', 'Room 1030.', '10:30'],
    ['two numbers as one', 'Rooms 10 30.', '1030'],
    ['one number as two', 'Room 1030.', '10 30'],
    ['two items of a list as one number', '- 10\n- 30', '1030'],
    ['two cells as one number', '| 10 | 30 |\n|---|---|\n| 1 | 2 |', '1030'],
    ['a decimal without its point', 'It costs 10.50.', '1050'],
    ['a figure without its shown underscore', 'It is `1_000`.', '1000'],
    ['the address of a link', '[the desk](https://example.org/hidden)', 'hidden'],
    ['nothing but marks', 'Ask **Nilufar**.', '**'],
    ['other words', 'Ask Nilufar.', 'Ask Otabek'],
  ])('is not held for %s', (_name, markdown, quote) => {
    expect(holdsQuote(markdown, quote)).toBe(false);
  });

  it.each([
    ['paragraphs', 'Ask **Nilufar** _now_ or *later*,\nat 10:30 ~ 11.\n\nCall `x_1 * 2*3*4` or 2*3*4, 1_000 and \\*this\\* a | b.'],
    ['headings and cards', 'Lead 1\n\n# One: two ##\n3 four\n### Five:\n6\n\n**Title:**\n7 #8\n\n**Not a title:**\nfollowed'],
    ['tables', 'Before\n| A \\| b | **2** | |\n|:--|--:|---|\n| 3 | [4](https://example.org/x) | `5_6` |\n| 7 | 8\n\n9'],
    ['nested lists', '1. One\n   - 2 two\n     more 3\n   - *four* 4\n\n2. Five\n10) Six\n- [ ] seven'],
    ['lines under an item', '- One\n  **Two:**\n\n- Three\n  | 4 | 5 |\n  ---\n**Six:**\n7 eight'],
    ['links', 'See https://example.org/a_b_c (1), [**2** `3`](https://example.org/a_(b)), [x](mailto:a), [[4]](https://example.org) [](https://example.org/z).'],
    ['code', 'Run:\n```sh\n# 1 | 2 **3**\n- 4_5\n```js\n\n```\n6 after'],
    ['emoji and rules', '\u{1F469}‍\u{1F4BB} one 1️⃣ 2\n\n---\n\n## ⚠️ Mind: this\n\n> \u{1F1FA}\u{1F1FF} three'],
    ['sources', 'Lead\n\n## Sources\n\n- [Boat list](https://example.org/boats)\n- Kite [list 2](https://example.org/kites) 3'],
  ])('of any part of the page’s text is held for %s', (_name, markdown) => {
    const text = answerText(markdown);
    const refused: string[] = [];
    for (let start = 0; start < text.length; start += 1) {
      for (let end = start + 1; end <= text.length; end += 1) {
        const quote = quoteAt(text, { start, end });
        if (/[^\s\\`*_]/.test(quote) && !holdsQuote(markdown, quote)) refused.push(quote);
      }
    }
    expect(text.length).toBeGreaterThan(20);
    expect(refused.slice(0, 3)).toEqual([]);
  });

  it.each([
    ['list, title, table, heading', 'LBTH'],
    ['list, title, heading, table', 'LBHT'],
    ['list, table, title, heading', 'LTBH'],
    ['list, heading, title, table', 'LHBT'],
    ['title, list, table, heading', 'BLTH'],
    ['title, table, list, heading', 'BTLH'],
    ['table, list, title, heading', 'TLBH'],
    ['table, heading, list, title', 'THLB'],
    ['heading, list, title, table', 'HLBT'],
    ['heading, title, table, list', 'HBTL'],
  ])('to the end from any place of the page’s text is held for %s with no blank line between', (_name, order) => {
    const parts: Record<string, string> = { L: '- Food is open\n- Hall 2', B: '**Next steps:**', T: '| Day | Hall |\n|---|---|\n| Mon | 3 |', H: '## Who: calls' };
    const markdown = [...order].map((part) => parts[part]).join('\n');
    const text = answerText(markdown);
    const refused = Array.from({ length: text.length }, (_, start) => quoteAt(text, { start, end: text.length })).filter((quote) => quote !== '' && !holdsQuote(markdown, quote));

    expect(text).toContain('Next steps');
    expect(text).not.toContain('Next steps:');
    expect(refused).toEqual([]);
  });

  it('is found around a very long run of spaces without going back and forth over it', () => {
    const spaces = ' '.repeat(60_000);
    // Processor time, which waiting for other programs does not add to: a few milliseconds, or over ten seconds going back and forth.
    const before = process.cpuUsage();

    expect(holdsQuote(`# Hall${spaces}B is booked\n\n**Nilufar${spaces}at night`, 'Hall B is booked **Nilufar at night')).toBe(true);
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1_000_000).toBeLessThan(3);
  });
});

describe('a quote of a Notion page', () => {
  const PAGE = 'Boats\n[x] Paint the *red* one\nDay | Hours\nMon | 10:30\n30 | 40\nPage: Kites\nCall 1_000 people';

  it.each([
    ['over a box, a table and a sub page', 'Boats Paint the *red* one Day Hours Mon 10:30 30 40 Kites Call'],
    ['with an icon the app draws before a line', 'Boats 💡 Paint'],
    ['broken into other lines', 'the\n*red*\t one'],
  ])('is held %s', (_name, quote) => {
    expect(pageHoldsQuote(PAGE, quote)).toBe(true);
  });

  it.each([
    ['other words', 'Paint the blue one'],
    ['two cells as one number', '3040'],
    ['an icon alone', '💡'],
  ])('is not held for %s', (_name, quote) => {
    expect(pageHoldsQuote(PAGE, quote)).toBe(false);
  });
});
