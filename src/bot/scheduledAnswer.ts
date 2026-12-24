import type { Reply } from '../assistant';
import { CODE_WITHHELD_NOTICE, withholdAnswer } from '../code/agent';
import { capDetails } from '../format/answer';
import { placedMarks } from '../format/citations';
import { unaskedPolicy, withBotUsername, type LinkPolicy } from '../format/links';
import { chosenSources } from '../format/sources';
import type { BoundTo } from '../pages/pageAccess';
import { pageLink } from '../pages/answerPages';
import { summaryLine } from '../summaries/summaryPage';
import { TELEGRAM_MAX_TEXT } from '../text';
import type { AnswerTurnDeps } from './answerTurn';
import type { DeliveryRequest, DeliveryResult } from './answerDelivery';
import { keepAnswer, type KeepPage } from './keepAnswer';

/** The way out of a routine (src/skills/schedule.ts). */
export interface ScheduledRun {
  /** The skill that is due: a text that no longer runs it is not asked. Null for a routine with its own text. */
  skillId: string | null;
  /** The date that is due: a question stored for it by a run that was cut off is this run's own. */
  dueAt: Date;
  /** Only when it matters: a run that finds nothing to tell ends without a word (`silent` of its result). */
  quiet: boolean;
  /** Sends the answer into the person's private Telegram chat; null when the date is no longer this run's, and nothing went out. */
  deliver: (request: DeliveryRequest) => Promise<DeliveryResult | null>;
}

/** Whether any of it may stand in the chat: a send that ended without a word from Telegram counts, so it is never repeated. */
export const wentOut = (result: DeliveryResult): boolean => result.acknowledged.length > 0 || result.state === 'unknown' || result.state === 'complete';

/**
 * Sends the answer of a scheduled run as the private Telegram chat gets a typed question's: a long one with its page and
 * button, its rows under the ids of its Telegram messages. So a reply to it, its deletion and the app read it as any
 * Telegram answer, and no recap of the app tells it again. The first message sent, or null when nothing went out.
 */
export async function sendScheduledAnswer(
  deps: Pick<AnswerTurnDeps, 'store' | 'memory' | 'logger' | 'clock' | 'pages' | 'memberPage' | 'linkTargets' | 'botUsername'>,
  run: ScheduledRun,
  { reply, links, userId, question, bound }: { reply: Exclude<Reply, { kind: 'fixed' }>; links: LinkPolicy; userId: number; question: { id: number; text: string }; bound: BoundTo },
): Promise<{ id: number; text: string } | null> {
  const { pages } = deps;
  const botUsername = deps.botUsername?.();
  const row = { chatId: userId, conversationId: null, threadId: null, chatTitle: null, replyTo: question.id, askerId: userId };
  const page = (policy: LinkPolicy): KeepPage | null =>
    pages === undefined
      ? null
      : {
          markdown: reply.text,
          links: policy,
          chatId: userId,
          askerId: userId,
          threadId: null,
          posted: false,
          question: question.text,
          link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername, id, isPrivate: true }),
        };
  // It says there was nothing to sum up, or asks which chat is meant: sent as it is, and like everywhere without a row.
  if (reply.kind === 'summary_line') {
    const { text, targetIds } = reply;
    return first(
      await run.deliver(
        targetIds.length === 0
          ? { audience: { kind: 'private', userId, rank: 'exec' }, payload: { kind: 'text', text } }
          : { audience: { kind: 'summary', askerId: userId, originId: userId, targetIds, rank: 'exec' }, payload: { kind: 'summary', text } },
      ),
    );
  }
  const keep = { tier: 'exec', rank: 'exec', row } as const;
  if (reply.kind === 'summary') {
    const policy = unaskedPolicy(withBotUsername(deps.linkTargets, botUsername));
    const kept = await keepAnswer(deps, { ...keep, summary: { line: summaryLine(reply.about), sourceChatIds: reply.targetIds }, page: page(policy) });
    const button = kept.page?.button;
    const result = await run.deliver({
      audience: { kind: 'summary', askerId: userId, originId: userId, targetIds: reply.targetIds, rank: 'exec' },
      payload:
        button === undefined
          ? { kind: 'summary', text: capDetails(reply.text, TELEGRAM_MAX_TEXT) }
          : { kind: 'answer', text: reply.text, sources: [], tier: 'exec', links: policy, paged: { summary: kept.page!.telegramSummary, button } },
    });
    if (result?.button.state === 'sent') await kept.record(result.button.messageId, '', { page: true, sources: false });
    return first(result);
  }
  const sources = placedMarks(chosenSources(reply.sources, links), reply.text, links, 'exec');
  // A code answer is screened and never stored as a page, as in the chat.
  const kept = await keepAnswer(deps, { ...keep, ...bound, sources, page: reply.code === true ? null : page(links) });
  const button = kept.page?.button;
  const { sourceChatIds, originChatId } = bound;
  const result = await run.deliver({
    audience: { kind: 'private', userId, rank: 'exec', ...(sourceChatIds === undefined ? {} : { sourceChats: sourceChatIds }), ...(originChatId === undefined ? {} : { originChatId }) },
    payload: {
      kind: 'answer',
      text: reply.text,
      sources,
      tier: 'exec',
      links,
      ...(deps.memberPage === undefined ? {} : { memberPage: deps.memberPage }),
      ...(reply.code === true ? { screen: { refuses: withholdAnswer, withheld: CODE_WITHHELD_NOTICE } } : {}),
      ...(button === undefined ? {} : { paged: { summary: kept.page!.telegramSummary, button } }),
    },
  });
  const last = result?.state === 'complete' ? result.acknowledged.at(-1)?.messageId : undefined;
  for (const { messageId, text } of result?.acknowledged ?? []) {
    await kept.record(messageId, text, { page: result!.button.state === 'sent' && result!.button.messageId === messageId, sources: messageId === last });
  }
  return first(result);
}

const first = (result: DeliveryResult | null): { id: number; text: string } | null =>
  result === null || !wentOut(result) ? null : { id: result.acknowledged[0]?.messageId ?? 0, text: result.acknowledged.map(({ text }) => text).join('\n\n') };
