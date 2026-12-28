import { randomUUID } from 'node:crypto';
import type { Clock } from '../clock';
import type { FileNames, FilePlace } from './files';
import { belowOf, standing, wasRemoved } from './rules';
import type { Place, Position, PositionRank, PositionStore } from './types';

/** What a filling writes. Counts of it are all that is ever printed or logged. */
export interface FillPlan {
  add: FilePlace[];
  /** Positions from the files whose holder the files no longer name. */
  end: Position[];
}

export interface FillCounts {
  added: Record<PositionRank, number>;
  ended: number;
  /** Execs whose country or team the files do not say. They keep the rights the files give them. */
  unplaced: number;
}

/** The exec list names no country, so an executive of one branch is the same entry as one of the other. */
const sameFact = (a: Place, b: Place): boolean => a.rank === b.rank && (a.country === b.country || (a.rank === 'executive' && a.country !== 'Global' && b.country !== 'Global'));

/** What is missing in the table and what is too much. Whoever had a position taken is not brought back. */
export function planFill(positions: readonly Position[], names: FileNames): FillPlan {
  const ofPerson = new Map<number, Position[]>();
  for (const position of positions) ofPerson.set(position.userId, [...(ofPerson.get(position.userId) ?? []), position]);
  const counting = new Set([...ofPerson].flatMap(([userId, own]) => standing({ userId, files: names.ranks(userId), positions: own }).map(({ id }) => id)));
  const known = (position: Position): boolean => counting.has(position.id) || position.endedWhy === 'promoted';
  return {
    end: positions.filter(({ id, state }) => state === 'confirmed' && !counting.has(id)),
    add: names.places.filter(({ userId, place }) => {
      const own = ofPerson.get(userId) ?? [];
      if (own.some(wasRemoved)) return false;
      return !own.some((position) => known(position) && (sameFact(position, place) || belowOf(position, [{ ...position, ...place, state: 'confirmed' }]).length > 0));
    }),
  };
}

export function countFill({ add, end }: FillPlan, { unplaced }: FileNames): FillCounts {
  const added = { leadership: 0, executive: 0, officer: 0, member: 0 };
  for (const { place } of add) added[place.rank] += 1;
  return { added, ended: end.length, unplaced: unplaced.length };
}

/** Writes the positions of the files, each once, in one transaction that keeps every other writer waiting. A second run changes nothing. */
export function fillPositions(store: PositionStore, names: FileNames, clock: Clock): Promise<FillCounts> {
  return store.locked('all', async (positions) => {
    const plan = planFill(await positions.all(), names);
    const at = clock();
    for (const { id } of plan.end) await positions.change(id, { state: 'ended', endedBy: null, endedAt: at, endedWhy: 'unlisted' });
    for (const { userId, place } of plan.add) {
      const undecided = { claimedBy: null, claimedAt: null, decidedBy: null, since: null, endedBy: null, endedAt: null, endedWhy: null, adjusts: null };
      await positions.add({ ...undecided, ...place, id: randomUUID(), userId, title: null, state: 'confirmed', source: 'files', decidedAt: at });
    }
    return countFill(plan, names);
  });
}
