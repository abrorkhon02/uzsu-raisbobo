import { createHash } from 'node:crypto';
import { rankReaches, TIER_RANK, type Tier } from '../access';
import { answerTurn, bindsWith, drawnFrom, openFollowUp, openQuoted, privateTurnKey, sameReply, withoutQuote, type AnswerTurnAnswer, type AnswerTurnDeps, type AnswerTurnResult, type ConversationStart, type FollowUpContext, type QuotedAnswer, type SlotClaim } from '../bot/answerTurn';
import { keepAnswer } from '../bot/keepAnswer';
import type { AnswerDelivery } from '../bot/answerDelivery';
import type { ShownWork, WorkStep } from '../bot/liveWork';
import type { CardLookup, OpenCards } from '../services/actions';
import type { PressedCards } from '../services/confirmCards';
import type { FileRefusal } from '../bot/attachments';
import { BURST_MAX_FILES } from '../bot/bursts';
import { DETAILS_MARKER } from '../format/html';
import { unaskedPolicy, withBotUsername, type LinkPolicy } from '../format/links';
import { keptFrom, withoutPlaceholders, withoutUnheld } from '../format/cardAddresses';
import { holdsQuote } from '../format/quotedWords';
import { isReaction } from '../format/reactions';
import { movedMarks, placedMarks } from '../format/citations';
import { shownSources, type ShownSources } from '../format/sources';
import { logError } from '../logger';
import { parsePicks } from '../mentions/picks';
import { isPageId, pageEnd, pageExpired, pageLink } from '../pages/answerPages';
import { CLOSED_ANSWER_LINE, drawnFromChats, judgeOrigins, newDecision, originsJudge, staysWith, type Decision } from '../pages/pageAccess';
import { messageOrigins, rowOrigins } from '../memory/chatMemory';
import type { AnswerPage, ChatContextRow, ChatReplyRef, ChatRowCursor, Conversation, ConversationId, MentionPick, PageOrigin, PageQuote, StoredSource } from '../store/types';
import { isLong } from '../pages/wholeAnswers';
import type { PictureRefusal } from '../pictures/check';
import { pagedRowParts, type SummaryRowPart } from '../summaries/summaryRows';
import { conversationTitle, shownStored, wordsOfStored } from '../conversationTitle';
import { FILE_QUESTION } from '../model/files';
import { hasCodeBlock } from '../format/html';
import type { FeedbackDesk } from '../feedback/desk';
import { COMMAND } from '../feedback/ownership';
import type { Sender } from '../feedback/types';
import { feedbackCalls } from './feedbackCalls';
import { conversationCalls, conversationName, type ConversationAction } from './conversationCalls';
import { Conversations, isMessageId, parseConversation, type NewConversationTarget, type OpenConversation } from './conversations';
import { mentionCalls, type MentionAction } from './mentionCalls';
import { isRoutineAction, routineCalls, type RoutineAction } from './routineCalls';
import { uploadCall, WaitingFiles, type HeldFiles, type UploadInput, type UploadOutcome } from './files';
import { typedBy } from '../notes/said';
import { coverCodes } from '../positions/inviteTelegram';
import { noteLines, type ShownNoteLine } from '../notes/shown';
import type { NoteTextProblem } from '../notes/text';
import type { ShownNoteChange } from '../notes/types';
import { noteCalls, type NoteAction } from './noteCalls';
import { isSettingsAction, settingsCalls, type SettingsAction } from './settingsCalls';
import { isPositionAction, positionCalls, type PositionAction } from './positionCalls';
import { isPeopleAction, peopleCalls, type PeopleAction } from './peopleCalls';
import { isLeavingAction, leavingCalls, type LeavingAction } from './leavingCalls';
import { inviteCalls, isInviteAction, type InviteAction } from './inviteCalls';
import { isPictureAction, pictureCalls, type PictureAction, type PictureInput } from './pictureCalls';
import { isLinkAction, linkCalls, type LinkAction } from './linkCalls';
import { isPageAction, pageCalls, type PageAction } from './pageCalls';
import { isQuestionAction, questionCalls, type Download, type QuestionAction } from './questionCalls';
import { boardCalls } from './boardCalls';
import { Boards } from './boards';
import { isTaskAction, taskCalls, type TaskAction } from './taskCalls';
import { taskEdits } from './taskEdits';
import { shownAnswers, type ShownAnswer } from './shownAnswers';
import { HeldVoices, voiceCall, type VoiceInput, type VoiceOutcome } from './voice';

/** What the web chat routes need; without it they answer 404. */
export interface ChatDeps {
  /** The deps of a web chat turn; `answer.access` is the access every chat route reads. */
  answer: AnswerTurnDeps;
  /** The only path a post's answer takes to Telegram. */
  delivery: Pick<AnswerDelivery, 'deliver' | 'summaryAllowed'>;
  botToken: string;
  /** The rules of feedback; its call is refused without them. */
  feedback?: FeedbackDesk;
  /** The clock for sign-in age, the rate limit and the replay window; defaults to the system clock. */
  now?: () => Date;
}

export type ChatAction = 'send' | 'history' | 'changes' | 'targets' | 'post' | 'confirm' | 'react' | 'unload' | MentionAction | RoutineAction | SettingsAction | TaskAction | PageAction | LinkAction | ConversationAction | NoteAction | QuestionAction | PositionAction | PeopleAction | InviteAction | PictureAction | LeavingAction;

/** The result of one chat call: a body to send, a refusal that answers the one 403 body, the details form that comes first, a request over a limit, a reader whose access could not be checked, a thread whose answer no longer opens, files or a transcript no longer waiting, files refused, a note whose text breaks a rule, or a malformed request. */
/** Nothing can be decided or run now. `crowded`: the person has RUNNING_MAX turns running already. */
export type Busy = { kind: 'busy'; crowded?: true };
export type ChatOutcome = { kind: 'ok'; body: unknown; count?: number } | { kind: 'partial'; count: number } | { kind: 'refused' } | { kind: 'details' } | { kind: 'limited' } | Busy | { kind: 'removed' } | { kind: 'files_gone' } | { kind: 'voice_gone' } | { kind: 'file_refused'; refusal: FileRefusal } | { kind: 'note_refused'; reason: NoteTextProblem } | { kind: 'picture_refused'; reason: PictureRefusal } | { kind: 'bad_request' } | { kind: 'invalid'; fields: readonly string[] } | { kind: 'download'; download: Download };

export interface ChatApi {
  /** `username` is the one Telegram signed, never one of the body. */
  handle(action: ChatAction, userId: number, body: Record<string, unknown>, username?: string | null): Promise<ChatOutcome>;
  /** The call of the feedback pages. Apart from the others, since nothing may be logged of it but its status. */
  feedback(sender: Sender, body: Record<string, unknown>): Promise<ChatOutcome>;
  /** The file behind the one-time address of a question's file. */
  file(key: string): Promise<ChatOutcome>;
  /** Takes one file for a later send of the same person. */
  upload(userId: number, input: UploadInput): Promise<UploadOutcome>;
  /** Stores an own photo in place of the person's picture. */
  picture(userId: number, input: PictureInput): Promise<ChatOutcome>;
  /** Transcribes one recording for a later send of the same person and client id. */
  voice(userId: number, input: VoiceInput): Promise<VoiceOutcome>;
}

/** What a member over the daily request cap gets: nothing was stored, only the limit to show. */
export const LIMIT_BODY = { answer: null, notice: 'limit' } as const;
export const MAX_TEXT_CHARS = 4000;
/** The longest quote a web chat reply carries, measured after trimming. */
export const MAX_QUOTE_CHARS = 500;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const CARD_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const REPLAY_MS = 10 * 60 * 1000;
const REPLAY_MAX = 1000;
/** Posts one person may make into groups within LIMIT_WINDOW_MS. */
export const POST_LIMIT = 10;
/** Reactions one person may set or remove within LIMIT_WINDOW_MS. */
export const REACT_LIMIT = 60;
/** Files one person may upload within LIMIT_WINDOW_MS, refused ones included. */
export const UPLOAD_LIMIT = 30;
/** Recordings one person may send within LIMIT_WINDOW_MS, refused and repeated ones included. */
export const VOICE_LIMIT = 30;
/** Own photos one person may send within LIMIT_WINDOW_MS, refused ones included. */
export const PICTURE_LIMIT = 10;
/** Large photos, and as many calls for the small ones, one person may read within LIMIT_WINDOW_MS. */
export const FACE_LIMIT = 200;
/** Skills one person may save and delete, and switches of what comes by itself, within LIMIT_WINDOW_MS. */
export const SKILL_LIMIT = 60;
/** Changes one person may make to the notes about them on the page within LIMIT_WINDOW_MS. */
export const NOTE_LIMIT = 60;
/** Invites one person may make and share again, both counted together, within LIMIT_WINDOW_MS. */
export const INVITE_LIMIT = 30;
/** Times one person may open the Settings page, and as many the tasks and ask what a link is, within LIMIT_WINDOW_MS. */
export const SETTINGS_LIMIT = 60;
/** Notion pages one person may open, and as many lists, groups and searches of them, within PAGE_WINDOW_MS. */
export const PAGE_LIMIT = 30;
const PAGE_WINDOW_MS = 60_000;
/** Guards against a loop, far above what a person does on a board: reads of a board or a task, and changes of each kind, within TASK_WRITE_WINDOW_MS. */
export const BOARD_LIMIT = 60;
/** The changes of each kind within an hour, and as many looks at boards, which are answered from a copy. */
const BOARD_HOUR_LIMIT = 600;
/** Tasks opened and choices of a task, counted together, within an hour: each asks Linear five times or more. */
const TASK_READ_HOUR_LIMIT = 240;
/** Lists of the own teams within an hour. */
const BOARD_TEAMS_HOUR_LIMIT = 120;
/** Deletions, reminders and tasks handed over that one person may make within TASK_WRITE_WINDOW_MS. */
export const TASK_WRITE_LIMIT = 20;
const TASK_WRITE_WINDOW_MS = 60_000;
/** The same within an hour. */
export const TASK_WRITE_HOUR_LIMIT = 100;
const HOUR_MS = 60 * 60 * 1000;
/** Searches for a person, looks with an access key and changes of cases one person may make on the feedback pages within LIMIT_WINDOW_MS. */
export const FEEDBACK_LIMIT = 60;
/** Answers, ends, resends and card changes of questions one person may make within LIMIT_WINDOW_MS. */
export const QUESTION_LIMIT = 60;
/** Files of questions one person may read or open within LIMIT_WINDOW_MS. */
export const QUESTION_FILE_LIMIT = 200;
/** Conversations of one person, the main chat included, in which a turn may run at once. */
export const RUNNING_MAX = 3;
const LIMIT_WINDOW_MS = 10 * 60 * 1000;
/** How long, and for how many rows, the history can say which send a row came from: a phone may lose a reply and return hours later. */
const ORIGIN_MS = 24 * 60 * 60 * 1000;
const ORIGIN_MAX = 10_000;

interface ReplayEntry {
  at: number;
  /** The day's request slot this send holds; it outlives a failed turn, so a retry of the same send takes no second one. */
  claim: SlotClaim;
  /** The turn's result, still running or kept for replay; undefined once the turn failed, was refused or needs the details form, and a retry runs again. */
  sent: Promise<SentTurn> | undefined;
  /** The conversation the send is in, the one it started included; a retry must name or start the same one. */
  conversationId: ConversationId;
  /** What that conversation started as, when the send started it. */
  start: ConversationStart | undefined;
  /** The answer page the send named to follow up on; a retry must name the same one. */
  pageId: string | undefined;
  /** The answer page the turn followed, named by the send or by the summary it replies to; it is checked again before the result goes back. */
  followed: string | undefined;
  /** What the answer the turn quoted is bound to; it is checked again before the result goes back. */
  quoted: QuotedAnswer | undefined;
  /** The reply as the send carried it; a retry must carry the same one. */
  reply: SentReply | undefined;
  /** The card the send changes; a retry must name the same one. */
  change: string | undefined;
  /** What the send named with "@"; every retry goes with these, whatever it names itself. */
  picks: readonly MentionPick[];
  /** Whether the send asks with the transcript of its recording; a retry must too. */
  voice: boolean;
  /** Set once the turn ended, whatever came of it. */
  ended?: true;
  /** Set once the turn ended with an answer. */
  answered?: boolean;
  /** Set once its question or its answer was removed: neither comes back, from the running turn or a retry. */
  removed?: true;
}

/** One turn to start: its question, and what the replay entry keeps of the send. */
interface Turn {
  /** The page of this send draws the line about waiting questions. */
  drawsMention: boolean;
  key: string;
  userId: number;
  clientId: string;
  text: string;
  claim: SlotClaim;
  held: HeldFiles;
  conversationId: ConversationId;
  start: ConversationStart | undefined;
  /** The conversation is a thread: `followUp` is the answer it started from. */
  thread: boolean;
  pageId: string | undefined;
  followed: string | undefined;
  followUp: FollowUpContext | undefined;
  quoted: QuotedAnswer | undefined;
  reply: SentReply | undefined;
  change: string | undefined;
  /** What the reply quotes is a stored message with somebody else's words, such as a forward. */
  othersText: boolean;
  /** The reply as the turn takes it: without its quote when the quote may not be kept. */
  carried: ChatReplyRef | undefined;
  picks: readonly MentionPick[];
  voice: boolean;
}

/** A turn's result with the final steps of its work, which the page folds above the answer; kept only with the replay entry. */
type SentTurn = AnswerTurnResult & { steps?: WorkStep[] };

/** Where a send's question comes from: the turn it replays, or for a new turn the typed text or the held transcript. */
type Asked = { replayed: Promise<SentTurn>; start: ConversationStart | undefined } | ({ replayed?: undefined } & Pick<Turn, 'text' | 'claim' | 'held'>);

/** Whether a text holds no lone surrogate: String.prototype.isWellFormed (Node 20+), outside the ES2023 lib compiled against. */
const wellFormed = (text: string): boolean => (text as string & { isWellFormed(): boolean }).isWellFormed();

/** The reply of a send: to a message or the answer its thread follows, or words selected on a Notion page. */
type SentReply = ChatReplyRef | PageQuote;

/** A validated reply of a web chat send, or null when the field is malformed (a quote with a lone surrogate included). */
function parseReply(value: unknown): SentReply | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { messageId, page, quote } = value as { messageId?: unknown; page?: unknown; quote?: unknown };
  if (messageId !== undefined && !isMessageId(messageId)) return null;
  // Words of a page are of no message, and are nothing without the words.
  if (page !== undefined && (typeof page !== 'string' || page === '' || messageId !== undefined || quote === undefined)) return null;
  // Without a message it quotes the answer its thread follows, and is nothing without the quote.
  if (quote === undefined) return messageId === undefined ? null : { messageId };
  if (typeof quote !== 'string') return null;
  const trimmed = quote.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUOTE_CHARS || !wellFormed(trimmed)) return null;
  if (page !== undefined) return { page, quote: trimmed };
  return { ...(messageId === undefined ? {} : { messageId }), quote: trimmed };
}

/** What a send replies to: a message by its id, or with a quote alone the answer its thread follows. */
type Named = { reply?: ChatReplyRef; quoted?: QuotedAnswer; othersText?: true; summary?: { id: string } & PageOrigin };

/** A place in the history a request names, undefined when it names none; null when it is malformed. */
function parseCursor(value: unknown): ChatRowCursor | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) return null;
  const { at, id } = value as { at?: unknown; id?: unknown };
  const date = typeof at === 'string' ? new Date(at) : null;
  if (date === null || Number.isNaN(date.getTime()) || typeof id !== 'number' || !Number.isSafeInteger(id)) return null;
  return { date, messageId: id };
}

/** The ids of a send's files, none when the field is missing; null when it is malformed. */
function parseFiles(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > BURST_MAX_FILES || !value.every((id) => typeof id === 'string')) return null;
  return new Set(value).size === value.length ? value : null;
}

/** What a history row says of a summary: that it is one, and the first part of its page, or that the page is closed; neither when that could not be told. */
function summaryFields(part: SummaryRowPart | undefined): { summary?: true; firstPart?: string; closed?: true } {
  if (part === undefined) return {};
  return { summary: true, ...(part.state === 'open' ? { firstPart: part.firstPart } : part.state === 'closed' ? { closed: true } : {}) };
}

const NOTE_ACTIONS: ReadonlySet<string> = new Set<NoteAction>(['notes', 'noteedit', 'notedelete', 'noterestore', 'notesclear', 'noteswitch', 'noteundo']);
const isNoteAction = (action: ChatAction): action is NoteAction => NOTE_ACTIONS.has(action);

/** What an answer did to the notes, as the field of its message; none when it did nothing that still stands. */
function memoryField(changes: readonly ShownNoteChange[] = []): { memory?: ShownNoteLine[] } {
  return changes.length === 0 ? {} : { memory: noteLines(changes) };
}

/** Counts one call by a person; false once `limit` of them fall within the last `windowMs` (LIMIT_WINDOW_MS by default). */
function perPerson(limit: number, windowMs = LIMIT_WINDOW_MS): (userId: number, at: number) => boolean {
  const calls = new Map<number, number[]>();
  return (userId, at) => {
    for (const [user, times] of calls) {
      while (times.length > 0 && at - times[0]! >= windowMs) times.shift();
      if (times.length === 0) calls.delete(user);
    }
    const times = calls.get(userId) ?? [];
    if (times.length >= limit) return false;
    times.push(at);
    calls.set(userId, times);
    return true;
  };
}

/** Counts the calls of one kind about tasks, by the minute and by the hour. */
function taskWrites(minute = TASK_WRITE_LIMIT, hour = TASK_WRITE_HOUR_LIMIT): (userId: number, at: number) => boolean {
  const thisMinute = perPerson(minute, TASK_WRITE_WINDOW_MS);
  const thisHour = perPerson(hour, HOUR_MS);
  return (userId, at) => thisMinute(userId, at) && thisHour(userId, at);
}

/**
 * The web chat calls behind the HTTP routes, for a user already verified from initData. A send runs one web chat turn;
 * the same client id within ten minutes gets the first turn's result without asking the model again, also while the
 * first is still running. The tier is read fresh before the turn and again right before a result is returned, new or
 * replayed: the result goes back only while the user holds at least the rank it was answered in. A refusal is decided on
 * that fresh read, before any failure of the turn is reported. A send takes at most one daily request slot, whatever
 * its retries. A send that names a page it follows up on checks the page's own access rule fresh on every call, replays
 * included, and hands the page's question and Markdown to the model as context; the stored question stays the typed text.
 * A send that replies to a chat summary follows the summary's page the same way.
 * Uploaded files wait in memory for the send that names them and leave when it is answered; a replay needs none.
 * A spoken send carries no text: its question is the transcript held under its client id, with the request slot taken for it. It may
 * name files like a typed one, and the turn gets the words and the files together.
 * Every call but `targets` works in one conversation of the person, the main chat unless it names another, checked against
 * the signed-in person before anything else of the call; a send may start one instead.
 */
export function createChatApi(deps: ChatDeps): ChatApi {
  const { answer } = deps;
  const now = deps.now ?? (() => new Date());
  const replays = new Map<string, ReplayEntry>();
  const mayPost = perPerson(POST_LIMIT);
  const mayReact = perPerson(REACT_LIMIT);
  const mayUpload = perPerson(UPLOAD_LIMIT);
  const mayVoice = perPerson(VOICE_LIMIT);
  const mayNote = perPerson(NOTE_LIMIT);
  const maySkill = perPerson(SKILL_LIMIT);
  const maySettings = perPerson(SETTINGS_LIMIT);
  const boardWrites = () => taskWrites(BOARD_LIMIT, BOARD_HOUR_LIMIT);
  const taskReads = taskWrites(BOARD_LIMIT, TASK_READ_HOUR_LIMIT);
  const mayTask = {
    tasks: perPerson(SETTINGS_LIMIT),
    task: taskReads,
    task_state: boardWrites(),
    task_comment: boardWrites(),
    task_choices: taskReads,
    task_change: boardWrites(),
    task_undo: boardWrites(),
    task_delete: taskWrites(),
    task_teams: perPerson(SETTINGS_LIMIT),
    task_create: boardWrites(),
    task_remind: taskWrites(),
    task_unremind: taskWrites(),
    board_teams: taskWrites(BOARD_LIMIT, BOARD_TEAMS_HOUR_LIMIT),
    board: boardWrites(),
  };
  const mayPage = {
    pages: perPerson(PAGE_LIMIT, PAGE_WINDOW_MS),
    pages_group: perPerson(PAGE_LIMIT, PAGE_WINDOW_MS),
    pages_search: perPerson(PAGE_LIMIT, PAGE_WINDOW_MS),
    notion_page: perPerson(PAGE_LIMIT, PAGE_WINDOW_MS),
  };
  const mayLink = perPerson(SETTINGS_LIMIT);
  const mayPosition = { positions: perPerson(SETTINGS_LIMIT), position_decide: perPerson(SETTINGS_LIMIT), leaving_act: perPerson(SETTINGS_LIMIT) };
  const mayPeople = { people: perPerson(SETTINGS_LIMIT), people_person: perPerson(SETTINGS_LIMIT), people_faces: perPerson(FACE_LIMIT), people_photo: perPerson(FACE_LIMIT) };
  const newLink = perPerson(INVITE_LIMIT);
  const mayInviteCall = { invite_make: newLink, invite_share: newLink, invite_withdraw: perPerson(SETTINGS_LIMIT) };
  const mayPicture = { picture: perPerson(PICTURE_LIMIT), picture_avatar: perPerson(SETTINGS_LIMIT), picture_remove: perPerson(SETTINGS_LIMIT) };
  const mayFeedback = perPerson(FEEDBACK_LIMIT);
  const conversations = new Conversations(answer, now);
  const waiting = new WaitingFiles(() => now().getTime());
  const mayQuestion = perPerson(QUESTION_LIMIT);
  const mayQuestionFile = perPerson(QUESTION_FILE_LIMIT);
  const questions = questionCalls({ answer, waiting, now, mayChange: (userId) => mayQuestion(userId, now().getTime()), mayRead: (userId) => mayQuestionFile(userId, now().getTime()) });
  const voices = new HeldVoices(() => now().getTime());

  /** The client id of the send each row came from, by "<user>:<row>", oldest first: a page that lost the reply finds its send again. */
  const origins = new Map<string, { at: number; clientId: string }>();
  const cameFrom = (userId: number, clientId: string, messageId: number): void => {
    const at = now().getTime();
    for (const [key, origin] of origins) {
      if (at - origin.at < ORIGIN_MS && origins.size < ORIGIN_MAX) break;
      origins.delete(key);
    }
    origins.set(`${userId}:${messageId}`, { at, clientId });
  };

  /** The conversation of every send whose turn has not ended, by person. */
  const running = new Map<number, ConversationId[]>();
  /**
   * Whether a turn in this conversation would be one more than a person may have running. One in a conversation already
   * busy waits for the turn there and adds none. The main chat is busy with a turn from Telegram too.
   */
  const crowded = (userId: number, conversationId: ConversationId): boolean => {
    const busy = new Set(running.get(userId));
    if (answer.lock.busy(privateTurnKey(userId, null))) busy.add(null);
    return !busy.has(conversationId) && busy.size >= RUNNING_MAX;
  };
  /** Counts a turn until `ended` settles. */
  const countRunning = (userId: number, conversationId: ConversationId, ended: Promise<unknown>): void => {
    const own = running.get(userId) ?? [];
    running.set(userId, [...own, conversationId]);
    const leave = (): void => {
      const left = [...(running.get(userId) ?? [])];
      left.splice(left.indexOf(conversationId), 1);
      if (left.length === 0) running.delete(userId);
      else running.set(userId, left);
    };
    ended.then(leave, leave);
  };

  const holdsKey = async (texts: readonly string[]): Promise<boolean> => (await deps.feedback?.holdsKey(texts)) ?? false;
  const { calls: fieldCalls, picksNow, rowPicks, rowSkills } = mentionCalls({ answer, holdsKey, mayChange: (userId) => maySkill(userId, now().getTime()) });
  const routines = routineCalls({ answer, holdsKey, mayChange: (userId) => maySkill(userId, now().getTime()) });
  const notes = noteCalls({ answer, now, holdsKey, mayChange: (userId) => mayNote(userId, now().getTime()) });
  const settings = settingsCalls({ answer, mayCall: (userId) => maySettings(userId, now().getTime()) });
  const boards = new Boards(answer.tasks.linear, answer.clock);
  const taskDeps = { answer, boards, mayCall: (action: TaskAction, userId: number) => mayTask[action](userId, now().getTime()) };
  const edits = taskEdits(taskDeps);
  const taskActions = { ...taskCalls({ ...taskDeps, stateMoved: edits.stateMoved }), ...edits.calls, ...boardCalls(taskDeps) };
  const pageActions = pageCalls({ answer, mayCall: (action, userId) => mayPage[action](userId, now().getTime()) });
  const linkActions = linkCalls({ answer, mayCall: (userId) => mayLink(userId, now().getTime()) });
  const positions = positionCalls({ answer, mayCall: (action, userId) => mayPosition[action](userId, now().getTime()) });
  const people = peopleCalls({ answer, mayCall: (action, userId) => mayPeople[action](userId, now().getTime()) });
  const mayLeaving = { leaving_card: perPerson(SETTINGS_LIMIT), leaving_press: perPerson(SETTINGS_LIMIT), leaving_view: perPerson(FACE_LIMIT), leaving_tasks: perPerson(SETTINGS_LIMIT), leaving_hand: taskWrites() };
  const leavings = leavingCalls({ answer, mayCall: (action, userId) => mayLeaving[action](userId, now().getTime()) });
  const invitations = inviteCalls({ answer, mayCall: (action, userId) => mayInviteCall[action](userId, now().getTime()) });
  const pictures = pictureCalls({ answer, mayCall: (action, userId) => mayPicture[action](userId, now().getTime()) });
  const feedback = deps.feedback === undefined ? null : feedbackCalls({ answer, desk: deps.feedback, now, mayCall: (userId) => mayFeedback(userId, now().getTime()) });
  const calls = conversationCalls({
    answer,
    conversations,
    now,
    feedback: feedback !== null,
    holdsKey,
    removed: (userId, messageIds) => {
      for (const messageId of messageIds) {
        const entry = replays.get(`${userId}:${origins.get(`${userId}:${messageId}`)?.clientId}`);
        if (entry !== undefined) entry.removed = true;
      }
    },
    startedBy: (userId) => {
      const own = `${userId}:`;
      const at = now().getTime();
      return new Map(
        [...replays].flatMap(([key, entry]) =>
          key.startsWith(own) && entry.start !== undefined && entry.conversationId !== null && at - entry.at < REPLAY_MS
            ? [[entry.conversationId, { clientId: key.slice(own.length), running: entry.ended !== true }] as const]
            : [],
        ),
      );
    },
  });

  const prune = (at: number): void => {
    for (const [key, entry] of replays) {
      if (at - entry.at < REPLAY_MS) break;
      replays.delete(key);
    }
    while (replays.size >= REPLAY_MAX) {
      const oldest = replays.keys().next();
      if (oldest.done === true) break;
      replays.delete(oldest.value);
    }
  };

  /**
   * What a reply may carry, judged by the stored row it names in the conversation the call names: the quote is the
   * client's word. A summary shown without a row, or whose page is gone, leaves nothing to tell it by, so a quote is then
   * dropped unless the row itself holds it. Of an answer shown whole the page must hold the quote; in a separate chat or a
   * thread the row must when the page does not open for this person now. While that cannot be told the quote stays as sent.
   * An answer drawn from other chats, page or not, is quoted only while those are proven open to this person: `quoted` is
   * what the new answer takes on from it.
   * `summary` is the summary page the row shows.
   */
  const repliedTo = async (userId: number, conversationId: ConversationId, reply: ChatReplyRef, origin: FollowUpContext | undefined, decision: Decision): Promise<Named> => {
    // The answer a thread follows was read fresh, under its own access rule, as the thread was opened.
    if (reply.messageId === undefined) return origin !== undefined && reply.quote !== undefined && holdsQuote(origin.markdown, reply.quote) ? { reply } : {};
    const row = await answer.store.getChatMessage(userId, conversationId, reply.messageId);
    if (row === null) return { reply: withoutQuote(reply) };
    const page = row.answerPageId === undefined ? null : await answer.store.getAnswerPage(row.answerPageId);
    // The page of a summary decides for its row, below and as the question follows it.
    const judged = page?.kind === 'summary' ? undefined : await openQuoted(answer, userId, { row, page }, decision);
    // A row that names no chat is open to its reader whatever became of its page, whose text `pagedRowParts` judges.
    if (typeof judged === 'string' && drawnFromChats(messageOrigins(row))) return { reply: withoutQuote(reply) };
    const quoted = typeof judged === 'object' ? { quoted: judged } : {};
    // A quote is stored and read by the model, so an address that only the page showed, on a card, stays out of it.
    const words = reply.quote === undefined || row.answerTier === undefined ? reply : { ...reply, quote: withoutUnheld(reply.quote, row.text) };
    if (row.answerPageId === undefined) return { reply: words, ...quoted, ...(row.bot === true || typedBy(row, userId) ? {} : { othersText: true as const }) };
    const parts = page === null ? undefined : await pagedRowParts(answer, userId, [{ messageId: reply.messageId, bot: true, pageId: page.id, text: row.text }], now, decision);
    const text = parts?.whole.get(reply.messageId);
    const inPart = page !== null && conversationId === null && (text === undefined || isLong(text));
    const kept = inPart || parts?.unproven.has(reply.messageId) === true || (reply.quote !== undefined && holdsQuote(text ?? row.text, reply.quote)) ? reply : withoutQuote(reply);
    return page?.kind === 'summary' ? { reply: kept, summary: page } : { reply: kept, ...quoted };
  };

  const runSend = ({ key, userId, drawsMention, clientId, text, claim, held, conversationId, start, thread, pageId, followed, followUp, quoted, othersText, reply, change, carried, picks, voice }: Turn): Promise<SentTurn> => {
    // The work of the turn leaves the board when it ends, so the steps are taken from its own status for the response.
    const live = answer.work.open(userId, conversationId);
    const sent = answerTurn(answer, { live, userId, conversationId, ...(drawsMention ? { drawsMention: true as const } : {}), ...(start === undefined ? {} : { start }), ...(thread ? { thread: true as const } : {}), senderName: '', text, claim, files: held.files, picks, onRow: (messageId) => cameFrom(userId, clientId, messageId), ...(voice ? { voice: true as const } : {}), ...(followUp === undefined ? {} : { followUp }), ...(carried === undefined ? {} : { reply: carried }), ...(reply !== undefined && 'page' in reply ? { pageQuote: reply } : {}), ...(quoted === undefined ? {} : { quoted }), ...(othersText ? { othersText: true as const } : {}), ...(change === undefined ? {} : { change }) }).then((result): SentTurn => {
      const steps = live.steps();
      return steps === undefined ? result : { ...result, steps };
    });
    countRunning(userId, conversationId, sent);
    const entry: ReplayEntry = { at: now().getTime(), claim, sent, conversationId, start, pageId, followed, quoted, reply, change, picks, voice };
    // Deleted first so the entry moves to the newest position, which the pruning relies on.
    replays.delete(key);
    replays.set(key, entry);
    // A turn that failed, was refused, could not be decided or waits for the details form is not replayed, but the slot it took stays with the key.
    const release = (): void => {
      if (replays.get(key) === entry) entry.sent = undefined;
    };
    sent.then(
      (outcome) => {
        entry.ended = true;
        if (outcome.kind === 'refused' || outcome.kind === 'busy' || outcome.kind === 'details' || outcome.kind === 'failed' || outcome.kind === 'file_refused') release();
        entry.answered = outcome.kind === 'answered' && outcome.unanswered !== true;
        // The conversation now stands: what is left of the send belongs to it.
        if (start !== undefined && outcome.kind === 'answered') held.moveTo(conversationId);
        held.release(entry.answered);
      },
      () => {
        entry.ended = true;
        release();
        held.release(false);
      },
    );
    return sent;
  };

  /** The entry of a send that may still be retried. */
  const standing = (key: string, at: number): ReplayEntry | undefined => {
    const entry = replays.get(key);
    return entry !== undefined && at - entry.at < REPLAY_MS ? entry : undefined;
  };

  /** The slot a recording heard again carries on: that of its own spoken send, while that send is not answered. */
  const spokenClaim = (key: string): SlotClaim | undefined => {
    const entry = standing(key, now().getTime());
    return entry?.voice === true && entry.answered !== true ? entry.claim : undefined;
  };

  /**
   * The question of a send, or the outcome that ends it before any turn. A new question comes back at once and not as a
   * promise: the caller must record its turn before a second send of the same client id can look for it. `waitsIn` is
   * the conversation its files were sent for, `runsIn` the one its turn runs in, and `spoken` what was heard for a spoken
   * send, null when that is gone.
   */
  const askedBy = (userId: number, waitsIn: ConversationId, runsIn: ConversationId, current: ReplayEntry | undefined, typed: string, fileIds: string[], spoken: ReturnType<HeldVoices['heard']> | undefined): Asked | ChatOutcome | Promise<Asked | ChatOutcome> => {
    /** `otherwise`, unless the person holds no tier: then the refusal. */
    const unlessRefused = async <T>(otherwise: T): Promise<T | ChatOutcome> => ((await answer.access.tier(userId, { fresh: true })).kind === 'none' ? { kind: 'refused' } : otherwise);
    // A replay is checked at entry like a new send, before it waits on the turn it repeats.
    if (current?.sent !== undefined) return unlessRefused({ replayed: current.sent, start: current.start });
    // Before the files are held and a request slot is taken; no await comes between this and the start of the turn.
    if (crowded(userId, runsIn)) return unlessRefused<ChatOutcome>({ kind: 'busy', crowded: true });
    // Asked before the files are held: a send that stops here holds nothing.
    if (spoken === null) return unlessRefused<ChatOutcome>({ kind: 'voice_gone' });
    const held = waiting.hold(userId, waitsIn, fileIds);
    if (held === null) return unlessRefused<ChatOutcome>({ kind: 'files_gone' });
    if (spoken === undefined) return { text: typed, claim: current?.claim ?? { counted: false }, held };
    return { text: spoken.transcript, claim: current?.claim ?? spoken.claim, held };
  };

  /** Seen up to the last message date `row` was read with. A mark that fails costs neither the answer nor the history. */
  const markSeen = (userId: number, row: Conversation): Promise<void> =>
    answer.store.seeConversation(userId, row.id, row.lastMessageAt).catch((error: unknown) => logError(answer.logger, error, 'conversation_not_seen'));

  const send = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    // Before anything of it is kept or read, as in Telegram.
    coverCodes(body);
    const { clientId, pageId } = body;
    const voice = body.voice === true;
    if (body.voice !== undefined && (!voice || body.text !== undefined)) return { kind: 'bad_request' };
    const text = voice ? '' : body.text;
    if (typeof text !== 'string' || typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return { kind: 'bad_request' };
    if (pageId !== undefined && (typeof pageId !== 'string' || !isPageId(pageId))) return { kind: 'bad_request' };
    const starts = body.new !== undefined;
    // Without `new`, a page is followed up on in the main chat only, and a message starts nothing.
    if (!starts && ((pageId !== undefined && body.conversation !== undefined) || body.messageId !== undefined)) return { kind: 'bad_request' };
    const reply = parseReply(body.reply);
    if (reply === null) return { kind: 'bad_request' };
    const fileIds = parseFiles(body.files);
    if (fileIds === null || (fileIds.length > 0 && pageId !== undefined)) return { kind: 'bad_request' };
    const sentPicks = parsePicks(body.mentions);
    if (sentPicks === null) return { kind: 'bad_request' };
    const { change } = body;
    // A change is words typed in the field of a card, and nothing else goes along with them.
    if (change !== undefined && (typeof change !== 'string' || !CARD_ID.test(change) || voice || fileIds.length > 0 || sentPicks.length > 0 || reply?.quote !== undefined)) return { kind: 'bad_request' };
    const typed = text.trim();
    if ((typed.length === 0 && fileIds.length === 0 && !voice) || typed.length > MAX_TEXT_CHARS) return { kind: 'bad_request' };
    // Everything asked before the turn is one decision; the turn asks again when it begins and before it stores the answer.
    const decision = newDecision(answer);
    const target: OpenConversation | NewConversationTarget | ChatOutcome = starts ? await conversations.begin(userId, clientId, body, decision) : await conversations.open(userId, body.conversation, decision);
    if ('kind' in target) return target;
    // An access key would join its anonymous case to the person who writes it here: nothing of the message is kept or read by the model.
    // The turn asks with the transcript looked at here, and never with one that is heard after it.
    const waitsIn = starts ? null : target.id;
    const spoken = voice ? voices.heard(userId, waitsIn, clientId) : undefined;
    const words = (spoken?.transcript ?? typed).trim();
    // The command of the feedback form is for neither the chat nor the model: the page opens the form with the words behind it.
    const places = deps.feedback === undefined ? [] : await deps.feedback.placesOf(words);
    const taken = places === null || places.length > 0 ? 'access_key' : feedback !== null && COMMAND.test(words) ? 'feedback' : null;
    if (taken !== null) {
      if (voice) voices.letGo(userId, clientId);
      return (await answer.access.tier(userId, { fresh: true })).kind === 'none' ? { kind: 'refused' } : { kind: 'ok', body: { state: taken, ...(taken === 'access_key' && !voice && places !== null ? { keys: places } : {}) } };
    }
    const { id: conversationId, origin } = target;
    if (origin !== undefined && fileIds.length > 0) return { kind: 'bad_request' };
    const followedPage = starts ? undefined : pageId;
    // The conversation a reply is in is the one the call names; a conversation it starts has no messages yet.
    const named = reply === undefined || 'page' in reply ? undefined : await repliedTo(userId, 'start' in target ? target.start.parentConversationId : conversationId, reply, origin, decision);
    const summary = named?.summary;
    // A thread always follows the answer it started from. Elsewhere a follow-up names the page it continues, and a reply to
    // a summary follows the summary's page, unless the send names another page or carries files. The page's own access
    // rule decides, fresh on every send, replays included.
    const followsSummary = summary !== undefined && origin === undefined && fileIds.length === 0 && (followedPage === undefined || followedPage === summary.id);
    const wanted = followedPage ?? (followsSummary ? summary.id : undefined);
    const opening = wanted === undefined ? undefined : await openFollowUp(answer, userId, wanted, now, decision);
    const opened = typeof opening === 'string' ? undefined : opening;
    // Only a page the send names itself refuses it; a reply to a summary that no longer opens is an ordinary question without the quote.
    if (opened === undefined && followedPage !== undefined) return { kind: 'refused' };
    // The quote of a summary goes along only with a question that follows it, or a thread under a summary of the same chats.
    // That of an answer drawn from other chats goes along only when the new answer can be bound to all it is drawn from.
    const quotable = summary === undefined ? named?.quoted === undefined || bindsWith(named.quoted, origin ?? opened) : (followsSummary && opened !== undefined) || (origin?.kind === 'summary' && drawnFrom(summary, origin));
    const carried = named?.reply === undefined || quotable ? named?.reply : withoutQuote(named.reply);
    const quoted = carried?.quote === undefined ? undefined : named?.quoted;
    const followed = opened === undefined ? undefined : wanted;
    let followUp = origin ?? opened;
    /** The refusal of this send: a thread whose answer closed on the way says so to its person. */
    const refusal = async (): Promise<ChatOutcome> => {
      if (starts || conversationId === null) return { kind: 'refused' };
      const again = await conversations.open(userId, conversationId);
      return 'kind' in again ? again : { kind: 'refused' };
    };
    const key = `${userId}:${clientId}`;
    const at = now().getTime();
    prune(at);
    const current = standing(key, at);
    // A retry repeats the send it retries: in another conversation, naming another page, or none where one was named, changing another card, or typing what was spoken, is a different request.
    if (current !== undefined && (current.conversationId !== conversationId || current.pageId !== followedPage || current.voice !== voice || current.change !== change || !sameReply(current.reply, reply))) {
      // A send that joined a thread deleted since now names another one; it is refused as any repeat of a deleted one.
      const gone = current.conversationId !== null && (await answer.store.conversationDeleted(userId, current.conversationId));
      return { kind: gone ? 'refused' : 'bad_request' };
    }
    if (current?.removed === true) return { kind: 'refused' };
    const picks = current?.picks ?? sentPicks;
    const found = askedBy(userId, waitsIn, conversationId, current, typed, fileIds, spoken);
    const asked = found instanceof Promise ? await found : found;
    if ('kind' in asked) return asked;
    const { replayed } = asked;
    // A replay is judged by the page its own turn followed, which may have closed, or opened, since.
    if (replayed !== undefined && current?.followed !== followed) {
      if (current?.followed !== undefined) return { kind: 'refused' };
      followUp = origin;
    }
    const start = asked.replayed !== undefined ? asked.start : 'start' in target ? { ...target.start, title: target.title ?? conversationTitle(asked.text) } : undefined;
    let result: SentTurn;
    try {
      result = await (asked.replayed ?? runSend({ key, userId, drawsMention: body.mentionLine === true, clientId, text: asked.text, claim: asked.claim, held: asked.held, conversationId, start, thread: origin !== undefined, pageId: followedPage, followed, followUp, quoted, othersText: named?.othersText === true && carried?.quote !== undefined, reply, change, carried, picks, voice }));
    } catch (error) {
      // A caller who lost access gets the refusal, not the server error of the turn that failed on the way.
      if ((await answer.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
      throw error;
    }
    if (result.kind === 'refused') return refusal();
    // Nothing of a turn that could not be decided is shown; the same send may be repeated, by anyone not proven without access.
    if (result.kind === 'busy') return (await answer.access.provenTier(userId, { fresh: true }))?.kind === 'none' ? refusal() : { kind: 'busy' };
    // Deleted since its turn decided, or since the send this one repeats: the answer went with the conversation.
    const standsIn = result.kind === 'answered' ? await conversations.find(userId, conversationId ?? undefined) : undefined;
    if (standsIn === null || replays.get(key)?.removed === true) return { kind: 'refused' };
    // Access lost during the turn or since it ran keeps the result back, new or replayed. The tier, and for a summary the scope
    // over every chat it discloses, are read together and judged once both have settled. A new follow-up answered by its turn
    // was decided there once (page, then rank, closed by the expiry check) and is delivered as decided; nothing kept after
    // it is taken back. A replay is a new read of a delivered answer, so it is judged against the page again here, and
    // refused without a write.
    const decided = followUp !== undefined && replayed === undefined && result.kind === 'answered';
    let sources: ShownSources = {};
    if (result.kind === 'answered' && result.answer !== null && result.answer.sources.length > 0) {
      const { sources: listed, marks } = result.answer;
      sources = { sources: listed, ...(marks === undefined ? {} : { marks }) };
    }
    let mentions = result.kind === 'answered' ? result.question.mentions : undefined;
    if (!decided) {
      // What a replayed answer follows or quotes is judged first, so the rank read below is the last read and no lower one follows it.
      const pageOpen = replayed === undefined || ((await followUp?.verdictNow()) ?? 'open') === 'open';
      const read = replayed === undefined || !pageOpen ? [] : [await current?.quoted?.verdictNow(), result.kind === 'answered' ? await result.cardsNow?.() : undefined];
      if (read.includes('closed')) return refusal();
      // As on the first send: the answer may still be open, so the same send may be repeated.
      if (read.includes('unknown')) return (await answer.access.provenTier(userId, { fresh: true }))?.kind === 'none' ? refusal() : { kind: 'busy' };
      const [tier, scoped] = await Promise.all([
        answer.access.tier(userId, { fresh: true }),
        result.kind !== 'answered' || result.summary === undefined ? true : deps.delivery.summaryAllowed({ kind: 'summary', originId: userId, ...result.summary }),
      ]);
      if (!rankReaches(tier.kind, result.rank) || !scoped || !pageOpen || followUp?.expired() === true) return refusal();
      // Judged for its first reading by the turn; a page may have closed to its reader since.
      if (replayed !== undefined && result.kind === 'answered' && tier.kind !== 'none') {
        const { answer: answered, question } = result;
        [sources, [mentions]] = await Promise.all([answered === null ? {} : sourcesNow(userId, conversationId, tier.kind, answered.id), picksNow(userId, tier.kind, [question.kept ?? []])]);
      }
    }
    // The refusal above is decided first: a turn that failed is a server error only for a caller who still holds its rank.
    if (result.kind === 'failed') throw result.error;
    if (result.kind === 'details') return { kind: 'details' };
    if (result.kind === 'file_refused') return { kind: 'file_refused', refusal: result.refusal };
    // Over the daily cap: nothing was stored, so there is no question to show, only the limit.
    if (result.kind === 'limit') return { kind: 'ok', body: LIMIT_BODY };
    const answerRow = result.answer;
    const memory = await memoryNow(userId, result.memory, replayed !== undefined);
    const shown = answerRow === null ? {} : await shownNow(userId, conversationId, answerRow);
    if (shown.whole !== undefined && answerRow !== null && answerRow.ofSummary !== true) {
      const { kind } = await answer.access.tier(userId, { fresh: true });
      sources = kind === 'none' ? {} : await sourcesNow(userId, conversationId, kind, answerRow.id, shown.whole);
    }
    return {
      kind: 'ok',
      body: {
        question: { id: result.question.id, at: result.question.at.toISOString(), ...(mentions === undefined || mentions.length === 0 ? {} : { mentions }), ...(result.question.reaction === undefined ? {} : { reaction: result.question.reaction }) },
        ...(result.told === undefined ? {} : { told: { ...result.told, at: result.told.at.toISOString() } }),
        answer:
          answerRow === null
            ? null
            : {
                id: answerRow.id,
                at: answerRow.at.toISOString(),
                markdown: answerRow.markdown,
                ...shown,
                ...(answerRow.pageId === undefined ? {} : { pageId: answerRow.pageId }),
                ...(answerRow.ofSummary === true ? { summary: true } : {}),
                ...(answerRow.unsaved === true ? { unsaved: true } : {}),
                ...sources,
                ...memory,
              },
        // No answer to stand under: the notes were changed all the same.
        ...(answerRow === null ? memory : {}),
        ...(answerRow === null || result.mention === undefined ? {} : { mention: result.mention }),
        ...(result.dropped === undefined ? {} : { dropped: result.dropped }),
        ...(result.notice === undefined ? {} : { notice: result.notice }),
        ...(result.steps === undefined ? {} : { steps: result.steps }),
        ...(start === undefined || conversationId === null ? {} : { conversation: { id: conversationId, kind: start.kind, title: start.title, ...('joined' in target ? { joined: true as const } : {}) } }),
        // Rais could only give his fixed line: the page sends nothing by itself on top of it.
        ...(result.unanswered === true ? { unanswered: true } : {}),
        // Asked now and not at the turn: a replay comes later, when the files may be gone.
        ...(result.unanswered === true && fileIds.length > 0 && waiting.has(userId, fileIds) ? { filesKept: true } : {}),
        // The page offers the transcript as typed text; the server asks nothing again.
        ...(result.unanswered === true && voice ? { wordsKept: true } : {}),
      },
    };
  };

  /** Gives up one of the user's files, or without an id all those sent for the conversation. */
  const unload = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { fileId } = body;
    if (fileId !== undefined && typeof fileId !== 'string') return { kind: 'bad_request' };
    if ((await answer.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
    const target = await conversations.find(userId, body.conversation);
    if (target === null) return { kind: 'refused' };
    if (fileId === undefined) waiting.removeAll(userId, target.id);
    else waiting.remove(userId, fileId);
    return { kind: 'ok', body: { state: 'unloaded' } };
  };

  const workShown = (userId: number, conversationId: ConversationId): { work?: ShownWork } => {
    const work = answer.work.of(userId, conversationId);
    return work === null ? {} : { work };
  };

  /**
   * What an open conversation compares to learn of a change: the mark of its newest state, and whether a turn of this
   * conversation, for the main chat from Telegram or the web, is under way, with the work it shows and the cards that wait
   * or run, or ended a short time ago. The turn is read first, so one that ends in between already has its rows in the mark. The cards are part of the
   * mark: a card is a row of the main chat, whichever conversation asked for it. `cardsUnknown` stands in for the cards when
   * Telegram could not be asked who may see them. `decide` gives the decision a card drawn from other chats is judged on.
   */
  const chatState = async (userId: number, conversationId: ConversationId, tier: Exclude<Tier['kind'], 'none'>, lookup: CardLookup, decide: () => Decision): Promise<{ answering?: true; work?: ShownWork; cards?: NonNullable<OpenCards['cards']>; leavings?: OpenCards['leavings']; cardsUnknown?: true; mark: string }> => {
    const turn = { ...(answer.lock.busy(privateTurnKey(userId, conversationId)) ? { answering: true as const } : {}), ...workShown(userId, conversationId) };
    const { cards, leavings, mark: shown } = await answer.openCards(userId, conversationId, tier, lookup, originsJudge(decide, userId));
    const mark = await answer.memory.dmMark(userId, conversationId, tier);
    return {
      ...turn,
      ...(cards === null ? { cardsUnknown: true as const } : cards.length === 0 ? {} : { cards }),
      ...(leavings === undefined ? {} : { leavings }),
      mark: shown === '' ? mark : createHash('sha256').update(`${mark}:${shown}`).digest('base64url').slice(0, 22),
    };
  };

  /** Stored sources judged for this reader and against the text above them, as every read returns them. */
  const sourcesFor = (stored: readonly StoredSource[], reader: Exclude<Tier['kind'], 'none'>, text: string, places: 'marks' | 'pageMarks' = 'marks'): ShownSources =>
    shownSources(stored, { tier: reader === 'exec' ? 'exec' : 'member', memberPage: answer.memberPage }, text, places);

  /** The sources of the rows of one read, by message id; an answer drawn from other chats lists them only while it is open to the reader. `shown` has the page's text of rows shown whole. */
  const rowSources = async (userId: number, rows: readonly ChatContextRow[], reader: Exclude<Tier['kind'], 'none'>, decision: Decision, shown: ReadonlyMap<number, ShownAnswer> = new Map()): Promise<Map<number, ShownSources>> => {
    const judge = originsJudge(() => decision, userId);
    const listed = await Promise.all(
      rows.map(async (row) => {
        const page = shown.get(row.messageId)?.whole;
        const sources = page === undefined ? sourcesFor(row.sources ?? [], reader, row.text) : sourcesFor(row.sources ?? [], reader, page, 'pageMarks');
        const open = sources.sources !== undefined && (await judge(rowOrigins(row))) === 'open';
        return open ? [[row.messageId, sources] as const] : [];
      }),
    );
    return new Map(listed.flat());
  };

  /** The sources of one stored answer as a read of its conversation lists them now; a failed read costs the sources, never the answer. */
  const sourcesNow = async (userId: number, conversationId: ConversationId, reader: Exclude<Tier['kind'], 'none'>, messageId: number, whole?: string): Promise<ShownSources> => {
    try {
      const shown = await conversations.shownAnswer(userId, conversationId, reader, messageId);
      return shown === null ? {} : ((await rowSources(userId, [shown.row], reader, newDecision(answer), whole === undefined ? undefined : new Map([[messageId, { whole }]]))).get(messageId) ?? {});
    } catch (error) {
      logError(answer.logger, error, 'replay_sources_failed');
      return {};
    }
  };

  /** The lines of what a turn did to the notes; for a send that comes again, as the changes stand now. */
  const memoryNow = async (userId: number, changed: readonly ShownNoteChange[] | undefined, replayed: boolean): Promise<{ memory?: ShownNoteLine[] }> => {
    if (changed === undefined) return {};
    try {
      return memoryField(replayed ? await answer.store.notes.besideChange(userId, changed[0]!.id, now()) : changed);
    } catch (error) {
      logError(answer.logger, error, 'notes_read_failed');
      return {};
    }
  };

  /** What the answers of a read history did to the notes, by message. What cannot be read costs the lines, never the history. */
  const rowMemory = async (userId: number, rows: readonly ChatContextRow[]): Promise<ReadonlyMap<number, readonly ShownNoteChange[]>> => {
    try {
      return await answer.store.notes.changesOf(userId, rows.filter((row) => row.bot).map((row) => row.messageId), now());
    } catch (error) {
      logError(answer.logger, error, 'notes_read_failed');
      return new Map();
    }
  };

  /** How an answer just given shows in its conversation, as a read of the history shows it. What cannot be read leaves the answer as it was given. */
  const shownNow = async (userId: number, conversationId: ConversationId, { id, at, markdown, pageId, unsaved }: AnswerTurnAnswer): Promise<ShownAnswer> => {
    // No thread can start from an answer that is neither stored nor on a page.
    if (pageId === undefined && (conversationId !== null || unsaved === true)) return {};
    try {
      const decision = newDecision(answer);
      const tier = async () => (await decision.access.tier(userId, { fresh: true })).kind;
      const own = { messageId: id, bot: true, pageId, text: markdown, date: at, card: false };
      return (await shownAnswers(answer, { userId, conversationId, tier }, [own], decision, now)).shown.get(id) ?? {};
    } catch (error) {
      logError(answer.logger, error, 'answer_shape_failed');
      return {};
    }
  };

  /**
   * What the page shows of a card's row: the text with its addresses and without the titles kept for the model while it still says the same as the row, which a build
   * without it may have edited since, or else the row's text without a placeholder.
   */
  const cardText = (text: string, shown: string | undefined): string => (shown !== undefined && keptFrom(text, shown) ? shown : withoutPlaceholders(text));

  /** The shown text of card rows in the person's own main chat page; none for any other chat or conversation. */
  const cardRowsText = async (userId: number, rows: readonly ChatContextRow[], main: boolean): Promise<Map<number, string>> => {
    if (!main) return new Map();
    const ids = rows.filter((row) => row.card).map((row) => row.messageId);
    if (ids.length === 0) return new Map();
    try {
      return await answer.store.cardShownTexts(userId, ids);
    } catch (error) {
      logError(answer.logger, error, 'card_shown_texts_failed');
      return new Map();
    }
  };

  const history = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const before = parseCursor(body.before);
    const from = parseCursor(body.from);
    if (before === null || from === null || (before !== undefined && from !== undefined)) return { kind: 'bad_request' };
    // Read fresh: dmHistory scopes the rows by the tier this read leaves in the access cache. A chat already on screen
    // (`from`) is neither locked nor cut to a lower tier over a lookup that failed.
    const decision = newDecision(answer);
    const tier = await (from === undefined ? decision.access.tier(userId, { fresh: true }) : decision.access.provenTier(userId, { fresh: true }));
    if (tier === null) return { kind: 'busy' };
    if (tier.kind === 'none') return { kind: 'refused' };
    const target = await conversations.open(userId, body.conversation, decision);
    if ('kind' in target) return target;
    // The state is read before the rows: a change in between leaves it old, and the next check reads again.
    const state = before === undefined ? await chatState(userId, target.id, tier.kind, 'fresh', () => decision) : {};
    if ('cardsUnknown' in state) return { kind: 'busy' };
    const { rows, more } = from === undefined ? { rows: await answer.memory.dmHistory(userId, target.id, tier.kind, before), more: false } : await answer.memory.dmHistoryFrom(userId, target.id, tier.kind, from);
    // A member or officer who has used today's cap opens the chat locked, as a send over it would leave it; an exec has no cap.
    // The page opens the form before it asks for the microphone, so no recording is made that the form would lose. Only
    // the first page asks, and a question that fails leaves the flag out: the history loads without it.
    const owes = (): Promise<boolean> =>
      answer.details.owes(userId).catch((error: unknown) => {
        answer.logger.warn({ event: 'history_details_failed', err: { name: (error as Error).name } }, 'details check failed');
        return false;
      });
    const originSources = target.origin === undefined ? {} : sourcesFor(target.origin.sources ?? [], tier.kind, target.origin.markdown);
    // Seen up to the last message date read before the rows: a row is stored before it moves the conversation's date, so a
    // message that arrives during the read stays new.
    const row = before === undefined ? target.row : undefined;
    const read = shownAnswers(answer, { userId, conversationId: target.id, tier: () => tier.kind }, rows, decision, now);
    const [limit, details, { summaries, shown, unproven, shut, shutQuotes }, sources, mentions, skills, memory, , cardTexts] = await Promise.all([
      tier.kind !== 'exec' && answer.assistant.memberCapReached(userId),
      before === undefined && owes(),
      read,
      read.then(({ shown }) => rowSources(userId, rows, tier.kind, decision, shown)),
      rowPicks(userId, rows, tier.kind),
      rowSkills(userId, rows, tier.kind),
      rowMemory(userId, rows),
      row !== undefined && markSeen(userId, row),
      cardRowsText(userId, rows, target.id === null),
    ]);
    return {
      kind: 'ok',
      count: rows.length,
      body: {
        ...(limit ? { limit: true } : {}),
        ...(details ? { details: true } : {}),
        ...state,
        // Without the mark the next check reads these rows again.
        ...(unproven.size === 0 ? {} : { mark: undefined }),
        ...(row === undefined ? {} : { conversation: { ...conversationName(row), ...(target.origin === undefined ? {} : { origin: target.origin.markdown }), ...originSources, ...(target.origin?.kind === 'summary' ? { summary: true } : {}) } }),
        ...(more ? { more: true } : {}),
        rows: rows.map((row) => {
          const state = shut.get(row.messageId);
          const reply = row.reply !== undefined && shutQuotes.has(row.messageId) ? withoutQuote(row.reply) : row.reply;
          const text = row.card === true ? cardText(row.text, cardTexts.get(row.messageId)) : row.bot ? row.text : shownStored(row.text);
          return {
            id: row.messageId,
            role: row.bot ? 'rais' : 'user',
            at: row.date.toISOString(),
            markdown: state === undefined ? text : CLOSED_ANSWER_LINE,
            ...(row.pageId === undefined || state !== undefined ? {} : { pageId: row.pageId }),
            ...(reply === undefined ? {} : { reply }),
            ...(row.reaction === undefined ? {} : { reaction: row.reaction }),
            ...sources.get(row.messageId),
            ...(mentions.has(row.messageId) ? { mentions: mentions.get(row.messageId) } : {}),
            ...(skills.has(row.messageId) ? { skill: skills.get(row.messageId) } : {}),
            ...(row.card ? { card: true } : {}),
            // A shut answer is sent as a summary that does not open, which the page already shows without its text and its buttons.
            ...summaryFields(state === undefined ? summaries.get(row.messageId) : { state }),
            ...(unproven.has(row.messageId) ? { unproven: true } : {}),
            ...shown.get(row.messageId),
            ...memoryField(memory.get(row.messageId)),
            clientId: origins.get(`${userId}:${row.messageId}`)?.clientId,
          };
        }),
      },
    };
  };

  /** The conversation of a send of this person whose turn has not ended; undefined when there is none. */
  const runningIn = (userId: number, clientId: string): ConversationId | undefined => {
    const entry = replays.get(`${userId}:${clientId}`);
    return entry?.sent === undefined || entry.answered !== undefined || entry.removed === true ? undefined : entry.conversationId;
  };

  /**
   * The cheap check an open chat makes before it reads its history. The tier may come from the cache, since of the chat only
   * waiting cards are returned, which ask for themselves and are left out when that fails. A chat not yet known to the page names the send that starts it
   * instead of a conversation; one that is not running answers empty.
   */
  const changes = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const tier = await answer.access.provenTier(userId, { retry: false });
    if (tier === null) return { kind: 'busy' };
    if (tier.kind === 'none') return { kind: 'refused' };
    const { clientId } = body;
    if (clientId !== undefined && (typeof clientId !== 'string' || !CLIENT_ID.test(clientId) || body.conversation !== undefined)) return { kind: 'bad_request' };
    const target = clientId === undefined ? await conversations.find(userId, body.conversation) : { id: runningIn(userId, clientId) };
    if (target === null) return { kind: 'refused' };
    if (target.id === undefined) return { kind: 'ok', body: {} };
    // A chat still without an id learns where it stands once its question is stored, to copy and delete it there before the answer.
    const stored = clientId === undefined || target.id === null ? null : await answer.store.getConversation(userId, target.id);
    const state = await chatState(userId, target.id, tier.kind, 'check', () => newDecision(answer, { retry: false }));
    return { kind: 'ok', body: stored === null ? state : { ...state, conversation: conversationName(stored) } };
  };

  const targets = async (userId: number): Promise<ChatOutcome> => {
    const tier = await answer.access.tier(userId, { fresh: true });
    if (tier.kind === 'none') return { kind: 'refused' };
    // An officer's or an exec's answer may go only into exec groups, so only those are offered to them.
    const kind = tier.kind === 'member' ? 'members' : 'exec';
    const listed = answer.access.register.groups.filter((group) => group.kind === kind);
    const joined = [];
    for (const group of listed) {
      if (await answer.access.inGroup(userId, group.chatId, { fresh: true })) joined.push(group);
    }
    const titles = joined.length === 0 ? new Map<number, string>() : await answer.store.chatTitles(joined.map((group) => group.chatId));
    return {
      kind: 'ok',
      count: joined.length,
      body: joined.map((group) => ({ chatId: group.chatId, title: titles.get(group.chatId) ?? group.key })),
    };
  };

  /**
   * The cards a call of `confirm` names: lists to run and to skip, each card once, or one card on its own, with the step
   * numbers to leave out of a card it runs, each once; null for anything else.
   */
  const pressedCards = ({ cards, skip, own, undo, without = {} }: Record<string, unknown>): PressedCards | null => {
    const isId = (value: unknown): value is string => typeof value === 'string' && CARD_ID.test(value);
    if (undo !== undefined) return isId(undo) && cards === undefined && skip === undefined && own === undefined ? { undo } : null;
    const isIds = (value: unknown): value is string[] => Array.isArray(value) && value.every(isId);
    const isSteps = (value: unknown): value is number[] =>
      Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every((step) => Number.isInteger(step) && step >= 1);
    if (typeof without !== 'object' || without === null || Array.isArray(without)) return null;
    const leaveOut = new Map<string, readonly number[]>();
    const toRun: unknown[] = own === undefined ? (Array.isArray(cards) ? cards : []) : [own];
    for (const [id, steps] of Object.entries(without)) {
      if (!toRun.includes(id) || !isSteps(steps)) return null;
      leaveOut.set(id, steps);
    }
    if (own !== undefined) return isId(own) && cards === undefined && skip === undefined ? { own, without: leaveOut } : null;
    const lists = { cards: cards ?? [], skip: skip ?? [] };
    if (!isIds(lists.cards) || !isIds(lists.skip)) return null;
    const named = [...lists.cards, ...lists.skip];
    return named.length === 0 || new Set(named).size !== named.length ? null : { cards: lists.cards, skip: lists.skip, without: leaveOut };
  };

  /** Runs several waiting cards on one press and cancels those to skip, or runs one on its own; each answers for itself. */
  const confirm = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const pressed = pressedCards(body);
    if (pressed === null) return { kind: 'bad_request' };
    const outcome = await answer.confirmCards(userId, pressed);
    if (outcome.kind === 'too_many' || outcome.kind === 'no_such_step') return { kind: 'bad_request' };
    return outcome.kind === 'ok' ? { kind: 'ok', count: outcome.cards.length, body: { cards: outcome.cards } } : outcome;
  };

  /** Sets or, with a null emoji, removes the user's one reaction on an answer of theirs, at most REACT_LIMIT times in LIMIT_WINDOW_MS. */
  const react = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { messageId, emoji } = body;
    if (!isMessageId(messageId)) return { kind: 'bad_request' };
    if (emoji !== null && !isReaction(emoji)) return { kind: 'bad_request' };
    if (!mayReact(userId, now().getTime())) return { kind: 'limited' };
    const decision = newDecision(answer);
    const tier = await decision.access.tier(userId, { fresh: true, conclusive: true });
    if (tier.kind === 'none') return { kind: 'refused' };
    const target = await conversations.open(userId, body.conversation, decision);
    if ('kind' in target) return target;
    if ((await conversations.shownAnswer(userId, target.id, tier.kind, messageId)) === null) return { kind: 'refused' };
    if (!(await answer.store.setChatReaction(userId, target.id, messageId, emoji))) return { kind: 'refused' };
    return { kind: 'ok', body: { messageId, reaction: emoji } };
  };

  /**
   * Posts one of the user's own visible Rais answers into a listed group the user is in now, at most POST_LIMIT times in
   * LIMIT_WINDOW_MS. Fail closed: an answer of officer or exec rank (a row stored before ranks counts as officer, or exec
   * when it was stored as an exec answer), any answer from an officer or an exec, and an answer whose page needs more
   * than a member go only to exec groups; only a plain member's member answer goes into a members group. The poster must
   * hold the answer's rank. Tier, group membership and the group's configuration are read fresh and conclusively before
   * every message Telegram is asked to send, the plain-text fallback included. The sources listed are those every member
   * of the group may read, no handle in the text pings, and the group's memory keeps no copy.
   */
  const post = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { answerId, targetChatId } = body;
    if (!isMessageId(answerId)) return { kind: 'bad_request' };
    if (typeof targetChatId !== 'number' || !Number.isSafeInteger(targetChatId)) return { kind: 'bad_request' };
    if (!mayPost(userId, now().getTime())) return { kind: 'limited' };
    const { store } = answer;
    const decision = newDecision(answer);
    const { access, reads } = decision;
    const target = access.register.groups.find((group) => group.chatId === targetChatId);
    if (target === undefined) return { kind: 'refused' };
    const tier = await access.tier(userId, { fresh: true, conclusive: true });
    if (tier.kind === 'none') return { kind: 'refused' };

    const conversation = await conversations.open(userId, body.conversation, decision);
    if ('kind' in conversation) return conversation;
    // Whatever stands in a thread under a summary was said of the summary: all of it stays with its asker.
    if (conversation.origin?.kind === 'summary') return { kind: 'refused' };
    const shown = await conversations.shownAnswer(userId, conversation.id, tier.kind, answerId);
    if (shown === null) return { kind: 'refused' };
    const { record, row, answerTier } = shown;
    let { rank } = shown;

    let page: AnswerPage | null = null;
    if (row.pageId !== undefined) {
      page = await store.getAnswerPage(row.pageId, userId);
      // A summary holds other people's messages: it stays with its asker.
      if (page?.kind === 'summary') return { kind: 'refused' };
      if (page === null || page.chatId !== userId || page.askerId !== userId || pageExpired(page, now())) return { kind: 'refused' };
      if (TIER_RANK[page.requiredTier] > TIER_RANK[rank]) rank = page.requiredTier;
    }
    // An answer of a thread was drawn from the thread's own answer, and so from the chats of that one, page or not.
    const sourceChats = [...new Set([...(row.sourceChatIds ?? []), ...(page?.sourceChatIds ?? []), ...(conversation.origin?.sourceChatIds ?? [])])];
    // It goes out only while its poster may read all of those chats and is in the group whose page it was drawn from.
    const originChatId = record.answerOriginChatId ?? page?.originChatId ?? conversation.origin?.originChatId;
    // Drawn from what only its asker reads, such as other people's answers: it goes to nobody else.
    if (staysWith(userId, sourceChats)) return { kind: 'refused' };
    const verdict = await judgeOrigins(access, userId, { rank, sourceChatIds: sourceChats, originChatId }, reads);
    if (verdict !== 'open') return { kind: verdict === 'unknown' ? 'busy' : 'refused' };
    /** Whether a poster holding `kind` may post this answer into the target group. */
    const fits = (kind: Tier['kind']): boolean => kind !== 'none' && rankReaches(kind, rank) && target.kind === (rank !== 'member' || kind !== 'member' ? 'exec' : 'members');
    if (!fits(tier.kind) || !(await access.inGroup(userId, target.chatId, { fresh: true }))) return { kind: 'refused' };

    // The page holds the summary, a blank line and the details; a page that does not start with the row's summary is split again.
    const lead = `${row.text}\n\n`;
    const text = page === null ? row.text : page.markdown.startsWith(lead) ? `${row.text}\n${DETAILS_MARKER}\n${page.markdown.slice(lead.length)}` : page.markdown;

    const botUsername = answer.botUsername?.();
    // An answer stays an answer in the group: its links open, while no one asked there, so nothing pings.
    const links: LinkPolicy = { ...unaskedPolicy(withBotUsername(answer.linkTargets, botUsername)), open: true };
    const { pages } = answer;
    const sources = row.sources ?? [];
    // A row of the Mini App may hold a long answer whole and without a page. The group gets it as Telegram shows a long
    // answer. A code answer is never stored as a page, and no row says that it is one: a text with a code block goes out as
    // it is, and so does an answer from Telegram, whose row is plain text. A long one without a page may be code there.
    const unsplit = page === null;
    const fromTelegram = conversation.id === null && answerId > 0;
    const paged = pages !== undefined && !(unsplit && (fromTelegram || hasCodeBlock(row.text)));
    const asked = page === null && record.answerReplyTo !== undefined ? await conversations.ownQuestion(userId, conversation.id, record.answerReplyTo) : null;
    const question = page?.question ?? (wordsOfStored(asked?.text ?? '') || FILE_QUESTION);
    const placed = page === null ? sources : movedMarks(sources.map(({ pageMarks, ...source }) => ({ ...source, marks: pageMarks ?? [] })), page.markdown, text);
    // The group gets its own page of a long answer, and the group's memory keeps no copy: no rows are recorded.
    const kept = await keepAnswer(
      { store, logger: answer.logger, clock: answer.clock },
      {
        tier: answerTier,
        rank,
        page:
          paged
            ? {
                markdown: text,
                ...(unsplit ? { unsplit: true as const } : {}),
                links,
                chatId: target.chatId,
                askerId: userId,
                threadId: null,
                posted: true,
                question,
                // The marks of the asker's text go along into the text of the group's.
                sources: placedMarks(placed, text, links, answerTier).map(({ marks, ...source }) => ({ ...source, ...(marks === undefined ? {} : { pageMarks: marks }) })),
                link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername, id, isPrivate: false }),
              }
            : null,
        sourceChatIds: sourceChats,
        row: null,
      },
    );
    // The delivery deletes the group page only when the message carrying its button is known not to have gone out; a send
    // with an unknown outcome keeps it until the 30-day purge.
    const result = await deps.delivery.deliver({
      audience: { kind: 'post', posterId: userId, targetId: target.chatId, rank, sourceEndsAt: page === null ? null : pageEnd(page), ...(sourceChats.length === 0 ? {} : { sourceChats }), ...(originChatId === undefined ? {} : { originChatId }) },
      payload: {
        kind: 'answer',
        tier: answerTier,
        links,
        ...(kept.page?.button === undefined ? {} : { paged: { summary: kept.page.telegramSummary, button: kept.page.button, newGroupPage: kept.page.id } }),
        text,
        // Judged as a member at every send, whatever the group's kind: a page some of the group may not read is left out, silently.
        sources,
        posted: true,
        // The brief keeps its links in the text only.
        ...(row.card ? {} : { taskRows: true as const }),
        ...(answer.memberPage === undefined ? {} : { memberPage: answer.memberPage }),
      },
      placement: {},
    });
    // A transport failure is an error of the server, never an authorization outcome: it reaches the HTTP error path. Not once
    // some of it went out: trying again would send that part twice.
    if ((result.state === 'failed' || result.state === 'unknown') && result.acknowledged.length === 0) throw result.error instanceof Error ? result.error : new Error(`group post ${result.state}`);
    const [first] = result.acknowledged;
    if (first === undefined) return { kind: 'refused' };
    // Stopped after some of it went out: the group holds a part of the answer and no page button.
    if (result.state !== 'complete') return { kind: 'partial', count: result.acknowledged.length };
    return { kind: 'ok', count: result.acknowledged.length, body: { messageId: first.messageId } };
  };

  /** The conversation an upload or a recording names, taken at once, and its check. A malformed name is refused by the check. */
  const sentFor = (userId: number, value: unknown) => ({
    id: parseConversation(value) ?? null,
    closed: async () => {
      const target = await conversations.open(userId, value);
      return 'kind' in target ? target : null;
    },
  });

  /** `sentFor`, refused as busy while no turn could run there: hearing a recording takes the request slot of its send. */
  const spokenFor = (userId: number, value: unknown) => {
    const { id, closed } = sentFor(userId, value);
    return { id, closed: async () => (await closed()) ?? (crowded(userId, id) ? { kind: 'busy' as const, crowded: true as const } : null) };
  };

  return {
    feedback: async (sender, body) => (feedback === null ? { kind: 'refused' } : feedback(sender, body)),
    upload: (userId, input) => uploadCall({ access: answer.access, details: answer.details, logger: answer.logger, waiting, conversation: sentFor(userId, input.conversation), mayUpload: () => mayUpload(userId, now().getTime()) }, userId, input),
    voice: (userId, input) =>
      voiceCall(
        { answer, voices, conversation: spokenFor(userId, input.conversation), mayCall: () => mayVoice(userId, now().getTime()), isClientId: (value) => CLIENT_ID.test(value), sentClaim: (clientId) => spokenClaim(`${userId}:${clientId}`) },
        userId,
        input,
      ),
    picture: (userId, input) => pictures.picture(userId, input),
    file: (key) => questions.openLink(key),
    async handle(action, userId, body, username = null) {
      if (isQuestionAction(action)) return questions.calls[action](userId, body);
      if (action === 'unload') return unload(userId, body);
      if (action === 'send') return send(userId, body);
      if (action === 'history') return history(userId, body);
      if (action === 'changes') return changes(userId, body);
      if (action === 'post') return post(userId, body);
      if (action === 'confirm') return confirm(userId, body);
      if (action === 'react') return react(userId, body);
      if (action === 'targets') return targets(userId);
      if (action === 'mentions' || action === 'skills' || action === 'skill_save' || action === 'skill_delete') return fieldCalls[action](userId, body);
      if (isRoutineAction(action)) return routines[action](userId, body);
      if (isSettingsAction(action)) return settings[action](userId, body);
      if (isTaskAction(action)) return taskActions[action](userId, body);
      if (isPageAction(action)) return pageActions[action](userId, body);
      if (isPositionAction(action)) return positions[action]({ userId, username }, body);
      if (isPeopleAction(action)) return people[action](userId, body);
      if (isLeavingAction(action)) return leavings[action](userId, body);
      if (isInviteAction(action)) return invitations[action](userId, body);
      if (isPictureAction(action)) return pictures[action](userId, body);
      if (isLinkAction(action)) return linkActions[action](userId, body);
      if (isNoteAction(action)) return notes[action](userId, body);
      return calls[action](userId, body);
    },
  };
}
