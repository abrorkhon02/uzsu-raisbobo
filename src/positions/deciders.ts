import { mayDecide, reachedFrom, type PositionDecider, type PositionHolder } from './rules';
import type { Place, PositionRank } from './types';

/**
 * Who is told about a claim, in turns: a later turn is for when nobody of the ones before is left, or Telegram took none
 * of their messages. Only people who may decide the claim are named. An officer or member: the executives of the team,
 * then the leadership of the country, then the owner. An executive: the leadership and the owner together. The
 * leadership and everything Global: the owner.
 */
export function decidersOf(claim: Place, person: PositionHolder, people: readonly PositionDecider[]): number[][] {
  const able = people.filter((one) => mayDecide(one, person, [claim]));
  const from = (rank: PositionRank): PositionDecider[] => able.filter((one) => reachedFrom(one, person, claim).includes(rank));
  const owners = able.filter((one) => one.files.owner);
  const turns: Record<PositionRank, PositionDecider[][]> = {
    member: [from('executive'), from('leadership'), owners],
    officer: [from('executive'), from('leadership'), owners],
    executive: [[...from('leadership'), ...owners]],
    leadership: [owners],
  };
  const told = new Set<number>();
  return turns[claim.rank]
    .map((turn) => {
      const fresh = [...new Set(turn.map(({ userId }) => userId))].filter((userId) => !told.has(userId));
      for (const userId of fresh) told.add(userId);
      return fresh;
    })
    .filter((turn) => turn.length > 0);
}
