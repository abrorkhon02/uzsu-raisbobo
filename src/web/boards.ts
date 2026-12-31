import type { Clock } from '../clock';
import { CALLED_OFF_STATE_TYPES, type LinearClient, type LinearState, type TeamBoard } from '../linear/types';

/** How long one read of a board serves everybody. */
const COPY_MS = 30_000;
/** How long the next look past the copy waits after the last. */
const FRESH_MS = 5_000;
const OPEN_MAX = 500;
const DONE_MAX = 50;
const DONE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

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

/** The boards read lately, one copy a team, in memory. It knows no reader: who may see a board is asked before it is. */
export class Boards {
  private readonly copies = new Map<string, BoardCopy & { tried: number }>();
  private readonly running = new Map<string, Promise<BoardCopy>>();

  constructor(
    private readonly linear: Pick<LinearClient, 'teamBoard'>,
    private readonly clock: Clock,
  ) {}

  /** The copy of this team, or one read for everybody who asks meanwhile. `fresh` looks past the copy, once in five seconds a team. */
  read(teamId: string, fresh: boolean): Promise<BoardCopy> {
    const now = this.clock().getTime();
    const copy = this.copies.get(teamId);
    if (copy !== undefined && now - copy.at.getTime() < COPY_MS && (!fresh || now - copy.tried < FRESH_MS)) return Promise.resolve(copy);
    const running = this.running.get(teamId);
    if (running !== undefined) return running;
    if (copy !== undefined) copy.tried = now;
    const reading: Promise<BoardCopy> = this.load(teamId)
      .then((read) => {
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
      this.copies.delete(id);
      this.running.delete(id);
    }
  }

  private async load(teamId: string): Promise<BoardCopy> {
    const at = this.clock();
    return { at, board: await this.linear.teamBoard(teamId, { doneSince: new Date(at.getTime() - DONE_DAYS * DAY_MS).toISOString(), openLimit: OPEN_MAX, doneLimit: DONE_MAX }) };
  }

  private keep(teamId: string, read: BoardCopy): void {
    for (const [id, { at }] of this.copies) if (read.at.getTime() - at.getTime() >= COPY_MS) this.copies.delete(id);
    this.copies.set(teamId, { ...read, tried: read.at.getTime() });
  }
}
