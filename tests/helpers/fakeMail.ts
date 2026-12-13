import type { Mailbox } from '../../src/mail/config';
import type {
  MailBodies,
  MailClient,
  MailListResult,
  MailSearchHit,
  MailSince,
  MailText,
  MailUnread,
} from '../../src/mail/types';

// Read-only stand-in for one mailbox. Every operation is scripted, every
// call is kept, and nothing ever leaves the process.

export interface FakeMailOptions {
  listSince?: (since: MailSince, limit: number) => Promise<MailListResult>;
  search?: (query: string, sinceDays: number, limit: number) => Promise<MailSearchHit[]>;
  fetchText?: (uid: number) => Promise<MailText | null>;
  fetchTexts?: (uids: readonly number[], uidValidity: bigint, failedUids?: Readonly<Record<string, number>>) => Promise<MailBodies>;
  unreadSummary?: (sinceDays: number, waitingHours: number) => Promise<MailUnread>;
  verify?: () => Promise<void>;
}

export class FakeMailClient implements MailClient {
  readonly listSinceCalls: MailSince[] = [];
  readonly searches: { query: string; sinceDays: number; limit: number }[] = [];
  readonly fetchCalls: number[] = [];
  readonly fetchTextsCalls: number[][] = [];
  readonly fetchTextsValidities: bigint[] = [];
  readonly unreadCalls: { sinceDays: number; waitingHours: number }[] = [];
  verifyCalls = 0;

  constructor(private readonly options: FakeMailOptions = {}) {}

  listSince(since: MailSince, limit: number): Promise<MailListResult> {
    this.listSinceCalls.push(since);
    return this.options.listSince?.(since, limit) ?? Promise.resolve({ uidValidity: 1n, lastUid: 0n, messages: [] });
  }

  search(query: string, sinceDays: number, limit: number): Promise<MailSearchHit[]> {
    this.searches.push({ query, sinceDays, limit });
    return this.options.search?.(query, sinceDays, limit) ?? Promise.resolve([]);
  }

  fetchText(uid: number): Promise<MailText | null> {
    this.fetchCalls.push(uid);
    return this.options.fetchText?.(uid) ?? Promise.resolve(null);
  }

  async fetchTexts(uids: readonly number[], uidValidity: bigint, failedUids: Readonly<Record<string, number>> = {}): Promise<MailBodies> {
    this.fetchTextsCalls.push([...uids]);
    this.fetchTextsValidities.push(uidValidity);
    if (this.options.fetchTexts) return this.options.fetchTexts(uids, uidValidity, failedUids);
    // Without a batch script, answer per uid from the single-message script.
    const entries = await Promise.all(uids.map(async (uid) => [uid, (await this.fetchText(uid)) ?? ('unreadable' as const)] as const));
    return new Map(entries);
  }

  unreadSummary(sinceDays: number, waitingHours: number): Promise<MailUnread> {
    this.unreadCalls.push({ sinceDays, waitingHours });
    return this.options.unreadSummary?.(sinceDays, waitingHours) ?? Promise.resolve({ unread: 0, waiting: 0 });
  }

  verify(): Promise<void> {
    this.verifyCalls += 1;
    return this.options.verify?.() ?? Promise.resolve();
  }
}

/** A validated-shaped mailbox literal; tests that need the parser use parseMailboxes. */
export function aMailbox(overrides: Partial<Mailbox> & { label: string }): Mailbox {
  return {
    address: `${overrides.label.toLowerCase()}@studentsunion.uz`,
    imap: { host: 'mail.example.org', port: 993, user: `${overrides.label.toLowerCase()}@studentsunion.uz`, passwordEnv: `MAIL_PASSWORD_${overrides.label}` },
    readers: [],
    confidential: false,
    ...overrides,
  };
}
