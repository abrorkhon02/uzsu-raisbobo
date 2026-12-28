import { InlineKeyboard } from 'grammy';
import { TIER_RANK, type Access } from '../access';
import type { AnswerDelivery, DeliveryPlacement, OriginAudience, PrivateAudience } from '../bot/answerDelivery';
import type { GroupAnswers } from '../bot/answers';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { AnswerRank, Store } from '../store/types';
import { escapeHtml, safeFirstName } from '../text';
import {
  ADD_DETAILS_BUTTON,
  ADD_POSITION_BUTTON,
  ADD_POSITION_TEXT,
  COMPLETE_DETAILS_BUTTON,
  DETAILS_NOTES,
  OWN_DETAILS_BUTTON,
  OWN_DETAILS_TEXT,
  REQUIRED_GROUP,
  REQUIRED_PRIVATE,
  welcomeText,
} from './copy';

/**
 * What Rais still needs from a person. `required`: a newcomer, whom nothing is answered before the form. `missing`:
 * someone the register knew before the form went live, answered as usual although an email or a position is unknown.
 */
export type DetailsNeed = 'required' | 'missing' | 'none';

/** How long a question waits for the form. */
export const HELD_MS = 24 * 60 * 60 * 1000;
/** The most people with something held at once; the one who wrote longest ago is dropped for a new one. */
export const MAX_HELD = 500;
/** The most messages held for one person; the oldest stay and later ones are dropped. */
export const MAX_HELD_MESSAGES = 10;
/** The request for the form is not repeated to one person in one chat for this long. */
export const ASK_AGAIN_MS = 10 * 60 * 1000;
/** The most person and chat pairs remembered for ASK_AGAIN_MS, and for ONE_JOIN_MS. */
const MAX_ASKED = 1000;
/** One person gets the note about missing details once in this long, over all chats. */
export const NOTE_AGAIN_MS = 3 * 24 * 60 * 60 * 1000;
/** Joins of one chat are greeted together once no further one arrived for this long. */
export const WELCOME_QUIET_MS = 10 * 1000;
/** A join reported again within this time, as Telegram does in two update types, is the same join. */
const ONE_JOIN_MS = 10 * 60 * 1000;
/** The most names one greeting carries, so it stays inside one Telegram message. */
const MAX_GREETED = 50;

/** Where a message about the form goes. */
export type DetailsTarget = Pick<DetailsRequest, 'audience' | 'placement'>;

interface Joining {
  timer: NodeJS.Timeout;
  /** The first name of each person who joined, by Telegram id, in joining order. */
  names: Map<number, string>;
}

/** Whether the form can be opened at all: the public host and the Mini App short name are both set. */
export function formConfigured(pages: { origin: string; shortName?: string } | undefined): boolean {
  return Boolean(pages?.origin && pages.shortName);
}

/** The link that opens the form from a group. */
export function groupFormUrl(botUsername: string, shortName: string): string {
  return `https://t.me/${botUsername}/${shortName}?startapp=details`;
}

/** A request of an admitted person, before anything is spent on it. */
export interface DetailsRequest<T = never> {
  /** Where the request came from: the form is asked for there. */
  audience: PrivateAudience | OriginAudience;
  placement: DeliveryPlacement;
  /** What waits under one value is resumed together, once. */
  conversation: string;
  /** What the request holds and how many messages that is; absent for a command that runs once however often it was sent. */
  held?: { item: T; messages: number };
  /** Runs what waited, oldest first, with a fresh admission of its own; called at most once. */
  resume: (items: readonly T[]) => Promise<void>;
}

export interface DetailsDeps {
  store: Pick<Store, 'detailsStanding' | 'claimDetailsNote' | 'positionRequests'>;
  access: Pick<Access, 'group' | 'admitTurn'>;
  delivery: Pick<AnswerDelivery, 'deliver'>;
  clock: Clock;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
  answers: GroupAnswers;
  /** False switches the rule, the note, the greeting and the tools off; the pages stay. */
  enabled: boolean;
  /** The public host and the Mini App short name; the rule is off unless both are set, since nobody could open the form. */
  pages: { origin: string; shortName?: string } | undefined;
  botUsername: () => string | undefined;
  /** Nobody confirms a position of the owner, so they are not asked for one. */
  owner: number | undefined;
}

/** What waits for the form in one conversation. */
interface Waiting {
  resume: (items: readonly unknown[]) => Promise<void>;
  held: { at: number; item: unknown; messages: number }[];
}

/**
 * The details form's one rule and what follows from it: who has to fill in the form before an answer, the request for
 * it, and the messages that wait for it. Every path that answers a person asks here after its own admission. It never
 * grants or changes access. Held messages live in memory only and are gone after a restart.
 */
export class DetailsService {
  /** By Telegram id, then by conversation in the order each was first held. */
  private readonly held = new Map<number, Map<string, Waiting>>();
  /** When the form was last asked for, by "<chat id>:<telegram id>". */
  private readonly asked = new Map<string, number>();
  /** When a join was last taken for a greeting, by "<chat id>:<telegram id>". */
  private readonly joined = new Map<string, number>();
  private readonly joining = new Map<number, Joining>();
  private notes = 0;
  private on: boolean;

  constructor(private readonly deps: DetailsDeps) {
    this.on = deps.enabled && formConfigured(deps.pages);
    if (!this.on) deps.logger.info({ event: 'details_off' }, deps.enabled ? 'details form off: no pages origin or Mini App short name' : 'details form off: switched off');
  }

  /**
   * Starts the web server that serves the form; none when `start` is null. Without one that listens the rule is off, since
   * nobody could load the form.
   */
  async servedBy<T>(start: (() => Promise<T>) | null): Promise<T | null> {
    const web =
      start === null
        ? null
        : await start().catch((error: unknown) => {
            logError(this.deps.logger, error, 'http_listen_failed');
            return null;
          });
    if (web === null && this.on) {
      this.on = false;
      this.deps.logger.info({ event: 'details_off' }, 'details form off: the web server is not listening');
    }
    return web;
  }

  /** Whether the rule is on now: it also goes off when the web server turns out not to listen. */
  get active(): boolean {
    return this.on;
  }

  /** Rejects when the store fails, so a caller never answers on a guess. */
  async need(telegramId: number): Promise<DetailsNeed> {
    if (!this.on) return 'none';
    const { submitted, register } = await this.deps.store.detailsStanding(telegramId);
    if (submitted) return 'none';
    if (register === null || !register.beforeDetails) return 'required';
    return register.email && register.role ? 'none' : 'missing';
  }

  /** Whether the form still comes first, for a send that is answered where it was made. Once it does not, what was held is resumed. */
  async owes(telegramId: number): Promise<boolean> {
    if ((await this.need(telegramId)) === 'required') return true;
    this.submitted(telegramId);
    return false;
  }

  /**
   * Whether the request may go on now. While the form comes first it is held behind what already waits, the form is
   * asked for, and the caller stops. Once it no longer does, everything held is resumed, and a request whose
   * conversation has something waiting is resumed behind it.
   */
  async admit<T = never>(request: DetailsRequest<T>): Promise<boolean> {
    const { audience } = request;
    const telegramId = audience.kind === 'private' ? audience.userId : audience.askerId;
    if ((await this.need(telegramId)) !== 'required') {
      // Not kept, with the most messages already held, it goes on by itself.
      const behind = this.held.get(telegramId)?.has(request.conversation) === true && this.hold(telegramId, request);
      this.submitted(telegramId);
      return !behind;
    }
    const kept = this.hold(telegramId, request);
    // A form saved since the first read found nothing of this request to resume.
    if ((await this.need(telegramId)) !== 'required') {
      this.submitted(telegramId);
      return !kept;
    }
    await this.ask(request, telegramId);
    return false;
  }

  /**
   * The form no longer comes first: what the person wrote is taken, once, and each conversation resumed in the
   * background. Whether anything waited.
   */
  submitted(telegramId: number): boolean {
    this.evictExpired();
    const conversations = this.held.get(telegramId);
    if (conversations === undefined) return false;
    this.held.delete(telegramId);
    for (const { resume, held } of conversations.values()) {
      this.deps.logger.info({ event: 'details_resumed' }, 'held question resumed after the details form');
      this.deps.background(() => resume(itemsOf(held)));
    }
    return true;
  }

  /** Puts the request behind what waits of the person; false when they already hold the most messages. */
  private hold<T>(telegramId: number, { conversation, held, resume }: DetailsRequest<T>): boolean {
    this.evictExpired();
    const conversations = this.held.get(telegramId) ?? new Map<string, Waiting>();
    const waiting = held === undefined ? [] : (conversations.get(conversation)?.held ?? []);
    const messages = held?.messages ?? 1;
    let others = 0;
    for (const [key, entry] of conversations) {
      if (held === undefined && key === conversation) continue;
      for (const each of entry.held) others += each.messages;
    }
    // The first request is held whole, however many messages its burst has.
    if (others > 0 && others + messages > MAX_HELD_MESSAGES) return false;
    waiting.push({ at: this.now(), item: held?.item, messages });
    conversations.set(conversation, { resume: resume as Waiting['resume'], held: waiting });
    setNewest(this.held, telegramId, conversations, MAX_HELD);
    return true;
  }

  /**
   * After a delivered model answer: a person whose details are missing gets one separate note with the button, at most
   * once in NOTE_AGAIN_MS over all chats; a person who sent the form before it asked for a position gets one request for
   * it, ever. The claim is taken before the send. Never rejects.
   */
  async note({ audience, placement }: DetailsTarget): Promise<void> {
    if (!this.on) return;
    try {
      const telegramId = audience.kind === 'private' ? audience.userId : audience.askerId;
      const keyboard = this.formButton(audience.kind === 'private', COMPLETE_DETAILS_BUTTON);
      const now = this.now();
      if (keyboard === null) return;
      if (!(await this.deps.store.claimDetailsNote(telegramId, new Date(now), new Date(now - NOTE_AGAIN_MS)))) {
        if (!(await this.asksPosition(telegramId))) return;
        const state = await this.post({ audience, placement }, ADD_POSITION_TEXT, this.formButton(audience.kind === 'private', ADD_POSITION_BUTTON)!);
        this.deps.logger.info({ event: 'position_asked', state }, 'request for a position');
        return;
      }
      const html = DETAILS_NOTES[this.notes++ % DETAILS_NOTES.length]!;
      const state = await this.post({ audience, placement }, html, keyboard);
      this.deps.logger.info({ event: 'details_note', state }, 'note about missing details');
    } catch (error) {
      logError(this.deps.logger, error, 'details_note_failed');
    }
  }

  /** Whether to ask this person for a position now: true once, for one with a stored form and no position of any kind. */
  async asksPosition(telegramId: number): Promise<boolean> {
    return this.on && telegramId !== this.deps.owner && (await this.deps.store.positionRequests.claimPositionAsk(telegramId, new Date(this.now())));
  }

  /** Posts the button that opens the person's own details where they asked for it. */
  async open(target: DetailsTarget): Promise<'sent' | 'failed' | 'off'> {
    if (!this.on) return 'off';
    const keyboard = this.formButton(target.audience.kind === 'private', OWN_DETAILS_BUTTON);
    return keyboard !== null && (await this.post(target, OWN_DETAILS_TEXT, keyboard)) === 'complete' ? 'sent' : 'failed';
  }

  /** A person joined a group. Only team groups greet, after WELCOME_QUIET_MS without a further join. */
  join(chatId: number, telegramId: number, firstName: string): void {
    if (!this.on || this.deps.access.group(chatId)?.kind !== 'exec') return;
    const key = `${chatId}:${telegramId}`;
    const now = this.now();
    const last = this.joined.get(key);
    if (last !== undefined && now - last < ONE_JOIN_MS) return;
    setNewest(this.joined, key, now, MAX_ASKED);
    const waiting = this.joining.get(chatId);
    clearTimeout(waiting?.timer);
    const names = waiting?.names ?? new Map<number, string>();
    names.set(telegramId, firstName);
    this.joining.set(chatId, { names, timer: setTimeout(() => this.greet(chatId), WELCOME_QUIET_MS) });
  }

  /** A person left a group: they are not greeted, and a later join is a new one. */
  leave(chatId: number, telegramId: number): void {
    const key = `${chatId}:${telegramId}`;
    this.joined.delete(key);
    this.asked.delete(key);
    this.joining.get(chatId)?.names.delete(telegramId);
  }

  /** Greets whoever still waits at once, as at shutdown. */
  flushWelcomes(): void {
    for (const chatId of [...this.joining.keys()]) this.greet(chatId);
  }

  /** Drops the messages held too long and the request times no longer needed; returns how many held requests. The app's sweep calls it. */
  evictExpired(): number {
    const now = this.now();
    for (const [key, at] of this.asked) if (now - at >= ASK_AGAIN_MS) this.asked.delete(key);
    for (const [key, at] of this.joined) if (now - at >= ONE_JOIN_MS) this.joined.delete(key);
    let evicted = 0;
    for (const [telegramId, conversations] of this.held) {
      for (const [conversation, waiting] of conversations) {
        const fresh = waiting.held.filter(({ at }) => now - at < HELD_MS);
        evicted += waiting.held.length - fresh.length;
        waiting.held = fresh;
        if (fresh.length === 0) conversations.delete(conversation);
      }
      if (conversations.size === 0) this.held.delete(telegramId);
    }
    return evicted;
  }

  /** Asks for the form where the request came from. A message that did not go out does not count as asked. */
  private async ask({ audience, placement }: DetailsTarget, telegramId: number): Promise<void> {
    const isPrivate = audience.kind === 'private';
    const chatId = isPrivate ? audience.userId : audience.chatId;
    const key = `${chatId}:${telegramId}`;
    const now = this.now();
    if (this.askedLately(key)) return this.logRequired('quiet');
    const keyboard = this.formButton(isPrivate, ADD_DETAILS_BUTTON);
    if (keyboard === null) return this.logRequired('unsent');
    // Marked before the send, so two questions at once in one chat ask once.
    setNewest(this.asked, key, now, MAX_ASKED);
    const state = await this.post({ audience, placement }, isPrivate ? REQUIRED_PRIVATE : REQUIRED_GROUP, keyboard);
    if (state !== 'complete') this.asked.delete(key);
    this.logRequired(state === 'complete' ? 'asked' : 'unsent');
  }

  /** One message with one button, through the delivery authority; a group message is remembered as the bot's own. */
  private async post({ audience, placement }: DetailsTarget, html: string, keyboard: InlineKeyboard): Promise<string> {
    const result = await this.deps.delivery.deliver({ audience, payload: { kind: 'html', html, keyboard: () => keyboard }, placement });
    if (audience.kind !== 'private') for (const { messageId } of result.acknowledged) this.deps.answers.add(audience.chatId, messageId);
    return result.state;
  }

  /** Takes the chat's joiners and greets, in the background, those who still have something to tell. */
  private greet(chatId: number): void {
    const waiting = this.joining.get(chatId);
    if (waiting === undefined) return;
    clearTimeout(waiting.timer);
    this.joining.delete(chatId);
    this.deps.background(() => this.welcome(chatId, waiting.names));
  }

  private async welcome(chatId: number, joiners: ReadonlyMap<number, string>): Promise<void> {
    const greeted: { telegramId: number; rank: AnswerRank; name: string }[] = [];
    for (const [telegramId, firstName] of joiners) {
      try {
        if (this.askedLately(`${chatId}:${telegramId}`)) continue;
        const tier = await this.deps.access.admitTurn(telegramId, chatId);
        if (tier.kind === 'none' || (await this.need(telegramId)) === 'none') continue;
        greeted.push({ telegramId, rank: tier.kind, name: escapeHtml(safeFirstName(firstName)) });
      } catch (error) {
        logError(this.deps.logger, error, 'details_welcome_failed');
      }
    }
    const keyboard = this.formButton(false, ADD_DETAILS_BUTTON);
    if (greeted.length === 0 || keyboard === null) return;
    // The delivery checks one person's standing per attempt: the lowest rank among them asks the least of the chat.
    const lowest = greeted.reduce((a, b) => (TIER_RANK[b.rank] < TIER_RANK[a.rank] ? b : a));
    const audience: OriginAudience = { kind: 'origin', askerId: lowest.telegramId, chatId, rank: lowest.rank };
    const named = greeted.slice(0, MAX_GREETED);
    const html = welcomeText(named.map(({ name }) => name));
    // Marked before the send, as a request for the form is, so a question meanwhile does not ask a second time.
    const keys = named.map(({ telegramId }) => `${chatId}:${telegramId}`);
    for (const key of keys) setNewest(this.asked, key, this.now(), MAX_ASKED);
    const state = await this.post({ audience, placement: {} }, html, keyboard);
    if (state !== 'complete') for (const key of keys) this.asked.delete(key);
    this.deps.logger.info({ event: 'details_welcome', state, count: greeted.length }, 'newcomers greeted');
  }

  private askedLately(key: string): boolean {
    const last = this.asked.get(key);
    return last !== undefined && this.now() - last < ASK_AGAIN_MS;
  }

  /** The button that opens the form: a Mini App button in a private chat, a link that opens the Mini App in a group. */
  private formButton(isPrivate: boolean, label: string): InlineKeyboard | null {
    const { pages } = this.deps;
    if (isPrivate) return new InlineKeyboard().webApp(label, `https://${pages!.origin}/app/details`);
    const username = this.deps.botUsername();
    return username === undefined ? null : new InlineKeyboard().url(label, groupFormUrl(username, pages!.shortName!));
  }

  private logRequired(state: 'asked' | 'quiet' | 'unsent'): void {
    this.deps.logger.info({ event: 'details_required', state }, 'the details form comes first');
  }

  private now(): number {
    return this.deps.clock().getTime();
  }
}

/** The held items, oldest first; a command that runs once holds none. */
function itemsOf(held: Waiting['held']): unknown[] {
  return held.flatMap(({ item }) => (item === undefined ? [] : [item]));
}

/** Sets an entry as the map's newest and drops the oldest over `max`. */
function setNewest<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= max) return;
    map.delete(oldest);
  }
}
