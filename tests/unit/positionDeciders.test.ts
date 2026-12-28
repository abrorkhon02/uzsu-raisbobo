import { describe, expect, it } from 'vitest';
import { decidersOf } from '../../src/positions/deciders';
import type { PositionDecider, PositionHolder } from '../../src/positions/rules';
import type { Place, Position, PositionCountry, PositionRank, PositionTeam } from '../../src/positions/types';

const AT = new Date('2026-12-28T10:00:00.000Z');
const NO_FILES = { owner: false, exec: false, leads: [], holds: [] };
const PERSON = 1;
const OWNER = 2;
const LEADER_DE = 3;
const LEADER_UK = 4;
const IT_DE = 5;
const IT_DE_TOO = 6;
const OPERATIONS_DE = 7;
const IT_UK = 8;
const OFFICER_DE = 9;
const CHAIRPERSON = 10;
const IT_GLOBAL = 11;
const OPERATIONS_GLOBAL = 12;

const place = (country: PositionCountry, rank: PositionRank, team: PositionTeam = 'it'): Place => ({ country, rank, team: rank === 'leadership' ? null : team });

function position(userId: number, at: Place): Position {
  const nobody = { claimedBy: null, claimedAt: null, decidedBy: null, decidedAt: AT, since: null, endedBy: null, endedAt: null, endedWhy: null, adjusts: null };
  return { ...at, ...nobody, id: `${userId} ${at.country} ${at.rank}`, userId, title: null, state: 'confirmed', source: 'claim' };
}

const one = (userId: number, ...places: Place[]): PositionDecider => ({
  userId,
  files: NO_FILES,
  positions: places.map((at) => position(userId, at)),
  inExecGroupsOf: ['DE', 'UK'],
});
const owner: PositionDecider = { ...one(OWNER), files: { ...NO_FILES, owner: true } };

const EVERYBODY: PositionDecider[] = [
  owner,
  one(LEADER_DE, place('DE', 'leadership')),
  one(LEADER_UK, place('UK', 'leadership')),
  one(IT_DE, place('DE', 'executive')),
  one(IT_DE_TOO, place('DE', 'executive')),
  one(OPERATIONS_DE, place('DE', 'executive', 'operations')),
  one(IT_UK, place('UK', 'executive')),
  one(OFFICER_DE, place('DE', 'officer')),
  one(CHAIRPERSON, place('Global', 'leadership')),
  one(IT_GLOBAL, place('Global', 'executive')),
  one(OPERATIONS_GLOBAL, place('Global', 'executive', 'operations')),
];
const without = (...gone: number[]): PositionDecider[] => EVERYBODY.filter(({ userId }) => !gone.includes(userId));
const newcomer: PositionHolder = { userId: PERSON, files: NO_FILES, positions: [] };

describe('who is told about a claim', () => {
  it.each<PositionRank>(['officer', 'member'])('is for a %s the executives of the team, then the leadership of the branch, then the Global chairperson, then the owner', (rank) => {
    expect(decidersOf(place('DE', rank), newcomer, EVERYBODY)).toEqual([[IT_DE, IT_DE_TOO], [LEADER_DE], [CHAIRPERSON], [OWNER]]);
  });

  it('is for an executive of a branch its leadership and the owner at once, and without a leadership the chairperson before the owner', () => {
    expect(decidersOf(place('UK', 'executive'), newcomer, EVERYBODY)).toEqual([[LEADER_UK, OWNER], [CHAIRPERSON]]);
    expect(decidersOf(place('UK', 'executive'), newcomer, without(LEADER_UK))).toEqual([[CHAIRPERSON], [OWNER]]);
  });

  it.each<[Place, number[][]]>([
    [place('DE', 'leadership'), [[CHAIRPERSON], [OWNER]]],
    [place('Global', 'officer'), [[IT_GLOBAL], [CHAIRPERSON], [OWNER]]],
    [place('Global', 'member', 'operations'), [[OPERATIONS_GLOBAL], [CHAIRPERSON], [OWNER]]],
    [place('Global', 'executive'), [[CHAIRPERSON], [OWNER]]],
    [place('Global', 'leadership'), [[OWNER]]],
  ])('is for %o in turns %j', (claim, turns) => {
    expect(decidersOf(claim, newcomer, EVERYBODY)).toEqual(turns);
  });

  it('is never the person, so nobody for a claim of the owner', () => {
    expect(decidersOf(place('DE', 'member'), owner, EVERYBODY)).toEqual([]);
  });

  it('is no peer of the person', () => {
    const executive: PositionHolder = { userId: PERSON, files: NO_FILES, positions: [position(PERSON, place('UK', 'executive'))] };

    expect(decidersOf(place('DE', 'officer'), executive, EVERYBODY)).toEqual([[LEADER_DE], [CHAIRPERSON], [OWNER]]);
  });

  it('is nobody of another country or team', () => {
    const elsewhere = EVERYBODY.filter(({ userId }) => [OWNER, LEADER_UK, IT_UK, OPERATIONS_DE, OFFICER_DE, IT_GLOBAL].includes(userId));

    expect(decidersOf(place('DE', 'member'), newcomer, elsewhere)).toEqual([[OWNER]]);
  });

  it('is nobody who is in no exec group now', () => {
    const gone = [{ ...owner, inExecGroupsOf: [] }, one(LEADER_DE, place('DE', 'leadership')), { ...one(IT_DE, place('DE', 'executive')), inExecGroupsOf: [] }];

    expect(decidersOf(place('DE', 'member'), newcomer, gone)).toEqual([[LEADER_DE]]);
  });

  it('names the owner who is the executive of the team in that turn alone', () => {
    const both: PositionDecider = { ...owner, positions: [position(OWNER, place('DE', 'executive'))] };

    expect(decidersOf(place('DE', 'member'), newcomer, [both, one(LEADER_DE, place('DE', 'leadership'))])).toEqual([[OWNER], [LEADER_DE]]);
  });
});
