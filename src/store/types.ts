import type { MailCursor } from '../mail/types';
import type { TokenCounts } from '../model/cost';

export type PendingKind = 'set_due_date' | 'set_state' | 'assign' | 'add_comment' | 'create_issue';

/**
 * pending -> running -> done | failed | cancelled (the asker lost access) |
 * interrupted (the process stopped mid-run); pending -> cancelled | expired.
 */
export type PendingState = 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired' | 'interrupted';

export type ActionOutcome = 'done' | 'failed' | 'cancelled' | 'expired' | 'refused' | 'interrupted';

export interface PendingAction {
  id: string;
  telegramUserId: number;
  chatId: number;
  /** Set once the confirmation card is posted. */
  cardMessageId: number | null;
  kind: PendingKind;
  /** The validated input with resolved Linear ids; see src/tools/actions.ts. */
  payload: unknown;
  createdAt: Date;
  expiresAt: Date;
  state: PendingState;
  /** When "Do it" claimed the action. */
  claimedAt: Date | null;
  /** When the action reached a final state. */
  resolvedAt: Date | null;
}

export type NewPendingAction = Omit<PendingAction, 'cardMessageId' | 'state' | 'claimedAt' | 'resolvedAt'>;

export interface ActionLogEntry {
  at: Date;
  telegramUserId: number;
  kind: PendingKind;
  linearIdentifier: string | null;
  outcome: ActionOutcome;
}

export interface UsageEntry extends TokenCounts {
  at: Date;
  telegramUserId: number;
  model: string;
  costMicroUsd: number;
}

/** One synced Notion page, the source of the knowledge search index. */
export interface KnowledgePage {
  /** Notion page id. */
  id: string;
  title: string;
  url: string;
  text: string;
  /** The page's last edit time in Notion. */
  editedAt: Date;
  /** When this row was last read. */
  syncedAt: Date;
}

/**
 * Persistence of the bot. Every state change of a pending action is a
 * conditional update, so a double press or a second process runs an action
 * at most once.
 */
export interface Store {
  createPending(action: NewPendingAction): Promise<void>;
  setCardMessage(id: string, messageId: number): Promise<void>;
  /** Removes an action whose card could not be posted. */
  deletePending(id: string): Promise<void>;
  getPending(id: string): Promise<PendingAction | null>;
  /** pending -> running when not expired at `now`, stamping the claim time; true when this call won the claim. */
  claimPending(id: string, now: Date): Promise<boolean>;
  /** running -> done | failed | cancelled. The payload is cleared by `clearPayload`, in its own step. */
  finishPending(id: string, outcome: 'done' | 'failed' | 'cancelled', now: Date): Promise<void>;
  /** running -> interrupted, clearing the payload; true when this call changed it. */
  interruptPending(id: string, now: Date): Promise<boolean>;
  /** Running actions claimed at or before `cutoff`, or with no stored claim time. */
  runningClaimedBefore(cutoff: Date): Promise<PendingAction[]>;
  /** Drops the payload of an action, since it can hold comment or issue text. */
  clearPayload(id: string): Promise<void>;
  /** pending -> cancelled when not expired at `now`, clearing the payload; true when this call changed it. */
  cancelPending(id: string, now: Date): Promise<boolean>;
  /** pending -> expired when expired at `now`, clearing the payload; true when this call changed it. */
  expirePending(id: string, now: Date): Promise<boolean>;
  /** Pending actions whose time ran out at `now`. */
  duePendingExpiries(now: Date): Promise<PendingAction[]>;
  /**
   * Deletes actions resolved on or before `resolvedBefore`, and any action
   * created on or before `createdBefore` whatever its state. Returns the count.
   */
  purgePending(resolvedBefore: Date, createdBefore: Date): Promise<number>;
  logAction(entry: ActionLogEntry): Promise<void>;
  recordUsage(entry: UsageEntry): Promise<void>;
  /** Sum of `costMicroUsd` of the usage recorded at or after `since`. */
  costSince(since: Date): Promise<number>;
  /**
   * Claims a job run by inserting its key; false when the key was already
   * claimed (another tick, or a second process).
   */
  claimJobRun(key: string, at: Date): Promise<boolean>;
  /** Marks a claimed job run as finished, so it is no longer cut off. */
  finishJobRun(key: string, at: Date): Promise<void>;
  /**
   * Drops an unfinished claim, so a later tick retries. A finished run is
   * kept: its key is the once-per-run guarantee.
   */
  releaseJobRun(key: string): Promise<void>;
  /**
   * Deletes every unfinished claim. At startup nothing is running, so an
   * unfinished claim was cut off by the last stop. Returns the count.
   */
  releaseUnfinishedJobRuns(): Promise<number>;
  /** Every synced knowledge page, for the search index. */
  listKnowledgePages(): Promise<KnowledgePage[]>;
  /** Inserts or replaces one page and its text. */
  upsertKnowledgePage(page: KnowledgePage): Promise<void>;
  /** Deletes pages Notion no longer returns. */
  deleteKnowledgePages(ids: readonly string[]): Promise<void>;
  /** The stored read position of a mailbox; null when the watch never ran on it. */
  getMailCursor(label: string): Promise<MailCursor | null>;
  /** Stores the read position after a successful mailbox run. */
  setMailCursor(label: string, cursor: MailCursor): Promise<void>;
}
