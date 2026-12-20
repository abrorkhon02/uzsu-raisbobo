import { randomUUID } from 'node:crypto';
import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import { berlinDate, type Clock } from '../clock';
import { CANCEL_BUTTON, DO_IT_BUTTON, SAVE_FOR_EXECS_BUTTON, SAVE_FOR_MEMBERS_BUTTON, toast, updateIssuesStatus } from '../copy';
import { editHtmlMessage, sendHtmlPart } from '../format/deliver';
import { filterLinks, filterPlainLinks, turnLinkSet, unaskedPolicy, type LinkPolicy, type TelegramTargets } from '../format/links';
import { htmlToPlain } from '../format/html';
import { truncate, TELEGRAM_MAX_TEXT, visibleLength } from '../text';
import { LinearError, type LinearClient } from '../linear/types';
import { OFFICER_CHANGE_KINDS, recordUnloggedOfficerSuccess, type OfficerScopes } from '../linear/officerScope';
import type { KnowledgeIndex } from '../knowledge/index';
import { logError, type Logger } from '../logger';
import { applyInvitees, MeetingError, mayManage, startProblem, titleProblem, type Meetings } from '../calendar/meetings';
import { KeyedLock } from '../keyedLock';
import type { KnowledgeSource } from '../notion/sync';
import { NotionPartialWriteError, type NotionClient } from '../notion/types';
import { containsEmail, propertyBody, textToBlocks } from '../notion/write';
import { MEMORY_MS, type ChatMemory } from '../memory/chatMemory';
import { pollTotalsOf } from './pollSnapshot';
import { storeFactSink, type FactSink } from '../memory/factSink';
import { REGISTER_COUNTRIES, type ActionOutcome, type PendingAction, type PendingKind, type RegisterFields, type SavedFactVisibility, type Store } from '../store/types';
import {
  batchPageAt,
  batchPageStarts,
  CARD_MARGIN,
  parseBatchResult,
  WIDEST_DAY,
  cardText,
  cardPlain,
  cardResultText,
  cardResultPlain,
  cardResultLinks,
  executeAction,
  isChatAction,
  isMeetingAction,
  isNotionAction,
  MEETING_KINDS,
  parsePayload,
  payloadIdentifier,
  singleIssueLink,
  type ActionPayload,
  type BatchPage,
  type BatchPayload,
  type BatchResult,
  type CardState,
  type ChatActionPayload,
  type MeetingActionPayload,
  type MeetingNote,
  type CreatedIssue,
  type ExecutionResult,
  type CardNote,
  type InviteTargetResult,
  InviteTargetsFailed,
  type IssuesItemResult,
  type PersonNote,
  type NotionNote,
  type PollNote,
  type ReminderNote,
} from '../tools/actions';
import { MAX_CHAT_REMINDERS, MAX_MEETING_INVITEES, MAX_MEMBER_MEETINGS_PER_DAY } from '../tools/definitions';
import { checkOfficer, dropCancelled, LinearRejection, runIssues, withOfficerLock, type AskerRole } from './updateIssues';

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

/** A meeting card the press ends without a change, with the reason its card shows. */
class MeetingRejection extends Error {
  constructor(readonly note: Exclude<MeetingNote, 'not_open' | 'late'>) {
    super(`meeting card rejected: ${note}`);
  }
}

/** A Linear invite card the press ends without a change: the workspace key is not an admin key. */
/** The asker stopped being an exec after the card was pressed and before Linear was written to. */
class AccessLapsed extends Error {
  override readonly name = 'AccessLapsed';
}

class InviteRejection extends Error {
  constructor(
    readonly note: 'no_admin',
    readonly targets?: InviteTargetResult[],
  ) {
    super(`invite card rejected: ${note}`);
  }
}

/** Changes and cancels of one meeting run one at a time, so two cards pressed together cannot both pass the revision check. */
const meetingLock = new KeyedLock();

/** Emails in a card's text, plain or as the link rule made them inert (`a[@]b[.]c`), which never go into the chat memory. */
const EMAIL_IN_TEXT = /[^\s<>(),;:"\\@]+(?:@|\[@\])[^\s<>(),;:"\\@]+/g;
const redactEmails = (text: string): string => text.replace(EMAIL_IN_TEXT, '[email]');
/** What memory keeps of an invite card's later text: addresses redacted, as in the first post. */
const inviteMemoryText = (payload: ActionPayload, text: string): string => (payload.kind === 'linear_invite' ? redactEmails(text) : text);

/** action_log.linear_identifier is VarChar(32). */
const MAX_LOGGED_IDENTIFIER_CHARS = 32;

/** Telegram's refusal of a pin or unpin by a bot without the right to. */
function lacksPinRight(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /not enough rights|administrator rights|CHAT_ADMIN_REQUIRED/i.test(error.description);
}

/** Telegram's refusal to stop a poll that is already closed. */
function alreadyClosed(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /poll has already been closed/i.test(error.description);
}

/** Telegram's refusal of an edit that would leave the message as it already is. */
function notModified(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /message is not modified/i.test(error.description);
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

const CALLBACK_PATTERN = /^act:(do|dm|no):([0-9a-f-]{36})$/;
/** The page buttons of a long card: the card's id and the page to show, counted from 1. 'act:pg:' + 36 + ':' + at most 3 digits is 47 bytes, inside Telegram's 64. */
const PAGE_CALLBACK_PATTERN = /^act:pg:([0-9a-f-]{36}):([1-9]\d{0,2})$/;

/** Do it (on a save card: leadership only), members too (save cards only), cancel, or show another page of a long card. */
export type PressChoice = 'do' | 'dm' | 'no' | 'pg';

export function callbackData(choice: Exclude<PressChoice, 'pg'>, id: string): string {
  return `act:${choice}:${id}`;
}

/** The data of a page button: the page to show, counted from 1. */
export function pageCallbackData(id: string, page: number): string {
  return `act:pg:${id}:${page}`;
}

/** The Open buttons of a resolved card, one per row. */
function resultKeyboard(links: readonly { label: string; url: string }[]): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  for (const [index, link] of links.entries()) {
    keyboard.url(link.label, link.url);
    if (index < links.length - 1) keyboard.row();
  }
  return keyboard;
}

export function parseCallbackData(data: string): { choice: PressChoice; id: string; page?: number } | null {
  const match = CALLBACK_PATTERN.exec(data);
  if (match) return { choice: match[1] as PressChoice, id: match[2]! };
  const paged = PAGE_CALLBACK_PATTERN.exec(data);
  return paged ? { choice: 'pg', id: paged[1]!, page: Number(paged[2]) } : null;
}

/** The Previous and Next buttons of the page shown, as one row that ends before the buttons `more` says follow; nothing when the card has one page. */
function pageRow(keyboard: InlineKeyboard, id: string, index: number, pages: number, more: boolean): InlineKeyboard {
  if (pages < 2) return keyboard;
  if (index > 0) keyboard.text(updateIssuesStatus.previous, pageCallbackData(id, index));
  if (index < pages - 1) keyboard.text(updateIssuesStatus.next, pageCallbackData(id, index + 2));
  return more ? keyboard.row() : keyboard;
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

export interface PressInput {
  fromId: number;
  chatId: number;
  messageId: number;
  choice: PressChoice;
  id: string;
  /** The page a page button asks for, counted from 1. */
  page?: number;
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
  /** The Linear teams of officers; absent, no officer card is proposed or run. */
  officers?: OfficerScopes;
  /** Google Calendar meetings; absent while the calendar is off, and then no meeting card is proposed or run. */
  meetings?: Meetings;
}

/**
 * Confirmation cards. A write tool proposes an action; the asker's "Do it"
 * runs it once, "Cancel" drops it, and the minute sweep expires what nobody
 * answered. Every transition is a conditional update in the store.
 */
/** Longest a card check waits for its source message's queued writes. */
const SOURCE_WAIT_MS = 5000;

export class ActionService {
  private readonly newId: () => string;
  /** Actions whose Linear call this process has started and not finished; recovery leaves them alone. */
  private readonly dispatched = new Set<string>();
  private readonly saveFact: FactSink;

  constructor(private readonly options: ActionServiceOptions) {
    this.newId = options.newId ?? randomUUID;
    this.saveFact = options.saveFact ?? storeFactSink(options.store);
  }

  /** Whether the person is an exec in the chat right now, asked of Telegram past the membership cache. */
  /** The link rule a posted card is shown with, so a size check can measure the card as Telegram receives it. */
  cardLinkPolicy(): LinkPolicy {
    return unaskedPolicy(this.options.linkTargets);
  }

  async execNow(telegramUserId: number, chatId: number): Promise<boolean> {
    return (await this.options.access.execIn(telegramUserId, chatId, { fresh: true })) !== null;
  }

  /**
   * How the person may act on a card of this kind in this chat: as an exec,
   * as an officer when the card is a Linear change, or not at all (null).
   */
  private async role(telegramUserId: number, chatId: number, kind: PendingKind, fresh: boolean): Promise<AskerRole | null> {
    const { access, officers } = this.options;
    if ((await access.execIn(telegramUserId, chatId, { fresh })) !== null) return 'exec';
    if (MEETING_KINDS.includes(kind)) return (await this.meetingMember(telegramUserId, chatId, fresh)) ? 'member' : null;
    if (officers === undefined || !OFFICER_CHANGE_KINDS.includes(kind)) return null;
    return (await access.officerIn(telegramUserId, chatId, { fresh })) ? 'officer' : null;
  }

  /**
   * Whether a person who is not an exec may act on a meeting card in this chat: the calendar is on, they hold a tier of
   * Rais here (member, or officer in an exec group), and in a group they are in it right now.
   */
  private async meetingMember(telegramUserId: number, chatId: number, fresh: boolean): Promise<boolean> {
    const { access, meetings } = this.options;
    if (meetings === undefined) return false;
    const tier = await access.tier(telegramUserId, { fresh, ...(chatId < 0 ? { chatId } : {}) });
    if (tier.kind === 'none') return false;
    return chatId > 0 || (await access.inGroup(telegramUserId, chatId, { fresh }));
  }

  /**
   * Stores the action and posts its card. False when the asker is no longer
   * allowed or the card could not be posted; nothing is kept then. The card
   * is also stored in the asker's short-term window, under the question it
   * answers.
   */
  async propose(payload: ActionPayload, telegramUserId: number, placement: Placement, question?: CardQuestion): Promise<boolean> {
    const { store, api, clock, logger } = this.options;
    const role = await this.role(telegramUserId, placement.chatId, payload.kind, false);
    if (role === null) return false;
    const now = clock();
    const id = this.newId();
    await store.createPending({
      id,
      telegramUserId,
      chatId: placement.chatId,
      kind: payload.kind,
      payload,
      createdAt: now,
      expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
    });
    // A save card has no default: it asks who may read the fact, and only one of its two save buttons saves.
    const starts = payload.kind === 'linear_batch' ? this.batchPageStarts(payload) : null;
    const keyboard =
      payload.kind === 'save_fact'
        ? new InlineKeyboard()
            .text(SAVE_FOR_EXECS_BUTTON, callbackData('do', id))
            .text(SAVE_FOR_MEMBERS_BUTTON, callbackData('dm', id))
            .row()
            .text(CANCEL_BUTTON, callbackData('no', id))
        : pageRow(new InlineKeyboard(), id, 0, starts?.length ?? 1, true).text(DO_IT_BUTTON, callbackData('do', id)).text(CANCEL_BUTTON, callbackData('no', id));
    const issueLink = singleIssueLink(payload);
    if (issueLink !== null) keyboard.row().url(issueLink.label, issueLink.url);
    let postedId: number | null = null;
    try {
      let shown = '';
      const card = this.shownCard(payload, 'pending', berlinDate(now));
      const messageId = await sendHtmlPart(api, logger, placement.chatId, card.html, {
        ...placementOptions(placement),
        reply_markup: keyboard,
      }, card.plain, { onSent: (_id, text) => (shown = text), plainPiece: card.plainPiece });
      postedId = messageId;
      await store.setCardMessage(id, messageId);
      if (question && this.options.memory) {
        // Not awaited here: the turn awaits it before it ends, and the memory's per-message order keeps a later card
        // edit behind this insert. It never rejects.
        const recorded = this.options.memory.recordAnswer({
          chatId: placement.chatId,
          threadId: placement.threadId ?? null,
          messageId,
          chatTitle: question.chatTitle,
          text: isMeetingAction(payload) || payload.kind === 'linear_invite' ? redactEmails(shown) : shown,
          replyTo: question.messageId,
          askerId: telegramUserId,
          tier: role === 'exec' ? 'exec' : 'member',
          card: true,
        });
        question.stored?.push(recorded);
      }
      logger.info({ event: 'action_proposed', kind: payload.kind }, 'action proposed');
      return true;
    } catch (error) {
      logError(logger, error, 'card_post_failed');
      await store.deletePending(id).catch((e: unknown) => logError(logger, e, 'pending_delete_failed'));
      if (postedId !== null) {
        const card = this.shownResult(payload, 'cancelled', berlinDate(clock()));
        // The card is posted but its row is gone: its buttons would answer "stale" for good, so the card is closed.
        await editHtmlMessage(api, logger, placement.chatId, postedId, card.html, card.plain).catch(
          (e: unknown) => logError(logger, e, 'card_edit_failed'),
        );
      }
      return false;
    }
  }

  /**
   * Decides a press on a card: the checks and the state change happen here,
   * so the toast can be shown at once. The slow part (the Linear call and
   * the card edit) comes back as `after`, for the caller to run once the
   * press is answered.
   */
  async press(input: PressInput): Promise<PressResult> {
    const { store, access, officers } = this.options;
    // Nobody who is not an exec (or, for a Linear card, an officer) in the card's chat learns anything, and leaves no
    // trace. Asked of Telegram past the cache, so access revoked a moment ago counts.
    const exec = (await access.execIn(input.fromId, input.chatId, { fresh: true })) !== null;
    const officer = !exec && officers !== undefined && (await access.officerIn(input.fromId, input.chatId, { fresh: true }));
    // A meeting card may also be pressed by a member: the one who asked, checked below like everyone else.
    const member = !exec && this.options.meetings !== undefined && (await this.meetingMember(input.fromId, input.chatId, true));
    if (!exec && !officer && !member) return {};
    const row = await store.getPending(input.id);
    if (!exec && row && !(officer && OFFICER_CHANGE_KINDS.includes(row.kind)) && !(member && MEETING_KINDS.includes(row.kind))) return {};
    if (!row || row.chatId !== input.chatId || row.cardMessageId !== input.messageId) return { toast: toast.stale };
    const payload = parsePayload(row.payload);
    if (row.telegramUserId !== input.fromId) {
      // Turning a page changes nothing, so it leaves no audit row.
      if (input.choice !== 'pg') await this.log(input.fromId, row, payload, 'refused');
      return { toast: toast.notYours };
    }
    if (input.choice === 'pg') return this.pagePress(row, input.page);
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
    const { store, clock, logger } = this.options;
    const role = await this.role(row.telegramUserId, row.chatId, row.kind, true);
    if (role === null) {
      await dropCancelled(this.options, row, payloadIdentifier(payload));
      return;
    }
    // The asker is still an exec here, so the card may say it was cancelled.
    if (!(await this.sourceReadable(row, payload))) {
      await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'cancelled', clock()));
      await this.editCard(row, payload, 'cancelled');
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
      await this.log(row.telegramUserId, row, payload, 'cancelled');
      logger.info({ event: 'action_dropped_source_unreadable', kind: payload.kind }, 'action dropped, source unreadable');
      return;
    }
    const current = await this.currentRun(row.id);
    if (!current) {
      logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
      return;
    }
    // Recovery takes a claim this old for stranded, so its Linear call must never start.
    if (current.claimedAt === null || clock().getTime() - current.claimedAt.getTime() >= STRANDED_AFTER_MS) {
      if (await this.interrupt(current, clock())) {
        logger.info({ event: 'action_interrupted_before_dispatch', kind: payload.kind }, 'claim too old, action interrupted');
      }
      return;
    }
    if (payload.kind === 'save_fact') {
      await this.runSave(row, payload);
      return;
    }
    if (payload.kind === 'update_person') {
      await this.runPerson(row, payload);
      return;
    }
    if (payload.kind === 'linear_batch') {
      await runIssues(
        {
          store,
          linear: this.options.linear,
          clock,
          logger,
          officers: this.options.officers,
          dispatched: this.dispatched,
          authorize: () => this.role(row.telegramUserId, row.chatId, row.kind, true),
          execute: executeAction,
          editCard: (actionRow, actionPayload, state, created, note, results) => this.editBatchCard(actionRow, actionPayload, state, created, note, results),
          ...((this.batchPageStarts(payload)?.length ?? 1) > 1 ? { progress: (progressRow: PendingAction, progressPayload: BatchPayload, done: number) => this.showProgress(progressRow, progressPayload, done) } : {}),
        },
        row,
        payload,
        role,
      );
      return;
    }
    const executeCard = async (): Promise<void> => {
      let outcome: 'done' | 'failed' = 'done';
      let created: CreatedIssue | undefined;
      let note: CardNote | undefined;
      let targets: InviteTargetResult[] | undefined;
      let identifier = payloadIdentifier(payload);
      if (role === 'officer') {
        if ((await this.currentRun(row.id)) === null) {
          logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
          return;
        }
        if ((await this.role(row.telegramUserId, row.chatId, row.kind, true)) === null) {
          await dropCancelled(this.options, row, identifier);
          return;
        }
      }
      let lapsed = false;
      try {
        const result = await this.dispatch(row, payload, role);
        identifier = result.identifier;
        if (result.url !== undefined) created = { url: result.url, identifier: result.identifier ?? '' };
        if (result.note !== undefined) note = result.note;
        if (result.targets !== undefined) targets = result.targets;
        if (result.partial) {
          note = 'partial';
          created = { url: result.partial.url, identifier: result.partial.id };
        }
      } catch (error) {
        outcome = 'failed';
        if (error instanceof AccessLapsed) lapsed = true;
        else if (error instanceof InviteTargetsFailed) {
          targets = error.targets;
          logError(logger, error.first, 'action_failed');
        } else if (error instanceof InviteRejection) {
          note = error.note;
          if (error.targets !== undefined) targets = error.targets;
        } else if (error instanceof NotionRejection || error instanceof PollRejection || error instanceof ReminderRejection || error instanceof LinearRejection || error instanceof MeetingRejection) note = error.note;
        else logError(logger, error, 'action_failed');
      }
      // Access ended right before an invite or a grant was written: nothing was written, and it ends like any other lapsed press.
      if (lapsed) {
        await dropCancelled(this.options, row, identifier);
        return;
      }
      try {
        await store.finishPending(row.id, outcome, clock());
      } catch (error) {
        logError(logger, error, 'pending_finish_failed');
      } finally {
        await this.editCard(row, payload, outcome, created, note, undefined, targets);
      }
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
      const logged = targets === undefined || targets.length === 0
        ? await this.log(row.telegramUserId, row, payload, outcome, identifier)
        : await this.logTargets(row, payload, targets);
      if (role === 'officer' && outcome === 'done' && !logged) {
        recordUnloggedOfficerSuccess(this.options.store, clock, row.telegramUserId);
      }
      logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
    };
    this.dispatched.add(row.id);
    try {
      if (role === 'officer') await withOfficerLock(row.telegramUserId, executeCard);
      else await executeCard();
    } finally {
      this.dispatched.delete(row.id);
    }
  }

  private async dispatch(row: PendingAction, payload: ActionPayload, role: AskerRole): Promise<ExecutionResult> {
    if (payload.kind === 'forget_message') return this.forget(row, payload);
    if (isNotionAction(payload)) return this.writeNotion(row, payload);
    if (isChatAction(payload)) return this.actInChat(row, payload);
    if (payload.kind === 'chat_reminder') return this.storeReminder(row, payload);
    if (isMeetingAction(payload)) return this.runMeeting(row, payload, role);
    if (payload.kind === 'linear_invite') return this.runInvite(row, payload, role);
    if (role === 'officer') await checkOfficer(this.options, row, payload);
    return executeAction(this.options.linear, payload);
  }

  /**
   * Runs a confirmed Linear invite. Only an exec runs it (the role was read fresh just before). A key without the
   * rights for it ends the card with the fixed no-admin line; no Linear error text reaches the chat.
   */
  private async runInvite(row: PendingAction, payload: Extract<ActionPayload, { kind: 'linear_invite' }>, role: AskerRole): Promise<ExecutionResult> {
    if (role !== 'exec') throw new Error('a Linear invite is run only for an exec');
    // Invites are proposed only in a private chat, whose id is positive; a card of any other chat never runs.
    if (row.chatId <= 0) throw new Error('a Linear invite is run only from a private chat');
    try {
      return await executeAction(this.options.linear, payload, async () => (await this.role(row.telegramUserId, row.chatId, row.kind, true)) === 'exec');
    } catch (error) {
      const cause = error instanceof InviteTargetsFailed ? error.first : error;
      if (cause instanceof LinearError && cause.code === 'ACCESS_LAPSED') throw new AccessLapsed();
      if (cause instanceof LinearError && (cause.code === 'FORBIDDEN' || cause.code === 'UNAUTHORIZED')) {
        this.options.logger.info({ event: 'linear_invite_refused', reason: 'no_admin', workspace: payload.workspace }, 'linear invite refused by Linear');
        throw new InviteRejection('no_admin', error instanceof InviteTargetsFailed ? error.targets : undefined);
      }
      throw error;
    }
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
   * Runs a confirmed meeting card against Google. Everything is checked again here, past the proposal: the calendar must
   * still be connected, a title must hold no email address or link, a schedule must find the time still ahead and
   * reserve its row under the member's daily limit before Google is called, and a change or cancel must find the stored
   * meeting active at the revision the card was posted with and the asker still its creator (by the stored id) or an
   * exec right now. A schedule takes one clock reading for both its quota day and its row. A schedule that fails after
   * its reservation discards the event by the id it was given. Google's own failures end the card as not confirmed; a
   * refused auth asks for a reconnect.
   *
   * A change or cancel claims the row first (its revision rises, so every other card of the meeting is stale), then
   * writes to Google with If-Match set to the etag the card was proposed with: only the version the card showed is
   * changed, and a refused If-Match ends the card as changed. A card without an etag, or an event read that cannot be
   * understood, is refused before any write. When Google confirmed but the row cannot be written, the card says the
   * change went through and the list may lag.
   */
  private async runMeeting(row: PendingAction, payload: MeetingActionPayload, role: AskerRole): Promise<ExecutionResult> {
    const { store, clock } = this.options;
    const meetings = this.options.meetings;
    if (meetings === undefined || !(await meetings.connected())) throw new MeetingRejection('not_connected');
    const exec = role === 'exec';
    const now = clock();
    try {
      if (payload.kind === 'meeting_create') {
        if (titleProblem(payload.title) !== null) throw new MeetingRejection('title');
        const startAt = new Date(payload.startAt);
        const problem = startProblem(startAt, now);
        if (problem !== null) throw new MeetingRejection(problem);
        const meeting = {
          id: meetings.newMeetingId(),
          eventId: meetings.newEventId(),
          title: payload.title,
          startAt,
          endAt: new Date(startAt.getTime() + payload.durationMin * 60_000),
          inviteeCount: payload.invitees.length,
          creatorTelegramId: row.telegramUserId,
          chatId: row.chatId,
          threadId: payload.threadId ?? null,
          createdAt: now,
        };
        // The row is reserved first, counted and inserted under one lock, so two presses cannot both pass the limit.
        const reserved = await store.reserveCalendarMeeting(meeting, exec ? null : { limit: MAX_MEMBER_MEETINGS_PER_DAY, since: meetings.dayStart(now) });
        if (!reserved) throw new MeetingRejection('limit');
        let created;
        let activated;
        try {
          created = await meetings.createEvent({ eventId: meeting.eventId, title: meeting.title, description: payload.description, startAt, endAt: meeting.endAt, invitees: payload.invitees });
          // Activation and cleanup each need the row still pending: whichever conditional update wins decides.
          activated = await store.activateCalendarMeeting(meeting.id, created.meetLink);
        } catch (error) {
          // An event nobody can change or list again must not stay in the calendar: removed now, or by the sweep.
          await meetings.discard({ ...meeting, state: 'pending' });
          throw error;
        }
        if (!activated) {
          // Cleanup took the row, possibly before this insert landed and while the event was still missing at Google.
          // This insert is known to have succeeded, so its event is removed here whatever state the row is in.
          await meetings.removeUnconfirmedEvent(meeting.eventId).catch((error: unknown) => logError(this.options.logger, error, 'meeting_cleanup_failed'));
          throw new Error('meeting row is no longer pending');
        }
        return { identifier: null, url: created.meetLink, ...(created.open ? {} : { note: 'not_open' as const }) };
      }
      const meetingId = payload.meetingId;
      return await meetingLock.run(meetingId, async () => {
        // A change or a cancel works on the stored meeting only: the row says who created it and which event it is.
        const meeting = await store.getCalendarMeeting(meetingId);
        if (meeting === null || meeting.state === 'cancelled') throw new MeetingRejection('gone');
        if (!mayManage(meeting, row.telegramUserId, exec)) throw new MeetingRejection('not_yours');
        if (meeting.state !== 'active' || meeting.revision !== payload.revision) throw new MeetingRejection('changed');
        const etag = payload.etag;
        if (etag === undefined) throw new MeetingRejection('unavailable');
        if (payload.kind === 'meeting_update' && payload.newTitle !== undefined && titleProblem(payload.newTitle) !== null) throw new MeetingRejection('title');
        const startAt = payload.kind === 'meeting_update' && payload.newStartAt !== undefined ? new Date(payload.newStartAt) : meeting.startAt;
        if (payload.kind === 'meeting_update' && payload.newStartAt !== undefined) {
          const problem = startProblem(startAt, now);
          if (problem !== null) throw new MeetingRejection(problem);
        }
        // The claim makes every other card of this meeting stale before Google hears of this one.
        if (!(await store.claimCalendarMeeting(meeting.id, meeting.revision))) throw new MeetingRejection('changed');
        const claimed = meeting.revision + 1;
        if (payload.kind === 'meeting_cancel') {
          await meetings.deleteEvent(meeting.eventId, etag);
          const recorded = await store.cancelCalendarMeeting(meeting.id, now).catch(() => false);
          return recorded ? { identifier: null } : this.rowLost();
        }
        const durationMin = payload.newDurationMin ?? payload.durationMin;
        const endAt = new Date(startAt.getTime() + durationMin * 60_000);
        let attendees;
        let inviteeCount = meeting.inviteeCount;
        if (payload.addInvitees.length > 0 || payload.removeInvitees.length > 0) {
          // The attendee list is rewritten whole, so it is built from the version the card showed and no other.
          const current = await meetings.event(meeting.eventId);
          if (current.etag !== etag) throw new MeetingRejection('changed');
          if (!current.complete) throw new MeetingRejection('unavailable');
          attendees = applyInvitees(current.attendees, payload.addInvitees, payload.removeInvitees);
          if (attendees.length > MAX_MEETING_INVITEES) throw new MeetingRejection('too_many');
          inviteeCount = attendees.length;
        }
        const title = payload.newTitle ?? meeting.title;
        await meetings.updateEvent(
          meeting.eventId,
          {
            ...(payload.newTitle === undefined ? {} : { title }),
            ...(payload.newStartAt === undefined && payload.newDurationMin === undefined ? {} : { startAt, endAt }),
            ...(attendees === undefined ? {} : { attendees }),
          },
          etag,
        );
        const recorded = await store.updateCalendarMeeting(meeting.id, claimed, { title, startAt, endAt, inviteeCount }).catch(() => false);
        return recorded ? { identifier: null } : this.rowLost();
      });
    } catch (error) {
      if (error instanceof MeetingError) {
        if (error.code === 'not_connected' || (error.code === 'google' && error.status === 401)) throw new MeetingRejection('not_connected');
        // Google refused the If-Match: the event is no longer the version the card showed.
        if (error.code === 'changed') throw new MeetingRejection('changed');
        if (error.code === 'unreadable') throw new MeetingRejection('unavailable');
        // The event is gone from Google while the row lives: the row stops listing it.
        if (error.code === 'gone' && payload.kind !== 'meeting_create') {
          await this.quietly('meeting_mark_cancelled_failed', () => store.cancelCalendarMeeting(payload.meetingId, now));
          throw new MeetingRejection('gone');
        }
      }
      throw error;
    }
  }

  /** Google has the change but its row could not be written: logged without details, and the card says the list may lag. */
  private rowLost(): ExecutionResult {
    this.options.logger.warn({ event: 'meeting_row_update_lost' }, 'meeting row not written after a confirmed change');
    return { identifier: null, note: 'late' };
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
    let pageUrl = payload.targetUrl;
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
          pageUrl = created.url;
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
    return partial === null ? { identifier: null, url: pageUrl } : { identifier: null, partial };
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
   * Runs a claimed save card. The sink ends the card and writes the fact in
   * one transaction, so the card shows what the store holds: saved, or
   * cancelled when the source message was forgotten, edited since the card
   * showed it, or aged out of memory. When the sink throws, the stored state
   * decides: a commit that landed shows saved or cancelled, a row still
   * running ends failed, and a state that cannot be read shows interrupted.
   */
  private async runSave(row: PendingAction, payload: Extract<ActionPayload, { kind: 'save_fact' }>): Promise<void> {
    const { store, logger } = this.options;
    let outcome: 'done' | 'failed' | 'cancelled' | 'interrupted';
    this.dispatched.add(row.id);
    try {
      const saved = await this.save(row, payload);
      if (saved === 'not_running') {
        logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
        return;
      }
      outcome = saved;
      await this.editCard(row, payload, outcome);
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
    } finally {
      this.dispatched.delete(row.id);
    }
    await this.log(row.telegramUserId, row, payload, outcome, null);
    logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
  }

  /**
   * Applies a confirmed register card in one transaction with the action's running -> done. A clash, a vanished
   * entry or a field changed since the card showed it leaves the register untouched and the card failed with its reason.
   */
  private async runPerson(row: PendingAction, payload: Extract<ActionPayload, { kind: 'update_person' }>): Promise<void> {
    const { store, clock, logger } = this.options;
    let outcome: 'done' | 'failed' | 'interrupted' = 'failed';
    let note: PersonNote | undefined;
    this.dispatched.add(row.id);
    try {
      const before: Partial<RegisterFields> = {};
      const after: Partial<RegisterFields> = {};
      let valid = true;
      for (const change of payload.changes) {
        if (change.field === 'country' && change.after !== null && !(REGISTER_COUNTRIES as readonly string[]).includes(change.after)) valid = false;
        (before as Record<string, string | null>)[change.field] = change.before;
        (after as Record<string, string | null>)[change.field] = change.after;
      }
      if (!valid) {
        await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'failed', clock()));
      } else {
        try {
          const applied = await store.applyRegisterChange({ actionId: row.id, personId: payload.personId, before, after, updatedBy: row.telegramUserId, now: clock() });
          if (applied === 'not_running') {
            logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
            return;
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
          else if (state !== 'running') return;
        }
        if (outcome === 'failed') await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'failed', clock()));
      }
      await this.editCard(row, payload, outcome, undefined, note);
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
    } finally {
      this.dispatched.delete(row.id);
    }
    await this.log(row.telegramUserId, row, payload, outcome, null);
    logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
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
    // Unknown: the card must not claim either way.
    if (state === null) return 'interrupted';
    // Recovery ended it meanwhile and edited the card itself.
    if (state !== 'running') return 'not_running';
    await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'failed', clock()));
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
    for (const row of await store.duePendingExpiries(now)) {
      if (!(await store.expirePending(row.id, now))) continue;
      expired += 1;
      const payload = parsePayload(row.payload);
      if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'expired');
      await this.log(row.telegramUserId, row, payload, 'expired');
    }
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
   * Ends every action still running that was claimed at or before `cutoff`,
   * or has no claim time: its process stopped before the outcome was
   * stored. Actions whose Linear call this process has started are skipped;
   * one claimed here but not yet dispatched is interrupted like any other,
   * and its run then makes no Linear call. At startup the cutoff is now,
   * since nothing can be running yet. Returns the count.
   */
  async interruptStranded(cutoff: Date): Promise<number> {
    let count = 0;
    for (const row of await this.options.store.runningClaimedBefore(cutoff)) {
      if (this.dispatched.has(row.id)) continue;
      if (await this.interrupt(row, this.options.clock())) count += 1;
    }
    return count;
  }

  /** running -> interrupted, with the card edit and the audit row; false when the row was no longer running. */
  private async interrupt(row: PendingAction, now: Date): Promise<boolean> {
    if (!(await this.options.store.interruptPending(row.id, now))) return false;
    // A cleared payload means the run got as far as editing the card with its real outcome.
    const payload = parsePayload(row.payload);
    if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'interrupted');
    if (payload?.kind === 'linear_batch') {
      for (const step of payload.steps) await this.log(row.telegramUserId, row, payload, 'interrupted', step.action === 'create' ? null : step.identifier);
    } else {
      await this.log(row.telegramUserId, row, payload, 'interrupted');
    }
    return true;
  }

  private async ownerAllowed(row: PendingAction): Promise<boolean> {
    return (await this.role(row.telegramUserId, row.chatId, row.kind, false)) !== null;
  }

  private async quietly(event: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      logError(this.options.logger, error, event);
    }
  }

  /**
   * A card as Telegram shows it, HTML and plain, with the link rule applied:
   * no asker, so only trusted links stay clickable and no @handle pings. Only
   * the display text is filtered; the payload that runs is never changed.
   */
  private shownCard(payload: ActionPayload, state: CardState, today: string, created?: CreatedIssue, note?: CardNote, page: BatchPage | undefined = this.pageAt(payload, 0)): { html: string; plain: string; plainPiece: (piece: string) => string } {
    const links = unaskedPolicy(this.options.linkTargets);
    return {
      html: filterLinks(cardText(payload, state, created, today, note, page), links),
      plain: filterPlainLinks(truncate(cardPlain(payload, state, created, today, note, page), TELEGRAM_MAX_TEXT), links),
      plainPiece: (piece) => filterPlainLinks(piece, links),
    };
  }

  /** The link rule for a resolved card: a created meeting's own Meet link, returned by Google, stays as written. */
  private resultPolicy(payload: ActionPayload, created?: CreatedIssue): LinkPolicy {
    const policy = unaskedPolicy(this.options.linkTargets);
    if (payload.kind !== 'meeting_create' || created === undefined) return policy;
    return { ...policy, turnUrls: turnLinkSet([created.url]) };
  }

  /** A resolved card's one-line result, HTML and plain, with the link rule applied. */
  private shownResult(
    payload: ActionPayload,
    state: CardState,
    today: string,
    created?: CreatedIssue,
    note?: CardNote,
    results?: readonly IssuesItemResult[],
    targets?: readonly InviteTargetResult[],
    page: BatchPage | undefined = this.pageAt(payload, 0),
  ): { html: string; plain: string } {
    const links = this.resultPolicy(payload, created);
    return {
      html: filterLinks(cardResultText(payload, state, created, today, note, results, targets, page), links),
      plain: filterPlainLinks(truncate(cardResultPlain(payload, state, created, today, note, results, targets, page), TELEGRAM_MAX_TEXT), links),
    };
  }

  /**
   * The step numbers each page of a linear_batch card starts at. A page takes
   * as many whole steps as stay inside the Telegram limit (less CARD_MARGIN) as
   * the card is posted, as its result is shown once pressed, and in the plain
   * fallback, each measured raw and after the link rule. Dates are measured
   * with the longest label and results with the longest issue key, so the same
   * pages come out whenever they are asked for. Null when a single step does
   * not fit a page.
   */
  batchPageStarts(payload: BatchPayload): number[] | null {
    const links = this.cardLinkPolicy();
    const limit = TELEGRAM_MAX_TEXT - CARD_MARGIN;
    const widest: IssuesItemResult[] = payload.steps.map((step) => (step.action === 'create' ? { state: 'done', identifier: `${'W'.repeat(10)}-99999` } : { state: 'done' }));
    return batchPageStarts(payload.steps.length, (from, to) => {
      const page: BatchPage = { index: 0, pages: 2, from, to };
      const pending = cardText(payload, 'pending', undefined, WIDEST_DAY, undefined, page);
      const plain = cardPlain(payload, 'pending', undefined, WIDEST_DAY, undefined, page);
      const done = cardResultText(payload, 'done', undefined, WIDEST_DAY, undefined, widest, undefined, page);
      return (
        Math.max(visibleLength(pending), visibleLength(filterLinks(pending, links))) <= limit &&
        Math.max(plain.length, filterPlainLinks(plain, links).length) <= limit &&
        Math.max(visibleLength(done), visibleLength(filterLinks(done, links))) <= limit
      );
    });
  }

  /** The page of a card's steps that shows at index `index`; undefined for any other kind of card and for a card of one page. */
  private pageAt(payload: ActionPayload, index: number): BatchPage | undefined {
    if (payload.kind !== 'linear_batch') return undefined;
    const starts = this.batchPageStarts(payload);
    return starts === null || starts.length < 2 ? undefined : batchPageAt(payload.steps.length, starts, index);
  }

  private async editCard(
    row: PendingAction,
    payload: ActionPayload,
    state: CardState,
    created?: CreatedIssue,
    note?: CardNote,
    results?: readonly IssuesItemResult[],
    targets?: readonly InviteTargetResult[],
  ): Promise<void> {
    if (row.cardMessageId === null) return;
    const today = berlinDate(this.options.clock());
    if (state === 'pending') {
      try {
        const card = this.shownCard(payload, state, today, created, note);
        const shown = await editHtmlMessage(this.options.api, this.options.logger, row.chatId, row.cardMessageId, card.html, card.plain);
        await this.options.memory?.recordEdit(row.chatId, row.cardMessageId, inviteMemoryText(payload, shown));
      } catch (error) {
        logError(this.options.logger, error, 'card_edit_failed');
      }
      return;
    }
    const card = this.shownResult(payload, state, today, created, note, results, targets);
    const links = cardResultLinks(payload, state, created, results);
    const replyMarkup = links.length === 0 ? undefined : { reply_markup: resultKeyboard(links) };
    try {
      const shown = await editHtmlMessage(this.options.api, this.options.logger, row.chatId, row.cardMessageId, card.html, card.plain, replyMarkup);
      await this.options.memory?.recordEdit(row.chatId, row.cardMessageId, inviteMemoryText(payload, shown));
    } catch (error) {
      if (notModified(error)) return;
      logError(this.options.logger, error, 'card_edit_failed');
      try {
        const sentId = await sendHtmlPart(this.options.api, this.options.logger, row.chatId, card.html, replyMarkup ?? {}, card.plain);
        await this.options.memory?.recordEdit(row.chatId, sentId, inviteMemoryText(payload, card.plain));
      } catch (sendError) {
        logError(this.options.logger, sendError, 'card_result_send_failed');
      }
    }
  }

  /**
   * The outcome of a linear_batch card. A card of several pages shows its first
   * page with page buttons, and keeps every page as shown in the row, so the
   * buttons work after the run; every other card is edited as usual. True when
   * the pages are kept, so the payload with its comment and issue text is not
   * kept next to them.
   */
  private async editBatchCard(
    row: PendingAction,
    payload: ActionPayload,
    state: CardState,
    created?: CreatedIssue,
    note?: CardNote,
    results?: readonly IssuesItemResult[],
  ): Promise<boolean> {
    const starts = payload.kind === 'linear_batch' && results !== undefined && row.cardMessageId !== null ? this.batchPageStarts(payload) : null;
    if (payload.kind !== 'linear_batch' || results === undefined || starts === null || starts.length < 2) {
      await this.editCard(row, payload, state, created, note, results);
      return false;
    }
    const { store, logger, clock } = this.options;
    const today = berlinDate(clock());
    const pages = starts.map((_, index) => {
      const page = batchPageAt(payload.steps.length, starts, index);
      return { ...this.shownResult(payload, state, today, created, note, results, undefined, page), links: cardResultLinks(payload, state, created, results, page) };
    });
    let kept = false;
    try {
      await store.keepResult(row.id, { kind: 'batch_result', pages } satisfies BatchResult);
      kept = parseBatchResult((await store.getPending(row.id))?.payload) !== null;
    } catch (error) {
      logError(logger, error, 'batch_result_keep_failed');
    }
    await this.editResultPage(row, pages, 0, kept);
    return kept;
  }

  /** Shows one page of a resolved long card, with the page buttons when the pages are kept for them. */
  private async editResultPage(row: PendingAction, pages: BatchResult['pages'], index: number, buttons: boolean): Promise<void> {
    const { api, logger, memory } = this.options;
    const page = pages[index];
    if (page === undefined || row.cardMessageId === null) return;
    const keyboard = new InlineKeyboard();
    if (buttons) pageRow(keyboard, row.id, index, pages.length, page.links.length > 0);
    for (const [at, link] of page.links.entries()) {
      keyboard.url(link.label, link.url);
      if (at < page.links.length - 1) keyboard.row();
    }
    const replyMarkup = { reply_markup: keyboard };
    try {
      const shown = await editHtmlMessage(api, logger, row.chatId, row.cardMessageId, page.html, page.plain, replyMarkup);
      if (index === 0) await memory?.recordEdit(row.chatId, row.cardMessageId, shown);
    } catch (error) {
      if (notModified(error)) return;
      logError(logger, error, 'card_edit_failed');
      if (index !== 0) return;
      try {
        const sentId = await sendHtmlPart(api, logger, row.chatId, page.html, replyMarkup, page.plain);
        await memory?.recordEdit(row.chatId, sentId, page.plain);
      } catch (sendError) {
        logError(logger, sendError, 'card_result_send_failed');
      }
    }
  }

  /**
   * A press on a page button: the same asker rule as Do it, answered at once;
   * the card shows the page once any work on the card has finished. Nothing is
   * written, so an expired, cancelled or running card answers as it does to Do it.
   */
  private pagePress(row: PendingAction, page: number | undefined): PressResult {
    if (page === undefined) return { toast: toast.stale };
    if (row.state !== 'pending' && row.state !== 'done' && row.state !== 'failed' && row.state !== 'interrupted') {
      return { toast: row.state === 'expired' ? toast.expired : toast.handled };
    }
    return { after: () => this.showPage(row.id, page - 1) };
  }

  /** Edits a long card to the page at `index`, from the row as it is now: the card while it waits, its kept result pages once it has run. */
  private async showPage(id: string, index: number): Promise<void> {
    const { store, api, logger, clock } = this.options;
    const row = await store.getPending(id);
    if (row === null || row.cardMessageId === null) return;
    if (row.state === 'pending') {
      const payload = parsePayload(row.payload);
      const starts = payload?.kind === 'linear_batch' ? this.batchPageStarts(payload) : null;
      if (payload === null || payload.kind !== 'linear_batch' || starts === null || index >= starts.length) return;
      const card = this.shownCard(payload, 'pending', berlinDate(clock()), undefined, undefined, batchPageAt(payload.steps.length, starts, index));
      const keyboard = pageRow(new InlineKeyboard(), id, index, starts.length, true).text(DO_IT_BUTTON, callbackData('do', id)).text(CANCEL_BUTTON, callbackData('no', id));
      try {
        await editHtmlMessage(api, logger, row.chatId, row.cardMessageId, card.html, card.plain, { reply_markup: keyboard });
      } catch (error) {
        if (!notModified(error)) logError(logger, error, 'card_page_failed');
      }
      return;
    }
    const kept = parseBatchResult(row.payload);
    if (kept === null || index >= kept.pages.length) return;
    await this.editResultPage(row, kept.pages, index, true);
  }

  /** Shows how many steps of a long card have run. The edit carries no buttons, so none can be pressed while it runs. */
  private async showProgress(row: PendingAction, payload: BatchPayload, done: number): Promise<void> {
    if (row.cardMessageId === null) return;
    const total = payload.steps.length;
    const html = `<b>${total} Linear changes</b>\n\n${updateIssuesStatus.running(done, total)}`;
    try {
      await editHtmlMessage(this.options.api, this.options.logger, row.chatId, row.cardMessageId, html, htmlToPlain(html));
    } catch (error) {
      if (!notModified(error)) logError(this.options.logger, error, 'card_progress_failed');
    }
  }

  /** One audit row per invite target (`team:<name>` or `project:<name>`, cut to the column), each with its own outcome. */
  private async logTargets(row: PendingAction, payload: ActionPayload, targets: readonly InviteTargetResult[]): Promise<boolean> {
    let logged = true;
    for (const target of targets) {
      const identifier = `${target.target}:${target.name}`.slice(0, MAX_LOGGED_IDENTIFIER_CHARS);
      if (!(await this.log(row.telegramUserId, row, payload, target.outcome === 'failed' ? 'failed' : 'done', identifier))) logged = false;
    }
    return logged;
  }

  private async log(
    telegramUserId: number,
    row: PendingAction,
    payload: ActionPayload | null,
    outcome: ActionOutcome,
    identifier: string | null = payload ? payloadIdentifier(payload) : null,
  ): Promise<boolean> {
    try {
      await this.options.store.logAction({ at: this.options.clock(), telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome });
      return true;
    } catch (error) {
      logError(this.options.logger, error, 'action_log_failed');
      return false;
    }
  }
}
