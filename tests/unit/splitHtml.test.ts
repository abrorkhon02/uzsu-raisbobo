import { describe, expect, it } from 'vitest';
import { expandableQuote } from '../../src/format/html';
import { splitHtml } from '../../src/format/split';

describe('splitHtml with an expandable quote', () => {
  const balanced = (html: string): boolean => {
    let depth = 0;
    for (const tag of html.match(/<\/?blockquote(?: expandable)?>/g) ?? []) {
      depth += tag.startsWith('</') ? -1 : 1;
      if (depth < 0 || depth > 1) return false;
    }
    return depth === 0;
  };

  it('closes the quote at the end of a part and reopens it, expandable, at the start of the next', () => {
    const rows = Array.from({ length: 12 }, (_, i) => `row ${i} ${'x'.repeat(30)}`).join('\n');
    const parts = splitHtml(`Head\n\n${expandableQuote(rows)}`, 150);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts[0]!.startsWith('Head')).toBe(true);
    for (const part of parts) {
      expect(balanced(part)).toBe(true);
      expect(part.replace(/<[^>]*>/g, '').length).toBeLessThanOrEqual(150);
    }
    for (const part of parts.slice(1)) expect(part.startsWith('<blockquote expandable>')).toBe(true);
    expect(parts.join('').replace(/<[^>]*>/g, '')).toContain('row 11');
  });

  it('flattens a quote nested in the details', () => {
    expect(expandableQuote('a <blockquote>b</blockquote> c')).toBe('<blockquote expandable>a b c</blockquote>');
  });
});
