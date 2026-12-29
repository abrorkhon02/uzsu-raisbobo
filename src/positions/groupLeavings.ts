import type { AccessGroup, GroupCountry } from '../accessRegister';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { decidersOf } from './deciders';
import type { Leaving, LeavingStarted } from './leaving';
import type { LeavingRights } from './leavingRights';
import { highestOf, standing, type PositionDecider } from './rules';
import type { TeamGroups } from './teamGroups';
import { POSITION_COUNTRIES, type PositionStore } from './types';

/** Whoever is back by then has not left. */
export const BACK_IN_MS = 10 * 60 * 1000;
/** After this an unanswered question is asked once more, and after as long again it is over. */
export const ASK_AGAIN_MS = 2 * 24 * 60 * 60 * 1000;
/** For this long somebody nearer is waited for of whom Telegram does not say what they may do. */
const DOUBT_MS = 60 * 60 * 1000;

/** `waiting`: not asked yet. `again`: asked for the second and last time. `over`: nothing to ask any more, or never answered. */
export type GroupLeavingState = 'waiting' | 'asked' | 'again' | 'answered' | 'over';

/** Somebody with a position who left a group of its country. */
export interface GroupLeaving {
  id: string;
  userId: number;
  country: GroupCountry;
  chatId: number;
  leftAt: Date;
  state: GroupLeavingState;
  /** Of the last question: to whom it went, null when nobody could be reached, and when. */
  askedTo: number | null;
  askedAt: Date | null;
}

export interface GroupLeavingStore {
  find(id: string): Promise<GroupLeaving | null>;
  /** Those that are not answered or over, the oldest first. */
  open(): Promise<GroupLeaving[]>;
  /** Starts one, or waits anew on one nobody was asked about yet; nothing beside one that was asked about. */
  left(leaving: Pick<GroupLeaving, 'userId' | 'country' | 'chatId' | 'leftAt'>): Promise<void>;
  /** Moves it on from exactly what was read; false when somebody else has moved it meanwhile. */
  move(from: GroupLeaving, to: Partial<Pick<GroupLeaving, 'state' | 'askedTo' | 'askedAt'>>): Promise<boolean>;
}

/** Asks one person "Has … left UzSU?"; false when that certainly did not arrive. */
export type AskLeft = (to: number, question: Pick<GroupLeaving, 'id' | 'userId' | 'country'>) => Promise<boolean>;

export interface GroupLeavingsDeps {
  store: GroupLeavingStore;
  positions: PositionStore;
  rights: LeavingRights;
  leaving: Pick<Leaving, 'leave'>;
  groups: Pick<TeamGroups, 'isIn'>;
  /** The groups of the register. */
  known: () => readonly AccessGroup[];
  /** Everybody who may be above somebody. */
  execs: () => readonly number[];
  owner: number | undefined;
  ask: AskLeft;
  clock: Clock;
  logger: Logger;
}

/** `stays`: still in UzSU. `gone`: nothing is asked any more. The others are those of a leaving. */
export type GroupLeavingAnswered = LeavingStarted | { outcome: 'stays' | 'gone' | 'refused' | 'unknown' | 'last_leadership' };

/**
 * Somebody with a position left a group: whoever is nearest above them is asked once whether they left UzSU, and once more
 * when that stays unanswered. Nothing ends by itself.
 */
export class GroupLeavings {
  constructor(private readonly deps: GroupLeavingsDeps) {}

  /** One leaving may arrive as two updates. */
  async left(chatId: number, userId: number): Promise<void> {
    const group = this.deps.known().find((each) => each.chatId === chatId);
    const country = group === undefined || group.branch === 'Global' ? undefined : (group.branch ?? group.country);
    if (country === undefined || userId === this.deps.owner || !(await this.holds({ userId, country }))) return;
    await this.deps.store.left({ userId, country, chatId, leftAt: this.deps.clock() });
  }

  async tick(): Promise<void> {
    const { store, logger } = this.deps;
    for (const row of await store.open()) await this.goOn(row).catch((error: unknown) => logError(logger, error, 'group_leaving_failed'));
  }

  /** The question while it can be answered, for the card that "Left" opens; null once it is over. */
  async waiting(id: string): Promise<Pick<GroupLeaving, 'userId' | 'country'> | null> {
    const row = await this.deps.store.find(id);
    return row !== null && (row.state === 'asked' || row.state === 'again') ? { userId: row.userId, country: row.country } : null;
  }

  /** The answer of whoever may end the positions now; `left` ends them. */
  async answer(actor: number, id: string, left: boolean, departureId?: string): Promise<GroupLeavingAnswered> {
    const { store, rights, positions, leaving } = this.deps;
    const row = await store.find(id);
    if (row === null || (row.state !== 'asked' && row.state !== 'again')) return { outcome: 'gone' };
    let answered: GroupLeavingAnswered;
    if (left) answered = await leaving.leave(actor, row.userId, row.country, departureId);
    else {
      const { right } = rights.judge(await rights.ask(actor), row.userId, row.country, await positions.all());
      answered = { outcome: right === 'allowed' ? 'stays' : right };
    }
    if (answered.outcome === 'gone') await store.move(row, { state: 'over' });
    if (answered.outcome === 'stays' || answered.outcome === 'leaving' || answered.outcome === 'under_way') await store.move(row, { state: 'answered' });
    this.deps.logger.info({ event: 'group_leaving_answer', left, outcome: answered.outcome }, 'answer about a leaving');
    return answered;
  }

  private async goOn(row: GroupLeaving): Promise<void> {
    const { store, groups, clock } = this.deps;
    const due = row.askedAt === null ? row.leftAt.getTime() + BACK_IN_MS : row.askedAt.getTime() + ASK_AGAIN_MS;
    if (clock().getTime() < due) return;
    const inside = row.state === 'again' ? true : await groups.isIn(row.chatId, row.userId);
    if (inside === null) return;
    if (inside || !(await this.holds(row))) await store.move(row, { state: 'over' });
    else await this.ask(row, due);
  }

  /** Stored before it is sent, so that a stop in between asks nobody twice. */
  private async ask(row: GroupLeaving, due: number): Promise<void> {
    const { store, clock, logger } = this.deps;
    const { nearest, sure } = await this.above(row);
    const now = clock();
    if (!sure && now.getTime() < due + DOUBT_MS) return;
    const state = row.state === 'waiting' ? 'asked' : 'again';
    let at = row;
    let reached = false;
    for (const askedTo of [...nearest, null]) {
      const next = { state, askedTo, askedAt: now } as const;
      if (!(await store.move(at, next))) return;
      at = { ...at, ...next };
      reached = askedTo !== null && (await this.deps.ask(askedTo, { id: row.id, userId: row.userId, country: row.country }));
      if (reached) break;
    }
    logger.info({ event: 'group_leaving_asked', state, reached }, 'question about a leaving');
  }

  /** Who may end every position of the person there, the nearest first; not `sure` while Telegram does not say it of somebody. */
  private async above({ userId, country }: GroupLeaving): Promise<{ nearest: number[]; sure: boolean }> {
    const { rights, positions, execs, owner } = this.deps;
    const rows = await positions.all();
    const people: PositionDecider[] = [];
    let sure = true;
    for (const exec of new Set([...execs(), ...(owner === undefined ? [] : [owner])])) {
      // Telegram is asked only about those who could.
      if (rights.judge({ userId: exec, inExecGroupsOf: POSITION_COUNTRIES, unsure: false }, userId, country, rows).right !== 'allowed') continue;
      const asked = await rights.ask(exec);
      const { right } = rights.judge(asked, userId, country, rows);
      if (right === 'unknown') sure = false;
      if (right === 'allowed') people.push({ ...(await rights.read(exec, positions)), inExecGroupsOf: asked.inExecGroupsOf });
    }
    const person = await rights.read(userId, positions);
    const place = highestOf(standing(person).filter((position) => position.country === country));
    return { nearest: place === null ? [] : decidersOf(place, person, people).flat(), sure };
  }

  private async holds({ userId, country }: Pick<GroupLeaving, 'userId' | 'country'>): Promise<boolean> {
    const { rights, positions } = this.deps;
    return standing(await rights.read(userId, positions)).some((position) => position.country === country);
  }
}
