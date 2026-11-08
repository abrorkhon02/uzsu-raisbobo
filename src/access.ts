import type { Api } from 'grammy';
import type { Clock } from './clock';
import { logError, type Logger } from './logger';
import type { People, Person } from './people';

/** How long one membership answer from Telegram is trusted. */
export const MEMBERSHIP_TTL_MS = 60 * 1000;

const MEMBER_STATUSES = new Set(['creator', 'administrator', 'member']);

interface CachedAnswer {
  member: boolean;
  until: number;
}

export interface AccessOptions {
  api: Api;
  people: People;
  groupChatId: number;
  clock: Clock;
  logger: Logger;
}

/**
 * Decides who may talk to the bot: a person listed in people.json who is a
 * member of the Superheroes group right now. Membership answers are cached
 * per user for a minute. A failed check denies and leaves nothing in the
 * cache, so the next message checks again.
 */
export class Access {
  private readonly cache = new Map<number, CachedAnswer>();

  constructor(private readonly options: AccessOptions) {}

  /** True when the Telegram user id is listed in people.json, whatever their membership. */
  isListed(userId: number): boolean {
    return this.options.people.byTelegramId(userId) !== undefined;
  }

  /** The person behind a Telegram user id when they are allowed, otherwise null. */
  async allowedPerson(userId: number): Promise<Person | null> {
    const person = this.options.people.byTelegramId(userId);
    if (!person) return null;
    return (await this.isGroupMember(userId)) ? person : null;
  }

  private async isGroupMember(userId: number): Promise<boolean> {
    const now = this.options.clock().getTime();
    const cached = this.cache.get(userId);
    if (cached && cached.until > now) return cached.member;
    let member: boolean;
    try {
      const answer = await this.options.api.getChatMember(this.options.groupChatId, userId);
      member =
        MEMBER_STATUSES.has(answer.status) ||
        (answer.status === 'restricted' && (answer as { is_member?: boolean }).is_member === true);
    } catch (error) {
      this.cache.delete(userId);
      logError(this.options.logger, error, 'membership_check_failed');
      return false;
    }
    this.cache.set(userId, { member, until: now + MEMBERSHIP_TTL_MS });
    return member;
  }
}
