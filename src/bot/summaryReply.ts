import type { Message } from 'grammy/types';
import { logError } from '../logger';
import { MEMORY_MS } from '../memory/chatMemory';
import { isPageId } from '../pages/answerPages';
import { hasSummaryHeader, isForwardedSummary } from '../summaries/summaryPage';
import { openFollowUp, openQuoted, type FollowUpDeps, type QuotedAnswer, type SummaryFollowUp } from './answerTurn';
import { isForwarded } from './attachments';

/**
 * What a private message replies to: nothing to judge, a summary whose page opens for the asker now, an answer drawn from
 * other chats that are open to them now, or one of both that is not proven open, whose text must not reach the turn.
 */
export type SummaryReplyTo = { kind: 'none' } | { kind: 'closed' } | { kind: 'quotes'; quoted: QuotedAnswer } | { kind: 'follows'; followUp: SummaryFollowUp };

/**
 * Judges the reply of a private message. Telegram hands over a copy of the replied text whatever became of the asker's
 * access, so a summary is told by its page (named by the row, else by the button of the message), and without one by the
 * header line every summary is sent with. An ordinary answer that happens to open with such a line is told by its row,
 * which holds its text. An answer drawn from other chats is told by its row, or by its page when the row names none; when
 * neither can be read, or the message is so old that its row was purged, nothing tells it from any other answer, and its
 * text is left out too.
 */
export async function summaryReply(deps: FollowUpDeps, message: Message, botId: number, askerId: number): Promise<SummaryReplyTo> {
  const replied = message.reply_to_message;
  if (replied === undefined || message.chat.type !== 'private') return { kind: 'none' };
  if (isForwarded(replied)) return { kind: isForwardedSummary(replied, botId) ? 'closed' : 'none' };
  if (replied.from?.id !== botId) return { kind: 'none' };
  const headed = hasSummaryHeader(replied.text ?? '');
  try {
    const row = await deps.store.getChatMessage(message.chat.id, null, replied.message_id);
    const pageId = row?.answerPageId ?? buttonPageId(replied);
    const page = pageId === undefined ? null : await deps.store.getAnswerPage(pageId);
    if (page?.kind === 'summary') {
      const followUp = await openFollowUp(deps, askerId, page.id, deps.clock);
      return typeof followUp === 'string' || followUp.kind !== 'summary' ? { kind: 'closed' } : { kind: 'follows', followUp };
    }
    const quoted = await openQuoted(deps, askerId, { row, page });
    if (quoted !== undefined) return typeof quoted === 'string' ? { kind: 'closed' } : { kind: 'quotes', quoted };
    if (row === null && page === null && replied.date * 1000 < deps.clock().getTime() - MEMORY_MS) return { kind: 'closed' };
    return { kind: page === null && headed && !(row !== null && hasSummaryHeader(row.text)) ? 'closed' : 'none' };
  } catch (error) {
    logError(deps.logger, error, 'summary_reply_failed');
    return { kind: 'closed' };
  }
}

/** The page the button of a message opens, for a message whose row was never stored. */
function buttonPageId(message: Message): string | undefined {
  const buttons = message.reply_markup?.inline_keyboard.flat() ?? [];
  const ids = buttons.flatMap((button) => ('web_app' in button ? [/\/a\/([^/?#]+)$/.exec(button.web_app.url)?.[1] ?? ''] : []));
  return ids.find(isPageId);
}
