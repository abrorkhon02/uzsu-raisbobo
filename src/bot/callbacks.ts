import { Composer } from 'grammy';
import { toast } from '../copy';
import { logError, type Logger } from '../logger';
import { parseCallbackData, type ActionService } from '../services/actions';
import type { BotContext } from './context';

/**
 * Presses on confirmation cards. Only the asker's press counts; anyone else
 * gets a short toast. Every press is answered, so the button stops spinning.
 */
export function callbackComposer(actions: ActionService, logger: Logger): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('callback_query:data', async (ctx) => {
    const parsed = parseCallbackData(ctx.callbackQuery.data);
    const message = ctx.callbackQuery.message;
    let text: string | undefined = toast.stale;
    if (parsed && message) {
      try {
        text = await actions.press({
          fromId: ctx.from.id,
          chatId: message.chat.id,
          messageId: message.message_id,
          choice: parsed.choice,
          id: parsed.id,
        });
      } catch (error) {
        logError(logger, error, 'press_failed');
        text = undefined;
      }
    }
    await ctx.answerCallbackQuery(text === undefined ? {} : { text });
  });
  composer.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: toast.stale });
  });
  return composer;
}
