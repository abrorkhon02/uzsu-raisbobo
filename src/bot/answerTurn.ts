import type { Question, MemberQuestion, Reply } from '../assistant';
import { CODE_WITHHELD_NOTICE, withholdAnswer } from '../code/agent';
import { MAX_SOURCES, parseAnswer, type AnswerSource, type AnswerTier } from '../format/answer';
import { filterMarkdownLinks, linkAllowed, withBotUsername, type LinkPolicy } from '../format/links';
import { errorSummary } from '../logger';
import { needsPage, newPageId } from '../pages/answerPages';
import type { Person } from '../people';
import { safeUrl } from '../reminders/html';
import type { PageTier } from '../store/types';
import { truncate } from '../text';
import { newTurnPings, type TurnFacts } from '../tools/runner';
import type { LiveStatusHandle } from './liveStatus';
import type { MessageHandlerOptions } from './messages';

/** A live status that shows nothing, for a follow-up that may end without a word and for a turn outside Telegram. */
export const SILENT_STATUS: LiveStatusHandle = { begin: () => undefined, step: () => undefined, stop: () => Promise.resolve() };

/** One question for the model, in the tier it is answered in, with the live status the call reports to. */
export type AssistantAsk =
  | { tier: 'exec'; question: Omit<Question, 'live'>; live: LiveStatusHandle }
  | { tier: 'member'; question: Omit<MemberQuestion, 'live'>; live: LiveStatusHandle };

/** The one place a turn calls the model: the exec or the member answer, with the live status stopped however the call ends. */
export async function askAssistant(deps: Pick<MessageHandlerOptions, 'assistant'>, ask: AssistantAsk): Promise<Reply | null> {
  try {
    return ask.tier === 'exec' ? await deps.assistant.answer({ ...ask.question, live: ask.live }) : await deps.assistant.answerMember({ ...ask.question, live: ask.live });
  } finally {
    await ask.live.stop();
  }
}

/** The longest question stored with a page, as the chat stores it. */
const PAGE_QUESTION_CHARS = 300;

export type AnswerTurnDeps = Pick<MessageHandlerOptions, 'access' | 'assistant' | 'lock' | 'logger' | 'store' | 'memory' | 'clock' | 'linkTargets' | 'memberVisible' | 'pages'> & {
  /** The bot's own username, once known: t.me links to it stay clickable, as in the chat. */
  botUsername?: () => string | undefined;
};

export interface AnswerTurnInput {
  userId: number;
  senderName: string;
  text: string;
  live?: LiveStatusHandle;
}

export interface AnswerTurnAnswer {
  id: number;
  at: Date;
  markdown: string;
  /** The page holding the whole answer, when the answer is long enough for one; `markdown` is then its summary. */
  pageId?: string;
  sources: { title: string; url: string }[];
}

export type AnswerTurnResult =
  | { kind: 'refused' }
  | {
      kind: 'answered';
      question: { id: number; at: Date };
      answer: AnswerTurnAnswer | null;
      /** `limit`: the member's daily cap is used up. `card_in_chat`: the answer is a card posted in the private chat. */
      notice?: 'limit' | 'card_in_chat';
    };

type Path = { tier: 'exec'; person: Person } | { tier: 'member'; officer: boolean };

/**
 * One question asked in the web chat, answered as the private chat answers it: the tier is read fresh, a user without
 * one is refused before anything is stored or asked, and the turn runs under the same lock key as the user's private
 * chat, so the two never interleave. The question and the answer are stored as rows of the private chat with
 * allocated ids, the answer tied to the question. A model answer passes the code screen and the link rule before it
 * is returned or stored; a long one is stored whole as a page and returned as its summary.
 */
export async function answerTurn(deps: AnswerTurnDeps, input: AnswerTurnInput): Promise<AnswerTurnResult> {
  const tier = await deps.access.tier(input.userId, { fresh: true });
  if (tier.kind === 'none') return { kind: 'refused' };
  const path: Path = tier.kind === 'exec' ? { tier: 'exec', person: tier.person } : { tier: 'member', officer: tier.kind === 'officer' };
  return deps.lock.run(`${input.userId}:0:${input.userId}`, () => runTurn(deps, input, path));
}

async function runTurn(deps: AnswerTurnDeps, input: AnswerTurnInput, path: Path): Promise<AnswerTurnResult> {
  const { userId, senderName, text } = input;
  const { memory, store, clock } = deps;
  const questionId = await store.allocateChatMessageId(userId);
  const askedAt = clock();
  await memory.record({ chatId: userId, threadId: null, messageId: questionId, senderId: userId, senderName, chatTitle: null, date: askedAt, text });
  const question = { id: questionId, at: askedAt };

  const stored: Promise<void>[] = [];
  const facts: TurnFacts = { messageId: questionId, date: askedAt, chatTitle: null, stored, cards: { posted: 0 }, pings: newTurnPings(), askerText: text };
  const placement = { chatId: userId };
  const chat = { id: userId, type: 'private' as const };
  const live = input.live ?? SILENT_STATUS;
  const capped = path.tier === 'member' && (await deps.assistant.memberCapReached(userId));
  const reply =
    path.tier === 'exec'
      ? await askAssistant(deps, { tier: 'exec', question: { text, deep: false, files: [], context: { tier: 'exec', asker: path.person, placement, chat, turn: facts } }, live })
      : await askAssistant(deps, {
          tier: 'member',
          question: { text, files: [], context: { tier: 'member', askerId: userId, ...(path.officer ? { officer: true } : {}), placement, chat, turn: facts } },
          live,
        });
  // A card the turn posted is stored before the turn ends, as in the chat.
  await Promise.all(stored);
  // Access lost while the model worked ends the answer without a word, as the chat checks before every message, and the question row goes too.
  if (!(await stillAllowed(deps, userId, path))) {
    await store.deleteChatMessage(userId, questionId);
    return { kind: 'refused' };
  }

  if (capped && reply?.kind !== 'model') return { kind: 'answered', question, answer: null, notice: 'limit' };
  if (reply === null) return { kind: 'answered', question, answer: null, ...(path.tier === 'exec' && facts.cards!.posted > 0 ? { notice: 'card_in_chat' as const } : {}) };

  const answerTier: AnswerTier = path.tier;
  const pageTier: PageTier = path.tier === 'exec' ? 'exec' : path.officer ? 'officer' : 'member';
  const shown = reply.kind === 'fixed' ? { markdown: reply.text, sources: [] } : await modelAnswer(deps, input, reply, facts, answerTier, pageTier);
  const answerId = await store.allocateChatMessageId(userId);
  const answeredAt = clock();
  if (reply.kind === 'model' || reply.record !== false) {
    await memory.recordAnswer({
      chatId: userId,
      threadId: null,
      messageId: answerId,
      chatTitle: null,
      text: shown.markdown,
      replyTo: questionId,
      askerId: userId,
      tier: answerTier,
      ...(shown.pageId === undefined ? {} : { pageId: shown.pageId }),
    });
  }
  return { kind: 'answered', question, answer: { id: answerId, at: answeredAt, ...shown } };
}

/** Whether the user still holds the tier the turn was answered in, read as the chat reads it before each message. */
async function stillAllowed(deps: AnswerTurnDeps, userId: number, path: Path): Promise<boolean> {
  if (path.tier === 'exec') return (await deps.access.allowedPerson(path.person.telegramId)) !== null;
  const kind = (await deps.access.tier(userId, {})).kind;
  return path.officer ? kind === 'officer' : kind !== 'none';
}

/** A model answer as the web chat shows it: screened, with the link rule applied, and paged when it is long. */
async function modelAnswer(
  deps: AnswerTurnDeps,
  input: AnswerTurnInput,
  reply: Extract<Reply, { kind: 'model' }>,
  facts: TurnFacts,
  tier: AnswerTier,
  pageTier: PageTier,
): Promise<Omit<AnswerTurnAnswer, 'id' | 'at'>> {
  const register = tier === 'exec' && facts.pings?.closed !== true ? facts.pings : undefined;
  const policy: LinkPolicy = {
    telegram: withBotUsername(deps.linkTargets, deps.botUsername?.()),
    asker: input.text,
    turnUrls: reply.turnUrls,
    ...(register ? { register } : {}),
  };
  const filtered = filterMarkdownLinks(reply.text, policy);
  // A code answer is judged before and after the link rule, and is never stored as a page, as in the chat.
  if (reply.code === true) {
    return { markdown: withholdAnswer(reply.text) || withholdAnswer(filtered) ? CODE_WITHHELD_NOTICE : filtered, sources: [] };
  }
  const sources = shownSources(deps, reply.sources, policy, tier);
  const full = parseAnswer(filtered, tier, Infinity);
  const whole = full.details === null ? full.summary : `${full.summary}\n\n${full.details}`;
  if (full.details === null || !needsPage(full.summary, full.details) || deps.pages === undefined) return { markdown: whole, sources };
  const pageId = newPageId();
  try {
    await deps.store.createAnswerPage({
      id: pageId,
      chatId: input.userId,
      askerId: input.userId,
      threadId: null,
      requiredTier: pageTier,
      question: truncate(input.text, PAGE_QUESTION_CHARS),
      markdown: whole,
      createdAt: deps.clock(),
    });
  } catch (error) {
    deps.logger.warn({ event: 'answer_page_fallback', reason: 'store_failed', err: errorSummary(error) }, 'answer page not stored, answer returned whole');
    return { markdown: whole, sources };
  }
  deps.logger.info({ event: 'answer_page_created', pageId }, 'answer page created');
  return { markdown: full.summary, pageId, sources };
}

/** The sources a web answer lists: https links the link rule keeps, for a member only pages members may still read, at most MAX_SOURCES. */
function shownSources(deps: AnswerTurnDeps, sources: readonly AnswerSource[], policy: LinkPolicy, tier: AnswerTier): { title: string; url: string }[] {
  return sources
    .filter((source) => tier !== 'member' || deps.memberVisible === undefined || source.pageId === undefined || deps.memberVisible(source.pageId))
    .filter((source) => safeUrl(source.url) !== null && linkAllowed(source.url, policy))
    .slice(0, MAX_SOURCES)
    .map((source) => ({ title: source.title, url: source.url }));
}
