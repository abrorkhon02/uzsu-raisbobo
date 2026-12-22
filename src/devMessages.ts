import type { MiddlewareFn } from 'grammy';
import type { Message, UserFromGetMe } from 'grammy/types';
import { isForwarded } from './bot/attachments';
import type { BotContext } from './bot/context';
import { keepOutOfMemory } from './bot/recorder';
import type { Clock } from './clock';
import { logError, type Logger } from './logger';
import type { NewDevMessage, Store } from './store/types';

/** How long a message is kept after the development session read it. */
export const DEV_MESSAGE_READ_DAYS = 30;

export const devCopy = {
  stored: 'Passed on.',
  empty: 'Send /dev and your text in one message.',
  failed: 'That could not be passed on. Try again.',
  unsupported: 'That kind of message cannot be passed on.',
} as const;

const COMMAND = /^\/(\w+)(?:@(\w+))?(?=\s|$)/;
/** How the messages sent from the development session start; a reply to one needs no command. */
const SESSION_PREFIX = 'Dev: ';

function fileOf(message: Message): NewDevMessage['file'] {
  // Telegram lists the sizes of a photo smallest first.
  const photo = message.photo?.at(-1);
  if (photo !== undefined) return { id: photo.file_id, kind: 'photo' };
  if (message.voice !== undefined) return { id: message.voice.file_id, kind: 'voice' };
  if (message.audio !== undefined) return { id: message.audio.file_id, kind: 'audio' };
  if (message.video !== undefined) return { id: message.video.file_id, kind: 'video' };
  if (message.video_note !== undefined) return { id: message.video_note.file_id, kind: 'video' };
  if (message.document !== undefined) return { id: message.document.file_id, kind: 'document' };
  return null;
}

/** How an owner's message reads to the session. */
function forSession(message: Message, me: UserFromGetMe) {
  const written = message.text ?? message.caption ?? '';
  const [command = '', name, bot] = COMMAND.exec(written) ?? [];
  const isDev = name?.toLowerCase() === 'dev';
  const replied = message.reply_to_message;
  const repliedText = replied?.text ?? replied?.caption;
  return {
    isDev,
    /** The message starts with a command addressed to another bot. */
    forOtherBot: bot !== undefined && bot.toLowerCase() !== me.username.toLowerCase(),
    text: written.slice(isDev ? command.length : 0).trim(),
    repliedText,
    answersSession: replied?.from?.id === me.id && repliedText?.startsWith(SESSION_PREFIX) === true,
  };
}

export interface DevMessagesComposerOptions {
  store: Pick<Store, 'createDevMessage'>;
  logger: Logger;
  clock: Clock;
  /** The owner's Telegram user id; the only one whose messages are stored. */
  ownerId: number;
}

/**
 * `/dev`, and a reply to a "Dev: " message of the bot, in the owner's private chat: the message is stored for the
 * development session and goes no further, neither to the model nor to chat memory. An edit that reads the same way
 * goes no further either and changes nothing stored. Such a reply that starts with a command for another bot is
 * ignored. Anything else, and `/dev` from anyone else or in a group, passes on as if the command did not exist.
 */
export function devMessagesComposer(options: DevMessagesComposerOptions): MiddlewareFn<BotContext> {
  const { store, logger, clock, ownerId } = options;
  // Only the captioned part of an album carries the command; the parts after it are known by the group id.
  let albumId: string | undefined;
  return async (ctx, next) => {
    const message = ctx.message ?? ctx.editedMessage;
    if (message === undefined || message.chat.type !== 'private' || message.from?.id !== ownerId || message.from.is_bot) return next();
    // Someone else's words are never the owner's instruction, even when they start with /dev.
    if (isForwarded(message)) return next();
    const { isDev, forOtherBot, text, repliedText, answersSession } = forSession(message, ctx.me);
    // Written to another bot: neither the session's nor a question to Rais.
    if (forOtherBot && answersSession) {
      keepOutOfMemory(ctx);
      return;
    }
    if (forOtherBot && isDev) return next();
    if (ctx.message === undefined) {
      if (!isDev && !answersSession) return next();
      keepOutOfMemory(ctx);
      return;
    }
    const laterAlbumPart = message.media_group_id !== undefined && message.media_group_id === albumId;
    if (!isDev && !answersSession && !laterAlbumPart) return next();
    if (message.media_group_id !== undefined) albumId = message.media_group_id;
    keepOutOfMemory(ctx);

    const ownFile = fileOf(message);
    // A sticker and the like: the replied-to file must not stand in for what was sent.
    if (!isDev && text === '' && ownFile === null) {
      await ctx.reply(devCopy.unsupported);
      return;
    }
    const replied = message.reply_to_message;
    const file = ownFile ?? (replied === undefined ? null : fileOf(replied));
    // Nothing to pass on, a reply to a sticker included.
    if (text === '' && file === null && repliedText === undefined) {
      await ctx.reply(devCopy.empty);
      return;
    }
    let id: string | null;
    try {
      id = await store.createDevMessage({ createdAt: clock(), telegramMessageId: message.message_id, text, replyText: repliedText ?? null, file });
    } catch (error) {
      logError(logger, error, 'dev_message_failed');
      await ctx.reply(devCopy.failed);
      return;
    }
    // The same Telegram message delivered again: already stored and answered.
    if (id === null) return;
    logger.info({ event: 'dev_message_stored', id, hasFile: file !== null, hasReply: replied !== undefined }, 'dev message stored');
    // An album is answered once, for its first part.
    if (!laterAlbumPart) await ctx.reply(devCopy.stored);
  };
}
