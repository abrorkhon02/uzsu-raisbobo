import { randomUUID } from 'node:crypto';
import { berlinDate, isIsoDate, type Clock, type IsoDate } from '../clock';
import { singleLine } from '../text';
import { belowOf, claimLimit, covers, isPlace, mayDecide, samePlace, standing, type ClaimLimit, type FileRanks, type PositionHolder } from './rules';
import { MAX_POSITION_TITLE_CHARS, type Place, type Position, type PositionCountry, type PositionState, type PositionStore, type PositionWrites, type TitledPlace } from './types';

/** What a decision needs to know from outside the table. */
export interface PositionFacts {
  /** What the files alone name somebody, never what follows from the positions. */
  byFiles(userId: number): FileRanks;
  /** The countries whose exec groups the person is in at this moment, asked of Telegram past every cache; one that could not be asked is left out. */
  execNow(userId: number): Promise<readonly PositionCountry[]>;
}

/** The place does not fit together, or the title is too long. */
export type Unfit = { outcome: 'place' | 'title' };
/** The person already holds this place, or a higher one in the same country and team. */
type Held = { outcome: 'held' };
/** `gone`: no longer in the state the decision is about. */
export type NotDecided = { outcome: 'gone' | 'refused' };

export type PositionClaimed =
  | { outcome: 'claimed'; position: Position; replaced: string | null }
  /** The very same claim already waits. */
  | { outcome: 'waiting'; position: Position }
  | Held
  | Unfit;

/** A claim somebody makes for themselves, which the limits against flooding can turn down. */
export type PositionAsked = PositionClaimed | ClaimLimit;

/** `open`: the person does not hold the place, so the claim waits on. */
export type PositionWithdrawn = { outcome: 'withdrawn' | 'gone' | 'open' };

export type PositionConfirmed = { outcome: 'confirmed'; position: Position } | NotDecided | Held | { outcome: 'since' };
export type PositionAdjusted = PositionConfirmed | Unfit;
export type PositionDeclined = { outcome: 'declined' } | NotDecided;
export type PositionEnded = { outcome: 'ended' } | NotDecided;

/** The place as it is stored, or what does not fit. */
export function fitted(wish: TitledPlace): TitledPlace | Unfit {
  if (!isPlace(wish)) return { outcome: 'place' };
  const title = singleLine(wish.title ?? '');
  if ([...title].length > MAX_POSITION_TITLE_CHARS) return { outcome: 'title' };
  return { country: wish.country, team: wish.team, rank: wish.rank, title: title === '' ? null : title };
}

export const holds = (person: PositionHolder, place: Place): boolean => standing(person).some((position) => covers(position, place));

/** An open claim, not stored yet. */
export const newClaim = (userId: number, place: TitledPlace, at: Date): Position => ({
  ...place,
  id: randomUUID(),
  userId,
  state: 'claimed',
  source: 'claim',
  claimedBy: userId,
  claimedAt: at,
  decidedBy: null,
  decidedAt: null,
  since: null,
  endedBy: null,
  endedAt: null,
  endedWhy: null,
  adjusts: null,
});

interface Confirming {
  claim: Position;
  person: PositionHolder;
  /** The claimed place, or the one confirmed instead. */
  place: TitledPlace;
  deciderId: number;
  since: IsoDate;
  at: Date;
}

/** Writes a confirmation whose right was checked in the same transaction, and returns the position. */
export async function confirmIn(positions: PositionWrites, { claim, person, place, deciderId, since, at }: Confirming): Promise<Position> {
  // The same place from files that no longer name its holder makes room, and a lower one in the same team ends with this.
  const unlisted = person.positions.filter((position) => position.state === 'confirmed' && samePlace(position, place));
  for (const old of unlisted) await positions.change(old.id, { state: 'ended', endedBy: null, endedAt: at, endedWhy: 'unlisted' });
  for (const lower of belowOf(place, person.positions)) await positions.change(lower.id, { state: 'ended', endedBy: deciderId, endedAt: at, endedWhy: 'promoted' });
  const decided = { decidedBy: deciderId, decidedAt: at };
  const confirmed = { ...decided, state: 'confirmed', since } as const;
  if (samePlace(place, claim) && place.title === claim.title) {
    await positions.change(claim.id, confirmed);
    return { ...claim, ...confirmed };
  }
  await positions.change(claim.id, { ...decided, state: 'declined' });
  const position: Position = { ...claim, ...place, ...confirmed, id: randomUUID(), adjusts: claim.id };
  await positions.add(position);
  return position;
}

/**
 * Where a position is claimed, decided and ended. A claim gives nothing. A decision looks its decider up first and then,
 * in the transaction that writes it, reads the positions of both people again, so that nobody decides with a rank they
 * have just lost, and only one of two decisions counts.
 */
export class PositionDesk {
  constructor(
    private readonly store: PositionStore,
    private readonly facts: PositionFacts,
    private readonly clock: Clock,
  ) {}

  /** Claims a place for oneself. An open claim of the same person ends with it: there is one at most. */
  claim(userId: number, wish: TitledPlace): Promise<PositionClaimed> {
    return this.enter<never>(userId, wish, () => null);
  }

  /**
   * What a person's own form calls: `claim` within the limits against flooding, at most three claims in seven days and
   * not the same place for seven days after "Not right". The same open claim sent again is `waiting` whatever the limits.
   */
  ask(userId: number, wish: TitledPlace): Promise<PositionAsked> {
    return this.enter(userId, wish, claimLimit);
  }

  private async enter<Refusal extends object>(
    userId: number,
    wish: TitledPlace,
    limit: (own: readonly Position[], place: Place, now: Date) => Refusal | null,
  ): Promise<PositionClaimed | Refusal> {
    const place = fitted(wish);
    if ('outcome' in place) return place;
    return this.store.locked([userId], async (positions) => {
      const person = await this.holder(positions, userId);
      const own = person.positions;
      if (holds(person, place)) return { outcome: 'held' };
      const open = own.find(({ state }) => state === 'claimed');
      if (open !== undefined && samePlace(open, place) && open.title === place.title) return { outcome: 'waiting', position: open };
      const at = this.clock();
      const refusal = limit(own, place, at);
      if (refusal !== null) return refusal;
      if (open !== undefined) await positions.change(open.id, { state: 'ended', endedBy: userId, endedAt: at, endedWhy: 'replaced' });
      const position = newClaim(userId, place, at);
      await positions.add(position);
      return { outcome: 'claimed', position, replaced: open?.id ?? null };
    });
  }

  /**
   * Ends an open claim whose place its person holds by now, by this or a higher position: nothing is left to decide. It
   * gives and takes nothing, so it needs no decider.
   */
  async withdraw(id: string): Promise<PositionWithdrawn> {
    const seen = await this.store.find(id);
    if (seen?.state !== 'claimed') return { outcome: 'gone' };
    return this.store.locked([seen.userId], async (positions) => {
      const claim = await positions.find(id);
      if (claim?.state !== 'claimed') return { outcome: 'gone' };
      if (!holds(await this.holder(positions, claim.userId), claim)) return { outcome: 'open' };
      await positions.change(id, { state: 'ended', endedBy: claim.userId, endedAt: this.clock(), endedWhy: 'replaced' });
      return { outcome: 'withdrawn' };
    });
  }

  /** Confirms a claim as it stands, from `since` or from today on. */
  confirm(deciderId: number, id: string, since?: IsoDate): Promise<PositionConfirmed> {
    return this.settle(deciderId, id, null, since);
  }

  /** Confirms another place in place of the claimed one, which is declined and kept. The decider needs the right to both. */
  async adjust(deciderId: number, id: string, wish: TitledPlace, since?: IsoDate): Promise<PositionAdjusted> {
    const place = fitted(wish);
    return 'outcome' in place ? place : this.settle(deciderId, id, place, since);
  }

  decline(deciderId: number, id: string): Promise<PositionDeclined> {
    return this.decide(deciderId, id, 'claimed', [], async (positions) => {
      await positions.change(id, { state: 'declined', decidedBy: deciderId, decidedAt: this.clock() });
      return { outcome: 'declined' };
    });
  }

  /** Ends a confirmed position, with `first` in the same transaction before it; nothing is there to end when that says no. */
  end(deciderId: number, id: string, first?: (positions: PositionWrites) => Promise<boolean>): Promise<PositionEnded> {
    return this.withRight(deciderId, id, async (positions) => {
      if (first !== undefined && !(await first(positions))) return { outcome: 'gone' };
      await positions.change(id, { state: 'ended', endedBy: deciderId, endedAt: this.clock(), endedWhy: 'removed' });
      return { outcome: 'ended' };
    });
  }

  /** Runs `work` on a confirmed position in one transaction with the check that this person may give or take it now. */
  withRight<T>(deciderId: number, id: string, work: (positions: PositionWrites) => Promise<T>): Promise<T | NotDecided> {
    return this.decide(deciderId, id, 'confirmed', [], work);
  }

  private async settle(deciderId: number, id: string, wish: TitledPlace | null, since?: IsoDate): Promise<PositionConfirmed> {
    const today = berlinDate(this.clock());
    const first = since ?? today;
    if (!isIsoDate(first) || first > today) return { outcome: 'since' };
    return this.decide(deciderId, id, 'claimed', wish === null ? [] : [wish], async (positions, claim, person) => {
      const place = wish ?? claim;
      if (holds(person, place)) return { outcome: 'held' };
      return { outcome: 'confirmed', position: await confirmIn(positions, { claim, person, place, deciderId, since: first, at: this.clock() }) };
    });
  }

  /** Runs `work` when the position is in this state and the decider may give or take it, and `further` places with it. */
  private async decide<T>(
    deciderId: number,
    id: string,
    state: PositionState,
    further: readonly Place[],
    work: (positions: PositionWrites, position: Position, person: PositionHolder) => Promise<T>,
  ): Promise<T | NotDecided> {
    const seen = await this.store.find(id);
    if (seen?.state !== state) return { outcome: 'gone' };
    const inExecGroupsOf = await this.facts.execNow(deciderId);
    if (inExecGroupsOf.length === 0) return { outcome: 'refused' };
    return this.store.locked([deciderId, seen.userId], async (positions) => {
      const position = await positions.find(id);
      if (position?.state !== state) return { outcome: 'gone' };
      const decider = { ...(await this.holder(positions, deciderId)), inExecGroupsOf };
      const person = await this.holder(positions, position.userId);
      if (!mayDecide(decider, person, [position, ...further])) return { outcome: 'refused' };
      return work(positions, position, person);
    });
  }

  private async holder(positions: PositionWrites, userId: number): Promise<PositionHolder> {
    return { userId, files: this.facts.byFiles(userId), positions: await positions.of(userId) };
  }
}
