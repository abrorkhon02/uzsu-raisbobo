import { describe, expect, it } from 'vitest';
import { parsePicks, parseStoredPicks, samePicks } from '../../src/mentions/picks';

const pages = (count: number): { kind: string; id: string }[] => Array.from({ length: count }, (_, index) => ({ kind: 'page', id: `p${index}` }));

describe('the picks of a send', () => {
  it('takes five and refuses six', () => {
    expect(parsePicks(pages(5))).toHaveLength(5);
    expect(parsePicks(pages(6))).toBeNull();
  });

  it('takes a task of a workspace whose label has an underscore', () => {
    const task = { kind: 'task', id: 'DE_IT:0b6f8c1e-3d57-4a4b-9a51-2f6d1c7e8a90' };
    expect(parsePicks([task])).toEqual([task]);
  });

  it('never takes a name or quoted words from the page', () => {
    expect(parsePicks([{ kind: 'page', id: 'x1', quote: { text: 'made up', rank: 'member' } }])).toEqual([{ kind: 'page', id: 'x1' }]);
    expect(parsePicks([{ kind: 'person', id: 'x1', name: 'Boss', second: 'Chair' }])).toEqual([{ kind: 'person', id: 'x1' }]);
  });

  it.each([
    ['an unknown kind', { kind: 'secret', id: 'x' }],
    ['a search among tasks', { kind: 'task', search: 'hall' }],
    ['an id without a kind', { id: 'x' }],
    ['an id with a line break', { kind: 'page', id: 'a\nb' }],
    ['an id of 81 characters', { kind: 'page', id: 'a'.repeat(81) }],
    ['an empty search', { search: '  ' }],
    ['a search of 101 characters', { search: 'a'.repeat(101) }],
    ['both an id and a search', { kind: 'page', id: 'x', search: 'y' }],
  ])('refuses %s', (_, pick) => {
    expect(parsePicks([pick])).toBeNull();
  });

  it('refuses the same thing twice', () => {
    expect(parsePicks([{ kind: 'page', id: 'x' }, { id: 'x', kind: 'page' }])).toBeNull();
  });

  it('takes a page and a runbook of one id for the same thing', () => {
    expect(parsePicks([{ kind: 'page', id: 'x' }, { kind: 'runbook', id: 'x' }])).toBeNull();
    expect(parsePicks([{ kind: 'team', id: 'x' }, { kind: 'runbook', id: 'x' }])).toEqual([{ kind: 'team', id: 'x' }, { kind: 'runbook', id: 'x' }]);
  });

  it('takes control characters out of a search', () => {
    expect(parsePicks([{ search: 'a\u0000b\u0007 \u202Ec' }])).toEqual([{ search: 'ab c' }]);
    expect(parsePicks([{ search: '\u0000' }])).toBeNull();
  });

  it('reads a send without the field as no picks', () => {
    expect(parsePicks(undefined)).toEqual([]);
  });

  it('are not the same with other words quoted from a page', () => {
    const quoting = (text: string) => [{ kind: 'page' as const, id: 'x', quote: { text, rank: 'member' as const } }];
    expect([samePicks(quoting('red'), quoting('red')), samePicks(quoting('red'), quoting('blue')), samePicks(quoting('red'), [{ kind: 'page', id: 'x' }])]).toEqual([true, false, false]);
  });

  it('leaves a malformed stored pick out and keeps the rest', () => {
    expect(parseStoredPicks([{ kind: 'secret', id: 'x' }, { search: 'letters' }])).toEqual([{ search: 'letters' }]);
  });
});
