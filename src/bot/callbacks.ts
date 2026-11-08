import { Composer } from 'grammy';
import { toast } from '../copy';
import type { Access } from '../access';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { parseCallbackData, type ActionService, type PressResult } from '../services/actions';
import type { BotContext } from './context';

export interface CallbackHandlerOptions {
  access: Access;
  actions: ActionService;
  logger: Logger;
  lock: KeyedLock;
  /** Starts work that outlives the update; the app tracks it for tests and shutdown. */
  background: (work: () => Promise<void>) => void;
}

/**
 * Presses on confirmation cards. A presser who is not allowed (allowlist and
 * group membership) gets an empty answer and nothing else: no lookup, no
 * toast, no audit row. Only the asker's press counts; other allowed people
 * get a short toast. Every press is answered first, so the button stops
 * spinning; the Linear change and the card edit then run outside the update
 * loop, one at a time per action.
 */
export function callbackComposer(options: CallbackHandlerOptions): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('callback_query', async (ctx, next) => {
    if (await options.access.allowedPerson(ctx.from.id)) return next();
    await ctx.answerCallbackQuery().catch((error: unknown) => logError(options.logger, error, 'press_answer_failed'));
  });
  composer.on('callback_query:data', async (ctx) => {
    const parsed = parseCallbackData(ctx.callbackQuery.data);
    const message = ctx.callbackQuery.message;
    let result: PressResult = { toast: toast.stale };
    if (parsed && message) {
      try {
        result = await options.actions.press({
          fromId: ctx.from.id,
          chatId: message.chat.id,
          messageId: message.message_id,
          choice: parsed.choice,
          id: parsed.id,
        });
      } catch (error) {
        logError(options.logger, error, 'press_failed');
        result = {};
      }
    }
    try {
      await ctx.answerCallbackQuery(result.toast === undefined ? {} : { text: result.toast });
    } catch (error) {
      logError(options.logger, error, 'press_answer_failed');
    } finally {
      // The state change is already stored, so its follow-up runs even when the answer failed.
      const after = result.after;
      if (after && parsed) options.background(() => options.lock.run(`action:${parsed.id}`, after));
    }
  });
  composer.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: toast.stale });
  });
  return composer;
}
