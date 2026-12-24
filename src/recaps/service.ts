import { AsyncLocalStorage } from 'node:async_hooks';
import { GrammyError, InlineKeyboard, type Api, type Middleware, type Transformer } from 'grammy';
import { privateTurnKey } from '../bot/answerTurn';
import type { BotContext } from '../bot/context';
import type { Clock } from '../clock';
import { recapCopy } from '../copy';
import { editHtmlMessage, sendHtmlPart } from '../format/deliver';
import type { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { sendFailure } from '../reminders/privateSend';
import type { ClaimedRecap, OpenRecap, PrismaRecapStore, Sitting } from './recapStore';
import { recapText, type RecapTextDeps } from './text';

export const RECAP_TICK_MS = 60 * 1000;

/** The calls that put a new message into a chat. A draft and "typing" leave none. */
const NEW_MESSAGE = /^(?:send(?!ChatAction$|\w*Draft$)|forwardMessage|copyMessage)/;

const editRefused = (error: unknown, pattern: RegExp): boolean => error instanceof GrammyError && error.error_code === 400 && pattern.test(error.description);
const isGone = (error: unknown): boolean => editRefused(error, /message to edit not found|MESSAGE_ID_INVALID|message can't be edited/i);
const isNotModified = (error: unknown): boolean => editRefused(error, /message is not modified/i);

export interface RecapsDeps {
  api: Api;
  store: PrismaRecapStore;
  /** What the words of a recap are made with. */
  words: Omit<RecapTextDeps, 'store'>;
  /** The lock every turn of a private chat runs under. */
  lock: KeyedLock;
  /** The public host of the Mini App. */
  origin: string;
  clock: Clock;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
}

type Outcome = 'sent' | 'edited' | 'closed' | 'uncertain';

/**
 * One silent message in the private chat for each sitting in the Mini App. A recap that is still the last thing in the chat
 * is edited to cover the next sitting; anything else written there seals it. Logs carry counts and error codes only.
 */
export class AppRecaps {
  /** Set while a recap is sent, so that its own message does not seal it. */
  private readonly own = new AsyncLocalStorage<true>();

  constructor(private readonly deps: RecapsDeps) {}

  /** Seals on every new message the bot puts into a private chat. */
  readonly onSent: Transformer = async (prev, method, payload, signal) => {
    const result = await prev(method, payload, signal);
    const chatId = Number((payload as { chat_id?: unknown }).chat_id);
    if (result.ok && chatId > 0 && NEW_MESSAGE.test(method) && this.own.getStore() !== true) this.seal(chatId);
    return result;
  };

  /** Seals on every message a person writes in the private chat. */
  readonly onWritten: Middleware<BotContext> = (ctx, next) => {
    if (ctx.message !== undefined && ctx.message.chat.type === 'private') this.seal(ctx.message.chat.id);
    return next();
  };

  /** Never waited for: a seal that is slow or fails holds up no message. */
  private seal(userId: number): void {
    const { store, clock, logger, background } = this.deps;
    background(() => store.seal(userId, clock()).catch((error: unknown) => logError(logger, error, 'app_recap_seal_failed')));
  }

  async tick(): Promise<void> {
    const { store, lock, clock, logger } = this.deps;
    const counts: Record<Outcome, number> = { sent: 0, edited: 0, closed: 0, uncertain: 0 };
    const due = await store.due(clock());
    for (const sitting of due) {
      // The turns of the separate conversations run under the main chat's key and their id.
      const key = privateTurnKey(sitting.userId, null);
      if (lock.busy(key) || lock.busyUnder(`${key}:`)) continue;
      try {
        const claimed = await store.claim(sitting, clock());
        if (claimed !== null) counts[await this.deliver(sitting, claimed)] += 1;
      } catch (error) {
        // A claimed sitting stays claimed: its message may be out, so it is not tried again.
        logError(logger, error, 'app_recap_failed');
      }
    }
    if (Object.values(counts).some((count) => count > 0)) logger.info({ event: 'app_recaps', ...counts }, 'app recaps');
  }

  private async deliver(sitting: Sitting, { id, open }: ClaimedRecap): Promise<Outcome> {
    const { store, words, logger } = this.deps;
    const wordsOf = (covered: Sitting): Promise<string | null> => recapText({ ...words, store }, covered);
    try {
      if (open !== null && (await this.join(id, open, sitting.userId, await wordsOf({ ...sitting, first: open.first })))) return 'edited';
      // A message of its own tells this sitting alone, so words made for both are made again.
      const html = await wordsOf(sitting);
      if (html === null) {
        await store.close(id);
        return 'closed';
      }
      await this.send(id, sitting.userId, html, sitting.first);
      return 'sent';
    } catch (error) {
      logError(logger, error, 'app_recap_not_delivered');
      if (sendFailure(error) === 'uncertain') return 'uncertain';
      await store.close(id);
      return 'closed';
    }
  }

  /** Edits the earlier recap to `html`; false when it may not be edited any more. The words took a while, so that is read again directly before. */
  private async join(id: string, open: OpenRecap, userId: number, html: string | null): Promise<boolean> {
    const { store, clock } = this.deps;
    if (html === null || (await store.openRecap(userId, id, clock()))?.id !== open.id) return false;
    if (!(await this.edit(userId, open.messageId, html, open.first))) return false;
    await store.joined(id, open);
    return true;
  }

  /** False when Telegram no longer has the message. */
  private async edit(userId: number, messageId: number, html: string, first: Sitting['first']): Promise<boolean> {
    try {
      await editHtmlMessage(this.deps.api, this.deps.logger, userId, messageId, html, undefined, { reply_markup: this.openChat(first) });
    } catch (error) {
      if (isGone(error)) return false;
      if (!isNotModified(error)) throw error;
    }
    return true;
  }

  private async send(id: string, userId: number, html: string, first: Sitting['first']): Promise<void> {
    const { api, store, clock, logger } = this.deps;
    const messageId = await this.own.run(true, () => sendHtmlPart(api, logger, userId, html, { disable_notification: true, reply_markup: this.openChat(first) }));
    await store.sent(id, messageId, clock());
  }

  /** The button that opens the Mini App at a message. Ids only. */
  private openChat({ messageId, conversationId }: Sitting['first']): InlineKeyboard {
    const place = new URLSearchParams({ ...(conversationId === null ? {} : { chat: conversationId }), message: String(messageId) });
    return new InlineKeyboard().webApp(recapCopy.open, `https://${this.deps.origin}/app?${place.toString()}`);
  }
}
