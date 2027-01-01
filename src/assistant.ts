import Anthropic from '@anthropic-ai/sdk';
import type { Access, DecisionLookups } from './access';
import type { AccessGroup, AccessRegister, MemberLimits } from './accessRegister';
import type { LiveStatus } from './bot/liveStatus';
import { berlinClockLabel, berlinDate, berlinDateTime, spokenDateTime, spokenDays, type Clock } from './clock';
import { DEFAULT_MODEL, EXEC_MAX_TOKENS } from './config';
import { conversationTitle, writtenTitle } from './conversationTitle';
import { afterChange, line, memberCappedLine } from './copy';
import { logError, type Logger } from './logger';
import { indentLaterLines, transcript, type ChatMemory, type ContextLine, type ConversationHistory, type RecalledMessage, type WindowKey, OWN_MARK } from './memory/chatMemory';
import { reachesStart } from './memory/conversationSummary';
import { BRIEF_BESIDE_MS, BRIEF_TIMEOUT_MS, ContextBrief } from './memory/contextBrief';
import { historyMessages, historyTokens, isBefore, requestMessages, stateLines, withoutCopiedMark, type HistoryMessage } from './memory/history';
import type { MailAccess, MailChat } from './mail/access';
import type { ModelClient } from './model/client';
import { tokenCounts, usageCost, webSearchRequests } from './model/cost';
import { fileBlock, type AttachedFile } from './model/files';
import { parseAnswer, SourceCollector, type AnswerSource } from './format/answer';
import { DETAILS_MARKER } from './format/html';
import { normalizeTurnUrl, readableEmails } from './format/links';
import { withoutOldFaces } from './format/oldFaces';
import { REACTIONS, takeReaction, type Reaction } from './format/reactions';
import { Citations, markedSources, movedMarks, type MarkedText } from './format/citations';
import { takeSources } from './format/sources';
import { BRIEF_BLOCK, changedCardBlock, currentMessageLabel, EARLIER_GAP, HISTORY_NOTICE, memberMessageLabel, memberPreamble, preamble, mailNote, teamNote, HISTORY_INTRO, NOT_DONE_PREFIX, OTHER_CHATS_BLOCK, PAGES_BLOCK, RECALL_BLOCK, RECENT_BLOCK, ROSTER_BLOCK, SPOKEN_RULE, STATES_BLOCK, SUMMARY_BLOCK, countryNote, sentCardBlock, MANNER_RULE, NOTES_BLOCK, NOTES_OFF, NOTHING_NEW, QUIET_RUN_RULE, ROUTINE_ELSEWHERE, SCHEDULED_RUN_RULE } from './model/prompt';
import { languageOf } from './language';
import type { People } from './people';
import { namesOwnCard, NO_CARD_POSTED } from './model/cardClaims';
import { takesBack } from './services/corrections';
import { CHECK_FIRST, claimsUnchecked } from './model/unchecked';
import { maxRequestCostMicroUsd, type SpendLedger } from './model/spend';
import { containsEmail } from './notion/write';
import { inOwnPrivateChat, shortNoteId } from './notes/noteTools';
import { mayPlanRoutines, toolsOfTurn } from './skills/routineTools';
import { typedBy, typedPart } from './notes/said';
import { joinOrigins, oneGroup } from './pages/pageAccess';
import type { AnswerRank, ConversationSummary, MemberRequestOutcome, SpendPool, Store } from './store/types';
import { canSummariseGroup, collectSummaryMaterial, fitSummary, summaryRoles, redact, resolveSummaryTarget, SUMMARY_ASK_THERE, SUMMARY_ASK_THERE_AFTER, SUMMARY_DENIED, SUMMARY_MATTERS_NOT_ALONE, SUMMARY_NOT_ALONE, SUMMARY_OWN_CHAT, SUMMARY_WRONG_DAYS, SUMMARY_UNREACHABLE, summaryNoMessages, summaryRange, summaryRefusal, type SummaryMaterial, type SummaryRange, type TargetResolution } from './summaries/chatSummaries';
import { summaryDays, summaryExtent, summaryHeader, summaryPeriod, withoutOwnHeading, type SummaryAbout } from './summaries/summaryPage';
import { summaryPlacement } from './summaries/scope';
import type { Pick } from './text';
import { CALENDAR_TOOL_NAMES, inputSchemas, isToolName, LINEAR_WRITE_TOOLS, LOOKUP_TOOLS, mailTools, NOTE_TOOLS, TOOLS, withReplyMeans } from './tools/definitions';
import { CARD_GROUPS, groupedTools, groupsNamedIn, LOAD_TOOLS, roundMessages, TurnGroups, type GroupRules } from './tools/groups';
import { closePings, endOwnWords, noteMeetLinks, noteRecalledMeetLinks, type ExecToolContext, type FileTurn, type MemberToolContext, type ToolContext, type ToolOutcome, type ToolRunner, type TurnFacts } from './tools/runner';

export const MAX_TOOL_ROUNDS = 6;
/** Searches one model call may make; lowered to what the asker has left today. */
export const WEB_SEARCH_MAX_USES = 5;
/**
 * Tool rounds of one member answer: at most four answering model calls per counted request, besides the context brief: one
 * that asks for each round, one that asks past the limit, and the last call that must answer. The free rounds (one refused Linear
 * write, one opened file, a Linear write of an officer or a member with teams after the last round) and one answer sent back to be checked come on top, as before.
 */
export const MAX_MEMBER_TOOL_ROUNDS = 2;
/** Tool calls dispatched per round of a member answer; further calls of the same response get a limit notice. */
export const MAX_MEMBER_TOOLS_PER_ROUND = 3;
export const TOOL_LIMIT_NOTICE = 'Tool limit reached for this round; the call was not run.';
/** Answers every tool call of the response that passed the round limit; none of them is run. */
export const LAST_CALL_NOTICE =
  'The call was not run: no more lookups are possible for this answer. Answer the person now from what you already have, in their language, and say plainly what you could not find or do.';
/** ask_chat_history calls answered per turn; later calls get HISTORY_LIMIT_NOTICE. */
export const MAX_HISTORY_CALLS = 2;
export const HISTORY_LIMIT_NOTICE = 'ask_chat_history was already used twice for this answer; the call was not run. Answer from what you have.';
/** The one answer to a Linear card-writing call that would spread one request over several cards. */
export const MULTIPLE_LINEAR_CHANGES_REFUSAL =
  'All Linear changes of one message go on one card: call linear_batch once with every step (update_issue when only one issue changes). A second Linear card in the same answer is never posted.';
/** The refusal wording when the refused calls include creating an issue or adding a comment. */
export const SEPARATE_LINEAR_MESSAGE_REFUSAL =
  'All Linear changes of one message go on one card, new issues and comments included: call linear_batch once with every step, each a create, update or comment step. A second Linear card in the same answer is never posted.';
/** Recalled messages attached to a turn automatically. */
export const AUTO_RECALL_HITS = 5;
/** A message with fewer words gets no automatic recall. */
export const AUTO_RECALL_MIN_WORDS = 4;
export const RATE_LIMIT_PER_HOUR = 30;
export const MAX_MESSAGE_CHARS = 4000;
/** A message longer than this goes to the strong model. */
export const ESCALATION_CHARS = 800;

const HOUR_MS = 60 * 60 * 1000;

/** Said only in a web chat turn: how Rais puts an emoji on the person's message, and how seldom. */
export const REACTION_RULE = `You may react to the person's message below with one emoji: begin your answer with a line of its own, ---react:<emoji>---, then the answer. Never send that line alone: an answer always follows it. Use only one of ${REACTIONS.join(' ')}. Do it rarely, only when a person would react (thanks, good news, a joke), never for a plain question, a problem or bad news.`;

/** What goes back to the asker: a fixed line (plain text) or the model's answer with the pages it drew on. */
/** `record: false` keeps a fixed line out of chat memory; `changed: true` says the turn left a change or a card behind, so the same question is not to be asked again. `tells` holds the lines on changes of a model answer, for the case that the answer is refused at delivery. `code: true` marks the answer of `ask_code`, delivered under its output guard; `fixed` says it is a fixed line of the code, not an answer. `nothingNew: true` marks the silence of a quiet run, which has no text. */
export type Reply =
  | { kind: 'fixed'; text: string; record?: false; changed?: true; nothingNew?: true }
  | { kind: 'model'; text: string; sources: AnswerSource[]; turnUrls: ReadonlySet<string>; pointedUrls?: readonly (readonly string[])[]; reaction?: Reaction; code?: true; card?: true; fixed?: true; changed?: true; alreadyDone?: string; tells?: string }
  | SummaryReply
  | SummaryLine;

/**
 * What a chat summary and a line about one share: where it came from and whom it concerns, so delivery can judge it on
 * its own. `targetIds` are the chats whose content or keys the text discloses; empty for a line that discloses none.
 * `placement` is `private` when the asker gets it in their own private chat and the asking group only a pointer.
 */
interface SummaryOutcome {
  text: string;
  askerId: number;
  originId: number;
  rank: AnswerRank;
  targetIds: readonly number[];
  placement: 'here' | 'private';
  /** The line the asking group gets when the private send failed for another reason than a blocked chat. */
  failedText: string;
  /** The turn left a change or a card behind, so the same question is not to be asked again. */
  changed?: true;
  /** What the turn did before this reply ended it: no part of the text, sent and remembered on its own ahead of it. */
  alreadyDone?: string;
}

/** A chat summary: its text is never kept in chat memory, and `about` is what its row says instead. */
export interface SummaryReply extends SummaryOutcome {
  kind: 'summary';
  about: SummaryAbout;
}

/** A line about a summary that was not made: a denial, a failure or a list of ambiguous keys. It gets no page and no row. */
export interface SummaryLine extends SummaryOutcome {
  kind: 'summary_line';
  /** The summary was refused or failed, so the line answers nothing. Left out when it tells a result or asks which chat is meant. */
  unmade?: true;
}

/**
 * How a turn ends, before `endTurn` makes it the reply. A text that asks for the same question again brings the words that
 * stand in its place once the turn left something behind: `after` for the text, `failedAfter` for `failedText`.
 * `withheld` says the model's own words stay out, all but its "Not done:" lines, so code tells the changes.
 */
type Ending = Reply & { after?: string; failedAfter?: string; withheld?: true };

export interface ModelChoice {
  model: string;
  effort: 'low' | 'medium';
  maxTokens: number;
}

/** What a summary calls a chat no title is known of: its register key stays internal. */
const UNTITLED_CHAT = 'the chat';

/** The marker of a quiet run wherever a model may write it, in any case and with spaces inside. */
const NOTHING_NEW_MARK = /\[\[\s*nothing[-\s]new\s*\]\]/giu;

/** What a quiet run hears of a chat without messages to sum up. */
const QUIET_CHAT_EMPTY = `This chat has no messages to sum up for the days asked. When the message asks for nothing else, answer ${NOTHING_NEW}.`;
/** What it hears of a chat whose messages do not matter to the person. */
const QUIET_CHAT_CALM = `This chat was read in full and has nothing the person needs to know or do. When the message asks for nothing else, answer ${NOTHING_NEW}.`;

/** What the model answers, alone, to a message that needs no reply. */
export const NO_CHANGE = '[[no-change]]';

/** Questions per user over a rolling hour, in memory. A question takes one slot, however many model calls it needs. */
export class RateLimiter {
  private readonly byUser = new Map<number, number[]>();

  constructor(private readonly limit = RATE_LIMIT_PER_HOUR) {}

  /** Counts one question and returns true, or returns false when the user is at the limit. */
  take(userId: number, now: number): boolean {
    const recent = (this.byUser.get(userId) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= this.limit) {
      this.byUser.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.byUser.set(userId, recent);
    return true;
  }

  /** Whether the user has a free slot this hour, without counting one. */
  hasRoom(userId: number, now: number): boolean {
    return (this.byUser.get(userId) ?? []).filter((at) => now - at < HOUR_MS).length < this.limit;
  }
}

export interface AssistantOptions {
  /** How long a context brief or history call may take before the answer goes on without it; tests shorten it. */
  briefTimeoutMs?: number;
  access: Access;
  model: ModelClient;
  tools: ToolRunner;
  store: Store;
  /** The stored messages of the chat: the shared context of each turn is read back from here. */
  memory: ChatMemory;
  /** The allowlist: names a summary's sender whom the people register does not. */
  people: People;
  clock: Clock;
  /** Random source for the model joke of the preamble; Math.random when absent. */
  random?: () => number;
  logger: Logger;
  pick: Pick;
  system: Anthropic.TextBlockParam[];
  /** The base tools offered in this configuration; defaults to TOOLS. */
  toolDefinitions?: Anthropic.Tool[];
  /** Present when mail is configured: adds the mail tools for the labels allowed in this chat. */
  mail?: MailAccess;
  /** The Linear team, as WORKSPACE:KEY, that takes a new task set in this chat; null where there is none. */
  homeTeam?: (chatId: number) => string | null;
  /** The rules of the tool groups per tier, sent when a group is loaded. */
  groupRules?: Readonly<Record<'exec' | 'officer' | 'member' | 'member_linear', GroupRules>>;
  defaultModel: string;
  strongModel: string;
  /** The spend guard shared with every other model caller of the process; it holds both monthly pools. */
  spend: SpendLedger;
  /** Web searches per Telegram user and Berlin day; 0 or absent offers no web search. */
  webSearchDailyPerUser?: number;
  /** The limits of the member tier from the register; null or absent means the tier is off. */
  members?: MemberLimits | null;
  /** The system blocks of the member tier; required for the tier to answer. */
  memberSystem?: Anthropic.TextBlockParam[];
  /** The tools offered to a member: the knowledge tools, or none. */
  memberTools?: Anthropic.Tool[];
  /** The system blocks and the tools of a member who `memberHasBoards`: the member's own with the Linear tools of their own teams. */
  memberLinearSystem?: Anthropic.TextBlockParam[];
  memberLinearTools?: Anthropic.Tool[];
  /** Whether a member has a linked Linear account and a team that may be shown in this chat; absent, no member has. */
  memberHasBoards?: (telegramId: number, chatId: number) => Promise<boolean>;
  /** The system blocks of an officer (a member in an exec group) linked to Linear; absent falls back to the member blocks. */
  officerSystem?: Anthropic.TextBlockParam[];
  /** The tools offered to an officer linked to Linear: the member tools plus the Linear tools of their own teams. */
  officerTools?: Anthropic.Tool[];
  /** Whether the Rais Google account is connected; absent, the tool lists are used as given. */
  calendarConnected?: () => Promise<boolean>;
  /** The system blocks of an officer not linked to Linear in the register; absent falls back to the member blocks. */
  officerUnlinkedSystem?: Anthropic.TextBlockParam[];
  /** The tools offered to an officer not linked to Linear: the member tools, no Linear. */
  officerUnlinkedTools?: Anthropic.Tool[];
  /** Whether an officer's register entry is linked to a Linear user; absent, every officer counts as not linked. */
  officerLinked?: (telegramId: number) => Promise<boolean>;
  /** True when more than one Notion workspace is configured: sources then name their country. */
  labelSources?: boolean;
  /** The access register: summary targets, global roles and memory exclusions. */
  register: AccessRegister;
  /** Whether the bot can reach a chat right now (Telegram getChat). */
  probeChat?: (chatId: number) => Promise<boolean>;
  /** Whether a user is a member of a chat right now (Telegram getChatMember), looked up once per decision (`lookups`); a failed check is false. */
  probeMember?: (chatId: number, userId: number, lookups: DecisionLookups) => Promise<boolean>;
  /** Applies the plain-text link filter to delivered summaries, on the in-place and private paths alike. */
  filterSummary: (text: string) => string;
}

export interface Question {
  text: string;
  /** Instruction appended to the asker's words for the model only; length limits, model choice, brief and recall see only `text`. */
  followUpInstruction?: string;
  /** The message started with /deep. */
  deep: boolean;
  /** Asked by a skill: DEFAULT_MODEL answers, whatever MODEL_DEFAULT says and however long the text is. */
  onDefaultModel?: boolean;
  /** The labelled text of the message this one replies to or quotes. */
  replyContext?: string;
  /** A web chat turn: Rais may react to the person's message. */
  reactions?: true;
  /** The words of the turn come wholly or partly from a recording read just now. */
  spoken?: true;
  /** The files sent with the question. */
  files?: AttachedFile[];
  context: ExecToolContext;
  /** Live state of the answer: typing and the status message; never throws. */
  live: LiveStatus;
}

/** A question of the member tier: no /deep, no person, its own window. */
export interface MemberQuestion {
  text: string;
  /** Instruction appended to the asker's words for the model only; length limits, model choice, brief and recall see only `text`. */
  followUpInstruction?: string;
  /** The labelled text of the message this one replies to or quotes. */
  replyContext?: string;
  /** A web chat turn: Rais may react to the person's message. */
  reactions?: true;
  /** The words of the turn come wholly or partly from a recording read just now. */
  spoken?: true;
  /** The files sent with the question. */
  files?: AttachedFile[];
  /** The outcome of the daily request slot when the turn claimed it earlier (a recording is not transcribed without it); absent means answerMember claims it. */
  slot?: MemberRequestOutcome | 'failed';
  context: MemberToolContext;
  /** Live state of the answer: typing and the status message; never throws. */
  live: LiveStatus;
}

/** What a turn has left behind so far, read by `endTurn`. */
export interface TurnLeft {
  cards?: TurnFacts['cards'];
  changed?: string[];
  sourceLost?: boolean;
  notes?: TurnFacts['notes'];
}

/** The cache mark of the history of a private conversation. */
const HISTORY_MARK: Anthropic.CacheControlEphemeral = { type: 'ephemeral', ttl: '1h' };

/** The word for word history of a private conversation, as messages of the request, with the counts that are logged. */
interface TurnHistory {
  messages: HistoryMessage[];
  rows: number;
  tokens: number;
  moved: boolean;
  /** Only the newest part of it, for a turn that can not read the cache. */
  short: boolean;
  /** The times its messages carry. */
  times: ReadonlySet<string>;
}

/** What a turn is told of its chat: the blocks beside the question and, in a private conversation, its history. */
interface TurnContext {
  blocks: string[];
  /** A confirmation card of the chat waits for its press. */
  cardWaits: boolean;
  history?: TurnHistory;
}

/** What a turn is told of the messages before those it reads word for word. */
interface EarlierPart {
  /** The running summary of a private conversation. */
  summary: string | null;
  brief: string | null;
  /** What left the history in the last days, covered or not. */
  older: readonly ContextLine[];
  /** Earlier messages stay that neither the summary nor the brief covers. */
  gap: boolean;
}

/** One run of the model loop, as answer() and answerMember() set it up. */
interface Turn {
  text: string;
  /** Follow-up instruction appended to the user's message for the model only. */
  followUpInstruction?: string;
  /** The user-side preamble sent before the question. */
  preamble: string;
  /** Marks the text as written by the asker, sent right before it. */
  messageLabel: string;
  /** What the question replies to, sent between the preamble and the question. */
  replyContext?: string;
  /** Why this person's mail cannot be read, sent before the question. */
  mailNote?: string;
  /** The Linear team for a new task of this chat, sent before the question. */
  teamNote?: string;
  /** The words of the turn come wholly or partly from a recording read just now. */
  spoken?: true;
  reactions?: true;
  /** Sent right before the question; kept for every round of the loop. */
  files: AttachedFile[];
  /** When the question was taken, the time its preamble names. */
  at: Date;
  userId: number;
  /** The spend pool this turn draws from and is recorded against. */
  pool: SpendPool;
  choice: ModelChoice;
  /** The model and effort of this person's plain questions: only such a turn reads the history the earlier ones cached. */
  plainChoice: boolean;
  system: Anthropic.TextBlockParam[];
  /** Offered tools; an empty list sends none. */
  tools: Anthropic.Tool[];
  /** The rules that travel with the groups of these tools. */
  groupRules: GroupRules;
  maxRounds: number;
  /** Tool calls run per round; the rest of a response's calls are answered without dispatch. */
  maxCallsPerRound?: number;
  /** Whether Anthropic's web search may be offered to this turn. */
  webSearch: boolean;
  context: ToolContext;
  /** The access rule of this tier, checked again before every model call and every tool dispatch. */
  stillServed: () => Promise<boolean>;
  live: LiveStatus;
}

/**
 * One question in, one answer out: budget and rate checks, model choice,
 * and the manual tool loop with at most six tool rounds (two for a member),
 * then at most one more model call, without tools, to answer from what was found.
 */
/** The longest single-paragraph note beside a posted card that is treated as restating the card. */
const CARD_NOTE_MAX_CHARS = 280;

/** Runs the turn's status answered mark once, when the turn is admitted to the model. */
async function markStatusAnswered(facts: TurnFacts | undefined): Promise<void> {
  const mark = facts?.statusAnswered;
  if (facts === undefined || mark === undefined) return;
  delete facts.statusAnswered;
  await mark();
}

/** The web searches a response brought back, each a step that has ended: they ran inside the model call. */
function noteSearches(live: LiveStatus, content: readonly Anthropic.ContentBlock[]): void {
  for (const block of content) {
    if (block.type !== 'web_search_tool_result') continue;
    live.plan([{ id: block.tool_use_id, tool: 'web_search' }]);
    live.end(block.tool_use_id, Array.isArray(block.content) ? 'done' : 'failed');
  }
}

const recallLine = (hit: RecalledMessage, markOwn: boolean): string => `[${berlinDateTime(hit.date)} ${hit.elsewhere ?? (hit.chatTitle === null ? (hit.chatId > 0 ? 'private chat' : 'group') : JSON.stringify(hit.chatTitle))}, ${hit.senderName}${markOwn && hit.own ? OWN_MARK : ''}] ${indentLaterLines(hit.text)}`;

/** An exec's request names the asker; a member's or officer's does not, so their own lines are marked. */
const markedAsker = (key: WindowKey): number | undefined => (key.tier === 'exec' ? undefined : key.askerId);

/**
 * Whether the turn can read the history the earlier questions of the conversation cached. The API keeps an entry for one
 * model and effort, and for requests without a picture; it reads the pages of a PDF as pictures.
 */
const readsCache = (turn: Turn): boolean => turn.plainChoice && !turn.files.some((file) => file.kind !== 'text');

/** Whether a card of `askerId` waits among the messages: nobody else's card is one they can press. */
const hasWaitingCard = (askerId: number, ...parts: (readonly ContextLine[])[]): boolean =>
  parts.flat().some((line) => line.card && line.cardState === 'pending' && line.cardAskerId === askerId);

export class Assistant {
  private readonly limiter = new RateLimiter();
  /** Per asker: the searches the model calls in flight may still make, held until counted so concurrent turns share the daily cap. */
  private readonly searchesInFlight = new Map<number, number>();
  private readonly spend: SpendLedger;
  private readonly brief: ContextBrief;

  constructor(private readonly options: AssistantOptions) {
    this.spend = options.spend;
    this.brief = new ContextBrief({
      model: options.model,
      spend: options.spend,
      logger: options.logger,
      ...(options.briefTimeoutMs === undefined ? {} : { timeoutMs: options.briefTimeoutMs }),
    });
  }

  /**
   * The title of a routine from the person's text: what the model writes within 4 seconds, else the first words of the text
   * cut at a word. The call is paid from the exec pool and booked under `userId`. The text goes to the model as it is: the
   * caller refuses a text with the access key of a feedback case (`holdsKey`) before it asks for a title.
   */
  async routineTitle(text: string, userId: number): Promise<string> {
    const written = await this.brief.title(text, { pool: 'exec', userId });
    return (written === null ? null : writtenTitle(written)) ?? conversationTitle(text);
  }

  chooseModel(text: string, deep: boolean, onDefaultModel = false): ModelChoice {
    if (onDefaultModel) return { model: DEFAULT_MODEL, effort: 'low', maxTokens: EXEC_MAX_TOKENS };
    return deep || text.length > ESCALATION_CHARS
      ? { model: this.options.strongModel, effort: 'medium', maxTokens: EXEC_MAX_TOKENS }
      : { model: this.options.defaultModel, effort: 'low', maxTokens: EXEC_MAX_TOKENS };
  }

  /**
   * The text to send back to an exec: the model's answer or one fixed line.
   * Null when the asker lost access while the answer was being made: nothing
   * is sent then.
   */
  async answer(question: Question): Promise<Reply | null> {
    if (question.text.length > MAX_MESSAGE_CHARS) return { kind: 'fixed', text: this.fixed('tooLong') };
    const asker = question.context.asker;
    const userId = asker.telegramId;
    const followUp = question.context.turn?.followUpContext !== undefined;
    // A follow-up narrows to the follow-up reads in converse, so the mailbox and calendar lookups are skipped for it.
    const tools = followUp ? (this.options.toolDefinitions ?? TOOLS) : await this.execTools(userId, question.context.chat);
    const now = this.options.clock();
    const choice = this.chooseModel(question.text, question.deep, question.onDefaultModel);
    const plain = this.chooseModel('', false);
    return this.converse({
      at: now,
      text: question.text,
      ...(question.followUpInstruction === undefined ? {} : { followUpInstruction: question.followUpInstruction }),
      ...(question.replyContext === undefined ? {} : { replyContext: question.replyContext }),
      ...(question.reactions === undefined ? {} : { reactions: question.reactions }),
      ...(question.spoken === true ? { spoken: true as const } : {}),
      files: question.files ?? [],
      preamble: preamble(berlinDate(now), berlinClockLabel(now), asker.name, this.options.random),
      ...(followUp ? {} : await this.mailWord(userId, question.context.chat)),
      ...(followUp ? {} : this.teamWord(question.context.chat.id)),
      messageLabel: currentMessageLabel(asker.name),
      userId,
      pool: 'exec',
      choice,
      plainChoice: choice.model === plain.model && choice.effort === plain.effort,
      system: this.options.system,
      tools,
      groupRules: this.options.groupRules?.exec ?? {},
      maxRounds: MAX_TOOL_ROUNDS,
      webSearch: true,
      context: question.context,
      stillServed: async () => (await this.options.access.execIn(userId, question.context.chat.id)) !== null,
      live: question.live,
    });
  }

  /** The names of the tools a question of this person in their private chat would be offered now, without the web search. */
  async toolNames({ userId, rank }: { userId: number; rank: AnswerRank }): Promise<ReadonlySet<string>> {
    if (rank !== 'exec' && (!this.options.members || !this.options.memberSystem)) return new Set();
    const tools = rank === 'exec' ? await this.execTools(userId, { id: userId, type: 'private' }) : (await this.memberTierTools(userId, rank === 'officer', userId)).tools;
    return new Set(tools.map((tool) => tool.name));
  }

  /**
   * The tools of an exec's question in this chat; the mail tools are among them only when the access rule returns a
   * mailbox here, which is never a group.
   */
  private async execTools(userId: number, chat: ExecToolContext['chat']): Promise<Anthropic.Tool[]> {
    const mailboxes = this.options.mail ? await this.options.mail.mailboxesFor(userId, chat) : [];
    const base = this.options.toolDefinitions ?? TOOLS;
    return this.withCalendar(mailboxes.length === 0 ? base : [...base, ...mailTools(mailboxes.map((mailbox) => mailbox.label))]);
  }

  /**
   * The tools of a member's or an officer's question. An officer gets Linear only when the register links them to a
   * Linear user, a member only with a team there besides; a failed lookup offers no Linear.
   */
  private async memberTierTools(userId: number, officer: boolean, chatId: number): Promise<{ tools: Anthropic.Tool[]; linked: boolean }> {
    const { memberTools, memberLinearTools, officerTools, officerUnlinkedTools } = this.options;
    const linked = officer ? await this.officerLinked(userId) : memberLinearTools !== undefined && (await this.hasBoards(userId, chatId));
    return { tools: await this.withCalendar((officer ? (linked ? officerTools : officerUnlinkedTools) : linked ? memberLinearTools : memberTools) ?? []), linked };
  }

  /** The tools, without the meeting tools while no Google account is connected (or the check fails): they are offered only when they can work. */
  private async withCalendar(tools: Anthropic.Tool[]): Promise<Anthropic.Tool[]> {
    const connected = this.options.calendarConnected;
    if (connected === undefined || !tools.some((tool) => CALENDAR_TOOL_NAMES.has(tool.name))) return tools;
    let on = false;
    try {
      on = await connected();
    } catch (error) {
      logError(this.options.logger, error, 'calendar_state_failed');
    }
    return on ? tools : tools.filter((tool) => !CALENDAR_TOOL_NAMES.has(tool.name));
  }

  /** Whether this member has used today's cap, so a file need not be downloaded; counts nothing. A store failure says no, and the counted take decides. */
  async memberCapReached(userId: number): Promise<boolean> {
    const { members, store, logger } = this.options;
    if (!members) return false;
    try {
      return (await store.memberRequestsUsed(userId, berlinDate(this.options.clock()))) >= members.dailyRequests;
    } catch (error) {
      logError(logger, error, 'member_cap_peek_failed');
      return false;
    }
  }

  /**
   * Takes one of the member's daily requests; atomic in the store. A store
   * failure is `failed`, which the caller answers with silence, so an outage
   * never opens the cap. With `quiet` a request over the cap is `capped` every time and leaves the Telegram chat's
   * one-time over-cap notice unused; the web chat shows its limit itself.
   */
  async claimMemberRequest(userId: number, options: { quiet?: boolean } = {}): Promise<MemberRequestOutcome | 'failed'> {
    const { members, logger } = this.options;
    if (!members) return 'silent';
    try {
      const day = berlinDate(this.options.clock());
      if (options.quiet === true) return await this.options.store.takeMemberRequestQuiet(userId, day, members.dailyRequests);
      return await this.options.store.takeMemberRequest(userId, day, members.dailyRequests);
    } catch (error) {
      logError(logger, error, 'member_cap_failed');
      return 'failed';
    }
  }

  /**
   * The text to send back to a member, or null for nothing at all. The daily
   * cap is taken before any model call: within it the member gets one short
   * answer from the default model with the knowledge tools only; the first
   * request over it gets one fixed line, every later one that day silence. A
   * store failure also means silence, so an outage never opens the cap.
   */
  async answerMember(question: MemberQuestion): Promise<Reply | null> {
    const { members, memberSystem, logger } = this.options;
    const officer = question.context.officer === true;
    if (!members || !memberSystem) return null;
    if (question.text.length > MAX_MESSAGE_CHARS) return { kind: 'fixed', text: this.fixed('tooLong') };
    const userId = question.context.askerId;
    const outcome = question.slot ?? (await this.claimMemberRequest(userId));
    if (outcome === 'failed') return null;
    if (outcome === 'silent') return null;
    if (outcome === 'capped') {
      logger.info({ event: 'member_capped' }, 'member daily cap reached');
      return { kind: 'fixed', text: memberCappedLine(members.dailyRequests, this.options.pick) };
    }
    // A follow-up offers no Linear tool, so it takes the member prompt (the variant without Linear) and skips both the
    // linear link and calendar lookups.
    const followUp = question.context.turn?.followUpContext !== undefined;
    const { tools, linked } = followUp ? { tools: this.options.memberTools ?? [], linked: false } : await this.memberTierTools(userId, officer, question.context.placement.chatId);
    const boards = linked && !officer;
    const system = (officer && !followUp ? (linked ? this.options.officerSystem : this.options.officerUnlinkedSystem) : boards ? this.options.memberLinearSystem : undefined) ?? memberSystem;
    const now = this.options.clock();
    const chatAccess = question.context.placement.chatId < 0 ? { chatId: question.context.placement.chatId } : {};
    return this.converse({
      text: question.text,
      ...(question.followUpInstruction === undefined ? {} : { followUpInstruction: question.followUpInstruction }),
      ...(question.replyContext === undefined ? {} : { replyContext: question.replyContext }),
      ...(question.reactions === undefined ? {} : { reactions: question.reactions }),
      ...(question.spoken === true ? { spoken: true as const } : {}),
      files: question.files ?? [],
      at: now,
      preamble: memberPreamble(berlinDate(now), berlinClockLabel(now), this.options.random, officer),
      ...(followUp ? {} : await this.mailWord(userId, question.context.chat)),
      messageLabel: memberMessageLabel(officer),
      userId,
      pool: 'member',
      // Members and officers always get the cheap model, whatever MODEL_DEFAULT says.
      choice: { model: DEFAULT_MODEL, effort: 'low', maxTokens: members.maxAnswerTokens },
      plainChoice: true,
      system,
      tools,
      groupRules: this.options.groupRules?.[boards ? 'member_linear' : linked ? 'officer' : 'member'] ?? {},
      maxRounds: MAX_MEMBER_TOOL_ROUNDS,
      maxCallsPerRound: MAX_MEMBER_TOOLS_PER_ROUND,
      webSearch: !officer,
      context: boards ? { ...question.context, boards } : question.context,
      stillServed: async () => {
        const kind = (await this.options.access.tier(userId, chatAccess)).kind;
        return officer ? kind === 'officer' : kind !== 'none';
      },
      live: question.live,
    });
  }

  /** Whether an exec speaks of a routine where none can be set. */
  private asksRoutineElsewhere(context: ToolContext, text: string): boolean {
    const { tier, turn } = context;
    return tier === 'exec' && turn?.followUpContext === undefined && turn?.scheduled !== true && !mayPlanRoutines(context) && groupsNamedIn(turn?.askerText ?? text).includes('routines');
  }

  /** The note on the team of a new task, for execs in a chat that has one. */
  private teamWord(chatId: number): { teamNote?: string } {
    const team = this.options.homeTeam?.(chatId) ?? null;
    return team === null ? {} : { teamNote: teamNote(team) };
  }

  /** The mail note of a turn, for every tier; nothing while mail is not configured. */
  private async mailWord(userId: number, chat: MailChat): Promise<{ mailNote?: string }> {
    if (!this.options.mail) return {};
    const readable = await this.options.mail.mailboxesFor(userId, { id: userId, type: 'private' });
    return { mailNote: mailNote(chat.type === 'private', readable.map((mailbox) => mailbox.label)) };
  }

  private async officerLinked(userId: number): Promise<boolean> {
    if (!this.options.officerLinked) return false;
    try {
      return await this.options.officerLinked(userId);
    } catch (error) {
      logError(this.options.logger, error, 'officer_link_check_failed');
      return false;
    }
  }

  private async hasBoards(userId: number, chatId: number): Promise<boolean> {
    try {
      return (await this.options.memberHasBoards?.(userId, chatId)) === true;
    } catch (error) {
      logError(this.options.logger, error, 'member_boards_check_failed');
      return false;
    }
  }

  private fixed(name: Parameters<typeof line>[0]): string {
    return line(name, this.options.pick);
  }

  /** The ending of a turn that brings no answer. */
  private fixedEnding(name: Parameters<typeof line>[0]): Extract<Ending, { kind: 'fixed' }> {
    return { kind: 'fixed', text: this.fixed(name), ...afterChange(name) };
  }

  /** One turn of either tier. Its only exit is `endTurn`, also for a step that throws after the turn left something behind. */
  private async converse(asked: Turn): Promise<Reply | null> {
    const left: TurnLeft & { changed: string[] } = Object.assign(asked.context.turn ?? {}, { changed: [] as string[] });
    try {
      return endTurn(await this.modelLoop(asked, left), left);
    } catch (error) {
      if (!leftBehind(left)) throw error;
      this.options.logger.error({ event: 'turn_failed_after_change', err: error }, 'a step failed after the turn left something behind');
      return endTurn(this.fixedEnding('failed'), left);
    }
  }

  /**
   * The model loop shared by both tiers; the turn sets the limits, the prompt, the tools and the access rule. What the
   * turn's tools changed at once, without a card, is noted in `left`, each as a code-built phrase.
   */
  private async modelLoop(asked: Turn, left: TurnLeft & { changed: string[] }): Promise<Ending | null> {
    const { changed } = left;
    const chatFiles = asked.context.turn?.chatFiles;
    const offered: Turn = {
      ...asked,
      // A file opened mid-turn joins this list.
      files: [...asked.files],
      stillServed: async () => {
        if (!(await asked.stillServed())) return false;
        // Checked wherever the asker's standing is.
        left.sourceLost = chatFiles !== undefined && !(await chatFiles.stillReadable());
        return !left.sourceLost;
      },
    };
    const notes = await this.notesAbout(offered);
    // The tool list of a follow-up, a scheduled run and a turn without routines is narrowed once, here, so what the model is offered and what dispatch honours are one list.
    const turn = { ...offered, tools: toolsOfTurn(offered.context, [...offered.tools, ...notes.tools]) };
    const { clock, logger } = this.options;
    const lost = (): Ending | null => {
      logger.info({ event: 'access_lost' }, 'access lost while answering');
      return left.sourceLost === true ? { ...this.fixedEnding('chatFileNoAccess'), record: false } : null;
    };
    const changes = turn.context.turn?.changes;
    // A reply to a card of this person means that card, and words that take something back mean the newest card they were sent, so the question carries
    // that card; a change of a card carries its own. A reply to any other card of Rais means that one: no card is named beside it.
    const sentCard = async () => {
      if (changes !== undefined || turn.context.turn?.followUpContext !== undefined) return null;
      const messageId = turn.context.turn?.replyTo?.messageId ?? turn.context.turn?.appReplyTo;
      if (messageId !== undefined) {
        const replied = await this.options.tools.sentCard(turn.context, messageId);
        if (replied !== null) return { by: 'reply' as const, card: replied };
        if (await this.options.tools.isCard(turn.context, messageId)) return { by: 'reply' as const, card: null };
      }
      if (!takesBack(turn.context.turn?.askerText ?? turn.text)) return null;
      const newest = await this.options.tools.sentCard(turn.context);
      return newest === null ? null : { by: 'words' as const, card: newest };
    };
    const [{ blocks: context, cardWaits, history: built }, rosters, recentFiles, country, sent, openCard] = await Promise.all([
      this.turnContext(turn),
      this.rosters(turn),
      chatFiles?.listing() ?? null,
      this.options.tools.askerCountry(turn.context),
      sentCard(),
      turn.context.turn?.followUpContext === undefined ? this.options.tools.openCardKind(turn.context) : null,
    ]);
    // What is made of the words of that card is bound to the chats it was drawn from, also when one closes while the model works.
    // A turn is bound to one group, so a card of another group than the quoted answer is not told.
    const facts = turn.context.turn;
    const corrected = sent !== null && sent.card !== null && oneGroup(facts?.quoted, sent.card.origins) ? sent.card : null;
    if (facts !== undefined) {
      if (changes !== undefined) facts.meant = { cardId: changes.cardId, titles: changes.titles, by: 'change' };
      // A card replied to that had ended cannot be replaced, but the words are about it all the same.
      else if (sent?.by === 'reply') facts.meant = sent.card?.state === 'pending' || sent.card?.state === 'running' ? { by: 'reply', cardId: sent.card.id, payload: sent.card.payload } : { by: 'reply', cardId: null };
      else if (corrected !== null) facts.meant = { cardId: corrected.id, by: 'words' };
      if (corrected !== null) facts.quoted = joinOrigins(facts.quoted, corrected.origins);
    }
    // Undefined outside a private conversation, and once the API refused the request it was in.
    let history = built;
    const lookups: Lookups = { historyCalls: 0, gaveResult: false, summaryHeld: false, searchFailed: false, badCalls: [], repaired: 0 };
    // Offered in every turn, so that the tools stay the same and their prompt cache holds; the word counts in a reply only.
    turn.tools = withReplyMeans(turn.tools);
    const pages = await this.pagesFor(turn);
    const citations = new Citations();
    const groups = new TurnGroups(turn.tools, turn.groupRules, (name) => this.options.tools.whyNotOffered(name, turn.context));
    const groupNote = groups.personalNote();
    const question: Anthropic.ContentBlockParam[] = [
      { type: 'text', text: turn.preamble },
      ...(country === null ? [] : [{ type: 'text' as const, text: countryNote(country) }]),
      ...(notes.block === null ? [] : [{ type: 'text' as const, text: notes.block }]),
      ...(notes.on && (history?.messages.length ?? 0) > 0 ? [{ type: 'text' as const, text: MANNER_RULE }] : []),
      ...context.map((block) => ({ type: 'text' as const, text: block })),
      ...(turn.replyContext === undefined ? [] : [{ type: 'text' as const, text: turn.replyContext }]),
      ...(turn.context.turn?.statusContext === undefined ? [] : [{ type: 'text' as const, text: turn.context.turn.statusContext }]),
      ...(turn.context.turn?.followUpContext === undefined ? [] : [{ type: 'text' as const, text: turn.context.turn.followUpContext }]),
      ...(rosters.length === 0 ? [] : [{ type: 'text' as const, text: `${ROSTER_BLOCK}\n${rosters.join('\n')}` }]),
      ...(recentFiles === null ? [] : [{ type: 'text' as const, text: recentFiles }]),
      ...(pages === null ? [] : [{ type: 'text' as const, text: `${PAGES_BLOCK}\n${citations.withIds('search_knowledge', pages.content)}` }]),
      ...(turn.mailNote === undefined ? [] : [{ type: 'text' as const, text: turn.mailNote }]),
      ...(turn.teamNote === undefined ? [] : [{ type: 'text' as const, text: turn.teamNote }]),
      ...(turn.spoken === true ? [{ type: 'text' as const, text: SPOKEN_RULE }] : []),
      ...(this.asksRoutineElsewhere(turn.context, turn.text) ? [{ type: 'text' as const, text: ROUTINE_ELSEWHERE }] : []),
      ...(groupNote === null ? [] : [{ type: 'text' as const, text: groupNote }]),
      ...(turn.reactions === true ? [{ type: 'text' as const, text: REACTION_RULE }] : []),
      ...(turn.context.turn?.scheduled === true ? [{ type: 'text' as const, text: SCHEDULED_RUN_RULE }] : []),
      ...(turn.context.turn?.quiet === true ? [{ type: 'text' as const, text: QUIET_RUN_RULE }] : []),
      ...(corrected === null ? [] : [{ type: 'text' as const, text: sentCardBlock(corrected, sent!.by === 'reply') }]),
      ...(changes === undefined ? [] : [{ type: 'text' as const, text: changedCardBlock(changes.card, facts?.keepsPerson !== undefined) }]),
      { type: 'text', text: turn.messageLabel },
      ...turn.files.map(fileBlock),
      { type: 'text', text: turn.followUpInstruction === undefined ? turn.text : `${turn.text}\n\n${turn.followUpInstruction}` },
    ];
    const named = [
      ...groupsNamedIn(turn.context.turn?.askerText ?? turn.text),
      // A reply to a status ask is answered with one card of Linear changes, whatever its words are.
      ...(turn.context.turn?.statusContext === undefined ? [] : (['status', 'linear_changes'] as const)),
      // While a card waits, any message may be a word on it ("add Bek too"), and words that take something back may mean a card already pressed.
      ...(openCard === null ? [] : [CARD_GROUPS[openCard]]),
      ...(corrected === null ? [] : [CARD_GROUPS[corrected.kind]]),
      ...(changes === undefined ? [] : [CARD_GROUPS[changes.kind]]),
    ];
    // What the model and the tools said since the question, a load of tools the words already asked for included.
    const said: Anthropic.MessageParam[] = [...groups.preload(named.filter((group) => group !== null))];
    // Set once a tool ran; a load of tools is no lookup.
    let lookedUp = false;

    const sources = new SourceCollector(this.options.labelSources === true);
    // The addresses the turn vouches for, normalized: its web search results and the structured links its tools returned.
    const turnUrls = new Set<string>();
    if (pages !== null) {
      sources.offer(pages.content);
      for (const url of pages.links ?? []) addTurnUrl(turnUrls, url);
    }
    // Searches of this turn the store did not take; they still count against the cap in the turn's later rounds.
    const search: { unrecorded: number; offered?: boolean } = { unrecorded: 0 };
    // Set once a web search result has appeared: its text is untrusted input, like a file.
    let searchedInTurn = false;
    let reaction: Reaction | undefined;
    // The sources the answer's marker names; undefined without a readable marker.
    let used: readonly string[] | undefined;
    // The answer as written, without its marks, and their places in it.
    let cited: MarkedText = { text: '', marks: [] };
    const finish = (reply: string): Ending => ({
      kind: 'model',
      text: reply,
      sources: markedSources(sources.sources(used, cited.marks.map(({ url }) => url)), cited, reply),
      turnUrls,
      pointedUrls: sources.pointed(used),
      ...(reaction === undefined ? {} : { reaction }),
    });

    // The question takes its slot of the hourly limit once, right before its first model call.
    let slotTaken = false;
    let historyLogged = false;
    // Set while the request goes once more without its history: only a second try that passes shows the history was the cause.
    let refusedHistory: { rows: number; estimated_tokens: number } | undefined;
    let rounds = 0;
    let failedTools = 0;
    let freeGuardRoundUsed = false;
    let freeOpenRoundUsed = false;
    let lateWriteUsed = false;
    // Set when the model asks for tools past the round limit: it gets one more call, in which no tool can run, to answer from
    // what it has. A web search that pauses there gets no such call, and the turn ends with the fixed line.
    let lastCall = false;
    // At most one answer of a turn goes back to the model, whatever the reasons.
    let sentBack = false;
    // The answer that went back for naming a card: it goes out when the turn brings no other one. `changed` counts the
    // changes it knew of.
    let firstAnswer: { text: string; cited: MarkedText; used: readonly string[] | undefined; reaction: Reaction | undefined; changed: number } | undefined;
    const noOther = (name: Parameters<typeof line>[0]): Ending => {
      // An answer held back was written before a later change, so it may deny what is now real.
      if (firstAnswer === undefined || changed.length > firstAnswer.changed) {
        if (changed.length > 0) logger.info({ event: 'changes_told', changes: changed.length, first_answer: firstAnswer !== undefined }, 'the turn ends without an answer after a change');
        return this.fixedEnding(name);
      }
      logger.info({ event: 'first_answer_kept' }, 'no other answer after one was sent back');
      ({ used, cited, reaction } = firstAnswer);
      // The card may have been posted after this answer was written.
      return finish(turn.context.turn?.ideaCardPosted === true ? withoutNotSent(firstAnswer.text) : firstAnswer.text);
    };
    for (;;) {
      if (!(await turn.stillServed())) return lost();
      // Usage of this pool that could not be stored blocks further calls until it is written.
      if (!(await this.spend.flush(turn.pool))) return noOther('failed');
      const { tools, held } = await this.offeredTools(turn, search);
      const releaseSearches = (): void => this.releaseSearches(turn.userId, held);
      const request: Anthropic.MessageCreateParamsNonStreaming = {
        model: turn.choice.model,
        max_tokens: turn.choice.maxTokens,
        // A 1 hour system cache entry and up to two on the history of a private conversation, then the default 5 minute automatic cache on the conversation tail: 4 marks, the most the API takes.
        // The last call leaves the tail entry out: its other `tool_choice` makes the cached messages useless. The system entry still holds, and the history carries no mark then, nor in a turn that can not read its cache (`readsCache`).
        ...(lastCall ? {} : { cache_control: { type: 'ephemeral' as const } }),
        system: turn.system,
        // The last call keeps the turn's tools, since the model refuses a conversation whose tools changed, and may call none, a web search included.
        ...(tools.length > 0 ? { tools } : {}),
        ...(tools.length > 0 && lastCall ? { tool_choice: { type: 'none' as const } } : {}),
        messages: requestMessages(history?.messages ?? [], question, said, !lastCall && readsCache(turn) ? HISTORY_MARK : null),
        output_config: { effort: turn.choice.effort },
      };
      let reservation: Awaited<ReturnType<SpendLedger['reserve']>>;
      try {
        reservation = await this.spend.reserve(turn.pool, maxRequestCostMicroUsd(request, turn.files));
      } catch (error) {
        releaseSearches();
        throw error;
      }
      // A pool held only by other calls in flight may fit again in a moment;
      // only a spent pool gets the month's budget line.
      if (reservation === 'held') {
        releaseSearches();
        return noOther('budgetHeld');
      }
      if (reservation === 'spent') {
        releaseSearches();
        return noOther(turn.pool === 'member' ? 'memberBudgetReached' : 'budgetReached');
      }
      let response: Anthropic.Message;
      try {
        if (!slotTaken && !this.limiter.take(turn.userId, clock().getTime())) {
          logger.info({ event: 'rate_limited' }, 'rate limited');
          return noOther('rateLimited');
        }
        slotTaken = true;
        await markStatusAnswered(turn.context.turn);
        turn.live.begin();
        try {
          response = await this.options.model.createMessage(request);
        } catch (error) {
          logError(logger, error, 'model_call_failed');
          // One row the API does not take would fail every later question of the chat too, so the question goes once more
          // without the history, unless the turn already changed something, which a second try could do twice.
          if (history !== undefined && history.rows > 0 && error instanceof Anthropic.APIError && error.status === 400 && !leftBehind(left)) {
            refusedHistory = { rows: history.rows, estimated_tokens: history.tokens };
            history = undefined;
            continue;
          }
          // A 400 on a request that carries a file is the model refusing the file itself (corrupt, protected, too many pages); a 413 means the request is too large for the API.
          if (firstAnswer === undefined && turn.files.length > 0 && error instanceof Anthropic.APIError && (error.status === 400 || error.status === 413)) return { ...this.fixedEnding('fileRejected'), record: false };
          return noOther(isBusyError(error) ? 'busy' : 'failed');
        }
        if (refusedHistory !== undefined) {
          logger.warn({ event: 'history_refused', ...refusedHistory }, 'the request passed without its history');
          refusedHistory = undefined;
        }
        await this.countSearches(turn.userId, response, turnUrls, search);
        sources.noteWeb(response.content);
        noteSearches(turn.live, response.content);
        if (history !== undefined && !historyLogged) {
          historyLogged = true;
          const { cacheReadTokens, cacheWriteTokens } = tokenCounts(response.usage);
          logger.info({ event: 'history_built', rows: history.rows, estimated_tokens: history.tokens, moved: history.moved, short: history.short, cached_tokens: cacheReadTokens, written_tokens: cacheWriteTokens }, 'history built');
        }
        if (!(await this.recordUsage(reservation.at, turn.pool, turn.userId, turn.choice.model, response.usage))) return noOther('failed');
      } finally {
        // The usage, once recorded, is counted as unrecorded or stored spend, so the hold can go.
        reservation.release();
        releaseSearches();
      }

      if (response.content.some(isSearchBlock)) {
        searchedInTurn = true;
        if (response.content.some((block) => block.type === 'web_search_tool_result' && Array.isArray(block.content) && block.content.length > 0)) lookups.gaveResult = true;
        if (response.content.some((block) => block.type === 'web_search_tool_result' && !Array.isArray(block.content))) lookups.searchFailed = true;
        // Search results are untrusted: earlier grants are dropped and no more are given in this turn, and no invite either.
        closePings(turn.context.turn?.pings);
        endOwnWords(turn.context.turn);
      }

      switch (response.stop_reason) {
        case 'refusal':
          logger.info({ event: 'model_refused' }, 'model refused');
          return noOther('refusal');
        case 'max_tokens':
        case 'model_context_window_exceeded':
          logger.info({ event: 'model_cut_off', reason: response.stop_reason }, 'model cut off');
          return noOther('cutOff');
        case 'pause_turn':
          if (lastCall || rounds >= turn.maxRounds) return noOther(this.tooManySteps(turn.maxRounds));
          rounds += 1;
          said.push({ role: 'assistant', content: response.content });
          continue;
        case 'tool_use': {
          // No tool gets a mark, so none reaches a card, a reminder or a stored text.
          const asks = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use').map((call) => ({ ...call, input: citations.withoutMarks(call.input) }));
          if (asks.length > 0) {
            if (lastCall) return noOther(this.tooManySteps(turn.maxRounds));
            const loads = asks.filter((call) => call.name === LOAD_TOOLS);
            const calls = asks.filter((call) => call.name !== LOAD_TOOLS);
            // A response that only loads tools takes no round.
            if (calls.length === 0 && groups.mayLoad) {
              said.push({ role: 'assistant', content: response.content }, ...roundMessages({ loads: loads.map((call) => groups.load(call)) }));
              continue;
            }
            const refusedLinear = this.refusedLinearWrites(calls, turn);
            const freeRound = refusedLinear.size > 0 && !freeGuardRoundUsed;
            // A member's round that opens a file is not counted, once per turn; past the last round it is let through to try.
            const mayOpen = !freeRound && !freeOpenRoundUsed && turn.context.tier === 'member' && calls.slice(0, turn.maxCallsPerRound).some((call) => call.name === 'open_chat_file');
            const pastLast = rounds >= turn.maxRounds;
            // Changes sent back to be asked for as one card are no steps: the model asks for them again.
            turn.live.plan(calls.filter((_, index) => !freeRound || !refusedLinear.has(index)).map((call) => ({ id: call.id, tool: call.name })));
            // An officer's first Linear write still runs after the last round, once per turn: looking up the team and the tasks takes both rounds, and the card is what was asked for.
            const lateWrite =
              pastLast &&
              !freeRound &&
              !lateWriteUsed &&
              turn.context.tier === 'member' &&
              turn.tools.some((tool) => LINEAR_WRITE_TOOLS.has(tool.name)) &&
              turn.context.turn?.cards?.linearPosted !== true &&
              calls.slice(0, turn.maxCallsPerRound).some((call) => LINEAR_WRITE_TOOLS.has(call.name));
            if (freeRound) freeGuardRoundUsed = true;
            else if (pastLast && !mayOpen && !lateWrite) {
              lastCall = true;
              failedTools += calls.length;
              for (const call of calls) turn.live.end(call.id, 'not_run');
              logger.info({ event: 'last_call', rounds }, 'round limit reached, answering without tools');
              said.push(
                { role: 'assistant', content: response.content },
                { role: 'user', content: asks.map((call) => ({ type: 'tool_result' as const, tool_use_id: call.id, content: LAST_CALL_NOTICE, is_error: true })) },
              );
              continue;
            } else rounds += 1;
            if (lateWrite) lateWriteUsed = true;
            const guardRefusalCounts = turn.context.turn?.cards?.linearPosted === true;
            const held = turn.files.length;
            const askedBefore = turn.context.turn?.detailsAsked === true;
            const results = await this.runTools(calls, turn, sources, citations, lookups, searchedInTurn, refusedLinear, turnUrls, changed);
            if (calls.length > 0) lookedUp = true;
            if (results === null) return lost();
            if (!Array.isArray(results)) {
              if (results.kind === 'model') logger.info({ event: 'answered', tier: turn.context.tier, model: turn.choice.model, rounds }, 'answered');
              return results;
            }
            // A new task sent back for its priority or labels is no step: the model asks for the same card again, once.
            if (!askedBefore && turn.context.turn?.detailsAsked === true && !freeRound) {
              rounds -= 1;
              if (lateWrite) lateWriteUsed = false;
            }
            if (mayOpen && (pastLast || turn.files.length > held)) {
              freeOpenRoundUsed = true;
              rounds -= 1;
            }
            failedTools += results.filter((result, index) => result.is_error === true && (!refusedLinear.has(index) || guardRefusalCounts)).length;
            said.push({ role: 'assistant', content: response.content });
            said.push(...roundMessages({ results, loads: loads.map((call) => groups.load(call)), files: turn.files.slice(held).map(fileBlock) }));
            continue;
          }
          break;
        }
        default:
          break;
      }

      // The marker goes on every turn, before anything reads the answer; only a web chat turn keeps the reaction.
      const marked = takeReaction(history === undefined ? answerText(response.content, citations) : withoutCopiedMark(answerText(response.content, citations), new Set([...history.times, berlinDateTime(turn.at)])));
      const sourced = takeSources(withoutOldFaces(marked.text));
      const told = turn.context.turn?.scheduled === true ? sourced.text.replace(NOTHING_NEW_MARK, '').trim() : sourced.text;
      // Before the marks are read, so that their places are those of the text every surface shows.
      cited = citations.read(readableEmails(told));
      const text = turn.context.turn?.ideaCardPosted === true ? withoutNotSent(cited.text) : cited.text;
      // Silence hides everything from the person, so it takes a look-up, none that failed or was left out, and no answer held back. Anything else is a failed run.
      if (turn.context.turn?.quiet === true && told !== sourced.text.trim() && !/[\p{L}\p{N}]/u.test(text)) {
        const whole = firstAnswer === undefined && (lookedUp || searchedInTurn) && failedTools === lookups.repaired && !lookups.searchFailed && !lookups.summaryHeld;
        logger.info({ event: 'nothing_new', whole, failed_tools: failedTools, rounds }, 'a quiet run found nothing to tell');
        return whole ? { kind: 'fixed', text: '', nothingNew: true } : noOther('failed');
      }
      used = citations.resolved(sourced.used);
      reaction = turn.reactions === true ? marked.reaction : undefined;
      // A posted confirmation card is the whole answer: its own text says what will happen and its done line follows the press.
      // A short one-paragraph note beside it only restates the card and is withheld; text is sent when a tool failed,
      // a summary was held back, the model asks the person something, or the answer carries more than the card (several
      // paragraphs or a long text).
      const cardsPosted = turn.context.turn?.cards?.posted ?? 0;
      if (cardsPosted > 0) {
        const { notDone, rest } = splitNotDone(text);
        if (rest.length === 0 || (!lookups.summaryHeld && restatesCard(rest, failedTools))) {
          // The turn's one card says itself what is not on it, so an answer of such lines alone would say it twice. A tool
          // that failed may be told in them only: the card was written before the model knew of it.
          const onCard = rest.length === 0 && cardsPosted === 1 && turn.context.turn?.cards?.saysNotIncluded === true && failedTools === lookups.repaired;
          logger.info({ event: 'answer_withheld', cards: cardsPosted, not_done: notDone.length > 0, on_card: onCard }, 'the text beside a posted card is withheld');
          return { ...finish(onCard ? '' : notDone), withheld: true };
        }
      }
      if (text.length === 0) return noOther('noAnswer');
      // The marker of a follow-up with nothing to add says nothing of what the turn did on the way to it.
      if (leftBehind(left) && turn.followUpInstruction !== undefined && text.split(NO_CHANGE).join('').trim() === '') return noOther('noAnswer');
      // The first response is already the answer, so no tool ran: it is sent back once when it states what only a lookup shows.
      const noLookup = !lookedUp && !searchedInTurn && turn.files.length === 0 && turn.context.turn?.followUpContext === undefined;
      const unchecked = noLookup && claimsUnchecked(text, turn.text, rosters.length > 0);
      // The rows of cards stand in the main chat, so a separate chat asks whether any card asked for in it still waits.
      const noCard =
        cardsPosted === 0 && !cardWaits && namesOwnCard(text) && (turn.context.conversationId === null || (await this.options.tools.openCardKind(turn.context)) === null);
      if (!sentBack && !lastCall && (unchecked || noCard)) {
        sentBack = true;
        if (noCard) firstAnswer = { text, cited, used, reaction, changed: changed.length };
        logger.info({ event: 'answer_sent_back', unchecked, no_card: noCard }, 'answer sent back to the model once');
        said.push({ role: 'assistant', content: response.content }, { role: 'user', content: [...(unchecked ? [CHECK_FIRST] : []), ...(noCard ? [NO_CARD_POSTED] : [])].join('\n\n') });
        continue;
      }
      logger.info({ event: 'answered', tier: turn.context.tier, model: turn.choice.model, rounds }, 'answered');
      return finish(text);
    }
  }

  /**
   * The tools of one model call: the turn's own, plus Anthropic's web search
   * while the asker has searches left today. `max_uses` is always
   * WEB_SEARCH_MAX_USES while any search is left, so the tools array (the
   * first part of the cached prompt prefix) stays byte-identical from call to
   * call. `searchesInFlight` still holds only what is left, so the offer
   * stops once concurrent calls and uncounted searches (`unrecorded`, a store
   * failure) use the day up. The first call of a turn decides for the whole
   * turn: Sonnet 5.6 refuses a conversation whose tools changed after it
   * started thinking. A turn may therefore pass the daily cap by at most
   * WEB_SEARCH_MAX_USES searches per remaining model call. A store that cannot
   * be read at the first call offers no search.
   */
  private async offeredTools(turn: Turn, search: { unrecorded: number; offered?: boolean }): Promise<{ tools: Anthropic.ToolUnion[]; held: number }> {
    // A follow-up carries an answer page's internal text, which must never reach an outbound request: it is offered the
    // in-app reads only, and no web search.
    const own = groupedTools(turn.tools, turn.groupRules);
    if (turn.context.turn?.followUpContext !== undefined) return { tools: own, held: 0 };
    if (!turn.webSearch) return { tools: own, held: 0 };
    if (search.offered === false) return { tools: own, held: 0 };
    const fixed = search.offered === true;
    search.offered = fixed;
    const cap = this.options.webSearchDailyPerUser ?? 0;
    if (cap <= 0) return { tools: own, held: 0 };
    let used: number;
    try {
      used = await this.options.store.webSearchesUsed(turn.userId, berlinDate(this.options.clock()));
    } catch (error) {
      logError(this.options.logger, error, 'web_search_cap_failed');
      if (!fixed) return { tools: own, held: 0 };
      used = cap;
    }
    // Read and held in one step: no await between them, so concurrent turns of one asker never share the same remainder.
    const left = cap - used - search.unrecorded - (this.searchesInFlight.get(turn.userId) ?? 0);
    if (left <= 0 && !fixed) return { tools: own, held: 0 };
    const held = Math.max(0, Math.min(WEB_SEARCH_MAX_USES, left));
    search.offered = true;
    if (held > 0) this.searchesInFlight.set(turn.userId, (this.searchesInFlight.get(turn.userId) ?? 0) + held);
    return { tools: [...own, { type: 'web_search_20250305', name: 'web_search', max_uses: WEB_SEARCH_MAX_USES }], held };
  }

  /** Gives back the searches one model call held, once they are counted in the store or the call is over. */
  private releaseSearches(userId: number, held: number): void {
    if (held <= 0) return;
    const left = (this.searchesInFlight.get(userId) ?? 0) - held;
    if (left > 0) this.searchesInFlight.set(userId, left);
    else this.searchesInFlight.delete(userId);
  }

  /**
   * Counts the searches one response made against the asker's day, and keeps
   * the addresses it returned, from its result blocks and from the citations of
   * its text. Only counts reach the log, never a query or a result.
   */
  private async countSearches(userId: number, response: Anthropic.Message, urls: Set<string>, search: { unrecorded: number }): Promise<void> {
    for (const block of response.content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        for (const result of block.content) addTurnUrl(urls, result.url);
      } else if (block.type === 'text') {
        for (const citation of block.citations ?? []) if (citation.type === 'web_search_result_location') addTurnUrl(urls, citation.url);
      }
    }
    const count = webSearchRequests(response.usage);
    if (count <= 0) return;
    try {
      await this.options.store.addWebSearches(userId, berlinDate(this.options.clock()), count);
    } catch (error) {
      logError(this.options.logger, error, 'web_search_count_failed');
      search.unrecorded += count;
    }
    this.options.logger.info({ event: 'web_search', count }, 'web search used');
  }

  private tooManySteps(rounds: number): 'tooManySteps' {
    this.options.logger.info({ event: 'tool_rounds_capped', rounds }, 'tool rounds capped');
    return 'tooManySteps';
  }

  /**
   * The one place that refuses Linear card-writing calls that would spread one
   * request over several cards: more than one such call in one model response,
   * or any such call after this turn already posted a Linear card.
   */
  private refusedLinearWrites(calls: readonly Anthropic.ToolUseBlock[], turn: Turn): ReadonlySet<number> {
    if (!turn.tools.some((tool) => LINEAR_WRITE_TOOLS.has(tool.name))) return new Set();
    const indexes = calls.flatMap((call, index) => (LINEAR_WRITE_TOOLS.has(call.name) ? [index] : []));
    if (indexes.length === 0) return new Set();
    if (indexes.length > 1 || turn.context.turn?.cards?.linearPosted === true) return new Set(indexes);
    return new Set();
  }

  /**
   * Runs one round of tool calls. The turn's access rule is checked again
   * right before each dispatch, so access lost during a model call or an
   * earlier tool never reaches Linear, mail or the knowledge base; null then,
   * and nothing more runs. A response that calls ask_code runs its ask_code
   * calls first and alone: the first that returns a code reply ends the turn
   * with it, the other calls of that response are not run and get no result,
   * and the main model never reads it. An ask_code call refused before it
   * starts (bad input, unknown repository) is an ordinary error result, and
   * the rest of the response then runs in order. The round's call cap is
   * applied first: an ask_code past it is not run and gets the limit notice.
   * A summarize_chat call runs after the lookups of its response: once any
   * lookup of the turn gave a result, no summary is made and the call gets
   * one fixed notice, decided before its input is read, so that it tells
   * nothing about the chat it names.
   */
  private async runTools(
    calls: Anthropic.ToolUseBlock[],
    turn: Turn,
    sources: SourceCollector,
    citations: Citations,
    lookups: Lookups,
    searched: boolean,
    refusedLinear: ReadonlySet<number>,
    turnUrls: Set<string>,
    changed: string[],
  ): Promise<Anthropic.ToolResultBlockParam[] | Ending | null> {
    // Kept by the position of the call, whatever the order the calls run in.
    const results = new Array<Anthropic.ToolResultBlockParam>(calls.length);
    const fileTurn: FileTurn = !searched && turn.context.turn?.onlyRepliedFiles === true ? 'replied' : 'other';
    // Loaded or not, an offered tool runs; one that was not offered never does.
    const offers = (name: string): boolean => turn.tools.some((tool) => tool.name === name);
    // Read per call: a file opened by one call limits the calls after it.
    const toolContext = (): ToolContext => ({ ...turn.context, offers, ...(turn.files.length === 0 && !searched ? {} : { fileTurn, files: turn.files }) });
    const askedCode = new Map<number, ToolOutcome>();
    const badCalls: string[] = [];
    for (const [index, call] of calls.entries()) {
      // The round's cap admits calls by position first; an ask_code past it gets the limit notice below like any call.
      if (call.name !== 'ask_code' || (turn.maxCallsPerRound !== undefined && index >= turn.maxCallsPerRound)) continue;
      if (!(await turn.stillServed())) return null;
      turn.live.step(call.name, call.id);
      const outcome = await this.options.tools.run(call.name, call.input, toolContext());
      if (outcome === null) return null;
      turn.live.end(call.id, outcome.isError ? 'failed' : 'done');
      // The code answer goes out like any answer, with no sources and no link the turn vouched for, and under its output guard.
      if (outcome.codeAnswer !== undefined) return { kind: 'model', text: withoutOldFaces(outcome.codeAnswer), sources: [], turnUrls: new Set<string>(), code: true, ...(outcome.codeFixed ? { fixed: true as const } : {}), ...(outcome.after === undefined ? {} : { after: outcome.after }) };
      askedCode.set(index, outcome);
    }
    const refusal = calls.some((call, index) => refusedLinear.has(index) && (call.name === 'create_issue' || call.name === 'add_comment'))
      ? SEPARATE_LINEAR_MESSAGE_REFUSAL
      : MULTIPLE_LINEAR_CHANGES_REFUSAL;
    for (const [index, call] of summariesAfterLookups(calls)) {
      const asked = askedCode.get(index);
      if (asked !== undefined) {
        results[index] = { type: 'tool_result', tool_use_id: call.id, content: asked.content, ...(asked.isError ? { is_error: true } : {}) };
        continue;
      }
      if (refusedLinear.has(index)) {
        turn.live.end(call.id, 'not_run');
        results[index] = {
          type: 'tool_result',
          tool_use_id: call.id,
          content: JSON.stringify({ error: refusal }),
          is_error: true,
        };
        continue;
      }
      if (turn.maxCallsPerRound !== undefined && index >= turn.maxCallsPerRound) {
        turn.live.end(call.id, 'not_run');
        results[index] = { type: 'tool_result', tool_use_id: call.id, content: TOOL_LIMIT_NOTICE, is_error: true };
        continue;
      }
      if (!(await turn.stillServed())) return null;
      // A quiet run has to know whether the chat matters before it may be silent, so there the summary is made first.
      const quiet = turn.context.turn?.quiet === true;
      if (call.name === 'summarize_chat' && offers(call.name) && lookups.gaveResult && !quiet) {
        lookups.summaryHeld = true;
        this.options.logger.info({ event: 'summary_held' }, 'a chat summary beside other lookups is not made');
        turn.live.end(call.id, 'not_run');
        results[index] = { type: 'tool_result', tool_use_id: call.id, content: SUMMARY_NOT_ALONE };
        continue;
      }
      turn.live.step(call.name, call.id);
      const cardsBefore = turn.context.turn?.cards?.posted ?? 0;
      const outcome =
        call.name === 'ask_chat_history' && offers(call.name)
          ? await this.askHistory(call.input, turn, lookups)
          : call.name === 'summarize_chat' && offers(call.name)
            ? await this.askSummary(call.input, turn)
            : await this.options.tools.run(call.name, call.input, toolContext());
      if (outcome === null) return null;
      if ('summary' in outcome) {
        if (quiet && lookups.gaveResult) {
          lookups.summaryHeld = true;
          turn.live.end(call.id, 'done');
          results[index] = { type: 'tool_result', tool_use_id: call.id, content: outcome.summary.kind === 'summary' ? SUMMARY_MATTERS_NOT_ALONE : SUMMARY_NOT_ALONE };
          continue;
        }
        turn.live.end(call.id, outcome.summary.kind === 'summary' || outcome.answered ? 'done' : 'failed');
        return outcome.summary;
      }
      turn.live.end(call.id, outcome.isError ? 'failed' : (turn.context.turn?.cards?.posted ?? 0) > cardsBefore ? 'waiting_for_you' : 'done');
      if (outcome.fixedReply !== undefined) return { kind: 'fixed', text: outcome.fixedReply, record: false, ...(outcome.after === undefined ? {} : { after: outcome.after }) };
      if (outcome.file !== undefined) turn.files.push(outcome.file);
      if (outcome.changed !== undefined) changed.push(outcome.changed);
      if (!outcome.isError && outcome.empty !== true && LOOKUP_TOOLS.has(call.name)) lookups.gaveResult = true;
      if (!outcome.isError) sources.note(call.name, outcome.content, call.input);
      if (outcome.badCall === true) badCalls.push(call.name);
      else if (!outcome.isError && lookups.badCalls.includes(call.name)) {
        lookups.badCalls.splice(lookups.badCalls.indexOf(call.name), 1);
        lookups.repaired += 1;
      }
      // Only the structured addresses a tool opted in; never anything read from its text.
      if (!outcome.isError) for (const url of outcome.links ?? []) addTurnUrl(turnUrls, url);
      // A tool name is model output; only names of real tools reach the log.
      const tool = isToolName(call.name) ? call.name : 'unknown_tool';
      this.options.logger.debug({ event: 'tool_call', tool, isError: outcome.isError }, 'tool call');
      results[index] = {
        type: 'tool_result',
        tool_use_id: call.id,
        content: outcome.isError ? outcome.content : citations.withIds(call.name, outcome.content),
        ...(outcome.isError ? { is_error: true } : {}),
      };
    }
    // Only a later round answers a wrong call; a good one beside it asked for something else.
    lookups.badCalls.push(...badCalls);
    return results;
  }

  /**
   * What the turn gets of Rais's notes about the asker, nothing outside their private chat: the notes or the word that
   * they are off, and the tools to change them, which a thread, a follow-up and a scheduled run go without.
   */
  private async notesAbout({ context, userId }: Turn): Promise<{ block: string | null; on: boolean; tools: Anthropic.Tool[] }> {
    const none = { block: null, on: false, tools: [] };
    if (!inOwnPrivateChat(context)) return none;
    try {
      const { enabled, notes } = await this.options.store.notes.list(userId);
      if (!enabled) return { block: NOTES_OFF, on: false, tools: [] };
      const lines = notes.map((note) => `${shortNoteId(note)}, ${berlinDate(note.at)}, ${JSON.stringify(note.text)}`);
      const readOnly = context.turn?.thread === true || context.turn?.followUpContext !== undefined || context.turn?.scheduled === true;
      return { block: lines.length === 0 ? null : `${NOTES_BLOCK}\n${lines.join('\n')}`, on: true, tools: readOnly ? [] : NOTE_TOOLS };
    } catch (error) {
      logError(this.options.logger, error, 'notes_read_failed');
      return none;
    }
  }

  /** What the turn is told of its chat: the history of a private conversation, else the window, also when the start of the history can not be read. A follow-up on a page keeps the window. */
  private async turnContext(turn: Turn): Promise<TurnContext> {
    const key = windowKey(turn.context);
    const conversing = key.chatId > 0 && key.threadId === null && turn.context.turn?.followUpContext === undefined;
    const short = !readsCache(turn);
    const conversation = conversing ? await this.options.memory.conversation(key, short) : null;
    return conversation === null ? this.windowContext(turn, key) : this.conversationContext(turn, key, conversation, short);
  }

  /** The window as blocks: what `surroundings` gives, then the newest RECENT_MESSAGES messages word for word. */
  private async windowContext(turn: Turn, key: WindowKey): Promise<TurnContext> {
    const { recent, older } = await this.options.memory.context(key);
    const [blocks] = await this.surroundings(turn, key, recent, async () => ({ summary: null, brief: older.length === 0 ? null : await this.briefOf(turn, key, older), older, gap: false }));
    if (recent.length > 0) blocks.push(`${RECENT_BLOCK}\n${transcript(recent, markedAsker(key))}`);
    return { blocks, cardWaits: hasWaitingCard(key.askerId, older, recent) };
  }

  /** A private conversation: its history as earlier messages of the request, and as blocks what `surroundings` gives and the state of its cards and reactions. */
  private async conversationContext(turn: Turn, key: WindowKey, conversation: ConversationHistory, short: boolean): Promise<TurnContext> {
    const { history, older, moved } = conversation;
    const now = this.options.clock();
    const [blocks, { summary }] = await this.surroundings(turn, key, history, () => this.earlierPart(turn, key, conversation));
    const states = stateLines(history, now);
    if (states.length > 0) blocks.push(`${STATES_BLOCK}\n${states.join('\n')}`);
    return {
      blocks,
      cardWaits: hasWaitingCard(key.askerId, older, history),
      history: {
        messages: historyMessages(history, HISTORY_INTRO, markedAsker(key), summary === null ? null : `${SUMMARY_BLOCK}\n  ${indentLaterLines(summary)}`),
        rows: history.length,
        tokens: historyTokens(history, now),
        moved,
        short,
        times: new Set(history.map((line) => berlinDateTime(line.date))),
      },
    };
  }

  /**
   * What is told of a private conversation before its history: the running summary, brought up to the start when it does not
   * reach it, and a brief of the older messages the summary does not cover. The brief is started once the step has taken
   * BRIEF_BESIDE_MS, or at once when it gave nothing or ended short of the start. The turn waits BRIEF_TIMEOUT_MS for both
   * together; a step that takes longer is stored for the next question, a brief nobody waits for any more is stopped. The
   * summary is always the stored one as this reader may have it, read again after every wait, since a message it covers may
   * have been forgotten meanwhile. A brief that starts after a wait reads its messages again for the same reason. Earlier
   * messages in neither are told as a gap.
   */
  private async earlierPart(turn: Turn, key: WindowKey, { older, start, summary: stored, rank }: ConversationHistory): Promise<EarlierPart> {
    const { memory, clock, briefTimeoutMs = BRIEF_TIMEOUT_MS } = this.options;
    const startedAt = clock().getTime();
    const beyond = (summary: ConversationSummary | null): readonly ContextLine[] => (summary === null ? older : older.filter((line) => !isBefore(line, summary.to)));
    const stop = new AbortController();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number): Promise<null> => new Promise((resolve) => timers.push(setTimeout(() => resolve(null), ms)));
    const end = after(briefTimeoutMs);
    let beside: ReturnType<typeof setTimeout> | undefined;
    /** The messages a brief after a wait no longer found: they are told of by nothing, neither a gap nor their links. */
    const gone = new Set<number>();
    // One brief a turn, of the lines it is first asked for.
    let started: Promise<{ text: string; rows: number } | null> | undefined;
    let waited = false;
    const briefOn = (lines: readonly ContextLine[]): NonNullable<typeof started> => {
      const write = async (): Promise<{ text: string; rows: number } | null> => {
        const stored = waited ? await memory.stillStored(key, lines) : lines;
        // A read that failed proves nothing gone.
        if (stored === null) return null;
        const found = new Set(stored.map((line) => line.messageId));
        for (const line of lines) if (!found.has(line.messageId)) gone.add(line.messageId);
        const timeoutMs = briefTimeoutMs - (clock().getTime() - startedAt);
        const text = stored.length === 0 || timeoutMs <= 0 ? null : await this.briefOf(turn, key, stored, { timeoutMs, stop: stop.signal });
        return text === null ? null : { text, rows: stored.length };
      };
      return (started ??= write());
    };
    try {
      let summary = stored;
      let brief: Awaited<ReturnType<typeof briefOn>> = null;
      if (!reachesStart(stored, start) && this.limiter.hasRoom(turn.userId, startedAt)) {
        const step = memory.summaries.fill(key, (earlier, messages) => this.brief.condense(earlier, transcript(messages, markedAsker(key)), { pool: turn.pool, userId: turn.userId }));
        waited = true;
        // Only a wait: a brief that is there first ends it, one that failed does not.
        const due = new Promise<void>((resolve) => timers.push((beside = setTimeout(resolve, BRIEF_BESIDE_MS))));
        await Promise.race([step, end, due.then(async () => (await briefOn(beyond(stored))) ?? end)]);
        // The step was first: the timer beside it must not start a brief of messages the summary now covers.
        clearTimeout(beside);
        summary = await memory.summaries.stored(key, rank);
      }
      if (beyond(summary).length > 0) {
        brief = await Promise.race([briefOn(beyond(summary)), end]);
        summary = await memory.summaries.stored(key, rank);
      }
      // A summary forgotten after the brief began leaves messages that neither tells of.
      const left = beyond(summary);
      const uncovered = left.filter((line) => !gone.has(line.messageId)).length;
      // Where all that was left to tell of has been deleted, nothing is missing.
      const gap = uncovered === 0 ? left.length === 0 && !reachesStart(summary, start) : uncovered > (brief?.rows ?? 0);
      return { summary: summary?.text ?? null, brief: brief?.text ?? null, older: older.filter((line) => !gone.has(line.messageId)), gap };
    } finally {
      stop.abort();
      timers.forEach(clearTimeout);
    }
  }

  /** The brief of these messages for the question. It is not a question and takes no slot of the hourly limit, but a person already at the limit gets none: the turn ends without a model call. */
  private briefOf(turn: Turn, key: WindowKey, older: readonly ContextLine[], limits?: { timeoutMs: number; stop: AbortSignal }): Promise<string | null> {
    if (!this.limiter.hasRoom(turn.userId, this.options.clock().getTime())) return Promise.resolve(null);
    return this.brief.brief(transcript(older, markedAsker(key)), turn.text, { pool: turn.pool, userId: turn.userId }, limits);
  }

  /**
   * The blocks around the messages sent word for word, in order: recalled messages, the person's other separate chats by title, and the brief of the older part
   * (always condensed, never word for word). Every block is labelled as quoted chat data. The older part is left out when
   * the brief is skipped by the spend guard or fails; the answer never waits on it.
   */
  private async surroundings(turn: Turn, key: WindowKey, recent: readonly ContextLine[], before: () => Promise<EarlierPart>): Promise<[string[], EarlierPart]> {
    const askerId = markedAsker(key);
    const facts = turn.context.turn;
    const people = (lines: readonly ContextLine[]): string[] => lines.filter((line) => !line.bot).map((line) => line.text);
    noteMeetLinks(facts, people(recent));
    if (facts !== undefined) {
      facts.typedBefore = recent.filter((line) => typedBy(line, key.askerId)).map((line) => typedPart(line.text));
      const before = askedBackAbout(recent, key.askerId);
      if (before !== '') facts.askedBefore = before;
    }
    const [earlier, recalled, otherChats] = await Promise.all([before(), this.autoRecall(key, turn.text, recent), this.otherChats(key)]);
    const { summary, brief, older, gap } = earlier;
    const blocks: string[] = [];
    if (recalled.length > 0) blocks.push(`${RECALL_BLOCK}\n${recalled.map((hit) => recallLine(hit, askerId !== undefined)).join('\n')}`);
    noteRecalledMeetLinks(facts, key.chatId, recalled);
    if (otherChats.length > 0) blocks.push(`${OTHER_CHATS_BLOCK}\n${otherChats.join('\n')}`);
    if (brief !== null) {
      blocks.push(`${BRIEF_BLOCK}\n${brief}`);
    }
    if (brief !== null || summary !== null) noteMeetLinks(facts, people(older));
    if (gap) blocks.push(EARLIER_GAP);
    this.options.logger.info(
      { event: 'context_built', recent: recent.length, older_chars: transcript(older, askerId).length, summary_used: summary !== null, brief_used: brief !== null, recall_hits: recalled.length, other_chats: otherChats.length },
      'context built',
    );
    return [blocks, earlier];
  }

  /** The knowledge pages that cover the question; null when none does or this turn may not search them. */
  private async pagesFor(turn: Turn): Promise<ToolOutcome | null> {
    if (turn.context.turn?.followUpContext !== undefined || !turn.tools.some((tool) => tool.name === 'get_knowledge_page')) return null;
    return this.options.tools.pagesCovering(turn.text, turn.context);
  }

  /** The member lists of the groups the question names; none when the lookup fails. */
  private async rosters(turn: Turn): Promise<string[]> {
    try {
      return await this.options.tools.rostersNamedIn(turn.text, turn.context);
    } catch (error) {
      logError(this.options.logger, error, 'roster_lookup_failed');
      return [];
    }
  }

  /** The other separate chats of the person asking, as lines; none when the read fails. */
  private async otherChats(key: WindowKey): Promise<string[]> {
    try {
      return await this.options.memory.otherChats(key);
    } catch (error) {
      logError(this.options.logger, error, 'other_chats_failed');
      return [];
    }
  }

  /**
   * Up to AUTO_RECALL_HITS messages the recall finds for the message text in
   * the asker's scope, leaving out the message itself and every message already
   * given word for word. Nothing for a message of fewer than
   * AUTO_RECALL_MIN_WORDS words, and nothing when the recall fails.
   */
  private async autoRecall(key: WindowKey, text: string, given: readonly ContextLine[]): Promise<RecalledMessage[]> {
    if (text.trim().split(/\s+/).filter((word) => word.length > 0).length < AUTO_RECALL_MIN_WORDS) return [];
    try {
      const exclude = new Set([key.messageId, ...(key.siblingIds ?? []), ...given.map((line) => line.messageId)].map((id) => `${key.chatId}:${id}`));
      const found = await this.options.memory.recall({ id: key.askerId, tier: key.tier, ...(key.officer === true ? { officer: true } : {}) }, key.chatId, key.conversationId, {
        query: text,
        exclude,
        fill: true,
        ...(key.inChat === true ? { inChat: true } : {}),
      });
      return found.slice(0, AUTO_RECALL_HITS);
    } catch (error) {
      logError(this.options.logger, error, 'auto_recall_failed');
      return [];
    }
  }

  /**
   * One ask_chat_history call: the history model answers the question over this
   * chat's stored messages in the range, read under the window's access rule.
   * At most MAX_HISTORY_CALLS per turn; later calls are not run.
   */
  private async askHistory(input: unknown, turn: Turn, lookups: Lookups): Promise<ToolOutcome> {
    const fail = (error: string) => ({ content: JSON.stringify({ error }), isError: true });
    const parsed = inputSchemas.ask_chat_history.safeParse(input ?? {});
    if (!parsed.success) return { ...fail(`invalid input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`), badCall: true };
    if (lookups.historyCalls >= MAX_HISTORY_CALLS) return fail(HISTORY_LIMIT_NOTICE);
    lookups.historyCalls += 1;
    const { question, range } = parsed.data;
    const lines = await this.options.memory.history(windowKey(turn.context), range, question);
    noteMeetLinks(turn.context.turn, lines.filter((line) => !line.bot && line.elsewhere === undefined).map((line) => line.text));
    if (lines.length === 0) return { content: JSON.stringify({ range, answer: 'No stored messages of this chat in that range.' }), isError: false, empty: true };
    // The answer is drawn from every line, Rais's own and forwards included.
    if (turn.context.turn !== undefined && lines.some((line) => !typedBy(line, turn.userId))) turn.context.turn.othersText = true;
    const answer = await this.brief.ask(transcript(lines), question, { pool: turn.pool, userId: turn.userId });
    if (answer === null) return fail('The chat history could not be read right now. Answer from what you have.');
    return { content: JSON.stringify({ notice: HISTORY_NOTICE, range, answer }), isError: false };
  }

  /**
   * One summarize_chat call, in order: parse, load the asker's roles once,
   * resolve the target chat among the groups the asker may summarise, check
   * reachability and exclusions, compute placement, read and redact the
   * material for that audience, write and redact the
   * summary, then return it as a typed summary reply. Nothing is sent here:
   * delivery re-checks the asker's standing, roles and exclusions on every
   * attempt. In the target chat or the asker's private chat the reply stays
   * there; its text is kept out of chat memory, and in the private chat it stands on an answer page. In any other group every outcome is for the
   * asker privately and the group gets one fixed line; a name matching several
   * chats goes privately when asked in a group. No model round ever reads the
   * summary.
   */
  private async askSummary(input: unknown, turn: Turn): Promise<ToolOutcome | { summary: Extract<Ending, SummaryReply | SummaryLine>; answered?: true } | null> {
    const fail = (error: string) => ({ content: JSON.stringify({ error }), isError: true });
    const parsed = inputSchemas.summarize_chat.safeParse(input ?? {});
    if (!parsed.success) return { ...fail(`invalid input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`), badCall: true };
    const { register, store, logger, clock } = this.options;
    const askerId = turn.context.tier === 'exec' ? turn.context.asker.telegramId : turn.context.askerId;
    const isExec = turn.context.tier === 'exec';
    const currentChatId = turn.context.placement.chatId;
    const { text: failedText, after: failedAfter } = this.fixedEnding('failed');
    const rank: AnswerRank = isExec ? 'exec' : turn.context.tier === 'member' && turn.context.officer === true ? 'officer' : 'member';
    // The reply is only typed here; delivery sends it, re-checking the asker's standing and summary scope on every attempt.
    const concerns = { askerId, originId: currentChatId, rank, failedText, failedAfter };
    const outcome = (text: string, elsewhere: boolean, targetIds: readonly number[] = []): { summary: SummaryLine } => ({
      summary: { kind: 'summary_line', text, targetIds, placement: elsewhere ? 'private' : 'here', ...concerns },
    });
    const refused = (text: string, elsewhere: boolean, targetIds: readonly number[] = []): { summary: SummaryLine } => ({
      summary: { ...outcome(text, elsewhere, targetIds).summary, unmade: true },
    });
    const failed = (elsewhere: boolean) => ({ summary: { ...refused(failedText, elsewhere).summary, after: failedAfter } });
    let roles: Awaited<ReturnType<typeof summaryRoles>>;
    try {
      roles = await summaryRoles(store, register, askerId);
    } catch (error) {
      logError(logger, error, 'summary_scope_failed');
      return failed(await this.askInOtherGroup(parsed.data.chat, currentChatId));
    }
    // Each group is looked up at most once in the call, so a refusal costs the same lookups whatever chat was named.
    const lookups: DecisionLookups = new Map();
    const memberOf = async (chatId: number): Promise<boolean> => (await this.options.probeMember?.(chatId, askerId, lookups)) ?? false;
    const decisions = new Map<number, Promise<boolean>>();
    const canSummarise = (group: AccessGroup): Promise<boolean> => {
      if ((register.memory?.exclude ?? []).includes(group.chatId)) return Promise.resolve(false);
      let decision = decisions.get(group.chatId);
      if (decision === undefined) {
        decision = canSummariseGroup(roles, group, askerId, memberOf).catch((error) => {
          logError(logger, error, 'summary_scope_failed');
          return false;
        });
        decisions.set(group.chatId, decision);
      }
      return decision;
    };
    let resolution: TargetResolution;
    try {
      resolution = await resolveSummaryTarget(parsed.data.chat, register, store, canSummarise);
    } catch (error) {
      logError(logger, error, 'summary_resolve_failed');
      return failed(await this.askInOtherGroup(parsed.data.chat, currentChatId));
    }
    if (resolution.kind === 'none') {
      const elsewhere = await this.askInOtherGroup(parsed.data.chat, currentChatId);
      if (currentChatId < 0 && !elsewhere) {
        // In the named group itself its history answers everyone served there, by that tool's own access rule.
        const readable = !(register.memory?.exclude ?? []).includes(currentChatId) && turn.tools.some((tool) => tool.name === 'ask_chat_history');
        return readable ? fail(SUMMARY_OWN_CHAT) : refused(SUMMARY_DENIED, false);
      }
      const refusal = await summaryRefusal(parsed.data.chat, register, store, memberOf).catch((error: unknown) => {
        logError(logger, error, 'summary_resolve_failed');
        return SUMMARY_DENIED;
      });
      const made = refused(refusal, elsewhere);
      return refusal === SUMMARY_ASK_THERE ? { summary: { ...made.summary, after: SUMMARY_ASK_THERE_AFTER } } : made;
    }
    if (resolution.kind === 'ambiguous') {
      const list = this.summaryFilter(
        `That matches more than one chat you can summarise: ${resolution.keys.join(', ')}. Name the one you mean by its key.`,
      );
      return outcome(list, currentChatId < 0, resolution.chatIds);
    }
    const target = resolution.target;
    const placement = summaryPlacement({ currentChatId, askerId, targetChatId: target.chatId });
    const elsewhere = placement === 'private';
    const targetGroup = register.groups.find((group) => group.chatId === target.chatId);
    if (targetGroup === undefined || !(await canSummarise(targetGroup))) return refused(SUMMARY_DENIED, elsewhere);
    if ((register.memory?.exclude ?? []).includes(target.chatId)) return refused(SUMMARY_DENIED, elsewhere);
    // Judged only now, so a refused asker learns nothing about dates.
    const days = summaryRange(parsed.data.from, parsed.data.to, clock());
    if ('error' in days) return elsewhere ? refused(SUMMARY_WRONG_DAYS, true, [target.chatId]) : fail(days.error);
    const reachable = this.options.probeChat === undefined ? true : await this.options.probeChat(target.chatId).catch(() => false);
    if (!reachable) return refused(SUMMARY_UNREACHABLE, elsewhere, [target.chatId]);
    const includeExec = isExec && (placement === 'private' || currentChatId === askerId);
    // The one name of the chat, for the model and for the reader.
    const title = redact(target.title ?? (await this.storedTitle(target.chatId)) ?? UNTITLED_CHAT);
    let material: SummaryMaterial;
    try {
      const current = turn.context.turn;
      const excludeMessageIds =
        currentChatId === target.chatId && current !== undefined ? [current.messageId, ...(current.siblingIds ?? [])] : [];
      // Officer-rank answers only for a requester of that rank: an exec, or a member on the officer path.
      const include = { exec: includeExec, officer: isExec || (turn.context.tier === 'member' && turn.context.officer === true) };
      material = await collectSummaryMaterial(store, { ...target, title }, include, clock(), { people: this.options.people, logger }, excludeMessageIds, days.range);
    } catch (error) {
      logError(logger, error, 'summary_material_failed');
      return failed(elsewhere);
    }
    // A quiet run ends without a word only by its own answer, since it may have been asked for more than this chat.
    const quiet = turn.context.turn?.quiet === true;
    if (quiet && material.messages === 0) return { content: JSON.stringify({ result: QUIET_CHAT_EMPTY }), isError: false, empty: true };
    if (days.range !== undefined && material.messages === 0) {
      const newest = material.newestOutside === undefined ? undefined : berlinDate(material.newestOutside);
      const line = this.summaryFilter(summaryNoMessages(title, spokenDays(days.range.first, days.range.last, clock(), 'en'), newest === undefined ? undefined : spokenDays(newest, newest, clock(), 'en')));
      if (containsEmail(line)) return failed(elsewhere);
      return { summary: { kind: 'summary_line', text: line, targetIds: [target.chatId], placement, ...concerns }, answered: true };
    }
    // Only a chat read in full can be judged calm.
    const written = await this.brief.summarize(material.text, turn.text, { pool: turn.pool, userId: turn.userId }, quiet && !material.partial);
    if (written === null) return failed(elsewhere);
    const raw = quiet ? written.replace(NOTHING_NEW_MARK, '') : written;
    if (raw !== written && !/[\p{L}\p{N}]/u.test(raw)) return material.partial ? failed(elsewhere) : { content: JSON.stringify({ result: QUIET_CHAT_CALM }), isError: false, empty: true };
    const summary = fitSummary(redact(raw).trim());
    const text = this.summaryText(title, summary, material, days.range);
    if (containsEmail(text)) return failed(elsewhere);
    return { summary: { kind: 'summary', text, about: { title, period: summaryPeriod(material.from, material.to) }, targetIds: [target.chatId], placement, ...concerns } };
  }

  /** The stored title of a chat; undefined when there is none or it cannot be read, which costs no summary. */
  private async storedTitle(chatId: number): Promise<string | undefined> {
    try {
      return (await this.options.store.chatTitles([chatId])).get(chatId)?.trim() || undefined;
    } catch (error) {
      logError(this.options.logger, error, 'summary_title_failed');
      return undefined;
    }
  }

  /**
   * Whether the asking chat is a group other than the chat the query names.
   * Without a resolved target the query is matched against the asking chat
   * alone, so a refusal asked in the target chat itself stays in that chat.
   */
  private async askInOtherGroup(query: string, currentChatId: number): Promise<boolean> {
    if (currentChatId >= 0) return false;
    const current = this.options.register.groups.find((group) => group.chatId === currentChatId);
    if (current === undefined) return true;
    const single: AccessRegister = { ...this.options.register, groups: [current] };
    const resolution = await resolveSummaryTarget(query, single, this.options.store, () => true).catch((): TargetResolution => ({ kind: 'none' }));
    return resolution.kind !== 'found' || resolution.target.chatId !== currentChatId;
  }

  /** Applies the plain-text link filter every delivered summary goes through, in place or privately. */
  private summaryFilter(text: string): string {
    return this.options.filterSummary(text);
  }

  /** The delivered summary text: one plain first line naming the chat in the summary's language, a line naming the days when days were asked, a line on how much was read when older messages were left out, then the summary, through the link filter. */
  private summaryText(title: string, summary: string, { messages, partial, from }: SummaryMaterial, range?: SummaryRange): string {
    const body = withoutOwnHeading(readableEmails(summary), title);
    const language = languageOf(body);
    const extent = partial && from !== undefined ? `\n${summaryExtent(messages, spokenDateTime(from, this.options.clock(), language), language)}` : '';
    const days = range === undefined ? '' : `\n${summaryDays(spokenDays(range.first, range.last, this.options.clock(), language), language)}`;
    return this.summaryFilter(`${summaryHeader(title, language)}${days}${extent}\n\n${body}`);
  }

  /**
   * Stores the usage of one response at `at`, the instant its reservation
   * was admitted; false when the store refused it (it is kept in memory then).
   */
  private recordUsage(at: Date, pool: SpendPool, telegramUserId: number, model: string, usage: Anthropic.Usage): Promise<boolean> {
    const { counts, costMicroUsd } = usageCost(model, usage, webSearchRequests(usage));
    return this.spend.record({ at, pool, telegramUserId, model, ...counts, costMicroUsd });
  }
}

/** What one turn has looked up so far. */
interface Lookups {
  /** The ask_chat_history calls that ran. */
  historyCalls: number;
  /** Whether a lookup gave a result; from then on a summary is not all that was asked. */
  gaveResult: boolean;
  /** Whether a summary was not made for that reason: the answer says so, beside a card too. */
  summaryHeld: boolean;
  /** Tools called wrongly in earlier rounds and not since called well, and how many wrong calls a later one repaired. */
  badCalls: string[];
  repaired: number;
  /** Whether a web search ended in an error. */
  searchFailed: boolean;
}

/** The calls of a response with their positions, each summarize_chat moved behind the last lookup. */
function summariesAfterLookups(calls: readonly Anthropic.ToolUseBlock[]): [number, Anthropic.ToolUseBlock][] {
  const last = calls.findLastIndex((call) => LOOKUP_TOOLS.has(call.name));
  const place = ([index, call]: [number, Anthropic.ToolUseBlock]): number => (call.name === 'summarize_chat' && index < last ? last + 0.5 : index);
  return [...calls.entries()].sort((a, b) => place(a) - place(b));
}

/** A block of the model's own web search: the search call or its results. */
function isSearchBlock(block: Anthropic.ContentBlock): boolean {
  return block.type === 'server_tool_use' || block.type === 'web_search_tool_result';
}

/** A short one-paragraph note with no question and no failed tool: it only restates the posted card. */
function restatesCard(text: string, failedTools: number): boolean {
  return failedTools === 0 && !text.includes('?') && !text.includes('\n') && text.length <= CARD_NOTE_MAX_CHARS;
}

/** Whether a turn left something behind, a change, a posted card or a changed note: asking the same again would make it twice. */
export const leftBehind = (left: TurnLeft): boolean => (left.changed ?? []).length > 0 || (left.cards?.posted ?? 0) > 0 || (left.notes ?? []).length > 0;

/**
 * Whether a reply is a fixed line of the code alone (busy, a limit, a refusal, a failed call) and so holds nothing the
 * turn read. A line that also tells what the turn did is none: its words may come from what was read.
 */
export const isFixedLine = (reply: Reply): boolean =>
  reply.changed !== true && (reply.kind === 'fixed' || (reply.kind === 'model' && reply.fixed === true) || (reply.kind === 'summary_line' && reply.unmade === true));

/**
 * The one exit of a turn, for every kind of reply. When the turn left something behind, its reply carries the notes of its
 * cards and the lines on its changes once, never asks for the same question again, and is marked `changed`. A model
 * answer tells the changes in its own words, unless they were withheld, and is led by the notes; a fixed line follows the
 * lines in one text and is then remembered; a summary and a code answer get them beside the text, since a summary is
 * known by its first line and a code answer may be withheld whole. The notes name steps in words that may come from a
 * file, so they stay out once that file's chat was lost. Null when nothing is left to say, as after a posted card.
 */
export function endTurn(ending: Ending | null, left: TurnLeft): Reply | null {
  if (ending === null) return null;
  const { after, failedAfter, withheld, ...reply } = ending;
  const done = (left.changed ?? []).map((what) => `Already done: ${what}.`);
  const notes = left.sourceLost === true ? [] : (left.cards?.notes ?? []);
  const changed = leftBehind(left) ? { changed: true as const } : {};
  if (reply.kind === 'model' && reply.code !== true) {
    const text = leadWithNotes(notes, left.cards?.stepsLeft ?? [], withheld === true ? joined([reply.text, ...done]) : reply.text);
    return text === '' ? null : { ...reply, text, sources: movedMarks(reply.sources, reply.text, text), ...changed, ...(done.length === 0 ? {} : { tells: joined(done) }) };
  }
  if (!leftBehind(left)) return reply;
  const told = joined([...notes, ...done]);
  const rest = after ?? reply.text;
  if (reply.kind === 'fixed') {
    const text = joined([told, rest]);
    return text === '' ? null : { kind: 'fixed', text, ...changed, ...(told === '' && reply.record === false ? { record: false } : {}) };
  }
  const beside = { text: rest, ...changed, ...(told === '' ? {} : { alreadyDone: told }) };
  return reply.kind === 'model' ? { ...reply, ...beside } : { ...reply, ...beside, failedText: failedAfter ?? reply.failedText };
}

const joined = (parts: readonly string[]): string => parts.filter((part) => part.length > 0).join('\n');

/** "card" in the languages Rais answers in. */
const CARD_WORD = /(?<!\p{L})(?:cards?|karten?|kart\p{L}*|карт\p{L}*)(?!\p{L})/iu;
/** What a card holds, and words for what remains, in the same languages. */
const STEP_WORD = '(?:step|task|issue|change|item|ticket|schritt|aufgabe|änderung|qadam|vazifa|topshiriq|шаг|задач|изменени)\\p{L}*';
const REST_WORD = '(?:more|others?|remaining|left|weitere\\p{L}*|übrig\\p{L}*|restlich\\p{L}*|qolgan\\p{L}*|остал\\p{L}*|ещё|еще)';

/** Whether a line says that `count` steps are left: the number counts steps ("4 tasks", "the other 4"), and is no part of a key or a name ("OPS-4", "task 4"). */
function saysStepsLeft(line: string, count: number): boolean {
  const number = `(?<![\\p{L}\\p{N}.:-])${count}(?![\\p{L}\\p{N}]|[.:-]\\p{N})`;
  return new RegExp(`${number}\\s+(?:\\p{L}+\\s+){0,2}?(?:${STEP_WORD}|${REST_WORD})(?!\\p{L})|(?<!\\p{L})${REST_WORD}\\s+${number}`, 'iu').test(line);
}

/**
 * The reply without the lines that count the steps past the card's limit a second time. No other line is dropped by what
 * it means: that the note is there already is told to the model in the tool result. A "Not done:" line always stays.
 */
function withoutStepsLeft(stepsLeft: readonly number[], reply: string): string {
  if (stepsLeft.length === 0) return reply;
  const repeats = (line: string): boolean => !line.includes('?') && !isNotDone(line) && CARD_WORD.test(line) && stepsLeft.some((count) => saysStepsLeft(line, count));
  return reply
    .split('\n')
    .filter((line) => !repeats(line))
    .join('\n')
    .trim();
}

/**
 * The reply led by code-built notes. The notes and the reply's own summary (its first paragraph, or what it marks) stay
 * in front: the marker line after them keeps the tier's cap on the details from cutting a note off.
 */
function leadWithNotes(notes: readonly string[], stepsLeft: readonly number[], reply: string): string {
  if (notes.length === 0) return reply;
  const { summary, details } = parseAnswer(withoutStepsLeft(stepsLeft, reply), 'exec', Infinity);
  return [...notes, summary, DETAILS_MARKER, details ?? ''].filter((part) => part.length > 0).join('\n');
}

/** "Not done:" with its bold or underscore closing marker before the colon. */
const NOT_DONE_BOLD = `${NOT_DONE_PREFIX.slice(0, -1)}**:`;
const NOT_DONE_UNDERSCORE = `${NOT_DONE_PREFIX.slice(0, -1)}__:`;

/** Whether a line, trimmed and without a leading list marker or surrounding bold markers, starts with "Not done:". */
function isNotDone(line: string): boolean {
  const bare = line.trim().replace(/^[-*]\s+/, '').replace(/^(\*\*|__)/, '');
  return bare.startsWith(NOT_DONE_PREFIX) || bare.startsWith(NOT_DONE_BOLD) || bare.startsWith(NOT_DONE_UNDERSCORE);
}

/** The developer, or the person who looks after it, as an answer names them in the languages Rais answers in. A "dev board" or "dev team" is neither. */
const DEVELOPER_NAMED = new RegExp(
  [
    String.raw`(?<!\p{L})(?:dev|developers?|разработчик\p{L}*|dasturchi\p{L}*)(?!\p{L})(?!\s+(?:board|team|project|branch))`,
    String.raw`person\s+who\s+looks\s+after`,
    String.raw`(?:человек\p{L}*,?\s+котор\p{L}+|(?:тому|тем),?\s+кто)\s+(?:\p{L}+\s+){0,3}?(?:отвеча|следит|присматрива|занима|поддержива|смотрит|вед[её]т)`,
    String.raw`ответственн\p{L}+\s+(?:человек|лиц)`,
    String.raw`(?:mas[ʻʼ‘’']?ul|qaraydigan|qarab\s+turadigan|javob\s+beradigan|shug[ʻʼ‘’']?ullanadigan)\s+(?:odam|kishi|shaxs)`,
  ].join('|'),
  'iu',
);

/** Words for sending something or reaching somebody. */
const SENDING = /(?<!\p{L})(?:(?:send|reach|forward|contact)(?:s|ed|ing)?|sent|tell(?:s|ing)?|told|pass(?:es|ed|ing)?|(?:пере)?отправ\p{L}*|переда\p{L}*|связ\p{L}*|yubor\p{L}*|yetkaz\p{L}*)(?!\p{L})/iu;
/** Where the reason of a "Not done:" line starts; what follows it names no further thing left undone. */
const REASON_START = /(?<!\p{L})(?:because|since|потому|поскольку|так\s+как|chunki|sababi)(?!\p{L})/iu;
/** Where one line goes on to a second thing. */
const NEXT_THING = /;|[.!?]\s|(?<!\p{L})(?:and|or|nor|also|plus|и|или|также|va|hamda|yoki|shuningdek)(?!\p{L})/iu;

/** Whether a line says only that something was not sent to the developer: every thing it names is that sending. */
function saysNotSent(line: string): boolean {
  if (!isNotDone(line) || !DEVELOPER_NAMED.test(line) || !SENDING.test(line)) return false;
  const things = line.slice(line.indexOf(':') + 1).split(REASON_START)[0]!.split(NEXT_THING);
  return things.every((thing) => !/\p{L}/u.test(thing) || SENDING.test(thing) || /(?<!\p{L})to\s+(?:the\s+)?dev(?:eloper)?(?!\p{L})/iu.test(thing));
}

/** The reply without a "Not done:" line about sending to the developer: in a turn whose card does send, that line is wrong. */
const withoutNotSent = (reply: string): string =>
  reply
    .split('\n')
    .filter((line) => !saysNotSent(line))
    .join('\n')
    .trim();

/** The answer split into its "Not done:" lines (`isNotDone`), kept as written, and the rest. */
function splitNotDone(text: string): { notDone: string; rest: string } {
  const notDone: string[] = [];
  const rest: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    (isNotDone(line) ? notDone : rest).push(line);
  }
  return { notDone: notDone.join('\n'), rest: rest.join('\n').trim() };
}

/**
 * The answer of a response. After a web search, citations split a sentence
 * into adjacent text blocks and the text before the search is narration, so
 * only the text after the last search block counts, joined as written, with a
 * mark where a web citation ends.
 */
function answerText(content: Anthropic.ContentBlock[], citations: Citations): string {
  const lastSearch = content.findLastIndex(isSearchBlock);
  const texts = content.slice(lastSearch + 1).filter((block): block is Anthropic.TextBlock => block.type === 'text');
  return texts.map((block) => citations.blockText(block)).join(lastSearch >= 0 ? '' : '\n').trim();
}

function addTurnUrl(urls: Set<string>, raw: string): void {
  const normalized = normalizeTurnUrl(raw);
  if (normalized !== null) urls.add(normalized);
}

/**
 * What this person typed in the messages right before Rais's newest answer, of one row or several, when that answer asks
 * something back. The first line of anybody else, or one only passed on, ends the run.
 */
function askedBackAbout(lines: readonly ContextLine[], askerId: number): string {
  let at = lines.findLastIndex((line) => line.bot);
  let asks = false;
  for (; at >= 0 && lines[at]!.bot; at -= 1) asks ||= lines[at]!.text.includes('?');
  const run: string[] = [];
  for (; asks && at >= 0 && typedBy(lines[at]!, askerId); at -= 1) run.unshift(typedPart(lines[at]!.text));
  return run.join('\n');
}

/** Where the short-term window of a turn is read: this chat, conversation and thread, for the asker at the turn's tier. */
function windowKey(context: ToolContext): WindowKey {
  return {
    chatId: context.placement.chatId,
    conversationId: context.conversationId,
    threadId: context.placement.threadId ?? null,
    askerId: context.tier === 'exec' ? context.asker.telegramId : context.askerId,
    tier: context.tier,
    ...(context.tier === 'member' && context.officer === true ? { officer: true } : {}),
    messageId: context.turn?.messageId ?? 0,
    ...(context.turn?.siblingIds !== undefined ? { siblingIds: context.turn.siblingIds } : {}),
    inChat: context.placement.chatId < 0,
  };
}

/** 429, 5xx and connection failures: worth trying again in a minute. */
export function isBusyError(error: unknown): boolean {
  if (error instanceof Anthropic.RateLimitError) return true;
  if (error instanceof Anthropic.InternalServerError) return true;
  if (error instanceof Anthropic.APIConnectionError) return true;
  return error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 500;
}
