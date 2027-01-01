import { randomUUID } from 'node:crypto';
import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import { higherRank, rankReaches, TIER_RANK, type Access, type LookupLog, type Tier } from '../access';
import { berlinDate, berlinDayStart, type Clock } from '../clock';
import { CANCEL_BUTTON, DELETE_BUTTON, EDIT_QUESTION, IDEA_LATER_BUTTON, IDEA_SEND_BUTTON, inviteCard, QUESTION_SEND_BUTTON, QUESTION_SKIP_BUTTON, SAVE_FOR_EXECS_BUTTON, SAVE_FOR_MEMBERS_BUTTON, toast, UNDO_BUTTON, withdrawCard } from '../copy';
import { editHtmlMessage, sendHtmlPart } from '../format/deliver';
import { HELD_WRITTEN, redactAddresses, withHeldTitles } from '../format/cardAddresses';
import { filterLinks, filterPlainLinks, linkAllowed, turnLinkSet, unaskedPolicy, type LinkPolicy, type TelegramTargets } from '../format/links';
import { truncate, TELEGRAM_MAX_TEXT } from '../text';
import { LinearError, refusedByLinear, type Authorize, type LinearClient, type LinearIssue } from '../linear/types';
import { OFFICER_CHANGE_KINDS, type OfficerScopes } from '../linear/officerScope';
import type { TeamAccess } from '../linear/teamAccess';
import type { KnowledgeIndex } from '../knowledge/index';
import type { Nudges } from '../nudges/service';
import { takeBackKeyboard, when } from '../nudges/words';
import { questionRole } from '../questions/roles';
import { dailyQuestions, mayAsk } from '../questions/rules';
import type { QuestionFile } from '../questions/types';
import { logError, type Logger } from '../logger';
import { applyInvitees, MeetingError, mayManage, startProblem, titleProblem, type Meetings } from '../calendar/meetings';
import type { RightsRegister } from '../accessRegister';
import { KeyedLock } from '../keyedLock';
import type { PeoplePlaceResult } from '../tools/peopleCards';
import { isPeopleAction, type CardPerson, type PeoplePayload, type PeoplePlaceStep } from '../tools/peopleSchemas';
import { inviteRight } from '../linear/peopleFacts';
import type { InviteDesk } from '../positions/inviteDesk';
import type { InviteService, InviteShare } from '../positions/inviteService';
import { BACK_FOR_MS } from '../positions/departures';
import type { LeavingDesk } from '../positions/leavingDesk';
import { leavingCopy, viewBefore, type LeavingView } from '../positions/leavingWords';
import type { LeftNote } from '../positions/leavingWords';
import { isInviteCard, type InviteCardPayload, type PersonLeftPayload } from '../tools/positionSchemas';
import { setsOwnCountry } from '../register/ownCountry';
import { PlaceRefused, runPeopleCard } from './linearPeople';
import type { KnowledgeSource } from '../notion/sync';
import { NotionError, NotionPartialWriteError, type NotionBlock, type NotionBlockNode, type NotionClient } from '../notion/types';
import { blocksToText } from '../notion/blocks';
import { changedRichText, MAX_EDIT_BLOCKS, stillThere, unchanged, withBlockText, withoutBlocks, type TextLine } from '../notion/lines';
import { containsEmail, propertyBody, textToBlocks, unshownChange } from '../notion/write';
import { MEMORY_MS, messageOrigins, type ChatMemory } from '../memory/chatMemory';
import { CLOSED_ANSWER_LINE, drawnFromChats, joinOrigins, newDecision, oneGroup, originsJudge, type BoundTo, type OriginsJudge, type PageVerdict } from '../pages/pageAccess';
import { pollTotalsOf } from './pollSnapshot';
import { storeFactSink, type FactSink } from '../memory/factSink';
import { safeUrl } from '../reminders/html';
import { REGISTER_COUNTRIES, type ActionLogEntry, type ActionOutcome, type AnswerRank, type ConversationId, type ListedCard, type LoggedStep, type PendingAction, type PendingKind, type PendingState, type RegisterFields, type SavedFactVisibility, type Store } from '../store/types';
import {
  cardText,
  cardPlain,
  cardItems,
  questionCardData,
  type QuestionCardData,
  cardResults,
  cardLines,
  cardResultText,
  cardResultPlain,
  cardResultLinks,
  executeAction,
  logChange,
  isChatAction,
  isLeftOut,
  isMeetingAction,
  isNotionAction,
  removedLines,
  shownNotionLine,
  IDEA_KINDS,
  MEETING_KINDS,
  namesSteps,
  parsePayload,
  runsWithOthers,
  payloadIdentifier,
  hasMainTask,
  mainTaskPayload,
  partPayload,
  singleIssueLink,
  stepPayload,
  stepsToRun,
  type ActionPayload,
  type BatchPayload,
  cardPerson,
  type DeletePayload,
  type CardItem,
  type CardState,
  type ChatActionPayload,
  type MeetingActionPayload,
  type MeetingNote,
  type CreatedIssue,
  type ExecutionResult,
  type CardNote,
  invitePlaces,
  inviteTargets,
  type InvitePayload,
  type InvitePlaceResult,
  type TargetResult,
  InviteTargetsFailed,
  type IssuesItemResult,
  type PersonNote,
  type NotionActionPayload,
  type NotionNote,
  type PollNote,
  type InviteLinkNote,
  type QuestionNote,
  type ReminderNote,
  routineCard,
  type RoutineCard,
  type RoutineNote,
  type RoutinePayload,
  missingNames,
} from '../tools/actions';
import { MAX_CHAT_REMINDERS, MAX_MEETING_INVITEES, MAX_MEMBER_MEETINGS_PER_DAY } from '../tools/definitions';
import { BatchPages, callbackData, notModified, pageCallbackData, pendingKeyboard, resultsWithinTier, withinTier, type BatchPage } from './batchPages';
import type { BriefFacts } from '../skills/briefRoutine';
import { saveRoutine } from '../skills/saveRoutine';
import type { Routine } from '../skills/types';
import { builtResults, cardEnd, finishKeeping, keptResults, mayHaveLanded, pressedEnd, REPLACED, replacedBy, restoredBy, storedEnd, wasReplaced, WriteStands, type CardEnd, type CardResult, type EndedRow } from './cardEnd';
import { judgeCard } from './confirmCards';
import { chatDeletion, type ChatDeletion, type ChatDeletionDeps, type DeleteAsked, type DeleteDraft, type DeletedCard } from './taskDeleteCard';
import type { ReplyMeans } from '../tools/definitions';
import { correctedCards, takesReplied, type MeantCard, type NextCard, type PostedCard } from './corrections';
import { cardInTeams, failedIds, foundNote, LinearRejection, toldOfFound, withWriteIds, writeGate, writeIdsFor, type AskerRole, type WriteGateDeps, type WriteIds } from './linearWrites';
import { batchTitles, dropCancelled, notIncludedNote, runIssues, type CancelDeps } from './updateIssues';
import { isRemoved } from '../reminders/issues';
import type { People } from '../people';

/** A read right before a write: what Notion does not give ends the card with nothing written. A block it no longer knows counts as changed. */
async function readForWrite<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (!(error instanceof NotionError)) throw error;
    throw new NotionRejection(error.status === 404 ? 'changed' : 'unread');
  }
}

/** A Notion card the press refuses before writing: the page, the field or a line is no longer what the card showed. */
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

/** A routine as the form of the app stored it; `id` is "brief" for the morning brief, and that of its skill for the routine of a skill. */
export type SavedRoutine = Pick<Routine, 'id' | 'title' | 'text' | 'days' | 'minuteOfDay' | 'quiet' | 'dueAt'>;

/** A routine card the press ends without saving, with the reason its card shows. */
class RoutineRejection extends Error {
  constructor(readonly note: RoutineNote) {
    super(`routine card rejected: ${note}`);
  }
}

/** A meeting card the press ends without a change, with the reason its card shows. */
class MeetingRejection extends Error {
  constructor(readonly note: Exclude<MeetingNote, 'not_open' | 'late'>) {
    super(`meeting card rejected: ${note}`);
  }
}

/** A question card the press sends nothing for, with the reason its card shows. */
class QuestionRejection extends Error {
  constructor(readonly note: QuestionNote) {
    super(`question card rejected: ${note}`);
  }
}

/** A reminder card the press sets nothing for; the asker is sent the reason. */
class NudgeRejection extends Error {}
/** A status round that asked nobody; the card says why. */
class NobodyAsked extends Error {
  constructor(readonly notAsked: string[]) {
    super('nobody was asked for a status');
  }
}

/** A card of an invite by link the press makes nothing for, with the reason its card shows. */
class InviteLinkRejection extends Error {
  constructor(readonly note: InviteLinkNote) {
    super(`invite card rejected: ${note}`);
  }
}

/** A card of somebody who leaves the press ended nothing for, with the reason its card shows. */
class LeftRejection extends Error {
  constructor(readonly note: LeftNote) {
    super(`leaving card rejected: ${note}`);
  }
}

/** The asker stopped being an exec after the card was pressed and before Linear was written to. */
class AccessLapsed extends Error {
  override readonly name = 'AccessLapsed';
}

/** A Linear invite card the press ends without a change: Linear refused it. */
class InviteRejection extends Error {
  constructor(
    readonly note: 'refused',
    readonly targets?: TargetResult[],
  ) {
    super(`invite card rejected: ${note}`);
  }
}

/** Changes and cancels of one meeting run one at a time, so two cards pressed together cannot both pass the revision check. */
const meetingLock = new KeyedLock();

const CHANGES_WHO_IS_IN = 'a change of Linear access is run only from a private chat, with the registers at hand';

/** A card the asker was sent, as the model is told of it. */
export interface SentCard {
  id: string;
  kind: PendingKind;
  card: string;
  /** For the code's guards only, never told. */
  payload: ActionPayload;
  state: PendingState;
  origins: BoundTo;
}

/** What a new card is bound to: all that it and the open cards it takes the place of were drawn from, at the highest of their ranks. */
const boundWith = (own: ListedCard['origins'], taken: readonly PostedCard[]): ListedCard['origins'] => ({
  rank: taken.reduce((rank, { origins }) => (rank === null || origins.rank === null ? (rank ?? origins.rank) : higherRank(rank, origins.rank)), own.rank),
  ...joinOrigins(own, ...taken.map(({ origins }) => origins)),
});

/** One asker in one chat and topic, and there in one conversation: the main chat, a thread or a separate chat. */
const conversationKey = (telegramUserId: number, placement: Placement, conversationId: ConversationId): string =>
  `${placement.chatId}:${placement.threadId ?? 0}:${conversationId ?? 'main'}:${telegramUserId}`;

/** The card the message itself points at, by changing it or replying to it; words alone only name one. */
const pointedAt = (meant: MeantCard | undefined): string | null => (meant === undefined || meant.by === 'words' ? null : meant.cardId);

/** A waiting card a new one takes the place of. One that is shut is ended all the same: nothing it is bound to is joined, and nothing it says is told. */
interface TakenCard {
  card: PostedCard;
  /** What is told instead of its words; null while it is open to its asker (`shutLine`). */
  shut: string | null;
}

/** What a listed card says of the one that took its place. */
const replacement = (row: PendingAction): Pick<LeftCard, 'replaced' | 'replacedBy'> => {
  const by = replacedBy(row);
  return wasReplaced(row) ? { replaced: true, ...(by === undefined ? {} : { replacedBy: by }) } : {};
};

/** Whether a card's kind masks addresses in its chat memory text. */
const maskedCardKind = (payload: ActionPayload): boolean => isMeetingAction(payload) || payload.kind === 'linear_invite' || payload.kind === 'invite_person' || isPeopleAction(payload);
/** What memory keeps of a card's text: addresses masked for the kinds the app shows them in full. */
const memoryCardText = (payload: ActionPayload, text: string): string => (maskedCardKind(payload) ? redactAddresses(text) : text);

/** The most of a written text the memory of a done Notion card repeats. */
const MAX_ADDED_IN_MEMORY = 300;

/** What a done Notion text card wrote or took away, in words for memory. Of an addition that landed in part, nothing is known line by line. */
function notionTextDone(payload: ActionPayload, note?: CardNote): string | null {
  switch (payload.kind) {
    case 'notion_append':
      return note === 'partial' ? null : `${HELD_WRITTEN.added}${truncate(payload.text, MAX_ADDED_IN_MEMORY)}`;
    case 'notion_remove_text':
      return `${HELD_WRITTEN.removed}${truncate(removedLines(payload.blocks.slice(0, payload.partly?.gone)), MAX_ADDED_IN_MEMORY)}`;
    case 'notion_change_text':
      return `${HELD_WRITTEN.changed}${truncate(shownNotionLine(payload.after), MAX_ADDED_IN_MEMORY)}`;
    default:
      return null;
  }
}

/**
 * What memory keeps of a finished card's line. A done Notion text card also says what it wrote or took away, which the
 * line the person sees does not: without it the next question takes a line on the page for one still to be written.
 */
const resultMemoryText = (payload: ActionPayload, state: CardState, shown: string, note?: CardNote): string => {
  const written = state === 'done' ? notionTextDone(payload, note) : null;
  return memoryCardText(payload, written === null ? shown : `${shown}\n${written}`);
};

/** The card's text as people see it, when the memory's differs in its addresses or adds the titles of a list or a Notion text. The store keeps it for a private chat only. */
const cardShownText = (payload: ActionPayload, memoryText: string, shown: string): string | null =>
  (maskedCardKind(payload) || payload.kind === 'linear_batch' || isNotionAction(payload)) && memoryText !== shown ? shown : null;

/** A change of a stopped run without an audit row: its step on a batch card, and the ids of a new issue or comment. */
interface UnloggedChange {
  step?: number;
  linearIdentifier: string | null;
  ids: WriteIds;
  /** The run holds it as made: only its row is missing. */
  made?: true;
}

/** The audit row recovery writes for one of them. */
function interruptedEntry(row: PendingAction, at: Date, { step, linearIdentifier, ids }: UnloggedChange, outcome: 'interrupted' | 'unconfirmed' | 'done'): ActionLogEntry {
  return { at, telegramUserId: row.telegramUserId, kind: row.kind, actionId: row.id, ...(step === undefined ? {} : { step }), linearIdentifier, outcome, ...ids };
}

/** Whether a card of one task for several people has its main task and still lacks somebody's part. */
const halfMade = (payload: ActionPayload): payload is BatchPayload =>
  payload.kind === 'linear_batch' && payload.main?.made !== undefined && payload.steps.some((step, index) => step.action === 'create' && step.made === undefined && !isLeftOut(payload, index));

/** action_log.linear_identifier is VarChar(32). */
const MAX_LOGGED_IDENTIFIER_CHARS = 32;

const placeIdentifier = (workspace: string, team?: string): string => `workspace:${workspace}${team === undefined ? '' : ` team:${team}`}`.slice(0, MAX_LOGGED_IDENTIFIER_CHARS);
const teamOf = (place: PeoplePlaceStep): string | undefined => (place.do === 'remove' ? place.teamName : undefined);

/** The places of a card about a person that has several, each a numbered step in the audit log; none for any other card. */
function numberedPlaces(payload: ActionPayload): { name: string; team?: string | undefined }[] {
  const places =
    payload.kind === 'linear_invite'
      ? invitePlaces(payload).map(({ workspace, teamName }) => ({ name: workspace ?? 'Linear', team: teamName ?? undefined }))
      : isPeopleAction(payload)
        ? payload.places.map((place) => ({ name: place.workspace, team: teamOf(place) }))
        : [];
  return places.length > 1 ? places : [];
}

/**
 * What a stopped card says of each place: what the run kept of it, else what the log holds. The place the run was at is
 * to be looked up in Linear, and those after it were not reached. None for a card without several places.
 */
function placesAfterStop(payload: ActionPayload, logged: readonly LoggedStep[]): InvitePlaceResult[] | undefined {
  const places = numberedPlaces(payload);
  // A row without a step is about the whole card.
  if (places.length === 0 || logged.some(({ step }) => step === null)) return undefined;
  const placed: readonly InvitePlaceResult[] = (payload.kind === 'linear_invite' || isPeopleAction(payload) ? payload.placed : undefined) ?? [];
  const known = places.map(({ name }, index): InvitePlaceResult | null => {
    const rows = logged.filter(({ step }) => step === index + 1);
    return placed[index] ?? (rows.length === 0 ? null : { target: 'place', name, outcome: rows.every(({ outcome }) => outcome === 'done') ? 'done' : 'unconfirmed' });
  });
  const at = known.findLastIndex((result) => result !== null) + 1;
  return known.map((result, index) => result ?? { target: 'place', name: places[index]!.name, ...(index <= at ? { outcome: 'unconfirmed' } : { outcome: 'failed', reason: 'not_reached' }) });
}

/** Telegram's refusal of a pin or unpin by a bot without the right to. */
function lacksPinRight(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /not enough rights|administrator rights|CHAT_ADMIN_REQUIRED/i.test(error.description);
}

/** Telegram's refusal to stop a poll that is already closed. */
function alreadyClosed(error: unknown): boolean {
  return error instanceof GrammyError && error.error_code === 400 && /poll has already been closed/i.test(error.description);
}

/** A tier that sees anything. */
export type ReaderTier = Exclude<Tier['kind'], 'none'>;
/** `fresh` asks Telegram who may see the cards; `check` takes an answer of up to CARDS_TIER_MAX_AGE_MS and never waits out a rate limit. */
export type CardLookup = 'fresh' | 'check';
/** How old the answer may be that an open page's regular check shows cards on. */
export const CARDS_TIER_MAX_AGE_MS = 30 * 1000;

/** A pending action can be confirmed for this long. */
export const PENDING_TTL_MS = 60 * 60 * 1000;
/**
 * For this long after it was posted, words alone ("no, make it Friday") can mean a card, though none of them names it. The
 * newest card is told to the model with such words, so it can be meant for as long as it waits, and this long after it ended.
 */
export const CARD_MEANT_BY_WORDS_MS = 10 * 60 * 1000;
/** How long the Mini App is told how a card ended. A page left open meanwhile learns it when it is looked at again. */
export const ENDED_CARDS_MS = 30 * 60 * 1000;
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

const CALLBACK_PATTERN = /^act:(do|dm|no|ed|un):([0-9a-f-]{36})$/;
/** The page buttons of a long card: the card's id and the page to show, counted from 1. 'act:pg:' + 36 + ':' + at most 3 digits is 47 bytes, inside Telegram's 64. */
const PAGE_CALLBACK_PATTERN = /^act:pg:([0-9a-f-]{36}):([1-9]\d{0,2})$/;

/** Do it (on a save card: leadership only), members too (save cards only), cancel, take a delete back, or show another page of a long card. */
export type PressChoice = 'do' | 'dm' | 'no' | 'ed' | 'un' | 'pg';

export { callbackData, pageCallbackData };

/** A delete card that ran, as its message words it now. The asker's name is not part of that. */
const deletedPayload = ({ targets, outcomes }: DeletedCard): DeletePayload => ({ kind: 'delete_tasks', askerName: '', tasks: [...targets], outcomes });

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
  /** Gets the invite a press made, to be sent on. It holds the code, so it is kept in memory alone. */
  shared?: (invite: InviteShare) => void;
  /** With `do` on a linear_batch card, the step numbers (counted from 1) not to run; all of them cancel the card. */
  leaveOut?: readonly number[];
}

/** The message a card answers, so the stored card belongs to its exchange. */
export interface CardQuestion {
  messageId: number;
  /** The conversation the message was written in; null for a group and the main chat. A new card corrects only cards asked for in the same one. */
  conversationId: ConversationId;
  chatTitle: string | null;
  /** The access rank of the turn's answers: exec on the exec path, officer on the officer path, else member. */
  rank: AnswerRank;
  /** The chats whose files the turn has read so far: the card's row is bound to them, as an answer's is. */
  sourceChatIds?: readonly number[];
  /** The group the answer the question quotes is bound to: the card's row is bound to it too. */
  originChatId?: number;
  /** The turn's pending stores; the card's own store joins them, so the turn ends only once the card is stored. */
  stored?: Promise<void>[];
  /** The asker's own words of the turn: they tell a correction of a waiting card from one more request. */
  words?: string;
  /** The card the message means, when it changes or replies to one, or the turn told the model that `words` mean it. */
  meant?: MeantCard;
  /** What the model says this card is, in a reply to a card of the asker. */
  replyMeans?: ReplyMeans | undefined;
  /** Gets each waiting card the posted card took the place of. */
  replaced?: ReplacedCard[];
  /** Set when no card stands because the waiting card the message changes has its main task already: its name, and who has no part yet. */
  halfMade?: HalfMade;
  /** Set when no card stands because the card the message changes or replies to was pressed meanwhile: that it runs, or how it ended. */
  pressed?: CardEnd | 'running';
}

/** A waiting card whose main task exists while some of its parts do not. */
export interface HalfMade {
  identifier: string;
  missing: string[];
}

/**
 * The card as pressed with these steps left out. Those left out at an earlier press stay left out, so pressing again
 * never brings one back, and a step already made cannot be left out.
 */
function withLeftOut(payload: BatchPayload, leaveOut: readonly number[]): BatchPayload {
  const added = leaveOut.filter((number) => {
    const step = payload.steps[number - 1]!;
    return step.action !== 'create' || step.made === undefined;
  });
  return added.length === 0 ? payload : { ...payload, leftOut: [...new Set([...(payload.leftOut ?? []), ...added])].sort((a, b) => a - b) };
}

/** A waiting card a new one took the place of, for the turn that posted the new one. */
export interface ReplacedCard {
  /** Its title and fields; a neutral line when the chats it was drawn from are not open to the asker now. */
  card: string;
  /** What it was drawn from, when its words are given: an answer that may repeat them is bound to the same. */
  origins: BoundTo;
}

/** The waiting card a message of the Mini App changes, open to its asker when the turn began. */
export interface CardUnderChange {
  cardId: string;
  /** What each of its actions is about, in order, as the asker was shown it. */
  titles: readonly string[];
  kind: PendingKind;
  /** Its title and fields. */
  card: string;
  /** What it was drawn from: the turn that read it is bound to the same. */
  origins: BoundTo;
  /** A routine card as data: what the change does not name stays as it is. */
  routine?: RoutinePayload;
  /** The message of the card. */
  messageId: number;
  /** Whom a card about somebody's Linear access or an invite is for, as it is stored. */
  person?: CardPerson;
  /** The files of a question card: its new version keeps them. */
  questionFiles?: readonly QuestionFile[];
}

/** The toast for a press, and the work that follows once the press is answered: for "Do it", with how the card ended. */
export interface PressResult {
  toast?: string;
  /**
   * `again`: the run started nothing and gave the card back, which waits for another press. `told`: the card waits too,
   * and says itself what is missing.
   */
  after?: () => Promise<CardEnd | 'again' | 'told' | void>;
  /** The press did nothing because Telegram could not be asked whether the person may press the card. */
  unproven?: true;
  /** The press did nothing because another one had taken the card. */
  taken?: true;
}

/** The cards of a conversation. */
export interface OpenCards {
  /** Those that wait or run and those that ended a short time ago; null when Telegram could not be asked who may see them. */
  cards: (OpenCard | ShutCard | LeftCard)[] | null;
  /** The cards of people who leave, apart from the others: absent when there is none. Unknown with `cards`. */
  leavings?: LeavingCard[];
  /** Changes whenever a card appears, starts or ends, also while `cards` is null; empty when none waits or runs. */
  mark: string;
}

/** The card of somebody who leaves. It stays for a day after its press, as long as it can be taken back. */
export interface LeavingCard {
  id: string;
  messageId: number;
  state: 'waiting' | 'running' | CardEnd;
  /** The card as it stands; absent for one that ended without anybody leaving. */
  view?: LeavingView;
  /** Of one that ended without anybody leaving: why. */
  line?: string;
}

/** Why a card of a leaving ended without anybody leaving. */
function leftLine(row: PendingAction, end: CardEnd): string {
  if (end === 'skipped') return leavingCopy.cancelled;
  if (end === 'expired') return leavingCopy.expired;
  if (end === 'refused') return leavingCopy.rejected.left_refused;
  const note = (row.payload as { note?: unknown } | null)?.note;
  return Object.entries(leavingCopy.rejected).find(([key]) => key === note)?.[1] ?? leavingCopy.failed;
}

/** A card that waits or runs, for the Mini App: the text its chat message shows, as data. */
export interface OpenCard {
  id: string;
  /** The id its chat message has as a row of the history. */
  messageId: number;
  kind: PendingKind;
  /** The first line of the card. */
  title: string;
  /** Every line under it, all steps of a long card included. */
  lines: string[];
  /** What was asked for and is not on a card of several Linear changes, with the reason. */
  notIncluded?: string;
  /** The card as data: one item per action, for a list of Linear changes one per step, step 1 first. */
  items: CardItem[];
  state: 'waiting' | 'running';
  /** Whether it may run together with others on one press. */
  doAll: boolean;
  /** What the form of a routine opens with, on a routine card. */
  routine?: RoutineCard;
  /** Whom a question card goes to and its files, which the page changes on the card. */
  question?: QuestionCardData;
}

/** A card that runs while the chats it was drawn from are closed to its asker: that it runs, and nothing it says. */
export interface ShutCard extends Pick<OpenCard, 'id' | 'messageId' | 'kind'> {
  state: 'running';
}

/** A card that ended, for a page that still shows it: how, and what became of each action. */
export interface LeftCard extends Pick<OpenCard, 'id' | 'messageId' | 'kind'> {
  state: CardEnd;
  /** A corrected card took its place. */
  replaced?: true;
  /** That card; absent when its row does not name it. */
  replacedBy?: string;
  /** Of a card that deleted tasks: Undo brought back all of them, or a part. */
  restored?: 'all' | 'part';
  /** One per action that was not left out; only for someone who may see an open card of this kind now and to whom the chats the card was drawn from are open, and absent when the run told none. */
  results?: CardResult[];
}

type AskPayload = Extract<ActionPayload, { kind: 'ask_people' }>;

const questionKeyboard = (id: string): InlineKeyboard => new InlineKeyboard().text(QUESTION_SEND_BUTTON, callbackData('do', id)).text(QUESTION_SKIP_BUTTON, callbackData('no', id));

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
  knowledge?: Pick<KnowledgeIndex, 'load' | 'page' | 'noteAdded'>;
  /** Our own Telegram chats: t.me links to them stay clickable on a card. */
  linkTargets?: TelegramTargets;
  /** The Linear teams of officers; absent, no officer card is proposed or run. */
  officers?: OfficerScopes;
  /** Whose boards and tasks somebody may change, asked right before every Linear write. */
  teamAccess: TeamAccess;
  /** The Telegram ids of config/people.json: their reminder state stays under that file's e-mail. */
  stateKeptFor?: readonly number[];
  /** Google Calendar meetings; absent while the calendar is off, and then no meeting card is proposed or run. */
  meetings?: Meetings;
  /** Whether the idea inbox is on; with it off, an idea card press stores nothing and answers the stale toast. */
  ideasInbox?: boolean;
  /** Whether one of these texts holds the access key of a feedback case; asked again before a routine is stored. */
  holdsKey?: (texts: readonly string[]) => Promise<boolean>;
  /** Whether the morning brief comes to this person by itself, and the hour it comes at unless they set their own. */
  brief?: BriefFacts;
  /** The names of config/people.json, for a log comment about somebody Linear knows by their address only. */
  people?: People;
  /** Who is the owner, a leader or an exec; absent, nobody's Linear access is changed. */
  register?: RightsRegister;
  /** Told of a task a card changed. Never rejects. */
  taskChanged?: (issueId: string) => Promise<void>;
  /** What a card that deletes tasks works with, shared with the app; asked only once a task is to be deleted. Absent, none is. */
  deletion?: () => Pick<ChatDeletionDeps, 'tasks' | 'lock'>;
  /** The invite desk and the share address of its links, behind the cards of invites; absent, no such card runs. */
  invites?: Pick<InviteDesk, 'make' | 'share' | 'withdraw'> & Pick<InviteService, 'shareOf'>;
  /** `LeavingDesk`, behind the card of somebody who leaves; absent, no such card runs. */
  leavings?: Pick<LeavingDesk, 'press' | 'begunBy' | 'redraw' | 'view'>;
  /** Told that a press stored a question, so that it is sent at once. */
  questionStored?: () => void;
  /** The reminders of tasks; null while reminders are off. Read at the press, as they are built later. */
  nudges?: () => Nudges | null;
  /** `QuestionSender.withdraw`, for the press on the card that deletes a question; false when the asker has no such one. */
  withdrawQuestion?: (questionId: string, askerId: number) => Promise<boolean>;
  /** `ToolRunner.statusRoundPressed`, for the press on a status round card; how many messages were sent, and who was not asked. */
  statusRound?: (askerId: number, chatId: number, round: Extract<ActionPayload, { kind: 'status_round' }>, officer: boolean) => Promise<{ asked: number; notAsked: string[] }>;
}

/** Where a card stands; a change without a card has no message. */
type CardRow = Pick<PendingAction, 'id' | 'chatId' | 'cardMessageId'>;

/** A new task as a create card holds it. */
export type NewTaskPayload = Extract<ActionPayload, { kind: 'create_issue' }>;

/** Where a person may make a task in the app. */
export interface CreateRights {
  /** The name the task and its log comment carry. */
  askerName: string;
  /** The teams the task may go to; null for every team. */
  teamIds: ReadonlySet<string> | null;
}

/**
 * How a task made without a card ended; `unchecked` when the person's teams could not be read, with nothing written.
 * `otherwise` is the id of the task an earlier send made under this id with another title or in another team.
 */
export type CreatedByPerson = 'done' | 'refused' | 'unchecked' | { otherwise: string };

/**
 * Confirmation cards. A write tool proposes an action; the asker's "Do it"
 * runs it once, "Cancel" drops it, and the minute sweep expires what nobody
 * answered. Every transition is a conditional update in the store.
 */
/** Longest a card check waits for its source message's queued writes. */
const SOURCE_WAIT_MS = 5000;
/** How long an open chat goes by the last answer whether a waiting card is still within the teams of its asker. */
const CARD_TEAMS_TTL_MS = 60 * 1000;
/** Stands for the words of a card about a team that is not open to its asker any more. */
const CLOSED_CARD_LINE = 'A card that cannot be shown to this person now';

export class ActionService {
  private readonly newId: () => string;
  /** The cards whose Edit was pressed, by the person and the message that asks for the change. Kept in memory, like `waiting`. */
  private readonly changesAsked = new Map<string, { cardId: string; at: number }>();
  /** Actions whose Linear call this process has started and not finished; recovery leaves them alone. */
  private readonly dispatched = new Set<string>();
  /** Actions still running in the store whose run ended here before anything was sent; recovery logs none of them as possibly sent. */
  private readonly unsent = new Set<string>();
  /**
   * The cards of each asker and conversation that may still be corrected. Kept in memory: after a restart the few
   * waiting cards simply stay pressable next to a new one.
   */
  private readonly waiting = new Map<string, PostedCard[]>();
  /** The runs that may still give their card back, by its id, with the card that corrected it meanwhile. */
  private readonly returnable = new Map<string, { replacedBy: string | null }>();
  /**
   * What the cards posted by this process were drawn from, by id, with the time of the post: for a page turn of a card whose
   * message has no row in the history (an officer's card in an exec group, a result sent anew as its card could not be edited).
   */
  private readonly drawnFrom = new Map<string, { origins: ListedCard['origins']; postedAt: Date }>();
  /** By card: whether its tasks were open to its asker, and when that was asked. */
  private readonly inTeams = new Map<string, { at: number; verdict: PageVerdict }>();
  private readonly saveFact: FactSink;
  private readonly pages: BatchPages;

  constructor(private readonly options: ActionServiceOptions) {
    this.newId = options.newId ?? randomUUID;
    this.saveFact = options.saveFact ?? storeFactSink(options.store);
    this.pages = new BatchPages({
      store: options.store,
      api: options.api,
      logger: options.logger,
      clock: options.clock,
      memory: options.memory,
      linkPolicy: () => this.cardLinkPolicy(),
      shownCard: (payload, today, page) => this.shownCard(payload, 'pending', today, undefined, undefined, page),
      shownResult: (payload, state, today, created, note, results, page) => this.shownResult(payload, state, today, created, note, results, undefined, page),
    });
  }

  /** Whether the person is an exec in the chat right now, asked of Telegram past the membership cache. */
  /** The link rule a posted card is shown with, so a size check can measure the card as Telegram receives it. */
  cardLinkPolicy(): LinkPolicy {
    return unaskedPolicy(this.options.linkTargets);
  }

  async execNow(telegramUserId: number, chatId: number): Promise<boolean> {
    return (await this.options.access.execIn(telegramUserId, chatId, { fresh: true })) !== null;
  }

  /** Where this person may make a task themselves, read now: in the teams `TeamAccess` gives them, whatever their rank. Null for somebody without access or without a name in Linear. */
  async createRights(telegramUserId: number): Promise<CreateRights | null> {
    const { access, teamAccess } = this.options;
    const tier = await access.provenTier(telegramUserId, { fresh: true });
    if (tier === null || tier.kind === 'none') return null;
    const teamIds = await teamAccess.teamsOf(telegramUserId, { fresh: true });
    const askerName = tier.kind === 'exec' ? tier.person.name : await teamAccess.nameOf(telegramUserId);
    return askerName === null ? null : { askerName, teamIds };
  }

  /**
   * A task the person makes in the app themselves, in a team of theirs whatever their rank. It is written as the press
   * on a create card of their private chat writes it: the same gate right before every send, which reads their access and
   * their teams again, and an audit row. A repeat under the same `writeId` makes no second task: `ids` are what the task
   * may be found under when an earlier send made it, and a task found there is judged by `same`, whether it holds what
   * this send asks for. Rejects with the LinearError of a write that failed.
   */
  async createByPerson(telegramUserId: number, payload: NewTaskPayload & { writeId: string }, ids: readonly string[], same: (earlier: LinearIssue) => boolean): Promise<CreatedByPerson> {
    const lookups: LookupLog = { failed: false };
    /** Everybody with access: which teams are theirs is asked by the gate, whatever the rank. */
    const role = async (): Promise<AskerRole | null> => {
      lookups.failed = false;
      const tier = await this.options.access.watched(lookups).provenTier(telegramUserId, { fresh: true });
      return tier === null || tier.kind === 'none' ? null : tier.kind === 'exec' ? 'exec' : 'member';
    };
    const runRole = await role();
    if (runRole === null) return 'refused';
    const row = { id: payload.writeId, telegramUserId, chatId: telegramUserId, cardMessageId: null, kind: 'create_issue' as const };
    const authorize = writeGate({ ...this.gateDeps(row, lookups), role }, row, payload, runRole);
    for (const id of ids) {
      const earlier = await this.options.linear.getIssue(id);
      if (earlier === null || isRemoved(earlier)) continue;
      // One that is not open to them is not told of.
      if (!(await this.options.teamAccess.maySee(telegramUserId, telegramUserId, earlier))) return 'refused';
      return same(earlier) ? 'done' : { otherwise: id };
    }
    try {
      const result = await executeAction(this.options.linear, payload, authorize, this.options.people);
      // Refused under an id Linear holds: an earlier send made the task, and that send has its row.
      if (result.found !== 'refused') await this.logCreate(telegramUserId, 'done', result.identifier);
      return 'done';
    } catch (error) {
      if (error instanceof LinearRejection) return error.note === 'unchecked' ? 'unchecked' : 'refused';
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') return 'refused';
      if (error instanceof LinearError && error.mayHaveWritten) await this.logCreate(telegramUserId, 'unconfirmed', null);
      throw error;
    }
  }

  /** The audit row of a task made without a card. */
  private async logCreate(telegramUserId: number, outcome: ActionOutcome, identifier: string | null): Promise<void> {
    const { store, clock, logger } = this.options;
    try {
      await store.logAction({ at: clock(), telegramUserId, kind: 'create_issue', linearIdentifier: identifier, outcome });
    } catch (error) {
      logError(logger, error, 'action_log_failed');
    }
  }

  /**
   * How the person may act on a card of this kind in this chat: as an exec,
   * as a member on a meeting card (calendar on), an idea card or, with a linked
   * Linear account, a Linear change, as an officer when the card is a Linear
   * change, or not at all (null). Which teams a change may touch is `writeGate`'s. The one rule for
   * proposing, pressing and running a card. `lookups` then says whether a lookup of this answer failed. `own`: the card,
   * when they asked for it; a member whose link ended since is still answered then, by the gate with the reason.
   */
  private async role(telegramUserId: number, chatId: number, kind: PendingKind, fresh: boolean, lookups: LookupLog = { failed: false }, own?: CardRow): Promise<AskerRole | null> {
    const { officers } = this.options;
    lookups.failed = false;
    const access = this.options.access.watched(lookups);
    // A question is asked and sent in the private chat alone.
    const question = kind === 'ask_people' || kind === 'withdraw_question' || kind === 'remind_task';
    // A question is asked, and a task deleted, in the private chat alone.
    if ((question || kind === 'delete_tasks') && chatId <= 0) return null;
    if ((await access.execIn(telegramUserId, chatId, { fresh })) !== null) return 'exec';
    if (question) return (await access.officerIn(telegramUserId, chatId, { fresh })) ? 'officer' : null;
    if (MEETING_KINDS.includes(kind)) return (await this.meetingMember(access, telegramUserId, chatId, fresh)) ? 'member' : null;
    if (IDEA_KINDS.includes(kind)) return (await this.memberHere(access, telegramUserId, chatId, fresh)) ? 'member' : null;
    // An officer asks their own teams for a status, which changes nothing in Linear.
    if (officers === undefined || !(OFFICER_CHANGE_KINDS.includes(kind) || kind === 'status_round')) return null;
    if (await access.officerIn(telegramUserId, chatId, { fresh })) return 'officer';
    if (kind === 'status_round') return null;
    const may = (await this.isLinked(officers, telegramUserId, lookups)) || (!lookups.failed && own !== undefined && (await this.askedBelowExec(own)));
    return may && (await this.memberHere(access, telegramUserId, chatId, fresh)) ? 'member' : null;
  }

  /** Whether this card was asked for by somebody who was no exec then, and so was linked. */
  private async askedBelowExec({ id, chatId, cardMessageId }: CardRow): Promise<boolean> {
    const rank = cardMessageId === null ? undefined : (await this.originsOf(id, chatId, cardMessageId))?.rank;
    return rank === 'member' || rank === 'officer';
  }

  /** Whether the register links this person to a Linear account; a failed read says no and is noted in `lookups`. */
  private async isLinked(officers: OfficerScopes, telegramUserId: number, lookups: LookupLog): Promise<boolean> {
    try {
      return await officers.linked(telegramUserId);
    } catch (error) {
      logError(this.options.logger, error, 'member_link_check_failed');
      lookups.failed = true;
      return false;
    }
  }

  /** What `role` answers in a private chat for a person of this proven tier, without a lookup at Telegram; a member whose link ended is told nothing more of a card here. */
  private async privateRole(userId: number, tier: ReaderTier, kind: PendingKind): Promise<AskerRole | null> {
    if (tier === 'exec') return 'exec';
    if (MEETING_KINDS.includes(kind)) return this.options.meetings === undefined ? null : 'member';
    if (IDEA_KINDS.includes(kind)) return 'member';
    if (kind === 'ask_people' || kind === 'withdraw_question' || kind === 'remind_task') return tier === 'officer' ? 'officer' : null;
    const { officers } = this.options;
    if (officers === undefined || !OFFICER_CHANGE_KINDS.includes(kind)) return null;
    return tier === 'officer' || (await this.isLinked(officers, userId, { failed: false })) ? tier : null;
  }

  /**
   * Whether a person who is not an exec may act on a meeting card in this chat: the calendar is on, they hold a tier of
   * Rais here (member, or officer in an exec group), and in a group they are in it right now.
   */
  private async meetingMember(access: Access, telegramUserId: number, chatId: number, fresh: boolean): Promise<boolean> {
    if (this.options.meetings === undefined) return false;
    return this.memberHere(access, telegramUserId, chatId, fresh);
  }

  /**
   * How a press on a card whose row is gone is answered: an exec, or an officer or a meeting member as `role` grants them
   * here, gets the stale toast; a tier that may press only idea cards learns nothing of the row.
   */
  private async goneRowRole(telegramUserId: number, chatId: number): Promise<AskerRole | null> {
    return (await this.role(telegramUserId, chatId, 'set_state', true)) ?? this.role(telegramUserId, chatId, 'meeting_create', true);
  }

  /** Whether the person holds any tier of Rais here, and in a group is in it right now. */
  private async memberHere(access: Access, telegramUserId: number, chatId: number, fresh: boolean): Promise<boolean> {
    const tier = await access.tier(telegramUserId, { fresh, ...(chatId < 0 ? { chatId } : {}) });
    if (tier.kind === 'none') return false;
    return chatId > 0 || (await access.inGroup(telegramUserId, chatId, { fresh }));
  }

  /**
   * Stores the action and posts its card. False when the asker is no longer
   * allowed or the card could not be posted; nothing is kept then. False too,
   * with `question.pressed` set, when the card the question changes, or replies
   * to and corrects, was pressed meanwhile: a new one could run the same once
   * more. The card is also stored
   * in the asker's short-term window, under the question it answers.
   */
  async propose(proposed: ActionPayload, telegramUserId: number, placement: Placement, question?: CardQuestion, onPage?: { posted: (id: string, stored: Promise<void>) => void }): Promise<boolean> {
    const { store, api, clock, logger } = this.options;
    const payload = withWriteIds(proposed);
    const role = await this.role(telegramUserId, placement.chatId, payload.kind, false);
    if (role === null) return false;
    const now = clock();
    const id = this.newId();
    const own: ListedCard['origins'] = {
      rank: role === 'exec' ? 'exec' : (question?.rank ?? null),
      ...(question?.originChatId === undefined ? {} : { originChatId: question.originChatId }),
      ...(question?.sourceChatIds === undefined || question.sourceChatIds.length === 0 ? {} : { sourceChatIds: question.sourceChatIds }),
    };
    // Decided before anything of the card is kept: its row is bound to all that the cards it takes the place of are bound to.
    const next: NextCard = { payload, titles: this.shownTitles(payload), means: question?.replyMeans };
    let changed: PostedCard | null = null;
    const meant = question?.meant;
    if (question !== undefined && meant !== undefined && meant.by !== 'words' && meant.cardId !== null) {
      const meantNow = await this.cardChangedNow(meant.cardId, conversationKey(telegramUserId, placement, question.conversationId), question.messageId);
      if ('pressed' in meantNow) {
        // A new card for a change is that card's next version. A reply may be a request of its own, which still gets its card.
        const again = meant.by === 'change' || (next.means !== 'own_request' && takesReplied(next, meant.payload, question.words ?? ''));
        if (again) return this.heldBack(question, meantNow.pressed);
      } else changed = meantNow.waiting;
    }
    const corrected = question === undefined ? [] : await this.cardsToReplace(next, own, telegramUserId, placement, question, changed);
    if (question !== undefined) {
      // A card with its main task made is not replaced, and no second main task is offered: Try again makes the rest.
      const asked = meant?.by === 'change' && changed !== null ? [changed] : [];
      const half = await this.halfMadeOf([...asked, ...corrected.map(({ card }) => card)]);
      if (half !== null) {
        this.options.logger.info({ event: 'action_held_back', changed: 'half_made' }, 'no new card, the changed one is half made');
        question.halfMade = half;
        return false;
      }
    }
    const origins = boundWith(own, corrected.flatMap(({ card, shut }) => (shut === null ? [card] : [])));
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
    const starts = payload.kind === 'linear_batch' ? this.pages.startsOf(payload) : null;
    const keyboard =
      payload.kind === 'save_fact'
        ? new InlineKeyboard()
            .text(SAVE_FOR_EXECS_BUTTON, callbackData('do', id))
            .text(SAVE_FOR_MEMBERS_BUTTON, callbackData('dm', id))
            .row()
            .text(CANCEL_BUTTON, callbackData('no', id))
        : payload.kind === 'send_idea'
          ? new InlineKeyboard().text(IDEA_SEND_BUTTON, callbackData('do', id)).text(IDEA_LATER_BUTTON, callbackData('no', id))
          : payload.kind === 'ask_people'
          ? questionKeyboard(id)
          : payload.kind === 'withdraw_question'
          ? new InlineKeyboard().text(withdrawCard.yes, callbackData('do', id)).text(withdrawCard.no, callbackData('no', id))
          : payload.kind === 'delete_tasks'
          ? new InlineKeyboard().text(DELETE_BUTTON, callbackData('do', id)).text(CANCEL_BUTTON, callbackData('no', id))
          : isInviteCard(payload)
          ? pendingKeyboard(id, payload, 0, 1)
          : pendingKeyboard(id, payload, 0, starts?.length ?? 1);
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
      this.drawnFrom.set(id, { origins, postedAt: now });
      let kept = Promise.resolve();
      // A card made on a page answers no message, so its row in the history names itself.
      if ((question || onPage) && this.options.memory) {
        // Not awaited here: the turn awaits it before it ends, and the memory's per-message order keeps a later card
        // edit behind this insert. It never rejects.
        const memoryText = memoryCardText(payload, shown);
        const shownText = cardShownText(payload, memoryText, shown);
        const recorded = this.options.memory.recordAnswer({
          chatId: placement.chatId,
          // A card is a Telegram message, so its row is in the main chat whatever conversation asked for it.
          conversationId: null,
          threadId: placement.threadId ?? null,
          messageId,
          chatTitle: question?.chatTitle ?? null,
          text: memoryText,
          ...(shownText === null ? {} : { shownText }),
          replyTo: question?.messageId ?? null,
          askerId: telegramUserId,
          tier: role === 'exec' ? 'exec' : 'member',
          ...origins,
          rank: origins.rank ?? question?.rank ?? 'exec',
          card: true,
        });
        kept = recorded;
        question?.stored?.push(recorded);
      }
      onPage?.posted(id, kept);
      logger.info({ event: 'action_proposed', kind: payload.kind }, 'action proposed');
      if (question) {
        const pressed = await this.replaceCorrected({ id, messageId, payload, questionId: question.messageId, postedAt: now, origins }, corrected, telegramUserId, placement, question);
        if (pressed !== null) return this.heldBack(question, pressed);
      }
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
   * A card the asker was sent in this conversation, as its title and fields, with what became of it: with `messageId`
   * their card in that message, however long ago it ended, else the newest one, when it waits, runs or ended less than
   * CARD_MEANT_BY_WORDS_MS ago; null without one. The words of a card drawn from chats, or about teams, not proven open to the asker now
   * are a neutral line; whoever is told the words of an open one is told its `origins`, to which what is made of them is bound.
   */
  async sentCard(telegramUserId: number, placement: Placement, conversationId: ConversationId, messageId?: number): Promise<SentCard | null> {
    const cards = this.waiting.get(conversationKey(telegramUserId, placement, conversationId)) ?? [];
    const known = messageId === undefined ? cards.at(-1) : cards.find((card) => card.messageId === messageId);
    // A reply names its card by the message, so that one is found by its stored row too, after a restart.
    const byMessage = known === undefined && messageId !== undefined;
    const row = byMessage ? await this.options.store.getPendingByCardMessage(placement.chatId, messageId) : known === undefined ? null : await this.options.store.getPending(known.id);
    if (row === null || row.telegramUserId !== telegramUserId) return null;
    const payload = known?.payload ?? parsePayload(row.payload);
    if (payload === null) return null;
    const origins = known?.origins ?? (await this.originsOf(row.id, row.chatId, messageId!));
    const now = this.options.clock();
    // A card past its hour is expired, also before the sweep has ended it.
    const state = row.state === 'pending' && row.expiresAt <= now ? 'expired' : row.state;
    const endedAt = state === 'pending' || state === 'running' ? null : state === 'expired' ? row.expiresAt : (row.resolvedAt ?? row.expiresAt);
    if (messageId === undefined && endedAt !== null && now.getTime() - endedAt.getTime() >= CARD_MEANT_BY_WORDS_MS) return null;
    const shut = await this.shutLine({ id: row.id, payload, origins }, telegramUserId, placement, this.judgeFor(telegramUserId));
    return { id: row.id, kind: row.kind, card: shut ?? this.shownWords(payload), payload, state, origins: shut === null ? joinOrigins(origins ?? {}) : {} };
  }

  /** Whether the message of this chat is a card Rais posted, for anyone, by the rows kept of it. */
  async isCard(chatId: number, messageId: number): Promise<boolean> {
    const { store } = this.options;
    return (await store.getPendingByCardMessage(chatId, messageId)) !== null || (await store.getChatMessage(chatId, null, messageId))?.card === true;
  }

  /** What the newest card of this conversation that still waits for the asker's press is about; null when none waits. */
  async openCardKind(telegramUserId: number, placement: Placement, conversationId: ConversationId): Promise<PendingKind | null> {
    const oldest = this.options.clock().getTime() - PENDING_TTL_MS;
    const cards = this.waiting.get(conversationKey(telegramUserId, placement, conversationId)) ?? [];
    for (const card of cards.filter(({ postedAt }) => postedAt.getTime() > oldest).reverse()) {
      const row = await this.options.store.getPending(card.id);
      if (row?.state === 'pending') return row.kind;
    }
    return null;
  }

  /** The person's own card of this id, or the one that took its place, followed to the end. */
  private async newestVersion(telegramUserId: number, cardId: string): Promise<PendingAction | null> {
    const { store } = this.options;
    let row = await store.getPending(cardId);
    const seen = new Set([cardId]);
    while (row !== null && row.telegramUserId === telegramUserId && wasReplaced(row)) {
      const next = replacedBy(row);
      if (next === undefined || seen.has(next)) return null;
      seen.add(next);
      row = await store.getPending(next);
    }
    return row?.telegramUserId === telegramUserId ? row : null;
  }

  /**
   * The card a message of the Mini App changes, read when its turn begins: the asker's own waiting card of the private
   * chat, or the one that took its place, followed to the end. Null for any other id, and for a card that is not open to
   * the asker now by the rule of `openCards`: the message is then an ordinary question.
   */
  async cardUnderChange(telegramUserId: number, cardId: string): Promise<CardUnderChange | null> {
    const { access, clock } = this.options;
    const row = await this.newestVersion(telegramUserId, cardId);
    if (row === null || row.chatId !== telegramUserId || row.cardMessageId === null) return null;
    if (row.state !== 'pending' || row.expiresAt <= clock()) return null;
    const payload = parsePayload(row.payload);
    const proven = await access.provenTier(telegramUserId, { fresh: true });
    if (payload === null || proven === null || proven.kind === 'none') return null;
    const role = await this.privateRole(telegramUserId, proven.kind, row.kind);
    if (role === null || !withinTier(payload, role === 'exec')) return null;
    const origins = await this.originsOf(row.id, row.chatId, row.cardMessageId);
    if (origins === undefined || !rankReaches(proven.kind, origins.rank ?? 'member') || (await this.judgeFor(telegramUserId)(origins)) !== 'open') return null;
    if ((await this.teamsVerdict(row, payload, true)) !== 'open') return null;
    return {
      cardId: row.id,
      titles: this.shownTitles(payload),
      kind: row.kind,
      card: this.shownWords(payload),
      origins: joinOrigins(origins),
      ...(payload.kind === 'save_routine' ? { routine: payload } : {}),
      messageId: row.cardMessageId,
      ...(isPeopleAction(payload) || payload.kind === 'linear_invite' ? { person: cardPerson(payload) } : {}),
      ...(payload.kind === 'ask_people' ? { questionFiles: payload.files } : {}),
    };
  }

  /** What a card is bound to, by its row in the history, or as it was posted when it has none; undefined when neither is known. */
  private async originsOf(id: string, chatId: number, messageId: number): Promise<ListedCard['origins'] | undefined> {
    const stored = await this.options.store.getChatMessage(chatId, null, messageId);
    return stored === null ? this.drawnFrom.get(id)?.origins : messageOrigins(stored);
  }

  /** Judges cards for one person on one decision, made only once a card was drawn from other chats. Without a memory, which holds the source checks, none of those is open. */
  private judgeFor(telegramUserId: number): OriginsJudge {
    const { access, memory } = this.options;
    if (memory === undefined) return (origins) => Promise.resolve(drawnFromChats(origins) ? 'closed' : 'open');
    return originsJudge(() => newDecision({ access, memory }), telegramUserId);
  }

  /** A card's title and fields as the asker was shown them, with no address a group or the memory may not hold; a neutral line for a card `judge` does not open. */
  private async cardWords({ payload, origins }: PostedCard, judge: OriginsJudge): Promise<string> {
    return (await judge(origins)) === 'open' ? this.shownWords(payload) : CLOSED_ANSWER_LINE;
  }

  /**
   * Whether a waiting card may say again what it says, by the Linear teams of whoever asked for it as they are now; a
   * read that fails leaves it unknown. An open chat asks every few seconds, so without `fresh` an answer holds for a minute.
   */
  private async teamsVerdict(row: Pick<PendingAction, 'id' | 'telegramUserId' | 'chatId'>, payload: ActionPayload, fresh = false): Promise<PageVerdict> {
    const now = this.options.clock().getTime();
    const known = this.inTeams.get(row.id);
    if (!fresh && known !== undefined && now - known.at < CARD_TEAMS_TTL_MS) return known.verdict;
    try {
      const verdict = (await cardInTeams(this.options, row, payload, { fresh: true })) ? 'open' : 'closed';
      for (const [id, { at }] of this.inTeams) if (now - at >= CARD_TEAMS_TTL_MS) this.inTeams.delete(id);
      this.inTeams.set(row.id, { at: now, verdict });
      return verdict;
    } catch (error) {
      logError(this.options.logger, error, 'card_teams_failed');
      return 'unknown';
    }
  }

  /** What the model is told instead of the words of an earlier card that is not proven open to its asker now; null for an open one. */
  private async shutLine(card: Pick<PostedCard, 'id' | 'payload'> & { origins: ListedCard['origins'] | undefined }, telegramUserId: number, { chatId }: Placement, judge: OriginsJudge): Promise<string | null> {
    if (card.origins === undefined || (await judge(card.origins)) !== 'open') return CLOSED_ANSWER_LINE;
    return (await this.teamsVerdict({ id: card.id, telegramUserId, chatId }, card.payload, true)) === 'open' ? null : CLOSED_CARD_LINE;
  }

  private shownWords(payload: ActionPayload): string {
    const { plain } = this.shownCard(payload, 'pending', berlinDate(this.options.clock()));
    return memoryCardText(payload, plain);
  }

  /** No card stands: the one the message changes or replies to was pressed meanwhile. */
  private heldBack(question: CardQuestion, pressed: CardEnd | 'running'): false {
    this.options.logger.info({ event: 'action_held_back', changed: pressed }, 'no new card, the changed one was pressed');
    question.pressed = pressed;
    return false;
  }

  /**
   * The card a question of the conversation `key` changes or replies to, as it stands now: waiting, or pressed. A card that took its place
   * meanwhile is followed, since a press on that one ran the same, but for one of this very question, whose further cards
   * are requests beside it. `waiting` is null when none of them was pressed and the card itself waits no more.
   */
  private async cardChangedNow(cardId: string, key: string, questionId: number): Promise<{ waiting: PostedCard | null } | { pressed: CardEnd | 'running' }> {
    const { store } = this.options;
    const seen = new Set([cardId, ...(this.waiting.get(key) ?? []).flatMap((card) => (card.questionId === questionId ? [card.id] : []))]);
    let row = await store.getPending(cardId);
    for (let next = row && replacedBy(row); next; next = row && replacedBy(row)) {
      if (seen.has(next)) return { waiting: null };
      seen.add(next);
      row = await store.getPending(next);
    }
    if (row === null) return { waiting: null };
    const pressed = pressedEnd(row);
    if (pressed !== null) return { pressed };
    const payload = row.id === cardId && row.state === 'pending' ? parsePayload(row.payload) : null;
    if (payload === null || row.cardMessageId === null) return { waiting: null };
    const origins = await this.originsOf(cardId, row.chatId, row.cardMessageId);
    return { waiting: origins === undefined ? null : { id: cardId, messageId: row.cardMessageId, payload, questionId: null, postedAt: row.createdAt, origins } };
  }

  /**
   * The asker's waiting cards that `next`, not posted yet, takes the place of (`correctedCards`): the card the question
   * changes or replies to (`changed`), wherever and by whichever process it was posted, then those asked for in this conversation. Each is
   * judged by the rule of `openCards` now. An open one bound to another group than the new card stays, since a row names one
   * group. Never throws: without an answer of the store no card is replaced.
   */
  private async cardsToReplace(next: NextCard, own: ListedCard['origins'], telegramUserId: number, placement: Placement, question: CardQuestion, changed: PostedCard | null): Promise<TakenCard[]> {
    const { store, clock, logger } = this.options;
    const { meant } = question;
    const oldest = clock().getTime() - PENDING_TTL_MS;
    const cards = (this.waiting.get(conversationKey(telegramUserId, placement, question.conversationId)) ?? []).filter((card) => card.id !== pointedAt(meant) && card.postedAt.getTime() > oldest);
    try {
      const waiting = changed === null ? [] : [changed];
      for (const card of cards) {
        const state = (await store.getPending(card.id))?.state;
        if (state === 'pending' || (state === 'running' && this.returnable.has(card.id))) waiting.push(card);
      }
      const judge = this.judgeFor(telegramUserId);
      const taken: TakenCard[] = [];
      let bound = own;
      for (const card of correctedCards(waiting, next, question.messageId, question.words ?? '', new Date(clock().getTime() - CARD_MEANT_BY_WORDS_MS), meant)) {
        const shut = await this.shutLine(card, telegramUserId, placement, judge);
        if (shut === null) {
          if (!oneGroup(bound, card.origins)) continue;
          bound = boundWith(bound, [card]);
        }
        taken.push({ card, shut });
      }
      return taken;
    } catch (error) {
      logError(logger, error, 'card_replace_failed');
      return [];
    }
  }

  /** The first of these cards that still waits, or runs, with its main task made; its row holds that, not the card as posted. */
  private async halfMadeOf(cards: readonly PostedCard[]): Promise<HalfMade | null> {
    const { store, clock } = this.options;
    for (const { id } of cards) {
      const row = await store.getPending(id);
      if (row === null || !(row.state === 'running' || (row.state === 'pending' && row.expiresAt > clock()))) continue;
      const payload = parsePayload(row.payload);
      // A first run holds its main task too, and may yet make every part.
      if (payload?.kind === 'linear_batch' && payload.main?.tried === true && payload.main.made !== undefined) return { identifier: payload.main.made.identifier, missing: missingNames(payload) };
    }
    return null;
  }

  /**
   * Ends the `corrected` cards, which the card just posted takes the place of, so a press on one is refused from here on.
   * One that was pressed or replaced since they were chosen stays as it is; when it is the card the message changes or
   * replies to and it was pressed, the new card is taken back and how that press stands is returned. Never throws: the new card is posted
   * either way.
   */
  private async replaceCorrected(posted: PostedCard, corrected: readonly TakenCard[], telegramUserId: number, placement: Placement, question: CardQuestion): Promise<CardEnd | 'running' | null> {
    const { store, clock, logger } = this.options;
    const now = clock().getTime();
    for (const [key, cards] of this.waiting) {
      // Kept past its hour for `sentCard`; whoever looks for waiting cards leaves those out.
      const live = cards.filter((card) => card.postedAt.getTime() > now - PENDING_TTL_MS - CARD_MEANT_BY_WORDS_MS);
      if (live.length === 0) this.waiting.delete(key);
      else this.waiting.set(key, live);
    }
    const key = conversationKey(telegramUserId, placement, question.conversationId);
    this.waiting.set(key, [...(this.waiting.get(key) ?? []), posted]);
    try {
      for (const { card, shut } of corrected) {
        const row = await store.getPending(card.id);
        if (row === null) continue;
        // A request of its own that writes all of the pointed card stays when that one was pressed, like beside any other.
        const pointed = card.id === pointedAt(question.meant) && question.replyMeans !== 'own_request';
        // Noted before the cancel: a card that is given back after it is ended by its run.
        const run = pointed ? undefined : this.returnable.get(card.id);
        if (run !== undefined) run.replacedBy = posted.id;
        if (!(await store.cancelPending(card.id, clock(), { end: REPLACED, by: posted.id }))) {
          const now = pointed ? await this.cardChangedNow(card.id, key, question.messageId) : null;
          if (now !== null && 'pressed' in now && (await this.takeBack(posted, question))) return now.pressed;
          continue;
        }
        this.forgetWaiting(card.id);
        question.replaced?.push({ card: shut ?? this.shownWords(card.payload), origins: shut === null ? joinOrigins(card.origins) : {} });
        await this.afterwards(question, this.closeReplaced(row, card.payload, posted.id));
      }
    } catch (error) {
      logError(logger, error, 'card_replace_failed');
    }
    return null;
  }

  /** Cancels a card just posted. False when it was pressed already. */
  private async takeBack({ id, payload }: PostedCard, question: CardQuestion): Promise<boolean> {
    const { store, clock } = this.options;
    if (!(await store.cancelPending(id, clock(), { end: cardEnd({ state: 'cancelled' }) }))) return false;
    this.forgetWaiting(id);
    const row = await store.getPending(id);
    if (row !== null) await this.afterwards(question, this.closeCancelled(row, payload));
    return true;
  }

  private forgetWaiting(id: string): void {
    for (const [key, cards] of this.waiting) this.waiting.set(key, cards.filter((card) => card.id !== id));
  }

  /** Work on a card that ended: the turn waits for it at its end, a call without a turn now. */
  private async afterwards({ stored }: CardQuestion, work: Promise<void>): Promise<void> {
    if (stored) stored.push(work);
    else await work;
  }

  /** Shows and logs the end of a card that was cancelled. */
  private async closeCancelled(row: PendingAction, payload: ActionPayload): Promise<void> {
    await this.editCard(row, payload, 'cancelled');
    await this.log(row.telegramUserId, row, payload, 'cancelled');
  }

  /** Shows and logs the end of a cancelled card that the card `by` corrects. */
  private async closeReplaced(row: PendingAction, payload: ActionPayload, by: string): Promise<void> {
    this.options.logger.info({ event: 'action_replaced', id: row.id, by, kind: payload.kind }, 'card replaced by a corrected one');
    await this.editCard(row, payload, 'replaced');
    await this.log(row.telegramUserId, row, payload, 'cancelled');
  }

  /**
   * The cards of the person's private chat that wait or run and were asked for in this conversation, oldest first. What a
   * card says is shown on an answer of Telegram asked for as `lookup` says, by the rank its row is stored with and the rule
   * its press is judged by. `reader` is the tier the caller has read. Cards that ended within ENDED_CARDS_MS come with
   * how they ended, for which the tier the caller has read is enough. What became of their actions is told by the same
   * answer of Telegram and the same rule as an open card. Without an open card and without results nothing is asked.
   * What a card says is told, besides, only while `judge` opens the chats it was drawn from, as the row of the card in the
   * history is: when they are closed a waiting card is left out and any other is told by its state, and a lookup that failed
   * leaves the open cards unknown.
   */
  async openCards(telegramUserId: number, conversationId: ConversationId, reader: ReaderTier, lookup: CardLookup, judge: OriginsJudge): Promise<OpenCards> {
    const { store, access, clock } = this.options;
    const now = clock();
    const endedSince = new Date(now.getTime() - ENDED_CARDS_MS);
    const leftSince = new Date(now.getTime() - BACK_FOR_MS);
    const listFor = (tier: ReaderTier): Promise<ListedCard[]> =>
      store.openCards(telegramUserId, conversationId, endedSince, { includeExecRows: tier === 'exec', includeOfficerRows: TIER_RANK[tier] >= TIER_RANK.officer }, leftSince);
    const others = (list: ListedCard[]): ListedCard[] => list.filter(({ kind }) => kind !== 'person_left');
    let asked: ReturnType<Access['provenTier']> | undefined;
    const prove = (): ReturnType<Access['provenTier']> =>
      (asked ??= access.provenTier(telegramUserId, lookup === 'fresh' ? { fresh: true } : { retry: false, maxAgeMs: CARDS_TIER_MAX_AGE_MS }));
    const listed = await listFor(reader);
    const cards = await this.decked(others(listed), async (tier) => others(await listFor(tier)), prove, reader, judge, now);
    const leaving = listed.filter(({ kind }) => kind === 'person_left');
    if (leaving.length === 0) return cards;
    const left = await this.leavingCards(leaving, prove, judge, now);
    const mark = [cards.mark, ...leaving.filter(({ state }) => state === 'pending' || state === 'running').map(({ id, state }) => `${id}:${state}`)].filter((part) => part !== '').join(',');
    if (cards.cards === null || left === null) return { cards: null, mark };
    return { cards: cards.cards, mark, ...(left.length === 0 ? {} : { leavings: left }) };
  }

  /** The cards of leavings, each as it stands now; null when nobody could be asked who may see them. */
  private async leavingCards(rows: readonly ListedCard[], prove: () => ReturnType<Access['provenTier']>, judge: OriginsJudge, now: Date): Promise<LeavingCard[] | null> {
    const proven = await prove();
    if (proven === null) return null;
    if (proven.kind === 'none' || (await this.privateRole(rows[0]!.telegramUserId, proven.kind, 'person_left')) === null) return [];
    const cards: LeavingCard[] = [];
    for (const row of rows) {
      if (row.cardMessageId === null || wasReplaced(row)) continue;
      const verdict = await judge(row.origins);
      if (verdict === 'unknown') return null;
      if (verdict === 'closed') continue;
      cards.push(await this.leftCard({ ...row, cardMessageId: row.cardMessageId }, now));
    }
    return cards;
  }

  /** One card of a leaving as it stands now. */
  private async leftCard(row: PendingAction & { cardMessageId: number }, now: Date): Promise<LeavingCard> {
    const base = { id: row.id, messageId: row.cardMessageId };
    const end = row.state === 'pending' && row.expiresAt <= now ? 'expired' : storedEnd(row);
    if (end === null) {
      const payload = parsePayload(row.payload);
      const view = payload?.kind === 'person_left' ? viewBefore(payload) : undefined;
      return { ...base, state: row.state === 'running' ? 'running' : 'waiting', ...(view === undefined ? {} : { view }) };
    }
    const departure = (row.payload as { departure?: unknown } | null)?.departure;
    const view = typeof departure === 'string' ? await this.options.leavings?.view(departure, row.telegramUserId) : null;
    return view ? { ...base, state: end, view } : { ...base, state: end, line: leftLine(row, end) };
  }

  /** Posts the card of a leaving made on a page into the person's own chat; its id once its row is kept, null when none was posted. */
  async proposeOnPage(payload: PersonLeftPayload, telegramUserId: number): Promise<string | null> {
    let made: { id: string; stored: Promise<void> } | null = null;
    await this.propose(payload, telegramUserId, { chatId: telegramUserId }, undefined, { posted: (id, stored) => void (made = { id, stored }) });
    const posted = made as { id: string; stored: Promise<void> } | null;
    await posted?.stored;
    return posted?.id ?? null;
  }

  /** The person's own card of a leaving, as it stands; null for any other id, and for somebody who is no exec any more. */
  async ownLeavingCard(telegramUserId: number, cardId: string): Promise<LeavingCard | null> {
    const { store, clock } = this.options;
    const row = await store.getPending(cardId);
    if (row === null || row.telegramUserId !== telegramUserId || row.chatId !== telegramUserId || row.kind !== 'person_left' || row.cardMessageId === null) return null;
    if ((await this.role(telegramUserId, telegramUserId, 'person_left', true)) === null) return null;
    return this.leftCard({ ...row, cardMessageId: row.cardMessageId }, clock());
  }

  /**
   * A change of assignee the person makes in the app without a card: the role, the gate right before every send, the line
   * in Linear and the audit row of the press on an assign card. `holds` is asked right before the write, with the gate;
   * `changed` when it says no. Rejects with the LinearError of a write that failed.
   */
  async assignByPerson(telegramUserId: number, payload: Extract<ActionPayload, { kind: 'assign' }>, holds: () => Promise<boolean>): Promise<'done' | 'refused' | 'changed'> {
    const { store, linear, clock, logger, people } = this.options;
    const lookups: LookupLog = { failed: false };
    const role = await this.role(telegramUserId, telegramUserId, 'assign', true, lookups);
    if (role === null || role === 'member') return 'refused';
    const row = { id: this.newId(), telegramUserId, chatId: telegramUserId, cardMessageId: null, kind: 'assign' as const };
    const gate = writeGate(this.gateDeps(row, lookups), row, payload, role);
    const log = async (outcome: ActionOutcome): Promise<void> => {
      try {
        await store.logAction({ at: clock(), telegramUserId, kind: 'assign', linearIdentifier: payload.identifier, outcome });
      } catch (error) {
        logError(logger, error, 'action_log_failed');
      }
    };
    let changed = false;
    try {
      const before = await linear.getIssue(payload.issueId);
      await linear.updateIssue(payload.issueId, { assigneeId: payload.assigneeId }, async () => {
        if (!(await gate())) return false;
        changed = !(await holds());
        return !changed;
      });
      await log('done');
      await logChange(linear, payload, before, gate, people);
      return 'done';
    } catch (error) {
      if (changed) return 'changed';
      if (error instanceof LinearRejection || (error instanceof LinearError && error.code === 'ACCESS_LAPSED')) return 'refused';
      if (error instanceof LinearError && error.mayHaveWritten) await log('unconfirmed');
      throw error;
    }
  }

  private async decked(initial: ListedCard[], rowsFor: (tier: ReaderTier) => Promise<ListedCard[]>, prove: () => ReturnType<Access['provenTier']>, reader: ReaderTier, judge: OriginsJudge, now: Date): Promise<OpenCards> {
    let rows = initial;
    // A card past its time reads as expired before the sweep has ended it.
    const endOf = (row: PendingAction): CardEnd | null => (row.state === 'pending' && row.expiresAt <= now ? cardEnd({ state: 'expired' }) : storedEnd(row));
    const left = (row: ListedCard, state: CardEnd, told: { results?: CardResult[] } = {}): LeftCard[] =>
      row.cardMessageId === null ? [] : [{ id: row.id, messageId: row.cardMessageId, kind: row.kind, state, ...replacement(row), ...restoredBy(row), ...told }];
    const resultsFor = async (row: ListedCard, proven: ReaderTier): Promise<{ results?: CardResult[] }> => {
      const told = await this.toldResults(row, proven);
      return told.results === undefined || (await judge(row.origins)) === 'open' ? told : {};
    };
    // Of the open ones only: an end that is no longer told is no news.
    const mark = rows.flatMap((row) => (endOf(row) === null ? [`${row.id}:${row.state}`] : [])).join(',');
    const statesOnly = (): OpenCards => ({ cards: rows.flatMap((row) => left(row, endOf(row)!)), mark });
    if (mark === '' && rows.every((row) => keptResults(row) === null)) return statesOnly();
    const proven = await prove();
    if (mark === '') {
      if (proven === null || proven.kind === 'none') return statesOnly();
      const { kind } = proven;
      const readable = kind === reader ? null : new Set((await rowsFor(kind)).map(({ id }) => id));
      const ended = await Promise.all(rows.map(async (row) => left(row, endOf(row)!, readable === null || readable.has(row.id) ? await resultsFor(row, kind) : {})));
      return { cards: ended.flat(), mark };
    }
    if (proven === null) return { cards: null, mark };
    if (proven.kind === 'none') return { cards: [], mark };
    if (proven.kind !== reader) rows = await rowsFor(proven.kind);
    const today = berlinDate(now);
    const cards: (OpenCard | ShutCard | LeftCard)[] = [];
    for (const row of rows) {
      const end = endOf(row);
      if (end !== null) {
        cards.push(...left(row, end, await resultsFor(row, proven.kind)));
        continue;
      }
      const payload = parsePayload(row.payload);
      const role = payload === null ? null : await this.privateRole(row.telegramUserId, proven.kind, row.kind);
      if (payload === null || row.cardMessageId === null || role === null || !withinTier(payload, role === 'exec')) continue;
      const origins = await judge(row.origins);
      if (origins === 'unknown') return { cards: null, mark };
      // Teams that cannot be read hold back this card alone; the next look asks again.
      if (origins === 'closed' || (await this.teamsVerdict(row, payload)) !== 'open') {
        if (row.state === 'running') cards.push({ id: row.id, messageId: row.cardMessageId, kind: row.kind, state: 'running' });
        continue;
      }
      const [title = '', ...lines] = cardLines(payload, today).map((line) => filterPlainLinks(line, this.cardLinkPolicy()));
      cards.push({ id: row.id, messageId: row.cardMessageId, kind: row.kind, title, lines, items: this.shownItems(payload, today), ...this.shownNote(payload), state: row.state === 'running' ? 'running' : 'waiting', doAll: runsWithOthers(payload), ...(payload.kind === 'save_routine' ? { routine: routineCard(payload) } : {}), ...(payload.kind === 'ask_people' ? { question: this.shownQuestion(payload) } : {}) });
    }
    return { cards, mark };
  }

  /** What became of the actions of an ended card, for someone of this proven tier who may see an open card of its kind; with the link rule applied. */
  private async toldResults(row: PendingAction, proven: ReaderTier): Promise<{ results?: CardResult[] }> {
    const kept = keptResults(row);
    const role = kept === null ? null : await this.privateRole(row.telegramUserId, proven, row.kind);
    if (kept === null || role === null || !resultsWithinTier(row.kind, kept, role === 'exec')) return {};
    const ruled = (text: string): string => filterPlainLinks(text, this.cardLinkPolicy());
    return {
      results: kept.results.map(({ what, title, identifier, url, state, sentence, next, did, person }) => {
        const link = url === undefined ? null : safeUrl(url);
        return {
          what,
          title: ruled(title),
          ...(identifier === undefined ? {} : { identifier: ruled(identifier) }),
          ...(link !== null && linkAllowed(link, this.resultPolicy(row.kind, link)) ? { url: link } : {}),
          state,
          ...(sentence === undefined ? {} : { sentence: ruled(sentence) }),
          ...(next === undefined ? {} : { next }),
          ...(did === undefined ? {} : { did }),
          ...(person === undefined ? {} : { person: ruled(person) }),
        };
      }),
    };
  }

  /** The people and files of a question card, with the link rule applied to the names of people and what was left out. */
  private shownQuestion(payload: AskPayload): QuestionCardData {
    const ruled = (text: string): string => filterPlainLinks(text, this.cardLinkPolicy());
    const { people, files, leftOut } = questionCardData(payload);
    // A file keeps its name: the app sets it as text, where nothing becomes a link, and the page of the question shows it so.
    return { people: people.map(({ id, name }) => ({ id, name: ruled(name) })), files, ...(leftOut === undefined ? {} : { leftOut: leftOut.map(ruled) }) };
  }

  /** The question card of this person that waits for their press, in their private chat; null for any other card. */
  async waitingQuestion(telegramUserId: number, cardId: string): Promise<{ payload: AskPayload; row: PendingAction } | null> {
    const row = await this.options.store.getPending(cardId);
    if (row === null || row.telegramUserId !== telegramUserId || row.chatId !== telegramUserId || row.kind !== 'ask_people') return null;
    if (row.state !== 'pending' || row.expiresAt <= this.options.clock() || row.cardMessageId === null) return null;
    const payload = parsePayload(row.payload);
    return payload?.kind === 'ask_people' ? { payload, row } : null;
  }

  /**
   * Puts `next` on a waiting question card, the same card, so that its press runs what stands on it now. The claim keeps a
   * press away while the two are exchanged. False when the card was pressed meanwhile.
   */
  async rewriteQuestion(telegramUserId: number, cardId: string, next: AskPayload): Promise<boolean> {
    const { store, api, clock, logger } = this.options;
    const waiting = await this.waitingQuestion(telegramUserId, cardId);
    if (waiting === null) return false;
    const { row } = waiting;
    const now = clock();
    if (!(await store.claimPending(row.id, now, next))) return false;
    if (!(await store.releasePending(row.id))) return false;
    for (const cards of this.waiting.values()) for (const card of cards) if (card.id === row.id) card.payload = next;
    const card = this.shownCard(next, 'pending', berlinDate(now));
    try {
      const shown = await editHtmlMessage(api, logger, row.chatId, row.cardMessageId!, card.html, card.plain, { reply_markup: questionKeyboard(row.id) });
      const memoryText = memoryCardText(next, shown);
      await this.options.memory?.recordEdit(row.chatId, null, row.cardMessageId!, memoryText, cardShownText(next, memoryText, shown));
    } catch (error) {
      // The press runs the new version whatever the message still shows.
      if (!notModified(error)) logError(logger, error, 'card_edit_failed');
    }
    logger.info({ event: 'question_card_changed', id: row.id }, 'question card changed');
    return true;
  }

  private shownTitles(payload: ActionPayload): string[] {
    return this.shownItems(payload, berlinDate(this.options.clock())).map(({ title }) => title);
  }

  /** The items of a card with the link rule applied to every string, as to its lines. */
  private shownItems(payload: ActionPayload, today: string): CardItem[] {
    const ruled = (text: string): string => filterPlainLinks(text, this.cardLinkPolicy());
    return cardItems(payload, today).map((item) => ({
      ...item,
      title: ruled(item.title),
      ...(item.text === undefined ? {} : { text: ruled(item.text) }),
      facts: item.facts.map(({ label, value, before, act }) => ({ label: ruled(label), value: ruled(value), ...(before === undefined ? {} : { before: ruled(before) }), ...(act === undefined ? {} : { act }) })),
    }));
  }

  /** What a list card says is not on it, with the link rule applied. */
  private shownNote(payload: ActionPayload): { notIncluded?: string } {
    const note = payload.kind === 'linear_batch' ? notIncludedNote(payload) : null;
    return note === null ? {} : { notIncluded: filterPlainLinks(note, this.cardLinkPolicy()) };
  }

  /**
   * Decides a press on a card: the checks and the state change happen here,
   * so the toast can be shown at once. The slow part (the Linear call and
   * the card edit) comes back as `after`, for the caller to run once the
   * press is answered.
   */
  async press(input: PressInput): Promise<PressResult> {
    const { store, access } = this.options;
    // Nobody without a tier of Rais in the card's chat learns anything or leaves a trace: the row is not even read.
    // For a non-exec in a group the tier follows from the chat alone (it must be a configured one) with no Telegram call;
    // in a private chat Telegram is asked past the cache. The fresh membership checks are inside `role`.
    const lookups: LookupLog = { failed: false };
    const tier = await access.tier(input.fromId, { fresh: true, log: lookups, ...(input.chatId < 0 ? { chatId: input.chatId } : {}) });
    if (tier.kind === 'none') return lookups.failed ? { unproven: true } : {};
    const row = await store.getPending(input.id);
    // Who may press a card is the rule the run applies: `role` for the card's kind in this chat, asked fresh. Anyone else
    // gets the same empty answer, so a refused press says nothing about the row.
    const role = row ? await this.role(input.fromId, input.chatId, row.kind, true, lookups, row.telegramUserId === input.fromId ? row : undefined) : await this.goneRowRole(input.fromId, input.chatId);
    if (role === null) return row !== null && lookups.failed ? { unproven: true } : {};
    if (!row || row.chatId !== input.chatId || row.cardMessageId !== input.messageId) return { toast: toast.stale };
    const payload = parsePayload(row.payload);
    if (row.telegramUserId !== input.fromId) {
      // Turning a page changes nothing, so it leaves no audit row.
      if (input.choice !== 'pg') await this.log(input.fromId, row, payload, 'refused');
      return { toast: toast.notYours };
    }
    // A card that ran holds no payload any more: its Undo goes by what the service keeps of it.
    if (input.choice === 'un') return this.pressUndo(row);
    if (input.choice === 'pg') {
      return this.pages.press(row, payload, input.page, role === 'exec', async () => {
        const origins = await judgeCard(store, { ...row, cardMessageId: input.messageId }, this.judgeFor(input.fromId), this.drawnFrom.get(row.id)?.origins);
        return origins === 'open' && row.state === 'pending' && payload !== null ? this.teamsVerdict(row, payload, true) : origins;
      });
    }
    if (row.state !== 'pending') return row.state === 'expired' ? { toast: toast.expired } : { toast: toast.handled, taken: true };
    if (!payload) return { toast: toast.stale };
    if (payload.kind === 'send_idea' && input.choice !== 'no' && this.options.ideasInbox !== true) return { toast: toast.stale };
    // Only a save card has a members button.
    if (input.choice === 'dm' && payload.kind !== 'save_fact') return { toast: toast.stale };

    const { clock } = this.options;
    const now = clock();
    const leaveOut = input.choice === 'no' ? [] : (input.leaveOut ?? []);
    if (input.choice === 'ed') return payload.kind === 'save_routine' && row.expiresAt > now ? { after: () => this.askChange(row.id, input) } : { toast: toast.stale };
    if (leaveOut.length > 0 && !namesSteps(payload, leaveOut)) return { toast: toast.stale };
    const chosen = payload.kind === 'linear_batch' && leaveOut.length > 0 ? withLeftOut(payload, leaveOut) : payload;
    if (input.choice === 'no' || (chosen.kind === 'linear_batch' && stepsToRun(chosen).length === 0)) {
      if (!(await store.cancelPending(row.id, now))) return this.notPending(row.id, payload);
      return { after: () => this.closeCancelled(row, payload) };
    }
    if (!(await (chosen === payload ? store.claimPending(row.id, now) : store.claimPending(row.id, now, chosen)))) return this.notPending(row.id, payload);
    const visibility: SavedFactVisibility = input.choice === 'dm' ? 'members' : 'exec';
    return { after: () => this.run(row, chosen.kind === 'save_fact' ? { ...chosen, visibility } : chosen, input.shared) };
  }

  /** Which tasks a delete card would hold, or why there is none; reads only. */
  async draftDeletion(telegramUserId: number, asked: DeleteAsked): Promise<DeleteDraft> {
    const deletions = this.taskDeletions();
    if (deletions === null) return { reason: 'off', refused: 'Deleting tasks is not set up here. Nothing was proposed.' };
    return deletions.draft(telegramUserId, asked);
  }

  /** Whether the tasks a card deleted may still be taken back. */
  undoable(cardId: string): boolean {
    return this.deletions?.undoable(cardId) === true;
  }

  private deletions: ChatDeletion | null = null;

  private taskDeletions(): ChatDeletion | null {
    const { deletion, access, store, clock, logger, taskChanged, teamAccess } = this.options;
    if (this.deletions === null && deletion !== undefined) {
      this.deletions = chatDeletion({ ...deletion(), access, store, clock, logger, teamAccess, ...(taskChanged === undefined ? {} : { taskChanged }) });
    }
    return this.deletions;
  }

  private pressUndo(row: PendingAction): PressResult {
    if (row.kind !== 'delete_tasks' || row.cardMessageId === null) return { toast: toast.stale };
    // Beside a run of Undo nothing is known yet: this press waits for it, and starts nothing of its own.
    if (this.undoing.has(row.id)) return { after: () => this.afterUndo(row) };
    if (!this.undoable(row.id)) return { toast: toast.undoLate, after: () => this.afterUndo(row) };
    this.undoing.add(row.id);
    return { after: () => this.undoDeletion(row).finally(() => this.undoing.delete(row.id)) };
  }

  /** The cards whose Undo is under way. */
  private readonly undoing = new Set<string>();

  /** The cards whose Undo could not bring everything back and cannot be tried again. */
  private readonly undoFailed = new Set<string>();

  /** A press that restores nothing: the button goes only where Undo can do nothing any more. */
  private async afterUndo(row: PendingAction): Promise<CardEnd> {
    if (this.undoable(row.id)) return 'failed';
    await this.dropUndoButton(row.chatId, row.cardMessageId!);
    // A press beside or after a restore that failed for good says so, as the one that ran it does.
    return this.undoFailed.has(row.id) ? 'failed' : 'expired';
  }

  /** Takes back what a delete card deleted and says on it what became of each task. */
  private async undoDeletion(row: PendingAction): Promise<CardEnd> {
    const card = await this.deletions?.restore(row.telegramUserId, row.id);
    // Another press took it first, or its minute ran out while this one waited.
    if (!card) return 'expired';
    const payload = deletedPayload(card);
    const missed = card.outcomes.some(({ state }) => state === 'kept' || state === 'restored_parts');
    // Kept on the row before the card edit, so that the app says it too.
    if (card.outcomes.some(({ state }) => state === 'restored' || state === 'restored_parts')) await this.keepRestored(row, payload, missed ? 'part' : 'all');
    await this.editCard(row, payload, 'done');
    if (missed && !this.undoable(row.id)) this.undoFailed.add(row.id);
    return missed ? 'failed' : 'done';
  }

  private async keepRestored(row: PendingAction, payload: DeletePayload, restored: 'all' | 'part'): Promise<void> {
    const { clock, logger, store } = this.options;
    const end = storedEnd(row) ?? 'done';
    const results = builtResults(logger, () => cardResults(payload, { end, outcome: 'done' }, berlinDate(clock())));
    await this.quietly('result_keep_failed', () => store.replaceResult(row.id, { end, restored, ...(results === null ? {} : { results }) }));
  }

  private async dropUndoButton(chatId: number, messageId: number): Promise<void> {
    try {
      await this.options.api.editMessageReplyMarkup(chatId, messageId);
    } catch (error) {
      if (!notModified(error)) logError(this.options.logger, error, 'card_edit_failed');
    }
  }

  /** Runs a confirmed delete card. The service asks the right again for each task, right before it deletes it. */
  private async runDeletion(row: PendingAction, payload: DeletePayload): Promise<ExecutionResult> {
    const deletions = this.taskDeletions();
    if (deletions === null || row.cardMessageId === null || row.chatId !== row.telegramUserId) throw new Error('tasks are deleted from the private chat of the asker alone');
    const deleted = await deletions.run({ id: row.id, userId: row.telegramUserId, chatId: row.chatId, messageId: row.cardMessageId, targets: payload.tasks });
    return { identifier: payloadIdentifier(payload), deletions: deleted };
  }

  /** Asks in the chat of a card what should change; the reply is a change of that card, as one from the page of the app is. */
  private async askChange(cardId: string, { fromId, chatId, messageId }: PressInput): Promise<void> {
    const { api, clock, logger } = this.options;
    try {
      const { message_id: asked } = await api.sendMessage(chatId, EDIT_QUESTION, {
        reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
        reply_markup: { force_reply: true },
      });
      const oldest = clock().getTime() - PENDING_TTL_MS;
      for (const [key, { at }] of this.changesAsked) if (at <= oldest) this.changesAsked.delete(key);
      this.changesAsked.set(`${fromId}:${asked}`, { cardId, at: clock().getTime() });
    } catch (error) {
      logError(logger, error, 'card_change_question_failed');
    }
  }

  /** The card a reply to `askChange` changes; undefined for a reply to anything else. */
  cardOfReply(telegramUserId: number, repliedTo: number): string | undefined {
    return this.changesAsked.get(`${telegramUserId}:${repliedTo}`)?.cardId;
  }

  /**
   * Runs a claimed action. The asker is checked once more first, as an exec
   * in the card's chat: one who lost access meanwhile, or whose chat is no
   * longer an exec chat, gets nothing run and nothing shown, and the action
   * ends as cancelled, as does a linear_batch card of more steps than the
   * asker's tier may run (an exec demoted since it was posted). Right before the Linear call the row is read again,
   * and nothing runs unless it is still running with its payload (recovery
   * may have interrupted it) and its claim is younger than the recovery
   * threshold; an older claim is interrupted here instead. Otherwise the card
   * always shows the outcome, even when the store fails afterwards. A save
   * card's source message must also still be one the asker may recall from
   * the card's chat, and a forget card's message one the asker may make the
   * bot forget from there; otherwise it ends as cancelled and the card says
   * so. A source that could not be looked up cancels nothing: the card waits
   * again, unless a newer card corrected it meanwhile: then it ends as
   * replaced. Every check here asks Telegram past the membership cache.
   */
  private async run(row: PendingAction, payload: ActionPayload, shared?: PressInput['shared']): Promise<CardEnd | 'again' | 'told'> {
    if (payload.kind !== 'save_fact' && payload.kind !== 'forget_message') return this.runClaimed(row, payload, shared);
    this.returnable.set(row.id, { replacedBy: null });
    try {
      return await this.runClaimed(row, payload);
    } finally {
      this.returnable.delete(row.id);
    }
  }

  private async runClaimed(row: PendingAction, claimed: ActionPayload, shared?: PressInput['shared']): Promise<CardEnd | 'again' | 'told'> {
    let payload = claimed;
    const { store, clock, logger } = this.options;
    const lookups: LookupLog = { failed: false };
    const role = await this.role(row.telegramUserId, row.chatId, row.kind, true, lookups, row);
    if (role === null) return dropCancelled(this.cancelDeps(), row, payloadIdentifier(payload), lookups);
    // A card of more steps than the asker's tier may run (an exec demoted since it was posted) runs nothing.
    if (!withinTier(payload, role === 'exec')) {
      const end = await dropCancelled(this.cancelDeps(), row, payloadIdentifier(payload), lookups);
      await this.editCard(row, payload, 'cancelled');
      return end;
    }
    const source = await this.sourceReadable(row, payload);
    if (source === 'unchecked') {
      // Recovery may have ended the row while its source was looked up.
      if (!(await store.releasePending(row.id))) return cardEnd({ state: 'interrupted' });
      const by = this.returnable.get(row.id)?.replacedBy ?? null;
      if (by !== null) {
        // The correction may have ended the card itself, right after the release.
        if (await store.cancelPending(row.id, clock(), { end: REPLACED, by })) await this.closeReplaced(row, payload, by);
        return cardEnd({ state: 'cancelled' });
      }
      logger.info({ event: 'action_waiting_source_unchecked', kind: payload.kind }, 'source not looked up, action waits again');
      return 'again';
    }
    // The asker is still an exec here, so the card may say it was cancelled.
    if (source === 'unreadable') {
      const end = cardEnd({ state: 'cancelled' });
      await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'cancelled', clock()));
      await this.editCard(row, payload, 'cancelled');
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id, end));
      await this.log(row.telegramUserId, row, payload, 'cancelled');
      logger.info({ event: 'action_dropped_source_unreadable', kind: payload.kind }, 'action dropped, source unreadable');
      return end;
    }
    const current = await this.currentRun(row.id);
    if (!current) {
      logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
      return cardEnd({ state: 'interrupted' });
    }
    // Recovery takes a claim this old for stranded, so its Linear call must never start.
    if (current.claimedAt === null || clock().getTime() - current.claimedAt.getTime() >= STRANDED_AFTER_MS) {
      this.unsent.add(row.id);
      const stopped = await this.interrupt(current, clock());
      if (stopped !== false) {
        logger.info({ event: 'action_interrupted_before_dispatch', kind: payload.kind }, 'claim too old, action interrupted');
      }
      return stopped === 'waiting' ? 'told' : cardEnd({ state: 'interrupted' });
    }
    if (payload.kind === 'save_fact') {
      return this.runSave(row, payload);
    }
    if (payload.kind === 'update_person') {
      return this.runPerson(row, payload);
    }
    if (payload.kind === 'linear_batch') {
      return runIssues(
        {
          ...this.gateDeps(row, lookups),
          ...this.cancelDeps(),
          dispatched: this.dispatched,
          currentRun: (id) => this.currentRun(id),
          execute: (linear, toldPayload, authorize) => this.executeChange(linear, toldPayload, authorize),
          told: (toldPayload, results) => cardResults(toldPayload, { steps: results }, berlinDate(clock())),
          resultPages: (pagesRow, pagesPayload, state, results) => this.pages.resultPages(pagesRow, pagesPayload, state, results),
          waitAgain: (waitingRow, waitingPayload) => this.showWaiting(waitingRow, waitingPayload),
          editCard: (actionRow, actionPayload, state, results, shown) =>
            shown === null
              ? this.editCard(actionRow, actionPayload, state, undefined, undefined, results)
              : this.pages.showResultPage(actionRow, shown.result.pages, 0, shown.kept),
          ...((this.pages.startsOf(payload)?.length ?? 1) > 1 ? { progress: (progressRow: PendingAction, progressPayload: BatchPayload, done: number) => this.pages.showProgress(progressRow, progressPayload, done) } : {}),
        },
        row,
        payload,
        role,
      );
    }
    const executeCard = async (): Promise<CardEnd> => {
      let outcome: 'done' | 'failed' | 'unconfirmed' = 'done';
      let ids: WriteIds = {};
      let created: CreatedIssue | undefined;
      let note: CardNote | undefined;
      let targets: TargetResult[] | undefined;
      let parts: (TargetResult['outcome'] | 'unknown')[] | undefined;
      let share: InviteShare | undefined;
      let departure: string | undefined;
      let identifier = payloadIdentifier(payload);
      let lapsed = false;
      // Whether the change may have been made although the card could not be told.
      let unclear = false;
      try {
        ids = await writeIdsFor(this.options, row, payload);
        const result = await toldOfFound(this.options, row, payload, ids, await this.dispatch(row, ids.writeId === undefined ? payload : { ...payload, writeId: ids.writeId } as ActionPayload, role, lookups));
        identifier = result.identifier;
        if (result.url !== undefined) created = { url: result.url, identifier: result.identifier ?? '' };
        if (result.note !== undefined) note = result.note;
        if (payload.kind === 'save_routine' && result.nextAt !== undefined) payload = { ...payload, nextAt: result.nextAt.toISOString() };
        if (payload.kind === 'remind_task' && result.when !== undefined) payload = { ...payload, when: result.when };
        if (payload.kind === 'status_round' && result.notAsked?.length) payload = { ...payload, notAsked: result.notAsked };
        if (isInviteCard(payload) && result.endsAt !== undefined) payload = { ...payload, endsAt: result.endsAt.toISOString() };
        share = result.share;
        departure = result.departure;
        note = foundNote(payload, ids, result) ?? note;
        if (result.targets !== undefined) targets = result.targets;
        if (result.deletions !== undefined && payload.kind === 'delete_tasks') {
          payload = { ...payload, outcomes: result.deletions };
          const states = result.deletions.map(({ state }) => state);
          if (!states.some((state) => state === 'done' || state === 'parts')) outcome = states.includes('unsure') ? 'unconfirmed' : 'failed';
          if (states.every((state) => state === 'gone' || state === 'changed')) note = states.includes('changed') ? 'changed' : 'gone';
          // A main task that went without one of its parts is done in part.
          parts = states.flatMap((state) => (state === 'done' ? ['done' as const] : state === 'parts' ? (['done', 'failed'] as const) : state === 'unsure' ? ['unconfirmed' as const] : ['failed' as const]));
        }
        if (result.partly !== undefined && payload.kind === 'notion_remove_text') payload = { ...payload, partly: result.partly };
        if (result.partial) {
          note = 'partial';
          created = { url: result.partial.url, identifier: result.partial.id };
        }
      } catch (error) {
        // A sent write whose answer was lost may have landed: the card and the audit row say so, and it is not sent again.
        outcome = error instanceof LinearError && error.mayHaveWritten ? 'unconfirmed' : 'failed';
        unclear = mayHaveLanded(error);
        if (payload.kind === 'status_round' && error instanceof NobodyAsked && error.notAsked.length > 0) payload = { ...payload, notAsked: error.notAsked };
        if (outcome === 'failed') ids = failedIds(ids, error);
        if (error instanceof AccessLapsed) lapsed = true;
        else if (error instanceof InviteTargetsFailed) {
          targets = error.targets;
          logError(logger, error.first, 'action_failed');
        } else if (error instanceof InviteRejection) {
          note = error.note;
          if (error.targets !== undefined) targets = error.targets;
        } else if (error instanceof NotionRejection || error instanceof PollRejection || error instanceof ReminderRejection || error instanceof RoutineRejection || error instanceof LinearRejection || error instanceof MeetingRejection || error instanceof QuestionRejection || error instanceof InviteLinkRejection || error instanceof LeftRejection) note = error.note;
        else if (!(error instanceof NudgeRejection)) logError(logger, error, 'action_failed');
      }
      // Access ended right before the card's first Linear write: nothing was written, and it ends like any other lapsed press.
      if (lapsed) {
        return dropCancelled(this.cancelDeps(), row, identifier, lookups);
      }
      const end = cardEnd({ state: unclear ? 'unconfirmed' : outcome, note, parts: parts ?? targets?.map((target) => target.outcome) });
      const results = builtResults(logger, () => cardResults(payload, { end, outcome, created, note, targets }, berlinDate(clock())));
      const kept = await finishKeeping(this.options, row.id, outcome === 'unconfirmed' ? 'failed' : outcome, { end, ...(departure === undefined ? {} : { departure }), ...(payload.kind === 'person_left' && note !== undefined ? { note } : {}), ...(results === null ? {} : { results }) });
      // Before the card edit, which can wait on Telegram: a restart in between must not lose the open id.
      // A card for several places has written a row after each of them.
      if (targets === undefined || targets.length === 0) await this.log(row.telegramUserId, row, payload, outcome, identifier, ids);
      else if (!targets.some(({ target }) => target === 'place')) await this.logTargets(row, payload, targets);
      if (share !== undefined) shared?.(share);
      if (departure === undefined) await this.editCard(row, payload, outcome, created, note, undefined, targets, share);
      else await this.options.leavings?.redraw(departure);
      if (!kept) await this.quietly('payload_clear_failed', () => store.clearPayload(row.id, end));
      logger.info({ event: `action_${outcome}`, id: row.id, kind: payload.kind }, `action ${outcome}`);
      return end;
    };
    this.dispatched.add(row.id);
    try {
      return await executeCard();
    } finally {
      this.dispatched.delete(row.id);
    }
  }

  private async dispatch(row: PendingAction, payload: ActionPayload, role: AskerRole, lookups: LookupLog): Promise<ExecutionResult> {
    if (payload.kind === 'forget_message') return this.forget(row, payload);
    if (payload.kind === 'delete_tasks') return this.runDeletion(row, payload);
    if (isNotionAction(payload)) return this.writeNotion(row, payload);
    if (isChatAction(payload)) return this.actInChat(row, payload);
    if (payload.kind === 'chat_reminder') return this.storeReminder(row, payload);
    if (payload.kind === 'save_routine') return this.storeRoutine(row, payload);
    if (payload.kind === 'send_idea') return this.storeIdea(row, payload);
    if (payload.kind === 'status_round') {
      const { asked, notAsked } = (await this.options.statusRound?.(row.telegramUserId, row.chatId, payload, role === 'officer')) ?? { asked: 0, notAsked: [] };
      if (asked === 0) throw new NobodyAsked(notAsked);
      return { identifier: null, notAsked };
    }
    if (payload.kind === 'ask_people') return this.storeQuestion(row, payload);
    if (payload.kind === 'remind_task') return this.setNudges(row, payload);
    if (isInviteCard(payload)) return this.runInviteLink(row, payload);
    if (payload.kind === 'person_left') {
      const { leavings } = this.options;
      if (leavings === undefined || row.chatId !== row.telegramUserId) throw new Error('somebody leaves by a card in the private chat of its asker alone');
      const pressed = await leavings.press(row.telegramUserId, payload, row.id);
      if ('note' in pressed) throw new LeftRejection(pressed.note);
      return { identifier: null, departure: pressed.departure };
    }
    if (payload.kind === 'withdraw_question') {
      // The store takes it from its asker alone.
      if ((await this.options.withdrawQuestion?.(payload.questionId, row.telegramUserId)) !== true) throw new QuestionRejection('question_gone');
      return { identifier: null };
    }
    if (isMeetingAction(payload)) return this.runMeeting(row, payload, role);
    if (payload.kind === 'linear_invite') return payload.further === undefined ? this.runOneInvite(row, payload, role, lookups) : this.runInvites(row, payload, role, lookups);
    if (isPeopleAction(payload)) return this.runPeople(row, payload, role, lookups);
    const authorize = writeGate(this.gateDeps(row, lookups), row, payload, role);
    try {
      if (!(await authorize())) throw new AccessLapsed();
      return await this.executeChange(this.options.linear, payload, authorize);
    } catch (error) {
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') throw new AccessLapsed();
      throw error;
    }
  }

  /** One change of Linear; a changed task is told on, so that a task for several people follows at once. */
  private async executeChange(linear: LinearClient, payload: ActionPayload, authorize: Authorize): Promise<ExecutionResult> {
    const result = await executeAction(linear, payload, authorize, this.options.people);
    const { taskChanged, logger } = this.options;
    if (taskChanged !== undefined && (payload.kind === 'set_due_date' || payload.kind === 'set_state' || payload.kind === 'assign' || payload.kind === 'update_issue')) {
      // A part of a task for several people is told on as its main task, whose post stands for it. The change has read
      // the issue already; it is read again only when that read failed.
      let { parentId } = result;
      if (parentId === undefined) {
        parentId = await linear.getIssue(payload.issueId).then(
          (issue) => issue?.parentId,
          (error: unknown) => {
            logError(logger, error, 'changed_task_read_failed');
            return null;
          },
        );
      }
      await taskChanged(parentId ?? payload.issueId);
    }
    return result;
  }

  /** What a silent cancel of a run that sent nothing needs. */
  private cancelDeps(): CancelDeps {
    const { store, clock, logger } = this.options;
    return { store, clock, logger, markUnsent: (id) => this.unsent.add(id) };
  }

  /** What the write gate reads for this card: the role is asked of Telegram past the cache on every call. */
  private gateDeps(row: CardRow & Pick<PendingAction, 'telegramUserId' | 'kind'>, lookups: LookupLog): WriteGateDeps {
    const { store, linear, clock, logger, officers, teamAccess } = this.options;
    return { store, linear, clock, logger, officers, teamAccess, lookups, role: () => this.role(row.telegramUserId, row.chatId, row.kind, true, lookups, row) };
  }

  /**
   * Runs a confirmed Linear invite for one place. Only an exec runs it (the role was read fresh just before), and only
   * in a workspace the asker may invite to, read again before every send. A refusal by Linear ends the card with one
   * fixed line; no Linear error text reaches the chat.
   */
  private async runInvite(row: PendingAction, payload: Extract<ActionPayload, { kind: 'linear_invite' }>, role: AskerRole, lookups: LookupLog): Promise<ExecutionResult> {
    if (role !== 'exec') throw new Error('a Linear invite is run only for an exec');
    // Invites are proposed only in a private chat, whose id is positive; a card of any other chat never runs.
    if (row.chatId <= 0) throw new Error('a Linear invite is run only from a private chat');
    try {
      const gate = writeGate(this.gateDeps(row, lookups), row, payload, role);
      const { register, store, people } = this.options;
      const authorize = async (): Promise<boolean> => {
        const right = register === undefined || people === undefined ? null : await inviteRight({ access: register, people, store }, row.telegramUserId, payload.workspace, { email: payload.email, userId: payload.userId });
        if (!(await gate())) return false;
        if (right?.allowed !== true) throw new PlaceRefused(right?.reason ?? 'not_allowed');
        return true;
      };
      const result = await executeAction(this.options.linear, payload, authorize, this.options.people);
      if (payload.userId === null && (result.note === undefined || result.note === 'invited_as_member')) {
        this.options.logger.info({ event: 'linear_invite_sent', card: row.id, workspace: payload.workspace, role: result.note === undefined ? payload.role : 'member' }, 'linear invite sent');
      }
      return result;
    } catch (error) {
      const cause = error instanceof InviteTargetsFailed ? error.first : error;
      if (cause instanceof LinearError && cause.code === 'ACCESS_LAPSED') throw new AccessLapsed();
      if (cause instanceof PlaceRefused && !(error instanceof InviteTargetsFailed && error.targets.some(({ outcome }) => outcome === 'unconfirmed'))) throw cause;
      if (refusedByLinear(cause)) {
        const { code, reason } = cause;
        this.options.logger.info({ event: 'linear_invite_refused', reason: 'by_linear', workspace: payload.workspace, code, ...(reason === undefined ? {} : { said: reason }) }, 'linear invite refused by Linear');
        throw new InviteRejection('refused', error instanceof InviteTargetsFailed ? error.targets : undefined);
      }
      throw error;
    }
  }

  /** Runs an invite card for one place; a place the asker may no longer invite to ends it with that reason. */
  private async runOneInvite(row: PendingAction, payload: InvitePayload, role: AskerRole, lookups: LookupLog): Promise<ExecutionResult> {
    try {
      return await this.runInvite(row, payload, role, lookups);
    } catch (error) {
      if (!(error instanceof PlaceRefused)) throw error;
      const refused: InvitePlaceResult = { target: 'place', name: payload.workspace ?? 'Linear', outcome: 'failed', reason: error.reason };
      await this.logPlace(row, payload, refused);
      throw new InviteTargetsFailed([refused], error);
    }
  }

  /** Runs an invite card for several places, each as a card for that place alone; one that fails does not stop the others. */
  private async runInvites(row: PendingAction, payload: InvitePayload, role: AskerRole, lookups: LookupLog): Promise<ExecutionResult> {
    const results: InvitePlaceResult[] = [];
    let first: unknown = null;
    let lapsed = false;
    for (const [index, place] of invitePlaces(payload).entries()) {
      const named = { target: 'place' as const, name: place.workspace ?? 'Linear' };
      let result: InvitePlaceResult;
      try {
        if (lapsed) throw new AccessLapsed();
        const { note, targets } = await this.runInvite(row, place, role, lookups);
        const kept = inviteTargets(targets ?? []);
        const unsure = kept.some(({ outcome }) => outcome === 'failed' || outcome === 'unconfirmed');
        // The run of one place only ever gives the notes of an invite.
        const same = note as InvitePlaceResult['note'];
        const nothing = same === 'already' || same === 'pending' || same === 'existing';
        result = { ...named, outcome: unsure ? 'unconfirmed' : nothing ? 'already' : 'done', ...(same === undefined ? {} : { note: same }), ...(kept.length === 0 ? {} : { targets: kept }) };
      } catch (error) {
        if (error instanceof AccessLapsed) {
          if (results.length === 0) throw error;
          lapsed = true;
        } else if (!(error instanceof PlaceRefused)) logError(this.options.logger, error instanceof InviteTargetsFailed ? error.first : error, 'action_failed');
        first ??= error;
        const targets = error instanceof InviteTargetsFailed || error instanceof InviteRejection ? inviteTargets(error.targets ?? []) : [];
        const unclear = mayHaveLanded(error) || targets.some(({ outcome }) => outcome === 'unconfirmed');
        result = {
          ...named,
          outcome: unclear ? 'unconfirmed' : 'failed',
          ...(error instanceof AccessLapsed ? { reason: 'lapsed' as const } : error instanceof PlaceRefused ? { reason: error.reason } : {}),
          ...(error instanceof InviteRejection ? { note: 'refused' as const } : {}),
          ...(targets.length === 0 ? {} : { targets }),
        };
      }
      results.push(result);
      if (result.targets === undefined) await this.logPlace(row, payload, result, { step: index + 1 });
      else await this.logTargets(row, payload, result.targets, { name: result.name, step: index + 1 });
      await this.keepPlaced(row, payload, results);
    }
    if (results.every(({ outcome }) => outcome === 'failed' || outcome === 'unconfirmed') && !results.some(({ targets = [] }) => targets.some(({ outcome }) => outcome === 'added' || outcome === 'already'))) throw new InviteTargetsFailed(results, first);
    return { identifier: null, targets: results };
  }

  /** Runs a confirmed change of somebody's Linear access, place by place, each with an audit row of its own. */
  private async runPeople(row: PendingAction, payload: PeoplePayload, role: AskerRole, lookups: LookupLog): Promise<ExecutionResult> {
    const { linear, logger, store, people, register } = this.options;
    if (row.chatId <= 0 || register === undefined || people === undefined) throw new Error(CHANGES_WHO_IS_IN);
    const placed: PeoplePlaceResult[] = [];
    try {
      return await runPeopleCard(
        {
          linear,
          logger,
          facts: { linear, access: register, people, store },
          teamAccess: this.options.teamAccess,
          askerId: row.telegramUserId,
          gate: writeGate(this.gateDeps(row, lookups), row, payload, role),
          record: async (place, result) => {
            await this.logPlace(row, payload, result, { team: teamOf(place), ...(payload.places.length > 1 ? { step: payload.places.indexOf(place) + 1 } : {}) });
            placed.push(result);
            if (payload.places.length > 1) await this.keepPlaced(row, payload, placed);
          },
        },
        payload,
      );
    } catch (error) {
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') throw new AccessLapsed();
      throw error;
    }
  }

  /**
   * Makes, shares again or withdraws an invite of a card. The desk asks the right again as it stands now. The code leaves
   * it only as the address to send on.
   */
  private async runInviteLink(row: PendingAction, payload: InviteCardPayload): Promise<ExecutionResult> {
    const { invites } = this.options;
    const userId = row.telegramUserId;
    if (invites === undefined || row.chatId !== userId) throw new Error('an invite is made in the private chat of its asker alone');
    if (payload.kind === 'change_invite' && payload.action === 'withdraw') {
      if ((await invites.withdraw(userId, payload.inviteId)).outcome === 'gone') throw new InviteLinkRejection('link_gone');
      return { identifier: null };
    }
    const { country, team, rank, title } = payload;
    const made = payload.kind === 'invite_person'
      ? await invites.make(userId, { firstName: payload.firstName, place: { country, team, rank, title }, email: payload.email })
      : await invites.share(userId, payload.inviteId);
    if (made.outcome !== 'made') {
      throw new InviteLinkRejection(made.outcome === 'refused' ? 'link_refused' : made.outcome === 'full' ? 'link_full' : made.outcome === 'gone' ? 'link_gone' : 'link_unfit');
    }
    return { identifier: null, endsAt: made.invite.endsAt, share: invites.shareOf(made.invite.place, made.code) };
  }

  /**
   * Stores the question of a card under the id of the card, so that it is made once, with everything asked again: who
   * may ask whom as both stand now, the asker's day and each person's open questions. Sending is the sender's.
   */
  private async storeQuestion(row: PendingAction, payload: Extract<ActionPayload, { kind: 'ask_people' }>): Promise<ExecutionResult> {
    const { store, access, clock, logger } = this.options;
    const roleOf = async (userId: number) => {
      const role = await questionRole(access, userId);
      if (role === null) throw new QuestionRejection('question_unchecked');
      return role;
    };
    const asker = await roleOf(row.telegramUserId);
    for (const { userId } of payload.people) {
      if (!mayAsk(asker, await roleOf(userId))) throw new QuestionRejection('question_not_allowed');
    }
    const now = clock();
    const made = await store.questions.create(
      { id: row.id, askerId: row.telegramUserId, text: payload.text, files: payload.files, createdAt: now },
      payload.people.map(({ userId }) => userId),
      { since: berlinDayStart(berlinDate(now)), limit: dailyQuestions(asker.rank) },
    );
    if (made.outcome !== 'created') throw new QuestionRejection(made.outcome === 'daily' ? 'question_daily' : made.outcome === 'full' ? 'question_full' : 'question_not_allowed');
    logger.info({ event: 'question_stored', id: row.id, count: payload.people.length }, 'question stored');
    this.options.questionStored?.();
    return { identifier: null };
  }

  /**
   * Sets the reminders of a card, under its id, with everything asked again. What is due goes at once. Whatever cannot
   * be set now is told to the asker in a line of its own.
   */
  private async setNudges(row: PendingAction, payload: Extract<ActionPayload, { kind: 'remind_task' }>): Promise<ExecutionResult> {
    const nudges = this.options.nudges?.();
    if (nudges == null || row.chatId !== row.telegramUserId) throw new NudgeRejection();
    const { api, logger } = this.options;
    const made = await nudges.create(row.telegramUserId, { issueId: payload.issueId, userIds: payload.userIds, at: payload.at === null ? null : new Date(payload.at) }, row.id, row.cardMessageId);
    const told = 'refused' in made ? [made.refused] : made.notes.filter((note) => !(payload.notes ?? []).includes(note));
    if (told.length > 0) await api.sendMessage(row.telegramUserId, told.join('\n')).catch((error: unknown) => logError(logger, error, 'nudge_notice_failed'));
    if ('refused' in made || made.rows.every(({ state }) => state === 'dropped')) throw new NudgeRejection();
    const waiting = made.rows.filter(({ state }) => state === 'waiting');
    // What the card says of one that waits: when it really goes, which the press may have moved.
    const now = this.options.clock();
    const [later] = waiting.map(({ dueAt }) => dueAt).filter((dueAt) => dueAt > now).sort((a, b) => a.getTime() - b.getTime());
    const goes = later === undefined ? {} : { when: when(later, now, await nudges.zone(row.telegramUserId)) };
    return { identifier: payload.identifier, note: waiting.length > 0 ? 'nudge_waiting' : 'nudge_sent', ...goes };
  }

  /** Stores the idea of a card for the developer, as sent from the chat of the card. */
  private async storeIdea(row: PendingAction, payload: Extract<ActionPayload, { kind: 'send_idea' }>): Promise<ExecutionResult> {
    const { store, clock, logger } = this.options;
    const idea = await store.createIdea({
      createdAt: clock(),
      askerId: row.telegramUserId,
      chatId: row.chatId,
      tier: payload.tier,
      kind: payload.about,
      title: payload.title,
      summary: payload.summary,
    });
    logger.info({ event: 'idea_stored', id: idea.id, tier: payload.tier, kind: idea.kind }, 'idea stored');
    return { identifier: null };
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

  /** Stores the routine of a card, or its change, and switches it on. The row of the card is the id of a new one, so that it is made once. */
  private async storeRoutine(row: PendingAction, payload: RoutinePayload): Promise<ExecutionResult> {
    const { store, clock, holdsKey, brief } = this.options;
    if (payload.of === 'own' && (await holdsKey?.([payload.title, payload.text]))) throw new RoutineRejection('routine_key');
    const saved = await saveRoutine({ store, clock, ...(brief === undefined ? {} : { brief }) }, row.telegramUserId, payload, row.id);
    if (typeof saved === 'string') throw new RoutineRejection(saved);
    return { identifier: null, nextAt: saved };
  }

  /** The waiting routine card of the person's private chat of this id, or the newer one in its place. */
  private async waitingRoutineCard(telegramUserId: number, cardId: string): Promise<{ row: PendingAction; asked: RoutinePayload } | null> {
    const row = await this.newestVersion(telegramUserId, cardId);
    if (row === null || row.chatId !== telegramUserId || row.state !== 'pending') return null;
    const asked = parsePayload(row.payload);
    return asked?.kind === 'save_routine' ? { row, asked } : null;
  }

  /** What the card says whose form is being saved, null when it no longer waits. */
  async routineCard(telegramUserId: number, cardId: string): Promise<RoutinePayload | null> {
    return (await this.waitingRoutineCard(telegramUserId, cardId))?.asked ?? null;
  }

  /**
   * Ends a waiting routine card of the person's private chat as saved, with what the form opened from it has just stored;
   * `after` tells the chat. A card about anything else, or one that no longer waits, is left as it is.
   */
  async endSavedCard(telegramUserId: number, cardId: string, saved: SavedRoutine): Promise<{ after?: () => Promise<void> }> {
    const { store, clock, logger } = this.options;
    const waiting = await this.waitingRoutineCard(telegramUserId, cardId);
    if (waiting === null) return {};
    const { row, asked } = waiting;
    const { days, minuteOfDay, quiet, title, text } = saved;
    const about = asked.of === 'own' ? saved.id === (asked.routineId ?? cardId) : asked.of === 'skill' ? saved.id === asked.skill.id : saved.id === 'brief';
    if (!about) return {};
    const times = { days: [...days], minuteOfDay, quiet, nextAt: saved.dueAt.toISOString() };
    const payload: RoutinePayload = asked.of === 'own' ? { ...asked, ...times, title: title ?? asked.title, text: text ?? asked.text } : { ...asked, ...times };
    if (!(await store.claimPending(row.id, clock(), payload))) return {};
    const end = cardEnd({ state: 'done' });
    const results = builtResults(logger, () => cardResults(payload, { end, outcome: 'done' }, berlinDate(clock())));
    const kept = await finishKeeping(this.options, row.id, 'done', { end, ...(results === null ? {} : { results }) });
    await this.log(telegramUserId, row, payload, 'done');
    if (!kept) await this.quietly('payload_clear_failed', () => store.clearPayload(row.id, end));
    logger.info({ event: 'action_done', id: row.id, kind: payload.kind }, 'action done');
    return { after: () => this.editCard(row, payload, 'done') };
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
          created = await meetings.createEvent({ eventId: meeting.eventId, title: meeting.title, description: payload.description, startAt, endAt: meeting.endAt, invitees: payload.invitees, ...(payload.meetLink === undefined ? {} : { meetLink: payload.meetLink }) });
          // Activation and cleanup each need the row still pending: whichever conditional update wins decides.
          activated = await store.activateCalendarMeeting(meeting.id, created.meetLink);
        } catch (error) {
          // An event nobody can change or list again must not stay in the calendar: removed now, or by the sweep.
          const discarded = await meetings.discard({ ...meeting, state: 'pending' });
          if (created === undefined) throw error;
          logError(this.options.logger, error, 'meeting_activation_failed');
          if (!discarded) throw new WriteStands(error);
          throw new Error('the meeting was removed again: its row could not be activated');
        }
        if (!activated) {
          // Cleanup took the row, possibly before this insert landed and while the event was still missing at Google.
          // This insert is known to have succeeded, so its event is removed here whatever state the row is in.
          await meetings.removeUnconfirmedEvent(meeting.eventId).catch((error: unknown) => {
            logError(this.options.logger, error, 'meeting_cleanup_failed');
            throw new WriteStands(error);
          });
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
        // The poll stands in the chat from here on: a failed write of its row must not fail the card.
        await this.quietly('poll_save_failed', () =>
          store.savePoll({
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
          }),
        );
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
   * `unreadable` when the action is a save whose source message the asker can no
   * longer recall from the card's chat (its chat out of scope, an exec-tier
   * answer without exec rows, gone or aged out), or a forget whose message
   * the asker may no longer make the bot forget from there. Both ask Telegram
   * past the cache. `unchecked` when that could not be answered:
   * a membership lookup or a read failed.
   */
  private async sourceReadable(row: PendingAction, payload: ActionPayload): Promise<'readable' | 'unreadable' | 'unchecked'> {
    if (payload.kind !== 'save_fact' && payload.kind !== 'forget_message') return 'readable';
    const memory = this.options.memory;
    if (!memory) return 'unreadable';
    const asker = { id: row.telegramUserId, tier: 'exec' as const };
    const lookups: LookupLog = { failed: false };
    const opts = { fresh: true, log: lookups };
    try {
      const [sourceChat, sourceMessage] = payload.kind === 'forget_message' ? [payload.chatId, payload.messageId] : [payload.sourceChatId, payload.sourceMessageId];
      // Waits for the source's queued writes, but never long: a stalled edit must not hold the card.
      await Promise.race([memory.settled(sourceChat, sourceMessage), new Promise((resolve) => setTimeout(resolve, SOURCE_WAIT_MS).unref?.())]);
      const source =
        payload.kind === 'forget_message'
          ? await memory.forgettable(asker, row.chatId, payload.conversationId, payload.chatId, payload.messageId, opts)
          : await memory.readable(asker, row.chatId, payload.sourceConversationId, payload.sourceChatId, payload.sourceMessageId, opts);
      if (source !== null) return 'readable';
      return lookups.failed ? 'unchecked' : 'unreadable';
    } catch (error) {
      logError(this.options.logger, error, payload.kind === 'forget_message' ? 'forget_check_failed' : 'save_source_check_failed');
      return 'unchecked';
    }
  }

  /**
   * Writes a confirmed Notion card with the token of its workspace. Before
   * anything is sent the target must still be in the knowledge index with
   * the card's workspace, no email may be in any outbound string (whatever
   * the card held), a property change must find the field as the card
   * showed it (same type, the option still there, the same current value),
   * and a removal or a text change every block as the card showed it.
   * Otherwise nothing is written and the card says why. A write that lands
   * in part (a later request of a multi-request write failed) ends the card
   * as partly written with the page link. The page is re-read into the index
   * afterwards, also after a partial write and when the answer to a write is
   * lost; a failed refresh is logged and
   * never fails the write, and what was written or removed then changes the
   * stored copy too. The log carries the kind, the page id and the
   * outcome, never text.
   */
  private async writeNotion(
    row: PendingAction,
    payload: NotionActionPayload,
  ): Promise<ExecutionResult> {
    const { logger } = this.options;
    // How the stored copy of the page changes when Notion does not give the page back after the write.
    let copy: ((text: string) => string) | undefined;
    let pageId = payload.targetId;
    let pageUrl = payload.targetUrl;
    let partial: { id: string; url: string } | null = null;
    let partly: ExecutionResult['partly'];
    // Whether a write request has gone out, so that the page may differ although the card fails.
    let sent = false;
    try {
      const notion = this.options.notionSources?.find((source) => source.workspace === payload.workspace)?.notion;
      if (!notion) throw new Error('no Notion client for the workspace of this card');
      this.requireKnownTarget(payload);
      const outbound =
        payload.kind === 'notion_create_page'
          ? [payload.title, payload.text]
          : payload.kind === 'notion_append'
            ? [payload.text]
            : payload.kind === 'notion_remove_text'
              ? []
              : payload.kind === 'notion_change_text'
                ? [payload.new]
                : [payload.property, String(payload.value)];
      if (outbound.some((text) => containsEmail(text)) || (payload.kind === 'notion_change_text' && unshownChange(payload.block.text, payload.after) !== null)) throw new Error('emails stay out of Notion');
      try {
        if (payload.kind === 'notion_create_page') {
          sent = true;
          const created = await notion.createPage(payload.targetId, payload.title, textToBlocks(payload.text));
          pageId = created.id;
          pageUrl = created.url;
        } else if (payload.kind === 'notion_append') {
          sent = true;
          await notion.appendBlocks(payload.targetId, textToBlocks(payload.text));
          copy = (text) => `${text}\n${payload.text}`;
        } else if (payload.kind === 'notion_remove_text') {
          const nodes = await this.requireLinesUnchanged(notion, payload);
          // Each line is then read alone, the first one to go last, so that nothing lies between its read and its delete.
          for (const block of [...payload.blocks].reverse()) await this.requireBlockUnchanged(notion, block);
          this.requireKnownTarget(payload);
          const removed = new Set<string>();
          for (const [at, block] of payload.blocks.entries()) {
            let deleting = false;
            try {
              if (at > 0) {
                await this.requireBlockUnchanged(notion, block);
                this.requireKnownTarget(payload);
              }
              sent = deleting = true;
              await notion.deleteBlock(block.id);
            } catch (error) {
              if (at === 0) throw error;
              partly = { gone: at, unclear: deleting && mayHaveLanded(error) };
              partial = { id: payload.targetId, url: payload.targetUrl };
              break;
            }
            removed.add(block.id);
            copy = () => blocksToText(withoutBlocks(nodes, removed));
          }
        } else if (payload.kind === 'notion_change_text') {
          const nodes = await this.requireLinesUnchanged(notion, payload);
          const block = await this.requireBlockUnchanged(notion, payload.block);
          const items = changedRichText(block, payload);
          if (items === null) throw new NotionRejection('changed');
          this.requireKnownTarget(payload);
          sent = true;
          await notion.updateBlockText(payload.block.id, payload.block.type, items);
          copy = () => blocksToText(withBlockText(nodes, payload.block.id, payload.after));
        } else {
          await this.requireFieldUnchanged(notion, payload);
          this.requireKnownTarget(payload);
          sent = true;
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
      // The answer was lost: what the page holds now is read, whether or not the write landed.
      if (sent && mayHaveLanded(error)) await this.refreshNotionPage(payload.workspace, pageId);
      throw error;
    }
    const outcome = partial === null ? 'done' : 'partial';
    logger.info({ event: 'notion_write', kind: payload.kind, pageId, outcome }, `notion write ${outcome}`);
    // Noted before the re-read, so the page is never indexed without what was added being findable in it.
    if (payload.kind === 'notion_append') this.options.knowledge?.noteAdded(pageId, payload.text, this.options.clock());
    // An addition that landed in part is not known line by line; a removal knows which lines are gone.
    await this.refreshNotionPage(payload.workspace, pageId, partial !== null && payload.kind === 'notion_append' ? undefined : copy);
    return partial === null ? { identifier: null, url: pageUrl } : { identifier: null, partial, partly };
  }

  /** The target must be in the knowledge index with the card's workspace; checked again after every await, right before a dispatch. */
  private requireKnownTarget(payload: { targetId: string; workspace: 'DE' | 'UK' }): void {
    const known = this.options.knowledge?.page(payload.targetId, 'all');
    if (!known || known.workspace !== payload.workspace) throw new NotionRejection('page');
  }

  /**
   * Reads the page again and rejects the card unless every block it names is still on it as the card showed it. All are
   * checked before the first is written.
   */
  private async requireLinesUnchanged(
    notion: NotionClient,
    payload: Extract<ActionPayload, { kind: 'notion_remove_text' | 'notion_change_text' }>,
  ): Promise<NotionBlockNode[]> {
    const blocks = payload.kind === 'notion_remove_text' ? payload.blocks : [payload.block];
    const { nodes, cut, skipped } = await readForWrite(notion.pageBlocks(payload.targetId, MAX_EDIT_BLOCKS));
    if (skipped) throw new NotionRejection('unread');
    if (cut || !stillThere(nodes, blocks)) throw new NotionRejection('changed');
    this.requireKnownTarget(payload);
    return nodes;
  }

  /** Reads one block alone, as the last thing before it is written, and rejects the card unless it is as the card showed it. */
  private async requireBlockUnchanged(notion: NotionClient, line: TextLine): Promise<NotionBlock> {
    const block = await readForWrite(notion.getBlock(line.id));
    if (!unchanged(block, line)) throw new NotionRejection('changed');
    return block;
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

  /**
   * Re-reads a written page into the stored knowledge pages and the index, so answers see the change. When Notion does
   * not give the page back, the stored copy is changed as `copy` says instead; its old edit time stays, so the next sync
   * reads the page again.
   */
  private async refreshNotionPage(workspace: 'DE' | 'UK', pageId: string, copy?: (text: string) => string): Promise<void> {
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
      const known = this.options.knowledge?.page(pageId, 'all');
      if (copy === undefined || !known) return;
      await this.quietly('notion_copy_failed', async () => {
        await store.upsertKnowledgePage({ ...known, text: copy(known.text) });
        this.options.knowledge?.load(await store.listKnowledgePages());
      });
    }
  }

  /** Deletes the message of a confirmed forget card, with the forget rule checked again past the cache. */
  private async forget(row: PendingAction, payload: Extract<ActionPayload, { kind: 'forget_message' }>): Promise<ExecutionResult> {
    const memory = this.options.memory;
    if (!memory) throw new Error('a forget card runs only with chat memory');
    const result = await memory.forget({ id: row.telegramUserId, tier: 'exec' }, row.chatId, payload.conversationId, payload.chatId, payload.messageId, { fresh: true });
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
  private async runSave(row: PendingAction, payload: Extract<ActionPayload, { kind: 'save_fact' }>): Promise<CardEnd> {
    const { store, logger } = this.options;
    let outcome: 'done' | 'failed' | 'cancelled' | 'interrupted';
    let end: CardEnd;
    this.dispatched.add(row.id);
    try {
      const saved = await this.save(row, payload);
      if (saved === 'not_running') {
        logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
        return cardEnd({ state: 'interrupted' });
      }
      outcome = saved;
      end = cardEnd({ state: outcome });
      await this.editCard(row, payload, outcome);
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id, end));
    } finally {
      this.dispatched.delete(row.id);
    }
    await this.log(row.telegramUserId, row, payload, outcome, null);
    logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
    return end;
  }

  /**
   * Applies a confirmed register card in one transaction with the action's running -> done. A clash, a vanished
   * entry or a field changed since the card showed it leaves the register untouched and the card failed with its reason.
   */
  private async runPerson(row: PendingAction, payload: Extract<ActionPayload, { kind: 'update_person' }>): Promise<CardEnd> {
    const { store, clock, logger } = this.options;
    let outcome: 'done' | 'failed' | 'interrupted' = 'failed';
    let note: PersonNote | undefined;
    let end: CardEnd;
    this.dispatched.add(row.id);
    try {
      // The card names the person, so a rename since then makes it stale like any other change it did not show.
      const before: Partial<RegisterFields> = payload.personId === null ? {} : { name: payload.personName };
      const after: Partial<RegisterFields> = {};
      let valid = true;
      for (const change of payload.changes) {
        if (change.field === 'country' && change.after !== null && !(REGISTER_COUNTRIES as readonly string[]).includes(change.after)) valid = false;
        (before as Record<string, string | null>)[change.field] = change.before;
        (after as Record<string, string | null>)[change.field] = change.after;
      }
      const resultOf = (state: 'done' | 'failed', cardState: CardEnd): EndedRow => {
        const results = builtResults(logger, () => cardResults(payload, { end: cardState, outcome: state, note }, berlinDate(clock())));
        return { end: cardState, ...(results === null ? {} : { results }) };
      };
      if (valid) {
        try {
          const applied = (await setsOwnCountry(this.options, row.telegramUserId, payload))
            ? 'own_country'
            : await store.applyRegisterChange({ actionId: row.id, personId: payload.personId, before, after, stateKeptFor: this.options.stateKeptFor ?? [], updatedBy: row.telegramUserId, now: clock(), kept: resultOf('done', 'done') });
          if (applied === 'not_running') {
            logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
            return cardEnd({ state: 'interrupted' });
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
          else if (state !== 'running') return cardEnd({ state: 'interrupted' });
        }
      }
      end = cardEnd({ state: outcome, note });
      const kept = outcome === 'done' || (outcome === 'failed' && (await finishKeeping(this.options, row.id, 'failed', resultOf('failed', end))));
      await this.editCard(row, payload, outcome, undefined, note);
      if (!kept) await this.quietly('payload_clear_failed', () => store.clearPayload(row.id, end));
    } finally {
      this.dispatched.delete(row.id);
    }
    await this.log(row.telegramUserId, row, payload, outcome, null);
    logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
    return end;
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
        sourceConversationId: payload.sourceConversationId,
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

  /**
   * The stored row while it is still running with a payload; null otherwise or when it cannot be read. The run asks
   * before it sends anything and ends on null, so a failed read marks the action as unsent.
   */
  private async currentRun(id: string): Promise<PendingAction | null> {
    try {
      const current = await this.options.store.getPending(id);
      return current?.state === 'running' && parsePayload(current.payload) !== null ? current : null;
    } catch (error) {
      logError(this.options.logger, error, 'pending_read_failed');
      this.unsent.add(id);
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
    return row.state === 'expired' ? { toast: toast.expired } : { toast: toast.handled, taken: true };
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
    for (const card of this.deletions?.lapsed() ?? []) await this.dropUndoButton(card.chatId, card.messageId);
    const interrupted = await this.interruptStranded(new Date(now.getTime() - STRANDED_AFTER_MS));
    const purged = await store.purgePending(
      new Date(now.getTime() - RESOLVED_RETENTION_MS),
      new Date(now.getTime() - MAX_ACTION_AGE_MS),
    );
    for (const [id, { postedAt }] of this.drawnFrom) if (postedAt.getTime() <= now.getTime() - MAX_ACTION_AGE_MS) this.drawnFrom.delete(id);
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

  /**
   * running -> interrupted, with the card edit and the audit rows the run did not get to write; false when the row was
   * no longer running, or when the store could not tell what is logged already, so that the next sweep tries again.
   * Unless the run is known to have sent nothing, the change it stopped at was possibly sent, so it is logged
   * unconfirmed. A half-made task for several people is not over: its card
   * goes back to waiting, within its hour, and the next press makes what is missing under the same ids.
   */
  private async interrupt(row: PendingAction, now: Date): Promise<'interrupted' | 'waiting' | false> {
    const { store, logger } = this.options;
    // A cleared payload means the run got as far as editing the card with its real outcome.
    const payload = parsePayload(row.payload);
    if (payload?.kind === 'person_left' && (await this.leavingBegun(row, payload))) return 'interrupted';
    let logged: LoggedStep[];
    let missing: UnloggedChange[];
    try {
      logged = await store.loggedSteps(row.id);
      missing = await this.unlogged(row, payload, logged);
    } catch (error) {
      logError(logger, error, 'interrupt_read_failed');
      return false;
    }
    // The run may have started its Linear call while the store was read.
    if (this.dispatched.has(row.id)) return false;
    const [stoppedAt, ...later] = missing.filter((change) => change.made !== true);
    const stoppedOutcome = OFFICER_CHANGE_KINDS.includes(row.kind) && !this.unsent.has(row.id) ? 'unconfirmed' : 'interrupted';
    const made = missing.filter((change) => change.made === true).map((change) => interruptedEntry(row, now, change, 'done'));
    if (payload !== null && halfMade(payload) && row.expiresAt > now) {
      const sent = stoppedAt === undefined || this.unsent.has(row.id) ? [] : [interruptedEntry(row, now, stoppedAt, stoppedOutcome)];
      return this.waitForRest(row, payload, [...made, ...sent]);
    }
    // The change that was possibly sent is logged last: `Store.openWriteId` takes the latest open id, and among steps
    // of equal content that must be the id Linear may hold.
    const audit = [...made, ...later.map((change) => interruptedEntry(row, now, change, 'interrupted'))];
    if (stoppedAt !== undefined) audit.push(interruptedEntry(row, now, stoppedAt, stoppedOutcome));
    let ended: boolean;
    try {
      ended = await store.interruptPending(row.id, now, audit);
    } catch (error) {
      logError(logger, error, 'interrupt_write_failed');
      return false;
    }
    // Of a run that never started, one line says all there is.
    const places = payload === null || this.unsent.has(row.id) ? undefined : placesAfterStop(payload, logged);
    this.unsent.delete(row.id);
    if (!ended) return false;
    if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'interrupted', undefined, undefined, undefined, places);
    return 'interrupted';
  }

  /** running -> pending for a half-made task: the card offers Try again, and what may have been sent is logged. */
  private async waitForRest(row: PendingAction, payload: BatchPayload, audit: readonly ActionLogEntry[]): Promise<'waiting' | false> {
    const { store, logger } = this.options;
    const waiting: BatchPayload = { ...payload, main: { ...payload.main, tried: true } };
    try {
      if (!(await store.releasePending(row.id, waiting))) return false;
    } catch (error) {
      logError(logger, error, 'interrupt_write_failed');
      return false;
    }
    this.unsent.delete(row.id);
    for (const entry of audit) await this.quietly('action_log_failed', () => store.logAction(entry));
    if (await this.ownerAllowed(row)) await this.showWaiting(row, waiting);
    return 'waiting';
  }

  /**
   * The changes of a stopped run that have no audit row yet, in order, with the ids they were sent with or would have
   * been. All ids are resolved before a row of the recovery is written, so no step takes the id of another one.
   */
  private async unlogged(row: PendingAction, payload: ActionPayload | null, rows: readonly LoggedStep[]): Promise<UnloggedChange[]> {
    const logged = rows.map(({ step }) => step);
    if (payload?.kind !== 'linear_batch') {
      const places = payload === null ? [] : numberedPlaces(payload);
      if (logged.length > 0 && (places.length === 0 || logged.includes(null))) return [];
      if (places.length > 0) return places.flatMap(({ name, team }, index) => (logged.includes(index + 1) ? [] : [{ step: index + 1, linearIdentifier: placeIdentifier(name, team), ids: {} }]));
      return [{ linearIdentifier: payload ? payloadIdentifier(payload) : null, ids: payload ? await writeIdsFor(this.options, row, payload) : {} }];
    }
    // A row without a step is about the whole card: it was cancelled before its first step.
    if (logged.includes(null)) return [];
    const missing: UnloggedChange[] = [];
    if (hasMainTask(payload) && !logged.includes(0)) {
      const main = payload.main?.made;
      const ids = await writeIdsFor(this.options, row, mainTaskPayload(payload));
      missing.push({ step: 0, linearIdentifier: main?.identifier ?? null, ids, ...(main === undefined ? {} : { made: true as const }) });
    }
    for (const [index, step] of payload.steps.entries()) {
      if (logged.includes(index + 1) || isLeftOut(payload, index)) continue;
      // As the run sends it: a part's write is found only by the payload of a part.
      const own = hasMainTask(payload) && step.action === 'create' ? partPayload(payload.askerName, step, payload.main?.made?.id) : stepPayload(payload.askerName, step);
      const ids = await writeIdsFor(this.options, row, own);
      const made = step.action === 'create' ? step.made : undefined;
      missing.push({ step: index + 1, linearIdentifier: step.action === 'create' ? (made?.identifier ?? null) : step.identifier, ids, ...(made === undefined ? {} : { made: true as const }) });
    }
    return missing;
  }

  /** Whether the press had begun its leaving before the stop. It goes on by itself then, so its card shows that and no interruption. */
  private async leavingBegun(row: PendingAction, payload: PersonLeftPayload): Promise<boolean> {
    try {
      const departure = await this.options.leavings?.begunBy(row.id, payload);
      if (departure === undefined || departure === null) return false;
      if (!(await finishKeeping(this.options, row.id, 'done', { end: cardEnd({ state: 'done' }), departure }))) return false;
      await this.log(row.telegramUserId, row, payload, 'done');
      await this.options.leavings?.redraw(departure);
      return true;
    } catch (error) {
      logError(this.options.logger, error, 'interrupt_read_failed');
      return false;
    }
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
  private shownCard(payload: ActionPayload, state: CardState, today: string, created?: CreatedIssue, note?: CardNote, page: BatchPage | undefined = this.pages.pageAt(payload, 0)): { html: string; plain: string; plainPiece: (piece: string) => string } {
    const links = unaskedPolicy(this.options.linkTargets);
    return {
      html: filterLinks(cardText(payload, state, created, today, note, page), links),
      plain: filterPlainLinks(truncate(cardPlain(payload, state, created, today, note, page), TELEGRAM_MAX_TEXT), links),
      plainPiece: (piece) => filterPlainLinks(piece, links),
    };
  }

  /** The link rule for a resolved card: a created meeting's own Meet link, returned by Google, stays as written. */
  private resultPolicy(kind: PendingKind, created?: string): LinkPolicy {
    const policy = unaskedPolicy(this.options.linkTargets);
    if (kind !== 'meeting_create' || created === undefined) return policy;
    return { ...policy, turnUrls: turnLinkSet([created]) };
  }

  /** A resolved card's one-line result, HTML and plain, with the link rule applied. */
  private shownResult(
    payload: ActionPayload,
    state: CardState,
    today: string,
    created?: CreatedIssue,
    note?: CardNote,
    results?: readonly IssuesItemResult[],
    targets?: readonly TargetResult[],
    page: BatchPage | undefined = this.pages.pageAt(payload, 0),
  ): { html: string; plain: string } {
    const links = this.resultPolicy(payload.kind, created?.url);
    return {
      html: filterLinks(cardResultText(payload, state, created, today, note, results, targets, page), links),
      plain: filterPlainLinks(truncate(cardResultPlain(payload, state, created, today, note, results, targets, page), TELEGRAM_MAX_TEXT), links),
    };
  }

  /** A card back to waiting, with its buttons, showing what is still to be made. */
  private async showWaiting(row: PendingAction, payload: BatchPayload): Promise<void> {
    if (row.cardMessageId === null) return;
    const card = this.shownCard(payload, 'pending', berlinDate(this.options.clock()));
    const pages = this.pages.startsOf(payload)?.length ?? 1;
    try {
      const shown = await editHtmlMessage(this.options.api, this.options.logger, row.chatId, row.cardMessageId, card.html, card.plain, { reply_markup: pendingKeyboard(row.id, payload, 0, pages) });
      await this.options.memory?.recordEdit(row.chatId, null, row.cardMessageId, shown);
    } catch (error) {
      logError(this.options.logger, error, 'card_edit_failed');
    }
  }

  /** The step numbers each page of a linear_batch card starts at; null when a single step does not fit a page. */
  batchPageStarts(payload: BatchPayload): number[] | null {
    return this.pages.startsOf(payload);
  }

  private async editCard(
    row: PendingAction,
    payload: ActionPayload,
    state: Exclude<CardState, 'pending'>,
    created?: CreatedIssue,
    note?: CardNote,
    results?: readonly IssuesItemResult[],
    targets?: readonly TargetResult[],
    share?: InviteShare,
  ): Promise<void> {
    if (row.cardMessageId === null) return;
    const today = berlinDate(this.options.clock());
    const card = this.shownResult(payload, state, today, created, note, results, targets);
    const links = [...cardResultLinks(payload, state, created, results), ...(share === undefined ? [] : [{ label: inviteCard.share, url: share.share }])];
    // A reminder that waits for its time can be taken back from its card.
    const replyMarkup =
      payload.kind === 'remind_task' && note === 'nudge_waiting'
        ? { reply_markup: takeBackKeyboard(row.id) }
        : payload.kind === 'delete_tasks' && this.undoable(row.id)
          ? { reply_markup: new InlineKeyboard().text(UNDO_BUTTON, callbackData('un', row.id)) }
          : links.length === 0
            ? undefined
            : { reply_markup: resultKeyboard(links) };
    // One line stands for a list that ended without results: the model still reads what the list held, by the link rule of the card.
    const titles = payload.kind === 'linear_batch' ? batchTitles(payload, state, results, this.pages.pageAt(payload, 0)) : null;
    const remembered = (shown: string): string =>
      titles === null ? resultMemoryText(payload, state, shown, note) : withHeldTitles(shown, filterPlainLinks(titles, unaskedPolicy(this.options.linkTargets)));
    try {
      const shown = await editHtmlMessage(this.options.api, this.options.logger, row.chatId, row.cardMessageId, card.html, card.plain, replyMarkup);
      const memoryText = remembered(shown);
      await this.options.memory?.recordEdit(row.chatId, null, row.cardMessageId, memoryText, cardShownText(payload, memoryText, shown));
    } catch (error) {
      // Whatever Telegram did with the edit, the conversation the model reads holds the outcome in the card's place.
      const memoryText = remembered(card.plain);
      await this.options.memory?.recordEdit(row.chatId, null, row.cardMessageId, memoryText, cardShownText(payload, memoryText, card.plain));
      if (notModified(error)) return;
      logError(this.options.logger, error, 'card_edit_failed');
      try {
        await sendHtmlPart(this.options.api, this.options.logger, row.chatId, card.html, replyMarkup ?? {}, card.plain);
      } catch (sendError) {
        logError(this.options.logger, sendError, 'card_result_send_failed');
      }
    }
  }

  /** The audit row of one place, with its number on a card for several. */
  private logPlace(row: PendingAction, payload: ActionPayload, { name, outcome }: InvitePlaceResult, { team, step }: { team?: string | undefined; step?: number } = {}): Promise<boolean> {
    return this.log(row.telegramUserId, row, payload, outcome === 'already' ? 'done' : outcome, placeIdentifier(name, team), {}, step);
  }

  /** Keeps with a running card for several places what became of those it has got to. */
  private keepPlaced(row: PendingAction, payload: InvitePayload | PeoplePayload, placed: readonly InvitePlaceResult[]): Promise<void> {
    return this.quietly('payload_keep_failed', () => this.options.store.keepPayload(row.id, { ...payload, placed }));
  }

  /** One audit row per invite target (`team:<name>` or `project:<name>`, cut to the column), each with its own outcome; the workspace before it on a card for several. */
  private async logTargets(row: PendingAction, payload: ActionPayload, targets: readonly TargetResult[], place?: { name: string; step: number }): Promise<boolean> {
    let logged = true;
    for (const target of targets) {
      const identifier = `${place === undefined ? '' : `workspace:${place.name} `}${target.target}:${target.name}`.slice(0, MAX_LOGGED_IDENTIFIER_CHARS);
      if (!(await this.log(row.telegramUserId, row, payload, target.outcome === 'failed' || target.outcome === 'unconfirmed' ? target.outcome : 'done', identifier, {}, place?.step))) logged = false;
    }
    return logged;
  }

  private async log(
    telegramUserId: number,
    row: PendingAction,
    payload: ActionPayload | null,
    outcome: ActionOutcome,
    identifier: string | null = payload ? payloadIdentifier(payload) : null,
    ids: WriteIds = {},
    step?: number,
  ): Promise<boolean> {
    try {
      await this.options.store.logAction({ at: this.options.clock(), telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome, actionId: row.id, ...(step === undefined ? {} : { step }), ...ids });
      return true;
    } catch (error) {
      logError(this.options.logger, error, 'action_log_failed');
      return false;
    }
  }
}
