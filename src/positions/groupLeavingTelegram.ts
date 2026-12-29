import { InlineKeyboard, type Api, type MiddlewareFn } from 'grammy';
import type { BotContext } from '../bot/context';
import { questionCopy } from '../copy';
import { logError, type Logger } from '../logger';
import { sendFailure } from '../reminders/privateSend';
import { escapeHtml, HTML_OPTIONS } from '../text';
import type { AskLeft, GroupLeavings } from './groupLeavings';
import { hasLeftText, positionCopy } from './words';

const PREFIX = 'gone:';
const CALLBACK = /^gone:(l|s):([0-9a-f-]{36})$/;
const press = (choice: 'l' | 's', id: string): string => `${PREFIX}${choice}:${id}`;

/** Sends the question about somebody who left a group. A message whose end is unknown counts as arrived, so that nobody else is asked beside them. */
export function askLeftOver({ api, nameOf, logger }: { api: Pick<Api, 'sendMessage'>; nameOf: (userId: number) => Promise<string>; logger: Logger }): AskLeft {
  return async (to, { id, userId }) => {
    const name = await nameOf(userId);
    const text = hasLeftText(name === questionCopy.someone ? null : name);
    try {
      await api.sendMessage(to, text, { ...HTML_OPTIONS, reply_markup: new InlineKeyboard().text(positionCopy.left, press('l', id)).text(positionCopy.stillHere, press('s', id)) });
      return true;
    } catch (error) {
      logError(logger, error, 'group_leaving_ask_failed');
      return sendFailure(error) === 'uncertain';
    }
  };
}

/** The two buttons of that question. "Still here" answers it. "Left" ends nothing by itself: it is for the card that shows what ends. */
export function groupLeavingsComposer({ groupLeavings, logger }: { groupLeavings: Pick<GroupLeavings, 'answer'>; logger: Logger }): MiddlewareFn<BotContext> {
  return async (ctx, next) => {
    const query = ctx.callbackQuery;
    if (query?.data?.startsWith(PREFIX) !== true) return next();
    const say = (text?: string): Promise<unknown> => ctx.answerCallbackQuery(text === undefined ? {} : { text }).catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
    const { message, from } = query;
    const [, choice, id] = CALLBACK.exec(query.data) ?? [];
    if (message === undefined || message.chat.type !== 'private' || message.chat.id !== from.id || id === undefined) return void (await say(positionCopy.toastRefused));
    if (choice === 'l') return void (await say());
    try {
      const { outcome } = await groupLeavings.answer(from.id, id, false);
      if (outcome === 'refused' || outcome === 'unknown') return void (await say(outcome === 'refused' ? positionCopy.toastRefused : positionCopy.toastFailed));
      await say(outcome === 'gone' ? positionCopy.toastGone : undefined);
      if (!('text' in message) || message.text === undefined) return;
      const asked = escapeHtml(message.text);
      await ctx.editMessageText(outcome === 'stays' ? `${asked}\n\n${positionCopy.stillHere}` : asked, HTML_OPTIONS).catch((error: unknown) => logError(logger, error, 'group_leaving_edit_failed'));
    } catch (error) {
      logError(logger, error, 'group_leaving_press_failed');
      await say(positionCopy.toastFailed);
    }
  };
}
