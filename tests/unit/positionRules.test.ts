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
  /** Every rank of the team "it", and an executive and a member of another team, in each country. */
  const claimed = COUNTRIES.flatMap((country) => [...ranks.map((rank) => place(country, rank)), place(country, 'executive', 'operations'), place(country, 'member', 'operations')]);
  const IN_DE = ['DE executive it', 'DE officer it', 'DE member it', 'DE executive operations', 'DE member operations'];
  const IN_UK = ['UK executive it', 'UK officer it', 'UK member it', 'UK executive operations', 'UK member operations'];
  const IN_GLOBAL = ['Global executive it', 'Global officer it', 'Global member it', 'Global executive operations', 'Global member operations'];

  it.each<[string, Place, string[]]>([
    ['the leadership of a branch: everything below in it', place('DE', 'leadership'), IN_DE],
    ['the leadership of the other branch: the same there', place('UK', 'leadership'), IN_UK],
    ['the Global chairperson: both branches with their leadership, and everything below in Global', place('Global', 'leadership'), ['DE leadership', ...IN_DE, 'UK leadership', ...IN_UK, ...IN_GLOBAL]],
    ['an executive of a branch: below in the own team', place('DE', 'executive'), ['DE officer it', 'DE member it']],
    ['an executive of another team: that team alone', place('DE', 'executive', 'operations'), ['DE member operations']],
    ['a Global executive: below in the own Global team, no branch', place('Global', 'executive'), ['Global officer it', 'Global member it']],
    ['a Global executive of another team: that team alone', place('Global', 'executive', 'operations'), ['Global member operations']],
    ['an officer of a branch: nothing', place('DE', 'officer'), []],
    ['a member of a branch: nothing', place('DE', 'member'), []],
    ['a Global officer: nothing', place('Global', 'officer'), []],
    ['a Global member: nothing', place('Global', 'member'), []],
  ])('is %s', (_who, from, allowed) => {
    expect(claimed.filter((to) => mayDecide(decider([position(from)]), person(), [to])).map(name)).toEqual(allowed);
  });

  it('is the owner for every position, even about the Global chairperson', () => {
    expect(claimed.filter((to) => mayDecide(decider([], { owner: true }), person([position(place('Global', 'leadership'))]), [to]))).toHaveLength(18);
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

  it.each<[Place, Place, Place, boolean]>([
    [place('Global', 'leadership'), place('DE', 'leadership'), place('DE', 'leadership'), true],
    [place('Global', 'leadership'), place('Global', 'executive'), place('Global', 'executive'), true],
    [place('Global', 'leadership'), place('Global', 'leadership'), place('DE', 'member'), false],
    [place('Global', 'executive'), place('Global', 'officer'), place('Global', 'officer'), true],
    [place('Global', 'executive'), place('DE', 'executive'), place('Global', 'member'), false],
    [place('Global', 'executive'), place('DE', 'leadership'), place('Global', 'member'), false],
    [place('DE', 'leadership'), place('Global', 'executive'), place('DE', 'member'), true],
    [place('DE', 'leadership'), place('Global', 'leadership'), place('DE', 'member'), false],
  ])('for %o about somebody who is %o already and the place %o: %s', (from, already, to, allowed) => {
    expect(mayDecide(decider([position(from)]), person([position(already)]), [to])).toBe(allowed);
  });

  it('is never the Global chairperson about the owner', () => {
    expect(mayDecide(decider([position(place('Global', 'leadership'))]), person([], { owner: true }), DE_MEMBER)).toBe(false);
  });

  it.each<[string, Partial<Position>, PositionCountry[], boolean]>([
    ['in one exec group, of whichever country', {}, ['UK'], true],
    ['in no exec group', {}, [], false],
    ['whose claim still waits', { state: 'claimed' }, ['DE', 'UK'], false],
    ['whose position ended', removed, ['DE', 'UK'], false],
  ])('for somebody with a leading Global place %s', (_what, over, inExecGroupsOf, allowed) => {
    const chairperson = { ...decider([position(place('Global', 'leadership'), over)]), inExecGroupsOf };
    const executive = { ...decider([position(place('Global', 'executive'), over)]), inExecGroupsOf };

    expect([mayDecide(chairperson, person(), DE_MEMBER), mayDecide(executive, person(), [place('Global', 'member')])]).toEqual([allowed, allowed]);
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
    expect(mayDecide(decider([position(place('Global', 'executive'))]), person(), [place('Global', 'member'), place('DE', 'member')])).toBe(false);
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

  it('lets a Global chairperson the files name decide in every branch and in Global', () => {
    const chairperson = decider([], { exec: true, leads: ['Global'] });

    expect([place('DE', 'leadership'), place('UK', 'member'), place('Global', 'executive'), place('Global', 'leadership')].map((to) => mayDecide(chairperson, person(), [to]))).toEqual([true, true, true, false]);
  });

  it('lets a Global executive decide in the teams the files name now, whatever an older position says', () => {
    const before = position(place('Global', 'executive', 'operations'), { source: 'files' });
    const now = { exec: true, holds: [{ country: 'Global', rank: 'executive', team: 'it' }] } as const;

    expect(mayDecide(decider([before], now), person(), [place('Global', 'officer')])).toBe(true);
    expect(mayDecide(decider([before], now), person(), [place('Global', 'officer', 'operations')])).toBe(false);
  });

  it('takes from a Global executive of the files the team whose position ended, and leaves the other', () => {
    const both = { exec: true, holds: [{ country: 'Global', rank: 'executive', team: 'it' }, { country: 'Global', rank: 'executive', team: 'operations' }] } as const;
    const executive = decider([position(place('Global', 'executive'), { source: 'files', ...removed })], both);

    expect(mayDecide(executive, person(), [place('Global', 'officer')])).toBe(false);
    expect(mayDecide(executive, person(), [place('Global', 'officer', 'operations')])).toBe(true);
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
