import { Composer, GrammyError } from 'grammy';
import { toast, WHATS_NEW_CALLBACK_PREFIX, whatsNewPageFromCallback } from '../copy';
import type { Access, LookupLog } from '../access';
import type { KeyedLock } from '../keyedLock';
import { errorSummary, logError, type Logger } from '../logger';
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
 * Presses on confirmation cards. A presser who holds no tier of Rais in the
 * card's chat (in a group, the chat is not a configured one; in a private
 * chat, no allowed group holds them) gets an empty answer and nothing else:
 * no row lookup, no toast, no audit row. For a non-exec in a group that check
 * needs no Telegram call, and in a private chat it asks Telegram; the fresh
 * membership checks are inside the role rule. Anyone with a tier reaches the
 * press only for a card button;
 * there the card's row is read, and a presser whom `ActionService` does not
 * let act on a card of that kind in this chat gets the same empty answer.
 * When Telegram could not be asked who presses, a toast says to press again; a
 * card given back because its source could not be looked up says it in a message.
 * Only the asker's press counts; other allowed people get a short toast. The
 * Linear change and the card edit start at once, outside the update loop and
 * one at a time per action, without waiting for the press to be answered: a
 * stalled answer must not hold a claimed action until recovery takes it for
 * stranded.
 */
export function callbackComposer(options: CallbackHandlerOptions): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('callback_query', async (ctx, next) => {
    // A press on a message the bot can no longer read has no chat; it is stale whoever presses.
    const chatId = ctx.callbackQuery.message?.chat.id;
    // An officer passes too: ActionService decides which cards they may press.
    const allowed =
      chatId === undefined
        ? await options.access.allowedPerson(ctx.from.id)
        : (await options.access.execIn(ctx.from.id, chatId)) || (await options.access.officerIn(ctx.from.id, chatId));
    if (allowed) return next();
    // Anyone else with a tier passes only on a card button: ActionService lets them press only the kinds their role allows, and says nothing else.
    // One whose tier could not be looked up passes too: ActionService asks again and tells a failed lookup from a refusal.
    if (chatId !== undefined && parseCallbackData(ctx.callbackQuery.data ?? '') !== null) {
      const lookups: LookupLog = { failed: false };
      if ((await options.access.tier(ctx.from.id, { log: lookups, ...(chatId < 0 ? { chatId } : {}) })).kind !== 'none' || lookups.failed) return next();
    }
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
          ...(parsed.page === undefined ? {} : { page: parsed.page }),
        });
      } catch (error) {
        logError(options.logger, error, 'press_failed');
        result = {};
      }
    }
    const after = result.after;
    if (after && parsed && message) {
      options.background(async () => {
        if ((await options.lock.run(`action:${parsed.id}`, after)) !== 'again') return;
        await ctx
          .reply(toast.unchecked, { reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } })
          .catch((error: unknown) => logError(options.logger, error, 'press_released_notice_failed'));
      });
    }
    const text = result.unproven === true ? toast.unchecked : result.toast;
    await ctx
      .answerCallbackQuery(text === undefined ? {} : { text })
      .catch((error: unknown) => logError(options.logger, error, 'press_answer_failed'));
  });
  composer.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: toast.stale });
  });
  return composer;
}

/** The data of the Details and More buttons that messages sent before details became an expandable quote still carry. */
const OLD_DETAILS_DATA = /^(?:dt:[\w-]{4,32}|dm:[\w-]{4,32}:\d{1,3})$/;

/**
 * Presses that come before the confirmation-card handlers: the Newer and Older
 * buttons of /whatsnew, which anyone in the chat may press, and the old Details
 * and More buttons, which open nothing any more so every press gets the stale
 * toast. A /whatsnew press edits the page in place; malformed or out-of-range
 * page data answers the press quietly and changes nothing.
 */
export function earlyCallbacksComposer(logger: Logger): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('callback_query:data', async (ctx, next) => {
    const data = ctx.callbackQuery.data;
    if (data.startsWith(WHATS_NEW_CALLBACK_PREFIX)) {
      const view = whatsNewPageFromCallback(data);
      const message = ctx.callbackQuery.message;
      if (view !== null && message !== undefined) {
        try {
          await ctx.api.editMessageText(message.chat.id, message.message_id, view.html, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            ...(view.keyboard.length > 0 ? { reply_markup: { inline_keyboard: view.keyboard } } : {}),
          });
        } catch (error) {
          // A repeated press on the page already shown is refused as not modified; nothing is wrong.
          const description = error instanceof GrammyError ? error.description : '';
          if (!/message is not modified/i.test(description)) {
            if (/message to edit not found/i.test(description)) {
              logger.warn({ event: 'whatsnew_message_to_edit_not_found', err: errorSummary(error) }, 'whatsnew message to edit not found');
            } else {
              logger.warn({ event: 'whatsnew_edit_failed', err: errorSummary(error) }, 'whatsnew page edit failed');
            }
          }
        }
      }
      await ctx.answerCallbackQuery().catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
      return;
    }
    if (!OLD_DETAILS_DATA.test(data)) return next();
    await ctx.answerCallbackQuery({ text: toast.stale }).catch((error: unknown) => logError(logger, error, 'press_answer_failed'));
  });
  return composer;
}
