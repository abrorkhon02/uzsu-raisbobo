import { randomUUID } from 'node:crypto';
import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import { berlinDate, type Clock } from '../clock';
import { BATCH_CARD_UNREADABLE, batchTally, CANCEL_BUTTON, DO_IT_BUTTON, SAVE_FOR_EXECS_BUTTON, SAVE_FOR_MEMBERS_BUTTON, toast } from '../copy';
import { editHtmlMessage, sendHtmlPart } from '../format/deliver';
import { filterLinks, filterPlainLinks, unaskedPolicy, type TelegramTargets } from '../format/links';
import { truncate, TELEGRAM_MAX_TEXT } from '../text';
import { KeyGuard } from '../keyedLock';
import type { LinearClient } from '../linear/types';
import type { KnowledgeIndex } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import type { KnowledgeSource } from '../notion/sync';
import { NotionPartialWriteError, type NotionClient } from '../notion/types';
import { containsEmail, propertyBody, textToBlocks } from '../notion/write';
import { MEMORY_MS, type ChatMemory } from '../memory/chatMemory';
import { pollTotalsOf } from './pollSnapshot';
import { storeFactSink, type FactSink } from '../memory/factSink';
import { REGISTER_COUNTRIES, type ActionLogEntry, type BatchEnd, type ActionOutcome, type NewPendingAction, type PendingAction, type RegisterFields, type SavedFactVisibility, type Store } from '../store/types';
import {
  batchCardPlain,
  batchCardText,
  cardText,
  cardPlain,
  executeAction,
  isChatAction,
  isNotionAction,
  parsePayload,
  payloadIdentifier,
  type ActionPayload,
  type BatchItem,
  type CardState,
  type ChatActionPayload,
  type CreatedIssue,
  type ExecutionResult,
  type CardNote,
  type PersonNote,
  type NotionNote,
  type PollNote,
  type ReminderNote,
} from '../tools/actions';
import { MAX_CHAT_REMINDERS } from '../tools/definitions';

/** A Notion card the press refuses before writing: the page or the field is no longer what the card showed. */
class NotionRejection extends Error {
  constructor(readonly note: Exclude<NotionNote, 'partial'>) {
    super(`notion card rejected: ${note}`);
  }
}

/** A poll or pin card the press ends without a change, with the reason its card shows. */
class PollRejection extends Error {
  constructor(readonly note: PollNote) {
    super(`poll card rejected: ${note}`);
  }
}

/** A reminder card the press ends without a reminder, with the reason its card shows. */
class ReminderRejection extends Error {
  constructor(readonly note: ReminderNote) {
    super(`reminder card rejected: ${note}`);
  }
}

/** Telegram's refusal of a pin or unpin by a bot without the right to. */
function lacksPinRight(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /not enough rights|administrator rights|CHAT_ADMIN_REQUIRED/i.test(error.description);
}

/** Telegram's refusal to stop a poll that is already closed. */
function alreadyClosed(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /poll has already been closed/i.test(error.description);
}

/**
 * Telegram's answer to a card edit that leaves nothing to retry: the message is gone or can no longer be edited (the
 * regexes of isGone in reminders/boards), or it already shows this text.
 */
function editSettled(error: unknown): boolean {
  return (
    error instanceof GrammyError &&
    error.error_code === 400 &&
    /message to edit not found|MESSAGE_ID_INVALID|message can't be edited|message is not modified/i.test(error.description)
  );
}

/** A pending action can be confirmed for this long. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
/** Resolved actions, and their payload, are deleted this long after they resolve. */
export const RESOLVED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** An action running this long was left behind by a stopped process. */
export const STRANDED_AFTER_MS = 5 * 60 * 1000;
/** Action log and usage rows older than this many calendar months are deleted by the sweep. */
export const HISTORY_RETENTION_MONTHS = 24;

/** The cut-off for the action log and usage rows: `now` minus 24 calendar months, in UTC, with the day of the month clamped to the target month's end. */
export function historyCutoff(now: Date): Date {
  const cutoff = new Date(now.getTime());
  const day = cutoff.getUTCDate();
  // Moving to day 1 first keeps the month change from rolling over; the day is then clamped to the target month's length.
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - HISTORY_RETENTION_MONTHS);
  const monthLength = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day, monthLength));
  return cutoff;
}

/** Any action older than this is deleted, whatever its state. */
export const MAX_ACTION_AGE_MS = 48 * 60 * 60 * 1000;

/** Room kept free on a card of several actions for what the press adds: a margin, and each block's status line and link. */
const BATCH_CARD_MARGIN = 300;
const BATCH_STATUS_ROOM = 120;

const CALLBACK_PATTERN = /^act:(do|dm|no):([0-9a-f-]{36})$/;

/** Do it (on a save card: leadership only), members too (save cards only), or cancel. */
export type PressChoice = 'do' | 'dm' | 'no';

export function callbackData(choice: PressChoice, id: string): string {
  return `act:${choice}:${id}`;
}

export function parseCallbackData(data: string): { choice: PressChoice; id: string } | null {
  const match = CALLBACK_PATTERN.exec(data);
  return match ? { choice: match[1] as PressChoice, id: match[2]! } : null;
}

/** Where a message goes: the chat, the forum topic and the message it answers. */
export interface Placement {
  chatId: number;
  threadId?: number;
  replyTo?: number;
}

export function placementOptions(placement: Placement): {
  message_thread_id?: number;
  reply_parameters?: { message_id: number; allow_sending_without_reply: boolean };
} {
  return {
    ...(placement.threadId === undefined ? {} : { message_thread_id: placement.threadId }),
    ...(placement.replyTo === undefined
      ? {}
      : { reply_parameters: { message_id: placement.replyTo, allow_sending_without_reply: true } }),
  };
}

/** A save card has no default: it asks who may read the fact, and only one of its two save buttons saves. */
function cardKeyboard(save: boolean, id: string): InlineKeyboard {
  return save
    ? new InlineKeyboard()
        .text(SAVE_FOR_EXECS_BUTTON, callbackData('do', id))
        .text(SAVE_FOR_MEMBERS_BUTTON, callbackData('dm', id))
        .row()
        .text(CANCEL_BUTTON, callbackData('no', id))
    : new InlineKeyboard().text(DO_IT_BUTTON, callbackData('do', id)).text(CANCEL_BUTTON, callbackData('no', id));
}

/** The state a shared card shows for an action, from what the store holds: only an ended state, never one inferred. */
function shownState(state: PendingAction['state']): CardState | null {
  return state === 'running' || state === 'pending' ? null : state;
}

/**
 * What became of a turn's cards, each list in turn order: the actions that got a card, those that did not, and those
 * whose card was posted but whose cleanup after a failure could not be confirmed, so the card may still be live.
 */
export interface CardsPosted {
  posted: ActionPayload[];
  missing: ActionPayload[];
  unknown: ActionPayload[];
}

/** What became of a card's post; see CardsPosted. */
export type CardPost = 'posted' | 'missing' | 'unknown';

/** A card's text as Telegram shows it, with the link rule applied. */
interface ShownText {
  html: string;
  plain: string;
  plainPiece: (piece: string) => string;
}

/** One card to post: its rows, its text, and how its rows are linked to the sent message and removed again. */
interface CardDraft {
  rows: NewPendingAction[];
  card: ShownText;
  keyboard: InlineKeyboard;
  /** Links every row to the sent message; false when the store refused. */
  bind: (messageId: number) => Promise<boolean>;
  /** Removes the rows only while every one is still pending; live when a press is seen to have claimed the card. */
  drop: () => Promise<'removed' | 'live' | 'unknown'>;
  /** The card as shown once its rows are removed. */
  closed: () => ShownText;
  kinds: PendingAction['kind'][];
}

/** What a shared card shows of an action's outcome beyond its state, kept in the action's payload until the card is final. */
interface ShownOutcome {
  created?: CreatedIssue;
  note?: CardNote;
  /** Who a saved fact was saved for, as the press chose it. */
  visibility?: SavedFactVisibility;
}

/** The payload of an ended action of a shared card, carrying what its card shows; undefined when the state says it all. */
function withShown(payload: ActionPayload, shown: ShownOutcome): unknown {
  return shown.created === undefined && shown.note === undefined && shown.visibility === undefined ? undefined : { ...payload, shown };
}

/** What a stored payload carries of its action's outcome; nothing when absent or malformed. */
function shownOf(stored: unknown): ShownOutcome {
  if (typeof stored !== 'object' || stored === null || !('shown' in stored)) return {};
  const shown = stored.shown;
  if (typeof shown !== 'object' || shown === null) return {};
  const { created, note, visibility } = shown as { created?: unknown; note?: unknown; visibility?: unknown };
  const issue =
    typeof created === 'object' && created !== null && typeof (created as CreatedIssue).url === 'string' && typeof (created as CreatedIssue).identifier === 'string'
      ? { url: (created as CreatedIssue).url, identifier: (created as CreatedIssue).identifier }
      : undefined;
  return {
    ...(issue ? { created: issue } : {}),
    ...(typeof note === 'string' ? { note: note as CardNote } : {}),
    ...(visibility === 'exec' || visibility === 'members' ? { visibility } : {}),
  };
}

/**
 * What a shared card shows for an ended action from its stored row, the executed visibility of a save included; null
 * when the payload is unreadable or the action has not ended.
 */
function storedItem(row: PendingAction): BatchItem | null {
  const payload = parsePayload(row.payload);
  const state = shownState(row.state);
  if (!payload || state === null) return null;
  const { created, note, visibility } = shownOf(row.payload);
  return {
    payload: payload.kind === 'save_fact' && visibility !== undefined ? { ...payload, visibility } : payload,
    state,
    ...(created ? { created } : {}),
    ...(note ? { note } : {}),
  };
}

export interface PressInput {
  fromId: number;
  chatId: number;
  messageId: number;
  choice: PressChoice;
  id: string;
}

/** The message a card answers, so the stored card belongs to its exchange. */
export interface CardQuestion {
  messageId: number;
  chatTitle: string | null;
  /** The turn's pending stores; the card's own store joins them, so the turn ends only once the card is stored. */
  stored?: Promise<void>[];
}

/** The toast for a press, and the work that follows once the press is answered. */
export interface PressResult {
  toast?: string;
  after?: () => Promise<void>;
}

export interface ActionServiceOptions {
  store: Store;
  linear: LinearClient;
  api: Api;
  access: Access;
  clock: Clock;
  logger: Logger;
  newId?: () => string;
  /** The recall rule a save card's source must still pass at press time; without it, no save card runs. */
  memory?: ChatMemory;
  /** Where a confirmed save writes; RaisBobo's own table when absent. */
  saveFact?: FactSink;
  /** The Notion client of each workspace; a Notion card runs only with the client of its workspace. */
  notionSources?: readonly KnowledgeSource[];
  /** The search index a written Notion page is reloaded into; the stored row is refreshed either way. */
  knowledge?: Pick<KnowledgeIndex, 'load' | 'page'>;
  /** Our own Telegram chats: t.me links to them stay clickable on a card. */
  linkTargets?: TelegramTargets;
}

/**
 * Confirmation cards. A write tool proposes an action; the asker's "Do it"
 * runs it once, "Cancel" drops it, and the minute sweep expires what nobody
 * answered. Every transition is a conditional update in the store.
 */
/** How a claimed action ended, for its card and its audit row; the caller edits the card, clears the payload and logs. */
interface StepResult {
  outcome: 'done' | 'failed' | 'cancelled' | 'interrupted';
  created?: CreatedIssue;
  note?: CardNote;
  identifier: string | null;
}

/** Longest a card check waits for its source message's queued writes. */
const SOURCE_WAIT_MS = 5000;

export class ActionService {
  private readonly newId: () => string;
  /** Actions of single cards whose write this process has started and not finished; recovery leaves them alone. */
  private readonly dispatched = new Set<string>();
  /**
   * The one owner of a shared card inside this process: its run from the claim to the last edit, its expiry, its
   * recovery and its reconciliation each hold the card's key, and each skips a card another one holds.
   */
  private readonly batchGuard = new KeyGuard();
  private readonly saveFact: FactSink;

  constructor(private readonly options: ActionServiceOptions) {
    this.newId = options.newId ?? randomUUID;
    this.saveFact = options.saveFact ?? storeFactSink(options.store);
  }

  /** Whether the person is an exec in the chat right now, asked of Telegram past the membership cache. */
  async execNow(telegramUserId: number, chatId: number): Promise<boolean> {
    return (await this.options.access.execIn(telegramUserId, chatId, { fresh: true })) !== null;
  }

  /**
   * Stores the action and posts its card; says what became of the post (see
   * `postCard`). Missing when the asker is no longer allowed or the card could
   * not be posted, and nothing then runs. The card is also stored in the
   * asker's short-term window, under the question it answers.
   */
  async propose(payload: ActionPayload, telegramUserId: number, placement: Placement, question?: CardQuestion): Promise<CardPost> {
    return this.postCard(this.singleDraft(payload, telegramUserId, placement), telegramUserId, placement, question);
  }

  /**
   * Posts the cards of one turn. One action gets its own card as `propose`
   * posts it; several share one card listing each in order, with one row per
   * action linked by the first action's id, so each keeps its own claim,
   * outcome and audit row. A shared card that would not fit Telegram's limit
   * falls back to one card per action, and then some may get a card while
   * others do not. Says which actions got a card, which did not, and which may
   * have a live card; never throws, and a proposal whose post did not settle
   * counts as unknown, never as missing.
   */
  async proposeAll(payloads: readonly ActionPayload[], telegramUserId: number, placement: Placement, question?: CardQuestion): Promise<CardsPosted> {
    const result: CardsPosted = { posted: [], missing: [], unknown: [] };
    let settled = 0;
    try {
      if (payloads.length === 0) return result;
      const today = berlinDate(this.options.clock());
      const pending = this.shownBatch(payloads.map((payload) => ({ payload, state: 'pending' })), today);
      const limit = TELEGRAM_MAX_TEXT - BATCH_CARD_MARGIN - BATCH_STATUS_ROOM * payloads.length;
      if (payloads.length === 1 || pending.html.length > limit || pending.plain.length > limit) {
        for (const payload of payloads) {
          result[await this.postCard(this.singleDraft(payload, telegramUserId, placement), telegramUserId, placement, question)].push(payload);
          settled += 1;
        }
        return result;
      }
      result[await this.postCard(this.batchDraft(payloads, telegramUserId, placement), telegramUserId, placement, question)].push(...payloads);
      settled = payloads.length;
      return result;
    } catch (error) {
      logError(this.options.logger, error, 'card_post_failed');
      result.unknown.push(...payloads.slice(settled));
      return result;
    }
  }

  /** The draft of one action's own card: its row is linked to the message alone, and removed only while still pending. */
  private singleDraft(payload: ActionPayload, telegramUserId: number, placement: Placement): CardDraft {
    const { store, clock } = this.options;
    const now = clock();
    const id = this.newId();
    return {
      rows: [{ id, telegramUserId, chatId: placement.chatId, kind: payload.kind, payload, createdAt: now, expiresAt: new Date(now.getTime() + PENDING_TTL_MS) }],
      card: this.shownCard(payload, 'pending', berlinDate(now)),
      keyboard: cardKeyboard(payload.kind === 'save_fact', id),
      bind: async (messageId) => {
        await store.setCardMessage(id, messageId);
        return true;
      },
      // A row that is no longer pending was claimed or cannot be read: either way its card may be live.
      drop: async () => ((await store.deletePendingIfPending(id)) ? 'removed' : 'unknown'),
      closed: () => this.shownCard(payload, 'cancelled', berlinDate(clock())),
      kinds: [payload.kind],
    };
  }

  /** The draft of a shared card: every row is linked to the message at once, and removed only while every one is pending. */
  private batchDraft(payloads: readonly ActionPayload[], telegramUserId: number, placement: Placement): CardDraft {
    const { store, clock } = this.options;
    const now = clock();
    const ids = payloads.map(() => this.newId());
    const batchId = ids[0]!;
    const items: BatchItem[] = payloads.map((payload) => ({ payload, state: 'pending' }));
    return {
      rows: payloads.map((payload, index) => ({
        id: ids[index]!,
        telegramUserId,
        chatId: placement.chatId,
        kind: payload.kind,
        payload,
        createdAt: now,
        expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
        batchId,
        batchIndex: index,
      })),
      card: this.shownBatch(items, berlinDate(now)),
      keyboard: cardKeyboard(payloads.some((payload) => payload.kind === 'save_fact'), batchId),
      // Every action is linked to the card at once: none can be pressed before all are.
      bind: (messageId) => store.bindBatchCard(batchId, messageId),
      drop: () => this.dropBatch(batchId),
      closed: () => this.shownBatch(items.map((item) => ({ ...item, state: 'cancelled' as const })), berlinDate(clock())),
      kinds: payloads.map((payload) => payload.kind),
    };
  }

  /**
   * The one owner of what became of a card's post, for a card of one action
   * and a shared card alike. The asker is checked, the rows are stored, the
   * card is sent and the rows are linked to its message, in that order. A
   * failure is settled by how far the post got: before a row was stored, or
   * before Telegram returned the message, the post is missing (a row never
   * linked to a message cannot be pressed; it is removed while still pending,
   * or expires). Once the card is sent its link may have committed and a press
   * may have claimed it: the rows are removed only while every one is still
   * pending, and only then is the card closed and the post missing. A shared
   * card a press is seen to have claimed is posted; every other outcome is
   * unknown, and the card is left as it is. Never throws.
   */
  private async postCard(draft: CardDraft, telegramUserId: number, placement: Placement, question?: CardQuestion): Promise<CardPost> {
    const { store, api, logger, access } = this.options;
    let stored = false;
    let postedId: number | null = null;
    try {
      if (!(await access.execIn(telegramUserId, placement.chatId))) return 'missing';
      stored = true;
      for (const row of draft.rows) await store.createPending(row);
      let shown = '';
      const messageId = await sendHtmlPart(api, logger, placement.chatId, draft.card.html, {
        ...placementOptions(placement),
        reply_markup: draft.keyboard,
      }, draft.card.plain, { onSent: (_id, text) => (shown = text), plainPiece: draft.card.plainPiece });
      postedId = messageId;
      if (!(await draft.bind(messageId))) throw new Error('card not linked to its actions');
      if (question && this.options.memory) {
        // Not awaited here: the turn awaits it before it ends, and the memory's per-message order keeps a later card
        // edit behind this insert. It never rejects.
        const recorded = this.options.memory.recordAnswer({
          chatId: placement.chatId,
          threadId: placement.threadId ?? null,
          messageId,
          chatTitle: question.chatTitle,
          text: shown,
          replyTo: question.messageId,
          askerId: telegramUserId,
          tier: 'exec',
          card: true,
        });
        question.stored?.push(recorded);
      }
      const batch = draft.kinds.length > 1 ? { batch: draft.kinds.length } : {};
      for (const kind of draft.kinds) logger.info({ event: 'action_proposed', kind, ...batch }, 'action proposed');
      return 'posted';
    } catch (error) {
      logError(logger, error, 'card_post_failed');
      if (!stored) return 'missing';
      const dropped = await this.settleDrop(draft);
      if (postedId === null) return 'missing';
      if (dropped === 'live') return 'posted';
      // A posted card may be linked and pressable: without a confirmed removal it is left as it is, and nobody is told to ask again.
      if (dropped === 'unknown') return 'unknown';
      const closed = draft.closed();
      // The card is posted but its rows are gone: its buttons would answer "stale" for good, so the card is closed.
      await editHtmlMessage(api, logger, placement.chatId, postedId, closed.html, closed.plain).catch((e: unknown) => logError(logger, e, 'card_edit_failed'));
      return 'missing';
    }
  }

  /** A draft's conditional removal, with a failed call counted as unknown. */
  private async settleDrop(draft: CardDraft): Promise<'removed' | 'live' | 'unknown'> {
    try {
      return await draft.drop();
    } catch (error) {
      logError(this.options.logger, error, 'pending_delete_failed');
      return 'unknown';
    }
  }

  /**
   * Removes the actions of a shared card whose post failed, only while every
   * one is still pending: removed. Live when a press claimed the card
   * meanwhile: its run shows the outcome. Unknown when the store cannot
   * confirm either; the actions then expire unless the card is pressed.
   */
  private async dropBatch(batchId: string): Promise<'removed' | 'live' | 'unknown'> {
    const { store } = this.options;
    if (await store.deleteBatchIfPending(batchId)) return 'removed';
    const rows = await store.getBatch(batchId);
    if (rows.length === 0) return 'removed';
    return rows.some((row) => row.state !== 'pending') ? 'live' : 'unknown';
  }

  /**
   * Decides a press on a card: the checks and the state change happen here,
   * so the toast can be shown at once. The slow part (the Linear call and
   * the card edit) comes back as `after`, for the caller to run once the
   * press is answered.
   */
  async press(input: PressInput): Promise<PressResult> {
    const { store, access } = this.options;
    // Nobody who is not an exec in the card's chat learns anything, and leaves no trace. Asked of Telegram past the
    // cache, so access revoked a moment ago counts.
    if (!(await access.execIn(input.fromId, input.chatId, { fresh: true }))) return {};
    const row = await store.getPending(input.id);
    if (!row || row.chatId !== input.chatId || row.cardMessageId !== input.messageId) return { toast: toast.stale };
    if (row.batchId !== null) return this.pressBatch(input, row.batchId);
    const payload = parsePayload(row.payload);
    if (row.telegramUserId !== input.fromId) {
      await this.log(input.fromId, row, payload, 'refused');
      return { toast: toast.notYours };
    }
    if (row.state !== 'pending') return { toast: row.state === 'expired' ? toast.expired : toast.handled };
    if (!payload) return { toast: toast.stale };
    // Only a save card has a members button.
    if (input.choice === 'dm' && payload.kind !== 'save_fact') return { toast: toast.stale };

    const { clock } = this.options;
    const now = clock();
    if (input.choice === 'no') {
      if (!(await store.cancelPending(row.id, now))) return this.notPending(row.id, payload);
      return {
        after: async () => {
          await this.editCard(row, payload, 'cancelled');
          await this.log(row.telegramUserId, row, payload, 'cancelled');
        },
      };
    }
    if (!(await store.claimPending(row.id, now))) return this.notPending(row.id, payload);
    const visibility: SavedFactVisibility = input.choice === 'dm' ? 'members' : 'exec';
    return { after: () => this.run(row, payload.kind === 'save_fact' ? { ...payload, visibility } : payload) };
  }

  /**
   * A press on a card of several actions: the same checks as for one, made on
   * the whole card. Someone else's press is refused and logged once per
   * action; Cancel, a claim and an expiry change every action or none.
   */
  private async pressBatch(input: PressInput, batchId: string): Promise<PressResult> {
    const { store, clock } = this.options;
    const rows = await store.getBatch(batchId);
    const first = rows[0];
    if (!first || first.id !== input.id || rows.some((row) => row.cardMessageId !== input.messageId)) return { toast: toast.stale };
    const payloads = rows.map((row) => parsePayload(row.payload));
    if (first.telegramUserId !== input.fromId) {
      for (const [index, row] of rows.entries()) await this.log(input.fromId, row, payloads[index] ?? null, 'refused');
      return { toast: toast.notYours };
    }
    if (rows.some((row) => row.state !== 'pending')) return { toast: rows.some((row) => row.state === 'expired') ? toast.expired : toast.handled };
    const parsed = payloads.filter((payload): payload is ActionPayload => payload !== null);
    if (parsed.length !== rows.length) return { toast: toast.stale };
    // Only a card with a save has a members button, and its choice applies to every save on it.
    if (input.choice === 'dm' && !parsed.some((payload) => payload.kind === 'save_fact')) return { toast: toast.stale };

    // Held only by a press being decided or a run of this card: either way this press is not the one that counts.
    const release = this.batchGuard.tryAcquire(batchId);
    if (!release) return { toast: toast.handled };
    let handedOff = false;
    try {
      const now = clock();
      if (input.choice === 'no') {
        const audit = rows.map((row, index): ActionLogEntry => ({ ...this.auditOf(row, parsed[index]!), outcome: 'cancelled' }));
        if (!(await store.cancelBatch(batchId, now, audit))) return await this.notPendingBatch(batchId, parsed);
        return { after: () => this.reconcileHeld(batchId) };
      }
      if (!(await store.claimBatch(batchId, now))) return await this.notPendingBatch(batchId, parsed);
      const visibility: SavedFactVisibility = input.choice === 'dm' ? 'members' : 'exec';
      const run = parsed.map((payload) => (payload.kind === 'save_fact' ? { ...payload, visibility } : payload));
      handedOff = true;
      return { after: () => this.runBatch(rows, run, release) };
    } finally {
      if (!handedOff) release();
    }
  }

  /** The claim of a shared card failed: it expired, or it was already handled. */
  private async notPendingBatch(batchId: string, payloads: readonly ActionPayload[]): Promise<PressResult> {
    const { store, clock } = this.options;
    const rows = await store.getBatch(batchId);
    const first = rows[0];
    if (!first) return { toast: toast.stale };
    const now = clock();
    if (rows.every((row) => row.state === 'pending') && first.expiresAt <= now) {
      const audit = rows.map((row, index): ActionLogEntry => ({ ...this.auditOf(row, payloads[index] ?? null), outcome: 'expired' }));
      if (!(await store.expireBatch(batchId, now, audit))) return { toast: toast.expired };
      return { toast: toast.expired, after: () => this.reconcileHeld(batchId) };
    }
    return { toast: rows.some((row) => row.state === 'expired') ? toast.expired : toast.handled };
  }

  /**
   * Runs a claimed shared card. The run holds the card's guard from before the
   * claim (`release` frees it) until it ends, so the sweep and recovery leave
   * every action of it, and the card edit, alone meanwhile; every external call
   * in the run is bounded by its client's timeout. The asker is checked first,
   * as for one action; one who lost access gets every action cancelled. Then
   * each action runs in order through the same step as a single card, with the
   * same checks right before its write; a failure never stops the next one. The
   * asker is checked again before each later action: one who lost access
   * meanwhile stops the rest, which end cancelled. An action gets a new claim
   * time as it starts, so a slow earlier action never makes it look stranded;
   * when that refresh fails the run ends there, and the action and those after
   * it stay running for the sweep to interrupt once their stored claim is old
   * enough. Each action stores its outcome with its audit row as it ends. The
   * card is then reconciled from the stored rows, never from what the run holds
   * in memory.
   */
  private async runBatch(rows: readonly PendingAction[], payloads: readonly ActionPayload[], release: () => void): Promise<void> {
    const { logger } = this.options;
    const first = rows[0]!;
    const batchId = first.batchId!;
    try {
      if (!(await this.execNow(first.telegramUserId, first.chatId))) {
        for (const [index, row] of rows.entries()) await this.endBatchRow(row, payloads[index]!, 'cancelled');
        logger.info({ event: 'action_dropped_access_lost', batch: rows.length }, 'actions dropped, access lost');
        await this.reconcileBatchCard(batchId);
        return;
      }
      let allowed = true;
      for (const [index, row] of rows.entries()) {
        const payload = payloads[index]!;
        if (allowed && index > 0) allowed = await this.stillAllowed(row);
        if (!allowed) {
          await this.endBatchRow(row, payload, 'cancelled');
          logger.info({ event: 'action_dropped_access_lost', kind: payload.kind, batch: rows.length }, 'action dropped, access lost');
          continue;
        }
        const started = await this.startQueued(row);
        // A claim time that may not be stored: nothing more runs here, and the sweep ends what is left.
        if (started === 'unknown') break;
        // No longer running: the card shows what the store holds.
        if (started === 'ended') continue;
        let result: StepResult | null;
        try {
          result = await this.step(row, payload);
        } catch (error) {
          // The outcome is unknown: the card claims nothing.
          logError(logger, error, 'action_failed');
          await this.endBatchRow(row, payload, 'interrupted');
          continue;
        }
        if (result !== null) logger.info({ event: `action_${result.outcome}`, kind: payload.kind, batch: rows.length }, `action ${result.outcome}`);
      }
      await this.reconcileBatchCard(batchId);
    } finally {
      release();
    }
  }

  /** Whether the asker of a shared card is still an exec in its chat; a check that fails counts as no. */
  private async stillAllowed(row: PendingAction): Promise<boolean> {
    try {
      return await this.execNow(row.telegramUserId, row.chatId);
    } catch (error) {
      logError(this.options.logger, error, 'access_check_failed');
      return false;
    }
  }

  /**
   * Gives an action of a shared card its own claim time as it starts: started
   * when stored, ended when it is no longer running, unknown when the store
   * failed and the claim time may be the old one.
   */
  private async startQueued(row: PendingAction): Promise<'started' | 'ended' | 'unknown'> {
    try {
      return (await this.options.store.stampClaim(row.id, this.options.clock())) ? 'started' : 'ended';
    } catch (error) {
      logError(this.options.logger, error, 'claim_stamp_failed');
      return 'unknown';
    }
  }

  /**
   * Runs a claimed action. The asker is checked once more first, as an exec
   * in the card's chat: one who lost access meanwhile, or whose chat is no
   * longer an exec chat, gets nothing run and nothing shown, and the action
   * ends as cancelled. Right before the Linear call the row is read again,
   * and nothing runs unless it is still running with its payload (recovery
   * may have interrupted it) and its claim is younger than the recovery
   * threshold; an older claim is interrupted here instead. Otherwise the card
   * always shows the outcome, even when the store fails afterwards. A save
   * card's source message must also still be one the asker may recall from
   * the card's chat, and a forget card's message one the asker may make the
   * bot forget from there; otherwise it ends as cancelled and the card says
   * so. Every check here asks Telegram past the membership cache.
   */
  private async run(row: PendingAction, payload: ActionPayload): Promise<void> {
    const { store, clock, logger, access } = this.options;
    if (!(await access.execIn(row.telegramUserId, row.chatId, { fresh: true }))) {
      await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'cancelled', clock()));
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
      await this.log(row.telegramUserId, row, payload, 'cancelled');
      logger.info({ event: 'action_dropped_access_lost', kind: payload.kind }, 'action dropped, access lost');
      return;
    }
    let result: StepResult | null;
    try {
      result = await this.step(row, payload);
      if (result === null) return;
      // An interrupted card is edited only while its owner is still allowed, as recovery does.
      if (result.outcome !== 'interrupted' || (await this.ownerAllowed(row))) await this.editCard(row, payload, result.outcome, result.created, result.note);
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
    } finally {
      this.dispatched.delete(row.id);
    }
    await this.log(row.telegramUserId, row, payload, result.outcome, result.identifier);
    logger.info({ event: `action_${result.outcome}`, kind: payload.kind }, `action ${result.outcome}`);
  }

  /**
   * One claimed action, short of the card edit, the payload clear and the
   * audit row, which its caller does: a single card right away, a shared card
   * once every action has run. A save or forget whose source the asker may no
   * longer reach ends cancelled. Right before the write the row is read again,
   * and nothing runs unless it is still running with its payload and its claim
   * is younger than the recovery threshold; an older claim is interrupted
   * instead. Null when the action is no longer running and there is nothing to
   * show or log. A single card's row joins the dispatched set before its
   * write and stays there until the caller removes it, after the payload is
   * cleared; a shared card's rows are covered by its guard instead.
   */
  private async step(row: PendingAction, payload: ActionPayload): Promise<StepResult | null> {
    const { store, clock, logger } = this.options;
    // The asker is still an exec here, so the card may say it was cancelled.
    if (!(await this.sourceReadable(row, payload))) {
      await this.finish(row, payload, 'cancelled');
      logger.info({ event: 'action_dropped_source_unreadable', kind: payload.kind }, 'action dropped, source unreadable');
      return { outcome: 'cancelled', identifier: payloadIdentifier(payload) };
    }
    const current = await this.currentRun(row.id);
    if (!current) {
      logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
      return null;
    }
    // Recovery takes a claim this old for stranded, so its write must never start.
    if (current.claimedAt === null || clock().getTime() - current.claimedAt.getTime() >= STRANDED_AFTER_MS) {
      const ended =
        row.batchId === null ? await store.interruptPending(current.id, clock()) : await this.endBatchRow(row, payload, 'interrupted', undefined, current.claimedAt);
      if (!ended) return null;
      logger.info({ event: 'action_interrupted_before_dispatch', kind: payload.kind }, 'claim too old, action interrupted');
      return { outcome: 'interrupted', identifier: payloadIdentifier(payload) };
    }
    if (payload.kind === 'save_fact') return this.saveStep(row, payload);
    if (payload.kind === 'update_person') return this.personStep(row, payload);
    let outcome: 'done' | 'failed' = 'done';
    let created: CreatedIssue | undefined;
    let note: CardNote | undefined;
    let identifier = payloadIdentifier(payload);
    this.markDispatched(row);
    try {
      const result = await this.dispatch(row, payload);
      identifier = result.identifier;
      if (result.url !== undefined && result.identifier !== null) created = { url: result.url, identifier: result.identifier };
      if (result.partial) {
        note = 'partial';
        created = { url: result.partial.url, identifier: result.partial.id };
      }
    } catch (error) {
      outcome = 'failed';
      if (error instanceof NotionRejection || error instanceof PollRejection || error instanceof ReminderRejection) note = error.note;
      else logError(logger, error, 'action_failed');
    }
    await this.finish(row, payload, outcome, identifier, { ...(created ? { created } : {}), ...(note ? { note } : {}) });
    return { outcome, identifier, ...(created ? { created } : {}), ...(note ? { note } : {}) };
  }

  /** A single card's action is about to write: recovery leaves it alone until its run removes it. */
  private markDispatched(row: PendingAction): void {
    if (row.batchId === null) this.dispatched.add(row.id);
  }

  private async dispatch(row: PendingAction, payload: ActionPayload): Promise<ExecutionResult> {
    if (payload.kind === 'forget_message') return this.forget(row, payload);
    if (isNotionAction(payload)) return this.writeNotion(row, payload);
    if (isChatAction(payload)) return this.actInChat(row, payload);
    if (payload.kind === 'chat_reminder') return this.storeReminder(row, payload);
    return executeAction(this.options.linear, payload);
  }

  /**
   * Stores the reminder of a card in the chat of the card and its topic. A time that has passed while the card waited,
   * or a chat that filled up, ends the card without a reminder.
   */
  private async storeReminder(row: PendingAction, payload: Extract<ActionPayload, { kind: 'chat_reminder' }>): Promise<ExecutionResult> {
    const { store, clock } = this.options;
    const now = clock();
    const dueAt = new Date(payload.dueAt);
    if (Number.isNaN(dueAt.getTime()) || dueAt.getTime() <= now.getTime()) throw new ReminderRejection('past');
    if (this.options.memory?.excluded(row.chatId)) throw new ReminderRejection('excluded');
    if ((await store.countActiveChatReminders({ chatId: row.chatId })) >= MAX_CHAT_REMINDERS) throw new ReminderRejection('full');
    await store.createChatReminder({
      chatId: row.chatId,
      threadId: payload.threadId ?? null,
      createdBy: row.telegramUserId,
      createdByTier: 'exec',
      text: payload.text,
      dueAt,
      repeat: payload.repeat,
      createdAt: now,
    });
    return { identifier: null };
  }

  /**
   * Runs a poll or pin in the chat of its card: a poll is sent where it was asked (same topic) and stored, a close
   * stops a poll that is still open and stores Telegram's final counts, and a pin is silent. A pin refused for lack of
   * the right ends the card with that reason.
   */
  private async actInChat(row: PendingAction, payload: ChatActionPayload): Promise<ExecutionResult> {
    const { api, store, clock } = this.options;
    const chatId = row.chatId;
    switch (payload.kind) {
      case 'create_poll': {
        const sent = await api.sendPoll(chatId, payload.question, payload.options, {
          is_anonymous: payload.anonymous,
          allows_multiple_answers: payload.multiple,
          allow_adding_options: payload.allowAddingOptions === true,
          ...placementOptions({ chatId, ...(payload.threadId === undefined ? {} : { threadId: payload.threadId }), ...(payload.replyTo === undefined ? {} : { replyTo: payload.replyTo }) }),
        });
        await store.savePoll({
          telegramPollId: sent.poll.id,
          chatId,
          threadId: payload.threadId ?? null,
          messageId: sent.message_id,
          question: payload.question,
          options: payload.options,
          anonymous: payload.anonymous,
          multiple: payload.multiple,
          createdBy: row.telegramUserId,
          createdAt: clock(),
          totals: pollTotalsOf(sent.poll),
        });
        return { identifier: null };
      }
      case 'close_poll': {
        const poll = await store.findPollById(payload.pollId);
        if (!poll || poll.chatId !== chatId || poll.closedAt !== null) throw new PollRejection('closed');
        let stopped;
        try {
          stopped = await api.stopPoll(chatId, poll.messageId);
        } catch (error) {
          if (alreadyClosed(error)) throw new PollRejection('closed');
          throw error;
        }
        // The poll is closed in Telegram from here on: a failed write of the totals must not fail the card.
        await this.quietly('poll_totals_failed', () =>
          store.updatePollTotals(poll.id, pollTotalsOf(stopped), clock()),
        );
        return { identifier: null };
      }
      case 'pin_message':
      case 'unpin_message':
        try {
          if (payload.kind === 'pin_message') await api.pinChatMessage(chatId, payload.messageId, { disable_notification: true });
          else await api.unpinChatMessage(chatId, payload.messageId);
        } catch (error) {
          if (lacksPinRight(error)) throw new PollRejection('rights');
          throw error;
        }
        return { identifier: null };
    }
  }

  /**
   * True unless the action is a save whose source message the asker can no
   * longer recall from the card's chat (its chat out of scope, an exec-tier
   * answer without exec rows, gone or aged out), or a forget whose message
   * the asker may no longer make the bot forget from there. Both ask Telegram
   * past the cache.
   */
  private async sourceReadable(row: PendingAction, payload: ActionPayload): Promise<boolean> {
    if (payload.kind !== 'save_fact' && payload.kind !== 'forget_message') return true;
    const memory = this.options.memory;
    if (!memory) return false;
    const asker = { id: row.telegramUserId, tier: 'exec' as const };
    try {
      const [sourceChat, sourceMessage] = payload.kind === 'forget_message' ? [payload.chatId, payload.messageId] : [payload.sourceChatId, payload.sourceMessageId];
      // Waits for the source's queued writes, but never long: a stalled edit must not hold the card.
      await Promise.race([memory.settled(sourceChat, sourceMessage), new Promise((resolve) => setTimeout(resolve, SOURCE_WAIT_MS).unref?.())]);
      if (payload.kind === 'forget_message') {
        return (await memory.forgettable(asker, row.chatId, payload.chatId, payload.messageId, { fresh: true })) !== null;
      }
      return (await memory.readable(asker, row.chatId, payload.sourceChatId, payload.sourceMessageId, { fresh: true })) !== null;
    } catch (error) {
      logError(this.options.logger, error, payload.kind === 'forget_message' ? 'forget_check_failed' : 'save_source_check_failed');
      return false;
    }
  }

  /**
   * Writes a confirmed Notion card with the token of its workspace. Before
   * anything is sent the target must still be in the knowledge index with
   * the card's workspace, no email may be in any outbound string (whatever
   * the card held), and a property change must find the field as the card
   * showed it: same type, the option still there, the same current value.
   * Otherwise nothing is written and the card says why. A write that lands
   * in part (a later request of a multi-request write failed) ends the card
   * as partly written with the page link. The page is re-read into the index
   * afterwards, also after a partial write; a failed refresh is logged and
   * never fails the write. The log carries the kind, the page id and the
   * outcome, never text.
   */
  private async writeNotion(
    row: PendingAction,
    payload: Extract<ActionPayload, { kind: 'notion_create_page' | 'notion_append' | 'notion_update_property' }>,
  ): Promise<ExecutionResult> {
    const { logger } = this.options;
    let pageId = payload.targetId;
    let partial: { id: string; url: string } | null = null;
    try {
      const notion = this.options.notionSources?.find((source) => source.workspace === payload.workspace)?.notion;
      if (!notion) throw new Error('no Notion client for the workspace of this card');
      this.requireKnownTarget(payload);
      const outbound =
        payload.kind === 'notion_create_page'
          ? [payload.title, payload.text]
          : payload.kind === 'notion_append'
            ? [payload.text]
            : [payload.property, String(payload.value)];
      if (outbound.some((text) => containsEmail(text))) throw new Error('emails stay out of Notion');
      try {
        if (payload.kind === 'notion_create_page') {
          const created = await notion.createPage(payload.targetId, payload.title, textToBlocks(payload.text));
          pageId = created.id;
        } else if (payload.kind === 'notion_append') {
          await notion.appendBlocks(payload.targetId, textToBlocks(payload.text));
        } else {
          await this.requireFieldUnchanged(notion, payload);
          this.requireKnownTarget(payload);
          await notion.updateProperties(payload.targetId, propertyBody(payload.property, payload.propertyType, payload.value));
        }
      } catch (error) {
        if (!(error instanceof NotionPartialWriteError)) throw error;
        pageId = error.page?.id ?? payload.targetId;
        partial = { id: pageId, url: error.page?.url ?? payload.targetUrl };
      }
    } catch (error) {
      logger.info(
        { event: 'notion_write', kind: payload.kind, pageId, outcome: 'failed', ...(error instanceof NotionRejection ? { reason: error.note } : {}) },
        'notion write failed',
      );
      throw error;
    }
    const outcome = partial === null ? 'done' : 'partial';
    logger.info({ event: 'notion_write', kind: payload.kind, pageId, outcome }, `notion write ${outcome}`);
    await this.refreshNotionPage(payload.workspace, pageId);
    return partial === null ? { identifier: null } : { identifier: null, partial };
  }

  /** The target must be in the knowledge index with the card's workspace; checked again after every await, right before a dispatch. */
  private requireKnownTarget(payload: { targetId: string; workspace: 'DE' | 'UK' }): void {
    const known = this.options.knowledge?.page(payload.targetId, 'all');
    if (!known || known.workspace !== payload.workspace) throw new NotionRejection('page');
  }

  /** Reads the property again and rejects the card when its type, its option or its current value is not what the card showed. */
  private async requireFieldUnchanged(
    notion: NotionClient,
    payload: Extract<ActionPayload, { kind: 'notion_update_property' }>,
  ): Promise<void> {
    const current = (await notion.getPageProperties(payload.targetId)).find((property) => property.name === payload.property);
    if (!current || current.type !== payload.propertyType) throw new NotionRejection('field');
    if ((payload.propertyType === 'select' || payload.propertyType === 'status') && !current.options.includes(String(payload.value))) throw new NotionRejection('field');
    if (current.current !== payload.before) throw new NotionRejection('field');
  }

  /** Re-reads a written page into the stored knowledge pages and the index, so answers see the change. */
  private async refreshNotionPage(workspace: 'DE' | 'UK', pageId: string): Promise<void> {
    const { store, clock, logger } = this.options;
    try {
      const notion = this.options.notionSources?.find((source) => source.workspace === workspace)?.notion;
      if (!notion) return;
      const summary = await notion.getPage(pageId);
      const text = await notion.pageText(summary.id);
      await store.upsertKnowledgePage({
        id: summary.id,
        workspace,
        title: summary.title,
        url: summary.url,
        text,
        editedAt: summary.lastEditedTime,
        syncedAt: clock(),
        publicUrl: summary.publicUrl,
      });
      this.options.knowledge?.load(await store.listKnowledgePages());
    } catch (error) {
      logError(logger, error, 'notion_refresh_failed');
    }
  }

  /** Deletes the message of a confirmed forget card, with the forget rule checked again past the cache. */
  private async forget(row: PendingAction, payload: Extract<ActionPayload, { kind: 'forget_message' }>): Promise<ExecutionResult> {
    const memory = this.options.memory;
    if (!memory) throw new Error('a forget card runs only with chat memory');
    const result = await memory.forget({ id: row.telegramUserId, tier: 'exec' }, row.chatId, payload.chatId, payload.messageId, { fresh: true });
    if (result !== 'forgotten') throw new Error('the message was not forgotten');
    return { identifier: null };
  }

  /**
   * A claimed save card. The sink ends the card and writes the fact in one
   * transaction, so the outcome is what the store holds: saved, or cancelled
   * when the source message was forgotten, edited since the card showed it, or
   * aged out of memory. When the sink throws, the stored state decides: a
   * commit that landed shows saved or cancelled, a row still running ends
   * failed, and a state that cannot be read shows interrupted.
   */
  private async saveStep(row: PendingAction, payload: Extract<ActionPayload, { kind: 'save_fact' }>): Promise<StepResult | null> {
    this.markDispatched(row);
    const saved = await this.save(row, payload);
    if (saved === 'not_running') {
      this.options.logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
      return null;
    }
    return { outcome: saved, identifier: null };
  }

  /**
   * A confirmed register card, applied in one transaction with the action's running -> done. A clash, a vanished
   * entry or a field changed since the card showed it leaves the register untouched and the card failed with its reason.
   */
  private async personStep(row: PendingAction, payload: Extract<ActionPayload, { kind: 'update_person' }>): Promise<StepResult | null> {
    const { store, clock, logger } = this.options;
    let outcome: 'done' | 'failed' | 'interrupted' = 'failed';
    let note: PersonNote | undefined;
    this.markDispatched(row);
    const before: Partial<RegisterFields> = {};
    const after: Partial<RegisterFields> = {};
    let valid = true;
    for (const change of payload.changes) {
      if (change.field === 'country' && change.after !== null && !(REGISTER_COUNTRIES as readonly string[]).includes(change.after)) valid = false;
      (before as Record<string, string | null>)[change.field] = change.before;
      (after as Record<string, string | null>)[change.field] = change.after;
    }
    if (!valid) {
      await this.finish(row, payload, 'failed', null);
      return { outcome, identifier: null };
    }
    try {
      const applied = await store.applyRegisterChange({
        actionId: row.id,
        personId: payload.personId,
        before,
        after,
        updatedBy: row.telegramUserId,
        now: clock(),
        ...(row.batchId === null ? {} : { batch: { audit: this.auditOf(row, payload, null) } }),
      });
      if (applied === 'not_running') {
        logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
        return null;
      }
      if (applied === 'done') outcome = 'done';
      else note = applied;
    } catch (error) {
      logError(logger, error, 'action_failed');
      let state: PendingAction['state'] | null = null;
      try {
        state = (await store.getPending(row.id))?.state ?? null;
      } catch (readError) {
        logError(logger, readError, 'pending_read_failed');
      }
      if (state === 'done') outcome = 'done';
      else if (state === null) outcome = 'interrupted';
      else if (state !== 'running') return null;
    }
    if (outcome === 'failed') await this.finish(row, payload, 'failed', null, note ? { note } : {});
    // Unknown here: a shared card's action that is still running ends interrupted with its audit row.
    if (outcome === 'interrupted' && row.batchId !== null) await this.endBatchRow(row, payload, 'interrupted', null);
    return { outcome, identifier: null, ...(note ? { note } : {}) };
  }

  /** Writes a confirmed save card through the fact sink, with the visibility its press chose; the card's outcome. */
  private async save(
    row: PendingAction,
    payload: Extract<ActionPayload, { kind: 'save_fact' }>,
  ): Promise<'done' | 'failed' | 'cancelled' | 'interrupted' | 'not_running'> {
    const { store, clock, logger } = this.options;
    try {
      if (payload.visibility === undefined) throw new Error('a save runs only after a press chose who reads it');
      const now = clock();
      const saved = await this.saveFact({
        actionId: row.id,
        fact: {
          text: payload.text,
          savedBy: row.telegramUserId,
          sourceChatId: payload.sourceChatId,
          sourceMessageId: payload.sourceMessageId,
          sourceChatTitle: payload.sourceChatTitle,
          sourceDate: new Date(payload.sourceDate),
          savedAt: now,
          visibility: payload.visibility,
        },
        sourceRevision: payload.sourceRevision,
        sourceSince: new Date(now.getTime() - MEMORY_MS),
        now,
        // A shared card's action stores its audit row, and the visibility its card shows, with the save.
        ...(row.batchId === null ? {} : { batch: { audit: this.auditOf(row, payload, null), payload: withShown(payload, { visibility: payload.visibility }) } }),
      });
      return saved === 'saved' ? 'done' : saved === 'source_gone' ? 'cancelled' : 'not_running';
    } catch (error) {
      logError(logger, error, 'action_failed');
    }
    let state: PendingAction['state'] | null = null;
    try {
      state = (await store.getPending(row.id))?.state ?? null;
    } catch (error) {
      logError(logger, error, 'pending_read_failed');
    }
    if (state === 'done' || state === 'cancelled') return state;
    if (state === null) {
      // Unknown: the card must not claim either way. A shared card's action still running ends with its audit row.
      if (row.batchId !== null) await this.endBatchRow(row, payload, 'interrupted', null);
      return 'interrupted';
    }
    // Recovery ended it meanwhile and edited the card itself.
    if (state !== 'running') return 'not_running';
    await this.finish(row, payload, 'failed', null);
    return 'failed';
  }

  /** The stored row while it is still running with a payload; null otherwise or when it cannot be read. */
  private async currentRun(id: string): Promise<PendingAction | null> {
    try {
      const current = await this.options.store.getPending(id);
      return current?.state === 'running' && parsePayload(current.payload) !== null ? current : null;
    } catch (error) {
      logError(this.options.logger, error, 'pending_read_failed');
      return null;
    }
  }

  /** The claim failed: the card expired, or the action was already handled. */
  private async notPending(id: string, payload: ActionPayload): Promise<PressResult> {
    const { store, clock } = this.options;
    const row = await store.getPending(id);
    if (!row) return { toast: toast.stale };
    const now = clock();
    if (row.state === 'pending' && row.expiresAt <= now) {
      if (!(await store.expirePending(row.id, now))) return { toast: toast.expired };
      return {
        toast: toast.expired,
        after: async () => {
          await this.editCard(row, payload, 'expired');
          await this.log(row.telegramUserId, row, payload, 'expired');
        },
      };
    }
    return { toast: row.state === 'expired' ? toast.expired : toast.handled };
  }

  /**
   * Expires unanswered cards, ends actions stranded in running, and deletes
   * old rows. Run by the minute timer. A card is edited only while its owner
   * is still allowed; otherwise the change happens silently.
   */
  async sweep(): Promise<void> {
    const { store, clock, logger } = this.options;
    const now = clock();
    let expired = 0;
    const batches = new Set<string>();
    for (const row of await store.duePendingExpiries(now)) {
      if (row.batchId !== null) {
        if (batches.has(row.batchId)) continue;
        batches.add(row.batchId);
        expired += await this.expireBatchCard(row.batchId, now);
        continue;
      }
      if (!(await store.expirePending(row.id, now))) continue;
      expired += 1;
      const payload = parsePayload(row.payload);
      if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'expired');
      await this.log(row.telegramUserId, row, payload, 'expired');
    }
    // A shared card held by a run of this process is left to it; any other stranded action is ended.
    const interrupted = await this.interruptStranded(new Date(now.getTime() - STRANDED_AFTER_MS));
    const purged = await store.purgePending(
      new Date(now.getTime() - RESOLVED_RETENTION_MS),
      new Date(now.getTime() - MAX_ACTION_AGE_MS),
    );
    const history = await store.purgeHistory(historyCutoff(now));
    if (expired > 0 || interrupted > 0 || purged > 0 || history.actionLog > 0 || history.usage > 0) {
      logger.info({ event: 'sweep', expired, interrupted, purged, historyActionLog: history.actionLog, historyUsage: history.usage }, 'sweep');
    }
  }

  /**
   * Expires a shared card whose time ran out: every action at once or none,
   * each with its audit row, then reconciles the card. A card held by a press
   * or a run is left alone. Returns the count of actions expired.
   */
  private async expireBatchCard(batchId: string, now: Date): Promise<number> {
    const expired = await this.withBatch(batchId, async () => {
      const { store } = this.options;
      const rows = await store.getBatch(batchId);
      if (rows.length === 0) return 0;
      const payloads = rows.map((row) => parsePayload(row.payload));
      const audit = rows.map((row, index): ActionLogEntry => ({ ...this.auditOf(row, payloads[index] ?? null), outcome: 'expired' }));
      if (!(await store.expireBatch(batchId, now, audit))) return 0;
      await this.reconcileBatchCard(batchId);
      return rows.length;
    });
    return expired ?? 0;
  }

  /**
   * Ends every action still running that was claimed at or before `cutoff`,
   * or has no claim time: its process stopped before the outcome was
   * stored. Actions of single cards whose write this process has started are
   * skipped; one claimed here but not yet dispatched is interrupted like any
   * other, and its run then makes no write. At startup the cutoff is now,
   * since nothing can be running yet. A shared card held by this process is
   * never touched here; any other shared card is read whole, its stranded
   * actions ended and the card reconciled. A shared card whose actions all
   * ended but whose card is not final is reconciled then. Returns the count
   * interrupted.
   */
  async interruptStranded(cutoff: Date): Promise<number> {
    let count = 0;
    const seen = new Set<string>();
    for (const row of await this.options.store.runningClaimedBefore(cutoff)) {
      if (row.batchId !== null) {
        if (seen.has(row.batchId)) continue;
        seen.add(row.batchId);
        const batchId = row.batchId;
        count += (await this.withBatch(batchId, () => this.interruptBatch(batchId, cutoff))) ?? 0;
        continue;
      }
      if (this.dispatched.has(row.id)) continue;
      if (await this.interrupt(row, this.options.clock())) count += 1;
    }
    for (const batchId of await this.options.store.unfinalizedBatches()) {
      if (seen.has(batchId)) continue;
      await this.reconcileHeld(batchId);
    }
    return count;
  }

  /**
   * Interrupts the stranded actions of one shared card, its guard held by the
   * caller: each running action whose claim is at or before `cutoff`, each
   * only while its claim time is still the one read here, with its audit row
   * and its payload kept. Actions that already ended keep their outcome. The
   * card is then reconciled. Returns the count interrupted.
   */
  private async interruptBatch(batchId: string, cutoff: Date): Promise<number> {
    let count = 0;
    for (const row of await this.options.store.getBatch(batchId)) {
      if (row.state !== 'running' || (row.claimedAt !== null && row.claimedAt > cutoff)) continue;
      if (await this.endBatchRow(row, parsePayload(row.payload), 'interrupted', undefined, row.claimedAt)) count += 1;
    }
    await this.reconcileBatchCard(batchId);
    return count;
  }

  /** Runs `work` while holding the guard of a shared card; undefined, without running it, while another holds the card. */
  private async withBatch<T>(batchId: string, work: () => Promise<T>): Promise<T | undefined> {
    const release = this.batchGuard.tryAcquire(batchId);
    if (!release) return undefined;
    try {
      return await work();
    } finally {
      release();
    }
  }

  /** Reconciles a shared card unless another owner holds it; that owner reconciles it, or the next sweep does. */
  private async reconcileHeld(batchId: string): Promise<void> {
    await this.withBatch(batchId, () => this.reconcileBatchCard(batchId));
  }

  /**
   * The only path that gives a shared card its last edit and marks it final,
   * called with the card's guard held. It reads the stored rows and does
   * nothing while the card is final, empty, or has an action still waiting or
   * running. The asker is asked of Telegram past the cache: a failed lookup
   * leaves the card for the next sweep; an asker no longer allowed gets the
   * card marked final without an edit. Otherwise the card is edited from the
   * stored rows alone, or, when their render data cannot be read, with a
   * generic line and the tally; it is marked final only once Telegram took the
   * edit or settled it. Finalisation is guarded by the store, so a card whose
   * rows changed meanwhile stays as it is. Every failure is logged and leaves
   * the card for the next sweep.
   */
  private async reconcileBatchCard(batchId: string): Promise<void> {
    const { store, access, logger, clock } = this.options;
    try {
      const rows = await store.getBatch(batchId);
      const first = rows[0];
      if (!first || rows.some((row) => row.cardFinalAt !== null || row.state === 'pending' || row.state === 'running')) return;
      const owner = await access.execStatusIn(first.telegramUserId, first.chatId, { fresh: true });
      if (owner === 'unknown') return;
      if (owner === 'allowed' && !(await this.editBatchCard(first, rows))) return;
      if (!(await store.finalizeBatch(batchId, rows.map((row) => row.id), clock()))) {
        logger.warn({ event: 'batch_finalize_refused', batch: rows.length }, 'shared card changed before it was finalised');
      }
    } catch (error) {
      logError(logger, error, 'batch_reconcile_failed');
    }
  }

  /** running -> interrupted, with the card edit and the audit row; false when the row was no longer running. */
  private async interrupt(row: PendingAction, now: Date): Promise<boolean> {
    if (!(await this.options.store.interruptPending(row.id, now))) return false;
    // A cleared payload means the run got as far as editing the card with its real outcome.
    const payload = parsePayload(row.payload);
    if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'interrupted');
    await this.log(row.telegramUserId, row, payload, 'interrupted');
    return true;
  }

  private async ownerAllowed(row: PendingAction): Promise<boolean> {
    return (await this.options.access.execIn(row.telegramUserId, row.chatId)) !== null;
  }

  private async quietly(event: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      logError(this.options.logger, error, event);
    }
  }

  /**
   * Edits a shared card, through its first action's row, with every ended action's stored state. Render data that
   * cannot be read is logged and the card gets a generic line with the tally instead. True when the card may be marked
   * final: Telegram took the edit, the card has no message, or Telegram says the message is gone, can no longer be
   * edited or already shows this text. False on any other failure.
   */
  private async editBatchCard(first: PendingAction, rows: readonly PendingAction[]): Promise<boolean> {
    const { api, logger, clock, memory } = this.options;
    const messageId = first.cardMessageId;
    if (messageId === null) return true;
    const items = rows.map(storedItem);
    let html: string;
    let plain: string;
    if (items.every((item): item is BatchItem => item !== null)) {
      ({ html, plain } = this.shownBatch(items, berlinDate(clock())));
    } else {
      logger.warn({ event: 'batch_render_data_unreadable', batch: rows.length }, 'shared card render data unreadable');
      html = plain = `${BATCH_CARD_UNREADABLE}\n\n${batchTally(rows.filter((row) => row.state === 'done').length, rows.length)}`;
    }
    let shown: string;
    try {
      shown = await editHtmlMessage(api, logger, first.chatId, messageId, html, plain);
    } catch (error) {
      if (editSettled(error)) {
        logger.info({ event: 'card_edit_settled' }, 'card message gone or unchanged, card closed');
        return true;
      }
      logError(logger, error, 'card_edit_failed');
      return false;
    }
    await this.quietly('card_record_failed', async () => memory?.recordEdit(first.chatId, messageId, shown));
    return true;
  }

  /** The audit row of an action, short of its outcome. */
  private auditOf(row: PendingAction, payload: ActionPayload | null, identifier: string | null = payload ? payloadIdentifier(payload) : null): BatchEnd['audit'] {
    return { at: this.options.clock(), telegramUserId: row.telegramUserId, kind: row.kind, linearIdentifier: identifier };
  }

  /**
   * Ends a running action of a shared card with its audit row in one store call; with `claimedAt`, only while its
   * claim time is still that value. `shown` replaces the payload; absent, it is kept for the card. True when it ended here.
   */
  private async endBatchRow(
    row: PendingAction,
    payload: ActionPayload | null,
    outcome: 'done' | 'failed' | 'cancelled' | 'interrupted',
    identifier?: string | null,
    claimedAt?: Date | null,
    shown?: unknown,
  ): Promise<boolean> {
    const { store, clock, logger } = this.options;
    try {
      const audit = identifier === undefined ? this.auditOf(row, payload) : this.auditOf(row, payload, identifier);
      return await store.endBatchAction(row.id, outcome, clock(), { audit, ...(shown === undefined ? {} : { payload: shown }) }, claimedAt);
    } catch (error) {
      logError(logger, error, 'pending_finish_failed');
      return false;
    }
  }

  /**
   * Stores how a claimed action ended. A single card's audit row is written by its caller; a shared card's action ends
   * with its audit row and keeps what its card shows (`shown`) in its payload.
   */
  private async finish(
    row: PendingAction,
    payload: ActionPayload,
    outcome: 'done' | 'failed' | 'cancelled',
    identifier?: string | null,
    shown: ShownOutcome = {},
  ): Promise<void> {
    const { store, clock } = this.options;
    if (row.batchId === null) {
      await this.quietly('pending_finish_failed', () => store.finishPending(row.id, outcome, clock()));
      return;
    }
    await this.endBatchRow(row, payload, outcome, identifier, undefined, withShown(payload, shown));
  }

  /**
   * A card as Telegram shows it, HTML and plain, with the link rule applied:
   * no asker, so only trusted links stay clickable and no @handle pings. Only
   * the display text is filtered; the payload that runs is never changed.
   */
  private shownCard(payload: ActionPayload, state: CardState, today: string, created?: CreatedIssue, note?: CardNote): ShownText {
    const links = unaskedPolicy(this.options.linkTargets);
    return {
      html: filterLinks(cardText(payload, state, created, today, note), links),
      plain: filterPlainLinks(truncate(cardPlain(payload, state, created, today, note), TELEGRAM_MAX_TEXT), links),
      plainPiece: (piece) => filterPlainLinks(piece, links),
    };
  }

  /** A shared card as Telegram shows it, under the same link rule as `shownCard`; the payloads that run are never changed. */
  private shownBatch(items: readonly BatchItem[], today: string): ShownText {
    const links = unaskedPolicy(this.options.linkTargets);
    return {
      html: filterLinks(batchCardText(items, today), links),
      plain: filterPlainLinks(truncate(batchCardPlain(items, today), TELEGRAM_MAX_TEXT), links),
      plainPiece: (piece) => filterPlainLinks(piece, links),
    };
  }

  private async editCard(row: PendingAction, payload: ActionPayload, state: CardState, created?: CreatedIssue, note?: CardNote): Promise<void> {
    if (row.cardMessageId === null) return;
    try {
      const card = this.shownCard(payload, state, berlinDate(this.options.clock()), created, note);
      const shown = await editHtmlMessage(this.options.api, this.options.logger, row.chatId, row.cardMessageId, card.html, card.plain);
      await this.options.memory?.recordEdit(row.chatId, row.cardMessageId, shown);
    } catch (error) {
      logError(this.options.logger, error, 'card_edit_failed');
    }
  }

  private async log(
    telegramUserId: number,
    row: PendingAction,
    payload: ActionPayload | null,
    outcome: ActionOutcome,
    identifier: string | null = payload ? payloadIdentifier(payload) : null,
  ): Promise<void> {
    try {
      await this.options.store.logAction({ at: this.options.clock(), telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome });
    } catch (error) {
      logError(this.options.logger, error, 'action_log_failed');
    }
  }
}
