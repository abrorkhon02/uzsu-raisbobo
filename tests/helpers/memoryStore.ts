import { MemoryReminderStore } from './memoryReminderStore';
import type { MailWatchState } from '../../src/mail/types';
import type { ActionLogEntry, ApplicationCursor, KnowledgePage, NewPendingAction, PendingAction, Store, UsageEntry } from '../../src/store/types';

/** In-memory Store with the same rules as the database. */
export class MemoryStore extends MemoryReminderStore implements Store {
  readonly pending = new Map<string, PendingAction>();
  readonly actionLog: ActionLogEntry[] = [];
  readonly usage: UsageEntry[] = [];

  createPending(action: NewPendingAction): Promise<void> {
    if (this.pending.has(action.id)) return Promise.reject(new Error('duplicate id'));
    this.pending.set(action.id, {
      ...action,
      payload: structuredClone(action.payload),
      cardMessageId: null,
      state: 'pending',
      claimedAt: null,
      resolvedAt: null,
    });
    return Promise.resolve();
  }

  setCardMessage(id: string, messageId: number): Promise<void> {
    const row = this.pending.get(id);
    if (!row) return Promise.reject(new Error('unknown action'));
    row.cardMessageId = messageId;
    return Promise.resolve();
  }

  deletePending(id: string): Promise<void> {
    this.pending.delete(id);
    return Promise.resolve();
  }

  getPending(id: string): Promise<PendingAction | null> {
    const row = this.pending.get(id);
    return Promise.resolve(row ? { ...row, payload: structuredClone(row.payload) } : null);
  }

  private transition(id: string, when: (row: PendingAction) => boolean, change: Partial<PendingAction>): Promise<boolean> {
    const row = this.pending.get(id);
    if (!row || !when(row)) return Promise.resolve(false);
    Object.assign(row, change);
    return Promise.resolve(true);
  }

  claimPending(id: string, now: Date): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'pending' && r.expiresAt > now, { state: 'running', claimedAt: now });
  }

  interruptPending(id: string, now: Date): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'running', { state: 'interrupted', resolvedAt: now, payload: {} });
  }

  runningClaimedBefore(cutoff: Date): Promise<PendingAction[]> {
    const rows = [...this.pending.values()]
      .filter((r) => r.state === 'running' && (r.claimedAt === null || r.claimedAt <= cutoff))
      .map((r) => ({ ...r, payload: structuredClone(r.payload) }));
    return Promise.resolve(rows);
  }

  async finishPending(id: string, outcome: 'done' | 'failed' | 'cancelled', now: Date): Promise<void> {
    await this.transition(id, (r) => r.state === 'running', { state: outcome, resolvedAt: now });
  }

  async clearPayload(id: string): Promise<void> {
    await this.transition(id, () => true, { payload: {} });
  }

  cancelPending(id: string, now: Date): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'pending' && r.expiresAt > now, { state: 'cancelled', resolvedAt: now, payload: {} });
  }

  expirePending(id: string, now: Date): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'pending' && r.expiresAt <= now, { state: 'expired', resolvedAt: now, payload: {} });
  }

  duePendingExpiries(now: Date): Promise<PendingAction[]> {
    const due = [...this.pending.values()]
      .filter((r) => r.state === 'pending' && r.expiresAt <= now)
      .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
      .map((r) => ({ ...r, payload: structuredClone(r.payload) }));
    return Promise.resolve(due);
  }

  purgePending(resolvedBefore: Date, createdBefore: Date): Promise<number> {
    let count = 0;
    for (const [id, row] of this.pending) {
      if ((row.resolvedAt !== null && row.resolvedAt <= resolvedBefore) || row.createdAt <= createdBefore) {
        this.pending.delete(id);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  logAction(entry: ActionLogEntry): Promise<void> {
    this.actionLog.push({ ...entry });
    return Promise.resolve();
  }

  recordUsage(entry: UsageEntry): Promise<void> {
    this.usage.push({ ...entry });
    return Promise.resolve();
  }

  costSince(since: Date): Promise<number> {
    return Promise.resolve(this.usage.filter((u) => u.at >= since).reduce((sum, u) => sum + u.costMicroUsd, 0));
  }

  /** Every job run by key, with its state; finishedAt is set only when finished. */
  readonly jobRuns = new Map<string, { status: 'running' | 'failed' | 'finished'; claimedAt: Date; finishedAt: Date | null }>();

  claimJobRun(key: string, at: Date): Promise<boolean> {
    if (this.jobRuns.has(key)) return Promise.resolve(false);
    this.jobRuns.set(key, { status: 'running', claimedAt: at, finishedAt: null });
    return Promise.resolve(true);
  }

  retryJobRun(key: string, at: Date): Promise<boolean> {
    const row = this.jobRuns.get(key);
    if (row?.status !== 'failed') return Promise.resolve(false);
    row.status = 'running';
    row.claimedAt = at;
    return Promise.resolve(true);
  }

  finishJobRun(key: string, at: Date): Promise<void> {
    const row = this.jobRuns.get(key);
    if (row?.status === 'running') {
      row.status = 'finished';
      row.finishedAt = at;
    }
    return Promise.resolve();
  }

  failJobRun(key: string): Promise<void> {
    const row = this.jobRuns.get(key);
    if (row?.status === 'running') row.status = 'failed';
    return Promise.resolve();
  }

  releaseInterruptedJobRuns(): Promise<number> {
    let count = 0;
    for (const [key, row] of this.jobRuns) {
      if (row.status === 'running') {
        this.jobRuns.delete(key);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  readonly knowledgePages = new Map<string, KnowledgePage>();

  listKnowledgePages(): Promise<KnowledgePage[]> {
    return Promise.resolve([...this.knowledgePages.values()].map((page) => ({ ...page })));
  }

  upsertKnowledgePage(page: KnowledgePage): Promise<void> {
    this.knowledgePages.set(page.id, { ...page });
    return Promise.resolve();
  }

  deleteKnowledgePages(ids: readonly string[]): Promise<void> {
    for (const id of ids) this.knowledgePages.delete(id);
    return Promise.resolve();
  }

  readonly mailCursors = new Map<string, MailWatchState>();

  getMailCursor(label: string): Promise<MailWatchState | null> {
    const cursor = this.mailCursors.get(label);
    return Promise.resolve(cursor ? { ...cursor } : null);
  }

  setMailCursor(label: string, state: MailWatchState): Promise<void> {
    this.mailCursors.set(label, { ...state });
    return Promise.resolve();
  }

  applicationCursor: ApplicationCursor | null = null;

  getApplicationCursor(): Promise<ApplicationCursor | null> {
    return Promise.resolve(this.applicationCursor ? { ...this.applicationCursor } : null);
  }

  setApplicationCursor(cursor: ApplicationCursor): Promise<void> {
    this.applicationCursor = { ...cursor };
    return Promise.resolve();
  }
}
