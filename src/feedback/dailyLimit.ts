import { createHmac, randomBytes } from 'node:crypto';
import { berlinDate, type Clock } from '../clock';
import { CASES_PER_DAY } from './types';

/**
 * Counts what a person did today without knowing who: the counters hang on an HMAC of the Telegram id under a key that
 * lives in memory and is made new each Berlin day. Nothing is stored, so a restart starts at zero.
 */
export class DailyLimit {
  private day = '';
  private key = randomBytes(32);
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly clock: Clock,
    private readonly limit = CASES_PER_DAY,
  ) {}

  /** Counts one; false when the person has had all of today's. */
  take(telegramId: number): boolean {
    const person = this.person(telegramId);
    const used = this.counts.get(person) ?? 0;
    if (used >= this.limit) return false;
    this.counts.set(person, used + 1);
    return true;
  }

  /** Gives one back: what it was taken for did not happen. */
  giveBack(telegramId: number): void {
    const person = this.person(telegramId);
    const used = this.counts.get(person);
    if (used !== undefined) this.counts.set(person, Math.max(0, used - 1));
  }

  private person(telegramId: number): string {
    const today = berlinDate(this.clock());
    if (today !== this.day) {
      this.day = today;
      this.key = randomBytes(32);
      this.counts.clear();
    }
    return createHmac('sha256', this.key).update(String(telegramId)).digest('hex');
  }
}
