import { describe, expect, it } from 'vitest';
import { matchRows, type ListedPerson } from '../../src/positions/structurePlaces';
import type { PositionCountry, PositionRank, PositionTeam } from '../../src/positions/types';
import type { StructureRole, StructureRoleLevel, StructureRoleTeam } from '../../src/store/types';

const AT = new Date('2027-01-01T06:00:00.000Z');

type Held = [PositionCountry, PositionRank, PositionTeam | null];
const person = (userId: number, name: string, ...held: Held[]): ListedPerson => ({ userId, name, places: held.map(([country, rank, team]) => ({ country, rank, team })) });

const row = (name: string, branch: PositionCountry = 'DE', level: StructureRoleLevel = 'officer', team: StructureRoleTeam = 'it', registerPersonId: string | null = null): StructureRole => ({
  id: `${branch}-${team}-${level}-${name}`,
  workspace: branch === 'UK' ? 'UK' : 'DE',
  name,
  branch,
  team,
  level,
  role: 'Role',
  toConfirm: false,
  registerPersonId,
  extractedAt: AT,
  pageEditedAt: AT,
});

const OFFICER: Held = ['DE', 'officer', 'it'];
const LEADER: Held = ['DE', 'leadership', null];

interface Case {
  listed: ListedPerson[];
  rows: StructureRole[];
  accounts?: [string, number][];
  /** The rows each account gets, as branch and name. */
  theirs: Record<number, string[]>;
  /** How many people the rows of nobody make. */
  others?: number;
}

const CASES: Record<string, Case> = {
  'equal full names, whatever the apostrophes and capitals': { listed: [person(1, "O'tkir  Karimov", OFFICER)], rows: [row('Otkir KARIMOV')], theirs: { 1: ['DE Otkir KARIMOV'] } },
  'a first name with an ending more': { listed: [person(1, 'Javlonbek Karimov', OFFICER)], rows: [row('Javlon Karimov')], theirs: { 1: ['DE Javlon Karimov'] } },
  'a short first name that only starts another one': { listed: [person(1, 'Ali Karimov', OFFICER)], rows: [row('Alisher Karimov')], theirs: {} },
  'an ending with another surname': { listed: [person(1, 'Javlonbek Karimov', OFFICER)], rows: [row('Javlon Rashidov')], theirs: {} },
  'two people who fit one row': { listed: [person(1, 'Javlon Karimov', OFFICER), person(2, 'Javlonbek Karimov', OFFICER)], rows: [row('Javlon Karimov')], theirs: {} },
  'two rows that fit one person': { listed: [person(1, 'Javlon Karimov', OFFICER)], rows: [row('Javlon Karimov'), row('Javlonbek Karimov')], theirs: {} },
  'a single name of a leader beside an executive row': { listed: [person(1, 'Aziz', LEADER)], rows: [row('Aziz Karimov', 'DE', 'executive', 'operations')], theirs: { 1: ['DE Aziz Karimov'] } },
  'a single name of an officer in the team of the row': { listed: [person(1, 'Aziz', OFFICER)], rows: [row('Aziz Karimov')], theirs: { 1: ['DE Aziz Karimov'] } },
  'a single name of an officer of another team': { listed: [person(1, 'Aziz', OFFICER)], rows: [row('Aziz Karimov', 'DE', 'officer', 'infocom')], theirs: {} },
  'a single name of an officer beside an executive row': { listed: [person(1, 'Aziz', OFFICER)], rows: [row('Aziz Karimov', 'DE', 'executive', 'it')], theirs: {} },
  'two rows of one single name in a team': { listed: [person(1, 'Aziz', OFFICER)], rows: [row('Aziz'), row('Aziz')], theirs: {}, others: 2 },
  'the same first name in two countries': {
    listed: [person(1, 'Aziz', OFFICER), person(2, 'Aziz', ['UK', 'officer', 'it'])],
    rows: [row('Aziz Karimov'), row('Aziz Rashidov', 'UK')],
    theirs: { 1: ['DE Aziz Karimov'], 2: ['UK Aziz Rashidov'] },
  },
  'a full name matched in one country and on the page of another': {
    listed: [person(1, 'Malika Yusupova', OFFICER)],
    rows: [row('Malika Yusupova'), row('Malika Yusupova', 'Global')],
    theirs: { 1: ['DE Malika Yusupova', 'Global Malika Yusupova'] },
  },
  'a full name that a namesake of the other country holds too': {
    listed: [person(1, 'Malika Yusupova', OFFICER), person(2, 'Malikaxon Yusupova', ['UK', 'officer', 'it']), person(3, 'Malika Yusupova', ['UK', 'officer', 'it'])],
    rows: [row('Malika Yusupova'), row('Malika Yusupova', 'UK')],
    theirs: { 1: ['DE Malika Yusupova'] },
  },
  'a row the register ties to an account, whatever that account is called': {
    listed: [person(1, 'Dima', OFFICER), person(2, 'Dilshod Karimov', OFFICER)],
    rows: [row('Dilshod Karimov', 'DE', 'officer', 'it', 'entry-1')],
    accounts: [['entry-1', 1]],
    theirs: { 1: ['DE Dilshod Karimov'] },
  },
};

describe('whose each row of the Structure pages is', () => {
  it.each(Object.entries(CASES))('%s', (_, { listed, rows, accounts = [], theirs, others }) => {
    const matched = matchRows(listed, rows, new Map(accounts));

    expect(Object.fromEntries([...matched.theirs].map(([userId, own]) => [userId, own.map(({ branch, name }) => `${branch} ${name}`)]))).toEqual(theirs);
    // Every row that is nobody's stays on the page under its own name.
    expect(matched.rest.flatMap((other) => other.rows).length).toBe(rows.length - Object.values(theirs).flat().length);
    if (others !== undefined) expect(matched.rest.length).toBe(others);
  });
});
