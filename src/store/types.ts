import type { NudgeStore } from '../nudges/types';
import type { MailWatchState } from '../mail/types';
import type { BatchResult } from '../services/batchPages';
import type { EndedRow } from '../services/cardEnd';
import type { TokenCounts } from '../model/cost';
import type { NoteStore } from '../notes/types';
import type { RoutineStore, SkillStore } from '../skills/types';
import type { StickerStore } from '../stickers/types';
import type { ReminderStore } from '../reminders/storeTypes';
import type { DepartureStore } from '../positions/departures';
import type { GroupLeavingStore } from '../positions/groupLeavings';
import type { PositionInviteStore } from '../positions/invites';
import type { PositionRequestStore } from '../positions/requests';
import type { PositionStore } from '../positions/types';
import type { PictureStore } from '../pictures/types';
import type { QuestionStore } from '../questions/types';

/** The last Verify application already handled by the alert job. */
export interface ApplicationCursor {
  lastCreatedAt: Date;
  lastId: string;
  /** True once the applications at or before the cursor were recorded as already sent, exactly once. */
  baselineDone: boolean;
}

export type ApplicationCursorPosition = Pick<ApplicationCursor, 'lastCreatedAt' | 'lastId'>;

export type ApplicationDeliveryStatus = 'pending' | 'sent' | 'denied' | 'forbidden' | 'failed_permanent';

/** One alert owed to one recipient for one application, claimed for a send. */
export interface ApplicationDelivery {
  id: number;
  applicationId: string;
  recipient: number;
  /** Attempts including the claim that returned this row. */
  attempts: number;
  /** Proves the claim: settle and retry change the row only while this token is the current one. */
  leaseToken: string;
}

export interface NewApplicationDelivery {
  applicationId: string;
  recipient: number;
}

/** What one recorded application scan added. */
export interface ApplicationScanResult {
  /** New delivery rows. */
  added: number;
  /**
   * The applications that got their first delivery row, of any recipient, in this call, in the order of the
   * items. Overlapping scans are serialized, so each application is reported by exactly one call.
   */
  firstDelivered: string[];
}

export type PendingKind = 'set_due_date' | 'set_state' | 'assign' | 'add_comment' | 'create_issue' | 'linear_invite' | 'linear_remove' | 'linear_suspend' | 'linear_reactivate' | 'linear_cancel_invite' | 'person_left' | 'update_issue' | 'update_issues' | 'linear_batch' | 'save_fact' | 'forget_message' | 'update_person' | 'notion_create_page' | 'notion_append' | 'notion_remove_text' | 'notion_change_text' | 'notion_update_property' | 'create_poll' | 'close_poll' | 'pin_message' | 'unpin_message' | 'chat_reminder' | 'save_routine' | 'ask_people' | 'withdraw_question' | 'status_round' | 'remind_task' | 'invite_person' | 'change_invite' | 'send_idea' | 'meeting_create' | 'meeting_update' | 'meeting_cancel' | 'delete_tasks';

/** What the action log counts and records: the kinds of cards, and a task the app deletes without a card. */
export type LoggedKind = PendingKind | 'delete_issue';

/**
 * pending -> running -> done | failed | cancelled (the asker lost access) |
 * interrupted (the process stopped mid-run); pending -> cancelled | expired.
 */
export type PendingState = 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired' | 'interrupted';

/** `unconfirmed`: a write was sent, or possibly sent before its process stopped, and its answer is not known, so it may have landed. */
export type ActionOutcome = 'done' | 'failed' | 'cancelled' | 'expired' | 'refused' | 'interrupted' | 'unconfirmed';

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

/** A card of the person's private chat with what its row there is bound to, as the row of an answer is: its content is told by `judgeOrigins`. */
export interface ListedCard extends PendingAction {
  origins: { rank: AnswerRank | null; sourceChatIds?: readonly number[]; originChatId?: number };
}

export type NewPendingAction = Omit<PendingAction, 'cardMessageId' | 'state' | 'claimedAt' | 'resolvedAt'>;

export interface ActionLogEntry {
  at: Date;
  telegramUserId: number;
  kind: LoggedKind;
  linearIdentifier: string | null;
  outcome: ActionOutcome;
  /** The pending action (card) the row is about. */
  actionId?: string;
  /** The step of a linear_batch card, or the place of a card about a person that has several, counted from 1 as the card shows it. */
  step?: number;
  /** The id a new Linear issue or comment was sent with, and the hash of its content; for a deleted issue the id its row is settled by. */
  writeId?: string;
  writeKey?: string;
}

/** The two monthly spend pools: member answers draw from `member`, every other model call from `exec`. */
export type SpendPool = 'exec' | 'member';

export interface UsageEntry extends TokenCounts {
  at: Date;
  pool: SpendPool;
  telegramUserId: number;
  model: string;
  costMicroUsd: number;
}

/**
 * One member request against the daily cap: `counted` is under the cap and
 * was counted; `capped` is the first request over it that day; `silent` is
 * every later one.
 */
export type MemberRequestOutcome = 'counted' | 'capped' | 'silent';

/** The life of one JobRun claim. */
export type JobRunStatus = 'running' | 'failed' | 'finished';

/** Which UzSU Notion workspace a page was synced from. */
export type KnowledgeWorkspace = 'DE' | 'UK';

/** One synced Notion page, the source of the knowledge search index. */
export interface KnowledgePage {
  /** Notion page id. */
  id: string;
  /** The Notion workspace the page belongs to: DE (UzSU Germany) or UK (UzSU UK). */
  workspace: KnowledgeWorkspace;
  title: string;
  url: string;
  text: string;
  /** The page's last edit time in Notion. */
  editedAt: Date;
  /** When this row was last read. */
  syncedAt: Date;
  /**
   * The page's web link when it is published to the web in Notion, else null.
   * Members read only pages with a link, and get this link, never `url`.
   */
  publicUrl: string | null;
}

/** A member of the member chat the door greeted. */
export interface MemberRecord {
  userId: number;
  firstName: string;
  username: string | null;
  joinedAt: Date;
  welcomeMessageId: number;
  reminderDueAt: Date | null;
  reminderClaimedAt: Date | null;
  reminderMessageId: number | null;
  doneAt: Date | null;
  leftAt: Date | null;
}

export interface NewMemberJoin {
  userId: number;
  firstName: string;
  username: string | null;
  joinedAt: Date;
  welcomeMessageId: number;
  reminderDueAt: Date | null;
}

/** One row of the door's cleanup ledger. `userId` is null on rows copied from the Doorman. */
export interface DueDeletion {
  messageId: number;
  deleteAt: Date;
  userId: number | null;
  /** Set on a message that may still become the thanks line: no thanks edit is sent at or after it. Never moved. */
  thanksUntil: Date | null;
}

/**
 * Which conversation of a person's private chat with the bot: the id of a separate one, or null for the main chat,
 * which is the Telegram private chat. Every call that reads or writes stored messages takes it, so rows of one
 * conversation never reach another. It scopes private chats only: rows of a group never carry a conversation, and a
 * read of a group finds them whatever conversation it is asked from.
 */
export type ConversationId = string | null;

/**
 * Whether a thread that names the conversation `parentId` may start from a page made in `madeIn`: made there, or in a
 * thread for which `chatOfPage` (`answerPageChat` of the person) names that chat. The main chat holds back no page.
 */
export async function pageBelongsTo(parentId: ConversationId, madeIn: ConversationId, chatOfPage: () => Promise<string | null>): Promise<boolean> {
  return parentId === null || madeIn === parentId || (await chatOfPage()) === parentId;
}

/** The conversation the rows of a chat are looked up under when asked from `conversationId`: a group's rows carry none. */
export const rowConversation = (chatId: number, conversationId: ConversationId): ConversationId => (chatId > 0 ? conversationId : null);

/** A separate conversation of one person's private chat: started empty (chat) or from an answer (thread). */
export interface Conversation {
  id: string;
  userId: number;
  kind: 'chat' | 'thread';
  title: string;
  /** Only on a thread, at least one of the two: the page and the message of the answer it started from. */
  originPageId: string | null;
  originMessageId: number | null;
  /** Only on a thread: the conversation that answer is in. */
  parentConversationId: ConversationId;
  createdAt: Date;
  lastMessageAt: Date;
  /** The `lastMessageAt` its person has read up to; null before the first read. An older one than `lastMessageAt` means unread messages. */
  seenAt: Date | null;
}

export type NewConversation = Omit<Conversation, 'lastMessageAt' | 'seenAt'>;

/** How long a page of a conversation is given for its answer's row to be stored; without one nobody can reach it. */
export const PAGE_ROW_MS = 60 * 60 * 1000;

/** Which conversations a purge takes for good, whoever they belong to. */
export interface ConversationPurge {
  /** Those deleted at or before this date. */
  deletedUpTo: Date;
  /** Of those not deleted, the ones last written to at or before this date; none without it. */
  idleUpTo?: Date;
  now: Date;
}

/** What a conversation purge removed. */
export interface PurgedConversations {
  conversations: number;
  messages: number;
  pages: number;
}

/**
 * One stored chat message: a text or caption RaisBobo received, or one of
 * its own answers, kept word for word until the daily purge.
 */
export interface ChatMessageRecord {
  chatId: number;
  conversationId: ConversationId;
  /** The forum topic, when the message was in one. */
  threadId: number | null;
  messageId: number;
  /** The Telegram user who sent it; null for a message sent on behalf of a chat. */
  senderId: number | null;
  senderName: string;
  chatTitle: string | null;
  date: Date;
  text: string;
  /** How many times the stored text was edited; set by reads, ignored by writes (a new row starts at 0). */
  revision?: number;
  /** Only on the bot's own answers, and only when written: which exchange the row belongs to. Reads leave it out. */
  answer?: ChatAnswerOf;
  /** Set by `searchChatMessages`: the row is one of the bot's own answers (the stored bot flag, not the sender name). Writes ignore it. */
  bot?: boolean;
  /** Set by `searchChatMessages` and `getChatMessage` on a confirmation card; the first also tells what became of its action, absent once that is no longer kept. Writes ignore both. */
  card?: boolean;
  cardState?: PendingState;
  /** Set by `searchChatMessages` on a row of a separate chat or a thread. Writes ignore it. */
  conversation?: Pick<Conversation, 'kind' | 'title'>;
  /** Set by `getChatMessage` on the bot's own answers: the tier the answer was stored under. Writes ignore it. */
  answerTier?: 'exec' | 'member';
  /** Set by `getChatMessage` on the bot's own answers: the answer's access rank, null on a row written before ranks. Writes ignore it. `searchChatMessages` sets it, the origin group and the source chats only on an answer that has one of the two. */
  answerRank?: AnswerRank | null;
  /** Set by `getChatMessage` on the bot's own answers shown on a page: the page id. Writes ignore it. */
  answerPageId?: string;
  /** Set by `getChatMessage` on the bot's own answers drawn from a page of a group: that group. Writes ignore it. */
  answerOriginChatId?: number;
  /** Set by `getChatMessage` on the bot's own answers drawn from other chats: those chats, never empty. Writes ignore it. */
  answerSourceChatIds?: readonly number[];
  /** Set by `getChatMessage` on the bot's own answers: the message it replied to, its own id when it answered none. */
  answerReplyTo?: number;
  /** On a question row sent as a reply in the web chat: the message it replies to and the quoted text. */
  reply?: ChatReplyRef;
  /**
   * With a quote only: the asker's access rank when the quote was stored, set by the server and never by the client.
   * A context read returns the quote only to a reader who may see answers of that rank now.
   */
  quoteRank?: AnswerRank;
  /** On a question row of the web chat: what it names with "@"; never empty. `getChatMessage` leaves it out. */
  mentions?: readonly MentionPick[];
}

/** What the "@" list of the web chat offers; a runbook is a page whose title says so. */
export const LISTED_KINDS = ['person', 'page', 'runbook', 'team', 'group'] as const;
export type ListedKind = (typeof LISTED_KINDS)[number];
/** What a question may name. A task of one's own is named from its page only, by the id of its Linear issue. */
export const MENTION_KINDS = [...LISTED_KINDS, 'task'] as const;
export type MentionKind = (typeof MENTION_KINDS)[number];

/** One thing a question names with "@", or words to look for, among one kind when it names one. Never a name: that is read again for each reader. */
export type MentionPick = { kind: MentionKind; id: string; quote?: PickQuote } | { kind?: ListedKind; search: string };

/**
 * The words the person selected on the picked page as they asked. Only the server writes it, once it found them on a page
 * that was open to the asker; it is shown only beside its pick and to a reader of at least `rank`, the asker's rank then.
 */
export interface PickQuote {
  text: string;
  rank: AnswerRank;
}

/** A reply as a send of the web chat carries it when it quotes a Notion page, by the page's id; the row keeps the words with the pick of that page. */
export interface PageQuote {
  page: string;
  quote: string;
}

/**
 * The reply a web chat question carries: the id of the message replied to (no foreign key, never read to build a
 * prompt or a history) and the text the asker quoted, trimmed and at most 500 characters. The quote is untrusted user
 * text, kept apart from the question's `text`. Without an id the quote is of the answer the question's thread follows.
 */
export type ChatReplyRef = { messageId: number; quote?: string } | { messageId?: undefined; quote: string };

/** The exchange one of the bot's own rows belongs to: the question it answered and who asked it. */
export interface ChatAnswerOf {
  /** The id of the asker's message the bot answered, in the same chat; the row's own id when it answers none there. */
  replyTo: number;
  askerId: number;
  /** The key space of the exchange: an exec's conversation and a member's are kept apart. */
  tier: 'exec' | 'member';
  /** A confirmation card, not an answer text. */
  card: boolean;
  /** The access rank of the answer: who may still read or post it. */
  rank: AnswerRank;
  /** The answer page the answer was shown on, when it was. */
  pageId?: string;
  /** The group whose page the answer was drawn from, as `PageOrigin.originChatId`. */
  originChatId?: number;
  /** The chats whose files the answer was drawn from, or a summary's chats: its text is given out by `judgeOrigins`. */
  sourceChatIds?: readonly number[];
  /** The sources the answer lists; never empty. */
  sources?: readonly StoredSource[];
}

/** One source kept with an answer's row. With a `pageId` it is a Notion page, shown only to a reader who may read that page now. */
export interface StoredSource {
  title: string;
  url: string;
  pageId?: string;
  /** Where the text of its row cites it, as UTF-16 offsets, rising; absent without a mark, as in every row of a Telegram message. */
  marks?: readonly number[];
  /** The same for the text of the answer's page. */
  pageMarks?: readonly number[];
}

/** One stored message of a chat context read: a person's message or one of the bot's rows. */
export interface ChatContextRow {
  messageId: number;
  date: Date;
  senderId: number | null;
  senderName: string;
  text: string;
  /** One of the bot's own rows. */
  bot: boolean;
  /** A confirmation card among the bot's rows. */
  card: boolean;
  /** What became of that card's action; absent once the action's row is purged, a day after it ended. */
  cardState?: PendingState;
  /** Who asked for that card; absent once the action's row is purged. */
  cardAskerId?: number;
  /** When that action reached its final state; absent while it is open and once its row is purged. */
  cardEndedAt?: Date;
  /** The answer page one of the bot's rows links to; absent when it links to none. */
  pageId?: string;
  /** The access rank of one of the bot's answers; null on a row written before ranks, absent on a person's row. */
  rank?: AnswerRank | null;
  /** The sources stored with one of the bot's answers, not yet judged for the reader (`shownSources`); absent without any. */
  sources?: readonly StoredSource[];
  /** On one of the bot's answers the group it is bound to, as `PageOrigin.originChatId`; absent without one. */
  originChatId?: number;
  /** On one of the bot's answers the chats it was drawn from; absent without any. */
  sourceChatIds?: readonly number[];
  /**
   * Only in a read `forSummary`: the answer is bound to a group, by itself or by its page (a page of a group, of a file of
   * a chat, or a chat summary), or its page is gone and can no longer tell.
   */
  groupBound?: true;
  /** On a person's question row sent as a reply in the web chat; the quote is left out for a reader below its rank. */
  reply?: ChatReplyRef;
  /** Beside a quote of an answer drawn from other chats, the row of that answer: the quote is given only while its text is. */
  quoted?: Pick<ChatContextRow, 'text' | 'rank' | 'originChatId' | 'sourceChatIds'>;
  /** On a person's question row: what it names with "@", not yet read for the reader; absent without any. */
  mentions?: readonly MentionPick[];
  /** On one of the bot's rows the person's reaction, on a person's row Rais's; absent without one. */
  reaction?: string;
}

/** A place in the newest-first order of a chat's messages: by time, then by message id. */
export interface ChatRowCursor {
  date: Date;
  messageId: number;
}

/** The first id the chat id counter gives out; each later one is one higher, and every id stays below zero. */
export const FIRST_ALLOCATED_CHAT_MESSAGE_ID = -2147483647;

/** The running summary of a private conversation. */
export interface ConversationSummary {
  /** Null when nothing before `to` was worth one. */
  text: string | null;
  /** The highest rank among the rows it was made from; `member` without a text. */
  rank: AnswerRank;
  /** The rank of the reader it was written for: rows above it are left out. */
  view: AnswerRank;
  /** It covers the messages before this place. */
  to: ChatRowCursor;
}

/** The right to write the summary of one conversation, held by one call at a time. */
export interface SummaryClaim {
  epoch: number;
  /** The stored start of the history: the summary may cover what stands before it. */
  start: ChatRowCursor;
  summary: ConversationSummary | null;
}

/** The messages of one chat and thread since a date, from every sender, newest first, up to `limit` rows. */
export interface ChatContextQuery {
  chatId: number;
  conversationId: ConversationId;
  threadId: number | null;
  since: Date;
  /** The message being answered right now; it is left out. */
  excludeMessageId: number | null;
  limit: number;
  /** False leaves out the bot's rows stored under the exec tier, for anyone who is not an exec right now. */
  includeExecRows: boolean;
  /** False also leaves out the bot's answers of the officer rank, for anyone who is not an officer or an exec right now. Absent means true. */
  includeOfficerRows?: boolean;
  /** Only the rows after this place in the newest-first order: an earlier time, or the same time and a lower message id. */
  before?: ChatRowCursor;
  /** For the running summary: oldest first, each answer told whether it is `groupBound`. */
  forSummary?: true;
}

/** How several search terms combine: every term, or any of them. */
export type TextMatch = 'all' | 'any';

/**
 * The rows of a private chat a search reads: those of one conversation, or of all of them, the main chat and the threads
 * included. A deleted conversation gives none either way.
 */
export type PrivateRows = 'all' | { only: ConversationId };

/** A chat memory search. Only messages of `chatIds` dated at or after `since` qualify. */
export interface ChatMessageQuery {
  chatIds: readonly number[];
  /** Which rows of the private chats among `chatIds` are searched; the groups among them are searched as ever. */
  privateRows: PrivateRows;
  /** Lowercase letter and digit tokens, each matched as a word prefix; empty matches every text. */
  terms: readonly string[];
  match: TextMatch;
  since: Date;
  until?: Date;
  limit: number;
  /** False leaves out the bot's rows stored under the exec tier, for anyone who is not an exec right now. */
  includeExecRows: boolean;
  /** False also leaves out the bot's answers of the officer rank, for anyone who is not an officer or an exec right now. Absent means true. */
  includeOfficerRows?: boolean;
  /** When given, terms are not required: the rows of these senders qualify, newest first. */
  senderIds?: readonly number[];
  /** Only messages of people that end in a file marker; with no terms every one of them matches. */
  filesOnly?: boolean;
  /** Leaves out the bot's answers drawn from any chat but the one they stand in. */
  ownChatOnly?: boolean;
}

/** Who reads a saved fact: execs only, or members too. */
export type SavedFactVisibility = 'exec' | 'members';

/** A decision or fact an exec saved from a conversation into RaisBobo's own knowledge base. */
export interface SavedFact {
  id: string;
  text: string;
  /** The Telegram id of the exec who pressed save. */
  savedBy: number;
  sourceChatId: number;
  sourceMessageId: number | null;
  sourceChatTitle: string | null;
  /** When the source message was sent. */
  sourceDate: Date;
  savedAt: Date;
  visibility: SavedFactVisibility;
}

export type NewSavedFact = Omit<SavedFact, 'id'>;

/**
 * The save of a confirmed save card: its fact, saved only while the card is
 * still running and its source message is still stored with the revision the
 * card showed, sent at or after `sourceSince`.
 */
export interface ActionFactSave {
  actionId: string;
  fact: NewSavedFact & { sourceMessageId: number };
  sourceConversationId: ConversationId;
  sourceRevision: number;
  sourceSince: Date;
  now: Date;
}

/** saved: the fact is in and the card done; source_gone: nothing saved, the card cancelled; not_running: nothing changed. */
export type ActionFactOutcome = 'saved' | 'source_gone' | 'not_running';

/** A saved fact search; `membersOnly` returns only facts members may read. */
export interface SavedFactQuery {
  terms: readonly string[];
  match: TextMatch;
  membersOnly: boolean;
  limit: number;
  /** When given, only facts saved from this chat. */
  sourceChatId?: number;
}

/** One option of a poll as Telegram last listed it; `addedBy` is the first name of a member who added it after creation. */
export interface PollOptionSnapshot {
  /** Telegram's persistent id of the option; absent on a snapshot stored before ids were kept. */
  persistentId?: string;
  text: string;
  addedBy: string | null;
}

/**
 * Per-option voter counts of a poll, as Telegram last reported them, and the total of distinct voters. `options` is
 * the option list of the same update, in Telegram's current order, so counts and labels always come from one
 * snapshot; it is absent on a poll stored before members could add options, which then falls back to `Poll.options`.
 */
export interface PollTotals {
  counts: number[];
  voters: number;
  options?: PollOptionSnapshot[];
}

/** A poll Rais created. `telegramPollId` is Telegram's poll id, the key of poll and poll_answer updates. */
export interface Poll {
  id: string;
  telegramPollId: string;
  chatId: number;
  threadId: number | null;
  messageId: number;
  question: string;
  options: string[];
  anonymous: boolean;
  multiple: boolean;
  createdBy: number;
  createdAt: Date;
  closedAt: Date | null;
  totals: PollTotals | null;
}

/** A new poll sent by the bot carries the option list Telegram returned when it was sent, so every poll has a snapshot from the start. */
export type NewPoll = Omit<Poll, 'id' | 'closedAt' | 'totals'> & { totals?: PollTotals };

/** One person's current vote on a poll; a retracted vote has no row. */
export interface PollAnswer {
  pollId: string;
  telegramUserId: number;
  optionIds: number[];
  /** Persistent ids of the chosen options, matching `PollOptionSnapshot.persistentId`; empty on a vote stored before they were kept. */
  optionPersistentIds: string[];
  /** The Telegram display name at vote time. */
  voterName: string | null;
  answeredAt: Date;
}

export type ReminderRepeat = 'none' | 'daily' | 'weekly';
export type ReminderTier = 'exec' | 'member';
/** `off`: a private reminder its person switched off, kept to be switched on again. */
export type ReminderStatus = 'active' | 'sent' | 'canceled' | 'missed' | 'off';

/** The job-run keys of the patch notes. */
export const PATCH_NOTE_PREFIX = 'patch-note:';

/** The job-run keys of the group posts about tasks. */
export const REMINDER_POST_PREFIX = 'reminder-post:';

/** The jobs that send at most once: a row still `running` after a stop counts as sent, so the start keeps it. */
export const AT_MOST_ONCE_PREFIXES: readonly string[] = [PATCH_NOTE_PREFIX, REMINDER_POST_PREFIX];

/** How long a claim on a due reminder holds before another tick may take the row again (a crashed tick). */
export const REMINDER_CLAIM_LEASE_MS = 10 * 60 * 1000;

/** A reminder set in a chat: Rais posts `text` there when `dueAt` comes, and again on each repeat. */
export interface ChatReminder {
  id: string;
  chatId: number;
  threadId: number | null;
  createdBy: number;
  createdByTier: ReminderTier;
  text: string;
  dueAt: Date;
  repeat: ReminderRepeat;
  status: ReminderStatus;
  /** Claims taken for the current due time; reset when the reminder is sent or rescheduled. */
  attempts: number;
  claimedAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
}

export type NewChatReminder = Pick<ChatReminder, 'chatId' | 'threadId' | 'createdBy' | 'createdByTier' | 'text' | 'dueAt' | 'repeat' | 'createdAt'>;

export type DevFileKind = 'photo' | 'document' | 'voice' | 'audio' | 'video';

/** A message the owner sent for the development session. */
export interface NewDevMessage {
  createdAt: Date;
  telegramMessageId: number;
  text: string;
  /** The text or caption of the message it replies to. */
  replyText: string | null;
  /** The message's own file, else that of the replied-to message. */
  file: { id: string; kind: DevFileKind } | null;
}

export type IdeaTier = 'exec' | 'officer' | 'member';
export type IdeaStatus = 'new' | 'taken' | 'skipped';

/** What a person sent to the developer. All three go one way, through the idea box. */
export type IdeaKind = 'idea' | 'fault' | 'report';

/** An idea, a fault or a report Rais sent to the developer when its asker pressed the card. */
export interface Idea {
  id: string;
  kind: IdeaKind;
  createdAt: Date;
  askerId: number;
  chatId: number;
  tier: IdeaTier;
  title: string;
  summary: string;
  status: IdeaStatus;
  decidedAt: Date | null;
  /** Null until a digest included the idea. */
  notifiedAt: Date | null;
}

export type NewIdea = Pick<Idea, 'createdAt' | 'askerId' | 'chatId' | 'tier' | 'kind' | 'title' | 'summary'>;

export interface IdeaFilter {
  status?: IdeaStatus;
  /** True: only ideas a digest included. False: only ideas it has not. */
  notified?: boolean;
  /** Only these ideas. */
  ids?: readonly string[];
  /** Which end the limit keeps; default 'newest'. The result is always newest first unless 'oldest', then oldest first. */
  order?: 'newest' | 'oldest';
  limit: number;
}

/** Filters of the active reminders; both given means both must match. */
export interface ReminderFilter {
  chatId?: number;
  createdBy?: number;
}

/**
 * Persistence of the bot. Every state change of a pending action is a
 * conditional update, so a double press or a second process runs an action
 * at most once.
 */
export type RegisterCountry = 'DE' | 'UK' | 'Global';
export const REGISTER_COUNTRIES: readonly RegisterCountry[] = ['DE', 'UK', 'Global'];
/** How a register entry first came in: config/people.json, the Linear users, a confirmation card or Telegram. */
export type RegisterSource = 'people' | 'linear' | 'card' | 'telegram';

export type GroupMembershipStatus = 'member' | 'left';
export type GroupMembershipSource = 'join' | 'leave' | 'message' | 'import';

/** One person's membership of one known group. */
export interface GroupMembership {
  chatId: number;
  telegramId: number;
  status: GroupMembershipStatus;
  firstSeenAt: Date;
  lastSeenAt: Date;
  leftAt: Date | null;
  source: GroupMembershipSource;
}

/** Profile details Telegram or the import gives; only name and username are ever taken from them. */
export interface MembershipProfile {
  name?: string;
  firstName?: string;
  lastName?: string;
  username?: string | null;
}

/** One membership change or presence refresh. */
export interface GroupMembershipEvent {
  chatId: number;
  telegramId: number;
  status: GroupMembershipStatus;
  source: GroupMembershipSource;
  at: Date;
  profile?: MembershipProfile;
  /**
   * Whether a new register entry may be created when none exists for the Telegram id. Team (exec) group events
   * and the import set it; members groups and the door chat only refresh an existing entry.
   */
  allowNewPerson: boolean;
}

/** What one membership event did to the register beyond the membership row; counts only. */
export interface GroupMembershipResult {
  /** Telegram entries that dropped their old username because a curated entry holds the profile's new one. */
  duplicateUsernames: number;
}

export type StructureRoleBranch = 'DE' | 'UK' | 'Global';
export type StructureRoleTeam = 'leadership' | 'operations' | 'infocom' | 'finance-coop' | 'it' | 'strategy' | 'other';
export type StructureRoleLevel = 'chairperson' | 'branch-leadership' | 'executive' | 'head-of-office' | 'officer';

/** One role as the structure extraction found it, before it is stored. */
export interface StructureRoleInput {
  name: string;
  branch: StructureRoleBranch;
  team: StructureRoleTeam;
  role: string;
  level: StructureRoleLevel;
  toConfirm: boolean;
}

/** One stored role of a workspace's Structure page. */
export interface StructureRole extends StructureRoleInput {
  id: string;
  workspace: KnowledgeWorkspace;
  registerPersonId: string | null;
  extractedAt: Date;
  pageEditedAt: Date;
}

/** One forum topic of a group chat; the General topic is thread id 1, named General. */
export interface ForumTopic {
  chatId: number;
  threadId: number;
  name: string;
  updatedAt: Date;
}

/** A topic name to store or update. */
export interface SaveForumTopic {
  chatId: number;
  threadId: number;
  name: string;
  now: Date;
  /** Write only when no row exists for the chat and thread; an existing name stays. */
  keepExisting?: boolean;
}

/** One person asked about their issues in a status round. `threadId` is the topic posted in, 1 for General. */
export interface StatusAsk {
  chatId: number;
  messageId: number;
  threadId: number;
  personTelegramId: number;
  issueIdentifiers: string[];
  askedByTelegramId: number;
  askedAt: Date;
  answeredAt: Date | null;
}

/** A new status ask; it starts unanswered. */
export type NewStatusAsk = Omit<StatusAsk, 'answeredAt'>;

/** The fields of a register entry a card may change. Email and username are stored lowercased. */
export interface RegisterFields {
  name: string;
  telegramUsername: string | null;
  email: string | null;
  country: RegisterCountry | null;
  team: string | null;
  role: string | null;
}

/** What the audit log holds of one step of a card; the step is null for a row about the whole card. */
export interface LoggedStep {
  step: number | null;
  outcome: ActionOutcome;
}

/** `emailBy` of an address that was written while an older build did not keep its writer: it may have been anybody. */
export const EMAIL_WRITER_UNKNOWN = 0;

export interface RegisterPerson extends RegisterFields {
  id: string;
  /** The Linear user id the Linear sync matched or inserted; survives an email edit. */
  linearId: string | null;
  telegramId: number | null;
  /** The Telegram id was attached because its account held the entry's username: it does not prove who the person is. */
  telegramIdByUsername: boolean;
  source: RegisterSource;
  updatedBy: number | null;
  /** Who last wrote the email; null without one ever written, and when a sync or the start wrote it; EMAIL_WRITER_UNKNOWN when nobody knows. */
  emailBy: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A new register entry; every field not given is empty. */
export interface NewRegisterPerson extends Partial<RegisterFields> {
  name: string;
  telegramId?: number | null;
  linearId?: string | null;
  source: RegisterSource;
  now: Date;
}

export interface RegisterQuery {
  /** Part of the name or Telegram username, case-insensitive. */
  text?: string;
  /** Part of the team, case-insensitive. */
  team?: string;
  /** Part of the role, case-insensitive. */
  role?: string;
  country?: RegisterCountry;
  /** Only the entries of these Telegram ids. */
  telegramIds?: readonly number[];
  limit: number;
}

/** What a confirmed card changes: a new entry (personId null, every field in `after`) or the named fields of one. */
export interface RegisterChange {
  actionId: string;
  personId: string | null;
  /** The values to write; a null clears the field. */
  after: Partial<RegisterFields>;
  /** The values the card showed, for an existing entry its name among them; the change applies only while the entry still holds them. */
  before: Partial<RegisterFields>;
  /** The Telegram ids whose reminder state stays under its e-mail when the entry's e-mail changes: config/people.json holds their key. */
  stateKeptFor?: readonly number[];
  updatedBy: number;
  now: Date;
  /** What the action's row holds in place of its payload once the change is made, written with it. */
  kept?: EndedRow;
}

/** The values a fill may set on an entry; `expectEmail` guards an identity attach against a concurrent email edit. */
export type RegisterFill = Partial<RegisterFields> & { telegramId?: number; linearId?: string; expectEmail?: string };

/** The holder of a confirmed position and the Linear account whose address they typed. */
export interface RegisterLink {
  telegramId: number;
  /** The confirmed position the link follows from. */
  positionId: string;
  email: string;
  /** Every account with the address, the one to store first. */
  linearIds: readonly string[];
  /** For a new entry alone. */
  name: string;
  now: Date;
}

/**
 * linked: one entry holds the Telegram id, the address and the Linear id. held: the address or the account belongs to
 * somebody else, or the entry has another one. two: more than one entry could be meant, or another person's form has
 * the address. skipped: the position is no longer confirmed. Nothing changed for the last three.
 */
export type RegisterLinkOutcome = 'linked' | 'held' | 'two' | 'skipped';
export type RegisterUnlinkOutcome = 'undone' | 'kept' | 'none';

/**
 * done: applied and the card's action ended done in the same transaction. not_running: the action was no longer
 * running, nothing changed. conflict: the email, username or name belongs to another entry, or a value breaks the
 * register rules. missing: the entry is gone. stale: a field no longer holds the value the card showed.
 * Nothing changed for the last three.
 */
export type RegisterChangeOutcome = 'done' | 'not_running' | 'conflict' | 'missing' | 'stale';

/** What a person typed into the details form about themselves: a claim, kept apart from the register. */
export interface MemberDetails {
  telegramId: number;
  fullName: string;
  /** Stored lowercased. */
  email: string;
  position: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Which submitted forms to read; every filter given applies, and without one all are read. */
export interface MemberDetailsQuery {
  telegramIds?: readonly number[];
  email?: string;
}

export type NewMemberDetails = Pick<MemberDetails, 'telegramId' | 'fullName' | 'email' | 'position'> & { now: Date };

/** What the details rule judges a person by. */
export interface DetailsStanding {
  /** Whether the person submitted the details form. */
  submitted: boolean;
  /** The register entry of this Telegram id; `beforeDetails` when it existed as the form went live. Null when there is none. */
  register: { beforeDetails: boolean; email: string | null; role: string | null } | null;
}

/** The one connected Google account of Rais (CALENDAR_ACCOUNT_EMAIL). The refresh token is stored only encrypted. */
export interface CalendarAccount {
  /** The admin who connected it; the encrypted token is bound to this id. */
  telegramUserId: number;
  googleEmail: string;
  /** `v1:<iv>:<tag>:<ciphertext>`, bound to `telegramUserId`. */
  refreshTokenEnc: string;
  /** The granted scopes, space-separated, as Google returned them. */
  scopes: string;
  connectedAt: Date;
  updatedAt: Date;
}

/**
 * Pending: inserted before Google is called. Active: Google confirmed the event. Discarding: claimed by cleanup, whose
 * event delete has not been confirmed yet. Cancelled: deleted or never made.
 */
export type CalendarMeetingState = 'pending' | 'active' | 'discarding' | 'cancelled';

/**
 * A meeting Rais created in Google Calendar. Only these events are visible to the meeting tools, and the creator id is
 * the authority for who may change or cancel. No invitee email is stored: Google holds them.
 */
export interface CalendarMeeting {
  id: string;
  /** The Google event id, chosen by Rais before the insert so a lost answer can still be cleaned up. */
  eventId: string;
  title: string;
  startAt: Date;
  endAt: Date;
  /** Null until Google confirms the event. */
  meetLink: string | null;
  /** How many people were invited. */
  inviteeCount: number;
  creatorTelegramId: number;
  /** Where it was asked. */
  chatId: number;
  threadId: number | null;
  createdAt: Date;
  state: CalendarMeetingState;
  /** Rises with every change; a card carries the revision it was posted with. */
  revision: number;
  cancelledAt: Date | null;
}

/** A meeting as it is reserved, before Google is called. */
export type NewCalendarMeeting = Omit<CalendarMeeting, 'meetLink' | 'state' | 'revision' | 'cancelledAt'>;

/** What a change of a meeting rewrites. */
export interface CalendarMeetingChange {
  title: string;
  startAt: Date;
  endAt: Date;
  inviteeCount: number;
}

export interface NewCalendarLinkRequest {
  telegramUserId: number;
  /** Hex SHA-256 of the link secret; the secret itself is never stored. */
  secretHash: string;
  createdAt: Date;
  expiresAt: Date;
}

/** One `/calendar connect` link: opened once at the start route, consumed once at the callback. */
export interface CalendarLinkRequest extends NewCalendarLinkRequest {
  id: string;
  /** Hex SHA-256 of the OAuth state, set when the link is opened. */
  stateHash: string | null;
  /** The PKCE verifier, encrypted like a refresh token. */
  pkceVerifierEnc: string | null;
  consumedAt: Date | null;
  /** Set when a newer link of the same user replaced this one before it was consumed, or a disconnect cancelled it. */
  revokedAt: Date | null;
}

/**
 * The access rank of a bot answer: `exec` answered on the exec path, `officer` on the member path with officer-only
 * data, `member` otherwise. A reader or a poster needs at least this rank right now.
 */
export type AnswerRank = 'exec' | 'officer' | 'member';

/** The tier an answer was produced under; a page opens only for a reader of at least this tier. */
export type PageTier = AnswerRank;

/** A long model answer stored as a page; the id is the only public handle. */
/**
 * What a page holds and the chats it was drawn from. A page drawn from files of chats opens only while its reader may
 * read them all; a summary page names every chat it summarises and opens only while its asker may summarise them all.
 */
export type PageOrigin = ({ kind?: undefined; sourceChatIds?: readonly number[] } | { kind: 'summary'; sourceChatIds: readonly number[] }) & {
  /**
   * The group whose page this was drawn from, by a follow-up or a thread at any distance. It opens only for a current
   * member of that group, as that page does. Not one of `sourceChatIds`: no message of the group was read for it.
   */
  originChatId?: number;
};

export type AnswerPage = PageOrigin & {
  /** 128 random bits in base64url (22 characters). */
  id: string;
  chatId: number;
  askerId: number;
  threadId: number | null;
  requiredTier: PageTier;
  /** Set only by Post to chat: the page opens for the target group, not only its asker. */
  posted: boolean;
  /** The question, cut short; the page title. */
  question: string;
  /** The full model answer, summary and details. */
  markdown: string;
  /** The conversation whose answer it holds; absent for the main chat and groups. Set by writes, left out by reads. */
  conversationId?: string;
  /** Set by a read for a reader: the newest last message date of that reader's own standing threads that started from the page, and of those from short answers under them. */
  threadAt?: Date;
  /** The sources of a posted page, not yet judged for a reader. Any other page has them on its answer's row (`answerPageSources`). */
  sources?: readonly StoredSource[];
  createdAt: Date;
};

/** What is left of a deleted page: its id, its gate (the page's chat, asker and required tier) and when it went. */
export interface AnswerPageTombstone {
  id: string;
  chatId: number;
  askerId: number;
  requiredTier: PageTier;
  /** Set only by Post to chat: the page opens for the target group, not only its asker. */
  posted: boolean;
  deletedAt: Date;
}

/** What one run of the page purge removed. */
export interface AnswerPagePurge {
  pages: number;
  tombstones: number;
}

export interface Store extends ReminderStore {
  /** The notes Rais keeps about each person. */
  readonly notes: NoteStore;
  /** The skills people wrote. */
  readonly skills: SkillStore;
  /** The stickers Rais sends on his own. */
  readonly stickers: StickerStore;
  /** The work Rais does at a set time. */
  readonly routines: RoutineStore;
  /** The questions people send through Rais, and their answers. */
  readonly questions: QuestionStore;
  /** The reminders of tasks people ask Rais to send. */
  readonly nudges: NudgeStore;
  /** Who has which position in which country and team. */
  readonly positions: PositionStore;
  /** What claimed positions need beside themselves: addresses, who was told, the link to Linear. */
  readonly positionRequests: PositionRequestStore;
  /** Positions offered by link; every write that gives or ends one goes through `positions`. */
  readonly positionInvites: PositionInviteStore;
  /** Who is leaving UzSU or has left it, step by step; one starts through `positions`. */
  readonly departures: DepartureStore;
  /** Who left a group of a country where they hold a position, for the one question about it. */
  readonly groupLeavings: GroupLeavingStore;
  /** The picture each person chose for the People page. */
  readonly pictures: PictureStore;
  createPending(action: NewPendingAction): Promise<void>;
  setCardMessage(id: string, messageId: number): Promise<void>;
  /** Removes an action whose card could not be posted. */
  deletePending(id: string): Promise<void>;
  getPending(id: string): Promise<PendingAction | null>;
  /** The action whose card is this message of this chat, or null. */
  getPendingByCardMessage(chatId: number, messageId: number): Promise<PendingAction | null>;
  /**
   * The cards in the person's private chat that run or wait, or that ended or ran out of time after `endedSince`, and
   * were asked for in this conversation, oldest first. The question a card answers tells the conversation: one asked in Telegram is of the main chat, and a card
   * whose web question is not stored, yet or any more, is left out. Cards of a higher rank than the reader's are left out
   * as `chatContext` leaves out their rows. Each comes with the chats its row is bound to, not yet judged for the reader.
   */
  openCards(userId: number, conversationId: ConversationId, endedSince: Date, reader: Pick<ChatContextQuery, 'includeExecRows' | 'includeOfficerRows'>, leftSince?: Date): Promise<ListedCard[]>;
  /**
   * pending -> running when not expired at `now`, stamping the claim time; true when this call won the claim. A `payload`
   * takes the place of the stored one in the same write, so only the press that won decides what runs.
   */
  claimPending(id: string, now: Date, payload?: unknown): Promise<boolean>;
  /**
   * running -> pending, giving back the claim of a run that started nothing, or that could not make all of its card; with
   * `payload` in place of the stored one when given. True when the card waits again.
   */
  releasePending(id: string, payload?: unknown): Promise<boolean>;
  /** Stores what a running card has made so far in place of its payload, so that a run cut off later is read by it. True when the card still runs. */
  keepPayload(id: string, payload: unknown): Promise<boolean>;
  /**
   * Whether a card of this person may still make a part of this main task: one that waits, unexpired, and holds it as
   * made, or one with a main task that runs now.
   */
  partsCardOpen(telegramUserId: number, mainIssueId: string, now: Date): Promise<boolean>;
  /** running -> done | failed | cancelled. The payload is cleared by `clearPayload`, in its own step. */
  finishPending(id: string, outcome: 'done' | 'failed' | 'cancelled', now: Date): Promise<void>;
  /**
   * running -> interrupted, clearing the payload and writing the `audit` rows in the order given, all or nothing; true
   * when this call changed the action. Otherwise no row is written.
   */
  interruptPending(id: string, now: Date, audit?: readonly ActionLogEntry[]): Promise<boolean>;
  /** Running actions claimed at or before `cutoff`, or with no stored claim time. */
  runningClaimedBefore(cutoff: Date): Promise<PendingAction[]>;
  /** Drops the payload of an action, since it can hold comment or issue text. `end` is kept in its place: how the card ended, for a later call. */
  clearPayload(id: string, end?: string): Promise<void>;
  /**
   * running -> done | failed | interrupted in one write that also replaces the
   * payload with how the card ended, what became of each action, and for a long
   * Linear card the finished pages its page buttons show (result lines and
   * titles, never the comment or issue text the payload held). A crash cannot
   * leave a finished row without them. The row's own purge deletes them with it.
   * True when this call changed the row.
   */
  finishWithResult(id: string, outcome: 'done' | 'failed' | 'interrupted', now: Date, result: BatchResult | EndedRow): Promise<boolean>;
  /** What the row of a card that ran keeps, written anew once Undo changed what became of its actions. Its state and times stay. */
  replaceResult(id: string, result: EndedRow): Promise<void>;
  /** pending -> cancelled when not expired at `now`, clearing the payload, with `kept` in its place: how the card ended, and the card that took its place. True when this call changed it. */
  cancelPending(id: string, now: Date, kept?: Pick<EndedRow, 'end' | 'by'>): Promise<boolean>;
  /** pending -> expired when expired at `now`, clearing the payload; true when this call changed it. */
  expirePending(id: string, now: Date): Promise<boolean>;
  /** Pending actions whose time ran out at `now`. */
  duePendingExpiries(now: Date): Promise<PendingAction[]>;
  /**
   * Deletes actions resolved on or before `resolvedBefore`, and any action
   * created on or before `createdBefore` whatever its state. Returns the count.
   */
  purgePending(resolvedBefore: Date, createdBefore: Date): Promise<number>;
  /** The pressed cards of people who left, each with the departure it stands for: those of person_left whose press began or went on with one. */
  leavingCards(): Promise<(Pick<PendingAction, 'id' | 'telegramUserId' | 'chatId' | 'cardMessageId'> & { departure: string })[]>;
  /**
   * Deletes action log rows and usage rows recorded before `before`. Returns
   * the count of each. The monthly budget reads only the current month.
   */
  purgeHistory(before: Date): Promise<{ actionLog: number; usage: number }>;
  logAction(entry: ActionLogEntry): Promise<void>;
  /**
   * The changes of one asker counted against a daily cap: action log rows of
   * these kinds with outcome done or unconfirmed at or after `since`, plus actions of these
   * kinds still running, except `excludeId`. With `countRunning` false the
   * running rows are left out.
   */
  countChanges(query: { telegramUserId: number; since: Date; kinds: readonly LoggedKind[]; excludeId?: string; countRunning?: boolean }): Promise<number>;
  /** Gives the row this person's change was logged under with `writeId` its outcome; writes nothing when there is no such row. */
  settleAction(entry: { telegramUserId: number; writeId: string; outcome: ActionOutcome }): Promise<void>;
  /**
   * The id of this person's latest new issue or comment with this content whose outcome is still open: logged
   * unconfirmed or interrupted at or after `since`, never logged done, and not logged failed after that (Linear refused
   * the id and holds nothing under it). Null when there is none.
   */
  openWriteId(query: { telegramUserId: number; writeKey: string; since: Date }): Promise<string | null>;
  /**
   * The step (null for a row about the whole card) and outcome of every audit row that holds the outcome of a run of
   * this card: done, failed, unconfirmed, interrupted or cancelled. A refused press is no outcome of a run.
   */
  loggedSteps(actionId: string): Promise<LoggedStep[]>;
  recordUsage(entry: UsageEntry): Promise<void>;
  /** Sum of `costMicroUsd` of the usage of one pool recorded at or after `since`. */
  costSince(since: Date, pool: SpendPool): Promise<number>;
  /**
   * Counts one member request for this Telegram id and Berlin date when it
   * stays within `limit`. Over the limit, the first call of the day returns
   * `capped` and marks the day; every later call returns `silent`. Atomic
   * per call, so concurrent requests never exceed the limit or send the
   * over-cap line twice.
   */
  takeMemberRequest(telegramUserId: number, day: string, limit: number): Promise<MemberRequestOutcome>;
  /**
   * Counts one member request exactly as `takeMemberRequest` does below the limit. At the limit it returns `capped` on
   * every call and changes nothing, the over-cap notice flag of the day included: the Telegram chat's one-time notice
   * stays unused. For a caller that shows the limit itself.
   */
  takeMemberRequestQuiet(telegramUserId: number, day: string, limit: number): Promise<'counted' | 'capped'>;
  /** Requests counted for this Telegram id on this Berlin date; counts nothing. */
  memberRequestsUsed(telegramUserId: number, day: string): Promise<number>;
  /**
   * Counts one voice message for this Telegram id and Berlin date when it
   * stays within `limit`; false at the limit. Atomic per call, so concurrent
   * voice messages never exceed the limit.
   */
  takeMemberVoice(telegramUserId: number, day: string, limit: number): Promise<boolean>;
  /** Voice messages counted for this Telegram id on this Berlin date; counts nothing. */
  memberVoiceUsed(telegramUserId: number, day: string): Promise<number>;
  /** Web searches counted for this Telegram id on this Berlin date; counts nothing. */
  webSearchesUsed(telegramUserId: number, day: string): Promise<number>;
  /** Adds `count` web searches (as the API reported them) to this Telegram id and Berlin date; a count of 0 or less changes nothing. */
  addWebSearches(telegramUserId: number, day: string, count: number): Promise<void>;
  /** How many Telegram ids made a member request on this Berlin date. */
  countMemberUsersOn(day: string): Promise<number>;
  /** Deletes the member usage of every date before `beforeDay`; returns the count. */
  pruneMemberUsage(beforeDay: string): Promise<number>;
  /** Deletes the web search counts of every date before `beforeDay`; returns the count. */
  pruneWebSearchUsage(beforeDay: string): Promise<number>;
  /** Stores an unread development message; returns its row id, or null when this Telegram message is already stored. */
  createDevMessage(message: NewDevMessage): Promise<string | null>;
  /** Deletes the development messages read before the date, keeping unread ones; returns the count. */
  pruneDevMessages(before: Date): Promise<number>;
  /** Stores a new idea with status `new` and no digest yet. */
  createIdea(idea: NewIdea): Promise<Idea>;
  /** Ideas matching the filter, newest first (oldest first with order 'oldest', applied before the limit). */
  listIdeas(filter: IdeaFilter): Promise<Idea[]>;
  /** Marks these ideas as included in a digest at `at`. */
  markIdeasNotified(ids: readonly string[], at: Date): Promise<void>;
  /** Decides a `new` idea; false, and no change, when it is missing or already decided. */
  decideIdea(id: string, status: 'taken' | 'skipped', at: Date): Promise<boolean>;
  /** Deletes decided ideas decided before the date, keeping `new` ones; returns the count. */
  purgeIdeas(before: Date): Promise<number>;
  /**
   * Absent -> running: inserts the key. False when any row already exists
   * (another tick, a second process, a failed run, or a finished one).
   */
  claimJobRun(key: string, at: Date): Promise<boolean>;
  /**
   * Failed -> running: one conditional update, so exactly one of several
   * callers wins. False when the key is absent, running or finished.
   */
  retryJobRun(key: string, at: Date): Promise<boolean>;
  /** Running -> finished: the once-per-run guarantee, kept until the row is purged. */
  finishJobRun(key: string, at: Date): Promise<void>;
  /**
   * Absent -> finished for every key in one atomic write; keys that already
   * have a row are left as they are. A crash leaves all of them or none.
   */
  finishJobRuns(keys: readonly string[], at: Date): Promise<void>;
  /** Running -> failed: a later tick of the same slot or day may retry it. */
  failJobRun(key: string): Promise<void>;
  /** The status of the key's row, or null when there is none. */
  jobRunStatus(key: string): Promise<JobRunStatus | null>;
  /**
   * Deletes every `running` row, and only those, except the rows of
   * AT_MOST_ONCE_PREFIXES: their message may already have reached Telegram.
   * At startup nothing is running, so any other such row was cut off by the
   * last stop; `failed` and `finished` rows are state and stay. Returns the count.
   */
  releaseInterruptedJobRuns(): Promise<number>;
  /**
   * Deletes every job row whose key starts with `prefix` and that was claimed
   * before `before`; returns the count. Used for job rows whose claim is only
   * ever read inside their own slot or month.
   */
  pruneJobRuns(prefix: string, before: Date): Promise<number>;
  /** Every synced knowledge page, for the search index. */
  listKnowledgePages(): Promise<KnowledgePage[]>;
  /**
   * Inserts or replaces one page and its text. A row with the same id in the
   * other workspace is never touched: the call writes nothing and returns
   * false. Returns true when the page was written.
   */
  upsertKnowledgePage(page: KnowledgePage): Promise<boolean>;
  /** Deletes pages of one workspace that Notion no longer returns; rows of the other workspace are never touched. */
  deleteKnowledgePages(workspace: KnowledgeWorkspace, ids: readonly string[]): Promise<void>;
  /** The stored read position of a mailbox; null when the watch never ran on it. */
  getMailCursor(label: string): Promise<MailWatchState | null>;
  /** Stores the read position, the owed uids with their counts and the owed round-robin pointer after a mailbox run. */
  setMailCursor(label: string, state: MailWatchState): Promise<void>;
  /** The read position of the application alerts; null before the first run. */
  getApplicationCursor(): Promise<ApplicationCursor | null>;
  /**
   * The one baseline: in one transaction, sets the cursor at `epoch` with baselineDone true and records the
   * suppression rows as already sent. False, and nothing written, when the baseline was already done or the
   * stored position differs from `epoch`.
   */
  beginApplicationAlerts(epoch: ApplicationCursorPosition, suppressed: readonly NewApplicationDelivery[], now: Date): Promise<boolean>;
  /**
   * One scan: the cursor move (when given) and the pending rows in one transaction; a pair that already has a row
   * is ignored. Throws unless the baseline is done. Returns the new row count and the applications whose first
   * delivery row this call wrote.
   */
  recordApplicationScan(items: readonly NewApplicationDelivery[], advanceTo: ApplicationCursorPosition | null, now: Date): Promise<ApplicationScanResult>;
  /**
   * Atomically takes up to `limit` pending rows whose next attempt is due, counts the attempt and pushes
   * their next attempt `leaseMs` ahead, so an overlapping tick or a crashed one cannot send them twice at once.
   * The claim writes a fresh random lease token into the rows and returns it.
   */
  claimApplicationDeliveries(now: Date, limit: number, leaseMs: number): Promise<ApplicationDelivery[]>;
  /** Ends a claimed row; only a row still pending whose lease token matches is changed. */
  settleApplicationDelivery(id: number, leaseToken: string, status: Exclude<ApplicationDeliveryStatus, 'pending'>, errorCode: string | null, now: Date): Promise<void>;
  /** Keeps a claimed row pending for a later attempt; only when the lease token still matches. */
  retryApplicationDelivery(id: number, leaseToken: string, nextAttemptAt: Date, errorCode: string, now: Date): Promise<void>;
  /** The door's row of a member; null when none. */
  findMember(userId: number): Promise<MemberRecord | null>;
  /** A first join or a join that gets the full welcome again: resets done, left and the reminder. */
  saveMemberJoin(join: NewMemberJoin): Promise<void>;
  /** A rejoin of someone who had pressed Done: clears left_at, refreshes the name and writes `removal`, in one transaction. */
  saveMemberRejoin(userId: number, firstName: string, username: string | null, removal: DueDeletion): Promise<void>;
  /** Sets left_at when it is empty and writes `removals` in the same transaction. Returns whether the row changed. */
  markMemberLeft(userId: number, at: Date, removals: readonly DueDeletion[]): Promise<boolean>;
  /** Sets done_at when the member is present and has not pressed Done and writes `removals` in the same transaction. Returns whether it was set. */
  markMemberDone(userId: number, at: Date, removals: readonly DueDeletion[]): Promise<boolean>;
  /** Members present, not done, whose reminder is due and not yet claimed. */
  dueMemberReminders(now: Date): Promise<MemberRecord[]>;
  /**
   * Claims the reminder of a member who is still present and not done, for the row that joined at `joinedAt`
   * and whose reminder is due at `at`. A row replaced by a rejoin has another joinedAt and is not claimed.
   * Returns whether this call got it.
   */
  claimMemberReminder(userId: number, joinedAt: Date, at: Date): Promise<boolean>;
  /** Gives up a claim, only while no reminder message is stored. */
  releaseMemberReminder(userId: number): Promise<void>;
  setMemberReminderMessage(userId: number, messageId: number): Promise<void>;
  /** Members present who have not pressed Done, oldest join first. */
  listPendingMembers(): Promise<MemberRecord[]>;
  /** Deletes the rows of members whose left_at is before `before` and who have no ledger row. Returns how many went. */
  purgeLeftMembers(before: Date): Promise<number>;
  /** Inserts or replaces a ledger row, keyed on the message id. */
  scheduleDeletion(deletion: DueDeletion): Promise<void>;
  findDeletion(messageId: number): Promise<DueDeletion | null>;
  dueDeletions(now: Date): Promise<DueDeletion[]>;
  removeDeletion(messageId: number): Promise<void>;
  /**
   * Stores a conversation, its last message dated at its start, and with `first` its first message in the same
   * transaction. One that stands already under this id stays as it is and takes the message. False, with nothing
   * stored, when the id is a deleted conversation or another person's, or what a thread starts from is gone: its
   * parent, its page or its answer, or the conversation one of these is in is deleted. False too for a page that is not
   * of the parent (`answerPageIn`).
   */
  createConversation(conversation: NewConversation, first?: ChatMessageRecord): Promise<boolean>;
  /** Removes the person's conversation for good when it holds no message. A deleted one stays, so its id starts nothing again. */
  discardEmptyConversation(userId: number, id: string): Promise<void>;
  /** The person's conversation; null for one that is unknown, deleted or another person's. `id` is a UUID. */
  getConversation(userId: number, id: string): Promise<Conversation | null>;
  /** Moves the last message date of the person's conversation forward to `at`, never back. True when the conversation exists and is not deleted. */
  touchConversation(userId: number, id: string, at: Date): Promise<boolean>;
  /** Moves the date up to which the person has seen the conversation forward to `upTo`, never back. */
  seeConversation(userId: number, id: string, upTo: Date): Promise<void>;
  /** The person's conversations that are not deleted, newest last message first, at most `limit`. */
  listConversations(userId: number, limit: number): Promise<Conversation[]>;
  /** How many messages each of these conversations of the person holds; one without any is left out. */
  countConversationMessages(userId: number, ids: readonly string[]): Promise<Map<string, number>>;
  /** Gives the person's conversation a title they chose, which no removal of a question changes. False when there is none. */
  renameConversation(userId: number, id: string, title: string): Promise<boolean>;
  /** Deletes the person's conversation and every thread under it, in one transaction, for `restoreConversation` to undo. False when there is none. */
  deleteConversation(userId: number, id: string, now: Date): Promise<boolean>;
  /** Whether the person's conversation is deleted and not yet gone for good; one that never was is not. */
  conversationDeleted(userId: number, id: string): Promise<boolean>;
  /**
   * Brings back exactly what the delete of this conversation took, when that was after `deletedAfter`. False when there is
   * no such delete, or when the conversation the thread started in, or its page belongs to, is deleted by now. One that
   * holds no message stays deleted.
   */
  restoreConversation(userId: number, id: string, deletedAfter: Date): Promise<boolean>;
  /**
   * Removes conversations for good, with their messages and the pages of their answers. An idle conversation stays while
   * a thread under it, at any depth, does, and so do confirmation cards, which are messages of the main chat.
   */
  purgeConversations(purge: ConversationPurge): Promise<PurgedConversations>;
  /**
   * Removes an answer, or a question with its answers, of the person's private chat for good, with the pages of those
   * answers, the quotes of them and the threads that started from them; those no undo brings back. Confirmation cards
   * stay. The ids of the messages removed, null for a card and for a message that is not in the conversation.
   */
  removeChatMessage(userId: number, conversationId: ConversationId, messageId: number, now: Date): Promise<number[] | null>;
  /**
   * Stores a new chat message; a message already stored (same chat and message id) is left as it is. True when inserted.
   * False, with nothing stored, for a deleted conversation and for an answer to a web chat question that is gone. Rejects a conversation that is not one of the private chat's
   * person, and any conversation on a group row.
   */
  recordChatMessage(message: ChatMessageRecord, shownText?: string | null): Promise<boolean>;
  /**
   * Replaces the text of a stored message after a Telegram edit. Never
   * inserts, so an edit cannot bring back a forgotten or purged message.
   * Every edit adds one to the row's revision and writes `shownText` with the
   * text, null when none is needed. True when a row changed.
   */
  editChatMessage(chatId: number, conversationId: ConversationId, messageId: number, text: string, shownText?: string | null): Promise<boolean>;
  /** The stored message, with `answerTier` when it is one of the bot's own answers; null for one of a deleted conversation. */
  getChatMessage(chatId: number, conversationId: ConversationId, messageId: number): Promise<ChatMessageRecord | null>;
  /**
   * The text the Mini App shows in place of `text` for card rows of this person's own main private chat, by message id.
   * Only for those rows: none for a group, another conversation, a row that is not a card or a row written without one.
   */
  cardShownTexts(userId: number, messageIds: readonly number[]): Promise<Map<number, string>>;
  /** The sources stored with the answer that was shown on this page in this chat, whichever conversation it stands in, not yet judged for a reader; none when its row is gone. */
  answerPageSources(chatId: number, pageId: string): Promise<StoredSource[]>;
  /**
   * The separate chat of this person that holds the answer shown on this page, for an answer inside a thread the chat the
   * thread belongs to. Null for an answer of the main chat, one of another person, and one whose conversation is deleted.
   */
  answerPageChat(userId: number, pageId: string): Promise<string | null>;
  /** Whether this person's thread that names the conversation may start from the page, by `pageBelongsTo`; `createConversation` holds to the same. */
  answerPageIn(userId: number, pageId: string, conversationId: ConversationId): Promise<boolean>;
  /** Whether a stored answer or card replies to this message, in whichever conversation of the chat it stands. */
  chatMessageAnswered(chatId: number, messageId: number): Promise<boolean>;
  /** True when a row was deleted. A conversation whose first question it was takes its title from the next one, unless the person chose it. */
  deleteChatMessage(chatId: number, conversationId: ConversationId, messageId: number): Promise<boolean>;
  /** Sets the one reaction of a stored message, or removes it with null; the revision stays. True when the row exists. */
  setChatReaction(chatId: number, conversationId: ConversationId, messageId: number, reaction: string | null): Promise<boolean>;
  /**
   * Messages of the query's chats dated within its range whose text matches its terms, newest first; without
   * `includeExecRows`, none of the bot's rows stored under the exec tier.
   */
  searchChatMessages(query: ChatMessageQuery): Promise<ChatMessageRecord[]>;
  /**
   * The stored messages of the chat, conversation and thread dated at or after `since`, from every sender, newest first, with
   * empty texts left out. One of the bot's rows whose question is gone (forgotten or purged) is left out too, so
   * forgetting a question drops the answers to it. Without `includeExecRows`, none of the bot's rows stored under
   * the exec tier.
   */
  chatContext(query: ChatContextQuery): Promise<ChatContextRow[]>;
  /** Where the word for word history of a private conversation starts; null before its first turn. A place in the order, which may hold no message any more. */
  historyStart(chatId: number, conversationId: ConversationId): Promise<ChatRowCursor | null>;
  /** Moves that place forward, never back. It goes with its conversation, and in the main chat with `purgeChatMessages`, once it is older than what is kept or no message of the chat is left. */
  setHistoryStart(chatId: number, conversationId: ConversationId, start: ChatRowCursor, at: Date): Promise<void>;
  /**
   * The running summary of the conversation, null without one. It is gone, in the same transaction, once a message before the
   * start of the history or before the end of the summary is deleted or changed, whatever deletes it.
   */
  conversationSummary(chatId: number, conversationId: ConversationId): Promise<ConversationSummary | null>;
  /**
   * Claims the writing of the summary; null while another claim younger than `staleBefore` holds, for a thread, and
   * without a stored start. `discard` throws the stored summary away. Rows read after it are safe to use: a message deleted
   * or changed later ends the claim.
   */
  claimSummary(chatId: number, conversationId: ConversationId, claim: { at: Date; staleBefore: Date; discard: boolean }): Promise<SummaryClaim | null>;
  /** Stores the summary, or with null only gives the claim back; false, with nothing changed, when the claim ended. */
  settleSummary(chatId: number, conversationId: ConversationId, epoch: number, summary: ConversationSummary | null): Promise<boolean>;
  /**
   * An opaque mark of the rows of one conversation of the chat outside topics dated at or after `since`: it changes when a row is added, removed
   * or edited, or its reaction changes.
   */
  chatMark(chatId: number, conversationId: ConversationId, since: Date): Promise<string>;
  /** Deletes every message of the main chats and of groups dated before `before`; returns the count. A conversation's go with it. */
  purgeChatMessages(before: Date): Promise<number>;
  /**
   * The next message id of the chat for a message that does not come through Telegram, in one atomic step: the first
   * is FIRST_ALLOCATED_CHAT_MESSAGE_ID, each later one is one higher, and concurrent calls never get the same id.
   * Rejects once the next id would reach zero. One counter for all conversations of a private chat, so an id names one
   * row of the person whatever conversation it is in.
   */
  allocateChatMessageId(chatId: number): Promise<number>;
  saveFact(fact: NewSavedFact): Promise<SavedFact>;
  /**
   * In one transaction: the card's action running -> done, then the fact,
   * inserted only while its source message is stored with the card's
   * revision, in a conversation that is not deleted; without the source the action ends cancelled instead and
   * nothing is saved. A card's action saves at most one fact.
   */
  saveFactForAction(save: ActionFactSave): Promise<ActionFactOutcome>;
  /** Saved facts whose text matches the query's terms, newest source first. */
  searchSavedFacts(query: SavedFactQuery): Promise<SavedFact[]>;
  /** Register entries matching every given filter, by name; at most `limit`. */
  findRegisterPeople(query: RegisterQuery): Promise<RegisterPerson[]>;
  getRegisterPerson(id: string): Promise<RegisterPerson | null>;
  /** The entry holding this Telegram id, else this Linear id, else this email (matched lowercased); null when none. */
  findRegisterPersonByContact(contact: { telegramId?: number; linearId?: string; email?: string; telegramUsername?: string }): Promise<RegisterPerson | null>;
  /**
   * Entries whose name, username or (unless `email` is false) email equals `key`, case-insensitively; a leading @
   * is ignored. A group lookup passes `email: false` so an address never selects an entry there.
   */
  matchRegisterPeople(key: string, options?: { email?: boolean }): Promise<RegisterPerson[]>;
  getMemberDetails(telegramId: number): Promise<MemberDetails | null>;
  /** Submitted forms, oldest first. */
  listMemberDetails(query?: MemberDetailsQuery): Promise<MemberDetails[]>;
  /** Stores what a person typed about themselves, replacing what they typed before; the first submission's time stays. */
  saveMemberDetails(details: NewMemberDetails): Promise<void>;
  detailsStanding(telegramId: number): Promise<DetailsStanding>;
  /**
   * Claims the note about missing details in one step: true, with the register entry's note time set to `now`, only for
   * an entry from before the form that lacks an email or a role, whose person submitted no form and whose last note is
   * not after `notAfter`. Of two claims at once one is true.
   */
  claimDetailsNote(telegramId: number, now: Date, notAfter: Date): Promise<boolean>;
  /** Entries whose name equals `name` ignoring case and surrounding spaces (lower(btrim(name))), the register's name rule. */
  findRegisterPeopleByName(name: string): Promise<RegisterPerson[]>;
  /**
   * Inserts an entry under the register lock; null when its email, Telegram id, username, Linear id or name
   * (ignoring case and surrounding spaces) already belongs to another entry, or a field breaks the register rules
   * (an @ outside the email, a malformed username).
   */
  insertRegisterPerson(person: NewRegisterPerson): Promise<RegisterPerson | null>;
  /**
   * Fills the fields of an entry that are empty and leaves every other field as it is; a value that would clash
   * with another entry is skipped. Runs under the register lock. When `expectEmail` is given the fill applies
   * only while the entry still holds that email (the one it was matched on). Returns whether anything was written.
   */
  fillRegisterPerson(id: string, fill: RegisterFill, now: Date): Promise<boolean>;
  /**
   * Links a person to their Linear account in one transaction, merging the entry of their Telegram profile into the one
   * that holds the address or the account. The position and the forms of others are read again in it.
   */
  linkRegisterLinear(link: RegisterLink): Promise<RegisterLinkOutcome>;
  /**
   * Takes back what the link made through this invite wrote, after its inviter said "Not them": the entries are as they
   * were before it. kept: something else stands on the entry, nothing changed. none: nothing to take back.
   */
  unlinkRegisterLinear(inviteId: string, now: Date): Promise<RegisterUnlinkOutcome>;
  /**
   * Applies a confirmed card in one transaction with the action's running -> done, under a lock on the entry (a
   * change) after the register lock. A change applies only while every before-value still holds; a name already
   * held by another entry, and any clash, is 'conflict'. When the e-mail of an entry changes, the pause, mutes,
   * snoozes, seen issues, sent reminders and honks kept under the old one move to the new one with it.
   */
  applyRegisterChange(change: RegisterChange): Promise<RegisterChangeOutcome>;
  /** Stores a poll Rais created; a repeated Telegram poll id returns the stored poll unchanged. */
  savePoll(poll: NewPoll): Promise<Poll>;
  findPollByTelegramId(telegramPollId: string): Promise<Poll | null>;
  findPollById(id: string): Promise<Poll | null>;
  /** Polls created in the chat, newest first; at most `limit`. */
  listPollsInChat(chatId: number, limit: number): Promise<Poll[]>;
  /** Stores a vote, replacing the person's earlier one; an empty `optionIds` deletes it (a retracted vote). */
  recordPollAnswer(answer: PollAnswer): Promise<void>;
  /**
   * Stores Telegram's latest per-option counts; `closedAt` marks the poll closed, and an already closed poll keeps its
   * first closing time. An update that does not close the poll never changes a closed poll.
   */
  updatePollTotals(pollId: string, totals: PollTotals, closedAt: Date | null): Promise<void>;
  /** The current votes of a poll, oldest first. */
  pollAnswers(pollId: string): Promise<PollAnswer[]>;
  /**
   * Register names by Telegram id, one lookup for any number of ids; ids with no entry are absent. `confirmed` leaves out
   * the names nobody checked: an entry that is only a Telegram profile, and an account tied to its entry by username alone.
   */
  registerNamesByTelegramId(telegramIds: readonly number[], options?: { confirmed: true }): Promise<Map<number, string>>;
  /**
   * Records one membership event and upserts the person in the register by Telegram id in the same transaction:
   * name and username follow the profile given, never email, Linear id, country, team or role; a username held by
   * another entry is cleared there first. A new entry is created only when the event allows it; otherwise an
   * existing entry is refreshed and an unknown Telegram id leaves the register unchanged. Returns the counts of
   * duplicate usernames dropped.
   */
  recordGroupMembership(event: GroupMembershipEvent): Promise<GroupMembershipResult>;
  /** Membership rows, all or of one chat. */
  listGroupMemberships(chatId?: number): Promise<GroupMembership[]>;
  /** The membership rows of one person, in every chat. */
  listMembershipsOf(telegramId: number): Promise<GroupMembership[]>;
  /** What the person's own private chat questions named with "@", from the newest `questions` that named anything, newest first; deleted conversations are left out. */
  recentMentions(userId: number, questions: number): Promise<MentionPick[]>;
  /** Latest stored chat title of each given chat id that has messages stored; absent when none. */
  chatTitles(chatIds: readonly number[]): Promise<Map<number, string>>;
  /** Roles stored for one workspace, or all when absent. */
  listStructureRoles(workspace?: KnowledgeWorkspace): Promise<StructureRole[]>;
  /**
   * In one transaction replaces the workspace's roles with these and matches each to a RegisterPerson by
   * normalized name (unique match only). Entries of source `telegram` carry a self-chosen profile name and are
   * left out: they neither match a role nor make a name ambiguous. Returns the rows written.
   */
  replaceStructureRoles(
    workspace: KnowledgeWorkspace,
    roles: readonly StructureRoleInput[],
    pageEditedAt: Date,
    extractedAt: Date,
  ): Promise<StructureRole[]>;
  /** Deletes polls created before the date, and their votes with them; returns the count of polls. */
  purgePolls(before: Date): Promise<number>;
  createChatReminder(reminder: NewChatReminder): Promise<ChatReminder>;
  /** Active reminders (claimed or not), soonest first. */
  listActiveChatReminders(filter: ReminderFilter): Promise<ChatReminder[]>;
  /** Cancels an active reminder; `by` limits it to the reminder's creator, null cancels any. True when it was active. */
  cancelChatReminder(id: string, by: number | null): Promise<boolean>;
  /**
   * Atomically claims up to `limit` active reminders due at `now`, soonest first, and counts one more attempt on each.
   * A row is claimed once: a claim younger than REMINDER_CLAIM_LEASE_MS keeps every other tick away.
   */
  claimDueChatReminders(now: Date, limit: number): Promise<ChatReminder[]>;
  /**
   * The four claim completions below act only while the row is still active and still holds the claim taken at
   * `claimedAt`, so a tick that lost its lease never touches a newer claim or a rescheduled row.
   * Gives a claimed reminder back for the next tick; its attempt count stays.
   */
  releaseChatReminder(id: string, claimedAt: Date): Promise<void>;
  /** Records a send: a repeat stays active at `nextDueAt` with its attempts reset, a null `nextDueAt` ends it as sent. */
  markChatReminderSent(id: string, claimedAt: Date, now: Date, nextDueAt: Date | null): Promise<void>;
  /** Moves an active repeat to its next due time without a send. */
  rescheduleChatReminder(id: string, claimedAt: Date, nextDueAt: Date): Promise<void>;
  markChatReminderMissed(id: string, claimedAt: Date): Promise<void>;
  countActiveChatReminders(scope: { chatId: number } | { createdBy: number }): Promise<number>;
  /** The person's own private reminders that may still come: the active ones, and those they switched off. Soonest first. */
  privateReminders(userId: number): Promise<ChatReminder[]>;
  /**
   * Switches one of them off with null, or on again, due at `dueAt`. `gone`: the person has no such reminder in the other
   * state. `full`: their private chat has `limit` active ones already, also when several are switched on at once.
   */
  switchPrivateReminder(userId: number, id: string, dueAt: Date | null, limit: number): Promise<'ok' | 'gone' | 'full'>;
  /** Cancels one of them for good, also one switched off; false when the person has no such reminder. */
  cancelPrivateReminder(userId: number, id: string): Promise<boolean>;
  /**
   * Deletes finished (sent, canceled, missed) reminders created before the date, and with them those switched off whose
   * only time was before it; returns the count.
   */
  purgeChatReminders(before: Date): Promise<number>;
  /** Inserts or updates a forum topic name of a chat; with `keepExisting` an existing row is left as it is. */
  saveForumTopic(topic: SaveForumTopic): Promise<void>;
  /** The stored forum topics of one chat, by thread id. */
  listForumTopics(chatId: number): Promise<ForumTopic[]>;
  /** Stores one status ask, unanswered. */
  createStatusAsk(ask: NewStatusAsk): Promise<StatusAsk>;
  /** The status ask posted as this message of the chat; null when none. */
  findStatusAskByMessage(chatId: number, messageId: number): Promise<StatusAsk | null>;
  /** The status asks of one chat and topic, newest message first. */
  listStatusAsksInThread(chatId: number, threadId: number): Promise<StatusAsk[]>;
  /** Marks an ask answered when the replier is the asked person and it is not yet answered; true when this call marked it. */
  markStatusAskAnswered(chatId: number, messageId: number, personTelegramId: number, at: Date): Promise<boolean>;
  /** Status asks of one chat asked at or after `since`, oldest first. */
  listStatusAsksSince(chatId: number, since: Date): Promise<StatusAsk[]>;
  /** Deletes the status asks asked before `before`; returns how many. */
  purgeStatusAsks(before: Date): Promise<number>;
  /**
   * In one transaction revokes every unconsumed, unrevoked link request of the user and stores this one.
   * Returns the stored row.
   */
  createCalendarLinkRequest(request: NewCalendarLinkRequest): Promise<CalendarLinkRequest>;
  /**
   * Revokes every link request of every user that is not revoked yet, consumed ones included, as of `now`; returns the
   * count. A sign-in already past its callback then cannot save its account (see saveCalendarAccountFromLink).
   */
  revokeCalendarLinkRequests(now: Date): Promise<number>;
  /** The request with this secret hash while it is open: not opened, consumed or revoked, and not expired at `now`. */
  findOpenCalendarLinkRequest(secretHash: string, now: Date): Promise<CalendarLinkRequest | null>;
  /**
   * Marks an open request as opened by setting its state hash and encrypted verifier, once: a conditional update that
   * fails when the row was opened, consumed or revoked meanwhile, or has expired at `now`. True when it was set.
   */
  openCalendarLinkRequest(id: string, stateHash: string, pkceVerifierEnc: string, now: Date): Promise<boolean>;
  /**
   * Consumes the opened request with this state hash, atomically: a conditional update that succeeds once, while the row
   * is unconsumed, unrevoked and not expired at `now`. Returns the row as consumed, or null.
   */
  consumeCalendarLinkRequest(stateHash: string, now: Date): Promise<CalendarLinkRequest | null>;
  /** Deletes link requests created before the date; returns the count. */
  pruneCalendarLinkRequests(before: Date): Promise<number>;
  /** The connected Google account, or null. */
  getCalendarAccount(): Promise<CalendarAccount | null>;
  /** Stores the account as the only one: the table holds one row at most, and this replaces it. */
  saveCalendarAccount(account: CalendarAccount): Promise<void>;
  /**
   * Stores the account from the sign-in of link request `requestId`, in one transaction that locks the request row:
   * false, and nothing stored, when the request is revoked (or gone) at that moment; true when the account was stored.
   */
  saveCalendarAccountFromLink(requestId: string, account: CalendarAccount): Promise<boolean>;
  /** Deletes the account; with `onlyIfToken`, only while it still holds that encrypted token. True when a row was deleted. */
  deleteCalendarAccount(onlyIfToken?: string): Promise<boolean>;
  /**
   * Inserts a meeting as pending. With a quota, in one transaction locked per creator and day start: false, and nothing
   * inserted, when the creator already has `limit` meetings created at or after `since`, whatever their state.
   */
  reserveCalendarMeeting(meeting: NewCalendarMeeting, quota: { limit: number; since: Date } | null): Promise<boolean>;
  /** Makes a pending meeting active with its Meet link; false when it is not pending (cleanup may have claimed it). */
  activateCalendarMeeting(id: string, meetLink: string): Promise<boolean>;
  /** Claims a pending meeting for cleanup (pending to discarding); false when it is not pending (activation won). */
  claimCalendarMeetingDiscard(id: string): Promise<boolean>;
  /** Marks a discarding meeting cancelled once its event is gone; false when it is not discarding. */
  finishCalendarMeetingDiscard(id: string, now: Date): Promise<boolean>;
  getCalendarMeeting(id: string): Promise<CalendarMeeting | null>;
  /** Active meetings ending after `endsAfter`, soonest first; of one creator when given. */
  listCalendarMeetings(query: { endsAfter: Date; creatorTelegramId?: number }): Promise<CalendarMeeting[]>;
  /**
   * Pending and discarding meetings created before the date, oldest first: inserts whose outcome nobody recorded, and
   * cleanups that did not finish.
   */
  listStrandedCalendarMeetings(createdBefore: Date): Promise<CalendarMeeting[]>;
  /**
   * Claims an active meeting still at `revision` for one confirmed change or cancel by raising its revision, before
   * Google is called: every other card of the meeting is stale from then on. False when it moved on or is not active.
   */
  claimCalendarMeeting(id: string, revision: number): Promise<boolean>;
  /** Rewrites an active meeting still at `revision` and raises its revision; false otherwise. */
  updateCalendarMeeting(id: string, revision: number, change: CalendarMeetingChange): Promise<boolean>;
  /** Marks an active meeting cancelled once; false when it is gone, not active or was already cancelled. */
  cancelCalendarMeeting(id: string, now: Date): Promise<boolean>;
  /** Meetings one person created at or after `since`, whatever their state. */
  countCalendarMeetingsCreatedSince(creatorTelegramId: number, since: Date): Promise<number>;
  /**
   * Deletes active and cancelled meetings that ended before the date; returns the count. Pending and discarding rows
   * are kept whatever their age: they name an event cleanup may still have to delete.
   */
  pruneCalendarMeetings(before: Date): Promise<number>;
  /** Stores a new answer page; rejects when the id is taken. */
  createAnswerPage(page: AnswerPage): Promise<void>;
  /** The page, null while the conversation it was made in is deleted; `threadAt` is that of the reader named. */
  getAnswerPage(id: string, readerId?: number): Promise<AnswerPage | null>;
  /** `getAnswerPage` for several ids in one read, in no order; an id it would answer with null is left out. */
  listAnswerPages(ids: readonly string[], readerId?: number): Promise<AnswerPage[]>;
  /** The pages of chat summaries among these ids, in no order; other pages and unknown ids are left out. */
  listSummaryPages(ids: readonly string[]): Promise<AnswerPage[]>;
  /** Deletes a page no one was given a link to (a post that did not go out); leaves no tombstone. */
  deleteAnswerPage(id: string): Promise<void>;
  /** The record of a deleted page, or null when the id was never deleted or its record is gone. */
  getAnswerPageTombstone(id: string): Promise<AnswerPageTombstone | null>;
  /**
   * The page purge, in one transaction: deletes the pages created before `pagesBefore` but those a thread started from,
   * unless they were drawn from other chats, and the pages of a conversation that after PAGE_ROW_MS neither a message
   * nor a thread points to. It writes one tombstone per
   * deleted page at `now` with the page's gate and deletes the tombstones older than `tombstonesBefore`.
   */
  purgeAnswerPages(pagesBefore: Date, tombstonesBefore: Date, now: Date): Promise<AnswerPagePurge>;
}
