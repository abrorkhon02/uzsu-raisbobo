import { randomBytes } from 'node:crypto';
import type { Api, InlineKeyboard, MiddlewareFn } from 'grammy';
import type { Message, User } from 'grammy/types';
import type { BotContext } from '../bot/context';
import { berlinDate, type Clock } from '../clock';
import type { Logger } from '../logger';
import { feedbackCopy as copy, readerLines } from './copy';
import type { FeedbackDesk } from './desk';
import { choose, drawCard, factsOf, isFull, menuOf, newChoices, noReaderLine, withPerson, type Choices } from './draftCard';
import { codeOf } from './errorCode';
import { askedOf, belongingOf, type Belonging, NOTHING_STORED, type Stored } from './ownership';
import type { FeedbackReaders } from './readers';
import { openKeyboard } from './senderCard';
import type { FeedbackSenders } from './senders';
import { NAME_MIN, type Concerned } from './people';
import type { CaseCountry, CaseKind } from './routes';
import { NAME_MAX, SENDER_TEXT_MAX, type CaseStore, type Sender } from './types';

// Giving feedback in the private chat. A case that is not sent yet lives in memory only: no row and no log line joins a
// chat with a case, and a restart closes the open cards.

/** How long the next message is taken as the text or the name Rais asked for. */
const ASKED_MS = 30 * 60 * 1000;
/** How long the words of a message stay at hand for the turn that answers it. */
const TYPED_MS = 10 * 60 * 1000;
/** How many messages of a chat are remembered as taken. */
const TAKEN_MAX = 50;
const PRESS = /^fb:([\w-]{8}):([a-z]+)(?::(\w+))?$/;

interface Draft {
  id: string;
  sender: Sender;
  messageId: number | null;
  choices: Choices;
  /** The readers on the card; null while it shows none, or while nobody can tell what it shows. */
  shown: readonly number[] | null;
  /** When the card last asked for a name; null while it does not. */
  askedName: number | null;
  sending: boolean;
}

export interface Proposal {
  kind: CaseKind;
  country: CaseCountry;
  persons: readonly string[];
}

/** The turn in which the model proposes the card. */
export interface ProposingTurn {
  from: number;
  private: boolean;
  /** The ids of the messages it answers. */
  messageIds: readonly number[];
  /** The turn answers messages in Telegram, not in the Mini App. */
  inTelegram: boolean;
  /** Deletes Rais's own copy of these messages and undoes what the turn noted about the person. */
  takeBack: () => Promise<void>;
}

export interface FeedbackChatOptions {
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'deleteMessage'>;
  cases: Pick<CaseStore, 'isCard'>;
  desk: Pick<FeedbackDesk, 'storedKeys' | 'keysOf' | 'holdsKey' | 'countryOf' | 'matches' | 'concerned' | 'written' | 'routing' | 'readerNames' | 'submit'>;
  /** What a reader does with a sent case. */
  readers: Pick<FeedbackReaders, 'press' | 'answer' | 'refuseKey'>;
  /** What its sender does with it. */
  senders: Pick<FeedbackSenders, 'press' | 'mine' | 'open' | 'add'>;
  clock: Clock;
  logger: Logger;
}

/** The chat each update came through; empty while feedback is off. */
const cameThrough = new WeakMap<BotContext, FeedbackChat>();

/**
 * Whether the words of a recording belong to feedback, since they hold an access key; then the key is answered here and
 * nothing of the words may be kept or reach the model. `replied`: the message answers the recording and does not carry it.
 */
export async function tookSpoken(ctx: BotContext, message: Message, transcript: string, replied: boolean): Promise<boolean> {
  return (await cameThrough.get(ctx)?.spoken(message, transcript, replied)) ?? false;
}

export class FeedbackChat {
  private readonly drafts = new Map<number, Draft>();
  /** Who was asked to write the text, and when. */
  private readonly asked = new Map<number, number>();
  /** The messages taken in a chat that nothing in them marks as feedback. The id of a private chat is that of its person. */
  private readonly taken = new Map<number, readonly number[]>();
  /** The last messages of a person, for the turn that answers them. */
  private readonly typed = new Map<number, { id: number; from: User; text: string; at: number }[]>();
  /** The Berlin day on which the model last showed a person the card. */
  private readonly offered = new Map<number, string>();

  constructor(private readonly options: FeedbackChatOptions) {}

  /** Whether one of these texts holds the access key of a case. */
  holdsKey(texts: readonly string[]): Promise<boolean> {
    return this.options.desk.holdsKey(texts);
  }

  /** Stands ahead of the recorder: what it takes never reaches chat memory, a summary or the model. */
  composer(): MiddlewareFn<BotContext> {
    return async (ctx, next) => {
      cameThrough.set(ctx, this);
      const data = ctx.callbackQuery?.data;
      if (data?.startsWith('fb:') === true) return this.press(ctx, data);
      if (data?.startsWith('fc:') === true) return this.options.readers.press(ctx, data);
      if (data?.startsWith('fs:') === true) {
        // Whoever looks at a sent case is not about to write another one.
        if (ctx.from !== undefined) this.asked.delete(ctx.from.id);
        return this.options.senders.press(ctx, data);
      }
      // An edit changes no case, and Rais keeps no words of one that turn up in it.
      const { editedMessage: edited } = ctx;
      if (edited !== undefined) {
        const belonging = belongingOf(edited, ctx.me, await this.storedOf(edited, ctx.me));
        return belonging.as === 'none' ? passOn(edited, belonging, next) : undefined;
      }
      const { message } = ctx;
      if (message === undefined) return next();
      if (message.chat.type === 'private') return message.from === undefined || message.from.is_bot ? next() : this.inPrivate(ctx, message, message.from, next);
      // Asked before who wrote it: an administrator who writes anonymously comes as a bot.
      const stored = await this.storedOf(message, ctx.me);
      const belonging = belongingOf(message, ctx.me, stored, { text: false, name: false, taken: this.taken.get(message.chat.id) ?? [] });
      if (belonging.as === 'none') return passOn(message, belonging, next);
      this.take(message.chat.id, [message.message_id]);
      if (belonging.as === 'answer') await this.options.readers.answer(message, belonging);
      else if (belonging.as === 'answer_with_key') await this.options.readers.refuseKey(message, belonging.reference);
      else if (message.from?.is_bot !== true || message.sender_chat !== undefined) {
        if (belonging.as === 'command') await this.reply(message, copy.inPrivate);
        // Somebody calls Rais to a message of feedback: without a word it looks as if he had not heard.
        else if (belonging.as === 'reply' && namesRais(message, ctx.me)) await this.reply(message, readerLines.notRead);
      }
    };
  }

  /**
   * The card the model proposes for the messages it answers. The words are those the person typed, never the model's.
   * They belong to feedback from here on, so whatever the turn kept of them goes first; when that fails there is no card.
   */
  async propose(proposal: Proposal, turn: ProposingTurn): Promise<{ state: 'posted' } | { state: 'line'; text: string }> {
    if (!turn.private) return { state: 'line', text: copy.inPrivate };
    await turn.takeBack();
    this.take(turn.from, turn.messageIds);
    const typed = this.typed.get(turn.from) ?? [];
    const words = typed.filter(({ id }) => turn.messageIds.includes(id));
    this.typed.set(turn.from, typed.filter((message) => !words.includes(message)));
    const from = words[0]?.from;
    // A case takes typed text only, so a caption or a voice message beside it is not left out in silence.
    if (from === undefined || words.length < turn.messageIds.length) return { state: 'line', text: turn.inTelegram ? copy.asText : copy.inApp };
    const body = words.map(({ text }) => text).filter((text) => text !== '').join('\n').trim();
    if (body === '') return { state: 'line', text: copy.asText };
    const open = this.drafts.get(turn.from);
    if (open !== undefined) {
      // It may stand far above, or be gone from the chat.
      if (!open.sending) await this.post(open).catch((error: unknown) => this.failed('feedback_answer_failed', error));
      return { state: 'line', text: copy.cardOpen };
    }
    const today = berlinDate(this.options.clock());
    if (this.offered.get(turn.from) === today) return { state: 'line', text: copy.offered };
    if (body.length > SENDER_TEXT_MAX) return { state: 'line', text: copy.tooLong(body.length) };
    const draft = draftOf(from, newChoices(body, proposal.kind, proposal.country));
    for (const name of new Set(proposal.persons)) if (!isFull(draft.choices)) await this.addPerson(draft, name);
    await this.post(draft);
    // The person may have written /feedback while this card was made.
    if (this.drafts.has(turn.from)) {
      await this.remove(draft);
      return { state: 'line', text: copy.cardOpen };
    }
    this.drafts.set(turn.from, draft);
    this.offered.set(turn.from, today);
    return { state: 'posted' };
  }

  /** Answers a spoken key as a typed one: in private it opens its case, and in a group nothing is said. */
  async spoken(message: Message, transcript: string, replied: boolean): Promise<boolean> {
    const keys = await this.options.desk.keysOf([transcript]);
    if (keys.length === 0) return false;
    const { id, type } = message.chat;
    this.take(id, [message.message_id]);
    if (type === 'private') await (replied ? this.say(id, readerLines.useButtons) : this.options.senders.open(message, keys));
    return true;
  }

  /** A look that fails counts as a hit, so that nothing of the message is kept. */
  private async storedOf(message: Message, me: BotContext['me']): Promise<Stored> {
    const { hashes, card } = askedOf(message, me);
    if (hashes.length === 0 && card === null) return NOTHING_STORED;
    const { cases, desk } = this.options;
    try {
      const [keys, isCard] = await Promise.all([desk.storedKeys(hashes), card !== null && cases.isCard(card.chatId, card.messageId)]);
      return { keys: new Set(keys), card: isCard };
    } catch (error) {
      this.failed('feedback_lookup_failed', error);
      return { keys: new Set(hashes), card: card !== null };
    }
  }

  private async reply(message: Message, text: string): Promise<void> {
    const thread = message.is_topic_message === true && message.message_thread_id !== undefined ? { message_thread_id: message.message_thread_id } : {};
    await this.options.api
      .sendMessage(message.chat.id, text, { ...thread, reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } })
      .catch((error: unknown) => this.failed('feedback_answer_failed', error));
  }

  private async inPrivate(ctx: BotContext, message: Message, from: User, next: () => Promise<void>): Promise<void> {
    const { id } = from;
    const stored = await this.storedOf(message, ctx.me);
    const now = this.options.clock().getTime();
    const draft = this.drafts.get(id);
    const expected = { text: now - (this.asked.get(id) ?? -Infinity) < ASKED_MS, name: now - (draft?.askedName ?? -Infinity) < ASKED_MS, taken: this.taken.get(id) ?? [] };
    const belonging = belongingOf(message, ctx.me, stored, expected);
    switch (belonging.as) {
      case 'answer':
        this.take(id, [message.message_id]);
        return this.options.readers.answer(message, belonging);
      case 'answer_with_key':
        this.take(id, [message.message_id]);
        return this.options.readers.refuseKey(message, belonging.reference);
      case 'details':
        this.take(id, [message.message_id]);
        return this.options.senders.add(message, belonging);
      case 'key':
        this.take(id, [message.message_id]);
        return this.options.senders.open(message, belonging.keys);
      case 'reply':
        // An answer to this message belongs to feedback as well.
        this.take(id, [message.message_id]);
        return this.say(id, readerLines.useButtons);
      case 'command':
        return this.begin(from, belonging.text);
      case 'text':
        this.take(id, [message.message_id]);
        // The wait goes on after a message that is no text.
        return belonging.text === null ? this.say(id, copy.textOnly) : this.begin(from, belonging.text);
      case 'name':
        this.take(id, [message.message_id]);
        return belonging.text === null ? this.say(id, copy.textOnly) : this.named(draft!, belonging.text);
      case 'none':
        if (belonging.otherCommand) {
          this.asked.delete(id);
          if (draft !== undefined) draft.askedName = null;
        }
        this.keepWords(message, from, ctx.me);
        return passOn(message, belonging, next);
    }
  }

  private async begin(from: User, text: string | null): Promise<void> {
    // Whatever goes wrong from here on, the next message is the text.
    this.asked.set(from.id, this.options.clock().getTime());
    if (text === null) return this.say(from.id, copy.textOnly);
    if (text === '') return this.say(from.id, copy.ask, await this.options.senders.mine(from.id));
    if (text.length > SENDER_TEXT_MAX) return this.say(from.id, copy.tooLong(text.length));
    try {
      const draft = draftOf(from, newChoices(text, 'FEEDBACK', await this.options.desk.countryOf(from.id)));
      await this.post(draft);
      const before = this.drafts.get(from.id);
      this.drafts.set(from.id, draft);
      this.asked.delete(from.id);
      if (before !== undefined) await this.remove(before);
    } catch (error) {
      this.failed('feedback_card_failed', error);
      await this.say(from.id, copy.failed);
    }
  }

  /** The person wrote the name of somebody concerned. */
  private async named(draft: Draft, name: string): Promise<void> {
    if (name.length < NAME_MIN || name.length > NAME_MAX) return this.say(draft.sender.telegramId, copy.shortName);
    const { choices } = draft;
    try {
      draft.choices = { ...choices, unclear: choices.unclear.slice(1) };
      await this.addPerson(draft, name, true);
      await this.post(draft);
    } catch (error) {
      // The card still asks, so the next message is the name.
      draft.choices = choices;
      draft.askedName = this.options.clock().getTime();
      this.failed('feedback_card_failed', error);
      await this.say(draft.sender.telegramId, copy.failed);
    }
  }

  private async addPerson(draft: Draft, name: string, next = false): Promise<void> {
    const { desk } = this.options;
    const people = await desk.matches(draft.sender.telegramId, name);
    if (people === null) {
      draft.choices = withPerson(draft.choices, await this.written(name));
      return;
    }
    const matches = await desk.concerned(people);
    const unclear = { name, matches };
    const { choices } = draft;
    if (matches.length === 1) draft.choices = withPerson(choices, matches[0]!);
    else draft.choices = { ...choices, unclear: next ? [unclear, ...choices.unclear] : [...choices.unclear, unclear] };
  }

  private readonly written = (name: string): Promise<Concerned> => this.options.desk.written(name);

  /** Posts the card anew below what was written since, in place of the one before. */
  private async post(draft: Draft): Promise<void> {
    const before = draft.messageId;
    await this.show(draft, undefined, async (text, keyboard) => {
      const { message_id: id } = await this.options.api.sendMessage(draft.sender.telegramId, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: keyboard });
      draft.messageId = id;
    });
    if (before !== null) await this.remove({ ...draft, messageId: before });
  }

  private edit(draft: Draft, note?: string): Promise<void> {
    return this.show(draft, note, async (text, keyboard) => {
      await this.options.api
        .editMessageText(draft.sender.telegramId, draft.messageId!, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: keyboard })
        .catch((error: unknown) => {
          if (!/message is not modified/i.test(String((error as { description?: unknown }).description))) throw error;
        });
    });
  }

  /** Until Telegram has confirmed the card nobody can tell what it shows, so Send draws it again instead of sending. */
  private async show(draft: Draft, note: string | undefined, put: (text: string, keyboard: InlineKeyboard) => Promise<void>): Promise<void> {
    const { choices } = draft;
    const asksName = menuOf(choices) === 'person';
    const now = this.options.clock().getTime();
    draft.shown = null;
    if (asksName) draft.askedName = now;
    const { text, keyboard, shown } = await this.render(draft, note);
    await put(text, keyboard);
    draft.shown = shown;
    draft.askedName = asksName ? now : null;
  }

  private async render({ id, sender, choices }: Draft, note?: string): Promise<{ text: string; keyboard: InlineKeyboard; shown: readonly number[] | null }> {
    if (menuOf(choices) !== 'main') return { ...drawCard(id, choices, null), shown: null };
    const { desk } = this.options;
    const facts = factsOf(choices);
    const routing = await desk.routing(facts);
    if (routing.state === 'no_reader') return { ...drawCard(id, choices, null, note), shown: null };
    return { ...drawCard(id, choices, (await desk.readerNames(sender.telegramId, facts, routing)).join(', '), note), shown: routing.readers };
  }

  private async press(ctx: BotContext, data: string): Promise<void> {
    const [, id, action, value] = PRESS.exec(data) ?? [];
    const draft = ctx.from === undefined ? undefined : this.drafts.get(ctx.from.id);
    const message = ctx.callbackQuery?.message;
    const answer = (text?: string): Promise<unknown> =>
      ctx.answerCallbackQuery(text === undefined ? {} : { text, show_alert: true }).catch((error: unknown) => this.failed('feedback_answer_failed', error));
    if (draft === undefined || draft.id !== id || message?.message_id !== draft.messageId) {
      await answer(copy.gone);
      if (message?.chat.type === 'private') await this.options.api.deleteMessage(message.chat.id, message.message_id).catch(() => undefined);
      return;
    }
    // Whoever works on this card is not about to write another case.
    this.asked.delete(draft.sender.telegramId);
    // A second press on Send, or any press while the case is on its way, changes nothing.
    if (draft.sending) {
      await answer();
      return;
    }
    let said: string | undefined;
    try {
      if (action === 'send') said = await this.send(draft);
      else if (action === 'cancel') await this.cancel(draft);
      else {
        draft.choices = await choose(draft.choices, action, value, this.written);
        await this.edit(draft);
      }
    } catch (error) {
      this.failed('feedback_press_failed', error);
      said = copy.failed;
    }
    await answer(said);
  }

  /** Returns what the press is answered with. */
  private async send(draft: Draft): Promise<string | undefined> {
    const { api, desk } = this.options;
    const { choices, sender, shown } = draft;
    const { telegramId } = sender;
    if (shown === null) {
      await this.edit(draft);
      return undefined;
    }
    draft.sending = true;
    let sent = false;
    try {
      const result = await desk.submit(factsOf(choices), sender, choices.anonymous, shown);
      if (result.state === 'limit') return copy.limit;
      if (result.state === 'readers_changed') {
        await this.edit(draft, copy.readersChanged);
        return copy.readersChanged;
      }
      if (result.state !== 'sent') {
        await this.edit(draft);
        return result.state === 'no_reader' ? noReaderLine(choices) : copy.failed;
      }
      sent = true;
      this.close(draft);
      if (result.key === null) {
        const told = copy.sent(result.reference);
        return await api.editMessageText(telegramId, draft.messageId!, told, { reply_markup: openKeyboard(result.reference) }).then(
          () => undefined,
          (error: unknown) => {
            this.failed('feedback_answer_failed', error);
            return told;
          },
        );
      }
      const { key } = result;
      const told = await api.sendMessage(telegramId, copy.sentAnonymously(key), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).then(
        () => undefined,
        () => copy.keyAlert(key),
      );
      await this.remove(draft);
      return told;
    } finally {
      if (!sent) draft.sending = false;
    }
  }

  private async cancel(draft: Draft): Promise<void> {
    this.close(draft);
    await this.options.api.editMessageText(draft.sender.telegramId, draft.messageId!, copy.cancelled);
  }

  /** Another card of the person may be open by now. */
  private close(draft: Draft): void {
    const { telegramId } = draft.sender;
    if (this.drafts.get(telegramId) === draft) this.drafts.delete(telegramId);
  }

  /** Takes a card out of the chat; one that Telegram keeps is emptied. */
  private async remove({ sender, messageId }: Pick<Draft, 'sender' | 'messageId'>): Promise<void> {
    if (messageId === null) return;
    const { api } = this.options;
    await api
      .deleteMessage(sender.telegramId, messageId)
      .catch(() => api.editMessageText(sender.telegramId, messageId, copy.gone))
      .catch((error: unknown) => this.failed('feedback_card_left', error));
  }

  private take(chatId: number, ids: readonly number[]): void {
    this.taken.set(chatId, [...(this.taken.get(chatId) ?? []), ...ids].slice(-TAKEN_MAX));
  }

  private keepWords(message: Message, from: User, me: BotContext['me']): void {
    const now = this.options.clock().getTime();
    const fresh = ({ at }: { at: number }): boolean => now - at < TYPED_MS;
    for (const [person, kept] of this.typed) if (!kept.some(fresh)) this.typed.delete(person);
    // The words of somebody else are nobody's feedback.
    if (message.text === undefined || message.forward_origin !== undefined || message.via_bot !== undefined) return;
    // Rais's name alone is no words of a case; kept empty, so a text beside it still counts.
    const text = message.text.trim().toLowerCase() === `@${me.username}`.toLowerCase() ? '' : message.text;
    this.typed.set(from.id, [...(this.typed.get(from.id) ?? []).filter(fresh), { id: message.message_id, from, text, at: now }].slice(-10));
  }

  private async say(chatId: number, text: string, keyboard?: InlineKeyboard): Promise<void> {
    await this.options.api.sendMessage(chatId, text, keyboard === undefined ? {} : { reply_markup: keyboard }).catch((error: unknown) => this.failed('feedback_answer_failed', error));
  }

  private failed(event: string, error: unknown): void {
    this.options.logger.error({ event, code: codeOf(error) }, 'feedback step failed');
  }
}

function draftOf(from: User, choices: Choices): Draft {
  const sender = { telegramId: from.id, username: from.username ?? null, displayName: [from.first_name, from.last_name].filter(Boolean).join(' ') };
  return { id: randomBytes(6).toString('base64url'), sender, messageId: null, choices, shown: null, askedName: null, sending: false };
}

/** Whether the sender's own words call Rais by his name; a forwarded message calls nobody. */
const namesRais = (message: Message, me: BotContext['me']): boolean =>
  message.forward_origin === undefined && new RegExp(`@${me.username}(?!\\w)`, 'i').test(message.text ?? message.caption ?? '');

/** Hands on what is not feedback, without the question about a case that a command stands under: nothing after this may read it. */
function passOn(message: Message, { underQuestion }: Extract<Belonging, { as: 'none' }>, next: () => Promise<void>): Promise<void> {
  if (underQuestion === true) {
    delete message.reply_to_message;
    delete message.quote;
  }
  return next();
}
