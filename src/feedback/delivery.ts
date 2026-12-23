import { GrammyError, type Api } from 'grammy';
import type { Logger } from '../logger';
import { escapeHtml } from '../text';
import { COUNTRY_LABELS, feedbackCopy, KIND_LABELS } from './copy';
import { codeOf } from './errorCode';
import { mayMean } from './people';
import type { Route, Subject } from './routes';
import type { CaseStore, ReaderCase } from './types';

export const FEEDBACK_TICK_MS = 60 * 1000;

export interface DeliveryOptions {
  api: Pick<Api, 'sendMessage'>;
  cases: Pick<CaseStore, 'casesToDeliver' | 'deliveriesOf' | 'claim' | 'unclaim' | 'delivered'>;
  names: (ids: readonly number[]) => Promise<string[]>;
  logger: Logger;
  /** Told that a case has no reader or that a card did not arrive, but never of a case about them; null when there is none. */
  operatorId: number | null;
}

async function cardOf(shown: ReaderCase, names: DeliveryOptions['names']): Promise<string> {
  const ids = shown.subjects.flatMap(({ telegramId }) => telegramId ?? []);
  // Whom a written name may mean only decides who reads the case; the card must not say that the sender meant them.
  const chosen = (await names(ids)).filter((name) => !shown.subjectNames.some((written) => mayMean(written, name)));
  const persons = [...chosen, ...shown.subjectNames.map(feedbackCopy.namedBySender)];
  if (persons.length === 0 && shown.subjects.length > 0) persons.push(feedbackCopy.unknownPerson);
  const sender = shown.sender === null ? feedbackCopy.anonymous : `${shown.sender.displayName}${shown.sender.username === null ? '' : ` (@${shown.sender.username})`}`;
  return [
    `<b>${KIND_LABELS[shown.kind]}</b> · ${COUNTRY_LABELS[shown.country]} · ${shown.reference}`,
    ...(persons.length === 0 ? [] : [`Concerns: ${escapeHtml(persons.join(', '))}`]),
    `From: ${escapeHtml(sender)}`,
    '',
    escapeHtml(shown.body),
  ].join('\n');
}

/** Brings the cards of cases to their readers. */
export class FeedbackDelivery {
  /** What was logged last of a case, so that a tick each minute does not repeat it. */
  private readonly told = new Map<string, string>();
  /** The cases of whose refused cards the operator was told. */
  private readonly unreachable = new Set<string>();

  constructor(private readonly options: DeliveryOptions) {}

  /** Never rejects. */
  async tick(): Promise<void> {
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

  /** Sends the cards a case owes. The readers are asked again before each one. Never rejects. */
  async deliver(caseId: string): Promise<void> {
    const { cases, logger } = this.options;
    const tried = new Set<string>();
    const count = { sent: 0, failed: 0, unreachable: 0, uncertain: 0 };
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
        const next = result.owed.find(({ copy }) => copy.messageId === null && !tried.has(copy.id));
        if (next === undefined) break;
        tried.add(next.copy.id);
        about = { kind: next.case.kind, route: next.case.route };
        reference = next.case.reference;
        aboutOperator = this.isAboutOperator(next.case.subjects);
        const text = await cardOf(next.case, this.options.names);
        if (await cases.claim(next.copy.id)) count[await this.send(next.copy, text, next.seq)] += 1;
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
    if (about !== null) this.once(caseId, JSON.stringify(count), () => logger.info({ event: 'feedback_delivered', ...about, ...count }, 'feedback cards sent'));
  }

  private async send({ id, chatId, threadId }: { id: string; chatId: number; threadId: number | null }, text: string, seq: number): Promise<'sent' | 'failed' | 'unreachable' | 'uncertain'> {
    let messageId: number;
    try {
      const message = await this.options.api.sendMessage(chatId, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(threadId === null ? {} : { message_thread_id: threadId }) });
      messageId = message.message_id;
    } catch (error) {
      // Only an answer of Telegram that refuses the message proves that it was not sent.
      if (!(error instanceof GrammyError) || error.error_code >= 500) return 'uncertain';
      try {
        await this.options.cases.unclaim(id);
      } catch (failure) {
        // Still claimed, so no tick sends it again.
        this.options.logger.error({ event: 'feedback_unclaim_failed', code: codeOf(failure) }, 'a refused feedback card stays claimed');
        return 'uncertain';
      }
      // Too many messages at once pass by themselves; every other refusal needs somebody to look.
      return error.error_code === 429 ? 'failed' : 'unreachable';
    }
    await this.options.cases.delivered(id, messageId, seq);
    return 'sent';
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
