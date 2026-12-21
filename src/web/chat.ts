import type { Api } from 'grammy';
import type { Tier } from '../access';
import { answerTurn, type AnswerTurnDeps, type AnswerTurnResult } from '../bot/answerTurn';
import type { ChatRowCursor } from '../store/types';

/** What the web chat routes need; without it they answer 404. */
export interface ChatDeps {
  /** The deps of a web chat turn; `answer.access` is the access every chat route reads. */
  answer: AnswerTurnDeps;
  api: Pick<Api, 'sendMessage'>;
  botToken: string;
  /** The clock for sign-in age, the rate limit and the replay window; defaults to the system clock. */
  now?: () => Date;
}

export type ChatAction = 'send' | 'history' | 'targets';

/** The result of one chat call: a body to send, a refusal that answers the one 403 body, or a malformed request. */
export type ChatOutcome = { kind: 'ok'; body: unknown; count?: number } | { kind: 'refused' } | { kind: 'bad_request' };

export interface ChatApi {
  handle(action: ChatAction, userId: number, body: Record<string, unknown>): Promise<ChatOutcome>;
}

export const MAX_TEXT_CHARS = 4000;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const REPLAY_MS = 10 * 60 * 1000;
const REPLAY_MAX = 1000;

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

  return {
    handle(action, userId, body) {
      if (action === 'send') return send(userId, body);
      if (action === 'history') return history(userId, body);
      return targets(userId);
    },
  };
}
