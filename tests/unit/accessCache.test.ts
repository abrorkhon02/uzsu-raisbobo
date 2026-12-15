import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access, MEMBERSHIP_TTL_MS } from '../../src/access';
import { fallbackRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { parsePeople } from '../../src/people';

const GROUP = -1001234567890;
const people = parsePeople(JSON.stringify([{ name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' }]));

describe('the membership cache', () => {
  it('drops answers past their expiry on the sweep and keeps the live ones', async () => {
    let now = Date.UTC(2026, 11, 15, 12, 0, 0);
    const api = { getChatMember: () => Promise.resolve({ status: 'member' }) } as unknown as Api;
    const access = new Access({
      api,
      people,
      register: fallbackRegister({ people, groupChatId: GROUP }),
      clock: () => new Date(now),
      logger: createLogger('silent'),
    });

    await access.allowedPerson(7001);
    expect(access.cacheSize).toBe(1);

    now += MEMBERSHIP_TTL_MS - 1;
    expect(access.evictExpired()).toBe(0);
    expect(access.cacheSize).toBe(1);

    now += 1;
    expect(access.evictExpired()).toBe(1);
    expect(access.cacheSize).toBe(0);
  });
});
