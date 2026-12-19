import { InlineKeyboard, type Api } from 'grammy';
import type { AccessStatus } from '../access';
import { logError, type Logger } from '../logger';
import type { Person } from '../people';
import type { Store } from '../store/types';
import { berlinDate, berlinInstant } from './dates';
import { button, pingText } from './copy';
import { HTML_OPTIONS } from './html';
import type { ExecGate } from './members';
import type { IssueSnapshot } from './types';

export interface PingDeps {
  api: Pick<Api, 'sendMessage'>;
  logger: Logger;
  store: Store;
  /** The instant of the ping, kept so that it can be deleted at the end of its day. */
  now: Date;
  /** With the access register, only an exec right now is pinged. */
  execGate?: ExecGate;
}

/**
 * The link to a message in a topic of a supergroup:
 * https://t.me/c/<chat id without the -100 prefix>/<topic>/<message>, or
 * without the topic part for a null topic (a supergroup without topics).
 * Null for a chat id that is not a supergroup's.
 */
export function groupMessageUrl(chatId: number, topicId: number | null, messageId: number): string | null {
  const id = String(chatId);
  if (!id.startsWith('-100')) return null;
  return topicId === null ? `https://t.me/c/${id.slice(4)}/${messageId}` : `https://t.me/c/${id.slice(4)}/${topicId}/${messageId}`;
}

/** `withheld`: the access register says the person is not an exec right now (or could not say), so no ping went out. */
export type PingOutcome = 'sent' | 'failed' | 'withheld';

/**
 * Pings the person privately, with sound, about a message just posted
 * silently in the group: group messages do not notify anyone, a private
 * message does. The ping is best effort and never retried. It cannot fail the
 * group post: nothing is thrown, and no claim is touched. A person who never
 * pressed Start in the private chat is refused by Telegram (403); that is
 * logged by code only and leaves no row. A sent ping is recorded against the
 * group message, which is what removes it later (see dismissPing and PingCleanup).
 */
export async function pingPrivately(
  deps: PingDeps,
  entry: Person,
  about: { kind: 'reminder' | 'new task'; departmentName: string; issue: IssueSnapshot },
  where: { chatId: number; topicId: number; messageId: number },
): Promise<PingOutcome> {
  if (deps.execGate && (await deps.execGate(entry.telegramId, entry.telegramId).catch((): AccessStatus => 'unknown')) !== 'allowed') return 'withheld';
  try {
    const url = groupMessageUrl(where.chatId, where.topicId, where.messageId);
    const sent = await deps.api.sendMessage(entry.telegramId, pingText(about.kind, about.departmentName, about.issue), {
      ...HTML_OPTIONS,
      ...(url ? { reply_markup: new InlineKeyboard().url(button.openInGroup, url) } : {}),
    });
    const record = {
      groupChatId: where.chatId,
      groupMessageId: where.messageId,
      chatId: entry.telegramId,
      messageId: sent.message_id,
      sentAt: deps.now,
    };
    await deps.store.recordPing(record).catch((error: unknown) => logError(deps.logger, error, 'ping_record_failed'));
    return 'sent';
  } catch (error) {
    // A person who blocked the bot or never started it (403) is the normal case; nothing is retried either way.
    logError(deps.logger, error, 'ping_failed');
    return 'failed';
  }
}

/** Telegram lets a bot delete its messages in a private chat within 48 hours. */
export const DELETE_WINDOW_MS = 48 * 60 * 60 * 1000;

interface DeleteDeps {
  api: Pick<Api, 'deleteMessage'>;
  logger: Logger;
  store: Store;
}

/**
 * Deletes the private ping that belongs to a group message, at once. Called
 * when the assignee handles the message. Nothing to do when there is no ping
 * (never sent, already gone, an older message); a failure is logged and
 * never reaches the caller.
 */
export async function dismissPing(deps: DeleteDeps, groupChatId: number, groupMessageId: number): Promise<void> {
  try {
    const ping = await deps.store.takePing(groupChatId, groupMessageId);
    if (ping) await deps.api.deleteMessage(ping.chatId, ping.messageId);
  } catch (error) {
    logError(deps.logger, error, 'ping_delete_failed');
  }
}

export interface PingCleanupOptions extends DeleteDeps {
  clock: () => Date;
}

/**
 * Deletes the pings that are still there at the end of their Berlin day: every
 * ping sent before today's Berlin midnight. Run at startup and with the
 * five-minute poll, so a restart loses nothing. A ping older than the 48
 * hours Telegram allows is only dropped from the table; a failed delete is
 * logged and the row removed all the same.
 */
export class PingCleanup {
  constructor(private readonly options: PingCleanupOptions) {}

  async run(): Promise<{ deleted: number; dropped: number; failed: number }> {
    const { store, api, logger, clock } = this.options;
    const now = clock();
    const cutoff = berlinInstant(berlinDate(now), 0);
    const summary = { deleted: 0, dropped: 0, failed: 0 };
    for (const old of await store.listPingsSentBefore(cutoff)) {
      const ping = await store.takePing(old.groupChatId, old.groupMessageId);
      if (!ping) continue; // The button got there first.
      if (now.getTime() - ping.sentAt.getTime() > DELETE_WINDOW_MS) {
        summary.dropped += 1;
        continue;
      }
      try {
        await api.deleteMessage(ping.chatId, ping.messageId);
        summary.deleted += 1;
      } catch (error) {
        logError(logger, error, 'ping_delete_failed');
        summary.failed += 1;
      }
    }
    if (summary.deleted + summary.dropped + summary.failed > 0) logger.info({ event: 'ping_cleanup', ...summary }, 'ping cleanup finished');
    return summary;
  }
}
