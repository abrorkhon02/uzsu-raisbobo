import type { Api } from 'grammy';
import { berlinDate, type Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import type { Logger } from '../logger';
import { escapeHtml, HTML_OPTIONS } from '../text';
import { caseLines, feedbackCopy } from './copy';
import { codeOf, meaningOf } from './errorCode';
import { readerCard } from './readerCard';
import type { Route, Subject } from './routes';
import type { CaseStore, Copy, Delivery, ReaderCase, ReaderEvent } from './types';

export const FEEDBACK_TICK_MS = 60 * 1000;

export interface DeliveryOptions {
  api: Pick<Api, 'sendMessage' | 'editMessageText'>;
  cases: Pick<CaseStore, 'casesToDeliver' | 'deliveriesOf' | 'claim' | 'unclaim' | 'delivered' | 'noticeDelivered' | 'purge'>;
  names: (ids: readonly number[]) => Promise<string[]>;
  clock: Clock;
  logger: Logger;
  /** Told that a case has no reader or that a card did not arrive, but never of a case about them; null when there is none. */
  operatorId: number | null;
  /** Called after cards of a case were sent or edited. */
  onChange: () => void;
}

type Outcome = 'sent' | 'updated' | 'told' | 'gone' | 'failed' | 'unreachable' | 'uncertain';

/** Brings the cards of cases to their readers and keeps them up to date. */
export class FeedbackDelivery {
  /** What was logged last of a case, so that a tick each minute does not repeat it. */
  private readonly told = new Map<string, string>();
  /** The cases of whose refused cards the operator was told. */
  private readonly unreachable = new Set<string>();
  /** One case is worked on once at a time, whoever asks for it. */
  private readonly lock = new KeyedLock();
  /** The Berlin day on which old cases were last deleted. */
  private purgedOn: string | null = null;

  constructor(private readonly options: DeliveryOptions) {}

  /** Never rejects. */
  async tick(): Promise<void> {
    await this.purge();
    let ids: string[];
    try {
      ids = await this.options.cases.casesToDeliver();
    } catch (error) {
      this.options.logger.error({ event: 'feedback_tick_failed', code: codeOf(error) }, 'feedback tick failed');
      return;
    }
    for (const known of [this.told, this.unreachable]) for (const id of known.keys()) if (!ids.includes(id)) known.delete(id);
    for (const id of ids) await this.deliver(id);
  }

  /** Brings the cards of a case up to date: new cards, changed ones and notices. The readers are asked again before each step. Never rejects. */
  deliver(caseId: string): Promise<void> {
    return this.lock.run(caseId, () => this.bring(caseId));
  }

  private async bring(caseId: string): Promise<void> {
    const { cases, logger } = this.options;
    /** Copies that wait for the next tick. */
    const waiting = new Set<string>();
    const count: Record<Outcome, number> = { sent: 0, updated: 0, told: 0, gone: 0, failed: 0, unreachable: 0, uncertain: 0 };
    let about: { kind: string; route: Route } | null = null;
    let reference = '';
    let aboutOperator = false;
    try {
      for (;;) {
        const result = await cases.deliveriesOf(caseId);
        if (result.state === 'no_reader') {
          await this.noReader(caseId, result.subjects);
          break;
        }
        const next = result.owed.find(({ copy }) => !waiting.has(copy.id));
        if (next === undefined) break;
        about = { kind: next.case.kind, route: next.case.route };
        reference = next.case.reference;
        aboutOperator = this.isAboutOperator(next.case.subjects);
        const outcome = await this.step(next);
        if (outcome !== null) count[outcome] += 1;
        if (outcome === null || outcome === 'failed' || outcome === 'unreachable' || outcome === 'uncertain') waiting.add(next.copy.id);
      }
    } catch (error) {
      logger.error({ event: 'feedback_delivery_failed', code: codeOf(error) }, 'feedback delivery failed');
    }
    if (about !== null && !aboutOperator) {
      // Such a card is never sent again, so each one is told of here and only here.
      if (count.uncertain > 0) await this.tellOperator(feedbackCopy.uncertain(reference, about.route, count.uncertain));
      if (count.unreachable > 0 && !this.unreachable.has(caseId)) {
        this.unreachable.add(caseId);
        await this.tellOperator(feedbackCopy.unreachable(reference, about.route, count.unreachable));
      }
    }
    if (about === null) return;
    if (count.sent + count.updated + count.gone > 0) this.options.onChange();
    const log = (): void => logger.info({ event: 'feedback_delivered', ...about, ...count }, 'feedback cards sent');
    // Only what is tried again each minute would fill the log.
    if (count.sent + count.updated + count.told + count.gone > 0) {
      this.told.delete(caseId);
      log();
    } else this.once(caseId, JSON.stringify(count), log);
  }

  /** Does the first thing a card is owed; the notices come after the card shows what they tell. Null when somebody else has the card. */
  private async step(owed: Delivery): Promise<Outcome | null> {
    const { copy, seq, refresh, notices } = owed;
    if (copy.messageId === null) {
      const card = await this.cardOf(owed);
      return (await this.options.cases.claim(copy.id)) ? this.send(copy, card, seq) : null;
    }
    if (refresh) return this.update(copy, copy.messageId, await this.cardOf(owed), seq);
    const [notice] = notices;
    return notice === undefined ? null : this.tell(copy, copy.messageId, owed.case.reference, notice);
  }

  private async cardOf({ copy, case: shown, readers }: Delivery): Promise<Card> {
    const { names } = this.options;
    const others = copy.kind === 'PRIVATE' ? await names(readers.filter((reader) => reader !== copy.chatId)) : [];
    return readerCard(shown, { concerned: await concernedIn(shown, names), others });
  }

  private async send({ id, chatId, threadId }: Copy, card: Card, seq: number): Promise<'sent' | 'failed' | 'unreachable' | 'uncertain'> {
    let messageId: number;
    try {
      const message = await this.options.api.sendMessage(chatId, card.text, { ...HTML_OPTIONS, ...keyboardOf(card), ...(threadId === null ? {} : { message_thread_id: threadId }) });
      messageId = message.message_id;
    } catch (error) {
      // Only an answer of Telegram that refuses the message proves that it was not sent.
      const meaning = meaningOf(error);
      if (meaning === 'unknown') return 'uncertain';
      try {
        await this.options.cases.unclaim(id);
      } catch (failure) {
        // Still claimed, so no tick sends it again.
        this.options.logger.error({ event: 'feedback_unclaim_failed', code: codeOf(failure) }, 'a refused feedback card stays claimed');
        return 'uncertain';
      }
      // Too many messages at once pass by themselves; every other refusal needs somebody to look.
      return meaning === 'later' ? 'failed' : 'unreachable';
    }
    try {
      await this.options.cases.delivered(id, messageId, seq);
    } catch (failure) {
      // Still claimed without its message, so it is never brought up to date.
      this.options.logger.error({ event: 'feedback_card_unrecorded', code: codeOf(failure) }, 'a feedback card arrived but was not written down');
      return 'uncertain';
    }
    return 'sent';
  }

  private async update({ id, chatId }: Copy, messageId: number, card: Card, seq: number): Promise<'updated' | 'gone' | 'failed'> {
    let outcome: 'updated' | 'gone' = 'updated';
    try {
      await this.options.api.editMessageText(chatId, messageId, card.text, { ...HTML_OPTIONS, ...keyboardOf(card) });
    } catch (error) {
      const meaning = meaningOf(error);
      if (meaning === 'later' || meaning === 'unknown') return 'failed';
      // A card that was deleted or cannot be edited stays as it is.
      if (meaning === 'refused') outcome = 'gone';
    }
    await this.options.cases.delivered(id, messageId, seq);
    return outcome;
  }

  /** Tells the readers what the sender did. The card shows it as well, so a notice that may have arrived is not sent again. */
  private async tell({ chatId, threadId }: Copy, cardId: number, reference: string, { id, event }: { id: string; event: ReaderEvent }): Promise<'told' | 'gone' | 'failed'> {
    let outcome: 'told' | 'gone' = 'told';
    try {
      await this.options.api.sendMessage(chatId, noticeOf(reference, event), {
        ...HTML_OPTIONS,
        disable_notification: true,
        reply_parameters: { message_id: cardId, allow_sending_without_reply: true },
        ...(threadId === null ? {} : { message_thread_id: threadId }),
      });
    } catch (error) {
      const meaning = meaningOf(error);
      if (meaning === 'later') return 'failed';
      if (meaning === 'refused') outcome = 'gone';
    }
    await this.options.cases.noticeDelivered(id);
    return outcome;
  }

  /** Deletes the cases that were closed 12 months ago, once a day. */
  private async purge(): Promise<void> {
    const { cases, clock, logger } = this.options;
    const today = berlinDate(clock());
    if (this.purgedOn === today) return;
    try {
      const count = await cases.purge();
      this.purgedOn = today;
      if (count > 0) logger.info({ event: 'feedback_purged', count }, 'old feedback cases deleted');
    } catch (error) {
      logger.error({ event: 'feedback_purge_failed', code: codeOf(error) }, 'feedback purge failed');
    }
  }

  /** The person a case is about is not told of it, as the operator either. */
  private isAboutOperator(subjects: readonly Subject[]): boolean {
    return subjects.some(({ telegramId }) => telegramId !== null && telegramId === this.options.operatorId);
  }

  private async noReader(caseId: string, subjects: readonly Subject[]): Promise<void> {
    const { logger } = this.options;
    if (this.told.get(caseId) === 'no_reader') return;
    this.told.set(caseId, 'no_reader');
    logger.error({ event: 'feedback_no_reader' }, 'a feedback case has no reader');
    if (!this.isAboutOperator(subjects)) await this.tellOperator(feedbackCopy.operator);
  }

  private async tellOperator(text: string): Promise<void> {
    const { api, logger, operatorId } = this.options;
    if (operatorId !== null) await api.sendMessage(operatorId, text).catch((error: unknown) => logger.error({ event: 'feedback_operator_untold', code: codeOf(error) }, 'operator not told'));
  }

  private once(caseId: string, what: string, log: () => void): void {
    if (this.told.get(caseId) === what) return;
    this.told.set(caseId, what);
    log();
  }
}

type Card = ReturnType<typeof readerCard>;

const keyboardOf = ({ keyboard }: Card): { reply_markup?: NonNullable<Card['keyboard']> } => (keyboard === undefined ? {} : { reply_markup: keyboard });

const noticeOf = (reference: string, { kind, text }: ReaderEvent): string => (kind === 'WITHDRAWN' ? caseLines.withdrew(reference) : `${caseLines.added(reference)}\n\n${escapeHtml(text ?? '')}`);

/** The persons a case is about, by name. */
async function concernedIn({ subjects, subjectNames }: ReaderCase, names: DeliveryOptions['names']): Promise<string[]> {
  const ids = subjects.flatMap(({ telegramId }) => telegramId ?? []);
  // Whom a written name may mean only decides who reads the case; the card must not say that the sender meant them.
  const persons = subjectNames.length > 0 ? subjectNames.map(feedbackCopy.namedBySender) : [...new Set(await names(ids))];
  return persons.length === 0 && subjects.length > 0 ? [feedbackCopy.unknownPerson] : persons;
}
