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
import type { OpenRecap, OutdatedRecap, PrismaRecapStore, Sitting } from './recapStore';
import { recapText, type RecapTextDeps, type RecapWords } from './text';

export const RECAP_TICK_MS = 60 * 1000;

/** The calls that put a new message into a chat. A draft and "typing" leave none. */
const NEW_MESSAGE = /^(?:send(?!ChatAction$|\w*Draft$)|forwardMessage|copyMessage)/;

const refused = (error: unknown, pattern: RegExp): boolean => error instanceof GrammyError && error.error_code === 400 && pattern.test(error.description);
const isMissing = (error: unknown): boolean => refused(error, /message to (?:edit|delete) not found|MESSAGE_ID_INVALID/i);
const isGone = (error: unknown): boolean => isMissing(error) || refused(error, /message can't be edited/i);
const isNotModified = (error: unknown): boolean => refused(error, /message is not modified/i);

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
/** How the message of an outdated recap ended: gone, its words replaced by a plain line, or left as it was. */
type Removal = 'deleted' | 'replaced' | 'failed';

/**
 * One silent message in the private chat for each sitting in the Mini App. A recap that is still the last thing in the chat
 * is edited to cover the next sitting; anything else written there seals it. One that tells something deleted in the app
 * since is taken away as a whole. Logs carry counts and error codes only.
 */
export class AppRecaps {
  /** Set while a recap is sent, so that its own message does not seal it. */
  private readonly own = new AsyncLocalStorage<true>();
  /** Settles with the tick begun last; one tick runs at a time. */
  private running: Promise<void> = Promise.resolve();
  private stopping = false;
  /** Whether this process has kept when the recaps first ran. */
  private begun = false;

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

  tick(): Promise<void> {
    const result = this.running.then(() => this.run());
    this.running = result.catch(() => undefined);
    return result;
  }

  /** Before the store closes: what is on its way is finished and kept, and nothing further is claimed or taken away. */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.running;
  }

  private async run(): Promise<void> {
    const { store, clock } = this.deps;
    if (this.stopping) return;
    if (!this.begun) await store.begin(clock());
    this.begun = true;
    await store.purge(clock());
    // Before the recaps that are due, so that none of them joins one that goes.
    await this.takeAwayOutdated();
    await this.sendDue();
  }

  /** The one owner of what a deletion in the app does to a recap: no path that deletes knows of recaps. */
  private async takeAwayOutdated(): Promise<void> {
    const { store, clock, logger } = this.deps;
    const counts: Record<Removal, number> = { deleted: 0, replaced: 0, failed: 0 };
    for (const recap of await store.outdated(clock())) {
      if (this.stopping) break;
      counts[await this.takeAway(recap)] += 1;
      // However it ended: it is never tried again.
      await store.close(recap.id);
    }
    if (Object.values(counts).some((count) => count > 0)) logger.info({ event: 'app_recaps_taken_away', ...counts }, 'app recaps taken away');
  }

  /** One try to delete the message, then one to take its words and its button. */
  private async takeAway({ userId, messageId }: OutdatedRecap): Promise<Removal> {
    const { api, logger } = this.deps;
    try {
      await api.deleteMessage(userId, messageId);
      return 'deleted';
    } catch (error) {
      if (isMissing(error)) return 'deleted';
    }
    try {
      await api.editMessageText(userId, messageId, recapCopy.deleted);
      return 'replaced';
    } catch (error) {
      if (isMissing(error)) return 'deleted';
      if (isNotModified(error)) return 'replaced';
      logError(logger, error, 'app_recap_not_taken_away');
      return 'failed';
    }
  }

  private async sendDue(): Promise<void> {
    const { store, lock, clock, logger } = this.deps;
    const counts: Record<Outcome, number> = { sent: 0, edited: 0, closed: 0, uncertain: 0 };
    const due = await store.due(clock());
    for (const sitting of due) {
      if (this.stopping) break;
      // The turns of the separate conversations run under the main chat's key and their id.
      const key = privateTurnKey(sitting.userId, null);
      if (lock.busy(key) || lock.busyUnder(`${key}:`)) continue;
      try {
        const id = await store.claim(sitting, clock());
        if (id !== null) counts[await this.deliver(sitting, id)] += 1;
      } catch (error) {
        // The store failed: a sitting that was claimed stays so, and is not tried again.
        logError(logger, error, 'app_recap_failed');
      }
    }
    if (Object.values(counts).some((count) => count > 0)) logger.info({ event: 'app_recaps', ...counts }, 'app recaps');
  }

  private async deliver(sitting: Sitting, id: string): Promise<Outcome> {
    const { store, words, clock, logger } = this.deps;
    const { userId, first } = sitting;
    const wordsOf = (covered: Sitting): Promise<RecapWords | null> => recapText({ ...words, store }, covered);
    try {
      const open = await store.openRecap(userId, id, clock());
      const joined = open === null ? null : await this.join(id, open, userId, await wordsOf({ ...sitting, first: open.first }));
      if (joined !== null) return joined;
      // A message of its own tells this sitting alone, so words made for both are made again.
      const told = await wordsOf(sitting);
      if (told !== null) return await this.shown(() => this.send(id, userId, told, first));
    } catch (error) {
      logError(logger, error, 'app_recap_not_delivered');
    }
    await store.close(id);
    return 'closed';
  }

  /** Runs the call that shows the words and the write that keeps it. Only its end may be unknown; an error before it, or a refusal, shows nothing. */
  private async shown<T>(call: () => Promise<T>): Promise<T | 'uncertain'> {
    try {
      return await call();
    } catch (error) {
      if (sendFailure(error) !== 'uncertain') throw error;
      logError(this.deps.logger, error, 'app_recap_not_delivered');
      return 'uncertain';
    }
  }

  /** Edits the earlier recap to these words; null when it may not be edited any more. The words took a while, so that is read again directly before. */
  private async join(id: string, open: OpenRecap, userId: number, told: RecapWords | null): Promise<Outcome | null> {
    const { store, clock } = this.deps;
    if (told === null || (await store.openRecap(userId, id, clock()))?.id !== open.id) return null;
    await store.tells(open, told.rowIds);
    return this.shown(async () => {
      if (!(await this.edit(userId, open.messageId, told.html, open.first))) return null;
      await store.joined(id, open, told.rowIds);
      return 'edited' as const;
    });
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

  private async send(id: string, userId: number, { html, rowIds }: RecapWords, first: Sitting['first']): Promise<Outcome> {
    const { api, store, clock, logger } = this.deps;
    const messageId = await this.own.run(true, () => sendHtmlPart(api, logger, userId, html, { disable_notification: true, reply_markup: this.openChat(first) }));
    await store.sent(id, messageId, rowIds, clock());
    return 'sent';
  }

  /** The button that opens the Mini App at a message. Ids only. */
  private openChat({ messageId, conversationId }: Sitting['first']): InlineKeyboard {
    const place = new URLSearchParams({ ...(conversationId === null ? {} : { chat: conversationId }), message: String(messageId) });
    return new InlineKeyboard().webApp(recapCopy.open, `https://${this.deps.origin}/app?${place.toString()}`);
  }
}
