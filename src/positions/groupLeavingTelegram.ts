import { InlineKeyboard, type Api, type MiddlewareFn } from 'grammy';
import type { BotContext } from '../bot/context';
import { questionCopy } from '../copy';
import { logError, type Logger } from '../logger';
import { sendFailure } from '../reminders/privateSend';
import { escapeHtml, HTML_OPTIONS } from '../text';
import { onlyFor } from '../pages/pageAccess';
import type { ActionService } from '../services/actions';
import { UNNAMED_PERSON } from './directory';
import type { AskLeft, GroupLeavings } from './groupLeavings';
import type { LeavingDesk } from './leavingDesk';
import { leavingCopy } from './leavingWords';
import { hasLeftText, positionCopy } from './words';

const PREFIX = 'gone:';
const CALLBACK = /^gone:(l|s):([0-9a-f-]{36})$/;
const press = (choice: 'l' | 's', id: string): string => `${PREFIX}${choice}:${id}`;

/** The question about somebody by the name Rais has for them. */
export const questionText = (name: string): string => hasLeftText(name === questionCopy.someone || name === UNNAMED_PERSON ? null : name);

/** Sends the question about somebody who left a group. A message whose end is unknown counts as arrived, so that nobody else is asked beside them. */
export function askLeftOver({ api, nameOf, logger }: { api: Pick<Api, 'sendMessage'>; nameOf: (userId: number) => Promise<string>; logger: Logger }): AskLeft {
  return async (to, { id, userId }) => {
    const text = questionText(await nameOf(userId));
    try {
      await api.sendMessage(to, text, { ...HTML_OPTIONS, reply_markup: new InlineKeyboard().text(positionCopy.left, press('l', id)).text(positionCopy.stillHere, press('s', id)) });
      return true;
    } catch (error) {
      logError(logger, error, 'group_leaving_ask_failed');
      return sendFailure(error) === 'uncertain';
    }
  };
}

const LEFT_TOASTS = { gone: positionCopy.toastGone, refused: positionCopy.toastRefused, unknown: leavingCopy.toastUnknown, last_leadership: leavingCopy.toastLast, going: leavingCopy.toastGoing } as const;

export interface GroupLeavingsComposerDeps {
  groupLeavings: Pick<GroupLeavings, 'answer' | 'waiting'>;
  desk: Pick<LeavingDesk, 'draft' | 'name'>;
  actions: Pick<ActionService, 'propose'>;
  background: (work: () => Promise<void>) => void;
  logger: Logger;
}

/** The two buttons of that question. "Still here" answers it. "Left" ends nothing by itself: it opens the card that shows what ends, and the press there answers the question. */
export function groupLeavingsComposer({ groupLeavings, desk, actions, background, logger }: GroupLeavingsComposerDeps): MiddlewareFn<BotContext> {
  /** The questions whose card is being made: a second tap meanwhile makes none. */
  const opening = new Set<string>();
  /** The words for the press when no card stands. */
  const open = async (actor: number, messageId: number, id: string): Promise<string | undefined> => {
    const about = await groupLeavings.waiting(id);
    if (about === null) return positionCopy.toastGone;
    const drafted = await desk.draft(actor, await desk.name(actor), about.userId, about.country, { id, messageId });
    if ('outcome' in drafted) return LEFT_TOASTS[drafted.outcome];
    const posted = await actions.propose(drafted.card, actor, { chatId: actor, replyTo: messageId }, { messageId, conversationId: null, chatTitle: null, rank: 'exec', ...onlyFor(actor) });
    return posted ? undefined : positionCopy.toastFailed;
  };
  return async (ctx, next) => {
    const query = ctx.callbackQuery;
    if (query?.data?.startsWith(PREFIX) !== true) return next();
    const say = (text?: string): Promise<unknown> => ctx.answerCallbackQuery(text === undefined ? {} : { text }).catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
    const { message, from } = query;
    const [, choice, id] = CALLBACK.exec(query.data) ?? [];
    if (message === undefined || message.chat.type !== 'private' || message.chat.id !== from.id || id === undefined) return void (await say(positionCopy.toastRefused));
    if (choice === 'l') {
      if (opening.has(id)) return void (await say());
      opening.add(id);
      // Linear is asked for the card, which nobody else waits for.
      background(async () => {
        try {
          await say(await open(from.id, message.message_id, id));
        } catch (error) {
          logError(logger, error, 'group_leaving_press_failed');
          await say(positionCopy.toastFailed);
        } finally {
          opening.delete(id);
        }
      });
      return;
    }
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
