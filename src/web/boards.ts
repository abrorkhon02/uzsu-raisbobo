import type { Clock } from '../clock';
import { CALLED_OFF_STATE_TYPES, LinearError, type LinearClient, type LinearState, type TeamBoard } from '../linear/types';

/** How long one read of a board serves everybody at least, and for each point it cost: a board looked at all the time takes 300,000 points an hour. */
const COPY_MS = 30_000;
const COPY_MS_PER_POINT = 12;
/** How long the next look past the copy waits after the last. */
const FRESH_MS = 5_000;
const OPEN_MAX = 500;
const DONE_MAX = 50;
const DONE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * What the boards may take together within an hour: a third of the 3,000,000 points Linear gives an API key. A request of
 * theirs costs more than 1,700 points, so they stay under a third of its 2,500 requests too.
 */
const HOUR_POINTS = 1_000_000;
/** As far as a board is read again for its age alone; what is left is for boards that were changed here or never read. */
const AGE_POINTS = 700_000;
/** What one board may take of them, and as far as it is read past its copy on request. */
const TEAM_POINTS = 500_000;
const FRESH_POINTS = 150_000;
/** What a read is counted as until it is known. */
const USUAL_POINTS = 4_000;

/** The order Linear puts the groups of columns in; a state's own position counts within its group. */
const TYPE_ORDER = ['triage', 'backlog', 'unstarted', 'started', 'completed'];
const groupOf = ({ type }: LinearState): number => (TYPE_ORDER.includes(type) ? TYPE_ORDER.indexOf(type) : TYPE_ORDER.length);

/** The columns of a board in Linear's order, without canceled and duplicate. */
export const boardColumns = (states: readonly LinearState[]): LinearState[] =>
  states.filter(({ type }) => !CALLED_OFF_STATE_TYPES.includes(type)).sort((a, b) => groupOf(a) - groupOf(b) || a.position - b.position);

/** A board as it was read `at` that moment, the same for every reader. */
export interface BoardCopy {
  at: Date;
  board: TeamBoard;
}

/** A copy with when it was last looked past. `changed`: a task of it was changed here since. */
interface HeldCopy extends BoardCopy {
  tried: number;
  changed?: true;
}

/**
 * The boards read lately, one copy a team, in memory. It knows no reader: who may see a board is asked before it is. Reads
 * are paid from an allowance of the hour; once that is spent the last copy is given, whose `at` tells its age.
 */
export class Boards {
  private readonly copies = new Map<string, HeldCopy>();
  private readonly running = new Map<string, Promise<BoardCopy>>();
  /** The reads of the last hour, the oldest first. */
  private spent: { teamId: string; at: number; points: number }[] = [];

  constructor(
    private readonly linear: Pick<LinearClient, 'teamBoard'>,
    private readonly clock: Clock,
  ) {}

  /** The copy of this team, or one read for everybody who asks meanwhile. `fresh` looks past the copy, once in five seconds a team. */
  read(teamId: string, fresh: boolean): Promise<BoardCopy> {
    const now = this.clock().getTime();
    const copy = this.copies.get(teamId);
    if (copy !== undefined && !this.isDue(teamId, copy, fresh, now)) return Promise.resolve(copy);
    const running = this.running.get(teamId);
    if (running !== undefined) return running;
    if (!this.mayPay(teamId, now, copy === undefined || copy.changed === true ? HOUR_POINTS : AGE_POINTS, TEAM_POINTS)) {
      return copy === undefined ? Promise.reject(new LinearError('the boards took their share of the hour', 'RATE_LIMITED')) : Promise.resolve(copy);
    }
    if (copy !== undefined) copy.tried = now;
    const paid = { teamId, at: now, points: copy?.board.points ?? USUAL_POINTS };
    this.spent.push(paid);
    const reading: Promise<BoardCopy> = this.load(teamId)
      .then((read) => {
        paid.points = read.board.points;
        // One that a change overtook answers whoever asked before it, and is no copy.
        if (this.running.get(teamId) === reading) this.keep(teamId, read);
        return read;
      })
      .finally(() => {
        if (this.running.get(teamId) === reading) this.running.delete(teamId);
      });
    this.running.set(teamId, reading);
    return reading;
  }

  /** A task of this team was changed here, or of any team: the next look reads it again, also when a read is under way. */
  changed(teamId?: string): void {
    for (const id of teamId === undefined ? [...this.copies.keys(), ...this.running.keys()] : [teamId]) {
      const copy = this.copies.get(id);
      if (copy !== undefined) copy.changed = true;
      this.running.delete(id);
    }
  }

  private isDue(teamId: string, copy: HeldCopy, fresh: boolean, now: number): boolean {
    if (copy.changed === true || now - copy.at.getTime() >= Math.max(COPY_MS, copy.board.points * COPY_MS_PER_POINT)) return true;
    return fresh && now - copy.tried >= FRESH_MS && this.mayPay(teamId, now, AGE_POINTS, FRESH_POINTS);
  }

  /** Whether the reads of the last hour leave room for one more, those of all boards and those of this one. */
  private mayPay(teamId: string, now: number, all: number, team: number): boolean {
    this.spent = this.spent.filter(({ at }) => now - at < HOUR_MS);
    const sum = (reads: readonly { points: number }[]): number => reads.reduce((total, { points }) => total + points, 0);
    return sum(this.spent) < all && sum(this.spent.filter((read) => read.teamId === teamId)) < team;
  }

  private async load(teamId: string): Promise<BoardCopy> {
    const at = this.clock();
    return { at, board: await this.linear.teamBoard(teamId, { doneSince: new Date(at.getTime() - DONE_DAYS * DAY_MS).toISOString(), openLimit: OPEN_MAX, doneLimit: DONE_MAX }) };
  }

  /** Copies of the last hour stay, for the time when the allowance is spent. */
  private keep(teamId: string, read: BoardCopy): void {
    for (const [id, { at }] of this.copies) if (read.at.getTime() - at.getTime() >= HOUR_MS) this.copies.delete(id);
    this.copies.set(teamId, { ...read, tried: read.at.getTime() });
  }
}
