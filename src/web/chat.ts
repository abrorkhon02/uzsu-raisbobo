import { TIER_RANK, type Tier } from '../access';
import { answerTurn, openFollowUp, privateTurnKey, type AnswerTurnDeps, type AnswerTurnResult, type FollowUpContext, type SlotClaim } from '../bot/answerTurn';
import { keepAnswer } from '../bot/keepAnswer';
import type { AnswerDelivery } from '../bot/answerDelivery';
import type { FileRefusal } from '../bot/attachments';
import { BURST_MAX_FILES } from '../bot/bursts';
import { DETAILS_MARKER, toPlainText } from '../format/html';
import { unaskedPolicy, withBotUsername, type LinkPolicy } from '../format/links';
import { isReaction } from '../format/reactions';
import { shownSources } from '../format/sources';
import { isPageId, pageExpired, pageLink } from '../pages/answerPages';
import type { AnswerPage, AnswerRank, ChatContextRow, ChatReplyRef, ChatRowCursor } from '../store/types';
import { summaryRowParts, type SummaryRowPart } from '../summaries/summaryRows';
import { uploadCall, WaitingFiles, type HeldFiles, type UploadInput, type UploadOutcome } from './files';
import { HeldVoices, voiceCall, type VoiceInput, type VoiceOutcome } from './voice';

/** What the web chat routes need; without it they answer 404. */
export interface ChatDeps {
  /** The deps of a web chat turn; `answer.access` is the access every chat route reads. */
  answer: AnswerTurnDeps;
  /** The only path a post's answer takes to Telegram. */
  delivery: Pick<AnswerDelivery, 'deliver' | 'summaryAllowed'>;
  botToken: string;
  /** The clock for sign-in age, the rate limit and the replay window; defaults to the system clock. */
  now?: () => Date;
}

export type ChatAction = 'send' | 'history' | 'changes' | 'targets' | 'post' | 'react' | 'unload';

/** The result of one chat call: a body to send, a refusal that answers the one 403 body, the details form that comes first, a request over a limit, a reader whose access could not be checked, files or a transcript no longer waiting, files refused, or a malformed request. */
export type ChatOutcome = { kind: 'ok'; body: unknown; count?: number } | { kind: 'partial'; count: number } | { kind: 'refused' } | { kind: 'details' } | { kind: 'limited' } | { kind: 'busy' } | { kind: 'files_gone' } | { kind: 'voice_gone' } | { kind: 'file_refused'; refusal: FileRefusal } | { kind: 'bad_request' };

export interface ChatApi {
  handle(action: ChatAction, userId: number, body: Record<string, unknown>): Promise<ChatOutcome>;
  /** Takes one file for a later send of the same person. */
  upload(userId: number, input: UploadInput): Promise<UploadOutcome>;
  /** Transcribes one recording for a later send of the same person and client id. */
  voice(userId: number, input: VoiceInput): Promise<VoiceOutcome>;
}

/** What a member over the daily request cap gets: nothing was stored, only the limit to show. */
export const LIMIT_BODY = { answer: null, notice: 'limit' } as const;
export const MAX_TEXT_CHARS = 4000;
/** The longest quote a web chat reply carries, measured after trimming. */
export const MAX_QUOTE_CHARS = 500;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const REPLAY_MS = 10 * 60 * 1000;
const REPLAY_MAX = 1000;
/** Message ids are stored as 32-bit integers; the visibility read looks one id past the answer. */
const MIN_MESSAGE_ID = -2147483648;
const MAX_MESSAGE_ID = 2147483646;
/** Posts one person may make into groups within LIMIT_WINDOW_MS. */
export const POST_LIMIT = 10;
/** Reactions one person may set or remove within LIMIT_WINDOW_MS. */
export const REACT_LIMIT = 60;
/** Files one person may upload within LIMIT_WINDOW_MS, refused ones included. */
export const UPLOAD_LIMIT = 30;
/** Recordings one person may send within LIMIT_WINDOW_MS, refused and repeated ones included. */
export const VOICE_LIMIT = 30;
const LIMIT_WINDOW_MS = 10 * 60 * 1000;
/** How long, and for how many rows, the history can say which send a row came from: a phone may lose a reply and return hours later. */
const ORIGIN_MS = 24 * 60 * 60 * 1000;
const ORIGIN_MAX = 10_000;

interface ReplayEntry {
  at: number;
  /** The day's request slot this send holds; it outlives a failed turn, so a retry of the same send takes no second one. */
  claim: SlotClaim;
  /** The turn's result, still running or kept for replay; undefined once the turn failed, was refused or needs the details form, and a retry runs again. */
  sent: Promise<AnswerTurnResult> | undefined;
  /** The answer page the send named; a retry must name the same one. */
  pageId: string | undefined;
  /** The answer page the turn followed, named by the send or by the summary it replies to; it is checked again before the result goes back. */
  followed: string | undefined;
  /** The reply as the send carried it; a retry must carry the same one. */
  reply: ChatReplyRef | undefined;
  /** Whether the send asks with the transcript of its recording; a retry must too. */
  voice: boolean;
  /** Set once the turn ended with an answer. */
  answered?: boolean;
}

/** One turn to start: its question, and what the replay entry keeps of the send. */
interface Turn {
  key: string;
  userId: number;
  clientId: string;
  text: string;
  claim: SlotClaim;
  held: HeldFiles;
  pageId: string | undefined;
  followed: string | undefined;
  followUp: FollowUpContext | undefined;
  reply: ChatReplyRef | undefined;
  /** The reply as the turn takes it: without its quote when the quote may not be kept. */
  carried: ChatReplyRef | undefined;
  voice: boolean;
}

/** Where a send's question comes from: the turn it replays, or for a new turn the typed text or the held transcript. */
type Asked = { replayed: Promise<AnswerTurnResult> } | ({ replayed?: undefined } & Pick<Turn, 'text' | 'claim' | 'held'>);

/** Whether a text holds no lone surrogate: String.prototype.isWellFormed (Node 20+), outside the ES2023 lib compiled against. */
const wellFormed = (text: string): boolean => (text as string & { isWellFormed(): boolean }).isWellFormed();

/** A validated reply of a web chat send, or null when the field is malformed (a quote with a lone surrogate included). */
function parseReply(value: unknown): ChatReplyRef | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { messageId, quote } = value as { messageId?: unknown; quote?: unknown };
  if (typeof messageId !== 'number' || !Number.isInteger(messageId) || messageId < MIN_MESSAGE_ID || messageId > MAX_MESSAGE_ID) return null;
  if (quote === undefined) return { messageId };
  if (typeof quote !== 'string') return null;
  const trimmed = quote.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUOTE_CHARS || !wellFormed(trimmed)) return null;
  return { messageId, quote: trimmed };
}

/** Whether two sends name the same reply, message id and quote together. */
function sameReply(one: ChatReplyRef | undefined, two: ChatReplyRef | undefined): boolean {
  return one === two || (one !== undefined && two !== undefined && one.messageId === two.messageId && one.quote === two.quote);
}

/** A reply that names its message and nothing of what it says. */
const withoutQuote = ({ messageId }: ChatReplyRef): ChatReplyRef => ({ messageId });

/** Whether a stored answer shows the quoted words, whatever its Markdown and line breaks. */
function holdsQuote(markdown: string, quote: string): boolean {
  const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
  return flat(toPlainText(markdown)).includes(flat(quote));
}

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

/** What a history row says of a summary: that it is one, and the first part of its page, or that the page does not open. */
function summaryFields(part: SummaryRowPart | undefined): { summary?: true; firstPart?: string; closed?: true } {
  if (part === undefined) return {};
  return { summary: true, ...(part.state === 'open' ? { firstPart: part.firstPart } : { closed: true }) };
}

/** Whether someone holding `now` may see again an answer given at `rank`. */
const holds = (now: Tier['kind'], rank: AnswerRank): boolean => TIER_RANK[now] >= TIER_RANK[rank];

/** Counts one call by a person; false once `limit` of them fall within the last LIMIT_WINDOW_MS. */
function perPerson(limit: number): (userId: number, at: number) => boolean {
  const calls = new Map<number, number[]>();
  return (userId, at) => {
    for (const [user, times] of calls) {
      while (times.length > 0 && at - times[0]! >= LIMIT_WINDOW_MS) times.shift();
      if (times.length === 0) calls.delete(user);
    }
    const times = calls.get(userId) ?? [];
    if (times.length >= limit) return false;
    times.push(at);
    calls.set(userId, times);
    return true;
  };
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
 * A spoken send carries no text: its question is the transcript held under its client id, with the request slot taken for it.
 */
export function createChatApi(deps: ChatDeps): ChatApi {
  const { answer } = deps;
  const now = deps.now ?? (() => new Date());
  const replays = new Map<string, ReplayEntry>();
  const mayPost = perPerson(POST_LIMIT);
  const mayReact = perPerson(REACT_LIMIT);
  const mayUpload = perPerson(UPLOAD_LIMIT);
  const mayVoice = perPerson(VOICE_LIMIT);
  const waiting = new WaitingFiles(() => now().getTime());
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
   * What a reply may carry, judged by the stored row it names: the quote is the client's word. A summary shown without a
   * row, or whose page is gone, leaves nothing to tell it by, so a quote is then dropped unless the row itself holds it.
   * `summaryPageId` names the summary page the row shows.
   */
  const repliedTo = async (userId: number, reply: ChatReplyRef): Promise<{ reply: ChatReplyRef; summaryPageId?: string }> => {
    const row = await answer.store.getChatMessage(userId, reply.messageId);
    if (row === null) return { reply: withoutQuote(reply) };
    if (row.answerPageId === undefined) return { reply };
    const page = await answer.store.getAnswerPage(row.answerPageId);
    if (page === null) return { reply: reply.quote !== undefined && holdsQuote(row.text, reply.quote) ? reply : withoutQuote(reply) };
    return page.kind === 'summary' ? { reply, summaryPageId: page.id } : { reply };
  };

  const runSend = ({ key, userId, clientId, text, claim, held, pageId, followed, followUp, reply, carried, voice }: Turn): Promise<AnswerTurnResult> => {
    const sent = answerTurn(answer, { userId, senderName: '', text, claim, files: held.files, onRow: (messageId) => cameFrom(userId, clientId, messageId), ...(voice ? { voice: true as const } : {}), ...(followUp === undefined ? {} : { followUp }), ...(carried === undefined ? {} : { reply: carried }) });
    const entry: ReplayEntry = { at: now().getTime(), claim, sent, pageId, followed, reply, voice };
    // Deleted first so the entry moves to the newest position, which the pruning relies on.
    replays.delete(key);
    replays.set(key, entry);
    // A turn that failed, was refused or waits for the details form is not replayed, but the slot it took stays with the key.
    const release = (): void => {
      if (replays.get(key) === entry) entry.sent = undefined;
    };
    sent.then(
      (outcome) => {
        if (outcome.kind === 'refused' || outcome.kind === 'details' || outcome.kind === 'failed' || outcome.kind === 'file_refused') release();
        entry.answered = outcome.kind === 'answered' && outcome.unanswered !== true;
        held.release(entry.answered);
      },
      () => {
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
   * promise: the caller must record its turn before a second send of the same client id can look for it.
   */
  const askedBy = (userId: number, clientId: string, current: ReplayEntry | undefined, typed: string, fileIds: string[], voice: boolean): Asked | ChatOutcome | Promise<Asked | ChatOutcome> => {
    /** `otherwise`, unless the person holds no tier: then the refusal. */
    const unlessRefused = async <T>(otherwise: T): Promise<T | ChatOutcome> => ((await answer.access.tier(userId, { fresh: true })).kind === 'none' ? { kind: 'refused' } : otherwise);
    // A replay is checked at entry like a new send, before it waits on the turn it repeats.
    if (current?.sent !== undefined) return unlessRefused({ replayed: current.sent });
    const held = waiting.hold(userId, fileIds);
    if (held === null) return unlessRefused<ChatOutcome>({ kind: 'files_gone' });
    if (!voice) return { text: typed, claim: current?.claim ?? { counted: false }, held };
    const heard = voices.heard(userId, clientId);
    if (heard === null) return unlessRefused<ChatOutcome>({ kind: 'voice_gone' });
    return { text: heard.transcript, claim: current?.claim ?? heard.claim, held };
  };

  const send = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { clientId, pageId } = body;
    const voice = body.voice === true;
    if (body.voice !== undefined && (!voice || body.text !== undefined || body.files !== undefined)) return { kind: 'bad_request' };
    const text = voice ? '' : body.text;
    if (typeof text !== 'string' || typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return { kind: 'bad_request' };
    if (pageId !== undefined && (typeof pageId !== 'string' || !isPageId(pageId))) return { kind: 'bad_request' };
    const reply = parseReply(body.reply);
    if (reply === null) return { kind: 'bad_request' };
    const fileIds = parseFiles(body.files);
    if (fileIds === null || (fileIds.length > 0 && pageId !== undefined)) return { kind: 'bad_request' };
    const typed = text.trim();
    if ((typed.length === 0 && fileIds.length === 0 && !voice) || typed.length > MAX_TEXT_CHARS) return { kind: 'bad_request' };
    // A reply to a summary follows the summary's page, unless the send names another page or carries files; its quote then stays out.
    const named = reply === undefined ? undefined : await repliedTo(userId, reply);
    const summaryPageId = named?.summaryPageId;
    const followsSummary = summaryPageId !== undefined && fileIds.length === 0 && (pageId === undefined || pageId === summaryPageId);
    // A follow-up continues an answer page: the page's own access rule decides, fresh on every send, replays included.
    const wanted = pageId ?? (followsSummary ? summaryPageId : undefined);
    const opened = wanted === undefined ? null : await openFollowUp(answer, userId, wanted, now);
    // Only a page the send names itself refuses it; a reply to a summary that no longer opens is an ordinary question without the quote.
    if (opened === null && pageId !== undefined) return { kind: 'refused' };
    const carried = named === undefined ? undefined : summaryPageId !== undefined && !(followsSummary && opened !== null) ? withoutQuote(named.reply) : named.reply;
    const followed = opened === null ? undefined : wanted;
    let followUp = opened ?? undefined;
    const key = `${userId}:${clientId}`;
    const at = now().getTime();
    prune(at);
    const current = standing(key, at);
    // A retry repeats the send it retries: naming another page, or none where one was named, or typing what was spoken, is a different request.
    if (current !== undefined && (current.pageId !== pageId || current.voice !== voice || !sameReply(current.reply, reply))) return { kind: 'bad_request' };
    const found = askedBy(userId, clientId, current, typed, fileIds, voice);
    const asked = found instanceof Promise ? await found : found;
    if ('kind' in asked) return asked;
    const { replayed } = asked;
    // A replay is judged by the page its own turn followed, which may have closed, or opened, since.
    if (replayed !== undefined && current?.followed !== followed) {
      if (current?.followed !== undefined) return { kind: 'refused' };
      followUp = undefined;
    }
    let result: AnswerTurnResult;
    try {
      result = await (asked.replayed ?? runSend({ key, userId, clientId, text: asked.text, claim: asked.claim, held: asked.held, pageId, followed, followUp, reply, carried, voice }));
    } catch (error) {
      // A caller who lost access gets the refusal, not the server error of the turn that failed on the way.
      if ((await answer.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
      throw error;
    }
    if (result.kind === 'refused') return { kind: 'refused' };
    // Access lost during the turn or since it ran keeps the result back, new or replayed. The tier, and for a summary the scope
    // over every chat it discloses, are read together and judged once both have settled. A new follow-up answered by its turn
    // was decided there once (page, then rank, closed by the expiry check) and is delivered as decided; nothing kept after
    // it is taken back. A replay is a new read of a delivered answer, so it is judged against the page again here, and
    // refused without a write.
    const decided = followUp !== undefined && replayed === undefined && result.kind === 'answered';
    if (!decided) {
      // A replayed follow-up's page is judged first, so the rank read below is the last read and no lower one follows it.
      const pageOpen = followUp === undefined || replayed === undefined ? true : await followUp.stillOpen();
      const [tier, scoped] = await Promise.all([
        answer.access.tier(userId, { fresh: true }),
        result.kind !== 'answered' || result.summary === undefined ? true : deps.delivery.summaryAllowed({ kind: 'summary', originId: userId, ...result.summary }),
      ]);
      if (!holds(tier.kind, result.rank) || !scoped || !pageOpen || followUp?.expired() === true) return { kind: 'refused' };
    }
    // The refusal above is decided first: a turn that failed is a server error only for a caller who still holds its rank.
    if (result.kind === 'failed') throw result.error;
    if (result.kind === 'details') return { kind: 'details' };
    if (result.kind === 'file_refused') return { kind: 'file_refused', refusal: result.refusal };
    // Over the daily cap: nothing was stored, so there is no question to show, only the limit.
    if (result.kind === 'limit') return { kind: 'ok', body: LIMIT_BODY };
    const answerRow = result.answer;
    return {
      kind: 'ok',
      body: {
        question: { id: result.question.id, at: result.question.at.toISOString(), ...(result.question.reaction === undefined ? {} : { reaction: result.question.reaction }) },
        ...(result.told === undefined ? {} : { told: { ...result.told, at: result.told.at.toISOString() } }),
        answer:
          answerRow === null
            ? null
            : {
                id: answerRow.id,
                at: answerRow.at.toISOString(),
                markdown: answerRow.markdown,
                ...(answerRow.pageId === undefined ? {} : { pageId: answerRow.pageId }),
                ...(answerRow.ofSummary === true ? { summary: true } : {}),
                ...(answerRow.sources.length === 0 ? {} : { sources: answerRow.sources }),
              },
        ...(result.notice === undefined ? {} : { notice: result.notice }),
        // Asked now and not at the turn: a replay comes later, when the files may be gone.
        ...(result.unanswered === true && fileIds.length > 0 && waiting.has(userId, fileIds) ? { filesKept: true } : {}),
        // The page offers the transcript as typed text; the server asks nothing again.
        ...(result.unanswered === true && voice ? { wordsKept: true } : {}),
      },
    };
  };

  /** Gives up one of the user's files, or without an id all of them. */
  const unload = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { fileId } = body;
    if (fileId !== undefined && typeof fileId !== 'string') return { kind: 'bad_request' };
    if ((await answer.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
    if (fileId === undefined) waiting.removeAll(userId);
    else waiting.remove(userId, fileId);
    return { kind: 'ok', body: { state: 'unloaded' } };
  };

  /**
   * What an open chat compares to learn of a change: the mark of its newest state, and whether a turn of the user's
   * private chat, from Telegram or the web, is under way. The turn is read first, so one that ends in between already
   * has its rows in the mark.
   */
  const chatState = async (userId: number, tier: Exclude<Tier['kind'], 'none'>): Promise<{ answering?: true; mark: string }> => ({
    ...(answer.lock.busy(privateTurnKey(userId)) ? { answering: true } : {}),
    mark: await answer.memory.dmMark(userId, tier),
  });

  /** The sources of a history row, judged for this reader and against the row's own text on every read. */
  const sourceFields = (row: ChatContextRow, reader: Exclude<Tier['kind'], 'none'>): { sources?: { title: string; url: string }[] } => {
    const sources = shownSources(row.sources ?? [], { tier: reader === 'exec' ? 'exec' : 'member', memberPage: answer.memberPage }, row.text);
    return sources.length === 0 ? {} : { sources };
  };

  const history = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const before = parseCursor(body.before);
    const from = parseCursor(body.from);
    if (before === null || from === null || (before !== undefined && from !== undefined)) return { kind: 'bad_request' };
    // Read fresh: dmHistory scopes the rows by the tier this read leaves in the access cache. A chat already on screen
    // (`from`) is neither locked nor cut to a lower tier over a lookup that failed.
    const tier = await (from === undefined ? answer.access.tier(userId, { fresh: true }) : answer.access.provenTier(userId, { fresh: true }));
    if (tier === null) return { kind: 'busy' };
    if (tier.kind === 'none') return { kind: 'refused' };
    // The state is read before the rows: a change in between leaves it old, and the next check reads again.
    const state = before === undefined ? await chatState(userId, tier.kind) : {};
    const { rows, more } = from === undefined ? { rows: await answer.memory.dmHistory(userId, tier.kind, before), more: false } : await answer.memory.dmHistoryFrom(userId, tier.kind, from);
    // A member or officer who has used today's cap opens the chat locked, as a send over it would leave it; an exec has no cap.
    // The page opens the form before it asks for the microphone, so no recording is made that the form would lose. Only
    // the first page asks, and a question that fails leaves the flag out: the history loads without it.
    const owes = (): Promise<boolean> =>
      answer.details.owes(userId).catch((error: unknown) => {
        answer.logger.warn({ event: 'history_details_failed', err: { name: (error as Error).name } }, 'details check failed');
        return false;
      });
    const [limit, details, summaries] = await Promise.all([
      tier.kind !== 'exec' && answer.assistant.memberCapReached(userId),
      before === undefined && owes(),
      summaryRowParts(answer, userId, rows, now),
    ]);
    return {
      kind: 'ok',
      count: rows.length,
      body: {
        ...(limit ? { limit: true } : {}),
        ...(details ? { details: true } : {}),
        ...state,
        ...(more ? { more: true } : {}),
        rows: rows.map((row) => ({
          id: row.messageId,
          role: row.bot ? 'rais' : 'user',
          at: row.date.toISOString(),
          markdown: row.text,
          ...(row.pageId === undefined ? {} : { pageId: row.pageId }),
          ...(row.reply === undefined ? {} : { reply: row.reply }),
          ...(row.reaction === undefined ? {} : { reaction: row.reaction }),
          ...sourceFields(row, tier.kind),
          ...(row.card ? { card: true } : {}),
          ...summaryFields(summaries.get(row.messageId)),
          clientId: origins.get(`${userId}:${row.messageId}`)?.clientId,
        })),
      },
    };
  };

  /** The cheap check an open chat makes before it reads its history. The tier may come from the cache, since nothing of the chat is returned. */
  const changes = async (userId: number): Promise<ChatOutcome> => {
    const tier = await answer.access.provenTier(userId);
    if (tier === null) return { kind: 'busy' };
    if (tier.kind === 'none') return { kind: 'refused' };
    return { kind: 'ok', body: await chatState(userId, tier.kind) };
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
   * One of the user's own Rais answers as their history shows it to a holder of `kind`, never a card: the stored record
   * and its history row. Null for anything else.
   */
  const shownAnswer = async (userId: number, kind: Exclude<Tier['kind'], 'none'>, messageId: number) => {
    const record = await answer.store.getChatMessage(userId, messageId);
    if (record === null || record.threadId !== null || record.answerTier === undefined) return null;
    const [row] = await answer.memory.dmHistory(userId, kind, { date: record.date, messageId: messageId + 1 }, 1);
    if (row === undefined || row.messageId !== messageId || !row.bot || row.card) return null;
    return { record, row, answerTier: record.answerTier };
  };

  /** Sets or, with a null emoji, removes the user's one reaction on an answer of theirs, at most REACT_LIMIT times in LIMIT_WINDOW_MS. */
  const react = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { messageId, emoji } = body;
    if (typeof messageId !== 'number' || !Number.isInteger(messageId) || messageId < MIN_MESSAGE_ID || messageId > MAX_MESSAGE_ID) return { kind: 'bad_request' };
    if (emoji !== null && !isReaction(emoji)) return { kind: 'bad_request' };
    if (!mayReact(userId, now().getTime())) return { kind: 'limited' };
    const tier = await answer.access.tier(userId, { fresh: true, conclusive: true });
    if (tier.kind === 'none') return { kind: 'refused' };
    if ((await shownAnswer(userId, tier.kind, messageId)) === null) return { kind: 'refused' };
    if (!(await answer.store.setChatReaction(userId, messageId, emoji))) return { kind: 'refused' };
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
    if (typeof answerId !== 'number' || !Number.isInteger(answerId) || answerId < MIN_MESSAGE_ID || answerId > MAX_MESSAGE_ID) return { kind: 'bad_request' };
    if (typeof targetChatId !== 'number' || !Number.isSafeInteger(targetChatId)) return { kind: 'bad_request' };
    if (!mayPost(userId, now().getTime())) return { kind: 'limited' };
    const { access, store } = answer;
    const target = access.register.groups.find((group) => group.chatId === targetChatId);
    if (target === undefined) return { kind: 'refused' };
    const tier = await access.tier(userId, { fresh: true, conclusive: true });
    if (tier.kind === 'none') return { kind: 'refused' };

    const shown = await shownAnswer(userId, tier.kind, answerId);
    if (shown === null) return { kind: 'refused' };
    const { record, row, answerTier } = shown;
    let rank: AnswerRank = record.answerRank ?? (answerTier === 'exec' ? 'exec' : 'officer');

    let page: AnswerPage | null = null;
    if (row.pageId !== undefined) {
      page = await store.getAnswerPage(row.pageId);
      // A summary holds other people's messages: it stays with its asker.
      if (page?.kind === 'summary') return { kind: 'refused' };
      if (page === null || page.chatId !== userId || page.askerId !== userId || pageExpired(page.createdAt, now())) return { kind: 'refused' };
      if (TIER_RANK[page.requiredTier] > TIER_RANK[rank]) rank = page.requiredTier;
      if (!(await answer.memory.readsAll(userId, rank, page.sourceChatIds ?? []))) return { kind: 'refused' };
    }
    /** Whether a poster holding `kind` may post this answer into the target group. */
    const fits = (kind: Tier['kind']): boolean => kind !== 'none' && holds(kind, rank) && target.kind === (rank !== 'member' || kind !== 'member' ? 'exec' : 'members');
    if (!fits(tier.kind) || !(await access.inGroup(userId, target.chatId, { fresh: true }))) return { kind: 'refused' };

    // The page holds the summary, a blank line and the details; a page that does not start with the row's summary is split again.
    const lead = `${row.text}\n\n`;
    const text = page === null ? row.text : page.markdown.startsWith(lead) ? `${row.text}\n${DETAILS_MARKER}\n${page.markdown.slice(lead.length)}` : page.markdown;

    const botUsername = answer.botUsername?.();
    // An answer stays an answer in the group: its links open, while no one asked there, so nothing pings.
    const links: LinkPolicy = { ...unaskedPolicy(withBotUsername(answer.linkTargets, botUsername)), open: true };
    const { pages } = answer;
    const sources = row.sources ?? [];
    // The group gets its own page of a paged answer, and the group's memory keeps no copy: no rows are recorded.
    const kept = await keepAnswer(
      { store, logger: answer.logger, clock: answer.clock },
      {
        tier: answerTier,
        rank,
        page:
          page !== null && pages !== undefined
            ? {
                markdown: text,
                links,
                chatId: target.chatId,
                askerId: userId,
                threadId: null,
                posted: true,
                question: page.question,
                sources,
                ...(page.sourceChatIds === undefined ? {} : { sourceChatIds: page.sourceChatIds }),
                link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername, id, isPrivate: false }),
              }
            : null,
        row: null,
      },
    );
    // The delivery deletes the group page only when the message carrying its button is known not to have gone out; a send
    // with an unknown outcome keeps it until the 30-day purge.
    const result = await deps.delivery.deliver({
      audience: { kind: 'post', posterId: userId, targetId: target.chatId, rank, sourceCreatedAt: page?.createdAt ?? null, ...(page?.sourceChatIds === undefined ? {} : { sourceChats: page.sourceChatIds }) },
      payload: {
        kind: 'answer',
        tier: answerTier,
        links,
        ...(kept.page?.button === undefined ? {} : { paged: { summary: kept.page.telegramSummary, button: kept.page.button, newGroupPage: kept.page.id } }),
        text,
        // Judged as a member at every send, whatever the group's kind: a page some of the group may not read is left out, silently.
        sources,
        posted: true,
        ...(answer.memberPage === undefined ? {} : { memberPage: answer.memberPage }),
      },
      placement: {},
    });
    // A transport failure is an error of the server, never an authorization outcome: it reaches the HTTP error path.
    if (result.state === 'failed' || result.state === 'unknown') throw result.error instanceof Error ? result.error : new Error(`group post ${result.state}`);
    const [first] = result.acknowledged;
    if (first === undefined) return { kind: 'refused' };
    // Stopped after some of it went out: the group holds a part of the answer and no page button.
    if (result.state !== 'complete') return { kind: 'partial', count: result.acknowledged.length };
    return { kind: 'ok', count: result.acknowledged.length, body: { messageId: first.messageId } };
  };

  return {
    upload: (userId, input) => uploadCall({ access: answer.access, details: answer.details, logger: answer.logger, waiting, mayUpload: () => mayUpload(userId, now().getTime()) }, userId, input),
    voice: (userId, input) =>
      voiceCall(
        { answer, voices, mayCall: () => mayVoice(userId, now().getTime()), isClientId: (value) => CLIENT_ID.test(value), sentClaim: (clientId) => spokenClaim(`${userId}:${clientId}`) },
        userId,
        input,
      ),
    async handle(action, userId, body) {
      if (action === 'unload') return unload(userId, body);
      if (action === 'send') return send(userId, body);
      if (action === 'history') return history(userId, body);
      if (action === 'changes') return changes(userId);
      if (action === 'post') return post(userId, body);
      if (action === 'react') return react(userId, body);
      return targets(userId);
    },
  };
}
