import type { Middleware } from 'grammy';
import type { Message } from 'grammy/types';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { GENERAL_TOPIC_ID, GENERAL_TOPIC_NAME, normalizeThreadId } from '../statusRoundRules';
import type { Store } from '../store/types';
import { singleLine, truncate } from '../text';
import type { BotContext } from './context';

// Forum topic names as Telegram reports them on group messages, kept per
// chat and thread so a status round can post in each team's topic.

export interface TopicRecorderOptions {
  store: Pick<Store, 'saveForumTopic'>;
  clock: Clock;
  logger: Logger;
  /** Starts work that outlives the update, so a slow database never holds the update loop. */
  background: (work: () => Promise<void>) => void;
}

/** One topic name carried by a message. */
export interface SeenTopic {
  chatId: number;
  threadId: number;
  name: string;
  /** A name read from the replied-to opening message: it may be older than the stored one, so it is saved only when the topic is not stored yet. */
  keepExisting?: boolean;
}

function cleanTopicName(name: string | undefined): string | null {
  if (name === undefined) return null;
  const clean = singleLine(name);
  return clean.length === 0 ? null : truncate(clean, 128);
}

/**
 * The topic names one group message carries: a forum_topic_created or
 * forum_topic_edited service message, the topic's opening message a message
 * replies to, or the General topic (thread id none or 1) of a message in a forum chat.
 */
export function topicsInMessage(message: Message): SeenTopic[] {
  const chat = message.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return [];
  const found: SeenTopic[] = [];
  const created = message.forum_topic_created;
  if (created !== undefined) {
    const name = cleanTopicName(created.name);
    const threadId = normalizeThreadId(message.message_thread_id ?? message.message_id);
    if (name !== null) found.push({ chatId: chat.id, threadId, name });
  }
  const edited = message.forum_topic_edited;
  if (edited !== undefined && message.message_thread_id !== undefined) {
    const name = cleanTopicName(edited.name);
    if (name !== null) found.push({ chatId: chat.id, threadId: normalizeThreadId(message.message_thread_id), name });
  }
  const replied = message.reply_to_message?.forum_topic_created;
  if (replied !== undefined) {
    const name = cleanTopicName(replied.name);
    const threadId = normalizeThreadId(
      message.is_topic_message === true
        ? message.message_thread_id
        : (message.message_thread_id ?? message.reply_to_message?.message_thread_id ?? message.reply_to_message?.message_id),
    );
    if (name !== null) found.push({ chatId: chat.id, threadId, name, keepExisting: true });
  }
  const threadId = normalizeThreadId(message.message_thread_id);
  if (chat.is_forum === true && threadId === GENERAL_TOPIC_ID && found.every((topic) => topic.threadId !== GENERAL_TOPIC_ID)) {
    found.push({ chatId: chat.id, threadId: GENERAL_TOPIC_ID, name: GENERAL_TOPIC_NAME });
  }
  return found;
}

/** Learns topic names from every group message the bot sees, in the background. */
export function topicRecorder(options: TopicRecorderOptions): Middleware<BotContext> {
  const { store, clock, logger, background } = options;
  // The last name written per "<chat id>:<thread id>": an unchanged name is not written again.
  const written = new Map<string, string>();
  // The topics whose replied-to name was offered once: later messages do not offer it again.
  const offered = new Set<string>();
  const unchanged = (topic: SeenTopic): boolean => {
    const key = `${topic.chatId}:${topic.threadId}`;
    return topic.keepExisting === true ? written.has(key) || offered.has(key) : written.get(key) === topic.name;
  };
  return async (ctx, next) => {
    const message = ctx.message;
    if (message !== undefined) {
      const topics = topicsInMessage(message).filter((topic) => !unchanged(topic));
      if (topics.length > 0) {
        const now = clock();
        // Claimed now, so a second identical message before the write finishes does not write again.
        for (const topic of topics) {
          const key = `${topic.chatId}:${topic.threadId}`;
          if (topic.keepExisting === true) offered.add(key);
          else written.set(key, topic.name);
        }
        background(async () => {
          for (const topic of topics) {
            try {
              await store.saveForumTopic({ chatId: topic.chatId, threadId: topic.threadId, name: topic.name, now, ...(topic.keepExisting === true ? { keepExisting: true } : {}) });
            } catch (error) {
              // A failed write is offered again with the next message.
              const key = `${topic.chatId}:${topic.threadId}`;
              if (topic.keepExisting === true) offered.delete(key);
              else written.delete(key);
              logError(logger, error, 'topic_name_save_failed');
            }
          }
        });
      }
    }
    await next();
  };
}
