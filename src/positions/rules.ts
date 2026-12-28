import { POSITION_TEAMS, type Place, type Position, type PositionCountry, type PositionRank } from './types';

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
 * What the files still say of somebody. Once an executive or leadership position of theirs was ended, only what a
 * position from the files, still confirmed, stands for. The owner keeps everything: nothing in the table locks them out.
 */
function filesNow(holder: PositionHolder): Omit<FileRanks, 'owner'> {
  const { files, positions } = holder;
  if (files.owner || !positions.some((position) => wasRemoved(position) && leading(position))) return files;
  const left = standing(holder).filter((position) => position.source === 'files' && leading(position));
  return {
    exec: files.exec && left.length > 0,
    leads: files.leads.filter((country) => left.some((position) => position.rank === 'leadership' && position.country === country)),
    holds: files.holds.filter((place) => !leading(place) || left.some((position) => sameEntry(position, place))),
  };
}

/** The rights of somebody at this moment, as far as positions and files decide them. */
export interface PositionRights {
  /** The countries whose exec groups make them an exec, null for every one; empty for no exec. */
  execIn: readonly PositionCountry[] | null;
  /** Whether the files still make them one, or they are the owner. */
  execByFiles: boolean;
  leads: readonly PositionCountry[];
  /** Whether the files make them a Global executive. */
  globalByFiles: boolean;
  /** Their leading Global places from claims. */
  globalByClaim: readonly Place[];
  /** The countries of their leading positions from claims. */
  claimedIn: readonly PositionCountry[];
  /** Somebody took a position from them and nothing is left: an exec group gives them nothing any more. */
  lapsed: boolean;
}

/** `claims` false leaves out what somebody has from a claimed position alone. The owner is an exec whatever the table says. */
export function rightsOf(holder: PositionHolder, { claims }: { claims: boolean }): PositionRights {
  const named = filesNow(holder);
  const left = standing(holder).filter(({ source }) => claims || source === 'files');
  const held = left.filter((position) => position.source === 'claim' && leading(position));
  const everywhere = holder.files.owner || named.exec || held.some(({ country }) => country === 'Global');
  const claimedIn = [...new Set(held.map(({ country }) => country))];
  const execIn = everywhere ? null : claimedIn;
  return {
    execIn,
    claimedIn,
    execByFiles: holder.files.owner || named.exec,
    leads: [...new Set([...named.leads, ...held.filter(({ rank }) => rank === 'leadership').map(({ country }) => country)])],
    globalByFiles: named.holds.some(({ country, rank }) => country === 'Global' && rank === 'executive'),
    globalByClaim: held.filter(({ country }) => country === 'Global'),
    lapsed: execIn?.length === 0 && left.length === 0 && holder.positions.some(wasRemoved),
  };
}

/** The places somebody decides from: one from a claim only while they are in an exec group of its country, one of the files in any. */
function decidesFrom(decider: PositionDecider): Place[] {
  const { inExecGroupsOf } = decider;
  if (inExecGroupsOf.length === 0) return [];
  const { exec, leads } = filesNow(decider);
  const held = standing(decider).filter((position) => {
    if (!leading(position)) return false;
    if (position.source === 'claim') return position.country === 'Global' || inExecGroupsOf.includes(position.country);
    return position.rank === 'executive' && exec;
  });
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
