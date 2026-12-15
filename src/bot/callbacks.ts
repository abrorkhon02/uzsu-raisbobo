import { Composer } from 'grammy';
import { toast } from '../copy';
import type { Access } from '../access';
import { sendDetailsPart } from '../format/deliver';
import { parseDetailsData, type DetailsEntry, type DetailsStore } from '../format/detailsStore';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { parseCallbackData, type ActionService, type PressResult } from '../services/actions';
import type { Clock } from '../clock';
import type { GroupAnswers } from './answers';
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
 * Presses on confirmation cards. A presser who is not an exec in the card's
 * chat (a private chat or an exec group) gets an empty answer and nothing else: no lookup, no
 * toast, no audit row. Only the asker's press counts; other allowed people
 * get a short toast. The Linear change and the card edit start at once,
 * outside the update loop and one at a time per action, without waiting for
 * the press to be answered: a stalled answer must not hold a claimed action
 * until recovery takes it for stranded.
 */
export function callbackComposer(options: CallbackHandlerOptions): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('callback_query', async (ctx, next) => {
    // A press on a message the bot can no longer read has no chat; it is stale whoever presses.
    const chatId = ctx.callbackQuery.message?.chat.id;
    const allowed = chatId === undefined ? await options.access.allowedPerson(ctx.from.id) : await options.access.execIn(ctx.from.id, chatId);
    if (allowed) return next();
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
    const after = result.after;
    if (after && parsed) options.background(() => options.lock.run(`action:${parsed.id}`, after));
    await ctx
      .answerCallbackQuery(result.toast === undefined ? {} : { text: result.toast })
      .catch((error: unknown) => logError(options.logger, error, 'press_answer_failed'));
  });
  composer.on('callback_query', async (ctx) => {
    await ctx.answerCallbackQuery({ text: toast.stale });
  });
  return composer;
}

export interface DetailsHandlerOptions {
  access: Access;
  details: DetailsStore;
  logger: Logger;
  lock: KeyedLock;
  clock: Clock;
  /** Records the details sent in a group, so a reply to them counts as a reply to an answer. */
  answers?: GroupAnswers;
  /** Whether members may still read a Notion page; absent without the knowledge base. */
  memberVisible?: (pageId: string) => boolean;
}

/**
 * Presses on Details and More. Anyone who can press the button may open the
 * details: in a private chat that is its owner, in a group anyone in it now,
 * checked again at the press, so a member who left gets nothing. The details go out as a reply to the
 * pressed message, and the pressed button is taken off it.
 */
// Without the register the brief goes to its recipient alone, so that recipient may open the brief's details only.
async function privateAccess(options: DetailsHandlerOptions, presser: number, entry: DetailsEntry): Promise<boolean> {
  // Access is asked of Telegram again at the press, past the membership cache.
  // Exec details stay with a current exec of the chat; member details need any access.
  if (entry.tier === 'exec' ? (await options.access.execIn(presser, entry.chatId, { fresh: true })) !== null : (await options.access.tier(presser, { fresh: true })).kind !== 'none') return true;
  return !options.access.register.on && entry.origin === 'brief' && entry.tier === 'exec' && entry.askerId === presser && options.access.register.brief.includes(presser);
}

export function detailsComposer(options: DetailsHandlerOptions): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('callback_query:data', async (ctx, next) => {
    const parsed = parseDetailsData(ctx.callbackQuery.data);
    if (!parsed) return next();
    const answer = (text?: string): Promise<void> =>
      ctx.answerCallbackQuery(text === undefined ? {} : { text }).then(
        () => undefined,
        (error: unknown) => logError(options.logger, error, 'press_answer_failed'),
      );
    const message = ctx.callbackQuery.message;
    const presser = ctx.from.id;
    const entry = message === undefined ? undefined : options.details.get(parsed.id, options.clock().getTime());
    // Anyone who can press it may open it: in a group anyone in the chat now, in a private chat its owner while they still have access.
    if (entry !== undefined && entry.chatId < 0) {
      if (!(await options.access.inGroup(presser, entry.chatId, { fresh: true }))) return answer();
    } else if (entry !== undefined && (presser !== entry.chatId || !(await privateAccess(options, presser, entry)))) {
      return answer();
    }
    if (!message || !entry || entry.chatId !== message.chat.id || (entry.summaryMessageId !== 0 && parsed.part === 0 && entry.summaryMessageId !== message.message_id)) {
      return answer(toast.detailsExpired);
    }
    if (parsed.part >= entry.parts.length) return answer(toast.stale);
    // A More button works only on the message it was sent on.
    if (parsed.part > 0 && entry.moreMessages.get(parsed.part) !== message.message_id) return answer(toast.detailsExpired);
    // A member answer is gone once a page it drew on is no longer open to members.
    if (entry.tier === 'member' && entry.pageIds !== undefined && options.memberVisible && !entry.pageIds.every((pageId) => options.memberVisible!(pageId))) {
      options.details.remove(parsed.id);
      return answer(toast.detailsExpired);
    }
    if (entry.sent.has(parsed.part)) return answer();
    entry.sent.add(parsed.part);
    await answer();
    await options.lock.run(`details:${parsed.id}`, async () => {
      try {
        const sentId = await sendDetailsPart(ctx.api, options.logger, parsed.id, entry.parts, parsed.part, entry.chatId, entry.threadId, message.message_id, {
          done: entry.plainSent.get(parsed.part) ?? 0,
          onChunk: (messageId, count) => {
            entry.plainSent.set(parsed.part, count);
            if (entry.chatId < 0) options.answers?.add(entry.chatId, messageId);
          },
        });
        if (parsed.part + 1 < entry.parts.length) entry.moreMessages.set(parsed.part + 1, sentId);
      } catch (error) {
        entry.sent.delete(parsed.part);
        logError(options.logger, error, 'details_failed');
        return;
      }
      const shown = 'reply_markup' in message ? message.reply_markup?.inline_keyboard : undefined;
      const rest = (shown ?? [])
        .map((row) => row.filter((button) => !('callback_data' in button) || button.callback_data !== ctx.callbackQuery.data))
        .filter((row) => row.length > 0);
      await ctx.api
        .editMessageReplyMarkup(message.chat.id, message.message_id, { reply_markup: { inline_keyboard: rest } })
        .catch((error: unknown) => logError(options.logger, error, 'details_button_failed'));
    });
  });
  return composer;
}
