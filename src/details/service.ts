import { InlineKeyboard } from 'grammy';
import type { AnswerDelivery, DeliveryPlacement, OriginAudience, PrivateAudience } from '../bot/answerDelivery';
import type { GroupAnswers } from '../bot/answers';
import type { Clock } from '../clock';
import type { Logger } from '../logger';
import type { Store } from '../store/types';
import { ADD_DETAILS_BUTTON, REQUIRED_GROUP, REQUIRED_PRIVATE } from './copy';

/**
 * What Rais still needs from a person. `required`: a newcomer, whom nothing is answered before the form. `missing`:
 * someone the register knew before the form went live, answered as usual although an email or a position is unknown.
 */
export type DetailsNeed = 'required' | 'missing' | 'none';

/** How long a question waits for the form. */
export const HELD_MS = 24 * 60 * 60 * 1000;
/** The most questions held at once, one per person; the oldest is dropped for a new one. */
export const MAX_HELD = 500;
/** The request for the form is not repeated to one person in one chat for this long. */
export const ASK_AGAIN_MS = 10 * 60 * 1000;
/** The most person and chat pairs remembered for ASK_AGAIN_MS. */
const MAX_ASKED = 1000;

/** A request of an admitted person, before anything is spent on it. */
export interface DetailsRequest {
  /** Where the request came from: the form is asked for there. */
  audience: PrivateAudience | OriginAudience;
  placement: DeliveryPlacement;
  /** Runs the request again with a fresh admission of its own; called at most once. */
  resume: () => Promise<void>;
}

export interface DetailsDeps {
  store: Pick<Store, 'detailsStanding'>;
  delivery: Pick<AnswerDelivery, 'deliver'>;
  clock: Clock;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
  answers: GroupAnswers;
  /** The public host and the Mini App short name; the rule is off unless both are set, since nobody could open the form. */
  pages: { origin: string; shortName?: string } | undefined;
  botUsername: () => string | undefined;
}

interface Held {
  at: number;
  resume: () => Promise<void>;
}

/**
 * The details form's one rule and what follows from it: who has to fill in the form before an answer, the request for
 * it, and the question that waits for it. Every path that answers a person asks here after its own admission. It never
 * grants or changes access. Held questions live in memory only and are gone after a restart.
 */
export class DetailsService {
  private readonly held = new Map<number, Held>();
  /** When the form was last asked for, by "<chat id>:<telegram id>". */
  private readonly asked = new Map<string, number>();
  readonly on: boolean;

  constructor(private readonly deps: DetailsDeps) {
    this.on = Boolean(deps.pages?.origin && deps.pages.shortName);
    if (!this.on) deps.logger.info({ event: 'details_off' }, 'details form off: no pages origin or Mini App short name');
  }

  /** Rejects when the store fails, so a caller never answers on a guess. */
  async need(telegramId: number): Promise<DetailsNeed> {
    if (!this.on) return 'none';
    const { submitted, register } = await this.deps.store.detailsStanding(telegramId);
    if (submitted) return 'none';
    if (register === null || !register.beforeDetails) return 'required';
    return register.email && register.role ? 'none' : 'missing';
  }

  /**
   * Whether the request may go on now. When the form comes first it is held, in place of the person's earlier one, the
   * form is asked for, and the caller stops.
   */
  async admit(request: DetailsRequest): Promise<boolean> {
    const { audience } = request;
    const telegramId = audience.kind === 'private' ? audience.userId : audience.askerId;
    if ((await this.need(telegramId)) !== 'required') return true;
    const held: Held = { at: this.now(), resume: request.resume };
    setNewest(this.held, telegramId, held, MAX_HELD);
    // A form saved since the first read found nothing to resume: the request goes on here unless `submitted` took it meanwhile.
    if ((await this.need(telegramId)) !== 'required') return this.held.get(telegramId) === held && this.held.delete(telegramId);
    await this.ask(request, telegramId);
    return false;
  }

  /** The person's form was saved: their held question is taken, once, and resumed in the background. Whether there was one. */
  submitted(telegramId: number): boolean {
    this.evictExpired();
    const held = this.held.get(telegramId);
    if (held === undefined) return false;
    this.held.delete(telegramId);
    this.deps.logger.info({ event: 'details_resumed' }, 'held question resumed after the details form');
    this.deps.background(held.resume);
    return true;
  }

  /** Drops the questions held too long and the request times no longer needed; returns how many questions. The app's sweep calls it. */
  evictExpired(): number {
    const now = this.now();
    for (const [key, at] of this.asked) if (now - at >= ASK_AGAIN_MS) this.asked.delete(key);
    let evicted = 0;
    for (const [telegramId, { at }] of this.held) {
      if (now - at < HELD_MS) continue;
      this.held.delete(telegramId);
      evicted += 1;
    }
    return evicted;
  }

  /** Asks for the form where the request came from. A message that did not go out does not count as asked. */
  private async ask({ audience, placement }: DetailsRequest, telegramId: number): Promise<void> {
    const isPrivate = audience.kind === 'private';
    const chatId = isPrivate ? audience.userId : audience.chatId;
    const key = `${chatId}:${telegramId}`;
    const last = this.asked.get(key);
    const now = this.now();
    if (last !== undefined && now - last < ASK_AGAIN_MS) return this.logRequired('quiet');
    const keyboard = this.formButton(isPrivate);
    if (keyboard === null) return this.logRequired('unsent');
    // Marked before the send, so two questions at once in one chat ask once.
    setNewest(this.asked, key, now, MAX_ASKED);
    const result = await this.deps.delivery.deliver({
      audience,
      payload: { kind: 'html', html: isPrivate ? REQUIRED_PRIVATE : REQUIRED_GROUP, keyboard: () => keyboard },
      placement,
    });
    if (result.state !== 'complete') this.asked.delete(key);
    if (!isPrivate) for (const { messageId } of result.acknowledged) this.deps.answers.add(chatId, messageId);
    this.logRequired(result.state === 'complete' ? 'asked' : 'unsent');
  }

  /** The button that opens the form: a Mini App button in a private chat, a link that opens the Mini App in a group. */
  private formButton(isPrivate: boolean): InlineKeyboard | null {
    const { pages } = this.deps;
    if (isPrivate) return new InlineKeyboard().webApp(ADD_DETAILS_BUTTON, `https://${pages!.origin}/app/details`);
    const username = this.deps.botUsername();
    return username === undefined ? null : new InlineKeyboard().url(ADD_DETAILS_BUTTON, `https://t.me/${username}/${pages!.shortName}?startapp=details`);
  }

  private logRequired(state: 'asked' | 'quiet' | 'unsent'): void {
    this.deps.logger.info({ event: 'details_required', state }, 'the details form comes first');
  }

  private now(): number {
    return this.deps.clock().getTime();
  }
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
