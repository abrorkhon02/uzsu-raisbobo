import type { Api } from 'grammy';
import type { Tier } from '../access';
import { answerTurn, type AnswerTurnDeps, type AnswerTurnResult } from '../bot/answerTurn';
import { deliverAnswer } from '../format/deliver';
import { DETAILS_MARKER } from '../format/html';
import { unaskedPolicy, withBotUsername } from '../format/links';
import type { AnswerPage, ChatRowCursor } from '../store/types';

/** What the web chat routes need; without it they answer 404. */
export interface ChatDeps {
  /** The deps of a web chat turn; `answer.access` is the access every chat route reads. */
  answer: AnswerTurnDeps;
  api: Pick<Api, 'sendMessage'>;
  botToken: string;
  /** The clock for sign-in age, the rate limit and the replay window; defaults to the system clock. */
  now?: () => Date;
}

export type ChatAction = 'send' | 'history' | 'targets' | 'post';

/** The result of one chat call: a body to send, a refusal that answers the one 403 body, or a malformed request. */
export type ChatOutcome = { kind: 'ok'; body: unknown; count?: number } | { kind: 'refused' } | { kind: 'bad_request' };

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

/** How much a tier may see: an answer given in one tier is shown again only to a tier at least as high. */
const RANK: Readonly<Record<Tier['kind'], number>> = { none: 0, member: 1, officer: 2, exec: 3 };

interface Sent {
  result: AnswerTurnResult;
  /** The rank of the tier the turn was answered in. */
  rank: number;
}

interface ReplayEntry {
  at: number;
  sent: Promise<Sent>;
}

/**
 * The web chat calls behind the HTTP routes, for a user already verified from initData. A send runs one web chat turn;
 * the same client id within ten minutes gets the first turn's result without asking the model again, also while the
 * first is still running, and only while the user still holds a tier at least as high as the one it was answered in.
 */
export function createChatApi(deps: ChatDeps): ChatApi {
  const { answer } = deps;
  const now = deps.now ?? (() => new Date());
  const replays = new Map<string, ReplayEntry>();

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

  const runSend = (key: string, userId: number, text: string): Promise<Sent> => {
    const sent = (async (): Promise<Sent> => {
      const result = await answerTurn(answer, { userId, senderName: '', text });
      // The turn read the tier fresh, so the cached read gives the tier it was answered in.
      const rank = result.kind === 'refused' ? 0 : RANK[(await answer.access.tier(userId, {})).kind];
      return { result, rank };
    })();
    const entry: ReplayEntry = { at: now().getTime(), sent };
    replays.set(key, entry);
    const forget = (): void => {
      if (replays.get(key) === entry) replays.delete(key);
    };
    sent.then((outcome) => {
      if (outcome.result.kind === 'refused') forget();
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
    let sent: Sent;
    if (earlier !== undefined && at - earlier.at < REPLAY_MS) {
      sent = await earlier.sent;
      if (RANK[(await answer.access.tier(userId, { fresh: true })).kind] < Math.max(sent.rank, 1)) return { kind: 'refused' };
    } else {
      sent = await runSend(key, userId, question);
    }
    const { result } = sent;
    if (result.kind === 'refused') return { kind: 'refused' };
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
    const tier = await answer.access.tier(userId, {});
    if (tier.kind === 'none') return { kind: 'refused' };
    const rows = await answer.memory.dmHistory(userId, tier.kind === 'exec' ? 'exec' : 'member', before);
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
   * Posts one of the user's own visible Rais answers into a listed group the user is in now. Fail closed: an answer that
   * was stored as an exec answer, comes from an officer or an exec, or whose page needs officer or exec access goes only
   * to exec groups, and an exec answer only from someone who is an exec now; only a plain member's member answer goes
   * into a members group. The text keeps no sources, untrusted links are dropped, and the group's memory keeps no copy.
   */
  const post = async (userId: number, body: Record<string, unknown>): Promise<ChatOutcome> => {
    const { answerId, targetChatId } = body;
    if (typeof answerId !== 'number' || !Number.isInteger(answerId) || answerId < MIN_MESSAGE_ID || answerId > MAX_MESSAGE_ID) return { kind: 'bad_request' };
    if (typeof targetChatId !== 'number' || !Number.isSafeInteger(targetChatId)) return { kind: 'bad_request' };
    const { access, store, memory } = answer;
    const tier = await access.tier(userId, { fresh: true });
    if (tier.kind === 'none') return { kind: 'refused' };
    const target = access.register.groups.find((group) => group.chatId === targetChatId);
    if (target === undefined) return { kind: 'refused' };
    if (!(await access.inGroup(userId, target.chatId, { fresh: true }))) return { kind: 'refused' };

    const record = await store.getChatMessage(userId, answerId);
    if (record === null || record.threadId !== null || record.answerTier === undefined) return { kind: 'refused' };
    const [row] = await memory.dmHistory(userId, tier.kind === 'exec' ? 'exec' : 'member', { date: record.date, messageId: answerId + 1 }, 1);
    if (row === undefined || row.messageId !== answerId || !row.bot || row.card) return { kind: 'refused' };
    if (record.answerTier === 'exec' && tier.kind !== 'exec') return { kind: 'refused' };

    let page: AnswerPage | null = null;
    if (row.pageId !== undefined) {
      page = await store.getAnswerPage(row.pageId);
      if (page === null || page.chatId !== userId || page.askerId !== userId) return { kind: 'refused' };
    }
    const execOnly = record.answerTier === 'exec' || tier.kind !== 'member' || (page !== null && page.requiredTier !== 'member');
    if (target.kind !== (execOnly ? 'exec' : 'members')) return { kind: 'refused' };

    let text = row.text;
    if (page !== null) {
      // A web answer's row holds the page's summary, and the page holds the summary, a blank line and the details.
      const lead = `${row.text}\n\n`;
      if (!page.markdown.startsWith(lead)) return { kind: 'refused' };
      text = `${row.text}\n${DETAILS_MARKER}\n${page.markdown.slice(lead.length)}`;
    }

    const sent: number[] = [];
    const botUsername = answer.botUsername?.();
    await deliverAnswer(
      {
        api: deps.api,
        logger: answer.logger,
        placement: { chatId: target.chatId },
        allowed: async () => access.group(target.chatId) !== undefined && (await access.tier(userId, {})).kind !== 'none',
        tier: record.answerTier,
        links: unaskedPolicy(withBotUsername(answer.linkTargets, botUsername)),
        ...(page !== null && answer.pages !== undefined
          ? {
              page: {
                store,
                origin: answer.pages.origin,
                shortName: answer.pages.shortName,
                botUsername,
                chatId: target.chatId,
                askerId: userId,
                threadId: null,
                isPrivate: false,
                requiredTier: page.requiredTier,
                question: page.question,
                clock: answer.clock,
              },
            }
          : {}),
        sent: (messageId) => sent.push(messageId),
      },
      text,
      [],
    );
    const [first] = sent;
    if (first === undefined) return { kind: 'refused' };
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
