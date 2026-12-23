import type { Message } from 'grammy/types';
import type { Middleware } from 'grammy';
import type { ChatMemory } from '../memory/chatMemory';
import { FORWARD_MARKER } from '../memory/constants';
import { isForwardedSummary, SUMMARY_FORWARD_MARKER } from '../summaries/summaryPage';
import { forwardLabel, isForwarded, memoryText, promptLabel } from './attachments';
import type { BotContext } from './context';

export interface RecorderOptions {
  memory: ChatMemory;
  /** Starts work that outlives the update, so a slow database never holds the update loop. */
  background: (work: () => Promise<void>) => void;
}

/** The text of a message, or its caption; undefined for a message with neither. */
/** The store of each received message, by its update, so the turn that answers it can wait for it. */
const recordings = new WeakMap<BotContext, Promise<void>>();

const unrecorded = new WeakSet<BotContext>();

/** Keeps the message of this update out of chat memory. Private chats only: a group message is stored before any handler runs. */
export function keepOutOfMemory(ctx: BotContext): void {
  unrecorded.add(ctx);
}

/**
 * Settles once the message of this update is stored, or once storing it is
 * over without a row; at once when the recorder did not see it. Never rejects.
 */
export function messageRecorded(ctx: BotContext): Promise<void> {
  return recordings.get(ctx) ?? Promise.resolve();
}

/**
 * What memory keeps of a message; a forward is marked with where it came from, so it never reads as the sender's own
 * words, and a forwarded chat summary of the bot leaves only its marker.
 */
function textOf(message: Message, botId: number): string | undefined {
  const text = isForwardedSummary(message, botId) ? SUMMARY_FORWARD_MARKER : memoryText(message);
  if (text === undefined) return undefined;
  // An inline bot wrote the words of a message sent through it.
  const from = isForwarded(message) ? forwardLabel(message) : message.via_bot === undefined ? null : promptLabel(message.via_bot.first_name) || 'a bot';
  return from === null ? text : `${FORWARD_MARKER}${from}] ${text}`;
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
 * once by the handler and the answer is asked from the cache here. Either
 * way `messageRecorded` gives the turn the store to wait for.
 */
export function recorder(options: RecorderOptions): Middleware<BotContext> {
  const { memory, background } = options;
  return async (ctx, next) => {
    if (ctx.chat?.type === 'private') {
      let settle!: (recorded: Promise<void>) => void;
      recordings.set(ctx, new Promise<void>((resolve) => (settle = resolve)));
      try {
        await next();
      } finally {
        settle(store(ctx));
      }
      return;
    }
    recordings.set(ctx, store(ctx));
    await next();
  };

  /** Starts storing the update's message or edit in the background; the returned store never rejects. */
  function store(ctx: BotContext): Promise<void> {
    if (unrecorded.has(ctx)) return Promise.resolve();
    const message = ctx.message;
    const edited = ctx.editedMessage;
    let recorded: Promise<void> | null = null;
    if (message !== undefined) {
      const text = textOf(message, ctx.me.id);
      if (text !== undefined) {
        const title = 'title' in message.chat && typeof message.chat.title === 'string' ? message.chat.title : null;
        recorded = memory.record({
          chatId: message.chat.id,
          // A Telegram private chat is the main chat.
          conversationId: null,
          threadId: message.is_topic_message === true && message.message_thread_id !== undefined ? message.message_thread_id : null,
          messageId: message.message_id,
          senderId: message.sender_chat !== undefined ? null : (message.from?.id ?? null),
          senderName: senderName(message),
          chatTitle: title,
          date: new Date(message.date * 1000),
          text,
        });
      }
    } else if (edited !== undefined) {
      recorded = memory.recordEdit(edited.chat.id, null, edited.message_id, textOf(edited, ctx.me.id) ?? '');
    }
    if (recorded === null) return Promise.resolve();
    const settled = recorded.catch(() => undefined);
    background(() => settled);
    return settled;
  }
}
