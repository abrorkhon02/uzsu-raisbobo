import type { MailCursor } from '../../src/mail/types';
import type { ActionLogEntry, KnowledgePage, NewPendingAction, PendingAction, Store, UsageEntry } from '../../src/store/types';

/** In-memory Store with the same rules as the database. */
export class MemoryStore implements Store {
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

  readonly briefRuns = new Map<string, Date>();

  claimBriefRun(date: string, at: Date): Promise<boolean> {
    if (this.briefRuns.has(date)) return Promise.resolve(false);
    this.briefRuns.set(date, at);
    return Promise.resolve(true);
  }

  releaseBriefRun(date: string): Promise<void> {
    this.briefRuns.delete(date);
    return Promise.resolve();
  }

  readonly knowledgePages = new Map<string, KnowledgePage>();
  /** The Berlin date of each claimed sync, with its finish time; null until finished. */
  readonly knowledgeSyncs = new Map<string, Date | null>();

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

  claimKnowledgeSync(date: string): Promise<boolean> {
    if (this.knowledgeSyncs.has(date)) return Promise.resolve(false);
    this.knowledgeSyncs.set(date, null);
    return Promise.resolve(true);
  }

  finishKnowledgeSync(date: string, at: Date): Promise<void> {
    if (this.knowledgeSyncs.has(date)) this.knowledgeSyncs.set(date, at);
    return Promise.resolve();
  }

  releaseKnowledgeSync(date: string): Promise<void> {
    this.knowledgeSyncs.delete(date);
    return Promise.resolve();
  }

  readonly mailCursors = new Map<string, MailCursor>();
  readonly mailWatchRuns = new Set<string>();

  getMailCursor(label: string): Promise<MailCursor | null> {
    const cursor = this.mailCursors.get(label);
    return Promise.resolve(cursor ? { ...cursor } : null);
  }

  setMailCursor(label: string, cursor: MailCursor): Promise<void> {
    this.mailCursors.set(label, { ...cursor });
    return Promise.resolve();
  }

  claimMailWatchRun(slot: string): Promise<boolean> {
    if (this.mailWatchRuns.has(slot)) return Promise.resolve(false);
    this.mailWatchRuns.add(slot);
    return Promise.resolve(true);
  }

  releaseMailWatchRun(slot: string): Promise<void> {
    this.mailWatchRuns.delete(slot);
    return Promise.resolve();
  }
}
