import { POSITION_TEAMS, type Place, type Position, type PositionCountry, type PositionRank } from './types';

/** What the files name somebody, whatever the positions say. */
export interface FileRanks {
  owner: boolean;
  /** An exec by access.json (by people.json without it), or a Global executive. */
  exec: boolean;
  /** The countries whose leader the files name them; Global for the chairperson. */
  leads: readonly PositionCountry[];
}

/** Somebody as a decision sees them. */
export interface PositionHolder {
  userId: number;
  files: FileRanks;
  /** All their positions, the ended ones too. */
  positions: readonly Position[];
}

const LEVEL: Readonly<Record<PositionRank, number>> = { member: 1, officer: 2, executive: 3, leadership: 4 };
const leading = ({ rank }: Place): boolean => LEVEL[rank] >= LEVEL.executive;

/** Whether the parts of a place fit together: a known team for everybody but the leadership, which has none. */
export function isPlace({ team, rank }: Place): boolean {
  return rank === 'leadership' ? team === null : team !== null && POSITION_TEAMS.includes(team);
}

export const samePlace = (a: Place, b: Place): boolean => a.country === b.country && a.team === b.team && a.rank === b.rank;

/**
 * What the files still say of somebody. Once an executive or leadership position of theirs was ended, only what a
 * position from the files, still confirmed, stands for.
 */
function filesNow({ files, positions }: PositionHolder): Pick<FileRanks, 'exec' | 'leads'> {
  if (!positions.some((position) => position.endedWhy === 'removed' && leading(position))) return files;
  const standing = positions.filter((position) => position.state === 'confirmed' && position.source === 'files' && leading(position));
  return {
    exec: files.exec && standing.length > 0,
    leads: files.leads.filter((country) => standing.some((position) => position.rank === 'leadership' && position.country === country)),
  };
}

/** The places somebody decides from. A position from the files counts only while the files still name its holder. */
function decidesFrom(holder: PositionHolder): Place[] {
  const { exec, leads } = filesNow(holder);
  const held = holder.positions.filter(
    (position) => position.state === 'confirmed' && leading(position) && (position.source === 'claim' || (position.rank === 'executive' && exec)),
  );
  return [...held, ...leads.map((country): Place => ({ country, team: null, rank: 'leadership' }))];
}

/** The level of the highest rank somebody has anywhere, 0 for none. An open claim is none. */
function highestLevel(holder: PositionHolder): number {
  const { exec, leads } = filesNow(holder);
  const confirmed = holder.positions.filter((position) => position.state === 'confirmed').map((position) => LEVEL[position.rank]);
  return Math.max(0, ...confirmed, exec ? LEVEL.executive : 0, holder.files.owner || leads.length > 0 ? LEVEL.leadership : 0);
}

/** Whether a place reaches another: the own country and a lower rank, and for an executive the own team. Everything Global is the owner's. */
function reaches(from: Place, to: Place): boolean {
  if (to.country === 'Global' || from.country !== to.country || LEVEL[from.rank] <= LEVEL[to.rank]) return false;
  return from.rank === 'leadership' || (from.rank === 'executive' && from.team === to.team);
}

/**
 * Whether the decider may give or take every one of these places: never for oneself, the owner included, and otherwise
 * only from a place that reaches it and stands above whatever the person already is. The owner decides everything else.
 */
export function mayDecide(decider: PositionHolder, person: PositionHolder, places: readonly Place[]): boolean {
  if (decider.userId === person.userId) return false;
  if (decider.files.owner) return true;
  const above = decidesFrom(decider).filter(({ rank }) => LEVEL[rank] > highestLevel(person));
  return places.every((place) => above.some((from) => reaches(from, place)));
}
