import { describe, expect, it } from 'vitest';
import { mayDecide, type FileRanks, type PositionDecider, type PositionHolder } from '../../src/positions/rules';
import type { Place, Position, PositionCountry, PositionRank, PositionTeam } from '../../src/positions/types';

const AT = new Date('2026-12-28T10:00:00.000Z');
const DECIDER = 1;
const PERSON = 2;
const NO_FILES: FileRanks = { owner: false, exec: false, leads: [], holds: [] };
const COUNTRIES: PositionCountry[] = ['DE', 'UK', 'Global'];

const place = (country: PositionCountry, rank: PositionRank, team: PositionTeam = 'it'): Place => ({ country, rank, team: rank === 'leadership' ? null : team });
const name = ({ country, rank, team }: Place): string => [country, rank, team].filter(Boolean).join(' ');

function position(at: Place, over: Partial<Position> = {}): Position {
  const nobody = { claimedBy: null, claimedAt: null, decidedBy: null, decidedAt: AT, since: null, endedBy: null, endedAt: null, endedWhy: null, adjusts: null };
  return { ...at, ...nobody, id: name(at), userId: 0, title: null, state: 'confirmed', source: 'claim', ...over };
}
const removed = { state: 'ended', endedBy: 9, endedAt: AT, endedWhy: 'removed' } as const;
const replaced = { ...removed, endedWhy: 'replaced' } as const;

const decider = (positions: Position[], files: Partial<FileRanks> = {}): PositionDecider => ({ inExecGroupsOf: ['DE', 'UK'], userId: DECIDER, files: { ...NO_FILES, ...files }, positions });
const person = (positions: Position[] = [], files: Partial<FileRanks> = {}): PositionHolder => ({ userId: PERSON, files: { ...NO_FILES, ...files }, positions });

const DE_MEMBER = [place('DE', 'member')];

describe('who may decide a position', () => {
  const ranks: PositionRank[] = ['leadership', 'executive', 'officer', 'member'];
  const claimed = COUNTRIES.flatMap((country) => ranks.map((rank) => place(country, rank)));

  it('is the leadership of the same country, and for officers and members the executive of the same team too', () => {
    const deciders = COUNTRIES.flatMap((country) => [...ranks.map((rank) => place(country, rank)), place(country, 'executive', 'operations')]);
    const allowed = deciders.flatMap((from) => claimed.filter((to) => mayDecide(decider([position(from)]), person(), [to])).map((to) => `${name(from)} > ${name(to)}`));

    expect(allowed).toEqual([
      'DE leadership > DE executive it',
      'DE leadership > DE officer it',
      'DE leadership > DE member it',
      'DE executive it > DE officer it',
      'DE executive it > DE member it',
      'UK leadership > UK executive it',
      'UK leadership > UK officer it',
      'UK leadership > UK member it',
      'UK executive it > UK officer it',
      'UK executive it > UK member it',
    ]);
  });

  it('is the owner for every position, even about a leader', () => {
    expect(claimed.filter((to) => mayDecide(decider([], { owner: true }), person([position(place('UK', 'leadership'))]), [to]))).toHaveLength(12);
  });

  it('is never the person, the owner included', () => {
    const owner = decider([position(place('DE', 'leadership'))], { owner: true, exec: true, leads: ['DE'] });

    expect(mayDecide(owner, owner, DE_MEMBER)).toBe(false);
  });

  it.each<[PositionRank, PositionRank, boolean]>([
    ['executive', 'member', true],
    ['executive', 'officer', true],
    ['executive', 'executive', false],
    ['executive', 'leadership', false],
    ['leadership', 'executive', true],
    ['leadership', 'leadership', false],
  ])('for a DE %s about somebody who is a UK %s already: %s', (rank, already, allowed) => {
    expect(mayDecide(decider([position(place('DE', rank))]), person([position(place('UK', already))]), DE_MEMBER)).toBe(allowed);
  });

  it('counts the rank the files give the person, and no claimed or declined one', () => {
    const executive = decider([position(place('DE', 'executive'))]);
    const leader = decider([position(place('DE', 'leadership'))]);
    const open = [position(place('DE', 'leadership'), { state: 'claimed' }), position(place('UK', 'leadership'), { state: 'declined' })];

    expect(mayDecide(executive, person([], { exec: true }), DE_MEMBER)).toBe(false);
    expect(mayDecide(leader, person([], { exec: true }), DE_MEMBER)).toBe(true);
    expect(mayDecide(leader, person([], { exec: true, leads: ['Global'] }), DE_MEMBER)).toBe(false);
    expect(mayDecide(leader, person([], { owner: true }), DE_MEMBER)).toBe(false);
    expect(mayDecide(executive, person(open), DE_MEMBER)).toBe(true);
  });

  it('needs the right to every place of the decision', () => {
    const executive = decider([position(place('DE', 'executive'))]);

    expect(mayDecide(executive, person(), [place('DE', 'member'), place('DE', 'officer')])).toBe(true);
    expect(mayDecide(executive, person(), [place('DE', 'member'), place('DE', 'member', 'operations')])).toBe(false);
    expect(mayDecide(executive, person(), [place('UK', 'member'), place('DE', 'member')])).toBe(false);
  });
});

describe('what a decider has from the files', () => {
  const leads = { exec: true, leads: ['DE'] } as const;
  const DE_EXECUTIVE = [place('DE', 'executive')];

  it('lets a leader the files name decide in that country alone, without any position', () => {
    expect(mayDecide(decider([], leads), person(), DE_EXECUTIVE)).toBe(true);
    expect(mayDecide(decider([], leads), person(), [place('UK', 'executive')])).toBe(false);
  });

  it('lets an executive decide from a position from the files only while the files name them', () => {
    const fromFiles = [position(place('DE', 'executive'), { source: 'files' })];

    expect(mayDecide(decider(fromFiles, { exec: true }), person(), DE_MEMBER)).toBe(true);
    expect(mayDecide(decider(fromFiles), person(), DE_MEMBER)).toBe(false);
    expect(mayDecide(decider([], { exec: true }), person(), DE_MEMBER)).toBe(false);
    expect(mayDecide(decider([position(place('DE', 'leadership'), { source: 'files' })], { exec: true }), person(), DE_MEMBER)).toBe(false);
  });

  it.each<[string, Position[], boolean]>([
    ['the leadership ended', [position(place('DE', 'leadership'), { source: 'files', ...removed })], false],
    ['another executive position ended', [position(place('DE', 'executive'), { source: 'files', ...removed })], false],
    ['one ended while the leadership from the files stands', [position(place('DE', 'executive'), removed), position(place('DE', 'leadership'), { source: 'files' })], true],
    ['an officer position ended', [position(place('DE', 'officer'), removed)], true],
    ['an open claim was replaced', [position(place('DE', 'leadership'), replaced)], true],
  ])('is left to a leader of the files after %s: %s', (_what, positions, allowed) => {
    expect(mayDecide(decider(positions, leads), person(), DE_EXECUTIVE)).toBe(allowed);
  });

  it('counts for nothing in the rank of somebody whose executive position ended', () => {
    const executive = decider([position(place('DE', 'executive'))]);

    expect(mayDecide(executive, person([position(place('UK', 'executive'), removed)], { exec: true }), DE_MEMBER)).toBe(true);
  });
});
