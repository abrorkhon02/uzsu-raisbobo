import { GrammyError } from 'grammy';
import type { SummaryLine, SummaryReply } from '../assistant';
import { capDetails, parseAnswer } from '../format/answer';
import { toPlainText } from '../format/html';
import { filterPlainLinks, unaskedPolicy, withBotUsername, type LinkPolicy } from '../format/links';
import { pageLink } from '../pages/answerPages';
import { SUMMARY_PRIVATELY, SUMMARY_SEND_FAILED, SUMMARY_SEND_FAILED_AFTER } from '../summaries/chatSummaries';
import { SUMMARY_FOLLOW_UP_HEADER, SUMMARY_FOLLOW_UP_LINE, summaryLine } from '../summaries/summaryPage';
import { TELEGRAM_MAX_TEXT } from '../text';
import type { DeliveryRequest, DeliveryResult, PrivateAudience } from './answerDelivery';
import type { SummaryFollowUp } from './answerTurn';
import { keepAnswer, type KeepSummary } from './keepAnswer';
import { audienceOf, keepDeps, keepRow, placementOf, rethrow, sender, storeRow, type Turn } from './turn';

// How a chat summary, and an answer drawn from one, goes out on Telegram.

/** A chat summary, or an answer drawn from one, as the private chat gets it. */
interface SummaryMessage {
  markdown: string;
  /** The line that opens the message when the text has no header of its own, so the message is known for a summary when it comes back. */
  header?: string;
  /** What goes out when there is no page: one plain message. */
  plain: string;
  keep: KeepSummary;
  /** Of an answer drawn from a summary page: the group that page is bound to. */
  originChatId?: number;
  links: LinkPolicy;
}

/**
 * Sends a summary to its asker's private chat, wherever it was asked, as the first part of its page with the page button,
 * re-checking the summary scope on every attempt. Without a page the text goes out as one plain message and leaves no row.
 * The page belongs to the chat the question was asked in, so it closes with the asker's standing there; the row is one of
 * the private chat, and stands alone there when the question is in a group. The caller judges the outcome.
 */
async function sendSummary(turn: Turn, message: SummaryMessage): Promise<DeliveryResult> {
  const { ctx, options, placement, asker } = turn;
  const { keep, links, originChatId } = message;
  const { pages } = options;
  const kept = await keepAnswer(keepDeps(turn), {
    tier: asker.tier,
    rank: asker.rank,
    summary: keep,
    ...(originChatId === undefined ? {} : { originChatId }),
    page:
      pages === undefined
        ? null
        : {
            markdown: message.markdown,
            links,
            chatId: placement.chatId,
            askerId: asker.id,
            threadId: null,
            posted: false,
            question: turn.text,
            link: (id) => pageLink({ origin: pages.origin, shortName: pages.shortName, botUsername: ctx.me.username, id, isPrivate: true }),
          },
    row: turn.isPrivate ? keepRow(turn) : { chatId: asker.id, conversationId: null, threadId: null, chatTitle: null, replyTo: null, askerId: asker.id },
  });
  const page = kept.page;
  const result = await options.delivery.deliver({
    audience: { kind: 'summary', askerId: asker.id, originId: placement.chatId, targetIds: keep.sourceChatIds, rank: asker.rank },
    payload:
      page?.button === undefined
        ? { kind: 'summary', text: capDetails(message.plain, TELEGRAM_MAX_TEXT) }
        : {
            kind: 'answer',
            text: message.markdown,
            // A summary, and an answer drawn from one, lists no sources.
            sources: [],
            tier: asker.tier,
            links,
            paged: { summary: message.header === undefined ? page.telegramSummary : `${message.header}\n\n${page.telegramSummary}`, button: page.button },
          },
    placement: turn.isPrivate ? placementOf(turn) : {},
  });
  if (result.button.state === 'sent') storeRow(turn, kept.record(result.button.messageId, '', { page: true, sources: false }));
  return result;
}

/** Sends the answer to a question that followed a summary page; nothing goes out once that page closed for the asker. */
export async function sendSummaryAnswer(turn: Turn, followed: SummaryFollowUp, text: string, links: LinkPolicy): Promise<boolean> {
  if ((await followed.verdictNow()) !== 'open' || followed.expired()) return false;
  const { summary, details } = parseAnswer(text, turn.asker.tier, Infinity);
  const whole = details === null ? summary : `${summary}\n\n${details}`;
  const result = await sendSummary(turn, {
    markdown: whole,
    header: SUMMARY_FOLLOW_UP_HEADER,
    plain: `${SUMMARY_FOLLOW_UP_HEADER}\n\n${filterPlainLinks(toPlainText(whole), links)}`,
    keep: { line: SUMMARY_FOLLOW_UP_LINE, sourceChatIds: followed.sourceChatIds },
    ...(followed.originChatId === undefined ? {} : { originChatId: followed.originChatId }),
    links,
  });
  rethrow(result);
  return result.state === 'complete';
}

/**
 * Sends a chat summary, or a line about one, through the delivery authority with its provenance: a summary or a list of
 * keys goes under a summary audience, which re-checks the asker's standing and summary scope on every attempt; a line that
 * discloses no chat goes to the origin or to the asker privately. A private send is announced in the asking group only
 * once Telegram confirmed it. A stopped delivery says nothing. A summary that goes to the private chat goes out with its
 * page (`sendSummary`); one shown in the group it is about is plain text and leaves no row anywhere. The text of a summary
 * is never kept in chat memory.
 */
export async function summarySender(turn: Turn, reply: SummaryReply | SummaryLine): Promise<void> {
  const { options } = turn;
  const here = reply.placement === 'here';
  const send = (): Promise<DeliveryResult> => {
    if (reply.kind !== 'summary' || (here && !turn.isPrivate)) return options.delivery.deliver(request());
    const links = unaskedPolicy(withBotUsername(options.linkTargets, turn.ctx.me.username));
    return sendSummary(turn, { markdown: reply.text, plain: reply.text, keep: { line: summaryLine(reply.about), sourceChatIds: reply.targetIds }, links });
  };
  const request = (): DeliveryRequest => {
    const placement = here ? placementOf(turn) : {};
    if (reply.targetIds.length > 0) {
      return { audience: { kind: 'summary', askerId: reply.askerId, originId: reply.originId, targetIds: reply.targetIds, rank: reply.rank }, payload: { kind: 'summary', text: reply.text }, placement };
    }
    const audience = here ? audienceOf(turn) : ({ kind: 'private', userId: reply.askerId, rank: reply.rank } satisfies PrivateAudience);
    return { audience, payload: { kind: 'text', text: reply.text }, placement };
  };
  const result = await send();
  if (here) {
    for (const { messageId } of result.acknowledged) if (!turn.isPrivate) options.answers?.add(turn.placement.chatId, messageId);
    rethrow(result);
    return;
  }
  const note = sender(turn, false);
  if (result.state === 'complete' && result.acknowledged.length > 0) return note(SUMMARY_PRIVATELY);
  const blocked = result.state === 'failed' && result.error instanceof GrammyError && result.error.error_code === 403;
  if (blocked) return note(reply.changed === true ? SUMMARY_SEND_FAILED_AFTER : SUMMARY_SEND_FAILED);
  if (result.state === 'failed' || result.state === 'unknown') return note(reply.failedText);
}
