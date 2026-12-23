import { randomBytes } from 'node:crypto';
import { InlineKeyboard, type Api, type MiddlewareFn } from 'grammy';
import type { Message, User } from 'grammy/types';
import type { BotContext } from '../bot/context';
import { messageRecorded } from '../bot/recorder';
import { berlinDate, type Clock } from '../clock';
import type { Logger } from '../logger';
import type { Store } from '../store/types';
import { escapeHtml } from '../text';
import { COUNTRY_LABELS, feedbackCopy as copy, KIND_LABELS, ROUTE_LABELS } from './copy';
import type { DailyLimit } from './dailyLimit';
import { codeOf, isCaseCard, type FeedbackDelivery } from './delivery';
import { asWritten, concerned, NAME_MIN, peopleNamed, type Concerned } from './people';
import { CASE_KINDS, routeOf, type CaseCountry, type CaseKind, type Circles, type Readers } from './routes';
import { SENDER_TEXT_MAX, type CaseStore, type NewCase, type Sender } from './types';

// Giving feedback in the private chat. A case that is not sent yet lives in memory only: no row and no log line joins a
// chat with a case, and a restart closes the open cards.

const COUNTRIES: readonly CaseCountry[] = ['DE', 'UK', 'Global'];
/** How long the next message is taken as the text or the name Rais asked for. */
const ASKED_MS = 30 * 60 * 1000;
/** How long the words of a message stay at hand for the turn that answers it. */
const TYPED_MS = 10 * 60 * 1000;
const COMMAND = /^\/feedback(?:@(\w+))?(?=\s|$)/i;
const PRESS = /^fb:([\w-]{8}):([a-z]+)(?::(\w+))?$/;

type Menu = 'main' | 'kind' | 'country' | 'person';

interface Draft {
  id: string;
  sender: Sender;
  messageId: number | null;
  body: string;
  kind: CaseKind;
  country: CaseCountry;
  concerned: Concerned[];
  /** Names that mean nobody or several people of the register; asked about one by one. */
  unclear: { name: string; matches: Concerned[] }[];
  /** The sender said that the case names nobody. */
  withoutPerson: boolean;
  globalOnly: boolean;
  anonymous: boolean;
  menu: Menu;
  /** The readers on the card, null while it shows none. */
  shown: readonly number[] | null;
  touched: number;
  sending: boolean;
}

export interface Proposal {
  kind: CaseKind;
  country: CaseCountry;
  persons: readonly string[];
}

export interface FeedbackChatOptions {
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'deleteMessage'>;
  cases: Pick<CaseStore, 'create'>;
  circles: () => Promise<Circles>;
  register: Pick<Store, 'findRegisterPeople' | 'matchRegisterPeople' | 'findRegisterPersonByContact' | 'deleteChatMessage'>;
  names: (ids: readonly number[]) => Promise<string[]>;
  /** Whether Rais serves this person right now; false when that could not be checked. */
  served: (userId: number) => Promise<boolean>;
  limit: DailyLimit;
  delivery: Pick<FeedbackDelivery, 'deliver'>;
  clock: Clock;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
}

export class FeedbackChat {
  private readonly drafts = new Map<number, Draft>();
  /** Who was asked to write the text, and when. */
  private readonly asked = new Map<number, number>();
  /** The last messages of a person, for the turn that answers them. */
  private readonly typed = new Map<number, { ctx: BotContext; id: number; text: string; at: number }[]>();
  /** The Berlin day on which the model last offered a person the card. */
  private readonly offered = new Map<number, string>();

  constructor(private readonly options: FeedbackChatOptions) {}

  /** Stands ahead of the recorder: what it takes never reaches chat memory, a summary or the model. */
  composer(): MiddlewareFn<BotContext> {
    return async (ctx, next) => {
      const data = ctx.callbackQuery?.data;
      if (data?.startsWith('fb:') === true) return this.press(ctx, data);
      const message = ctx.message;
      if (message === undefined || message.from === undefined || message.from.is_bot) return next();
      if (message.chat.type !== 'private') return this.inGroup(ctx, message, next);
      if (isAboutCard(message, ctx.me.id)) {
        await this.say(message.from.id, copy.cardReply);
        return;
      }
      if (!(await this.takes(message, message.from))) {
        this.keepWords(ctx, message, message.from.id);
        await next();
      }
    };
  }

  /**
   * The card the model proposes for the messages it answers. The words are those the person typed, never the model's.
   * `takeBackNotes` undoes what the turn noted about the person; when it fails there is no card.
   */
  async propose(proposal: Proposal, turn: { from: number; private: boolean; messageIds: readonly number[]; takeBackNotes: () => Promise<void> }): Promise<{ state: 'posted' | 'offered' } | { state: 'line'; text: string }> {
    if (!turn.private) return { state: 'line', text: copy.inPrivate };
    const words = (this.typed.get(turn.from) ?? []).filter(({ id }) => turn.messageIds.includes(id));
    const from = words[0]?.ctx.from;
    if (from === undefined) return { state: 'line', text: copy.inTelegram };
    const today = berlinDate(this.options.clock());
    if (this.offered.get(turn.from) === today) return { state: 'offered' };
    const body = words.map(({ text }) => text).join('\n').trim();
    if (body.length > SENDER_TEXT_MAX) return { state: 'line', text: copy.tooLong(body.length) };
    this.offered.set(turn.from, today);
    // From here on the words belong to the case: Rais's own copy of the chat and its notes drop them.
    for (const { ctx, id } of words) {
      await messageRecorded(ctx);
      await this.options.register.deleteChatMessage(turn.from, null, id);
    }
    this.typed.delete(turn.from);
    await turn.takeBackNotes();
    const draft = this.open(from, body, proposal.kind, proposal.country);
    for (const name of new Set(proposal.persons)) await this.addPerson(draft, name);
    await this.post(draft);
    return { state: 'posted' };
  }

  private async inGroup(ctx: BotContext, message: Message, next: () => Promise<void>): Promise<void> {
    if (isAboutCard(message, ctx.me.id)) return;
    if (!isCommand(message.text ?? message.caption, ctx.me.username)) return next();
    const thread = message.is_topic_message === true && message.message_thread_id !== undefined ? { message_thread_id: message.message_thread_id } : {};
    await this.options.api
      .sendMessage(message.chat.id, copy.inPrivate, { ...thread, reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } })
      .catch((error: unknown) => this.failed('feedback_answer_failed', error));
  }

  /** Whether a private message belongs to giving feedback; then it is dealt with here. */
  private async takes(message: Message, from: User): Promise<boolean> {
    const { id } = from;
    const text = message.text?.trim();
    const now = this.options.clock().getTime();
    const command = text === undefined ? null : COMMAND.exec(text);
    if (command !== null) {
      await this.begin(from, text!.slice(command[0].length).trim());
      return true;
    }
    const waiting = now - (this.asked.get(id) ?? -Infinity) < ASKED_MS;
    const draft = this.drafts.get(id);
    const naming = draft !== undefined && draft.menu === 'person' && now - draft.touched < ASKED_MS;
    if (text?.startsWith('/') === true) {
      this.asked.delete(id);
      if (naming) draft.menu = 'main';
      return false;
    }
    if (draft !== undefined && !naming && message.reply_to_message?.message_id === draft.messageId) {
      await this.say(id, copy.useButtons);
      return true;
    }
    if (!waiting && !naming) return false;
    if (text === undefined) await this.say(id, copy.textOnly);
    else if (waiting) await this.begin(from, text);
    else await this.named(draft!, text);
    return true;
  }

  private async begin(from: User, text: string): Promise<void> {
    if (text === '' || text.length > SENDER_TEXT_MAX) {
      this.asked.set(from.id, this.options.clock().getTime());
      await this.say(from.id, text === '' ? copy.ask : copy.tooLong(text.length));
      return;
    }
    this.asked.delete(from.id);
    try {
      const own = await this.options.register.findRegisterPersonByContact({ telegramId: from.id });
      await this.post(this.open(from, text, 'FEEDBACK', own?.country ?? 'Global'));
    } catch (error) {
      this.failed('feedback_card_failed', error);
      await this.say(from.id, copy.failed);
    }
  }

  /** The person wrote the name of somebody concerned. */
  private async named(draft: Draft, name: string): Promise<void> {
    if (name.length < NAME_MIN || name.length > 100) return this.say(draft.sender.telegramId, copy.shortName);
    draft.unclear.shift();
    try {
      await this.addPerson(draft, name, true);
      await this.post(draft);
    } catch (error) {
      this.failed('feedback_card_failed', error);
      await this.say(draft.sender.telegramId, copy.failed);
    }
  }

  private open(from: User, body: string, kind: CaseKind, country: CaseCountry): Draft {
    const sender = { telegramId: from.id, username: from.username ?? null, displayName: [from.first_name, from.last_name].filter(Boolean).join(' ') };
    const draft: Draft = {
      id: randomBytes(6).toString('base64url'),
      sender,
      messageId: null,
      body,
      kind,
      country,
      concerned: [],
      unclear: [],
      withoutPerson: false,
      globalOnly: false,
      anonymous: false,
      menu: 'main',
      shown: null,
      touched: 0,
      sending: false,
    };
    const before = this.drafts.get(from.id);
    if (before !== undefined) void this.remove(before);
    this.drafts.set(from.id, draft);
    return draft;
  }

  private async addPerson(draft: Draft, name: string, next = false): Promise<void> {
    // The register is for the people Rais serves. Anybody else gets one answer to every name, whether it is held or not.
    if (!(await this.options.served(draft.sender.telegramId))) return this.take(draft, asWritten(name.trim()));
    const matches = name.trim().length < NAME_MIN ? [] : (await peopleNamed(this.options.register, name.trim())).map(concerned);
    if (matches.length === 1) this.take(draft, matches[0]!);
    else if (next) draft.unclear.unshift({ name, matches });
    else draft.unclear.push({ name, matches });
  }

  private take(draft: Draft, person: Concerned): void {
    draft.concerned.push(person);
    draft.withoutPerson = false;
    draft.menu = 'main';
  }

  /** Posts the card anew below what was written since, in place of the one before. */
  private async post(draft: Draft): Promise<void> {
    const { text, keyboard, shown } = await this.render(draft);
    const before = draft.messageId;
    const { message_id: id } = await this.options.api.sendMessage(draft.sender.telegramId, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: keyboard });
    draft.messageId = id;
    draft.shown = shown;
    if (before !== null) await this.remove({ ...draft, messageId: before });
  }

  private async edit(draft: Draft, note?: string): Promise<void> {
    const { text, keyboard, shown } = await this.render(draft, note);
    await this.options.api
      .editMessageText(draft.sender.telegramId, draft.messageId!, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: keyboard })
      .catch((error: unknown) => {
        if (!/message is not modified/i.test(String((error as { description?: unknown }).description))) throw error;
      });
    draft.shown = shown;
  }

  private async render(draft: Draft, note?: string): Promise<{ text: string; keyboard: InlineKeyboard; shown: readonly number[] | null }> {
    draft.touched = this.options.clock().getTime();
    const unclear = draft.unclear[0];
    if (unclear !== undefined || (draft.kind === 'PERSON' && draft.concerned.length === 0 && !draft.withoutPerson && draft.menu === 'main')) draft.menu = 'person';
    const data = (action: string, value?: string | number): string => `fb:${draft.id}:${action}${value === undefined ? '' : `:${value}`}`;
    const { buttons } = copy;
    const keyboard = new InlineKeyboard();
    const persons = draft.concerned.length === 0 ? copy.nobody : draft.concerned.map(({ name }) => name).join(', ');
    const head = [`<b>${KIND_LABELS[draft.kind]}</b> · ${COUNTRY_LABELS[draft.country]}`, `Concerns: ${escapeHtml(persons)}`];
    const quoted = `<blockquote expandable>${escapeHtml(draft.body)}</blockquote>`;
    if (draft.menu === 'kind') {
      for (const kind of CASE_KINDS) keyboard.text(KIND_LABELS[kind], data('kind', kind)).row();
      return { text: [...head, quoted].join('\n'), keyboard: keyboard.text(buttons.back, data('main')), shown: null };
    }
    if (draft.menu === 'country') {
      for (const country of COUNTRIES) keyboard.text(COUNTRY_LABELS[country], data('country', country)).row();
      return { text: [...head, quoted].join('\n'), keyboard: keyboard.text(buttons.back, data('main')), shown: null };
    }
    if (draft.menu === 'person') {
      const question = unclear === undefined ? copy.askPerson : unclear.matches.length === 0 ? copy.notFound(unclear.name) : copy.which(unclear.name);
      unclear?.matches.forEach(({ name }, index) => keyboard.text(name, data('match', index)).row());
      if (unclear !== undefined) keyboard.text(buttons.asWritten, data('written')).row();
      keyboard.text(buttons.noPerson, data('noperson')).row().text(buttons.cancel, data('cancel'));
      return { text: [...head, quoted, escapeHtml(question)].join('\n'), keyboard, shown: null };
    }
    const routing = routeOf(factsOf(draft), await this.options.circles());
    const readers = routing.state === 'ok' ? routing.readers : [];
    const seen = routing.state === 'ok' ? `Seen by: ${escapeHtml(await this.readersFor(draft, routing))}` : copy.noReader;
    const box = (on: boolean): string => (on ? '✅' : '⬜️');
    keyboard.text(buttons.kind, data('kinds')).text(buttons.country, data('countries')).text(buttons.person, data('person')).row();
    keyboard.text(`${box(draft.anonymous)} ${buttons.anonymous}`, data('anonymous')).row();
    keyboard.text(`${box(draft.globalOnly)} ${buttons.globalOnly}`, data('global')).row();
    if (readers.length > 0) keyboard.text(buttons.send, data('send'));
    keyboard.text(buttons.cancel, data('cancel'));
    return { text: [...head, seen, quoted, ...(draft.anonymous ? [copy.chatKeeps] : []), ...(note === undefined ? [] : [note])].join('\n'), keyboard, shown: readers.length === 0 ? null : readers };
  }

  /** The names of the readers, or for a person Rais does not serve only the groups they are in. */
  private async readersFor({ sender, concerned: persons }: Draft, { route, readers }: Readers): Promise<string> {
    if (await this.options.served(sender.telegramId)) return (await this.options.names(readers)).join(', ');
    return route === 'confidential' && persons.length > 0 ? `${ROUTE_LABELS.confidential}, ${ROUTE_LABELS.star}` : ROUTE_LABELS[route];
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
        choose(draft, action, value, (person) => this.take(draft, person));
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
    const { api, cases, limit, logger, background, delivery } = this.options;
    const { telegramId } = draft.sender;
    if (draft.shown === null) {
      await this.edit(draft);
      return undefined;
    }
    draft.sending = true;
    let sent = false;
    let counted = false;
    try {
      counted = limit.take(telegramId);
      if (!counted) return copy.limit;
      const result = await cases.create(factsOf(draft), draft.anonymous ? null : draft.sender, draft.shown);
      if (result.state === 'readers_changed') {
        await this.edit(draft, copy.readersChanged);
        return copy.readersChanged;
      }
      if (result.state !== 'sent') {
        await this.edit(draft);
        return result.state === 'no_reader' ? copy.noReader : copy.failed;
      }
      sent = true;
      this.drafts.delete(telegramId);
      background(() => delivery.deliver(result.id));
      logger.info({ event: 'feedback_created', kind: draft.kind }, 'feedback case created');
      if (result.key === null) {
        await api.editMessageText(telegramId, draft.messageId!, copy.sent(result.reference)).catch((error: unknown) => this.failed('feedback_answer_failed', error));
        return undefined;
      }
      const { key } = result;
      const told = await api.sendMessage(telegramId, copy.sentAnonymously(key), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }).then(
        () => undefined,
        () => copy.keyAlert(key),
      );
      await this.remove(draft);
      return told;
    } finally {
      if (!sent) {
        draft.sending = false;
        if (counted) limit.giveBack(telegramId);
      }
    }
  }

  private async cancel(draft: Draft): Promise<void> {
    this.drafts.delete(draft.sender.telegramId);
    await this.options.api.editMessageText(draft.sender.telegramId, draft.messageId!, copy.cancelled);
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

  private keepWords(ctx: BotContext, message: Message, from: number): void {
    const now = this.options.clock().getTime();
    for (const [person, kept] of this.typed) if (now - kept.at(-1)!.at >= TYPED_MS) this.typed.delete(person);
    // The words of somebody else are nobody's feedback.
    if (message.text === undefined || message.forward_origin !== undefined || message.via_bot !== undefined) return;
    const kept = (this.typed.get(from) ?? []).filter(({ at }) => now - at < TYPED_MS);
    this.typed.set(from, [...kept, { ctx, id: message.message_id, text: message.text, at: now }].slice(-10));
  }

  private async say(chatId: number, text: string): Promise<void> {
    await this.options.api.sendMessage(chatId, text).catch((error: unknown) => this.failed('feedback_answer_failed', error));
  }

  private failed(event: string, error: unknown): void {
    this.options.logger.error({ event, code: codeOf(error) }, 'feedback step failed');
  }
}

function choose(draft: Draft, action: string | undefined, value: string | undefined, take: (person: Concerned) => void): void {
  const kind = CASE_KINDS.find((one) => one === value);
  const country = COUNTRIES.find((one) => one === value);
  const unclear = draft.unclear[0];
  if (action === 'anonymous') draft.anonymous = !draft.anonymous;
  else if (action === 'global') draft.globalOnly = !draft.globalOnly;
  else if (action === 'kinds') draft.menu = 'kind';
  else if (action === 'countries') draft.menu = 'country';
  else if (action === 'person') draft.menu = 'person';
  else if (action === 'noperson') Object.assign(draft, { concerned: [], unclear: [], withoutPerson: true, menu: 'main' });
  else if (unclear !== undefined && (action === 'written' || action === 'match')) {
    const person = action === 'written' ? asWritten(unclear.name) : unclear.matches[Number(value)];
    if (person === undefined) return;
    draft.unclear.shift();
    take(person);
  } else {
    if (action === 'kind' && kind !== undefined) draft.kind = kind;
    if (action === 'country' && country !== undefined) draft.country = country;
    draft.menu = 'main';
  }
}

const factsOf = ({ kind, country, body, globalOnly, concerned: persons }: Draft): NewCase => ({ kind, country, body, globalOnly, subjects: persons.flatMap(({ subjects }) => subjects) });

function isCommand(text: string | undefined, username: string): boolean {
  const command = COMMAND.exec(text ?? '');
  return command !== null && (command[1] === undefined || command[1].toLowerCase() === username.toLowerCase());
}

/** Whether a message answers or passes on the card of a case. */
function isAboutCard(message: Message, raisId: number): boolean {
  const { reply_to_message: replied, forward_origin: origin } = message;
  return (replied?.from?.id === raisId && isCaseCard(replied.text)) || (origin?.type === 'user' && origin.sender_user.id === raisId && isCaseCard(message.text));
}
