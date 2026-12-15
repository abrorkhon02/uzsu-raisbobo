import { Composer } from 'grammy';
import type { Message, MessageEntity, UserFromGetMe } from 'grammy/types';
import type { Access } from '../access';
import type { Assistant } from '../assistant';
import type { BriefProvider } from '../brief/types';
import { line } from '../copy';
import { logError, type Logger } from '../logger';
import type { Person } from '../people';
import { placementOptions, type Placement } from '../services/actions';
import { splitMessage, type Pick } from '../text';
import type { KeyedLock } from '../keyedLock';
import type { BotContext } from './context';

export interface MessageHandlerOptions {
  access: Access;
  assistant: Assistant;
  lock: KeyedLock;
  logger: Logger;
  pick: Pick;
  /** Starts work that outlives the update; the app tracks it for tests and shutdown. */
  background: (work: () => Promise<void>) => void;
  /** Builds the morning brief on demand. */
  brief?: BriefProvider;
  /** The register's brief recipients: the Telegram ids allowed to ask for the brief with /brief. */
  briefRecipients: readonly number[];
}

/** The text of a message meant for the bot, with the bot's own mention removed; null when it is not meant for the bot. */
export function addressedText(message: Message, me: UserFromGetMe, isPrivate: boolean): string | null {
  const text = message.text;
  if (typeof text !== 'string') return null;
  const handle = `@${me.username}`.toLowerCase();
  const entities: MessageEntity[] = message.entities ?? [];
  const cuts: { offset: number; length: number }[] = [];
  let mentioned = false;
  for (const entity of entities) {
    const value = text.slice(entity.offset, entity.offset + entity.length);
    if (entity.type === 'mention' && value.toLowerCase() === handle) {
      mentioned = true;
      cuts.push({ offset: entity.offset, length: entity.length });
    } else if (entity.type === 'text_mention' && entity.user.id === me.id) {
      mentioned = true;
    } else if (entity.type === 'bot_command' && value.toLowerCase().endsWith(handle)) {
      mentioned = true;
      cuts.push({ offset: entity.offset + entity.length - handle.length, length: handle.length });
    }
  }
  const reply = message.reply_to_message;
  const repliesToBot = reply !== undefined && reply.forum_topic_created === undefined && reply.from?.id === me.id;
  if (!isPrivate && !mentioned && !repliesToBot) return null;
  let cleaned = text;
  for (const cut of [...cuts].sort((a, b) => b.offset - a.offset)) {
    cleaned = cleaned.slice(0, cut.offset) + cleaned.slice(cut.offset + cut.length);
  }
  return cleaned.replace(/[ \t]{2,}/g, ' ').trim();
}

/** Messages the bot never answers: forwards, posts on behalf of a chat, bots and inline-bot results. */
export function isIgnoredMessage(message: Message): boolean {
  return (
    message.forward_origin !== undefined ||
    message.is_automatic_forward === true ||
    message.sender_chat !== undefined ||
    message.via_bot !== undefined ||
    message.from?.is_bot !== false
  );
}

const COMMAND = /^\/([a-z]+)(?:@\w+)?(?:\s+|$)/i;

/** A leading /command and the rest of the text. */
function splitCommand(text: string): { command: string | null; rest: string } {
  const match = COMMAND.exec(text);
  if (!match) return { command: null, rest: text };
  return { command: match[1]!.toLowerCase(), rest: text.slice(match[0].length).trim() };
}

/**
 * Text messages for the bot. In private chats every message counts; in the
 * group only a mention of the bot or a reply to one of its messages does.
 * Access is checked before anything is sent: chat (by the group guard),
 * then the exec rule of the access register. Anyone else gets silence, and
 * so does every message in a members group until the member tier answers.
 */
export function messageComposer(options: MessageHandlerOptions): Composer<BotContext> {
  const composer = new Composer<BotContext>();
  composer.on('message', async (ctx) => {
    const message = ctx.message;
    if (isIgnoredMessage(message)) return;
    const isPrivate = message.chat.type === 'private';
    const text = addressedText(message, ctx.me, isPrivate);
    if (text === null) return;
    if (!isPrivate && options.access.group(message.chat.id)?.kind !== 'exec') return;
    const person = await options.access.allowedPerson(message.from.id);
    if (!person) return;

    const placement: Placement = {
      chatId: message.chat.id,
      ...(message.is_topic_message && message.message_thread_id !== undefined ? { threadId: message.message_thread_id } : {}),
      ...(isPrivate ? {} : { replyTo: message.message_id }),
    };
    const key = `${placement.chatId}:${placement.threadId ?? 0}:${person.telegramId}`;
    const chat = { id: message.chat.id, type: message.chat.type };
    options.background(() => options.lock.run(key, () => handle(ctx, options, person, placement, key, text, isPrivate, chat)));
  });
  return composer;
}

async function handle(
  ctx: BotContext,
  options: MessageHandlerOptions,
  person: Person,
  placement: Placement,
  key: string,
  text: string,
  isPrivate: boolean,
  chat: { id: number; type: string },
): Promise<void> {
  // The person is checked again after waiting for the lock and before every
  // message, so access lost meanwhile ends the answer silently.
  const allowed = async (): Promise<boolean> => (await options.access.allowedPerson(person.telegramId)) !== null;
  if (!(await allowed())) return;
  const { command, rest } = splitCommand(text);
  const send = async (reply: string | null): Promise<void> => {
    if (reply === null) return;
    const parts = splitMessage(reply);
    for (const [index, part] of parts.entries()) {
      if (!(await allowed())) return;
      await ctx.api.sendMessage(placement.chatId, part, {
        ...placementOptions(index === 0 ? placement : { ...placement, replyTo: undefined }),
        link_preview_options: { is_disabled: true },
      });
    }
  };

  if (command === 'start' && isPrivate) return send(line('start', options.pick));
  if (command === 'brief') {
    // With the brief off there is no recipient, so /brief says nothing at all.
    if (options.briefRecipients.length === 0) return;
    if (isPrivate && options.briefRecipients.includes(person.telegramId) && options.brief) {
      try {
        const result = await options.brief.build(person.telegramId);
        await send(result.text);
        options.logger.info({ event: 'brief_sent', ...result.counts }, 'morning brief sent');
      } catch (error) {
        logError(options.logger, error, 'brief_failed');
      }
      return;
    }
    // Anyone else, and the group, falls through to the ordinary answer.
  }
  const deep = command === 'deep';
  const question = deep ? rest : text;
  if (question.length === 0) return send(line('emptyMention', options.pick));

  const answer = await options.assistant.answer({
    key,
    text: question,
    deep,
    context: { asker: person, placement, chat },
    typing: async () => {
      await ctx.api
        .sendChatAction(placement.chatId, 'typing', placement.threadId === undefined ? {} : { message_thread_id: placement.threadId })
        .catch((error: unknown) => logError(options.logger, error, 'typing_failed'));
    },
  });
  await send(answer);
}
