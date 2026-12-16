import { randomUUID } from 'node:crypto';
import { MemoryReminderStore } from './memoryReminderStore';
import { tokenize } from '../../src/knowledge/index';
import type { MailWatchState } from '../../src/mail/types';
import type {
  ActionFactOutcome,
  ActionFactSave,
  ActionLogEntry,
  ApplicationCursor,
  ApplicationCursorPosition,
  ApplicationDelivery,
  ApplicationDeliveryStatus,
  ApplicationScanResult,
  ChatMessageQuery,
  ChatAnswerOf,
  ChatMessageRecord,
  ChatContextQuery,
  ChatContextRow,
  DueDeletion,
  JobRunStatus,
  KnowledgePage,
  KnowledgeWorkspace,
  MemberRecord,
  MemberRequestOutcome,
  NewApplicationDelivery,
  NewMemberJoin,
  NewPendingAction,
  NewSavedFact,
  PendingAction,
  SavedFact,
  SavedFactQuery,
  Store,
  SpendPool,
  UsageEntry,
} from '../../src/store/types';

/** In-memory Store with the same rules as the database. */
export class MemoryStore extends MemoryReminderStore implements Store {
  readonly pending = new Map<string, PendingAction>();
  readonly actionLog: ActionLogEntry[] = [];
  readonly usage: UsageEntry[] = [];
  /** Member requests by "<telegramUserId>:<day>". */
  readonly memberUsage = new Map<string, { telegramUserId: number; day: string; requests: number; cappedNotice: boolean }>();
  readonly members = new Map<number, MemberRecord>();
  readonly deletions = new Map<number, DueDeletion>();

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

  costSince(since: Date, pool: SpendPool): Promise<number> {
    return Promise.resolve(this.usage.filter((u) => u.at >= since && u.pool === pool).reduce((sum, u) => sum + u.costMicroUsd, 0));
  }

  takeMemberRequest(telegramUserId: number, day: string, limit: number): Promise<MemberRequestOutcome> {
    const key = `${telegramUserId}:${day}`;
    const row = this.memberUsage.get(key);
    if (!row) {
      this.memberUsage.set(key, { telegramUserId, day, requests: 1, cappedNotice: false });
      return Promise.resolve('counted');
    }
    if (row.requests < limit) {
      row.requests += 1;
      return Promise.resolve('counted');
    }
    if (row.cappedNotice) return Promise.resolve('silent');
    row.cappedNotice = true;
    return Promise.resolve('capped');
  }

  countMemberUsersOn(day: string): Promise<number> {
    return Promise.resolve([...this.memberUsage.values()].filter((row) => row.day === day).length);
  }

  pruneMemberUsage(beforeDay: string): Promise<number> {
    let count = 0;
    for (const [key, row] of this.memberUsage) {
      if (row.day < beforeDay) {
        this.memberUsage.delete(key);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  /** Every job run by key, with its state; finishedAt is set only when finished. */
  readonly jobRuns = new Map<string, { status: JobRunStatus; claimedAt: Date; finishedAt: Date | null }>();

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

  jobRunStatus(key: string): Promise<JobRunStatus | null> {
    return Promise.resolve(this.jobRuns.get(key)?.status ?? null);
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

  upsertKnowledgePage(page: KnowledgePage): Promise<boolean> {
    const current = this.knowledgePages.get(page.id);
    if (current !== undefined && current.workspace !== page.workspace) return Promise.resolve(false);
    this.knowledgePages.set(page.id, { ...page });
    return Promise.resolve(true);
  }

  deleteKnowledgePages(workspace: KnowledgeWorkspace, ids: readonly string[]): Promise<void> {
    for (const id of ids) if (this.knowledgePages.get(id)?.workspace === workspace) this.knowledgePages.delete(id);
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

  private failures = new Set<string>();

  /** The next call of the method rejects once with 'db down', before changing anything. */
  failNext(method: 'beginApplicationAlerts' | 'recordApplicationScan'): void {
    this.failures.add(method);
  }

  private tripped(method: string): boolean {
    return this.failures.delete(method);
  }

  beginApplicationAlerts(epoch: ApplicationCursorPosition, suppressed: readonly NewApplicationDelivery[], now: Date): Promise<boolean> {
    if (this.tripped('beginApplicationAlerts')) return Promise.reject(new Error('db down'));
    const current = this.applicationCursor;
    if (current !== null && (current.baselineDone || current.lastCreatedAt.getTime() !== epoch.lastCreatedAt.getTime() || current.lastId !== epoch.lastId)) {
      return Promise.resolve(false);
    }
    this.applicationCursor = { lastCreatedAt: epoch.lastCreatedAt, lastId: epoch.lastId, baselineDone: true };
    this.addDeliveries(suppressed, now, 'sent', 'baseline');
    return Promise.resolve(true);
  }

  recordApplicationScan(items: readonly NewApplicationDelivery[], advanceTo: ApplicationCursorPosition | null, now: Date): Promise<ApplicationScanResult> {
    if (this.tripped('recordApplicationScan')) return Promise.reject(new Error('db down'));
    if (this.applicationCursor?.baselineDone !== true) return Promise.reject(new Error('application alerts not started'));
    if (advanceTo !== null) this.applicationCursor = { lastCreatedAt: advanceTo.lastCreatedAt, lastId: advanceTo.lastId, baselineDone: true };
    const ids = [...new Set(items.map((item) => item.applicationId))];
    const known = new Set(this.deliveries.filter((d) => ids.includes(d.applicationId)).map((d) => d.applicationId));
    const added = this.addDeliveries(items, now, 'pending', null);
    const written = new Set(this.deliveries.filter((d) => ids.includes(d.applicationId)).map((d) => d.applicationId));
    return Promise.resolve({ added, firstDelivered: ids.filter((id) => written.has(id) && !known.has(id)) });
  }

  readonly deliveries: {
    id: number;
    applicationId: string;
    recipient: number;
    status: ApplicationDeliveryStatus;
    attempts: number;
    nextAttemptAt: Date;
    lastErrorCode: string | null;
    leaseToken: string | null;
  }[] = [];

  private addDeliveries(items: readonly NewApplicationDelivery[], now: Date, status: ApplicationDeliveryStatus, lastErrorCode: string | null): number {
    let added = 0;
    for (const item of items) {
      if (this.deliveries.some((d) => d.applicationId === item.applicationId && d.recipient === item.recipient)) continue;
      this.deliveries.push({
        id: this.deliveries.length + 1,
        applicationId: item.applicationId,
        recipient: item.recipient,
        status,
        attempts: 0,
        nextAttemptAt: now,
        lastErrorCode,
        leaseToken: null,
      });
      added += 1;
    }
    return added;
  }

  claimApplicationDeliveries(now: Date, limit: number, leaseMs: number): Promise<ApplicationDelivery[]> {
    const due = this.deliveries
      .filter((d) => d.status === 'pending' && d.nextAttemptAt <= now)
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() || a.id - b.id)
      .slice(0, limit);
    const leaseToken = randomUUID();
    for (const d of due) {
      d.leaseToken = leaseToken;
      d.attempts += 1;
      d.nextAttemptAt = new Date(now.getTime() + leaseMs);
    }
    return Promise.resolve(
      due.sort((a, b) => a.id - b.id).map((d) => ({ id: d.id, applicationId: d.applicationId, recipient: d.recipient, attempts: d.attempts, leaseToken })),
    );
  }

  settleApplicationDelivery(id: number, leaseToken: string, status: Exclude<ApplicationDeliveryStatus, 'pending'>, errorCode: string | null, _now?: Date): Promise<void> {
    const d = this.deliveries.find((x) => x.id === id && x.status === 'pending' && x.leaseToken === leaseToken);
    if (d) {
      d.status = status;
      d.lastErrorCode = errorCode === 'baseline' ? 'send_error' : errorCode;
    }
    return Promise.resolve();
  }

  retryApplicationDelivery(id: number, leaseToken: string, nextAttemptAt: Date, errorCode: string, _now?: Date): Promise<void> {
    const d = this.deliveries.find((x) => x.id === id && x.status === 'pending' && x.leaseToken === leaseToken);
    if (d) {
      d.nextAttemptAt = nextAttemptAt;
      d.lastErrorCode = errorCode === 'baseline' ? 'send_error' : errorCode;
    }
    return Promise.resolve();
  }

  findMember(userId: number): Promise<MemberRecord | null> {
    const member = this.members.get(userId);
    return Promise.resolve(member ? { ...member } : null);
  }

  saveMemberJoin(join: NewMemberJoin): Promise<void> {
    this.members.set(join.userId, {
      ...join,
      reminderClaimedAt: null,
      reminderMessageId: null,
      doneAt: null,
      leftAt: null,
    });
    return Promise.resolve();
  }

  saveMemberRejoin(userId: number, firstName: string, username: string | null, removal: DueDeletion): Promise<void> {
    const member = this.members.get(userId);
    if (!member) return Promise.reject(new Error('unknown member'));
    Object.assign(member, { firstName, username, leftAt: null });
    this.deletions.set(removal.messageId, { ...removal });
    return Promise.resolve();
  }

  markMemberLeft(userId: number, at: Date, removals: readonly DueDeletion[]): Promise<boolean> {
    const member = this.members.get(userId);
    if (!member || member.leftAt !== null) return Promise.resolve(false);
    member.leftAt = at;
    for (const removal of removals) this.deletions.set(removal.messageId, { ...removal });
    return Promise.resolve(true);
  }

  markMemberDone(userId: number, at: Date, removals: readonly DueDeletion[]): Promise<boolean> {
    const member = this.members.get(userId);
    if (!member || member.doneAt !== null || member.leftAt !== null) return Promise.resolve(false);
    member.doneAt = at;
    for (const removal of removals) this.deletions.set(removal.messageId, { ...removal });
    return Promise.resolve(true);
  }

  dueMemberReminders(now: Date): Promise<MemberRecord[]> {
    const due = [...this.members.values()]
      .filter((m) => m.doneAt === null && m.leftAt === null && m.reminderClaimedAt === null && m.reminderDueAt !== null && m.reminderDueAt <= now)
      .sort((a, b) => a.reminderDueAt!.getTime() - b.reminderDueAt!.getTime());
    return Promise.resolve(due.map((m) => ({ ...m })));
  }

  claimMemberReminder(userId: number, joinedAt: Date, at: Date): Promise<boolean> {
    const member = this.members.get(userId);
    if (
      !member ||
      member.doneAt !== null ||
      member.leftAt !== null ||
      member.reminderClaimedAt !== null ||
      member.joinedAt.getTime() !== joinedAt.getTime() ||
      member.reminderDueAt === null ||
      member.reminderDueAt > at
    ) {
      return Promise.resolve(false);
    }
    member.reminderClaimedAt = at;
    return Promise.resolve(true);
  }

  releaseMemberReminder(userId: number): Promise<void> {
    const member = this.members.get(userId);
    if (member && member.reminderMessageId === null) member.reminderClaimedAt = null;
    return Promise.resolve();
  }

  setMemberReminderMessage(userId: number, messageId: number): Promise<void> {
    const member = this.members.get(userId);
    if (!member) return Promise.reject(new Error('unknown member'));
    member.reminderMessageId = messageId;
    return Promise.resolve();
  }

  listPendingMembers(): Promise<MemberRecord[]> {
    const pending = [...this.members.values()]
      .filter((m) => m.doneAt === null && m.leftAt === null)
      .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.userId - b.userId);
    return Promise.resolve(pending.map((m) => ({ ...m })));
  }

  purgeLeftMembers(before: Date): Promise<number> {
    const owners = new Set([...this.deletions.values()].map((d) => d.userId));
    let purged = 0;
    for (const [userId, member] of this.members) {
      if (member.leftAt !== null && member.leftAt < before && !owners.has(userId)) {
        this.members.delete(userId);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  scheduleDeletion(deletion: DueDeletion): Promise<void> {
    this.deletions.set(deletion.messageId, { ...deletion });
    return Promise.resolve();
  }

  findDeletion(messageId: number): Promise<DueDeletion | null> {
    const row = this.deletions.get(messageId);
    return Promise.resolve(row ? { ...row } : null);
  }

  dueDeletions(now: Date): Promise<DueDeletion[]> {
    const due = [...this.deletions.values()]
      .filter((d) => d.deleteAt <= now)
      .sort((a, b) => a.deleteAt.getTime() - b.deleteAt.getTime())
      .map((d) => ({ ...d }));
    return Promise.resolve(due);
  }

  removeDeletion(messageId: number): Promise<void> {
    this.deletions.delete(messageId);
    return Promise.resolve();
  }

  /** Stored chat messages by "<chatId>:<messageId>". */
  readonly chatMessages = new Map<string, ChatMessageRecord>();
  /** The exchange columns of the bot's own rows, by the same key; reads of a row leave them out. */
  readonly chatAnswers = new Map<string, ChatAnswerOf>();
  readonly savedFacts: SavedFact[] = [];
  /** The action id of each fact a card saved, by fact id; unique like saved_facts.action_id. */
  readonly factActions = new Map<string, string>();

  recordChatMessage(message: ChatMessageRecord): Promise<boolean> {
    const key = `${message.chatId}:${message.messageId}`;
    if (this.chatMessages.has(key)) return Promise.resolve(false);
    const { answer, ...row } = message;
    this.chatMessages.set(key, { ...row, revision: 0 });
    if (answer) this.chatAnswers.set(key, { ...answer });
    return Promise.resolve(true);
  }

  editChatMessage(chatId: number, messageId: number, text: string): Promise<boolean> {
    const row = this.chatMessages.get(`${chatId}:${messageId}`);
    if (!row) return Promise.resolve(false);
    row.text = text;
    row.revision = (row.revision ?? 0) + 1;
    return Promise.resolve(true);
  }

  getChatMessage(chatId: number, messageId: number): Promise<ChatMessageRecord | null> {
    const key = `${chatId}:${messageId}`;
    const row = this.chatMessages.get(key);
    const tier = this.chatAnswers.get(key)?.tier;
    return Promise.resolve(row ? { ...row, ...(tier === undefined ? {} : { answerTier: tier }) } : null);
  }

  deleteChatMessage(chatId: number, messageId: number): Promise<boolean> {
    this.chatAnswers.delete(`${chatId}:${messageId}`);
    return Promise.resolve(this.chatMessages.delete(`${chatId}:${messageId}`));
  }

  chatContext(query: ChatContextQuery): Promise<ChatContextRow[]> {
    const rows: ChatContextRow[] = [];
    for (const [key, message] of this.chatMessages) {
      if (message.chatId !== query.chatId || message.threadId !== query.threadId || message.date < query.since) continue;
      if (message.text === '' || message.messageId === query.excludeMessageId) continue;
      const answer = this.chatAnswers.get(key);
      if (answer && !query.includeExecRows && answer.tier === 'exec') continue;
      if (answer && !this.chatMessages.has(`${query.chatId}:${answer.replyTo}`)) continue;
      rows.push({
        messageId: message.messageId,
        date: message.date,
        senderId: message.senderId,
        senderName: message.senderName,
        text: message.text,
        bot: answer !== undefined,
        card: answer?.card ?? false,
      });
    }
    return Promise.resolve(
      rows.sort((a, b) => b.date.getTime() - a.date.getTime() || b.messageId - a.messageId).slice(0, Math.max(0, query.limit)),
    );
  }

  searchChatMessages(query: ChatMessageQuery): Promise<ChatMessageRecord[]> {
    const chats = new Set(query.chatIds);
    const found = [...this.chatMessages.values()]
      .filter((m) => chats.has(m.chatId) && m.date >= query.since && (query.until === undefined || m.date <= query.until))
      .filter((m) => query.includeExecRows || this.chatAnswers.get(`${m.chatId}:${m.messageId}`)?.tier !== 'exec')
      .filter((m) => {
        const answer = this.chatAnswers.get(`${m.chatId}:${m.messageId}`);
        return !answer || this.chatMessages.has(`${m.chatId}:${answer.replyTo}`);
      })
      .filter((m) => (query.senderIds === undefined ? textMatches(m.text, query.terms, query.match) : m.senderId !== null && query.senderIds.includes(m.senderId) && m.text !== ''))
      .sort((a, b) => b.date.getTime() - a.date.getTime() || b.messageId - a.messageId)
      .slice(0, Math.max(0, query.limit))
      .map((m) => ({ ...m, bot: this.chatAnswers.has(`${m.chatId}:${m.messageId}`) }));
    return Promise.resolve(found);
  }

  purgeChatMessages(before: Date): Promise<number> {
    let purged = 0;
    for (const [key, message] of this.chatMessages) {
      if (message.date < before) {
        this.chatMessages.delete(key);
        this.chatAnswers.delete(key);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  saveFact(fact: NewSavedFact): Promise<SavedFact> {
    const saved = { id: randomUUID(), ...fact };
    this.savedFacts.push(saved);
    return Promise.resolve({ ...saved });
  }

  /** Checks everything before changing anything, so a refused save leaves the store as it was, like a rollback. */
  saveFactForAction(save: ActionFactSave): Promise<ActionFactOutcome> {
    const action = this.pending.get(save.actionId);
    if (!action || action.state !== 'running') return Promise.resolve('not_running');
    if ([...this.factActions.values()].includes(save.actionId)) {
      return Promise.reject(new Error('duplicate key value violates unique constraint "saved_facts_action_id_key"'));
    }
    const source = this.chatMessages.get(`${save.fact.sourceChatId}:${save.fact.sourceMessageId}`);
    if (!source || (source.revision ?? 0) !== save.sourceRevision || source.date < save.sourceSince) {
      Object.assign(action, { state: 'cancelled', resolvedAt: save.now });
      return Promise.resolve('source_gone');
    }
    const saved = { id: randomUUID(), ...save.fact };
    this.savedFacts.push(saved);
    this.factActions.set(saved.id, save.actionId);
    Object.assign(action, { state: 'done', resolvedAt: save.now });
    return Promise.resolve('saved');
  }

  searchSavedFacts(query: SavedFactQuery): Promise<SavedFact[]> {
    const found = this.savedFacts
      .filter((f) => !query.membersOnly || f.visibility === 'members')
      .filter((f) => textMatches(f.text, query.terms, query.match))
      .sort((a, b) => b.sourceDate.getTime() - a.sourceDate.getTime() || b.savedAt.getTime() - a.savedAt.getTime())
      .slice(0, Math.max(0, query.limit))
      .map((f) => ({ ...f }));
    return Promise.resolve(found);
  }
}

/** Each term as a word prefix of the text's tokens, like `term:*` in the database. */
function textMatches(text: string, terms: readonly string[], match: 'all' | 'any'): boolean {
  if (terms.length === 0) return true;
  const words = tokenize(text);
  const hit = (term: string): boolean => words.some((word) => word.startsWith(term));
  return match === 'all' ? terms.every(hit) : terms.some(hit);
}
