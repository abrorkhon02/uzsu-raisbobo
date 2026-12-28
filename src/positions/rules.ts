import type { STRUCTURE_ROLE_LEVELS } from '../structure/levels';
import { POSITION_COUNTRIES, POSITION_TEAMS, type Place, type Position, type PositionCountry, type PositionRank } from './types';

type StructureRoleLevel = (typeof STRUCTURE_ROLE_LEVELS)[number];

/** What an entry of the files says at the least: a rank in a country. */
export type Entry = Pick<Place, 'country' | 'rank'>;

/** What the files name somebody, whatever the positions say. */
export interface FileRanks {
  owner: boolean;
  /** In the exec list of access.json (of people.json without it). */
  exec: boolean;
  /** The countries whose leader the files name them; Global for the chairperson. */
  leads: readonly PositionCountry[];
  /** Whether they are a Global executive, and in which countries an officer. */
  holds: readonly Entry[];
}

export const NO_FILE_RANKS: FileRanks = { owner: false, exec: false, leads: [], holds: [] };

/** Somebody as a decision sees them. */
export interface PositionHolder {
  userId: number;
  files: FileRanks;
  /** All their positions, the ended ones too. */
  positions: readonly Position[];
}

/** Somebody who decides, with the countries whose exec groups they are in at this moment. */
export interface PositionDecider extends PositionHolder {
  inExecGroupsOf: readonly PositionCountry[];
}

const LEVEL: Readonly<Record<PositionRank, number>> = { member: 1, officer: 2, executive: 3, leadership: 4 };
const leading = ({ rank }: Pick<Place, 'rank'>): boolean => LEVEL[rank] >= LEVEL.executive;

/** Whether the parts of a place fit together: a known team for everybody but the leadership, which has none. */
export function isPlace({ team, rank }: Place): boolean {
  return rank === 'leadership' ? team === null : team !== null && POSITION_TEAMS.includes(team);
}

export const samePlace = (a: Place, b: Place): boolean => a.country === b.country && a.team === b.team && a.rank === b.rank;

const sameEntry = (a: Entry, b: Entry): boolean => a.country === b.country && a.rank === b.rank;

/** Whether a position counts at all: one from the files does only while the files name its holder. */
function counts(files: FileRanks, position: Position): boolean {
  if (position.source === 'claim') return true;
  if (position.rank === 'leadership') return files.leads.includes(position.country);
  // The exec list names no country, so any place in a branch stands for it.
  if (position.rank === 'executive' && position.country !== 'Global') return files.exec;
  return files.holds.some((place) => sameEntry(place, position));
}

/** The confirmed positions that count. */
export const standing = ({ files, positions }: PositionHolder): Position[] => positions.filter((position) => position.state === 'confirmed' && counts(files, position));

export const wasRemoved = (position: Position): boolean => position.endedWhy === 'removed';

/**
 * What the files still say of somebody. An ended executive or leadership position takes the entries of its own country,
 * unless one from the files with the same rank still stands there. The exec list names no country: it falls with such a
 * position once no leading place of the files is left. The owner keeps everything: nothing in the table locks them out.
 */
function filesNow(holder: PositionHolder): Omit<FileRanks, 'owner'> {
  const { files, positions } = holder;
  const taken = positions.filter((position) => wasRemoved(position) && leading(position));
  if (files.owner || taken.length === 0) return files;
  const left = standing(holder).filter((position) => position.source === 'files' && leading(position));
  const stays = (entry: Entry): boolean => !taken.some(({ country }) => country === entry.country) || left.some((position) => sameEntry(position, entry));
  const leads = files.leads.filter((country) => stays({ country, rank: 'leadership' }));
  const holds = files.holds.filter((entry) => !leading(entry) || stays(entry));
  return { exec: files.exec && (left.length > 0 || leads.length > 0 || holds.some(leading)), leads, holds };
}

/** The countries that have exec groups. */
const GROUP_COUNTRIES = ['DE', 'UK'] as const satisfies readonly PositionCountry[];
type GroupCountries = readonly (typeof GROUP_COUNTRIES)[number][];

/** A leading place from a claim counts only through an exec group of its country, a Global one through any. */
const through = (inExecGroupsOf: readonly PositionCountry[], { country }: Pick<Place, 'country'>): boolean => (country === 'Global' ? inExecGroupsOf.length > 0 : inExecGroupsOf.includes(country));

/** A place that stands in a country where another was ended; `byClaim` when it needs an exec group. */
interface PlaceLeft extends Place {
  byClaim: boolean;
}

/** The rights of somebody at this moment, as far as positions and files decide them. */
export interface PositionRights {
  /** The countries whose exec groups make them an exec, null for every one; empty for no exec. */
  execIn: readonly PositionCountry[] | null;
  /** Whether the files still make them one, or they are the owner. */
  execByFiles: boolean;
  /** The countries whose leader the files still name them. */
  leads: readonly PositionCountry[];
  /** Whether the files make them a Global executive. */
  globalByFiles: boolean;
  /** Their leading places from claims; whether one counts now, `heldNow` says. */
  claimed: readonly Place[];
  /** The countries whose exec groups give them nothing any more: a position there was taken and nothing is left. */
  shut: GroupCountries;
  /** Where a position was taken from them, with what they still hold there: nothing else names them in that country any more. */
  ended: readonly { country: PositionCountry; left: readonly PlaceLeft[] }[];
  /** What they may do is not known now, so nothing is given. */
  unsure: boolean;
}

/** Somebody of whom it is not known what they may do. */
export const UNSURE: PositionRights = {
  execIn: [],
  execByFiles: false,
  leads: [],
  globalByFiles: false,
  claimed: [],
  shut: GROUP_COUNTRIES,
  ended: POSITION_COUNTRIES.map((country) => ({ country, left: [] })),
  unsure: true,
};

const placeOf = ({ country, team, rank }: Place): Place => ({ country, team, rank });

/** `claims` false leaves out what somebody has from a claimed position alone. The owner is an exec whatever the table says. */
export function rightsOf(holder: PositionHolder, { claims }: { claims: boolean }): PositionRights {
  const { owner } = holder.files;
  const named = filesNow(holder);
  const left = standing(holder).filter(({ source }) => claims || source === 'files');
  const claimed = left.filter((position) => position.source === 'claim' && leading(position)).map(placeOf);
  const removed = owner ? [] : holder.positions.filter(wasRemoved);
  const stands: Entry[] = [...left, ...named.holds, ...named.leads.map((country) => ({ country, rank: 'leadership' }) as const)];
  // Whoever is an exec by the exec list alone stays one when a lower position of theirs ends.
  const closing = removed.filter((position) => leading(position) || !named.exec);
  const shut = GROUP_COUNTRIES.filter((country) => {
    const reaches = (entry: Entry): boolean => entry.country === country || entry.country === 'Global';
    return closing.some(reaches) && !stands.some(reaches);
  });
  const everywhere = owner || named.exec || claimed.some(({ country }) => country === 'Global');
  const open = shut.length === 0 ? null : GROUP_COUNTRIES.filter((country) => !shut.includes(country));
  return {
    execIn: everywhere ? open : [...new Set(claimed.map(({ country }) => country))],
    execByFiles: owner || named.exec,
    leads: [...new Set(named.leads)],
    globalByFiles: named.holds.some(({ country, rank }) => country === 'Global' && rank === 'executive'),
    claimed,
    shut,
    ended: POSITION_COUNTRIES.filter((country) => removed.some((position) => position.country === country)).map((country) => ({
      country,
      left: [
        ...left.filter((position) => position.country === country).map((position) => ({ ...placeOf(position), byClaim: position.source === 'claim' && leading(position) })),
        ...[...named.leads.map((at) => ({ country: at, rank: 'leadership' }) as const), ...named.holds].filter((entry) => entry.country === country && leading(entry)).map((entry) => ({ ...entry, team: null, byClaim: false })),
      ],
    })),
    unsure: false,
  };
}

const RANK_OF_LEVEL: Readonly<Record<StructureRoleLevel, PositionRank>> = { chairperson: 'leadership', 'branch-leadership': 'leadership', executive: 'executive', 'head-of-office': 'officer', officer: 'officer' };

/** A role as a Structure page names it. */
export interface NamedPlace {
  branch: PositionCountry;
  team: string;
  level: StructureRoleLevel;
}

/** What somebody has at this moment, once it is known which exec groups they are in. */
export interface HeldNow {
  leads: readonly PositionCountry[];
  /** Their leading places from claims that count. */
  claimed: readonly Place[];
  /** Whether what names them in this country, such as the people register, still counts. */
  names(country: PositionCountry): boolean;
  /** The same for one role of a Structure page: where a position was ended, only what they still hold there. */
  namesRole(role: NamedPlace): boolean;
}

/** The one place where a claimed position meets the exec groups its holder is in. */
export function heldNow(rights: PositionRights, inExecGroupsOf: readonly PositionCountry[]): HeldNow {
  const claimed = rights.claimed.filter((place) => through(inExecGroupsOf, place));
  const leftIn = (at: PositionCountry): PlaceLeft[] | null => rights.ended.find(({ country }) => country === at)?.left.filter((place) => !place.byClaim || through(inExecGroupsOf, place)) ?? null;
  return {
    claimed,
    leads: [...new Set([...rights.leads, ...claimed.filter(({ rank }) => rank === 'leadership').map(({ country }) => country)])],
    names: (country) => leftIn(country)?.length !== 0,
    namesRole: ({ branch, team, level }) => leftIn(branch)?.some((place) => (place.rank === 'leadership' ? 'leadership' : place.team) === team && LEVEL[place.rank] >= LEVEL[RANK_OF_LEVEL[level]]) ?? true,
  };
}

/** The places somebody decides from: one from a claim only while they are in an exec group of its country, one of the files in any that is not shut to them. */
function decidesFrom(decider: PositionDecider): Place[] {
  const { shut } = rightsOf(decider, { claims: true });
  const open = decider.inExecGroupsOf.filter((country) => country === 'Global' || !shut.includes(country));
  if (open.length === 0) return [];
  const { exec, leads } = filesNow(decider);
  const held = standing(decider).filter((position) => leading(position) && (position.source === 'claim' ? through(open, position) : position.rank === 'executive' && exec));
  return [...held, ...leads.map((country): Place => ({ country, team: null, rank: 'leadership' }))];
}

/** The level of the highest rank somebody has anywhere, 0 for none. An open claim is none. */
function highestLevel(holder: PositionHolder): number {
  const { exec, leads, holds } = filesNow(holder);
  const places = [...standing(holder), ...holds.filter(leading)].map(({ rank }) => LEVEL[rank]);
  return Math.max(0, ...places, exec ? LEVEL.executive : 0, holder.files.owner || leads.length > 0 ? LEVEL.leadership : 0);
}

/** The confirmed positions this place takes the place of: lower ones in the same country and team. */
export const belowOf = (place: Place, positions: readonly Position[]): Position[] =>
  positions.filter((position) => position.state === 'confirmed' && position.country === place.country && position.team === place.team && LEVEL[position.rank] < LEVEL[place.rank]);

/** Whether the position is this place already, or a higher one in the same country and team. */
export const covers = (position: Position, place: Place): boolean =>
  position.country === place.country && position.team === place.team && LEVEL[position.rank] >= LEVEL[place.rank];

/** Whether a place reaches another: the own country and a lower rank, and for an executive the own team. Everything Global is the owner's. */
function reaches(from: Place, to: Place): boolean {
  if (to.country === 'Global' || from.country !== to.country || LEVEL[from.rank] <= LEVEL[to.rank]) return false;
  return from.rank === 'leadership' || (from.rank === 'executive' && from.team === to.team);
}

/**
 * Whether the decider may give or take every one of these places: never for oneself, the owner included, and otherwise
 * only from a place that reaches it and stands above whatever the person already is. The owner decides everything else.
 * Whoever is in no exec group now decides nothing.
 */
export function mayDecide(decider: PositionDecider, person: PositionHolder, places: readonly Place[]): boolean {
  if (decider.userId === person.userId || decider.inExecGroupsOf.length === 0) return false;
  if (decider.files.owner) return true;
  const above = decidesFrom(decider).filter(({ rank }) => LEVEL[rank] > highestLevel(person));
  return places.every((place) => above.some((from) => reaches(from, place)));
}
