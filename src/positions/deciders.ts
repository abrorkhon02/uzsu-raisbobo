import { isChairperson, mayDecide, reachedFrom, type PositionDecider, type PositionHolder } from './rules';
import type { Place } from './types';

/**
 * Who is told about a claim, in turns, the nearest first: a later turn is for when nobody of the ones before is left, or
 * Telegram took none of their messages. Only people who may decide the claim are named: the executives of the team, the
 * leadership of the branch, the Global chairperson, the owner. The owner hears of an executive of a branch together with
 * its leadership.
 */
export function decidersOf(claim: Place, person: PositionHolder, people: readonly PositionDecider[]): number[][] {
  const able = people.filter((one) => mayDecide(one, person, [claim]));
  const from = (nearest: (place: Place) => boolean): PositionDecider[] => able.filter((one) => reachedFrom(one, person, claim).some(nearest));
  const owners = able.filter((one) => one.files.owner);
  const leadership = from((place) => place.rank === 'leadership' && !isChairperson(place));
  const turns = [
    from(({ rank }) => rank === 'executive'),
    claim.rank === 'executive' && leadership.length > 0 ? [...leadership, ...owners] : leadership,
    from(isChairperson),
    owners,
  ];
  const told = new Set<number>();
  return turns
    .map((turn) => {
      const fresh = [...new Set(turn.map(({ userId }) => userId))].filter((userId) => !told.has(userId));
      for (const userId of fresh) told.add(userId);
      return fresh;
    })
    .filter((turn) => turn.length > 0);
}
