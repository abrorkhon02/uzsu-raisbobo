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
];
const newcomer: PositionHolder = { userId: PERSON, files: NO_FILES, positions: [] };

describe('who is told about a claim', () => {
  it.each<PositionRank>(['officer', 'member'])('is for a %s the executives of the team, then the leadership of the country, then the owner', (rank) => {
    expect(decidersOf(place('DE', rank), newcomer, EVERYBODY)).toEqual([[IT_DE, IT_DE_TOO], [LEADER_DE], [OWNER]]);
  });

  it('is for an executive the leadership of the country and the owner at once', () => {
    expect(decidersOf(place('UK', 'executive'), newcomer, EVERYBODY)).toEqual([[LEADER_UK, OWNER]]);
  });

  it.each<Place>([place('DE', 'leadership'), place('Global', 'leadership'), place('Global', 'executive'), place('Global', 'officer'), place('Global', 'member')])(
    'is for $country $rank the owner alone',
    (claim) => {
      const global = one(10, place('Global', 'leadership'), place('Global', 'executive'));

      expect(decidersOf(claim, newcomer, [...EVERYBODY, global])).toEqual([[OWNER]]);
    },
  );

  it('is never the person, so nobody for a claim of the owner', () => {
    expect(decidersOf(place('DE', 'member'), owner, EVERYBODY)).toEqual([]);
  });

  it('is no peer of the person', () => {
    const executive: PositionHolder = { userId: PERSON, files: NO_FILES, positions: [position(PERSON, place('UK', 'executive'))] };

    expect(decidersOf(place('DE', 'officer'), executive, EVERYBODY)).toEqual([[LEADER_DE], [OWNER]]);
  });

  it('is nobody of another country or team', () => {
    const elsewhere = EVERYBODY.filter(({ userId }) => [OWNER, LEADER_UK, IT_UK, OPERATIONS_DE, OFFICER_DE].includes(userId));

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
