import type { Message } from 'grammy/types';
import { logError } from '../logger';
import { isPageId } from '../pages/answerPages';
import { hasSummaryHeader, isForwardedSummary } from '../summaries/summaryPage';
import { openFollowUp, type FollowUpDeps, type SummaryFollowUp } from './answerTurn';
import { isForwarded } from './attachments';

/**
 * What a private message replies to: no summary at all, a summary whose page opens for the asker now, or one with no page
 * that opens, whose text must not reach the turn.
 */
export type SummaryReplyTo = { kind: 'none' } | { kind: 'closed' } | { kind: 'follows'; followUp: SummaryFollowUp };

/**
 * Judges the reply of a private message. Telegram hands over a copy of the replied text whatever became of the asker's
 * access, so a summary is told by its page (named by the row, else by the button of the message), and without one by the
 * header line every summary is sent with. An ordinary answer that happens to open with such a line is told by its row,
 * which holds its text.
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
    if (page !== null) {
      if (page.kind !== 'summary') return { kind: 'none' };
      const followUp = await openFollowUp(deps, askerId, page.id, deps.clock);
      return typeof followUp === 'string' || followUp.kind !== 'summary' ? { kind: 'closed' } : { kind: 'follows', followUp };
    }
    return { kind: headed && !(row !== null && hasSummaryHeader(row.text)) ? 'closed' : 'none' };
  } catch (error) {
    logError(deps.logger, error, 'summary_reply_failed');
    return { kind: headed ? 'closed' : 'none' };
  }
}

/** The page the button of a message opens, for a message whose row was never stored. */
function buttonPageId(message: Message): string | undefined {
  const buttons = message.reply_markup?.inline_keyboard.flat() ?? [];
  const ids = buttons.flatMap((button) => ('web_app' in button ? [/\/a\/([^/?#]+)$/.exec(button.web_app.url)?.[1] ?? ''] : []));
  return ids.find(isPageId);
}
