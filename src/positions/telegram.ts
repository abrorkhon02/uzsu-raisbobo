import type { MiddlewareFn } from 'grammy';
import type { Message } from 'grammy/types';
import type { BotContext } from '../bot/context';
import { logError, type Logger } from '../logger';
import type { InvitePress, InviteService } from './inviteService';
import type { PositionDecision, PositionService } from './service';
import { holdsAddress, positionCopy } from './words';

const PREFIX = 'pos:';
const CALLBACK = /^pos:(c|n):([0-9a-f-]{36}):(\d{1,9})$/;

/** The buttons of the notice to an inviter: "Link Linear" and "Not them". */
const INVITE_CALLBACK = /^pos:(l|x):([0-9a-f-]{36})$/;

export const invitePress = (choice: 'l' | 'x', inviteId: string): string => `${PREFIX}${choice}:${inviteId}`;
export const pressData = (choice: 'c' | 'n', claimId: string, version: number): string => `${PREFIX}${choice}:${claimId}:${version}`;

const hasCardButtons = (message: Message): boolean =>
  message.reply_markup?.inline_keyboard.some((row) => row.some((key) => 'callback_data' in key && key.callback_data.startsWith(PREFIX))) === true;

/** A forwarded card: Telegram leaves its buttons behind and names Rais as who wrote it. */
const isForwardedCard = ({ forward_origin: origin, text }: Message, botId: number): boolean =>
  origin?.type === 'user' && origin.sender_user.id === botId && holdsAddress(text ?? '');

/** What a press says beyond the card it changes; the app says the same. */
export const TOASTS: Partial<Record<PositionDecision, string>> = {
  refused: positionCopy.toastRefused,
  changed: positionCopy.toastChanged,
  gone: positionCopy.toastGone,
  held: positionCopy.toastGone,
};

const INVITE_TOASTS: Partial<Record<InvitePress, string>> = { refused: positionCopy.toastRefused, gone: positionCopy.toastGone };

/**
 * The buttons of a card about a claim, and of the notice to an inviter. It also takes the card away from a message that replies to it, and the words of a
 * forwarded one: the card holds an address, and nothing after this may read or keep it. So it stands before chat memory.
 */
export function positionsComposer({ service, invites, logger }: { service: Pick<PositionService, 'decide'>; invites: Pick<InviteService, 'press'>; logger: Logger }): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    for (const message of [ctx.message, ctx.editedMessage]) {
      if (message === undefined) continue;
      // What is left is an empty forward.
      if (isForwardedCard(message, ctx.me.id)) {
        message.text = '';
        delete message.entities;
      }
      const replied = message.reply_to_message;
      // The address and the buttons leave a card in one edit, so a card of Rais without them holds none.
      if (replied === undefined || !(hasCardButtons(replied) || isForwardedCard(replied, ctx.me.id))) continue;
      delete message.reply_to_message;
      delete message.quote;
    }
    const query = ctx.callbackQuery;
    if (query?.data?.startsWith(PREFIX) !== true) return next();
    const answer = (text?: string): Promise<unknown> => ctx.answerCallbackQuery(text === undefined ? {} : { text }).catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
    const { message, from } = query;
    const business = message !== undefined && 'business_connection_id' in message && message.business_connection_id !== undefined;
    if (message === undefined || message.date === 0 || message.chat.type !== 'private' || message.chat.id !== from.id || business) {
      logger.warn({ event: 'position_press_refused', reason: 'chat' }, 'position press refused');
      await answer(positionCopy.toastRefused);
      return;
    }
    const about = INVITE_CALLBACK.exec(query.data);
    if (about !== null) {
      try {
        await answer(INVITE_TOASTS[await invites.press({ userId: from.id, messageId: message.message_id }, about[2]!, about[1] === 'l' ? 'link' : 'notThem')]);
      } catch (error) {
        logError(logger, error, 'invite_press_failed');
        await answer(positionCopy.toastFailed);
      }
      return;
    }
    const match = CALLBACK.exec(query.data);
    if (match === null) {
      await answer(positionCopy.toastGone);
      return;
    }
    let decision: PositionDecision;
    try {
      decision = await service.decide({ userId: from.id, username: from.username ?? null, messageId: message.message_id }, match[2]!, Number(match[3]), match[1] === 'c' ? 'confirm' : 'decline');
    } catch (error) {
      logError(logger, error, 'position_decide_failed');
      await answer(positionCopy.toastFailed);
      return;
    }
    await answer(TOASTS[decision]);
  };
}
