import { randomBytes } from 'node:crypto';
import type { AnswerTier } from './answer';

export const DETAILS_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_DETAILS_ENTRIES = 500;

export interface DetailsEntry {
  chatId: number;
  threadId?: number;
  /** The summary message; 0 until it is sent. */
  summaryMessageId: number;
  askerId: number;
  tier: AnswerTier;
  /** What created the entry; only a brief sent by `sendBrief` may use the legacy brief-recipient exception. */
  origin: 'answer' | 'brief';
  /** The details as Telegram HTML, one string per message. */
  parts: string[];
  at: number;
  /** Every Notion page the knowledge tools returned for a member answer; rechecked as member-visible at every Details press. */
  pageIds?: string[];
  /** The message each More button (by the part it opens) was sent on. */
  moreMessages: Map<number, number>;
  /** Plain-text chunks already sent per part, so a retry resumes at the first unsent one. */
  plainSent: Map<number, number>;
  /** The parts already sent, so a double press sends nothing twice. */
  sent: Set<number>;
}

/** Callback data of the buttons: `dt:<id>` opens the details, `dm:<id>:<n>` sends part n. */
export const detailsData = (id: string): string => `dt:${id}`;
export const moreData = (id: string, part: number): string => `dm:${id}:${part}`;

export function parseDetailsData(data: string): { id: string; part: number } | null {
  const match = /^(?:dt:([\w-]{4,32})|dm:([\w-]{4,32}):(\d{1,3}))$/.exec(data);
  if (!match) return null;
  return match[1] !== undefined ? { id: match[1], part: 0 } : { id: match[2]!, part: Number(match[3]) };
}

/**
 * Details of answers, in memory only: a restart or 24 hours forget them, and
 * the oldest are dropped past 500 entries.
 */
export class DetailsStore {
  private readonly byId = new Map<string, DetailsEntry>();

  add(entry: Omit<DetailsEntry, 'at' | 'sent' | 'summaryMessageId' | 'moreMessages' | 'plainSent'>, now: number): string {
    const id = randomBytes(6).toString('base64url');
    this.byId.set(id, { ...entry, summaryMessageId: 0, at: now, sent: new Set(), moreMessages: new Map(), plainSent: new Map() });
    while (this.byId.size > MAX_DETAILS_ENTRIES) this.byId.delete(this.byId.keys().next().value as string);
    return id;
  }

  get(id: string, now: number): DetailsEntry | undefined {
    const entry = this.byId.get(id);
    if (!entry) return undefined;
    if (now - entry.at > DETAILS_TTL_MS) {
      this.byId.delete(id);
      return undefined;
    }
    return entry;
  }

  remove(id: string): void {
    this.byId.delete(id);
  }

  /** Drops every expired entry; returns how many. */
  evictExpired(now: number): number {
    let evicted = 0;
    for (const [id, entry] of this.byId) {
      if (now - entry.at > DETAILS_TTL_MS) {
        this.byId.delete(id);
        evicted += 1;
      }
    }
    return evicted;
  }

  entries(): IterableIterator<[string, DetailsEntry]> {
    return this.byId.entries();
  }

  get size(): number {
    return this.byId.size;
  }
}
