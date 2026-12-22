import { GrammyError, HttpError, type Api, type InlineKeyboard } from 'grammy';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';
import { button, privateIntro } from './copy';
import { HTML_OPTIONS } from './html';
import { reminderKeyboard } from './keyboards';

/** Kept for good once the line that explains the messages has reached the person. */
export const introKey = (personId: string): string => `reminder-intro:${personId}`;

/**
 * `unreachable`: never pressed Start, or blocked the bot. `refused`: certainly
 * not delivered, may be tried again. `uncertain`: the connection broke while
 * the message may already have arrived, so it is never sent again.
 */
export type PrivateResult = { outcome: 'sent'; messageId: number } | { outcome: 'unreachable' | 'refused' | 'uncertain' };

/** Connection errors raised before a request leaves this machine. */
const NEVER_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);

export function privateFailure(error: unknown): 'unreachable' | 'refused' | 'uncertain' {
  if (error instanceof GrammyError) {
    if (error.error_code === 403) return 'unreachable';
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
export async function sendPrivately(deps: PrivateSendDeps, to: { telegramId: number; personId: string }, text: string, keyboard?: InlineKeyboard): Promise<PrivateResult> {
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
    return { outcome: privateFailure(error) };
  }
  if (first) await store.finishJobRuns([introKey(to.personId)], clock()).catch((error: unknown) => logError(logger, error, 'reminder_intro_failed'));
  return { outcome: 'sent', messageId };
}

/** The buttons of a group post for someone who has not started the bot: the usual ones and the way into the private chat. */
export function groupKeyboard(issueId: string, url: string, botUsername: string | undefined): InlineKeyboard {
  const keyboard = reminderKeyboard(issueId, url);
  return botUsername === undefined ? keyboard : keyboard.row().url(button.openRais, `https://t.me/${botUsername}`);
}
