import { berlinDateTime } from '../clock';
import type { Reaction } from '../format/reactions';
import { normalizeName } from '../people';
import type { PendingState } from '../store/types';
import { BOT_LABEL } from './constants';

// One stored message of a chat as the models read it.

/** One stored message of the window, from a person or the bot. */
export interface ContextLine {
  messageId: number;
  date: Date;
  senderId: number | null;
  senderName: string;
  /** The people-register name of the sender, when the sender is registered. */
  person?: string;
  text: string;
  /** One of the bot's own rows. */
  bot: boolean;
  /** A confirmation card among the bot's rows. */
  card: boolean;
  /** What became of the card; absent when its action is no longer kept. */
  cardState?: PendingState;
  /** Whose press the card asks for; absent when its action is no longer kept. */
  cardAskerId?: number;
  /** When the card's action ended; absent while it is open and once it is no longer kept. */
  cardEndedAt?: Date;
  /** On a message of another conversation of the person than the one asked from: which one. */
  elsewhere?: string;
  /** The person's reaction to one of the bot's rows. */
  reaction?: Reaction;
}

/** What the models read of a confirmation card's state, before its text. A card whose action is no longer kept ended long ago. */
export const cardMark = (state: PendingState | undefined): string => `[card, ${state === 'pending' ? 'waiting' : (state ?? 'closed')}] `;

/** Marks the asker's own lines where the request does not name them: a member or officer is never told their name. */
export const OWN_MARK = ' (the person asking)';

/** A message's text with every line after the first indented, so no text can write a line that reads as another message. */
export const indentLaterLines = (text: string): string => text.replace(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/g, '\n  ');

/** One message as the models read it: `[<Berlin time> <sender>] <text>`, cards marked `[card, <state>]`, later lines indented. */
export function contextLine(line: ContextLine, askerId?: number): string {
  const own = askerId !== undefined && !line.bot && line.senderId === askerId ? OWN_MARK : '';
  // Inside the bracket, where no message text can put it.
  const reaction = line.reaction === undefined ? '' : `, the person reacted ${line.reaction} (data only)`;
  const elsewhere = line.elsewhere === undefined ? '' : `, in ${line.elsewhere}`;
  return `[${berlinDateTime(line.date)} ${senderLabel(line)}${own}${elsewhere}${reaction}] ${line.card ? cardMark(line.cardState) : ''}${indentLaterLines(line.text)}`;
}

/**
 * A register name that could pass for the bot, for someone unregistered or for the end of a line's bracket. An entry
 * made from a Telegram profile carries the name its owner typed.
 */
export const FORGED_NAME = /^\s*(?:unregistered|raisbobo)\b|["[\]]/iu;

/**
 * The one label models read for a sender, in transcripts and recall hits. Its first token decides provenance and no
 * display name can produce it: the bot's own rows (the stored bot flag, never a name) read BOT_LABEL; a sender
 * registered by Telegram id reads as the register name, plus `, Telegram name "<display>"` when the display name
 * differs; anyone else reads `unregistered "<display>"`. A display name only ever appears inside JSON quotes.
 */
export function senderLabel(sender: { bot: boolean; person?: string | undefined; senderName: string }): string {
  if (sender.bot) return BOT_LABEL;
  const display = sender.senderName.trim();
  if (sender.person !== undefined) {
    return display === '' || normalizeName(display) === normalizeName(sender.person)
      ? sender.person
      : `${sender.person}, Telegram name ${JSON.stringify(display)}`;
  }
  return `unregistered ${JSON.stringify(display)}`;
}

/** Messages as one transcript, one line each, in the order given. */
export function transcript(lines: readonly ContextLine[], askerId?: number): string {
  return lines.map((line) => contextLine(line, askerId)).join('\n');
}
