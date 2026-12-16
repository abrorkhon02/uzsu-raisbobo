import type { Message } from 'grammy/types';
import type { Middleware } from 'grammy';
import type { ChatMemory } from '../memory/chatMemory';
import type { BotContext } from './context';

export interface RecorderOptions {
  memory: ChatMemory;
  /** Starts work that outlives the update, so a slow database never holds the update loop. */
  background: (work: () => Promise<void>) => void;
}

/** The text of a message, or its caption; undefined for a message with neither. */
function textOf(message: Message): string | undefined {
  return message.text ?? message.caption;
}

function senderName(message: Message): string {
  if (message.sender_chat !== undefined) return message.sender_chat.title ?? 'Chat';
  const from = message.from;
  if (!from) return 'Unknown';
  return [from.first_name, from.last_name].filter((part): part is string => part !== undefined && part !== '').join(' ');
}

/**
 * Keeps every text or caption message the bot receives, and updates the
 * stored text of an edited one; an edit that leaves neither text nor caption
 * stores ''. What may be stored is decided by
 * `ChatMemory`. Storing happens in the background and never fails an answer.
 * A group message is handed over before the handlers (the door drops edits in
 * its chat); a private one after them, so the person's access is looked up
 * once by the handler and the answer is asked from the cache here.
 */
export function recorder(options: RecorderOptions): Middleware<BotContext> {
  const { memory, background } = options;
  return async (ctx, next) => {
    if (ctx.chat?.type === 'private') {
      try {
        await next();
      } finally {
        store(ctx);
      }
      return;
    }
    store(ctx);
    await next();
  };

  function store(ctx: BotContext): void {
    const message = ctx.message;
    const edited = ctx.editedMessage;
    if (message !== undefined) {
      const text = textOf(message);
      if (text !== undefined) {
        const title = 'title' in message.chat && typeof message.chat.title === 'string' ? message.chat.title : null;
        background(() =>
          memory.record({
            chatId: message.chat.id,
            threadId: message.is_topic_message === true && message.message_thread_id !== undefined ? message.message_thread_id : null,
            messageId: message.message_id,
            senderId: message.sender_chat !== undefined ? null : (message.from?.id ?? null),
            senderName: senderName(message),
            chatTitle: title,
            date: new Date(message.date * 1000),
            text,
          }),
        );
      }
    } else if (edited !== undefined) {
      background(() => memory.recordEdit(edited.chat.id, edited.message_id, textOf(edited) ?? ''));
    }
  }
}
