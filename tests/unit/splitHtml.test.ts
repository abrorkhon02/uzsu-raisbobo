import { describe, expect, it } from 'vitest';
import { expandableQuote } from '../../src/format/html';
import { splitHtml } from '../../src/format/split';
import { htmlProblem } from '../helpers/telegram';

const visible = (html: string): string => html.replace(/<[^>]*>/g, '');

describe('splitHtml with an expandable quote', () => {
  it('closes the quote at the end of a part and reopens it, expandable, at the start of the next', () => {
    const rows = Array.from({ length: 6 }, (_, i) => `row ${i} ${'x'.repeat(30)}`).join('\n');
    const parts = splitHtml(`Head\n\n${expandableQuote(rows)}`, 100);
    expect(parts).toEqual([
      `Head\n\n<blockquote expandable>row 0 ${'x'.repeat(30)}\nrow 1 ${'x'.repeat(30)}</blockquote>`,
      `<blockquote expandable>row 2 ${'x'.repeat(30)}\nrow 3 ${'x'.repeat(30)}</blockquote>`,
      `<blockquote expandable>row 4 ${'x'.repeat(30)}\nrow 5 ${'x'.repeat(30)}</blockquote>`,
    ]);
    for (const part of parts) expect(htmlProblem(part)).toBeNull();
  });

  it('reopens bold and links inside the quote after a cut', () => {
    const body = `<b>${'bold words '.repeat(12)}</b>\n<a href="https://e.example/x">${'link words '.repeat(12)}</a>`;
    const parts = splitHtml(expandableQuote(body), 120);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(htmlProblem(part)).toBeNull();
      expect(visible(part).length).toBeLessThanOrEqual(120);
      expect(part.startsWith('<blockquote expandable>')).toBe(true);
    }
    expect(parts[1]!.startsWith('<blockquote expandable><b>')).toBe(true);
    expect(parts.at(-1)!).toContain('<a href="https://e.example/x">');
  });

  it('never leaves an empty tag pair when a tag opens exactly at the limit', () => {
    const word = 'x'.repeat(10);
    const parts = splitHtml(`${word}<b>${word}</b>`, 10);
    expect(parts).toEqual([word, `<b>${word}</b>`]);
    const quoted = splitHtml(`${word}<blockquote expandable>${word}</blockquote>`, 10);
    expect(quoted).toEqual([word, `<blockquote expandable>${word}</blockquote>`]);
    const linked = splitHtml(`${word}<a href="https://e.example">${word}</a>`, 10);
    expect(linked).toEqual([word, `<a href="https://e.example">${word}</a>`]);
    for (const part of [...parts, ...quoted, ...linked]) expect(htmlProblem(part)).toBeNull();
  });

  it('flattens a quote nested in the details', () => {
    expect(expandableQuote('a <blockquote>b</blockquote> c')).toBe('<blockquote expandable>a b c</blockquote>');
  });

  it('keeps a pre inside an expandable quote', () => {
    expect(expandableQuote('<pre>  a | b</pre>')).toBe('<blockquote expandable><pre>  a | b</pre></blockquote>');
  });

  it('closes and reopens a pre cut across parts, keeping its indentation', () => {
    const rows = Array.from({ length: 8 }, (_, i) => `  ${i} ├─ ${'x'.repeat(12)}`).join('\n');
    const parts = splitHtml(`<pre>${rows}</pre>`, 40);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(htmlProblem(part)).toBeNull();
      expect(part.startsWith('<pre>') && part.endsWith('</pre>')).toBe(true);
      expect(part.replace(/<[^>]*>/g, '').length).toBeLessThanOrEqual(40);
    }
    expect(parts.map((part) => part.replace(/<\/?pre>/g, '')).join('\n')).toBe(rows);
  });

  it('closes and reopens a spoiler cut across parts, with its tags weighing nothing', () => {
    const parts = splitHtml(`<tg-spoiler>${'a'.repeat(4097)}</tg-spoiler>`);
    expect(parts.length).toBe(2);
    for (const part of parts) {
      expect(htmlProblem(part)).toBeNull();
      expect(part.startsWith('<tg-spoiler>') && part.endsWith('</tg-spoiler>')).toBe(true);
    }
  });

  it('does not start the next part with an empty line after a blank-line cut inside a pre', () => {
    const body = ['  aaaa', '  bbbb', '', '  cccc', '  dddd', '', '  eeee'].join('\n');
    const parts = splitHtml(`<pre>${body}</pre>`, 20);
    expect(parts).toEqual([
      '<pre>  aaaa\n  bbbb</pre>',
      '<pre>  cccc\n  dddd</pre>',
      '<pre>  eeee</pre>',
    ]);
    for (const part of parts) expect(htmlProblem(part)).toBeNull();
  });

  it('closes and reopens a pre inside an expandable quote after a blank-line cut, in order', () => {
    const rows = Array.from({ length: 8 }, (_, i) => `  ${i} ├─ ${'x'.repeat(14)}`);
    const parts = splitHtml(expandableQuote(`<pre>${rows.join('\n\n')}</pre>`), 60);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(htmlProblem(part)).toBeNull();
      expect(part.startsWith('<blockquote expandable><pre>')).toBe(true);
      expect(part.endsWith('</pre></blockquote>')).toBe(true);
      expect(part.startsWith('<blockquote expandable><pre>\n')).toBe(false);
      expect(part.replace(/<[^>]*>/g, '').length).toBeLessThanOrEqual(60);
    }
    const all = parts.map((part) => part.replace(/<[^>]*>/g, '')).join('\n');
    for (const row of rows) expect(all).toContain(row);
  });
});

