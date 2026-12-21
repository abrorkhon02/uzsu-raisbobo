import type { Api } from 'grammy';
import { TIER_RANK, type Tier } from '../access';
import { answerTurn, type AnswerTurnDeps, type AnswerTurnResult } from '../bot/answerTurn';
import { keepAnswer } from '../bot/keepAnswer';
import { MAX_RETRY_ATTEMPTS, MAX_RETRY_DELAY_SECONDS } from '../bot/rateLimitRetry';
import { deliverAnswer } from '../format/deliver';
import { DETAILS_MARKER } from '../format/html';
import { unaskedPolicy, withBotUsername } from '../format/links';
import { pageExpired, pageLink } from '../pages/answerPages';
import type { AnswerPage, AnswerRank, ChatRowCursor } from '../store/types';
import { realSleep, type Sleep } from '../text';

/** What the web chat routes need; without it they answer 404. */
export interface ChatDeps {
  /** The deps of a web chat turn; `answer.access` is the access every chat route reads. */
  answer: AnswerTurnDeps;
  api: Pick<Api, 'sendMessage'>;
  botToken: string;
  /** The clock for sign-in age, the rate limit and the replay window; defaults to the system clock. */
  now?: () => Date;
  /** The wait of a post's 429 retry; defaults to a real timer. */
  sleep?: Sleep;
}

export type ChatAction = 'send' | 'history' | 'targets' | 'post';

/** The result of one chat call: a body to send, a refusal that answers the one 403 body, a request over a limit, or a malformed request. */
export type ChatOutcome = { kind: 'ok'; body: unknown; count?: number } | { kind: 'partial'; count: number } | { kind: 'refused' } | { kind: 'limited' } | { kind: 'bad_request' };

export interface ChatApi {
  handle(action: ChatAction, userId: number, body: Record<string, unknown>): Promise<ChatOutcome>;
}

export const MAX_TEXT_CHARS = 4000;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const REPLAY_MS = 10 * 60 * 1000;
const REPLAY_MAX = 1000;
/** Message ids are stored as 32-bit integers; the visibility read looks one id past the answer. */
const MIN_MESSAGE_ID = -2147483648;
const MAX_MESSAGE_ID = 2147483646;
/** Posts one person may make into groups within POST_WINDOW_MS. */
export const POST_LIMIT = 10;
const POST_WINDOW_MS = 10 * 60 * 1000;

interface ReplayEntry {
  at: number;
  sent: Promise<AnswerTurnResult>;
}

/** Whether someone holding `now` may see again an answer given at `rank`. */
const holds = (now: Tier['kind'], rank: AnswerRank): boolean => TIER_RANK[now] >= TIER_RANK[rank];

/**
 * The web chat calls behind the HTTP routes, for a user already verified from initData. A send runs one web chat turn;
 * the same client id within ten minutes gets the first turn's result without asking the model again, also while the
 * first is still running. The tier is read fresh before the turn and again right before a result is returned, new or
 * replayed: the result goes back only while the user holds at least the rank it was answered in.
 */
export function createChatApi(deps: ChatDeps): ChatApi {
  const { answer } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? realSleep;
  const replays = new Map<string, ReplayEntry>();
  const posts = new Map<number, number[]>();

  /** Counts one post by this user; false once POST_LIMIT posts fall within the last POST_WINDOW_MS. */
  const mayPost = (userId: number, at: number): boolean => {
    for (const [user, times] of posts) {
      while (times.length > 0 && at - times[0]! >= POST_WINDOW_MS) times.shift();
      if (times.length === 0) posts.delete(user);
    }
    const times = posts.get(userId) ?? [];
    if (times.length >= POST_LIMIT) return false;
    times.push(at);
    posts.set(userId, times);
    return true;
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

  const runSend = (key: string, userId: number, text: string): Promise<AnswerTurnResult> => {
    const sent = answerTurn(answer, { userId, senderName: '', text });
    const entry: ReplayEntry = { at: now().getTime(), sent };
    replays.set(key, entry);
    const forget = (): void => {
      if (replays.get(key) === entry) replays.delete(key);
    };
    sent.then((outcome) => {
      if (outcome.kind === 'refused') forget();
    }, forget);
    return sent;
  };

  const send = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { text, clientId } = body;
    if (typeof text !== 'string' || typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) return { kind: 'bad_request' };
    const question = text.trim();
    if (question.length === 0 || question.length > MAX_TEXT_CHARS) return { kind: 'bad_request' };
    const key = `${userId}:${clientId}`;
    const at = now().getTime();
    prune(at);
    const earlier = replays.get(key);
    const replayed = earlier !== undefined && at - earlier.at < REPLAY_MS ? earlier : undefined;
    // A replay is checked at entry like a new send, before it waits on the turn it repeats.
    if (replayed !== undefined && (await answer.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
    const result = replayed !== undefined ? await replayed.sent : await runSend(key, userId, question);
    if (result.kind === 'refused') return { kind: 'refused' };
    // Access lost during the turn or since it ran keeps the result back, new or replayed.
    if (!holds((await answer.access.tier(userId, { fresh: true })).kind, result.rank)) return { kind: 'refused' };
    const reply = result.answer;
    return {
      kind: 'ok',
      body: {
        question: { id: result.question.id, at: result.question.at.toISOString() },
        answer:
          reply === null
            ? null
            : {
                id: reply.id,
                at: reply.at.toISOString(),
                markdown: reply.markdown,
                ...(reply.pageId === undefined ? {} : { pageId: reply.pageId }),
                ...(reply.sources.length === 0 ? {} : { sources: reply.sources }),
              },
        ...(result.notice === undefined ? {} : { notice: result.notice }),
      },
    };
  };

  const history = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    let before: ChatRowCursor | undefined;
    if (body.before !== undefined) {
      const cursor: unknown = body.before;
      if (typeof cursor !== 'object' || cursor === null) return { kind: 'bad_request' };
      const { at, id } = cursor as { at?: unknown; id?: unknown };
      const date = typeof at === 'string' ? new Date(at) : null;
      if (date === null || Number.isNaN(date.getTime()) || typeof id !== 'number' || !Number.isSafeInteger(id)) return { kind: 'bad_request' };
      before = { date, messageId: id };
    }
    // Read fresh: dmHistory scopes the rows by the tier this read leaves in the access cache.
    const tier = await answer.access.tier(userId, { fresh: true });
    if (tier.kind === 'none') return { kind: 'refused' };
    const rows = await answer.memory.dmHistory(userId, tier.kind, before);
    return {
      kind: 'ok',
      count: rows.length,
      body: {
        rows: rows.map((row) => ({
          id: row.messageId,
          role: row.bot ? 'rais' : 'user',
          at: row.date.toISOString(),
          markdown: row.text,
          ...(row.pageId === undefined ? {} : { pageId: row.pageId }),
        })),
      },
    };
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
   * Posts one of the user's own visible Rais answers into a listed group the user is in now, at most POST_LIMIT times in
   * POST_WINDOW_MS. Fail closed: an answer of officer or exec rank (a row stored before ranks counts as officer, or exec
   * when it was stored as an exec answer), any answer from an officer or an exec, and an answer whose page needs more
   * than a member go only to exec groups; only a plain member's member answer goes into a members group. The poster must
   * hold the answer's rank. Tier, group membership and the group's configuration are read fresh and conclusively before
   * every message Telegram is asked to send, the plain-text fallback included. The text keeps no sources, untrusted
   * links are dropped, and the group's memory keeps no copy.
   */
  /** Deletes a group page whose post did not go out; a failure is logged with the page id only. */
  const dropPage = async (id: string): Promise<void> => {
    try {
      await answer.store.deleteAnswerPage(id);
      answer.logger.info({ event: 'answer_page_dropped', pageId: id }, 'answer page of an unsent post deleted');
    } catch {
      answer.logger.warn({ event: 'answer_page_drop_failed', pageId: id }, 'answer page of an unsent post not deleted');
    }
  };

  const post = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { answerId, targetChatId } = body;
    if (typeof answerId !== 'number' || !Number.isInteger(answerId) || answerId < MIN_MESSAGE_ID || answerId > MAX_MESSAGE_ID) return { kind: 'bad_request' };
    if (typeof targetChatId !== 'number' || !Number.isSafeInteger(targetChatId)) return { kind: 'bad_request' };
    if (!mayPost(userId, now().getTime())) return { kind: 'limited' };
    const { access, store, memory } = answer;
    const target = access.register.groups.find((group) => group.chatId === targetChatId);
    if (target === undefined) return { kind: 'refused' };
    const tier = await access.tier(userId, { fresh: true, conclusive: true });
    if (tier.kind === 'none') return { kind: 'refused' };

    const record = await store.getChatMessage(userId, answerId);
    if (record === null || record.threadId !== null || record.answerTier === undefined) return { kind: 'refused' };
    const [row] = await memory.dmHistory(userId, tier.kind, { date: record.date, messageId: answerId + 1 }, 1);
    if (row === undefined || row.messageId !== answerId || !row.bot || row.card) return { kind: 'refused' };
    const answerTier = record.answerTier;
    let rank: AnswerRank = record.answerRank ?? (answerTier === 'exec' ? 'exec' : 'officer');

    let page: AnswerPage | null = null;
    if (row.pageId !== undefined) {
      page = await store.getAnswerPage(row.pageId);
      if (page === null || page.chatId !== userId || page.askerId !== userId || pageExpired(page.createdAt, now())) return { kind: 'refused' };
      if (TIER_RANK[page.requiredTier] > TIER_RANK[rank]) rank = page.requiredTier;
    }
    /** Whether a poster holding `kind` may post this answer into the target group. */
    const fits = (kind: Tier['kind']): boolean => kind !== 'none' && holds(kind, rank) && target.kind === (rank !== 'member' || kind !== 'member' ? 'exec' : 'members');
    /**
     * The one guard of the post, run right before every send attempt, each plain piece and 429 retry included: the tier
     * and the target membership are read fresh and conclusively first, and only after the last of those lookups are the
     * group's configuration and the page's age judged, on a clock read taken then. Any no stops the post.
     */
    const allowed = async (): Promise<boolean> => {
      if (!fits((await access.tier(userId, { fresh: true, conclusive: true })).kind)) return false;
      if (!(await access.inGroup(userId, target.chatId, { fresh: true }))) return false;
      return access.group(target.chatId) !== undefined && (page === null || !pageExpired(page.createdAt, now()));
    };
    if (!fits(tier.kind) || !(await access.inGroup(userId, target.chatId, { fresh: true }))) return { kind: 'refused' };

    // The page holds the summary, a blank line and the details; a page that does not start with the row's summary is split again.
    const lead = `${row.text}\n\n`;
    const text = page === null ? row.text : page.markdown.startsWith(lead) ? `${row.text}\n${DETAILS_MARKER}\n${page.markdown.slice(lead.length)}` : page.markdown;

    const sent: number[] = [];
    const botUsername = answer.botUsername?.();
    const links = unaskedPolicy(withBotUsername(answer.linkTargets, botUsername));
    const { pages } = answer;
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
                question: page.question,
                link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername, id, isPrivate: false }),
              }
            : null,
        row: null,
      },
    );
    // The group's page is deleted only when the message carrying its button is known not to have gone out: refused by
    // the guard, never reached, or refused by Telegram. A send with an unknown outcome keeps it until the 30-day purge.
    let button: 'sent' | 'unknown' | null = null;
    let complete = false;
    try {
      complete = await deliverAnswer(
        {
          api: deps.api,
          logger: answer.logger,
          placement: { chatId: target.chatId },
          allowed,
          tier: answerTier,
          links,
          ...(kept.page?.button === undefined ? {} : { paged: { summary: kept.page.summary, button: kept.page.button } }),
          sent: (messageId) => {
            sent.push(messageId);
          },
          pageButton: (outcome) => {
            button = outcome.state;
          },
          guarded: { sleep, maxAttempts: MAX_RETRY_ATTEMPTS, maxDelaySeconds: MAX_RETRY_DELAY_SECONDS },
        },
        text,
        [],
      );
    } finally {
      if (kept.page !== null && button === null) await dropPage(kept.page.id);
    }
    const [first] = sent;
    if (first === undefined) return { kind: 'refused' };
    // Stopped after some of it went out: the group holds a part of the answer and no page button.
    if (!complete) return { kind: 'partial', count: sent.length };
    return { kind: 'ok', count: sent.length, body: { messageId: first } };
  };

  return {
    handle(action, userId, body) {
      if (action === 'send') return send(userId, body);
      if (action === 'history') return history(userId, body);
      if (action === 'post') return post(userId, body);
      return targets(userId);
    },
  };
}
