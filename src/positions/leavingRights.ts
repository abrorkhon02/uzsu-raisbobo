import type { LookupLog } from '../access';
import type { Departure } from './departures';
import { endedBy } from './departures';
import { decidesFrom, mayDecide, reachedFrom, standing, type FileRanks, type PositionDecider, type PositionHolder } from './rules';
import { POSITION_COUNTRIES, type Position, type PositionCountry, type PositionReads } from './types';

/** What a departure needs to know of rights from outside the table. */
export interface LeavingFacts {
  byFiles(userId: number): FileRanks;
  /** The countries whose exec groups the person is in now, asked of Telegram past every cache; `log` says when it did not answer for one. */
  execNow(userId: number, log: LookupLog): Promise<readonly PositionCountry[]>;
}

/** What Telegram said of somebody who wants to end or give back places. */
export interface Asked {
  userId: number;
  inExecGroupsOf: readonly PositionCountry[];
  /** Telegram did not answer for every group, so a "no" may be wrong. */
  unsure: boolean;
}

/** `unknown`: refused only as far as Telegram answered. */
export type LeavingRight = 'allowed' | 'refused' | 'unknown';
/** `last_leadership`: nobody else leads the branch, so only the owner may. `gone`: no position there. */
export type LeavingJudged = { right: LeavingRight | 'last_leadership' | 'gone'; held: Position[] };

export class LeavingRights {
  constructor(private readonly facts: LeavingFacts) {}

  async ask(userId: number): Promise<Asked> {
    const log: LookupLog = { failed: false };
    const inExecGroupsOf = await this.facts.execNow(userId, log);
    return { userId, inExecGroupsOf, unsure: log.failed };
  }

  /** Whether this person may end everything the other holds in the country. `rows` are all positions of everybody. */
  judge(asked: Asked, userId: number, country: PositionCountry, rows: readonly Position[]): LeavingJudged {
    const person = this.holder(userId, rows);
    const held = person.positions.filter((position) => position.state === 'confirmed' && position.country === country);
    if (held.length === 0) return { right: 'gone', held };
    const decider = this.decider(asked, rows);
    // Nothing in the table ends the rights of the owner, so nobody ends the owner.
    if (person.files.owner) return { right: 'refused', held };
    if (!mayDecide(decider, person, held)) return { right: asked.unsure ? 'unknown' : 'refused', held };
    if (!decider.files.owner && held.some(({ rank }) => rank === 'leadership') && !this.ledBeside(userId, country, rows)) return { right: 'last_leadership', held };
    return { right: 'allowed', held };
  }

  /** The same for a departure under way, whose positions have ended by now: over the places it ended. */
  async stillMay(asked: Asked, { userId, steps }: Pick<Departure, 'userId' | 'steps'>, positions: PositionReads): Promise<LeavingRight> {
    const person = await this.read(userId, positions);
    const places = endedBy({ steps }, person.positions);
    const decider = { ...(await this.read(asked.userId, positions)), inExecGroupsOf: asked.inExecGroupsOf };
    if (places.length > 0 && !person.files.owner && mayDecide(decider, person, places)) return 'allowed';
    return asked.unsure ? 'unknown' : 'refused';
  }

  /** Whether they started the departure themselves, or stand above whoever did, by the table or by the files; whoever did and holds nothing any more has everybody above. */
  async overStarter(asked: Asked, { startedBy }: Pick<Departure, 'startedBy'>, positions: PositionReads): Promise<boolean> {
    if (asked.userId === startedBy) return true;
    const decider = { ...(await this.read(asked.userId, positions)), inExecGroupsOf: asked.inExecGroupsOf };
    if (decider.files.owner) return asked.inExecGroupsOf.length > 0;
    const starter = await this.read(startedBy, positions);
    if (starter.files.owner) return false;
    // Whether the starter is in an exec group now takes nothing from the place they hold.
    const places = [...standing(starter), ...decidesFrom({ ...starter, inExecGroupsOf: POSITION_COUNTRIES })];
    return places.length === 0 || places.some((place) => reachedFrom(decider, starter, place).length > 0);
  }

  async read(userId: number, positions: PositionReads): Promise<PositionHolder> {
    return { userId, files: this.facts.byFiles(userId), positions: await positions.of(userId) };
  }

  private ledBeside(userId: number, country: PositionCountry, rows: readonly Position[]): boolean {
    const others = new Set(rows.filter((row) => row.userId !== userId && row.country === country && row.rank === 'leadership').map((row) => row.userId));
    return [...others].some((other) => standing(this.holder(other, rows)).some((place) => place.country === country && place.rank === 'leadership'));
  }

  private holder(userId: number, rows: readonly Position[]): PositionHolder {
    return { userId, files: this.facts.byFiles(userId), positions: rows.filter((row) => row.userId === userId) };
  }

  private decider({ userId, inExecGroupsOf }: Asked, rows: readonly Position[]): PositionDecider {
    return { ...this.holder(userId, rows), inExecGroupsOf };
  }
}
