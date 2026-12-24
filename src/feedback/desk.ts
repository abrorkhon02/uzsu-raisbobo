import type { Logger } from '../logger';
import type { RegisterPerson, Store } from '../store/types';
import { feedbackCopy, ROUTE_LABELS } from './copy';
import type { DailyLimit } from './dailyLimit';
import type { FeedbackDelivery } from './delivery';
import { codeOf } from './errorCode';
import { candidateHashes, keysIn, placesIn, type Place } from './keys';
import { asWritten, concerned, NAME_MIN, peopleNamed, type Concerned, type Leaders } from './people';
import { routeOf, type CaseCountry, type CaseFacts, type Circles, type Readers, type Routing } from './routes';
import type { CaseStore, CaseSummary, CreateResult, NewCase, Sender, SenderProof, SenderResult } from './types';

export interface FeedbackDeskOptions {
  cases: Pick<CaseStore, 'create' | 'ofSender' | 'casesOf' | 'addDetails' | 'withdraw' | 'storedKeys'>;
  circles: () => Promise<Circles>;
  register: Pick<Store, 'findRegisterPeople' | 'matchRegisterPeople' | 'findRegisterPersonByContact' | 'getRegisterPerson'>;
  names: (ids: readonly number[]) => Promise<string[]>;
  leaders: () => Promise<Leaders>;
  /** Whether Rais serves this person right now; false when that could not be checked. */
  served: (userId: number) => Promise<boolean>;
  limit: DailyLimit;
  delivery: Pick<FeedbackDelivery, 'deliver'>;
  logger: Logger;
  background: (work: () => Promise<void>) => void;
}

/** Whether every entry of a reader list names a person: a role, or the line for one without a known name, does not. */
export function namesPeople(readers: readonly string[]): boolean {
  const others: readonly string[] = [...Object.values(ROUTE_LABELS), feedbackCopy.unnamedReader];
  return readers.every((reader) => !others.includes(reader));
}

/** The rules of giving feedback and of keeping one's own cases that hold in the private chat and in the Mini App alike. */
export class FeedbackDesk {
  constructor(private readonly options: FeedbackDeskOptions) {}

  /** The country a new case starts with. */
  async countryOf(person: number): Promise<CaseCountry> {
    return (await this.options.register.findRegisterPersonByContact({ telegramId: person }))?.country ?? 'Global';
  }

  /**
   * The register entries a name may mean. The register is for the people Rais serves: null for anybody else, who gets one
   * answer to every name, whether it is held or not.
   */
  async matches(asker: number, name: string): Promise<RegisterPerson[] | null> {
    if (!(await this.options.served(asker))) return null;
    const letters = name.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    return letters < NAME_MIN ? [] : peopleNamed(this.options.register, name.trim());
  }

  /** These register entries as persons a case is about. */
  async concerned(people: readonly RegisterPerson[]): Promise<Concerned[]> {
    const leaders = await this.options.leaders();
    return people.map((person) => concerned(person, leaders));
  }

  /** The register entry with this id as a person a case is about; null when there is none. */
  async registered(id: string): Promise<Concerned | null> {
    const person = await this.options.register.getRegisterPerson(id);
    return person === null ? null : (await this.concerned([person]))[0]!;
  }

  async written(name: string): Promise<Concerned> {
    return asWritten(name, await this.options.leaders());
  }

  async routing(facts: CaseFacts): Promise<Routing> {
    return routeOf(facts, await this.options.circles());
  }

  /** The names of the readers, or for a person Rais does not serve only the groups they are in. */
  async readerNames(asker: number, { subjects }: CaseFacts, { route, readers }: Readers): Promise<string[]> {
    if (await this.options.served(asker)) return this.options.names(readers);
    return route === 'confidential' && subjects.length > 0 ? [ROUTE_LABELS.confidential, ROUTE_LABELS.star] : [ROUTE_LABELS[route]];
  }

  /** Those of these digests that are the access key of a case. A look that fails counts each of them as one, so that no text that may hold a key is kept. */
  async storedKeys(hashes: readonly string[]): Promise<readonly string[]> {
    return (await this.lookedUp(hashes)) ?? hashes;
  }

  /** Where the access keys of a text stand; null when the look failed, so that it may hold one anywhere. */
  async placesOf(text: string): Promise<Place[] | null> {
    const stored = await this.lookedUp(candidateHashes([text]));
    return stored === null ? null : placesIn(text, new Set(stored));
  }

  private async lookedUp(hashes: readonly string[]): Promise<readonly string[] | null> {
    if (hashes.length === 0) return [];
    try {
      return await this.options.cases.storedKeys(hashes);
    } catch (error) {
      this.options.logger.error({ event: 'feedback_lookup_failed', code: codeOf(error) }, 'feedback step failed');
      return null;
    }
  }

  /** The access keys these texts hold. */
  async keysOf(texts: readonly string[]): Promise<string[]> {
    const stored = new Set(await this.storedKeys(candidateHashes(texts)));
    return texts.flatMap((text) => keysIn(text, stored));
  }

  async holdsKey(texts: readonly string[]): Promise<boolean> {
    return (await this.keysOf(texts)).length > 0;
  }

  /** Stores a case and sends it to its readers. One that is not stored does not count for the limit of the day. */
  async submit(facts: NewCase, sender: Sender, anonymous: boolean, shown: readonly number[]): Promise<CreateResult | { state: 'limit' }> {
    const { cases, limit, delivery, logger, background } = this.options;
    if (!limit.take(sender.telegramId)) return { state: 'limit' };
    let sent = false;
    try {
      const result = await cases.create(facts, anonymous ? null : sender, shown);
      if (result.state !== 'sent') return result;
      sent = true;
      background(() => delivery.deliver(result.id));
      logger.info({ event: 'feedback_created', kind: facts.kind }, 'feedback case created');
      return result;
    } finally {
      if (!sent) limit.giveBack(sender.telegramId);
    }
  }

  ofSender(proof: SenderProof): Promise<SenderResult> {
    return this.options.cases.ofSender(proof);
  }

  casesOf(person: number): Promise<CaseSummary[]> {
    return this.options.cases.casesOf(person);
  }

  addDetails(proof: SenderProof, text: string): ReturnType<CaseStore['addDetails']> {
    return this.changed(this.options.cases.addDetails(proof, text));
  }

  withdraw(proof: SenderProof): ReturnType<CaseStore['withdraw']> {
    return this.changed(this.options.cases.withdraw(proof));
  }

  /** Brings the cards of the readers up to date once the case has changed. */
  private async changed<Refusal extends string>(change: Promise<SenderResult<Refusal>>): Promise<SenderResult<Refusal>> {
    const result = await change;
    if (result.state === 'done') {
      const { id } = (result as Extract<SenderResult, { state: 'done' }>).case;
      this.options.background(() => this.options.delivery.deliver(id));
    }
    return result;
  }
}
