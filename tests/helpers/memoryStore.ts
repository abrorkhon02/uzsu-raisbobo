import { randomUUID } from 'node:crypto';
import { holdsParts } from '../../src/store/partsCard';
import { noNotes } from './memoryNoteStore';
import { MemoryPositionInviteStore } from './memoryInviteStore';
import { MemoryPositionStore, noDepartures, noGroupLeavings } from './memoryPositionStore';
import { MemoryPositionRequestStore } from './memoryRequestStore';
import { MemoryPictureStore } from './memoryPictureStore';
import { MemoryNudgeStore } from './memoryNudgeStore';
import { MemoryQuestionStore } from './memoryQuestionStore';
import { MemoryRoutineStore } from './memoryRoutineStore';
import { MemoryStickerStore } from './memoryStickerStore';
import { MemorySkillStore } from './memorySkillStore';
import { MemoryReminderStore } from './memoryReminderStore';
import { profileName, profileUsername } from '../../src/membership/profile';
import { normalizeName } from '../../src/people';
import { fieldsAllowed, normalizeEmail, normalizeUsername } from '../../src/register/fields';
import { planRegisterLink } from '../../src/positions/link';
import { confirmsAddress } from '../../src/register/ownWord';
import { planRegisterSync, type RegisterSyncPerson } from '../../src/register/sync';
import { tokenize } from '../../src/knowledge/index';
import { FILE_MARKER_PATTERN } from '../../src/memory/constants';
import type { MailWatchState } from '../../src/mail/types';
import type { BatchResult } from '../../src/services/batchPages';
import type { EndedRow } from '../../src/services/cardEnd';
import { titleOfStored, UNTITLED } from '../../src/conversationTitle';
import { AT_MOST_ONCE_PREFIXES, FIRST_ALLOCATED_CHAT_MESSAGE_ID, PAGE_ROW_MS, pageBelongsTo, REMINDER_CLAIM_LEASE_MS, rowConversation } from '../../src/store/types';
import { isBefore } from '../../src/memory/history';
import type {
  CalendarAccount,
  CalendarLinkRequest,
  AnswerPage,
  AnswerPagePurge,
  AnswerPageTombstone,
  CalendarMeeting,
  CalendarMeetingChange,
  NewCalendarMeeting,
  NewCalendarLinkRequest,
  ActionFactOutcome,
  ActionFactSave,
  ActionLogEntry,
  ActionOutcome,
  LoggedKind,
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
  ChatRowCursor,
  ConversationSummary,
  SummaryClaim,
  Conversation,
  ConversationPurge,
  PurgedConversations,
  ConversationId,
  DueDeletion,
  GroupMembership,
  GroupMembershipEvent,
  GroupMembershipResult,
  JobRunStatus,
  KnowledgePage,
  KnowledgeWorkspace,
  MemberRecord,
  MemberRequestOutcome,
  MembershipProfile,
  NewApplicationDelivery,
  NewConversation,
  NewMemberJoin,
  ListedCard,
  NewPendingAction,
  NewRegisterPerson,
  NewPoll,
  NewChatReminder,
  Idea,
  IdeaFilter,
  NewDevMessage,
  NewMemberDetails,
  MemberDetails,
  MentionPick,
  MemberDetailsQuery,
  DetailsStanding,
  NewIdea,
  ChatReminder,
  ReminderFilter,
  NewSavedFact,
  NewStatusAsk,
  ForumTopic,
  SaveForumTopic,
  StatusAsk,
  PendingAction,
  RegisterChange,
  RegisterFill,
  RegisterChangeOutcome,
  RegisterLink,
  RegisterLinkOutcome,
  RegisterUnlinkOutcome,
  RegisterFields,
  RegisterPerson,
  RegisterQuery,
  Poll,
  PollAnswer,
  PollTotals,
  SavedFact,
  SavedFactQuery,
  Store,
  SpendPool,
  StructureRole,
  StoredSource,
  LoggedStep,
  StructureRoleInput,
  UsageEntry,
} from '../../src/store/types';

/** Whether an answer or card is of a higher rank than its reader's. */
const rankHidden = (answer: { tier?: unknown; rank?: unknown }, reader: Pick<ChatContextQuery, 'includeExecRows' | 'includeOfficerRows'>): boolean =>
  (!reader.includeExecRows && (answer.tier === 'exec' || answer.rank === 'exec')) || (reader.includeOfficerRows === false && answer.rank === 'officer');

/** A row as searches and single reads return it: the quote comes back through chatContext only. */
function withoutQuote({ reply: _reply, quoteRank: _rank, mentions: _mentions, ...row }: ChatMessageRecord): ChatMessageRecord {
  return row;
}

/** What a stored answer was drawn from, as a message record names it. */
function answerOrigins({ originChatId, sourceChatIds = [] }: Pick<ChatAnswerOf, 'originChatId' | 'sourceChatIds'>): Pick<ChatMessageRecord, 'answerOriginChatId' | 'answerSourceChatIds'> {
  return { ...(originChatId === undefined ? {} : { answerOriginChatId: originChatId }), ...(sourceChatIds.length === 0 ? {} : { answerSourceChatIds: [...sourceChatIds] }) };
}

/** The state of the action a card row belongs to, while the action is kept. */
function cardStateOf(actions: Iterable<PendingAction>, message: { chatId: number; messageId: number }): { cardState?: PendingAction['state'] } {
  for (const action of actions) if (action.chatId === message.chatId && action.cardMessageId === message.messageId) return { cardState: action.state };
  return {};
}

/** The same with who asked for the card and when the action ended, as a context read gives it. */
function cardOf(actions: Iterable<PendingAction>, message: { chatId: number; messageId: number }): { cardState?: PendingAction['state']; cardAskerId?: number; cardEndedAt?: Date } {
  for (const action of actions) if (action.chatId === message.chatId && action.cardMessageId === message.messageId) return { cardState: action.state, cardAskerId: action.telegramUserId, ...(action.resolvedAt === null ? {} : { cardEndedAt: action.resolvedAt }) };
  return {};
}

/** In-memory Store with the same rules as the database. */
export class MemoryStore extends MemoryReminderStore implements Store {
  readonly notes = noNotes;
  readonly skills = new MemorySkillStore();
  readonly stickers = new MemoryStickerStore();
  readonly routines = new MemoryRoutineStore(this.skills);
  readonly questions = new MemoryQuestionStore();
  readonly nudges = new MemoryNudgeStore();
  readonly positions = new MemoryPositionStore();
  readonly positionRequests = new MemoryPositionRequestStore(this.positions, (telegramId) => this.memberDetails.has(telegramId));
  readonly positionInvites = new MemoryPositionInviteStore(this.positions, this.positionRequests, (details) => this.saveMemberDetails(details), (userId) => this.memberDetails.get(userId), (userId, writtenAt, before) => {
    if (this.memberDetails.get(userId)?.updatedAt.getTime() !== writtenAt.getTime()) return;
    if (before === undefined) this.memberDetails.delete(userId);
    else this.memberDetails.set(userId, before);
  });
  readonly departures = noDepartures;
  readonly groupLeavings = noGroupLeavings;
  readonly pictures = new MemoryPictureStore();
  readonly pending = new Map<string, PendingAction>();
  readonly actionLog: ActionLogEntry[] = [];
  readonly usage: UsageEntry[] = [];
  /** Member requests by "<telegramUserId>:<day>". */
  readonly webSearchUsage = new Map<string, { day: string; searches: number }>();
  readonly memberUsage = new Map<string, { telegramUserId: number; day: string; requests: number; cappedNotice: boolean; voiceNotes: number }>();
  readonly members = new Map<number, MemberRecord>();
  readonly deletions = new Map<number, DueDeletion>();
  readonly register = new Map<string, RegisterPerson>();
  /** Register ids that existed when the details form went live; mirrors before_details. */
  readonly beforeDetails = new Set<string>();
  /** When each register entry last got the note about missing details, by entry id. */
  readonly detailsNoteAt = new Map<string, Date>();
  readonly memberDetails = new Map<number, MemberDetails>();
  readonly polls = new Map<string, Poll>();
  readonly chatReminders = new Map<string, ChatReminder>();
  readonly devMessages = new Map<string, NewDevMessage & { id: string; readAt: Date | null }>();
  readonly ideas = new Map<string, Idea>();
  /** Current votes by "<poll id>:<telegram user id>". */
  readonly pollVotes = new Map<string, PollAnswer>();
  /** Group memberships by "<chat id>:<telegram user id>". */
  readonly groupMemberships = new Map<string, GroupMembership>();
  readonly structureRoles: StructureRole[] = [];
  /** Forum topics by "<chat id>:<thread id>". */
  readonly forumTopics = new Map<string, ForumTopic>();
  /** Status asks by "<chat id>:<message id>". */
  readonly statusAsks = new Map<string, StatusAsk>();
  /** The connected Google account of the calendar. */
  calendarAccount: CalendarAccount | null = null;
  /** Calendar link requests by id. */
  readonly calendarLinkRequests = new Map<string, CalendarLinkRequest>();
  /** Meetings Rais created, by id. */
  readonly calendarMeetings = new Map<string, CalendarMeeting>();
  /** Answer pages and their tombstones, by id. */
  readonly answerPages = new Map<string, AnswerPage>();
  readonly answerPageTombstones = new Map<string, AnswerPageTombstone>();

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

  getPendingByCardMessage(chatId: number, messageId: number): Promise<PendingAction | null> {
    const row = [...this.pending.values()].find((each) => each.chatId === chatId && each.cardMessageId === messageId);
    return Promise.resolve(row ? { ...row, payload: structuredClone(row.payload) } : null);
  }

  openCards(userId: number, conversationId: ConversationId, endedSince: Date, reader: Pick<ChatContextQuery, 'includeExecRows' | 'includeOfficerRows'>, leftSince: Date = endedSince): Promise<ListedCard[]> {
    const open = [...this.pending.values()].filter((row) => {
      if (row.telegramUserId !== userId || row.chatId !== userId || !(row.state === 'running' || (row.state === 'pending' && row.expiresAt > endedSince) || (row.resolvedAt !== null && row.resolvedAt > (row.kind === 'person_left' ? leftSince : endedSince)))) return false;
      const answer = this.chatAnswers.get(`${userId}:${row.cardMessageId}`);
      const asked = answer?.replyTo;
      if (typeof asked !== 'number' || rankHidden(answer!, reader)) return false;
      const question = this.chatMessages.get(`${userId}:${asked}`);
      return (question !== undefined || asked > 0) && (question?.conversationId ?? null) === conversationId;
    });
    open.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.cardMessageId! - b.cardMessageId!);
    return Promise.resolve(
      open.map((row) => {
        const { rank, originChatId, sourceChatIds = [] } = this.chatAnswers.get(`${userId}:${row.cardMessageId}`)!;
        return { ...row, payload: structuredClone(row.payload), origins: { rank: rank ?? null, ...(originChatId === undefined ? {} : { originChatId }), ...(sourceChatIds.length === 0 ? {} : { sourceChatIds: [...sourceChatIds] }) } };
      }),
    );
  }

  private transition(id: string, when: (row: PendingAction) => boolean, change: Partial<PendingAction>): Promise<boolean> {
    const row = this.pending.get(id);
    if (!row || !when(row)) return Promise.resolve(false);
    Object.assign(row, change);
    return Promise.resolve(true);
  }

  claimPending(id: string, now: Date, payload?: unknown): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'pending' && r.expiresAt > now, { state: 'running', claimedAt: now, ...(payload === undefined ? {} : { payload: structuredClone(payload) }) });
  }

  partsCardOpen(telegramUserId: number, mainIssueId: string, now: Date): Promise<boolean> {
    return Promise.resolve([...this.pending.values()].some((row) => row.telegramUserId === telegramUserId && row.kind === 'linear_batch' && holdsParts(row, mainIssueId, now)));
  }

  async keepPayload(id: string, payload: unknown): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'running', { payload: structuredClone(payload) });
  }

  async releasePending(id: string, payload?: unknown): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'running', { state: 'pending', claimedAt: null, ...(payload === undefined ? {} : { payload: structuredClone(payload) }) });
  }

  async interruptPending(id: string, now: Date, audit: readonly ActionLogEntry[] = []): Promise<boolean> {
    const ended = await this.transition(id, (r) => r.state === 'running', { state: 'interrupted', resolvedAt: now, payload: {} });
    if (ended) this.actionLog.push(...audit.map((entry) => ({ ...entry })));
    return ended;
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

  async clearPayload(id: string, end?: string): Promise<void> {
    await this.transition(id, () => true, { payload: end === undefined ? {} : { end } });
  }

  async replaceResult(id: string, result: EndedRow): Promise<void> {
    await this.transition(id, (r) => r.state === 'done' || r.state === 'failed', { payload: structuredClone(result) });
  }

  finishWithResult(id: string, outcome: 'done' | 'failed' | 'interrupted', now: Date, result: BatchResult | EndedRow): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'running', { state: outcome, resolvedAt: now, payload: structuredClone(result) });
  }

  cancelPending(id: string, now: Date, kept?: Pick<EndedRow, 'end' | 'by'>): Promise<boolean> {
    return this.transition(id, (r) => r.state === 'pending' && r.expiresAt > now, { state: 'cancelled', resolvedAt: now, payload: { ...kept } });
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

  leavingCards(): ReturnType<Store['leavingCards']> {
    return Promise.resolve([]);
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

  purgeHistory(before: Date): Promise<{ actionLog: number; usage: number }> {
    const actionLogBefore = this.actionLog.length;
    const usageBefore = this.usage.length;
    const keptLog = this.actionLog.filter((e) => e.at >= before);
    const keptUsage = this.usage.filter((u) => u.at >= before);
    this.actionLog.splice(0, this.actionLog.length, ...keptLog);
    this.usage.splice(0, this.usage.length, ...keptUsage);
    return Promise.resolve({ actionLog: actionLogBefore - keptLog.length, usage: usageBefore - keptUsage.length });
  }

  logAction(entry: ActionLogEntry): Promise<void> {
    this.actionLog.push({ ...entry });
    return Promise.resolve();
  }

  countChanges(query: { telegramUserId: number; since: Date; kinds: readonly LoggedKind[]; excludeId?: string; countRunning?: boolean }): Promise<number> {
    const done = this.actionLog.filter(
      (e) => e.telegramUserId === query.telegramUserId && query.kinds.includes(e.kind) && (e.outcome === 'done' || e.outcome === 'unconfirmed') && e.at >= query.since,
    ).length;
    const running =
      query.countRunning === false
        ? 0
        : [...this.pending.values()].filter(
            (p) => p.telegramUserId === query.telegramUserId && query.kinds.includes(p.kind) && p.state === 'running' && p.id !== query.excludeId,
          ).length;
    return Promise.resolve(done + running);
  }

  settleAction({ telegramUserId, writeId, outcome }: { telegramUserId: number; writeId: string; outcome: ActionOutcome }): Promise<void> {
    for (const entry of this.actionLog) if (entry.telegramUserId === telegramUserId && entry.writeId === writeId) entry.outcome = outcome;
    return Promise.resolve();
  }

  openWriteId(query: { telegramUserId: number; writeKey: string; since: Date }): Promise<string | null> {
    const rows = this.actionLog.filter((e) => e.telegramUserId === query.telegramUserId && e.writeKey === query.writeKey && e.writeId !== undefined && e.at >= query.since).reverse();
    const closed = new Set(rows.filter((e) => e.outcome === 'done').map((e) => e.writeId));
    for (const e of rows) {
      if (e.outcome === 'failed') closed.add(e.writeId);
      else if ((e.outcome === 'unconfirmed' || e.outcome === 'interrupted') && !closed.has(e.writeId)) return Promise.resolve(e.writeId ?? null);
    }
    return Promise.resolve(null);
  }

  loggedSteps(actionId: string): Promise<LoggedStep[]> {
    const rows = this.actionLog.filter((e) => e.actionId === actionId && ['done', 'failed', 'unconfirmed', 'interrupted', 'cancelled'].includes(e.outcome));
    return Promise.resolve(rows.map((e) => ({ step: e.step ?? null, outcome: e.outcome })));
  }

  recordUsage(entry: UsageEntry): Promise<void> {
    this.usage.push({ ...entry });
    return Promise.resolve();
  }

  costSince(since: Date, pool: SpendPool): Promise<number> {
    return Promise.resolve(this.usage.filter((u) => u.at >= since && u.pool === pool).reduce((sum, u) => sum + u.costMicroUsd, 0));
  }

  takeMemberRequestQuiet(telegramUserId: number, day: string, limit: number): Promise<'counted' | 'capped'> {
    const key = `${telegramUserId}:${day}`;
    const row = this.memberUsage.get(key);
    if (!row) {
      this.memberUsage.set(key, { telegramUserId, day, requests: 1, cappedNotice: false, voiceNotes: 0 });
      return Promise.resolve('counted');
    }
    if (row.requests >= limit) return Promise.resolve('capped');
    row.requests += 1;
    return Promise.resolve('counted');
  }

  takeMemberRequest(telegramUserId: number, day: string, limit: number): Promise<MemberRequestOutcome> {
    const key = `${telegramUserId}:${day}`;
    const row = this.memberUsage.get(key);
    if (!row) {
      this.memberUsage.set(key, { telegramUserId, day, requests: 1, cappedNotice: false, voiceNotes: 0 });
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

  memberRequestsUsed(telegramUserId: number, day: string): Promise<number> {
    return Promise.resolve(this.memberUsage.get(`${telegramUserId}:${day}`)?.requests ?? 0);
  }

  takeMemberVoice(telegramUserId: number, day: string, limit: number): Promise<boolean> {
    const key = `${telegramUserId}:${day}`;
    const row = this.memberUsage.get(key) ?? { telegramUserId, day, requests: 0, cappedNotice: false, voiceNotes: 0 };
    this.memberUsage.set(key, row);
    if (row.voiceNotes >= limit) return Promise.resolve(false);
    row.voiceNotes += 1;
    return Promise.resolve(true);
  }

  memberVoiceUsed(telegramUserId: number, day: string): Promise<number> {
    return Promise.resolve(this.memberUsage.get(`${telegramUserId}:${day}`)?.voiceNotes ?? 0);
  }

  webSearchesUsed(telegramUserId: number, day: string): Promise<number> {
    return Promise.resolve(this.webSearchUsage.get(`${telegramUserId}:${day}`)?.searches ?? 0);
  }

  addWebSearches(telegramUserId: number, day: string, count: number): Promise<void> {
    if (count <= 0) return Promise.resolve();
    const key = `${telegramUserId}:${day}`;
    const row = this.webSearchUsage.get(key) ?? { day, searches: 0 };
    row.searches += count;
    this.webSearchUsage.set(key, row);
    return Promise.resolve();
  }

  pruneWebSearchUsage(beforeDay: string): Promise<number> {
    let count = 0;
    for (const [key, row] of this.webSearchUsage) {
      if (row.day < beforeDay) {
        this.webSearchUsage.delete(key);
        count += 1;
      }
    }
    return Promise.resolve(count);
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

  finishJobRuns(keys: readonly string[], at: Date): Promise<void> {
    for (const key of keys) {
      if (!this.jobRuns.has(key)) this.jobRuns.set(key, { status: 'finished', claimedAt: at, finishedAt: at });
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
      if (row.status === 'running' && !AT_MOST_ONCE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        this.jobRuns.delete(key);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  pruneJobRuns(prefix: string, before: Date): Promise<number> {
    let count = 0;
    for (const [key, row] of this.jobRuns) {
      if (key.startsWith(prefix) && row.claimedAt < before) {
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
  /** The exchange of each of the bot's rows; a test may set `rank` to null to stand for a row written before ranks. */
  readonly chatAnswers = new Map<string, Omit<ChatAnswerOf, 'rank'> & { rank: ChatAnswerOf['rank'] | null }>();
  readonly savedFacts: SavedFact[] = [];
  /** The reaction column of chat_messages, by the same key; it goes with its row. */
  private readonly chatReactions = new Map<string, string>();
  /** The shown_text column of chat messages, by the same key; it goes with its row. */
  readonly chatShownTexts = new Map<string, string>();
  /** The action id of each fact a card saved, by fact id; unique like saved_facts.action_id. */
  readonly factActions = new Map<string, string>();

  /** The conversations table; `deletedAt` as the column. */
  readonly conversations = new Map<string, ConversationRow>();

  async createConversation(conversation: NewConversation, first?: ChatMessageRecord): Promise<boolean> {
    const { userId, parentConversationId, originPageId, originMessageId } = conversation;
    const page = originPageId === null ? undefined : this.answerPages.get(originPageId);
    const answer = originMessageId === null ? undefined : this.chatMessages.get(`${userId}:${originMessageId}`);
    if ((originPageId !== null && page === undefined) || (originMessageId !== null && answer === undefined)) return false;
    if (parentConversationId !== null && !this.conversations.has(parentConversationId)) return false;
    if (originPageId !== null && !(await this.answerPageIn(userId, originPageId, parentConversationId))) return false;
    if ([parentConversationId, page?.conversationId, answer?.conversationId].some((id) => this.isDeleted(id))) return false;
    const standing = this.conversations.get(conversation.id);
    if (standing === undefined) this.conversations.set(conversation.id, { ...conversation, lastMessageAt: conversation.createdAt, seenAt: null, deletedAt: null, deletedWith: null, titleChosen: false });
    else if (!(await this.touchConversation(conversation.userId, conversation.id, conversation.createdAt))) return false;
    if (first !== undefined) await this.recordChatMessage(first, null, parentConversationId);
    return true;
  }

  private isDeleted(id: string | null | undefined): boolean {
    return (this.conversations.get(id ?? '')?.deletedAt ?? null) !== null;
  }

  discardEmptyConversation(userId: number, id: string): Promise<void> {
    const holds = [...this.chatMessages.values()].some((message) => message.conversationId === id);
    if (!holds && this.liveConversation(userId, id) !== null) {
      this.conversations.delete(id);
      this.historyStarts.delete(`${userId}:${id}`);
    }
    return Promise.resolve();
  }

  private liveConversation(userId: number, id: string): ConversationRow | null {
    const row = this.conversations.get(id);
    return row !== undefined && row.userId === userId && row.deletedAt === null ? row : null;
  }

  getConversation(userId: number, id: string): Promise<Conversation | null> {
    // As the uuid column: an id of another form is an error, not an unknown one.
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Promise.reject(new Error('invalid input syntax for type uuid'));
    const row = this.liveConversation(userId, id);
    return Promise.resolve(row === null ? null : shownConversation(row));
  }

  listConversations(userId: number, limit: number): Promise<Conversation[]> {
    const rows = [...this.conversations.values()].filter((row) => row.userId === userId && row.deletedAt === null);
    return Promise.resolve(rows.sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime() || (a.id < b.id ? -1 : 1)).slice(0, limit).map(shownConversation));
  }

  countConversationMessages(userId: number, ids: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const { chatId, conversationId } of this.chatMessages.values()) {
      if (chatId === userId && conversationId !== null && ids.includes(conversationId)) counts.set(conversationId, (counts.get(conversationId) ?? 0) + 1);
    }
    return Promise.resolve(counts);
  }

  renameConversation(userId: number, id: string, title: string): Promise<boolean> {
    const row = this.liveConversation(userId, id);
    if (row !== null) Object.assign(row, { title, titleChosen: true });
    return Promise.resolve(row !== null);
  }

  /** As the database: these and every thread under them; with null also those deleted before, and no undo brings them back. */
  private deleteWithThreads(userId: number, roots: readonly string[], deletedWith: string | null, now: Date): number {
    const taken = new Set<string>();
    let level = [...roots];
    while (level.length > 0) {
      const marked = level.filter((id) => !taken.has(id) && this.conversations.get(id)?.userId === userId && (deletedWith === null || this.liveConversation(userId, id) !== null));
      for (const id of marked) {
        const row = this.conversations.get(id)!;
        taken.add(id);
        Object.assign(row, { deletedAt: row.deletedAt ?? now, deletedWith });
      }
      const under = (row: ConversationRow): boolean =>
        (row.parentConversationId !== null && marked.includes(row.parentConversationId)) || marked.includes(this.answerPages.get(row.originPageId ?? '')?.conversationId ?? '');
      level = [...this.conversations.values()].filter((row) => !taken.has(row.id) && under(row)).map((row) => row.id);
    }
    return taken.size;
  }

  deleteConversation(userId: number, id: string, now: Date): Promise<boolean> {
    return Promise.resolve(this.deleteWithThreads(userId, [id], id, now) > 0);
  }

  conversationDeleted(userId: number, id: string): Promise<boolean> {
    const row = this.conversations.get(id);
    return Promise.resolve(row !== undefined && row.userId === userId && row.deletedAt !== null);
  }

  restoreConversation(userId: number, id: string, deletedAfter: Date): Promise<boolean> {
    const root = this.conversations.get(id);
    const above = [root?.parentConversationId, this.answerPages.get(root?.originPageId ?? '')?.conversationId];
    if (above.some((each) => this.isDeleted(each))) return Promise.resolve(false);
    const holds = (row: ConversationRow): boolean => [...this.chatMessages.values()].some((message) => message.conversationId === row.id);
    const rows = [...this.conversations.values()].filter((row) => row.userId === userId && row.deletedWith === id && row.deletedAt! > deletedAfter && holds(row));
    for (const row of rows) Object.assign(row, { deletedAt: null, deletedWith: null });
    return Promise.resolve(rows.length > 0);
  }

  private startedAThread(page: AnswerPage): boolean {
    return [...this.conversations.values()].some((row) => row.originPageId === page.id);
  }

  private deletePages(which: (page: AnswerPage) => boolean, now: Date): number {
    const gone = [...this.answerPages.values()].filter(which);
    for (const { id, chatId, askerId, requiredTier, posted } of gone) {
      this.answerPages.delete(id);
      this.answerPageTombstones.set(id, { id, chatId, askerId, requiredTier, posted, deletedAt: now });
      this.clearPageQuotes(id);
    }
    return gone.length;
  }

  private clearPageQuotes(pageId: string): void {
    for (const row of this.chatMessages.values()) {
      const thread = this.conversations.get(row.conversationId ?? '');
      const named = row.reply?.messageId;
      const quoted = named === undefined ? thread?.originPageId : thread?.kind === 'thread' ? this.chatAnswers.get(`${row.chatId}:${named}`)?.pageId : undefined;
      if (row.reply?.quote === undefined || quoted !== pageId) continue;
      if (named === undefined) delete row.reply;
      else row.reply = { messageId: named };
      delete row.quoteRank;
    }
  }

  private keepCards(question: (key: string) => boolean): void {
    for (const [key, answer] of this.chatAnswers) {
      const [chatId, messageId] = key.split(':');
      if (answer.card && question(`${chatId}:${answer.replyTo}`)) answer.replyTo = Number(messageId);
    }
  }

  purgeConversations({ deletedUpTo, idleUpTo, now }: ConversationPurge): Promise<PurgedConversations> {
    const written = (id: string): boolean => [...this.chatMessages.values()].some((row) => row.conversationId === id && row.date > idleUpTo!);
    const gone = [...this.conversations.values()].filter((row) => (row.deletedAt === null ? idleUpTo !== undefined && row.lastMessageAt <= idleUpTo && !written(row.id) : row.deletedAt <= deletedUpTo));
    const ids = new Set(gone.map((row) => row.id));
    const deleted = new Set(gone.filter((row) => row.deletedAt !== null).map((row) => row.id));
    // As the database: a thread that stays keeps every conversation above it that is not deleted.
    for (let size = -1; size !== ids.size; ) {
      size = ids.size;
      for (const row of this.conversations.values()) {
        if (ids.has(row.id)) continue;
        for (const above of [row.parentConversationId, this.answerPages.get(row.originPageId ?? '')?.conversationId]) if (!deleted.has(above ?? '')) ids.delete(above ?? '');
      }
    }
    const rows = [...this.chatMessages].filter(([, row]) => row.conversationId !== null && ids.has(row.conversationId)).map(([key]) => key);
    this.keepCards((key) => rows.includes(key));
    for (const key of rows) this.dropRow(key);
    for (const id of ids) this.conversations.delete(id);
    for (const [key, row] of this.historyStarts) if (ids.has(row.conversationId ?? '')) this.historyStarts.delete(key);
    const pages = this.deletePages((page) => page.conversationId !== undefined && ids.has(page.conversationId), now);
    return Promise.resolve({ conversations: ids.size, messages: rows.length, pages });
  }

  private dropRow(key: string): boolean {
    this.forgetSummary(key);
    this.chatReactions.delete(key);
    const [chatId, messageId] = key.split(':').map(Number);
    if (this.boundAnswer(chatId!, messageId) !== undefined) {
      for (const row of this.chatMessages.values()) {
        if (row.chatId !== chatId || row.reply?.messageId === undefined || row.reply.messageId !== messageId) continue;
        row.reply = { messageId };
        delete row.quoteRank;
      }
    }
    this.chatAnswers.delete(key);
    this.chatShownTexts.delete(key);
    return this.chatMessages.delete(key);
  }

  private firstQuestion(id: string): ChatMessageRecord | undefined {
    const rows = [...this.chatMessages].filter(([key, row]) => row.conversationId === id && !this.chatAnswers.has(key)).map(([, row]) => row);
    return rows.sort((a, b) => a.date.getTime() - b.date.getTime() || a.messageId - b.messageId)[0];
  }

  private retitled<T>(id: ConversationId, removal: () => T): T {
    if (id === null) return removal();
    const before = this.firstQuestion(id);
    const result = removal();
    const after = this.firstQuestion(id);
    const row = this.conversations.get(id);
    if (row !== undefined && !row.titleChosen && before !== undefined && after?.messageId !== before.messageId && row.title === titleOfStored(before.text)) row.title = titleOfStored(after?.text);
    return result;
  }

  removeChatMessage(userId: number, conversationId: ConversationId, messageId: number, now: Date): Promise<number[] | null> {
    if (conversationId !== null && this.liveConversation(userId, conversationId) === null) return Promise.resolve(null);
    const rows = [...this.chatMessages.values()].filter((row) => {
      const answer = this.chatAnswers.get(`${row.chatId}:${row.messageId}`);
      return row.chatId === userId && row.conversationId === conversationId && answer?.card !== true && (row.messageId === messageId || answer?.replyTo === messageId);
    });
    const ids = rows.map((row) => row.messageId);
    if (!ids.includes(messageId)) return Promise.resolve(null);
    const pages = ids.flatMap((id) => this.chatAnswers.get(`${userId}:${id}`)?.pageId ?? []);
    const threads = [...this.conversations.values()].filter((row) => row.userId === userId && (ids.includes(row.originMessageId ?? 0) || pages.includes(row.originPageId ?? '')));
    this.deleteWithThreads(userId, threads.map((row) => row.id), null, now);
    this.retitled(conversationId, () => {
      this.keepCards((key) => key === `${userId}:${messageId}`);
      for (const id of ids) this.dropRow(`${userId}:${id}`);
    });
    for (const row of this.chatMessages.values()) {
      if (row.chatId !== userId || row.reply?.messageId === undefined || !ids.includes(row.reply.messageId)) continue;
      row.reply = { messageId: row.reply.messageId };
      delete row.quoteRank;
    }
    this.deletePages((page) => pages.includes(page.id) && page.askerId === userId, now);
    return Promise.resolve(ids);
  }

  touchConversation(userId: number, id: string, at: Date): Promise<boolean> {
    const row = this.liveConversation(userId, id);
    if (row === null) return Promise.resolve(false);
    if (at > row.lastMessageAt) row.lastMessageAt = at;
    return Promise.resolve(true);
  }

  seeConversation(userId: number, id: string, upTo: Date): Promise<void> {
    const row = this.conversations.get(id);
    if (row?.userId === userId && (row.seenAt === null || upTo > row.seenAt)) row.seenAt = upTo;
    return Promise.resolve();
  }

  /** The stored row of a chat and message id, only when it is in the conversation asked from. */
  private chatRow(chatId: number, conversationId: ConversationId, messageId: number): ChatMessageRecord | undefined {
    const row = this.chatMessages.get(`${chatId}:${messageId}`);
    return row !== undefined && row.conversationId === rowConversation(chatId, conversationId) ? row : undefined;
  }

  /** `repliesIn`: the conversation a quoted message must be in; the first question of a conversation replies in the one it was asked from. */
  recordChatMessage(message: ChatMessageRecord, shownText: string | null = null, repliesIn: ConversationId = message.conversationId): Promise<boolean> {
    const key = `${message.chatId}:${message.messageId}`;
    if (this.chatMessages.has(key)) return Promise.resolve(false);
    // As the foreign key: a row fits only a conversation of the private chat's own person.
    if (message.conversationId !== null && this.conversations.get(message.conversationId)?.userId !== message.chatId) {
      return Promise.reject(new Error('chat_messages_conversation_id_chat_id_fkey'));
    }
    if (message.conversationId !== null && this.liveConversation(message.chatId, message.conversationId) === null) return Promise.resolve(false);
    const { answer, reply: named, quoteRank, ...row } = message;
    // A quote without a message is of the page its thread started from, or of a short answer, and goes with that. One that
    // names an answer inside a thread is of the page of that answer.
    const thread = this.conversations.get(message.conversationId ?? '');
    const ofThread = thread !== undefined && (thread.originPageId === null || this.answerPages.has(thread.originPageId));
    const namedKey = `${message.chatId}:${named?.messageId}`;
    const namedPage = thread?.kind === 'thread' ? this.chatAnswers.get(namedKey)?.pageId : undefined;
    const ofAnswer = this.chatMessages.get(namedKey)?.conversationId === repliesIn && (namedPage === undefined || this.answerPages.has(namedPage));
    const stands = named?.messageId === undefined ? ofThread : ofAnswer;
    const reply = named === undefined || stands ? named : named.messageId === undefined ? undefined : { messageId: named.messageId };
    if (answer !== undefined && !answer.card && message.chatId > 0 && answer.replyTo < 0 && !this.chatMessages.has(`${message.chatId}:${answer.replyTo}`)) return Promise.resolve(false);
    // As the table: the rank is kept only with a quote.
    this.chatMessages.set(key, {
      ...row,
      ...(reply === undefined ? {} : { reply: { ...reply } }),
      ...(reply?.quote === undefined || quoteRank === undefined ? {} : { quoteRank }),
      revision: 0,
    });
    if (answer) this.chatAnswers.set(key, { ...answer });
    const shown = shownText !== null && message.chatId > 0 && message.answer?.card === true && message.text.trim() !== '' ? shownText : null;
    if (shown !== null) this.chatShownTexts.set(key, shown);
    const conversation = this.conversations.get(message.conversationId ?? '');
    if (conversation?.title === UNTITLED && !conversation.titleChosen && answer === undefined && this.firstQuestion(conversation.id)?.messageId === message.messageId) {
      conversation.title = titleOfStored(message.text);
    }
    return Promise.resolve(true);
  }

  editChatMessage(chatId: number, conversationId: ConversationId, messageId: number, text: string, shownText: string | null = null): Promise<boolean> {
    const row = this.chatRow(chatId, conversationId, messageId);
    if (!row) return Promise.resolve(false);
    if (row.text !== text) this.forgetSummary(`${chatId}:${messageId}`);
    row.text = text;
    row.revision = (row.revision ?? 0) + 1;
    const key = `${chatId}:${messageId}`;
    const shown = shownText !== null && chatId > 0 && this.chatAnswers.get(key)?.card === true && text.trim() !== '' ? shownText : null;
    if (shown === null) this.chatShownTexts.delete(key);
    else this.chatShownTexts.set(key, shown);
    return Promise.resolve(true);
  }

  cardShownTexts(userId: number, messageIds: readonly number[]): Promise<Map<number, string>> {
    const found = new Map<number, string>();
    if (userId <= 0) return Promise.resolve(found);
    for (const messageId of messageIds) {
      const shown = this.chatShownTexts.get(`${userId}:${messageId}`);
      const row = this.chatMessages.get(`${userId}:${messageId}`);
      if (shown !== undefined && row !== undefined && row.conversationId === null && this.chatAnswers.get(`${userId}:${messageId}`)?.card === true) found.set(messageId, shown);
    }
    return Promise.resolve(found);
  }

  getChatMessage(chatId: number, conversationId: ConversationId, messageId: number): Promise<ChatMessageRecord | null> {
    const key = `${chatId}:${messageId}`;
    const row = this.chatRow(chatId, conversationId, messageId);
    const answer = this.chatAnswers.get(key);
    return Promise.resolve(
      row && !this.isDeleted(row.conversationId)
        ? {
            ...withoutQuote(row),
            ...(answer?.card === true ? { card: true } : {}),
            ...(answer === undefined ? {} : { answerTier: answer.tier, answerRank: answer.rank, answerReplyTo: answer.replyTo, ...(answer.pageId === undefined ? {} : { answerPageId: answer.pageId }), ...answerOrigins(answer) }),
          }
        : null,
    );
  }

  setChatReaction(chatId: number, conversationId: ConversationId, messageId: number, reaction: string | null): Promise<boolean> {
    const key = `${chatId}:${messageId}`;
    if (this.chatRow(chatId, conversationId, messageId) === undefined) return Promise.resolve(false);
    if (reaction === null) this.chatReactions.delete(key);
    else this.chatReactions.set(key, reaction);
    return Promise.resolve(true);
  }

  answerPageSources(chatId: number, pageId: string): Promise<StoredSource[]> {
    const entry = [...this.chatAnswers].find(([key, answer]) => key.startsWith(`${chatId}:`) && answer.pageId === pageId);
    return Promise.resolve((entry?.[1].sources ?? []).map((source) => ({ ...source })));
  }

  answerPageChat(userId: number, pageId: string): Promise<string | null> {
    const key = [...this.chatAnswers].find(([at, answer]) => at.startsWith(`${userId}:`) && answer.pageId === pageId)?.[0];
    let id = key === undefined ? null : (this.chatMessages.get(key)?.conversationId ?? null);
    while (id !== null) {
      const row = this.conversations.get(id);
      if (row === undefined || row.userId !== userId || row.deletedAt !== null) return Promise.resolve(null);
      if (row.kind === 'chat') break;
      id = row.parentConversationId;
    }
    return Promise.resolve(id);
  }

  answerPageIn(userId: number, pageId: string, conversationId: ConversationId): Promise<boolean> {
    const page = this.answerPages.get(pageId);
    return page === undefined ? Promise.resolve(false) : pageBelongsTo(conversationId, page.conversationId ?? null, () => this.answerPageChat(userId, pageId));
  }

  chatMessageAnswered(chatId: number, messageId: number): Promise<boolean> {
    return Promise.resolve([...this.chatAnswers].some(([key, answer]) => key.startsWith(`${chatId}:`) && key !== `${chatId}:${messageId}` && answer.replyTo === messageId));
  }

  deleteChatMessage(chatId: number, conversationId: ConversationId, messageId: number): Promise<boolean> {
    if (this.chatRow(chatId, conversationId, messageId) === undefined) return Promise.resolve(false);
    return Promise.resolve(this.retitled(rowConversation(chatId, conversationId), () => this.dropRow(`${chatId}:${messageId}`)));
  }

  /** The answer a quote names, when it was drawn from other chats. */
  private boundAnswer(chatId: number, messageId: number | undefined): ChatContextRow['quoted'] {
    const key = `${chatId}:${messageId}`;
    const [row, answer] = [this.chatMessages.get(key), this.chatAnswers.get(key)];
    const { originChatId, sourceChatIds = [] } = answer ?? {};
    if (row === undefined || answer === undefined || (originChatId === undefined && sourceChatIds.length === 0)) return undefined;
    return { text: row.text, rank: answer.rank, ...(originChatId === undefined ? {} : { originChatId }), ...(sourceChatIds.length === 0 ? {} : { sourceChatIds: [...sourceChatIds] }) };
  }

  private groupBound({ originChatId, sourceChatIds = [], pageId }: Pick<ChatAnswerOf, 'originChatId' | 'sourceChatIds' | 'pageId'>): boolean {
    if (originChatId !== undefined || sourceChatIds.length > 0) return true;
    if (pageId === undefined) return false;
    const page = this.answerPages.get(pageId);
    return page === undefined || page.kind === 'summary' || page.chatId < 0 || page.originChatId !== undefined || (page.sourceChatIds ?? []).length > 0;
  }

  chatContext(query: ChatContextQuery): Promise<ChatContextRow[]> {
    const rows: ChatContextRow[] = [];
    for (const [key, message] of this.chatMessages) {
      if (message.chatId !== query.chatId || message.threadId !== query.threadId || message.date < query.since) continue;
      if (message.conversationId !== rowConversation(query.chatId, query.conversationId)) continue;
      if (message.text === '' || message.messageId === query.excludeMessageId) continue;
      const answer = this.chatAnswers.get(key);
      if (answer && rankHidden(answer, query)) continue;
      if (answer && !this.chatMessages.has(`${query.chatId}:${answer.replyTo}`)) continue;
      const { before } = query;
      if (before && !(message.date < before.date || (message.date.getTime() === before.date.getTime() && message.messageId < before.messageId))) continue;
      // A stored quote follows the rank rule of the answers; one without a rank is shown to no one.
      const quoteRank = message.quoteRank;
      const quoteShown =
        quoteRank === 'member' || (quoteRank === 'officer' && query.includeOfficerRows !== false) || (quoteRank === 'exec' && query.includeExecRows);
      const quote = quoteShown ? message.reply?.quote : undefined;
      const quoted = quote === undefined ? undefined : this.boundAnswer(query.chatId, message.reply?.messageId);
      const reaction = this.chatReactions.get(key);
      rows.push({
        messageId: message.messageId,
        date: message.date,
        senderId: message.senderId,
        senderName: message.senderName,
        text: message.text,
        bot: answer !== undefined,
        card: answer?.card ?? false,
        ...(answer?.card === true ? cardOf(this.pending.values(), message) : {}),
        ...(answer?.pageId === undefined ? {} : { pageId: answer.pageId }),
        ...(answer === undefined ? {} : { rank: answer.rank }),
        ...(answer?.originChatId === undefined ? {} : { originChatId: answer.originChatId }),
        ...(answer?.sourceChatIds === undefined || answer.sourceChatIds.length === 0 ? {} : { sourceChatIds: [...answer.sourceChatIds] }),
        ...(query.forSummary === true && answer !== undefined && this.groupBound(answer) ? { groupBound: true as const } : {}),
        ...(answer?.sources === undefined || answer.sources.length === 0 ? {} : { sources: answer.sources.map((source) => ({ ...source })) }),
        ...(message.reply?.messageId !== undefined ? { reply: { messageId: message.reply.messageId, ...(quote === undefined ? {} : { quote }) } } : quote === undefined ? {} : { reply: { quote } }),
        ...(quoted === undefined ? {} : { quoted }),
        ...(message.mentions === undefined ? {} : { mentions: message.mentions.map((pick) => ({ ...pick })) }),
        ...(reaction === undefined ? {} : { reaction }),
      });
    }
    return Promise.resolve(
      rows.sort((a, b) => (query.forSummary === true ? -1 : 1) * (b.date.getTime() - a.date.getTime() || b.messageId - a.messageId)).slice(0, Math.max(0, query.limit)),
    );
  }

  /** The last allocated message id of each chat, like chat_id_counters. */
  readonly chatIdCounters = new Map<number, number>();

  allocateChatMessageId(chatId: number): Promise<number> {
    const last = this.chatIdCounters.get(chatId);
    const next = last === undefined ? FIRST_ALLOCATED_CHAT_MESSAGE_ID : last + 1;
    if (next >= 0) return Promise.reject(new Error('chat_id_counters_last_id_negative'));
    this.chatIdCounters.set(chatId, next);
    return Promise.resolve(next);
  }

  searchChatMessages(query: ChatMessageQuery): Promise<ChatMessageRecord[]> {
    const chats = new Set(query.chatIds);
    const found = [...this.chatMessages.values()]
      .filter((m) => chats.has(m.chatId) && m.date >= query.since && (query.until === undefined || m.date <= query.until))
      .filter((m) => m.chatId < 0 || m.conversationId === null || this.liveConversation(m.chatId, m.conversationId) !== null)
      .filter((m) => m.chatId < 0 || query.privateRows === 'all' || m.conversationId === query.privateRows.only)
      .filter((m) => {
        const answer = this.chatAnswers.get(`${m.chatId}:${m.messageId}`);
        if (answer && !query.includeExecRows && (answer.tier === 'exec' || answer.rank === 'exec')) return false;
        return !(answer && query.includeOfficerRows === false && answer.rank === 'officer');
      })
      .filter((m) => {
        const answer = this.chatAnswers.get(`${m.chatId}:${m.messageId}`);
        return !answer || this.chatMessages.has(`${m.chatId}:${answer.replyTo}`);
      })
      .filter((m) => {
        const { originChatId = m.chatId, sourceChatIds = [] } = this.chatAnswers.get(`${m.chatId}:${m.messageId}`) ?? {};
        return query.ownChatOnly !== true || [originChatId, ...sourceChatIds].every((chatId) => chatId === m.chatId);
      })
      .filter((m) => query.filesOnly !== true || (!this.chatAnswers.has(`${m.chatId}:${m.messageId}`) && new RegExp(FILE_MARKER_PATTERN).test(m.text)))
      .filter((m) => (query.senderIds === undefined ? (query.filesOnly === true && query.terms.length === 0) || textMatches(m.text, query.terms, query.match) : m.senderId !== null && query.senderIds.includes(m.senderId) && m.text !== ''))
      .sort((a, b) => b.date.getTime() - a.date.getTime() || b.messageId - a.messageId)
      .slice(0, Math.max(0, query.limit))
      .map((m) => {
        const answer = this.chatAnswers.get(`${m.chatId}:${m.messageId}`);
        const card = answer?.card === true ? { card: true, ...cardStateOf(this.pending.values(), m) } : {};
        const origins = answer === undefined ? {} : answerOrigins(answer);
        const conversation = this.conversations.get(m.conversationId ?? '');
        return { ...withoutQuote(m), bot: answer !== undefined, ...(conversation === undefined ? {} : { conversation: { kind: conversation.kind, title: conversation.title } }), ...(Object.keys(origins).length === 0 ? {} : { answerRank: answer?.rank ?? null, ...origins }), ...card };
      });
    return Promise.resolve(found);
  }

  /** The start marks by chat and conversation, like conversation_memory. */
  readonly historyStarts = new Map<string, { chatId: number; conversationId: ConversationId; start: ChatRowCursor; summary?: ConversationSummary | null; epoch?: number; claimedAt?: Date | null }>();

  /** As the trigger on chat_messages. */
  private forgetSummary(messageKey: string): void {
    const message = this.chatMessages.get(messageKey);
    const row = message === undefined ? undefined : this.historyStarts.get(`${message.chatId}:${message.conversationId}`);
    if (message === undefined || row === undefined || (!row.summary && !row.claimedAt)) return;
    if (isBefore(message, row.start) || (row.summary && isBefore(message, row.summary.to))) Object.assign(row, { summary: null, claimedAt: null, epoch: (row.epoch ?? 0) + 1 });
  }

  conversationSummary(chatId: number, conversationId: ConversationId): Promise<ConversationSummary | null> {
    return Promise.resolve(this.historyStarts.get(`${chatId}:${conversationId}`)?.summary ?? null);
  }

  claimSummary(chatId: number, conversationId: ConversationId, { at, staleBefore, discard }: { at: Date; staleBefore: Date; discard: boolean }): Promise<SummaryClaim | null> {
    const row = this.historyStarts.get(`${chatId}:${conversationId}`);
    if (row === undefined || (row.claimedAt && row.claimedAt > staleBefore) || this.conversations.get(conversationId ?? '')?.kind === 'thread') return Promise.resolve(null);
    Object.assign(row, { claimedAt: at, epoch: (row.epoch ?? 0) + 1, ...(discard ? { summary: null } : {}) });
    return Promise.resolve({ epoch: row.epoch!, start: row.start, summary: row.summary ?? null });
  }

  settleSummary(chatId: number, conversationId: ConversationId, epoch: number, summary: ConversationSummary | null): Promise<boolean> {
    const row = this.historyStarts.get(`${chatId}:${conversationId}`);
    if (row?.epoch !== epoch) return Promise.resolve(false);
    Object.assign(row, { claimedAt: null, ...(summary === null ? {} : { summary }) });
    return Promise.resolve(true);
  }

  historyStart(chatId: number, conversationId: ConversationId): Promise<ChatRowCursor | null> {
    return Promise.resolve(this.historyStarts.get(`${chatId}:${conversationId}`)?.start ?? null);
  }

  setHistoryStart(chatId: number, conversationId: ConversationId, start: ChatRowCursor): Promise<void> {
    const key = `${chatId}:${conversationId}`;
    const row = this.historyStarts.get(key);
    if (row === undefined || isBefore(row.start, start)) this.historyStarts.set(key, { ...row, chatId, conversationId, start });
    return Promise.resolve();
  }

  chatMark(chatId: number, conversationId: ConversationId, since: Date): Promise<string> {
    const rows = [...this.chatMessages]
      .filter(([, message]) => message.chatId === chatId && message.conversationId === rowConversation(chatId, conversationId) && message.threadId === null && message.date >= since)
      .map(([key, message]) => `${message.messageId}:${message.revision ?? 0}:${this.chatReactions.get(key) ?? ''}`);
    return Promise.resolve(rows.sort().join(','));
  }

  purgeChatMessages(before: Date): Promise<number> {
    let purged = 0;
    for (const [key, message] of this.chatMessages) {
      if (message.conversationId === null && message.date < before) {
        this.dropRow(key);
        purged += 1;
      }
    }
    const holds = (chatId: number): boolean => [...this.chatMessages.values()].some((message) => message.chatId === chatId && message.conversationId === null);
    for (const [key, row] of this.historyStarts) if (row.conversationId === null && (row.start.date < before || !holds(row.chatId))) this.historyStarts.delete(key);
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
    const source = this.chatRow(save.fact.sourceChatId, save.sourceConversationId, save.fact.sourceMessageId);
    if (!source || this.isDeleted(source.conversationId) || (source.revision ?? 0) !== save.sourceRevision || source.date < save.sourceSince) {
      Object.assign(action, { state: 'cancelled', resolvedAt: save.now });
      return Promise.resolve('source_gone');
    }
    const saved = { id: randomUUID(), ...save.fact };
    this.savedFacts.push(saved);
    this.factActions.set(saved.id, save.actionId);
    Object.assign(action, { state: 'done', resolvedAt: save.now });
    return Promise.resolve('saved');
  }

  findRegisterPeople(query: RegisterQuery): Promise<RegisterPerson[]> {
    const has = (value: string | null, part: string): boolean => value !== null && value.toLowerCase().includes(part.toLowerCase());
    const found = [...this.register.values()]
      .filter((p) => query.text === undefined || has(p.name, query.text) || has(p.telegramUsername, normalizeUsername(query.text)))
      .filter((p) => query.team === undefined || has(p.team, query.team))
      .filter((p) => query.role === undefined || has(p.role, query.role))
      .filter((p) => query.country === undefined || p.country === query.country)
      .filter((p) => query.telegramIds === undefined || (p.telegramId !== null && query.telegramIds.includes(p.telegramId)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, Math.max(0, query.limit));
    return Promise.resolve(found.map((p) => ({ ...p })));
  }

  getRegisterPerson(id: string): Promise<RegisterPerson | null> {
    const row = this.register.get(id);
    return Promise.resolve(row ? { ...row } : null);
  }

  findRegisterPersonByContact(contact: { telegramId?: number; linearId?: string; email?: string; telegramUsername?: string }): Promise<RegisterPerson | null> {
    const all = [...this.register.values()];
    const row =
      (contact.telegramId === undefined ? undefined : all.find((p) => p.telegramId === contact.telegramId)) ??
      (contact.linearId === undefined ? undefined : all.find((p) => p.linearId === contact.linearId)) ??
      (contact.email === undefined ? undefined : all.find((p) => p.email === normalizeEmail(contact.email!))) ??
      (contact.telegramUsername === undefined ? undefined : all.find((p) => p.telegramUsername === normalizeUsername(contact.telegramUsername!)));
    return Promise.resolve(row ? { ...row } : null);
  }

  matchRegisterPeople(key: string, options: { email?: boolean } = {}): Promise<RegisterPerson[]> {
    const text = key.trim().toLowerCase();
    const found = [...this.register.values()]
      .filter((p) => p.name.toLowerCase() === text || p.telegramUsername === normalizeUsername(text) || (options.email !== false && p.email === normalizeEmail(text)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, 10);
    return Promise.resolve(found.map((p) => ({ ...p })));
  }

  findRegisterPeopleByName(name: string): Promise<RegisterPerson[]> {
    const text = name.trim().toLowerCase();
    const found = [...this.register.values()].filter((p) => p.name.trim().toLowerCase() === text);
    return Promise.resolve(found.map((p) => ({ ...p })));
  }

  /** The unique rules of the table: a Telegram id, username or email held by another entry. */
  private registerClash(other: string | null, fields: { name?: string | null; telegramId?: number | null; linearId?: string | null; telegramUsername?: string | null; email?: string | null }): boolean {
    return [...this.register.values()].some(
      (p) =>
        p.id !== other &&
        ((fields.name != null && p.name.trim().toLowerCase() === fields.name.trim().toLowerCase()) ||
          (fields.telegramId != null && p.telegramId === fields.telegramId) ||
          (fields.linearId != null && p.linearId === fields.linearId) ||
          (fields.telegramUsername != null && p.telegramUsername === normalizeUsername(fields.telegramUsername)) ||
          (fields.email != null && p.email === normalizeEmail(fields.email))),
    );
  }

  getMemberDetails(telegramId: number): Promise<MemberDetails | null> {
    return Promise.resolve(structuredClone(this.memberDetails.get(telegramId) ?? null));
  }

  listMemberDetails({ telegramIds, email }: MemberDetailsQuery = {}): Promise<MemberDetails[]> {
    const found = [...this.memberDetails.values()]
      .filter((form) => telegramIds === undefined || telegramIds.includes(form.telegramId))
      .filter((form) => email === undefined || form.email === normalizeEmail(email))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.telegramId - b.telegramId);
    return Promise.resolve(structuredClone(found));
  }

  saveMemberDetails({ now, ...typed }: NewMemberDetails): Promise<void> {
    const createdAt = this.memberDetails.get(typed.telegramId)?.createdAt ?? now;
    this.memberDetails.set(typed.telegramId, { ...typed, email: normalizeEmail(typed.email), createdAt, updatedAt: now });
    return Promise.resolve();
  }

  claimDetailsNote(telegramId: number, now: Date, notAfter: Date): Promise<boolean> {
    const row = [...this.register.values()].find((person) => person.telegramId === telegramId);
    if (row === undefined || !this.beforeDetails.has(row.id) || (row.email && row.role) || this.memberDetails.has(telegramId)) return Promise.resolve(false);
    const last = this.detailsNoteAt.get(row.id);
    if (last !== undefined && last > notAfter) return Promise.resolve(false);
    this.detailsNoteAt.set(row.id, now);
    return Promise.resolve(true);
  }

  detailsStanding(telegramId: number): Promise<DetailsStanding> {
    const row = [...this.register.values()].find((entry) => entry.telegramId === telegramId);
    return Promise.resolve({
      submitted: this.memberDetails.has(telegramId),
      register: row === undefined ? null : { beforeDetails: this.beforeDetails.has(row.id), email: row.email, role: row.role },
    });
  }

  insertRegisterPerson(person: NewRegisterPerson): Promise<RegisterPerson | null> {
    if (!fieldsAllowed({ name: person.name, telegramUsername: person.telegramUsername ?? null, team: person.team ?? null, role: person.role ?? null }) || this.registerClash(null, person)) return Promise.resolve(null);
    const row: RegisterPerson = {
      id: randomUUID(),
      name: person.name,
      telegramId: person.telegramId ?? null,
      telegramIdByUsername: false,
      telegramUsername: person.telegramUsername == null ? null : normalizeUsername(person.telegramUsername),
      email: person.email == null ? null : normalizeEmail(person.email),
      linearId: person.linearId ?? null,
      country: person.country ?? null,
      team: person.team ?? null,
      role: person.role ?? null,
      source: person.source,
      updatedBy: null,
      emailBy: null,
      createdAt: person.now,
      updatedAt: person.now,
    };
    this.register.set(row.id, row);
    return Promise.resolve({ ...row });
  }

  fillRegisterPerson(id: string, fill: RegisterFill, now: Date): Promise<boolean> {
    const row = this.register.get(id);
    if (!row) return Promise.resolve(false);
    if (!fieldsAllowed({ name: fill.name, telegramUsername: fill.telegramUsername, team: fill.team, role: fill.role })) return Promise.resolve(false);
    if (fill.expectEmail !== undefined && row.email !== normalizeEmail(fill.expectEmail)) return Promise.resolve(false);
    let changed = false;
    if (fill.telegramId !== undefined && row.telegramId === null && !this.registerClash(id, { telegramId: fill.telegramId })) {
      row.telegramId = fill.telegramId;
      changed = true;
    }
    if (fill.name !== undefined && row.name.length === 0 && !this.registerClash(id, { name: fill.name })) {
      row.name = fill.name;
      changed = true;
    }
    if (fill.linearId !== undefined && row.linearId === null && !row.telegramIdByUsername && !this.registerClash(id, { linearId: fill.linearId })) {
      row.linearId = fill.linearId;
      changed = true;
    }
    if (fill.telegramUsername != null && row.telegramUsername === null && !this.registerClash(id, { telegramUsername: fill.telegramUsername })) {
      row.telegramUsername = normalizeUsername(fill.telegramUsername);
      changed = true;
    }
    if (fill.email != null && row.email === null && !this.registerClash(id, { email: fill.email })) {
      row.email = normalizeEmail(fill.email);
      row.emailBy = null;
      changed = true;
    }
    if (fill.country != null && row.country === null) {
      row.country = fill.country;
      changed = true;
    }
    if (fill.team != null && row.team === null) {
      row.team = fill.team;
      changed = true;
    }
    if (fill.role != null && row.role === null) {
      row.role = fill.role;
      changed = true;
    }
    if (changed) row.updatedAt = now;
    return Promise.resolve(changed);
  }

  async linkRegisterLinear(link: RegisterLink): Promise<RegisterLinkOutcome> {
    const position = await this.positions.find(link.positionId);
    if (position?.state !== 'confirmed' || position.userId !== link.telegramId) return 'skipped';
    const email = normalizeEmail(link.email);
    if ([...this.memberDetails.values()].some((form) => form.email === email && form.telegramId !== link.telegramId)) return 'two';
    const entries = [...this.register.values()].filter((p) => p.telegramId === link.telegramId || p.email === email || (p.linearId !== null && link.linearIds.includes(p.linearId)));
    const plan = planRegisterLink({ link: { ...link, email }, place: position, entries, roles: this.structureRoles });
    const proven = { telegramId: link.telegramId, telegramIdByUsername: false, email, emailBy: link.telegramId, updatedAt: link.now };
    if (plan.outcome === 'insert') {
      if (!fieldsAllowed({ name: link.name }) || this.registerClash(null, { name: link.name })) return 'two';
      const id = randomUUID();
      this.register.set(id, { ...proven, id, name: link.name, linearId: link.linearIds[0]!, telegramUsername: null, country: null, team: null, role: null, source: 'telegram', updatedBy: null, createdAt: link.now });
      this.positionInvites.noteLink(position.adjusts ?? position.id, { entryId: id, at: link.now, target: null, own: null });
      return 'linked';
    }
    if (plan.outcome !== 'write') return plan.outcome;
    const { target, merge, linearId } = plan;
    const whole = merge === null && target.telegramId !== null && !target.telegramIdByUsername && target.email !== null && target.linearId !== null;
    if (!whole) this.positionInvites.noteLink(position.adjusts ?? position.id, structuredClone({ entryId: target.id, at: link.now, target, own: merge }));
    if (merge !== null) {
      this.register.delete(merge.id);
      if (this.beforeDetails.has(merge.id)) this.beforeDetails.add(target.id);
      const asked = [target.id, merge.id].flatMap((id) => this.detailsNoteAt.get(id) ?? []).sort((a, b) => b.getTime() - a.getTime())[0];
      if (asked !== undefined) this.detailsNoteAt.set(target.id, asked);
      for (const field of ['telegramUsername', 'country', 'team', 'updatedBy'] as const) Object.assign(target, { [field]: target[field] ?? merge[field] });
      if (merge.createdAt < target.createdAt) target.createdAt = merge.createdAt;
    }
    Object.assign(target, proven, { linearId });
    return 'linked';
  }

  async unlinkRegisterLinear(inviteId: string, now: Date): Promise<RegisterUnlinkOutcome> {
    const invite = await this.positionInvites.find(inviteId);
    const made = this.positionInvites.links.get(inviteId);
    if (invite === null || invite.disownedAt === null || made === undefined) return 'none';
    const { entryId, at, target, own } = made;
    const entry = this.register.get(entryId);
    if (entry !== undefined && entry.telegramId === invite.takenBy) {
      const placed = (await this.positions.of(invite.takenBy!)).some(({ state }) => state === 'confirmed');
      const edited = entry.emailBy !== invite.takenBy || (entry.updatedBy !== null && entry.updatedAt > at);
      if (placed || edited || (target === null && this.structureRoles.some(({ registerPersonId }) => registerPersonId === entryId))) return 'kept';
      if (own !== null && this.registerClash(entryId, own)) return 'kept';
      if (target === null) this.register.delete(entryId);
      else this.register.set(entryId, { ...target, updatedAt: now });
      if (own !== null) this.register.set(own.id, { ...own, updatedAt: now });
    }
    this.positionInvites.links.delete(inviteId);
    return 'undone';
  }

  applyRegisterChange(change: RegisterChange): Promise<RegisterChangeOutcome> {
    const action = this.pending.get(change.actionId);
    if (!action || action.state !== 'running') return Promise.resolve('not_running');
    const done = (): RegisterChangeOutcome => {
      Object.assign(action, { state: 'done', resolvedAt: change.now, ...(change.kept === undefined ? {} : { payload: structuredClone(change.kept) }) });
      return 'done';
    };
    if (!fieldsAllowed(change.after)) return Promise.resolve('conflict');
    if (change.personId === null) {
      if (change.after.name === undefined) return Promise.resolve('missing');
      if (this.registerClash(null, change.after)) return Promise.resolve('conflict');
      const row: RegisterPerson = {
        id: randomUUID(),
        name: change.after.name,
        telegramId: null,
        telegramIdByUsername: false,
        telegramUsername: change.after.telegramUsername == null ? null : normalizeUsername(change.after.telegramUsername),
        email: change.after.email == null ? null : normalizeEmail(change.after.email),
        linearId: null,
        country: change.after.country ?? null,
        team: change.after.team ?? null,
        role: change.after.role ?? null,
        source: 'card',
        updatedBy: change.updatedBy,
        emailBy: change.after.email == null ? null : change.updatedBy,
        createdAt: change.now,
        updatedAt: change.now,
      };
      this.register.set(row.id, row);
      return Promise.resolve(done());
    }
    const row = this.register.get(change.personId);
    if (!row) return Promise.resolve('missing');
    for (const key of Object.keys(change.before) as (keyof RegisterFields)[]) {
      if (row[key] !== change.before[key]) return Promise.resolve('stale');
    }
    if (this.registerClash(change.personId, change.after)) return Promise.resolve('conflict');
    const after = change.after;
    const email = after.email == null ? null : normalizeEmail(after.email);
    const keyStays = row.telegramId !== null && (change.stateKeptFor ?? []).includes(row.telegramId);
    if (row.email !== null && email !== null && email !== row.email && !keyStays) this.moveReminderState(row.email, email);
    if (after.name !== undefined) row.name = after.name;
    if (after.telegramUsername !== undefined) row.telegramUsername = after.telegramUsername === null ? null : normalizeUsername(after.telegramUsername);
    if (after.email !== undefined && (email !== row.email || confirmsAddress(row, change.updatedBy))) row.emailBy = change.updatedBy;
    if (after.email !== undefined) row.email = after.email === null ? null : normalizeEmail(after.email);
    if (after.country !== undefined) row.country = after.country;
    if (after.team !== undefined) row.team = after.team;
    if (after.role !== undefined) row.role = after.role;
    Object.assign(row, { updatedBy: change.updatedBy, updatedAt: change.now });
    return Promise.resolve(done());
  }

  searchSavedFacts(query: SavedFactQuery): Promise<SavedFact[]> {
    const found = this.savedFacts
      .filter((f) => query.sourceChatId === undefined || f.sourceChatId === query.sourceChatId)
      .filter((f) => !query.membersOnly || f.visibility === 'members')
      .filter((f) => textMatches(f.text, query.terms, query.match))
      .sort((a, b) => b.sourceDate.getTime() - a.sourceDate.getTime() || b.savedAt.getTime() - a.savedAt.getTime())
      .slice(0, Math.max(0, query.limit))
      .map((f) => ({ ...f }));
    return Promise.resolve(found);
  }

  savePoll(poll: NewPoll): Promise<Poll> {
    const existing = [...this.polls.values()].find((p) => p.telegramPollId === poll.telegramPollId);
    if (existing) return Promise.resolve(structuredClone(existing));
    const saved: Poll = { id: randomUUID(), ...structuredClone(poll), closedAt: null, totals: structuredClone(poll.totals ?? null) };
    this.polls.set(saved.id, saved);
    return Promise.resolve(structuredClone(saved));
  }

  findPollByTelegramId(telegramPollId: string): Promise<Poll | null> {
    const found = [...this.polls.values()].find((p) => p.telegramPollId === telegramPollId);
    return Promise.resolve(found ? structuredClone(found) : null);
  }

  findPollById(id: string): Promise<Poll | null> {
    const found = this.polls.get(id);
    return Promise.resolve(found ? structuredClone(found) : null);
  }

  listPollsInChat(chatId: number, limit: number): Promise<Poll[]> {
    const found = [...this.polls.values()]
      .filter((p) => p.chatId === chatId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, limit));
    return Promise.resolve(structuredClone(found));
  }

  recordPollAnswer(answer: PollAnswer): Promise<void> {
    const key = `${answer.pollId}:${answer.telegramUserId}`;
    if (answer.optionIds.length === 0) this.pollVotes.delete(key);
    else this.pollVotes.set(key, { ...answer, optionIds: [...answer.optionIds], optionPersistentIds: [...answer.optionPersistentIds] });
    return Promise.resolve();
  }

  updatePollTotals(pollId: string, totals: PollTotals, closedAt: Date | null): Promise<void> {
    const poll = this.polls.get(pollId);
    if (poll && (poll.closedAt === null || closedAt !== null)) {
      poll.totals = structuredClone(totals);
      poll.closedAt = poll.closedAt ?? closedAt;
    }
    return Promise.resolve();
  }

  pollAnswers(pollId: string): Promise<PollAnswer[]> {
    const found = [...this.pollVotes.values()]
      .filter((a) => a.pollId === pollId)
      .sort((a, b) => a.answeredAt.getTime() - b.answeredAt.getTime() || a.telegramUserId - b.telegramUserId)
      .map((a) => ({ ...a, optionIds: [...a.optionIds], optionPersistentIds: [...a.optionPersistentIds] }));
    return Promise.resolve(found);
  }

  registerNamesByTelegramId(telegramIds: readonly number[], options?: { confirmed: true }): Promise<Map<number, string>> {
    const names = new Map<number, string>();
    for (const person of this.register.values()) {
      if (options?.confirmed === true && (person.telegramIdByUsername || (person.source === 'telegram' && person.email === null))) continue;
      if (person.telegramId !== null && telegramIds.includes(person.telegramId)) names.set(person.telegramId, person.name);
    }
    return Promise.resolve(names);
  }

  recordGroupMembership(event: GroupMembershipEvent): Promise<GroupMembershipResult> {
    const key = `${event.chatId}:${event.telegramId}`;
    const existing = this.groupMemberships.get(key);
    if (!existing) {
      this.groupMemberships.set(key, {
        chatId: event.chatId,
        telegramId: event.telegramId,
        status: event.status,
        firstSeenAt: event.at,
        lastSeenAt: event.at,
        leftAt: event.status === 'left' ? event.at : null,
        source: event.source,
      });
    } else if (event.source === 'import') {
      // The import only inserts missing rows and refreshes rows already 'member';
      // a 'left' row and an earlier last_seen_at stay as they are.
      if (existing.status === 'member' && event.at > existing.lastSeenAt) existing.lastSeenAt = event.at;
    } else {
      const wasLeft = existing.status === 'left';
      existing.status = event.status;
      if (event.at > existing.lastSeenAt) existing.lastSeenAt = event.at;
      if (event.status === 'member') existing.leftAt = null;
      else existing.leftAt = wasLeft ? (existing.leftAt ?? event.at) : event.at;
      existing.source = event.source;
    }
    const duplicateUsernames =
      event.profile === undefined
        ? 0
        : this.syncRegisterFromProfile(event.telegramId, event.profile, event.at, event.allowNewPerson && event.status === 'member');
    return Promise.resolve({ duplicateUsernames });
  }

  /**
   * Fills the register entry of this Telegram id from a profile, as the database transaction does.
   * Creates an entry only when allowed; otherwise refreshes an existing one and ignores an unknown id.
   * Returns how many Telegram entries dropped a duplicate username.
   */
  private syncRegisterFromProfile(telegramId: number, profile: MembershipProfile, now: Date, allowNewPerson: boolean): number {
    const name = profileName(profile);
    const username = profileUsername(profile);
    const toSyncPerson = (person: RegisterPerson): RegisterSyncPerson => ({
      id: person.id,
      name: person.name,
      telegramId: person.telegramId,
      telegramUsername: person.telegramUsername,
      linearId: person.linearId,
      email: person.email,
      role: person.role,
      source: person.source,
    });
    const existingRow = [...this.register.values()].find((p) => p.telegramId === telegramId);
    const holderRow = username === null ? undefined : [...this.register.values()].find((p) => p.telegramUsername === username);
    const existing = existingRow === undefined ? null : toSyncPerson(existingRow);
    const usernameHolder = holderRow === undefined ? null : toSyncPerson(holderRow);
    const nameHolderIds =
      name === null
        ? []
        : [...this.register.values()].filter((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase()).map((p) => p.id);
    const action = planRegisterSync({ telegramId, profile, allowNewPerson, existing, usernameHolder, nameHolderIds });
    if (action.action === 'none') return 0;
    if (action.action === 'create') {
      if (action.clearUsernameId !== null) {
        const holder = this.register.get(action.clearUsernameId);
        if (holder !== undefined && holder.telegramId !== null) {
          holder.telegramUsername = null;
          holder.updatedAt = now;
        }
      }
      const row: RegisterPerson = {
        id: randomUUID(),
        name: action.name,
        telegramId,
        telegramIdByUsername: false,
        telegramUsername: action.username,
        email: null,
        linearId: null,
        country: null,
        team: null,
        role: null,
        source: 'telegram',
        updatedBy: null,
        emailBy: null,
        createdAt: now,
        updatedAt: now,
      };
      this.register.set(row.id, row);
      return 0;
    }
    if (action.action === 'attach') {
      const target = this.register.get(action.targetId);
      if (target === undefined) return 0;
      if (this.structureRoles.some((role) => role.registerPersonId === action.targetId)) return 0;
      target.telegramId = telegramId;
      target.telegramIdByUsername = true;
      target.updatedAt = now;
      return 0;
    }
    if (action.clearUsernameId !== null) {
      const holder = this.register.get(action.clearUsernameId);
      if (holder !== undefined && holder.telegramId !== null) {
        holder.telegramUsername = null;
        holder.updatedAt = now;
      }
    }
    const target = this.register.get(action.targetId);
    if (target === undefined) return 0;
    if (action.name !== null) target.name = action.name;
    if (action.username !== null) target.telegramUsername = action.username;
    if (action.clearOwnUsername) target.telegramUsername = null;
    target.updatedAt = now;
    return action.clearOwnUsername ? 1 : 0;
  }

  listGroupMemberships(chatId?: number): Promise<GroupMembership[]> {
    const rows = [...this.groupMemberships.values()]
      .filter((row) => chatId === undefined || row.chatId === chatId)
      .sort((a, b) => a.chatId - b.chatId || a.telegramId - b.telegramId)
      .map((row) => ({ ...row }));
    return Promise.resolve(rows);
  }

  listMembershipsOf(telegramId: number): Promise<GroupMembership[]> {
    const rows = [...this.groupMemberships.values()].filter((row) => row.telegramId === telegramId).sort((a, b) => a.chatId - b.chatId);
    return Promise.resolve(rows.map((row) => ({ ...row })));
  }

  recentMentions(userId: number, questions: number): Promise<MentionPick[]> {
    const named = [...this.chatMessages.values()]
      .filter((row) => row.chatId === userId && row.senderId === userId && row.mentions !== undefined && !this.isDeleted(row.conversationId))
      .sort((a, b) => b.date.getTime() - a.date.getTime() || b.messageId - a.messageId);
    return Promise.resolve(named.slice(0, questions).flatMap((row) => row.mentions!.map((pick) => ({ ...pick }))));
  }

  chatTitles(chatIds: readonly number[]): Promise<Map<number, string>> {
    const latest = new Map<number, { title: string; at: number; messageId: number }>();
    for (const message of this.chatMessages.values()) {
      if (!chatIds.includes(message.chatId) || message.chatTitle === null || message.chatTitle === '') continue;
      const current = latest.get(message.chatId);
      const at = message.date.getTime();
      if (current === undefined || at > current.at || (at === current.at && message.messageId > current.messageId)) {
        latest.set(message.chatId, { title: message.chatTitle, at, messageId: message.messageId });
      }
    }
    return Promise.resolve(new Map([...latest.entries()].map(([id, entry]) => [id, entry.title])));
  }

  listStructureRoles(workspace?: KnowledgeWorkspace): Promise<StructureRole[]> {
    const rows = this.structureRoles
      .filter((row) => workspace === undefined || row.workspace === workspace)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((row) => ({ ...row }));
    return Promise.resolve(rows);
  }

  replaceStructureRoles(workspace: KnowledgeWorkspace, roles: readonly StructureRoleInput[], pageEditedAt: Date, extractedAt: Date): Promise<StructureRole[]> {
    for (let i = this.structureRoles.length - 1; i >= 0; i -= 1) {
      if (this.structureRoles[i]!.workspace === workspace) this.structureRoles.splice(i, 1);
    }
    const written: StructureRole[] = [];
    for (const input of roles) {
      const key = normalizeName(input.name);
      const matches = [...this.register.values()].filter((person) => person.source !== 'telegram' && !person.telegramIdByUsername && normalizeName(person.name) === key);
      const registerPersonId = matches.length === 1 ? matches[0]!.id : null;
      const row: StructureRole = { ...input, id: randomUUID(), workspace, registerPersonId, extractedAt, pageEditedAt };
      this.structureRoles.push(row);
      written.push({ ...row });
    }
    return Promise.resolve(written);
  }

  saveForumTopic(topic: SaveForumTopic): Promise<void> {
    if (topic.keepExisting === true && this.forumTopics.has(`${topic.chatId}:${topic.threadId}`)) return Promise.resolve();
    this.forumTopics.set(`${topic.chatId}:${topic.threadId}`, { chatId: topic.chatId, threadId: topic.threadId, name: topic.name, updatedAt: topic.now });
    return Promise.resolve();
  }

  listForumTopics(chatId: number): Promise<ForumTopic[]> {
    const rows = [...this.forumTopics.values()].filter((topic) => topic.chatId === chatId).sort((a, b) => a.threadId - b.threadId).map((topic) => ({ ...topic }));
    return Promise.resolve(rows);
  }

  createStatusAsk(ask: NewStatusAsk): Promise<StatusAsk> {
    const key = `${ask.chatId}:${ask.messageId}`;
    if (this.statusAsks.has(key)) return Promise.reject(new Error('duplicate status ask'));
    const row: StatusAsk = { ...ask, issueIdentifiers: [...ask.issueIdentifiers], answeredAt: null };
    this.statusAsks.set(key, row);
    return Promise.resolve({ ...row, issueIdentifiers: [...row.issueIdentifiers] });
  }

  findStatusAskByMessage(chatId: number, messageId: number): Promise<StatusAsk | null> {
    const row = this.statusAsks.get(`${chatId}:${messageId}`);
    return Promise.resolve(row ? { ...row, issueIdentifiers: [...row.issueIdentifiers] } : null);
  }

  listStatusAsksInThread(chatId: number, threadId: number): Promise<StatusAsk[]> {
    const rows = [...this.statusAsks.values()]
      .filter((ask) => ask.chatId === chatId && ask.threadId === threadId)
      .sort((a, b) => b.messageId - a.messageId)
      .map((ask) => ({ ...ask, issueIdentifiers: [...ask.issueIdentifiers] }));
    return Promise.resolve(rows);
  }

  markStatusAskAnswered(chatId: number, messageId: number, personTelegramId: number, at: Date): Promise<boolean> {
    const row = this.statusAsks.get(`${chatId}:${messageId}`);
    if (!row || row.personTelegramId !== personTelegramId || row.answeredAt !== null) return Promise.resolve(false);
    row.answeredAt = at;
    return Promise.resolve(true);
  }

  listStatusAsksSince(chatId: number, since: Date): Promise<StatusAsk[]> {
    const rows = [...this.statusAsks.values()]
      .filter((ask) => ask.chatId === chatId && ask.askedAt >= since)
      .sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime() || a.messageId - b.messageId)
      .map((ask) => ({ ...ask, issueIdentifiers: [...ask.issueIdentifiers] }));
    return Promise.resolve(rows);
  }

  purgeStatusAsks(before: Date): Promise<number> {
    let purged = 0;
    for (const [key, ask] of this.statusAsks) {
      if (ask.askedAt < before) {
        this.statusAsks.delete(key);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  purgePolls(before: Date): Promise<number> {
    let purged = 0;
    for (const [id, poll] of this.polls) {
      if (poll.createdAt < before) {
        this.polls.delete(id);
        for (const key of [...this.pollVotes.keys()]) if (key.startsWith(`${id}:`)) this.pollVotes.delete(key);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  createDevMessage(message: NewDevMessage): Promise<string | null> {
    if ([...this.devMessages.values()].some((row) => row.telegramMessageId === message.telegramMessageId)) return Promise.resolve(null);
    const id = randomUUID();
    this.devMessages.set(id, { id, ...structuredClone(message), readAt: null });
    return Promise.resolve(id);
  }

  pruneDevMessages(before: Date): Promise<number> {
    let pruned = 0;
    for (const [id, row] of this.devMessages) {
      if (row.readAt !== null && row.readAt < before) {
        this.devMessages.delete(id);
        pruned += 1;
      }
    }
    return Promise.resolve(pruned);
  }

  createIdea(idea: NewIdea): Promise<Idea> {
    const saved: Idea = { id: randomUUID(), ...structuredClone(idea), status: 'new', decidedAt: null, notifiedAt: null };
    this.ideas.set(saved.id, saved);
    return Promise.resolve(structuredClone(saved));
  }

  listIdeas(filter: IdeaFilter): Promise<Idea[]> {
    const found = [...this.ideas.values()]
      .filter((i) => filter.status === undefined || i.status === filter.status)
      .filter((i) => filter.notified === undefined || (i.notifiedAt !== null) === filter.notified)
      .filter((i) => filter.ids === undefined || filter.ids.includes(i.id))
      .sort((a, b) => (filter.order === 'oldest' ? -1 : 1) * (b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)))
      .slice(0, filter.limit);
    return Promise.resolve(structuredClone(found));
  }

  markIdeasNotified(ids: readonly string[], at: Date): Promise<void> {
    for (const id of ids) {
      const idea = this.ideas.get(id);
      if (idea) idea.notifiedAt = at;
    }
    return Promise.resolve();
  }

  decideIdea(id: string, status: 'taken' | 'skipped', at: Date): Promise<boolean> {
    const idea = this.ideas.get(id);
    if (!idea || idea.status !== 'new') return Promise.resolve(false);
    idea.status = status;
    idea.decidedAt = at;
    return Promise.resolve(true);
  }

  purgeIdeas(before: Date): Promise<number> {
    let purged = 0;
    for (const [id, idea] of this.ideas) {
      if (idea.status !== 'new' && idea.decidedAt !== null && idea.decidedAt < before) {
        this.ideas.delete(id);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  createChatReminder(reminder: NewChatReminder): Promise<ChatReminder> {
    const saved: ChatReminder = { id: randomUUID(), ...structuredClone(reminder), status: 'active', attempts: 0, claimedAt: null, sentAt: null };
    this.chatReminders.set(saved.id, saved);
    return Promise.resolve(structuredClone(saved));
  }

  listActiveChatReminders(filter: ReminderFilter): Promise<ChatReminder[]> {
    const found = [...this.chatReminders.values()]
      .filter((r) => r.status === 'active')
      .filter((r) => filter.chatId === undefined || r.chatId === filter.chatId)
      .filter((r) => filter.createdBy === undefined || r.createdBy === filter.createdBy)
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id.localeCompare(b.id));
    return Promise.resolve(structuredClone(found));
  }

  cancelChatReminder(id: string, by: number | null): Promise<boolean> {
    const r = this.chatReminders.get(id);
    if (!r || r.status !== 'active' || (by !== null && r.createdBy !== by)) return Promise.resolve(false);
    r.status = 'canceled';
    r.claimedAt = null;
    return Promise.resolve(true);
  }

  claimDueChatReminders(now: Date, limit: number): Promise<ChatReminder[]> {
    const stale = now.getTime() - REMINDER_CLAIM_LEASE_MS;
    const due = [...this.chatReminders.values()]
      .filter((r) => r.status === 'active' && r.dueAt <= now && (r.claimedAt === null || r.claimedAt.getTime() < stale))
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, limit));
    for (const r of due) {
      r.claimedAt = now;
      r.attempts += 1;
    }
    return Promise.resolve(structuredClone(due));
  }

  private heldClaim(id: string, claimedAt: Date): ChatReminder | null {
    const r = this.chatReminders.get(id);
    return r && r.status === 'active' && r.claimedAt !== null && r.claimedAt.getTime() === claimedAt.getTime() ? r : null;
  }

  releaseChatReminder(id: string, claimedAt: Date): Promise<void> {
    const r = this.heldClaim(id, claimedAt);
    if (r) r.claimedAt = null;
    return Promise.resolve();
  }

  markChatReminderSent(id: string, claimedAt: Date, now: Date, nextDueAt: Date | null): Promise<void> {
    const r = this.heldClaim(id, claimedAt);
    if (r) {
      r.sentAt = now;
      r.claimedAt = null;
      if (nextDueAt === null) r.status = 'sent';
      else {
        r.dueAt = nextDueAt;
        r.attempts = 0;
      }
    }
    return Promise.resolve();
  }

  rescheduleChatReminder(id: string, claimedAt: Date, nextDueAt: Date): Promise<void> {
    const r = this.heldClaim(id, claimedAt);
    if (r) {
      r.dueAt = nextDueAt;
      r.attempts = 0;
      r.claimedAt = null;
    }
    return Promise.resolve();
  }

  markChatReminderMissed(id: string, claimedAt: Date): Promise<void> {
    const r = this.heldClaim(id, claimedAt);
    if (r) {
      r.status = 'missed';
      r.claimedAt = null;
    }
    return Promise.resolve();
  }

  countActiveChatReminders(scope: { chatId: number } | { createdBy: number }): Promise<number> {
    const n = [...this.chatReminders.values()].filter(
      (r) => r.status === 'active' && ('chatId' in scope ? r.chatId === scope.chatId : r.createdBy === scope.createdBy),
    ).length;
    return Promise.resolve(n);
  }

  privateReminders(userId: number): Promise<ChatReminder[]> {
    const found = [...this.chatReminders.values()]
      .filter((r) => (r.status === 'active' || r.status === 'off') && r.chatId === userId && r.createdBy === userId)
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id.localeCompare(b.id));
    return Promise.resolve(structuredClone(found));
  }

  async switchPrivateReminder(userId: number, id: string, dueAt: Date | null, limit: number): Promise<'ok' | 'gone' | 'full'> {
    const r = this.chatReminders.get(id);
    if (r === undefined || r.chatId !== userId || r.createdBy !== userId || r.status !== (dueAt === null ? 'active' : 'off')) return 'gone';
    if (dueAt !== null && (await this.countActiveChatReminders({ chatId: userId })) >= limit) return 'full';
    Object.assign(r, { claimedAt: null, ...(dueAt === null ? { status: 'off' } : { status: 'active', dueAt, attempts: 0 }) });
    return 'ok';
  }

  async cancelPrivateReminder(userId: number, id: string): Promise<boolean> {
    if (!(await this.privateReminders(userId)).some((r) => r.id === id)) return false;
    Object.assign(this.chatReminders.get(id)!, { status: 'canceled', claimedAt: null });
    return true;
  }

  purgeChatReminders(before: Date): Promise<number> {
    let purged = 0;
    for (const [id, r] of this.chatReminders) {
      if (r.status !== 'active' && r.createdAt < before && (r.status !== 'off' || (r.repeat === 'none' && r.dueAt < before))) {
        this.chatReminders.delete(id);
        purged += 1;
      }
    }
    return Promise.resolve(purged);
  }

  createCalendarLinkRequest(request: NewCalendarLinkRequest): Promise<CalendarLinkRequest> {
    if ([...this.calendarLinkRequests.values()].some((row) => row.secretHash === request.secretHash)) {
      return Promise.reject(new Error('unique violation: secret_hash'));
    }
    for (const row of this.calendarLinkRequests.values()) {
      if (row.telegramUserId === request.telegramUserId && row.consumedAt === null && row.revokedAt === null) row.revokedAt = request.createdAt;
    }
    const saved: CalendarLinkRequest = { id: randomUUID(), ...structuredClone(request), stateHash: null, pkceVerifierEnc: null, consumedAt: null, revokedAt: null };
    this.calendarLinkRequests.set(saved.id, saved);
    return Promise.resolve(structuredClone(saved));
  }

  revokeCalendarLinkRequests(now: Date): Promise<number> {
    let revoked = 0;
    for (const row of this.calendarLinkRequests.values()) {
      if (row.revokedAt === null) {
        row.revokedAt = now;
        revoked += 1;
      }
    }
    return Promise.resolve(revoked);
  }

  private openLinkRequest(row: CalendarLinkRequest, now: Date): boolean {
    return row.consumedAt === null && row.revokedAt === null && row.expiresAt > now;
  }

  findOpenCalendarLinkRequest(secretHash: string, now: Date): Promise<CalendarLinkRequest | null> {
    const row = [...this.calendarLinkRequests.values()].find((r) => r.secretHash === secretHash && r.stateHash === null && this.openLinkRequest(r, now));
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  openCalendarLinkRequest(id: string, stateHash: string, pkceVerifierEnc: string, now: Date): Promise<boolean> {
    const row = this.calendarLinkRequests.get(id);
    if (row === undefined || row.stateHash !== null || !this.openLinkRequest(row, now)) return Promise.resolve(false);
    if ([...this.calendarLinkRequests.values()].some((r) => r.stateHash === stateHash)) return Promise.reject(new Error('unique violation: state_hash'));
    row.stateHash = stateHash;
    row.pkceVerifierEnc = pkceVerifierEnc;
    return Promise.resolve(true);
  }

  consumeCalendarLinkRequest(stateHash: string, now: Date): Promise<CalendarLinkRequest | null> {
    const row = [...this.calendarLinkRequests.values()].find((r) => r.stateHash === stateHash && this.openLinkRequest(r, now));
    if (row === undefined) return Promise.resolve(null);
    row.consumedAt = now;
    return Promise.resolve(structuredClone(row));
  }

  pruneCalendarLinkRequests(before: Date): Promise<number> {
    let pruned = 0;
    for (const [id, row] of this.calendarLinkRequests) {
      if (row.createdAt < before) {
        this.calendarLinkRequests.delete(id);
        pruned += 1;
      }
    }
    return Promise.resolve(pruned);
  }

  getCalendarAccount(): Promise<CalendarAccount | null> {
    return Promise.resolve(this.calendarAccount === null ? null : structuredClone(this.calendarAccount));
  }

  saveCalendarAccount(account: CalendarAccount): Promise<void> {
    this.calendarAccount = structuredClone(account);
    return Promise.resolve();
  }

  saveCalendarAccountFromLink(requestId: string, account: CalendarAccount): Promise<boolean> {
    const request = this.calendarLinkRequests.get(requestId);
    if (request === undefined || request.revokedAt !== null) return Promise.resolve(false);
    this.calendarAccount = structuredClone(account);
    return Promise.resolve(true);
  }

  deleteCalendarAccount(onlyIfToken?: string): Promise<boolean> {
    const account = this.calendarAccount;
    if (account === null || (onlyIfToken !== undefined && account.refreshTokenEnc !== onlyIfToken)) return Promise.resolve(false);
    this.calendarAccount = null;
    return Promise.resolve(true);
  }

  reserveCalendarMeeting(meeting: NewCalendarMeeting, quota: { limit: number; since: Date } | null): Promise<boolean> {
    const rows = [...this.calendarMeetings.values()];
    if (rows.some((row) => row.eventId === meeting.eventId || row.id === meeting.id)) return Promise.reject(new Error('unique violation: calendar_meetings'));
    if (quota !== null && rows.filter((row) => row.creatorTelegramId === meeting.creatorTelegramId && row.createdAt >= quota.since).length >= quota.limit) {
      return Promise.resolve(false);
    }
    this.calendarMeetings.set(meeting.id, { ...structuredClone(meeting), meetLink: null, state: 'pending', revision: 0, cancelledAt: null });
    return Promise.resolve(true);
  }

  activateCalendarMeeting(id: string, meetLink: string): Promise<boolean> {
    const row = this.calendarMeetings.get(id);
    if (row === undefined || row.state !== 'pending') return Promise.resolve(false);
    Object.assign(row, { state: 'active', meetLink });
    return Promise.resolve(true);
  }

  claimCalendarMeetingDiscard(id: string): Promise<boolean> {
    const row = this.calendarMeetings.get(id);
    if (row === undefined || row.state !== 'pending') return Promise.resolve(false);
    row.state = 'discarding';
    return Promise.resolve(true);
  }

  finishCalendarMeetingDiscard(id: string, now: Date): Promise<boolean> {
    const row = this.calendarMeetings.get(id);
    if (row === undefined || row.state !== 'discarding') return Promise.resolve(false);
    Object.assign(row, { state: 'cancelled', cancelledAt: now });
    return Promise.resolve(true);
  }

  getCalendarMeeting(id: string): Promise<CalendarMeeting | null> {
    const row = this.calendarMeetings.get(id);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  listCalendarMeetings(query: { endsAfter: Date; creatorTelegramId?: number }): Promise<CalendarMeeting[]> {
    const rows = [...this.calendarMeetings.values()]
      .filter((row) => row.state === 'active' && row.endAt > query.endsAfter && (query.creatorTelegramId === undefined || row.creatorTelegramId === query.creatorTelegramId))
      .sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.id.localeCompare(b.id));
    return Promise.resolve(structuredClone(rows));
  }

  listStrandedCalendarMeetings(createdBefore: Date): Promise<CalendarMeeting[]> {
    const rows = [...this.calendarMeetings.values()]
      .filter((row) => (row.state === 'pending' || row.state === 'discarding') && row.createdAt < createdBefore)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    return Promise.resolve(structuredClone(rows));
  }

  claimCalendarMeeting(id: string, revision: number): Promise<boolean> {
    const row = this.calendarMeetings.get(id);
    if (row === undefined || row.state !== 'active' || row.revision !== revision) return Promise.resolve(false);
    row.revision = revision + 1;
    return Promise.resolve(true);
  }

  updateCalendarMeeting(id: string, revision: number, change: CalendarMeetingChange): Promise<boolean> {
    const row = this.calendarMeetings.get(id);
    if (row === undefined || row.state !== 'active' || row.revision !== revision) return Promise.resolve(false);
    Object.assign(row, structuredClone(change), { revision: revision + 1 });
    return Promise.resolve(true);
  }

  cancelCalendarMeeting(id: string, now: Date): Promise<boolean> {
    const row = this.calendarMeetings.get(id);
    if (row === undefined || row.state !== 'active') return Promise.resolve(false);
    Object.assign(row, { state: 'cancelled', cancelledAt: now });
    return Promise.resolve(true);
  }

  countCalendarMeetingsCreatedSince(creatorTelegramId: number, since: Date): Promise<number> {
    return Promise.resolve([...this.calendarMeetings.values()].filter((row) => row.creatorTelegramId === creatorTelegramId && row.createdAt >= since).length);
  }

  pruneCalendarMeetings(before: Date): Promise<number> {
    let count = 0;
    for (const [id, row] of this.calendarMeetings) {
      if (row.endAt < before && (row.state === 'active' || row.state === 'cancelled')) {
        this.calendarMeetings.delete(id);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }

  createAnswerPage(page: AnswerPage): Promise<void> {
    if (this.answerPages.has(page.id)) return Promise.reject(new Error('duplicate id'));
    this.answerPages.set(page.id, structuredClone(page));
    return Promise.resolve();
  }

  getAnswerPage(id: string, readerId?: number): Promise<AnswerPage | null> {
    const page = this.answerPages.get(id);
    if (page === undefined || this.isDeleted(page.conversationId)) return Promise.resolve(null);
    const { conversationId: _conversationId, ...shown } = structuredClone(page);
    const own = [...this.conversations.values()].filter((row) => row.userId === readerId && row.deletedAt === null);
    const threads = own.filter((row) => row.originPageId === id);
    // As the database: the threads from short answers under them count too.
    for (const above of threads) threads.push(...own.filter((row) => row.originPageId === null && row.parentConversationId === above.id));
    const dates = threads.map((row) => row.lastMessageAt.getTime());
    return Promise.resolve({ ...shown, ...(dates.length === 0 ? {} : { threadAt: new Date(Math.max(...dates)) }) });
  }

  async listAnswerPages(ids: readonly string[], readerId?: number): Promise<AnswerPage[]> {
    const pages = await Promise.all([...new Set(ids)].map((id) => this.getAnswerPage(id, readerId)));
    return pages.filter((page) => page !== null);
  }

  listSummaryPages(ids: readonly string[]): Promise<AnswerPage[]> {
    return Promise.resolve([...this.answerPages.values()].filter((page) => page.kind === 'summary' && ids.includes(page.id) && !this.isDeleted(page.conversationId)).map((page) => structuredClone(page)));
  }

  deleteAnswerPage(id: string): Promise<void> {
    this.answerPages.delete(id);
    this.clearPageQuotes(id);
    return Promise.resolve();
  }

  getAnswerPageTombstone(id: string): Promise<AnswerPageTombstone | null> {
    const tombstone = this.answerPageTombstones.get(id);
    return Promise.resolve(tombstone === undefined ? null : structuredClone(tombstone));
  }

  purgeAnswerPages(pagesBefore: Date, tombstonesBefore: Date, now: Date): Promise<AnswerPagePurge> {
    let tombstones = 0;
    for (const [id, row] of this.answerPageTombstones) {
      if (row.deletedAt < tombstonesBefore) {
        this.answerPageTombstones.delete(id);
        tombstones += 1;
      }
    }
    const shown = (page: AnswerPage): boolean => [...this.chatMessages].some(([key, row]) => row.conversationId === page.conversationId && this.chatAnswers.get(key)?.pageId === page.id);
    const pages = this.deletePages((page) => {
      const thread = this.startedAThread(page);
      if (page.createdAt < pagesBefore && ((page.sourceChatIds ?? []).length > 0 || !thread)) return true;
      return page.conversationId !== undefined && page.createdAt.getTime() < now.getTime() - PAGE_ROW_MS && !thread && !shown(page);
    }, now);
    return Promise.resolve({ pages, tombstones });
  }
}

type ConversationRow = Conversation & { deletedAt: Date | null; deletedWith: string | null; titleChosen: boolean };

function shownConversation({ deletedAt: _deletedAt, deletedWith: _deletedWith, titleChosen: _titleChosen, ...conversation }: ConversationRow): Conversation {
  return conversation;
}

/** Each term as a word prefix of the text's tokens, like `term:*` in the database. */
function textMatches(text: string, terms: readonly string[], match: 'all' | 'any'): boolean {
  if (terms.length === 0) return true;
  const words = tokenize(text);
  const hit = (term: string): boolean => words.some((word) => word.startsWith(term));
  return match === 'all' ? terms.every(hit) : terms.some(hit);
}
