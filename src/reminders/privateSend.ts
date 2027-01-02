import { GrammyError, HttpError, InlineKeyboard, type Api } from 'grammy';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import { button, privateIntro } from './copy';
import { HTML_OPTIONS } from './html';
import { aboveLinear, reminderKeyboard } from './keyboards';
import type { IssueSnapshot } from './types';

/** Kept for good once the line that explains the messages has reached the person. */
export const introKey = (personId: string): string => `reminder-intro:${personId}`;

/**
 * `unreachable`: never pressed Start, or blocked the bot; for the group, the
 * bot is no longer in it. `refused`: certainly not delivered, may be tried
 * again. `uncertain`: the connection broke or Telegram failed (5xx) while the
 * message may already have arrived, so it is never sent again.
 */
export type SendResult = { outcome: 'sent'; messageId: number } | { outcome: 'unreachable' | 'refused' | 'uncertain' };

/** Connection errors raised before a request leaves this machine. */
const NEVER_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);

export function sendFailure(error: unknown): 'unreachable' | 'refused' | 'uncertain' {
  if (error instanceof GrammyError) {
    if (error.error_code === 403) return 'unreachable';
    if (error.error_code >= 500) return 'uncertain';
    return error.error_code === 400 && /chat not found|peer_id_invalid/i.test(error.description) ? 'unreachable' : 'refused';
  }
  const code = error instanceof HttpError ? (error.error as { code?: unknown } | null)?.code : undefined;
  return typeof code === 'string' && NEVER_SENT.has(code) ? 'refused' : 'uncertain';
}

export interface PrivateSendDeps {
  store: Store;
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  clock: Clock;
}

/** Sends one message with sound; the first one a person ever gets ends with why it comes and how to stop it. */
export async function sendPrivately(deps: PrivateSendDeps, to: { telegramId: number; personId: string }, text: string, keyboard?: InlineKeyboard): Promise<SendResult> {
  const { store, api, logger, clock } = deps;
  const first = (await store.jobRunStatus(introKey(to.personId))) === null;
  let messageId: number;
  try {
    const sent = await api.sendMessage(to.telegramId, first ? `${text}\n\n${privateIntro}` : text, {
      ...HTML_OPTIONS,
      ...(keyboard === undefined ? {} : { reply_markup: keyboard }),
    });
    messageId = sent.message_id;
  } catch (error) {
    logError(logger, error, 'reminder_private_failed');
    return { outcome: sendFailure(error) };
  }
  if (first) await store.finishJobRuns([introKey(to.personId)], clock()).catch((error: unknown) => logError(logger, error, 'reminder_intro_failed'));
  return { outcome: 'sent', messageId };
}

/** Sends one post about one task to its place, silent for the group; the mention still lands in the assignee's mentions. */
export async function sendInGroup(
  deps: Pick<PrivateSendDeps, 'api' | 'logger'> & { raisUrl: (taskUrl: string) => string | undefined },
  to: { chatId: number; topicId?: number | undefined },
  text: string,
  { issueId, url }: Pick<IssueSnapshot, 'issueId' | 'url'>,
): Promise<SendResult> {
  try {
    const sent = await deps.api.sendMessage(to.chatId, text, {
      ...HTML_OPTIONS,
      ...(to.topicId === undefined ? {} : { message_thread_id: to.topicId }),
      disable_notification: true,
      reply_markup: groupKeyboard(issueId, url, deps.raisUrl(url)),
    });
    return { outcome: 'sent', messageId: sent.message_id };
  } catch (error) {
    logError(deps.logger, error, 'reminder_group_failed');
    return { outcome: sendFailure(error) };
  }
}

/** The buttons of a group post: the usual ones and the way to the task in Rais. */
export function groupKeyboard(issueId: string, url: string, raisUrl: string | undefined): InlineKeyboard {
  const keyboard = reminderKeyboard(issueId, url);
  return raisUrl === undefined ? keyboard : aboveLinear(keyboard, [[InlineKeyboard.url(button.openInRais, raisUrl)]]);
}
