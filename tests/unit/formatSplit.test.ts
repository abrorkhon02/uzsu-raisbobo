import { describe, expect, it } from 'vitest';
import { splitHtml } from '../../src/format/split';
import { visibleLength } from '../../src/text';
import { htmlProblem } from '../helpers/telegram';

describe('splitHtml', () => {
  it('returns short text as one part', () => {
    expect(splitHtml('<b>hi</b>')).toEqual(['<b>hi</b>']);
  });

  it('cuts at a paragraph break first and drops the break', () => {
    const a = 'a'.repeat(60);
    const b = 'b'.repeat(30);
    expect(splitHtml(`${a}\n\n${b} ${b}\n${b}`, 100)).toEqual([a, `${b} ${b}\n${b}`]);
  });

  it('falls back to a line break, then a space', () => {
    const a = 'a'.repeat(60);
    expect(splitHtml(`${a}\n${'b'.repeat(60)}`, 100)).toEqual([a, 'b'.repeat(60)]);
    expect(splitHtml(`${a} ${'b'.repeat(60)}`, 100)).toEqual([a, 'b'.repeat(60)]);
  });

  it('closes open tags at the end of a part and reopens them in the next', () => {
    const words = Array.from({ length: 12 }, () => 'word').join(' ');
    const parts = splitHtml(`<b>${words} <i>${words}</i></b>`, 40);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(htmlProblem(part)).toBeNull();
      expect(visibleLength(part)).toBeLessThanOrEqual(40);
      expect(part.startsWith('<b>')).toBe(true);
    }
    expect(parts.some((part) => part.includes('<i>') && part.endsWith('</i></b>'))).toBe(true);
    expect(parts.map((part) => part.replace(/<[^>]*>/g, '')).join(' ')).toBe(`${words} ${words}`);
  });

  it('keeps a link whole and reopens it with its address', () => {
    const parts = splitHtml(`<a href="https://a.example/?x=1&amp;y=2">${'word '.repeat(30).trim()}</a>`, 50);
    for (const part of parts) {
      expect(htmlProblem(part)).toBeNull();
      expect(part.startsWith('<a href="https://a.example/?x=1&amp;y=2">')).toBe(true);
    }
  });

  it('cuts before a label, not between it and the address written out after it', () => {
    const link = '<a href="https://a.example/x">the offer</a> (<a href="https://a.example/x">https://a.example/x</a>)';

    expect(splitHtml(`${'a'.repeat(80)} ${link} end`, 100)).toEqual(['a'.repeat(80), `${link} end`]);
    expect(splitHtml(`${'a'.repeat(80)}${link} end`, 100)).toEqual(['a'.repeat(80), `${link} end`]);
  });

  it('cuts before the bracket a link stands in, unless the part would be empty', () => {
    const link = (label: string): string => `<a href="https://a.example/x">${label}</a>`;

    expect(splitHtml(`${'a'.repeat(80)}(${link('b'.repeat(50))})`, 100)).toEqual(['a'.repeat(80), `(${link('b'.repeat(50))})`]);
    expect(splitHtml(`(${link('b'.repeat(100))})`, 100)).toEqual([`(${link('b'.repeat(99))}`, `${link('b')})`]);
  });

  it('never cuts inside an entity or a tag, with no break to prefer', () => {
    const html = '&amp;'.repeat(50);
    const parts = splitHtml(html, 20);
    expect(parts.map(visibleLength)).toEqual([20, 20, 10]);
    for (const part of parts) expect(part).toMatch(/^(?:&amp;)+$/);
  });

  it('does not split a surrogate pair', () => {
    const parts = splitHtml('😀'.repeat(30), 25);
    for (const part of parts) expect(part).toMatch(/^(?:😀)+$/);
  });

  it('holds the 4096 limit on a long answer', () => {
    const html = Array.from({ length: 300 }, (_, i) => `<b>Item ${i}</b> ${'text '.repeat(10).trim()} &amp; more`).join('\n');
    const parts = splitHtml(html);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(visibleLength(part)).toBeLessThanOrEqual(4096);
      expect(htmlProblem(part)).toBeNull();
    }
  });
});
