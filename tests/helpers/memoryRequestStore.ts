import type { InviteLink } from '../../src/positions/invites';
import type { Claimant, PositionLink, PositionNotice, PositionRequest, PositionRequestStore } from '../../src/positions/requests';
import type { PositionStore } from '../../src/positions/types';
import { normalizeEmail } from '../../src/register/fields';

const typed = ({ email, username }: Claimant) => ({ email: normalizeEmail(email), username: username || null });

/** The requests and notices in memory, with the same rules as the database. */
export class MemoryPositionRequestStore implements PositionRequestStore {
  private readonly requests = new Map<string, PositionRequest>();
  private readonly sent = new Map<string, PositionNotice>();
  private readonly asked = new Set<number>();

  constructor(
    private readonly positions: PositionStore,
    private readonly hasForm: (telegramId: number) => boolean,
  ) {}

  find(claimId: string): Promise<PositionRequest | null> {
    return Promise.resolve(structuredClone(this.requests.get(claimId) ?? null));
  }

  async add(claimId: string, claimant: Claimant): Promise<boolean> {
    if ((await this.positions.find(claimId)) === null) throw new Error('position request check failed: no claim');
    if (this.requests.has(claimId)) return false;
    this.requests.set(claimId, { claimId, version: 1, ...typed(claimant), deciderUsername: null, remindedAt: null, ownerToldAt: null, link: null, linkNext: null, linkUntil: null });
    return true;
  }

  async revise(claimId: string, claimant: Claimant): Promise<number | null> {
    const row = this.requests.get(claimId);
    if (row === undefined || (await this.positions.find(claimId))?.state !== 'claimed') return null;
    Object.assign(row, typed(claimant), { version: row.version + 1 });
    return row.version;
  }

  noteDecider(claimId: string, username: string | null): Promise<void> {
    const row = this.requests.get(claimId);
    if (row) row.deciderUsername = username || null;
    return Promise.resolve();
  }

  async setLink(claimId: string, link: PositionLink, next: Date | null): Promise<boolean> {
    const decided = (await this.positions.find(claimId))?.state !== 'claimed';
    const row = this.requests.get(claimId);
    if (row === undefined || row.email === null || !decided) return false;
    if ((next !== null && link !== 'pending' && link !== 'none' && link !== 'waiting') || (next === null && (link === 'pending' || link === 'waiting'))) throw new Error('position request not written: position_requests_next_check');
    Object.assign(row, { link, linkNext: next }, next === null ? { email: null } : {});
    return true;
  }

  /** The request of a taken invite. */
  async taken(claimId: string, claimant: Claimant, link: InviteLink): Promise<void> {
    await this.add(claimId, claimant);
    Object.assign(this.requests.get(claimId)!, { link: link.link, linkNext: link.next, linkUntil: link.until });
  }

  startLink(claimId: string, now: Date): Promise<boolean> {
    const row = this.requests.get(claimId);
    if (row?.link !== 'waiting' || row.linkUntil === null || row.linkUntil <= now) return Promise.resolve(false);
    Object.assign(row, { link: 'pending', linkNext: now });
    return Promise.resolve(true);
  }

  claimReminder(claimId: string, now: Date): Promise<boolean> {
    return this.once(claimId, 'remindedAt', now);
  }

  claimOwnerTold(claimId: string, now: Date): Promise<boolean> {
    return this.once(claimId, 'ownerToldAt', now);
  }

  unsettled(): Promise<PositionRequest[]> {
    return Promise.resolve(structuredClone([...this.requests.values()].filter((row) => row.email !== null)));
  }

  claimNotice(claimId: string, recipient: number): Promise<boolean> {
    if (!this.requests.has(claimId)) return Promise.reject(new Error('position notice check failed: no request'));
    const key = `${claimId} ${recipient}`;
    if (this.sent.has(key)) return Promise.resolve(false);
    this.sent.set(key, { claimId, recipient, messageId: null, state: 'sending', drawn: null });
    return Promise.resolve(true);
  }

  noticeSent(claimId: string, recipient: number, messageId: number, version: number | null): Promise<void> {
    return this.notice(claimId, recipient, 'sending', { state: 'sent', messageId, drawn: version });
  }

  noticeFailed(claimId: string, recipient: number): Promise<void> {
    return this.notice(claimId, recipient, 'sending', { state: 'failed' });
  }

  drew(claimId: string, recipient: number, drawn: number | null): Promise<void> {
    return this.notice(claimId, recipient, 'sent', { drawn });
  }

  notices(claimId: string): Promise<PositionNotice[]> {
    const found = [...this.sent.values()].filter((row) => row.claimId === claimId).sort((a, b) => a.recipient - b.recipient);
    return Promise.resolve(structuredClone(found));
  }

  async staleNotices(): Promise<PositionNotice[]> {
    const stale: PositionNotice[] = [];
    for (const row of this.sent.values()) {
      const shows = (await this.positions.find(row.claimId))?.state === 'claimed' ? this.requests.get(row.claimId)?.version : 0;
      if (row.state === 'sent' && row.drawn !== shows) stale.push(structuredClone(row));
    }
    return stale.sort((a, b) => a.claimId.localeCompare(b.claimId) || a.recipient - b.recipient);
  }

  async claimPositionAsk(telegramId: number): Promise<boolean> {
    const placed = (await this.positions.of(telegramId)).length > 0;
    if (!this.hasForm(telegramId) || placed || this.asked.has(telegramId)) return false;
    this.asked.add(telegramId);
    return true;
  }

  private once(claimId: string, at: 'remindedAt' | 'ownerToldAt', now: Date): Promise<boolean> {
    const row = this.requests.get(claimId);
    if (row === undefined || row[at] !== null) return Promise.resolve(false);
    row[at] = now;
    return Promise.resolve(true);
  }

  private notice(claimId: string, recipient: number, from: PositionNotice['state'], change: Partial<PositionNotice>): Promise<void> {
    const row = this.sent.get(`${claimId} ${recipient}`);
    if (row?.state === from) Object.assign(row, change);
    return Promise.resolve();
  }
}
