import type { GroupTeam } from '../accessRegister';
import type { STRUCTURE_ROLE_LEVELS } from '../structure/levels';
import { POSITION_COUNTRIES, POSITION_TEAMS, type Place, type Position, type PositionCountry, type PositionRank } from './types';

type StructureRoleLevel = (typeof STRUCTURE_ROLE_LEVELS)[number];

/** What an entry of the files says at the least: a rank in a country, and the team of a Global role. */
export type Entry = Pick<Place, 'country' | 'rank'> & { team?: GroupTeam | null };

/** What the files name somebody, whatever the positions say. */
export interface FileRanks {
  owner: boolean;
  /** In the exec list of access.json (of people.json without it). */
  exec: boolean;
  /** The countries whose leader the files name them; Global for the chairperson. */
  leads: readonly PositionCountry[];
  /** The Global teams they are an executive of, and in which countries an officer. */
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

export const isChairperson = ({ country, rank }: Pick<Place, 'country' | 'rank'>): boolean => country === 'Global' && rank === 'leadership';
/** How high a place stands, compared across the countries: the Global chairperson above the leadership of every branch. */
const heightOf = ({ country, rank }: Pick<Place, 'country' | 'rank'>): number => LEVEL[rank] + (isChairperson({ country, rank }) ? 1 : 0);
/** Above every place. */
const OWNER_HEIGHT = 6;
const leading = ({ rank }: Pick<Place, 'rank'>): boolean => LEVEL[rank] >= LEVEL.executive;

/** Whether the parts of a place fit together: a known team for everybody but the leadership, which has none. */
export function isPlace({ team, rank }: Place): boolean {
  return rank === 'leadership' ? team === null : team !== null && POSITION_TEAMS.includes(team);
}

export const samePlace = (a: Place, b: Place): boolean => a.country === b.country && a.team === b.team && a.rank === b.rank;

const sameEntry = (a: Entry, b: Entry): boolean => a.country === b.country && a.rank === b.rank;

/** Whether a position is about an entry of the files: any in its branch, and in Global the one of the same rank and team alone. */
const about = (position: Position, entry: Entry): boolean =>
  position.country === entry.country && (entry.country !== 'Global' || (position.rank === entry.rank && position.team === (entry.team ?? null)));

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

/** What says where somebody stands: the positions that count, and the countries where somebody above ended one. */
export interface HeldPositions {
  userId: number;
  standing: readonly Position[];
  removed: readonly PositionCountry[];
}

/** The owner's names stay, whatever was ended. */
export const heldPositions = (holder: PositionHolder): HeldPositions => ({
  userId: holder.userId,
  standing: standing(holder),
  removed: holder.files.owner ? [] : [...new Set(holder.positions.filter(wasRemoved).map(({ country }) => country))],
});

/**
 * What the files still say of somebody. An ended executive or leadership position takes the entries of its own country,
 * a Global one only that of its own rank and team, unless one from the files with the same rank still stands there. The
 * exec list names no country: it falls with such a position once no leading place of the files is left. The owner keeps
 * everything: nothing in the table locks them out.
 */
function filesNow(holder: PositionHolder): Omit<FileRanks, 'owner'> {
  const { files, positions } = holder;
  const taken = positions.filter((position) => wasRemoved(position) && leading(position));
  if (files.owner || taken.length === 0) return files;
  const left = standing(holder).filter((position) => position.source === 'files' && leading(position));
  const stays = (entry: Entry): boolean => !taken.some((position) => about(position, entry)) || left.some((position) => about(position, entry) && sameEntry(position, entry));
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
  /** The Global teams the files make them an executive of. */
  globalTeams: readonly GroupTeam[];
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
  globalTeams: [],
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
    globalTeams: named.holds.flatMap(({ country, rank, team }) => (country === 'Global' && rank === 'executive' && team ? [team] : [])),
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

/** Whether a role of a Structure page is more than this place: a higher rank, or anything in another country. */
export const outside = ({ branch, level }: Pick<NamedPlace, 'branch' | 'level'>, { country, rank }: Place): boolean => branch !== country || LEVEL[RANK_OF_LEVEL[level]] > LEVEL[rank];

/** What somebody has at this moment, once it is known which exec groups they are in. */
export interface HeldNow {
  leads: readonly PositionCountry[];
  /** Their leading places from claims that count. */
  claimed: readonly Place[];
  /** Whether what names them in this country, such as the people register, still counts. */
  names: (country: PositionCountry) => boolean;
  /** Whether it still makes them an executive there: where a position was ended, only while an executive or leadership one is left. */
  namesExec: (country: PositionCountry) => boolean;
  /** The same for one role of a Structure page: where a position was ended, only what they still hold there. */
  namesRole: (role: NamedPlace) => boolean;
}

/**
 * The countries whose exec groups make somebody an exec in `country`, or anywhere without one; null for every group,
 * empty for none. In the chats of a country a claim counts there through the exec group of that country alone; the files
 * and a Global position name no country, so any group does.
 */
export function execThrough({ execIn, execByFiles, claimed }: PositionRights, country?: PositionCountry): readonly PositionCountry[] | null {
  if (country === undefined) return execIn;
  if (execIn !== null && !execIn.includes(country)) return [];
  return execByFiles || claimed.some((place) => place.country === 'Global') ? execIn : [country];
}

/** The one place where a claimed position meets the exec groups its holder is in, for every right beyond being an exec. */
export function heldNow(rights: PositionRights, inExecGroupsOf: readonly PositionCountry[]): HeldNow {
  const claimed = rights.claimed.filter((place) => through(inExecGroupsOf, place));
  const leftIn = (at: PositionCountry): PlaceLeft[] | null => rights.ended.find(({ country }) => country === at)?.left.filter((place) => !place.byClaim || through(inExecGroupsOf, place)) ?? null;
  return {
    claimed,
    leads: [...new Set([...rights.leads, ...claimed.filter(({ rank }) => rank === 'leadership').map(({ country }) => country)])],
    names: (country) => leftIn(country)?.length !== 0,
    namesExec: (country) => leftIn(country)?.some(leading) ?? true,
    namesRole: ({ branch, team, level }) => leftIn(branch)?.some((place) => (place.rank === 'leadership' ? 'leadership' : place.team) === team && LEVEL[place.rank] >= LEVEL[RANK_OF_LEVEL[level]]) ?? true,
  };
}

/**
 * The places somebody decides from: what they hold now, an executive position from the files, and the Global teams the
 * files name them for. None through a group shut to them.
 */
export function decidesFrom(decider: PositionDecider): Place[] {
  const rights = rightsOf(decider, { claims: true });
  const open = decider.inExecGroupsOf.filter((country) => country === 'Global' || !rights.shut.includes(country));
  if (open.length === 0) return [];
  const { claimed, leads } = heldNow(rights, open);
  const byFiles = rights.execByFiles
    ? [
        ...standing(decider).filter(({ source, country, rank }) => source === 'files' && rank === 'executive' && country !== 'Global'),
        ...POSITION_TEAMS.filter((team) => rights.globalTeams.includes(team)).map((team): Place => ({ country: 'Global', team, rank: 'executive' })),
      ]
    : [];
  return [...claimed, ...byFiles, ...leads.map((country): Place => ({ country, team: null, rank: 'leadership' }))];
}

/** The height of the highest place somebody has anywhere, 0 for none. An open claim is none. */
function highestHeight(holder: PositionHolder): number {
  const { exec, leads, holds } = filesNow(holder);
  const places = [...standing(holder), ...holds.filter(leading), ...leads.map((country) => ({ country, rank: 'leadership' }) as const)].map(heightOf);
  return Math.max(0, ...places, exec ? LEVEL.executive : 0, holder.files.owner ? OWNER_HEIGHT : 0);
}

/** The confirmed positions this place takes the place of: lower ones in the same country and team. */
export const belowOf = (place: Place, positions: readonly Position[]): Position[] =>
  positions.filter((position) => position.state === 'confirmed' && position.country === place.country && position.team === place.team && LEVEL[position.rank] < LEVEL[place.rank]);

/** Whether the position is this place already, or a higher one in the same country and team. */
export const covers = (position: Place, place: Place): boolean =>
  position.country === place.country && position.team === place.team && LEVEL[position.rank] >= LEVEL[place.rank];

/** The highest of these places, the first of several; null for none. */
export const highestOf = <T extends Place>(places: readonly T[]): T | null => places.reduce<T | null>((best, place) => (best === null || LEVEL[place.rank] > LEVEL[best.rank] ? place : best), null);

/** Every place there is. */
const PLACES: readonly Place[] = POSITION_COUNTRIES.flatMap((country): Place[] => [
  { country, team: null, rank: 'leadership' },
  ...POSITION_TEAMS.flatMap((team) => (['executive', 'officer', 'member'] as const).map((rank) => ({ country, team, rank }))),
]);

/** What a decider may confirm in place of a claim: every place they may give this person, who does not have it yet. */
export const placesFor = (decider: PositionDecider, person: PositionHolder, claim: Place): Place[] =>
  PLACES.filter((place) => mayDecide(decider, person, [claim, place]) && !standing(person).some((position) => covers(position, place)));

/** Somebody Rais knows nothing of. */
const NOBODY_KNOWN: PositionHolder = { userId: 0, files: NO_FILE_RANKS, positions: [] };

/** What somebody may offer by invite now: every place they may give a person nobody knows. */
export const placesToInvite = (inviter: PositionDecider): Place[] => PLACES.filter((place) => mayInvite(inviter, place));

export const mayInvite = (inviter: PositionDecider, place: Place): boolean => mayDecide(inviter, NOBODY_KNOWN, [place]);

/** Whether this place would give the person nothing: they hold it, a higher one in its team, or one that stands above it. */
export function needsNone(person: PositionHolder, place: Place): boolean {
  const leads = filesNow(person).leads.map((country): Place => ({ country, team: null, rank: 'leadership' }));
  return person.files.owner || [...standing(person), ...leads].some((held) => covers(held, place) || reaches(held, place));
}

/**
 * Whether a place reaches another, always a lower one: the Global chairperson everything, the leadership of a branch
 * everything in that branch, an executive the own team of the own country, which for a Global one is no branch.
 */
function reaches(from: Place, to: Place): boolean {
  if (heightOf(from) <= heightOf(to)) return false;
  if (isChairperson(from)) return true;
  return from.country === to.country && (from.rank === 'leadership' || (from.rank === 'executive' && from.team === to.team));
}

/** Never oneself, the owner included, and never anybody who is in no exec group now. */
const decidesAbout = (decider: PositionDecider, person: PositionHolder): boolean => decider.userId !== person.userId && decider.inExecGroupsOf.length > 0;

/** The places of the decider that stand above whatever the person already is. */
const above = (decider: PositionDecider, person: PositionHolder): Place[] => decidesFrom(decider).filter((from) => heightOf(from) > highestHeight(person));

/** The places of the decider that reach this one; being the owner is none of them. */
export const reachedFrom = (decider: PositionDecider, person: PositionHolder, place: Place): Place[] =>
  decidesAbout(decider, person) ? above(decider, person).filter((from) => reaches(from, place)) : [];

/**
 * Whether the decider may give or take every one of these places: never for oneself, the owner included, and otherwise
 * only from a place that reaches it and stands above whatever the person already is. The owner decides everything else.
 * Whoever is in no exec group now decides nothing.
 */
export function mayDecide(decider: PositionDecider, person: PositionHolder, places: readonly Place[]): boolean {
  if (!decidesAbout(decider, person)) return false;
  if (decider.files.owner) return true;
  const froms = above(decider, person);
  return places.every((place) => froms.some((from) => reaches(from, place)));
}

/** At most this many claims of one person count within the window. */
const MAX_CLAIMS = 3;
/** For the count of claims, and for how long a place that was answered "Not right" is not asked about again. */
const CLAIM_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** `declined`: this place was refused by `by` not long ago. `often`: too many claims in a short time. */
export type ClaimLimit = { outcome: 'declined'; by: number } | { outcome: 'often' };

/** Why somebody's own claim of this place is one too many now, from all their positions; null when it is not. */
export function claimLimit(own: readonly Position[], place: Place, now: Date): ClaimLimit | null {
  const recent = (at: Date | null): boolean => at !== null && at.getTime() > now.getTime() - CLAIM_WINDOW_MS;
  // A claim that was adjusted is declined beside the position confirmed for it: one claim, and no "Not right".
  const adjusted = new Set(own.map(({ adjusts }) => adjusts));
  const no = own.find((position) => position.state === 'declined' && !adjusted.has(position.id) && samePlace(position, place) && recent(position.decidedAt));
  if (no?.decidedBy != null) return { outcome: 'declined', by: no.decidedBy };
  const claims = own.filter((position) => position.adjusts === null && recent(position.claimedAt));
  return claims.length >= MAX_CLAIMS ? { outcome: 'often' } : null;
}
