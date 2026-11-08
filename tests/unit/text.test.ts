import { describe, expect, it } from 'vitest';
import { addDays, berlinDate, berlinMonthStart, isIsoDate } from '../../src/clock';
import { splitMessage, truncate } from '../../src/text';

describe('splitMessage', () => {
  it('keeps short text whole', () => {
    expect(splitMessage('hello')).toEqual(['hello']);
  });

  it('cuts at a line break, then a space, then hard, within the limit', () => {
    expect(splitMessage('aaaa\nbbbb', 6)).toEqual(['aaaa', 'bbbb']);
    expect(splitMessage('aaaa bbbb', 6)).toEqual(['aaaa', 'bbbb']);
    expect(splitMessage('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
    for (const part of splitMessage('x'.repeat(10_000))) expect(part.length).toBeLessThanOrEqual(4096);
  });

  it('never cuts a surrogate pair', () => {
    const parts = splitMessage(`abc${'😀'.repeat(3)}`, 4);
    expect(parts.join('')).toBe(`abc${'😀'.repeat(3)}`);
    expect(parts.every((p) => !/[\uD800-\uDBFF]$/.test(p))).toBe(true);
  });
});

describe('truncate', () => {
  it('marks a cut with an ellipsis', () => {
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 4)).toBe('abc');
  });
});

describe('Berlin calendar', () => {
  it('starts the month at Berlin midnight in winter and in summer', () => {
    expect(berlinMonthStart(new Date('2026-11-08T12:00:00Z')).toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(berlinMonthStart(new Date('2026-07-15T12:00:00Z')).toISOString()).toBe('2026-06-30T22:00:00.000Z');
    expect(berlinMonthStart(new Date('2026-10-31T23:30:00Z')).toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(berlinMonthStart(new Date('2026-10-31T22:30:00Z')).toISOString()).toBe('2026-09-30T22:00:00.000Z');
  });

  it('dates and date arithmetic', () => {
    expect(berlinDate(new Date('2026-11-08T23:30:00Z'))).toBe('2026-11-09');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-1-01')).toBe(false);
  });
});
