import type { NewNudge, Nudge, NudgeAdded, NudgeDropReason, NudgeStore } from '../../src/nudges/types';

/** In-memory NudgeStore with the same rules as the database. */
export class MemoryNudgeStore implements NudgeStore {
  readonly rows: Nudge[] = [];

  private onDay(userId: number, day: string): Nudge[] {
    return this.rows.filter((row) => row.userId === userId && row.day === day && ['waiting', 'claimed', 'sent'].includes(row.state));
  }

  add(nudge: NewNudge, most: number): Promise<NudgeAdded> {
    const held = this.onDay(nudge.userId, nudge.day);
    if (this.rows.some((row) => row.batch === nudge.batch && row.userId === nudge.userId && row.issueId === nudge.issueId)) return Promise.resolve('exists');
    if (held.some((row) => row.issueId === nudge.issueId)) return Promise.resolve('same_day');
    if (held.length >= most) return Promise.resolve('full');
    this.rows.push({ ...nudge, state: 'waiting', reason: null });
    return Promise.resolve('added');
  }

  countDay(userId: number, day: string): Promise<number> {
    return Promise.resolve(this.onDay(userId, day).length);
  }

  heldIssues(userId: number, day: string): Promise<Set<string>> {
    return Promise.resolve(new Set(this.onDay(userId, day).map((row) => row.issueId)));
  }

  sentIssues(userId: number, day: string): Promise<Set<string>> {
    return Promise.resolve(new Set(this.onDay(userId, day).filter((row) => row.state !== 'waiting').map((row) => row.issueId)));
  }

  due(now: Date): Promise<Nudge[]> {
    return Promise.resolve(this.rows.filter((row) => row.state === 'waiting' && row.dueAt <= now).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()).map((row) => ({ ...row })));
  }

  claim(id: string): Promise<boolean> {
    const row = this.rows.find((each) => each.id === id);
    if (row?.state !== 'waiting') return Promise.resolve(false);
    row.state = 'claimed';
    return Promise.resolve(true);
  }

  settle(id: string, state: 'waiting' | 'sent' | 'dropped', reason?: NudgeDropReason): Promise<boolean> {
    const row = this.rows.find((each) => each.id === id);
    if (row?.state !== 'waiting' && row?.state !== 'claimed') return Promise.resolve(false);
    Object.assign(row, { state, reason: reason ?? null });
    return Promise.resolve(true);
  }

  move(id: string, day: string, dueAt: Date): Promise<boolean> {
    const row = this.rows.find((each) => each.id === id);
    if (row?.state !== 'waiting') return Promise.resolve(true);
    if (this.onDay(row.userId, day).some((other) => other.id !== id && other.issueId === row.issueId)) return Promise.resolve(false);
    Object.assign(row, { day, dueAt });
    return Promise.resolve(true);
  }

  listWaiting(askerId: number): Promise<Nudge[]> {
    return Promise.resolve(this.rows.filter((row) => row.askerId === askerId && row.state === 'waiting').sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()).map((row) => ({ ...row })));
  }

  waitingOf(userId: number): Promise<Nudge[]> {
    return Promise.resolve(this.rows.filter((row) => row.state === 'waiting' && (row.userId === userId || row.askerId === userId)).map((row) => ({ ...row })));
  }

  end(id: string, reason: NudgeDropReason): Promise<boolean> {
    const row = this.rows.find((each) => each.id === id);
    if (row?.state !== 'waiting') return Promise.resolve(false);
    Object.assign(row, { state: 'dropped', reason });
    return Promise.resolve(true);
  }

  batch(askerId: number, batch: string): Promise<Nudge[]> {
    return Promise.resolve(this.rows.filter((row) => row.askerId === askerId && row.batch === batch).sort((a, b) => a.name.localeCompare(b.name, 'en')).map((row) => ({ ...row })));
  }

  cancel(askerId: number, which: { batch: string } | { id: string }): Promise<Nudge[]> {
    const taken = this.rows.filter((row) => row.askerId === askerId && row.state === 'waiting' && ('batch' in which ? row.batch === which.batch : row.id === which.id));
    for (const row of taken) row.state = 'canceled';
    return Promise.resolve(taken.map((row) => ({ ...row })));
  }

  closeInterrupted(): Promise<number> {
    const claimed = this.rows.filter((row) => row.state === 'claimed');
    for (const row of claimed) row.state = 'sent';
    return Promise.resolve(claimed.length);
  }

  purge(before: string): Promise<number> {
    const old = this.rows.filter((row) => row.day < before && row.state !== 'waiting');
    for (const row of old) this.rows.splice(this.rows.indexOf(row), 1);
    return Promise.resolve(old.length);
  }
}
