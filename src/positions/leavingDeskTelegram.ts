import type { MiddlewareFn } from 'grammy';
import type { BotContext } from '../bot/context';
import { logError, type Logger } from '../logger';
import { isLeftPress, LEFT_CALLBACK, LEFT_CHOICES, type LeavingDesk } from './leavingDesk';
import { leavingCopy } from './leavingWords';
import { positionCopy } from './words';

/** "Take back" and "Try again" under the card of a leaving, in the private chat of whoever the card belongs to. */
export function leavingComposer({ desk, logger }: { desk: Pick<LeavingDesk, 'act'>; logger: Logger }): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    const query = ctx.callbackQuery;
    if (query?.data === undefined || !isLeftPress(query.data)) return next();
    const say = (text?: string): Promise<unknown> => ctx.answerCallbackQuery(text === undefined ? {} : { text }).catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
    const { message, from } = query;
    const [, choice, cardId] = LEFT_CALLBACK.exec(query.data) ?? [];
    if (message === undefined || message.chat.type !== 'private' || message.chat.id !== from.id || cardId === undefined) {
      logger.warn({ event: 'departure_press_refused', reason: 'chat' }, 'departure press refused');
      return void (await say(leavingCopy.toastRefused));
    }
    try {
      const { text } = await desk.act(from.id, cardId, LEFT_CHOICES[choice as keyof typeof LEFT_CHOICES]);
      await say(text);
    } catch (error) {
      logError(logger, error, 'departure_press_failed');
      await say(positionCopy.toastFailed);
    }
  };
}
