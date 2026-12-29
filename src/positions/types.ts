import type { GroupTeam } from '../accessRegister';
import type { IsoDate } from '../clock';
import type { DepartureWrites } from './departures';
import type { InviteWrites } from './invites';
import { STRUCTURE_ROLE_BRANCHES } from '../structure/roles';

export const POSITION_COUNTRIES = STRUCTURE_ROLE_BRANCHES;
/** The teams of a branch. The leadership is a rank without a team, and "other" is no team anybody could lead. */
export const POSITION_TEAMS = ['operations', 'infocom', 'finance-coop', 'it', 'strategy'] as const satisfies readonly GroupTeam[];
export const MAX_POSITION_TITLE_CHARS = 64;

export type PositionCountry = (typeof POSITION_COUNTRIES)[number];
export type PositionTeam = (typeof POSITION_TEAMS)[number];
export type PositionRank = (typeof POSITION_RANKS)[number];
/** The highest first. */
export const POSITION_RANKS = ['leadership', 'executive', 'officer', 'member'] as const;
export type PositionState = 'claimed' | 'confirmed' | 'declined' | 'ended';
/** Named by the person and decided here, or read in from the files. */
export type PositionSource = 'claim' | 'files';
/**
 * `replaced`: an open claim that was never decided and gave nothing: its person changed it, or holds the place by now.
 * `removed`: a confirmed position somebody above ended. `promoted`: a higher one in the same country and team was
 * confirmed. `unlisted`: one from the files whose holder the files no longer name.
 */
export type PositionEnd = 'replaced' | 'removed' | 'promoted' | 'unlisted';

/** Where somebody stands. The team is null exactly for the leadership. */
export interface Place {
  country: PositionCountry;
  team: PositionTeam | null;
  rank: PositionRank;
}

/** A place with the person's own words for it, null for none. */
export interface TitledPlace extends Place {
  title: string | null;
}

export interface Position extends TitledPlace {
  id: string;
  /** The Telegram account that holds or claims it. */
  userId: number;
  state: PositionState;
  source: PositionSource;
  /** Null for one from the files. */
  claimedBy: number | null;
  claimedAt: Date | null;
  /** Null while nobody has decided, and for one from the files. */
  decidedBy: number | null;
  decidedAt: Date | null;
  /** The first day of a confirmed position; null for one from the files, which name none. */
  since: IsoDate | null;
  /** Null while it has not ended, and for one the files no longer name. */
  endedBy: number | null;
  endedAt: Date | null;
  endedWhy: PositionEnd | null;
  /** The declined claim this position was confirmed in place of. */
  adjusts: string | null;
}

export type PositionChange = Partial<Pick<Position, 'state' | 'decidedBy' | 'decidedAt' | 'since' | 'endedBy' | 'endedAt' | 'endedWhy'>>;

export interface PositionReads {
  find(id: string): Promise<Position | null>;
  /** Every position of the person in any state, in no order. */
  of(userId: number): Promise<Position[]>;
  /** Every position of everybody. */
  all(): Promise<Position[]>;
}

export interface PositionWrites extends PositionReads {
  add(position: Position): Promise<void>;
  change(id: string, change: PositionChange): Promise<void>;
  /** The invites, written in the same transaction. */
  readonly invites: InviteWrites;
  /** The departures, written in the same transaction. */
  readonly departures: DepartureWrites;
}

/** The positions. Nothing is ever deleted, and every write goes through `locked`. */
export interface PositionStore extends PositionReads {
  /**
   * One transaction that holds the positions of these people, or of everybody, until it ends: whoever else wants to write one of them waits,
   * and then reads what this one wrote. An error inside undoes all of it.
   */
  locked<T>(userIds: readonly number[] | 'all', work: (positions: PositionWrites) => Promise<T>): Promise<T>;
}
