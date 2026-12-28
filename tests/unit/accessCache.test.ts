import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access, MEMBERSHIP_TTL_MS, UNREACHABLE_LOG_MS } from '../../src/access';
import { fallbackRegister } from '../../src/accessRegister';
import { createLogger } from '../../src/logger';
import { parsePeople } from '../../src/people';

const GROUP = -1001234567890;
const people = parsePeople(JSON.stringify([{ name: 'Amina', telegramId: 7001, linearEmail: 'amina@uzsu.example' }]));

describe('the membership cache', () => {
  it('asks the exec groups alone whether somebody in a private chat is an officer', async () => {
    const asked: number[] = [];
    const api = {
      getChatMember: (chatId: number) => {
        asked.push(chatId);
        return Promise.resolve({ status: chatId === GROUP ? 'left' : 'member' });
      },
    } as unknown as Api;
    const fallback = fallbackRegister({ people, groupChatId: GROUP });
    const register = { ...fallback, on: true, members: { dailyRequests: 100, maxAnswerTokens: 600 }, groups: [...fallback.groups, { key: 'de-members', chatId: GROUP - 1, country: 'DE' as const, kind: 'members' as const }] };
    const access = new Access({ api, people, register, clock: () => new Date('2026-12-28T10:00:00.000Z'), logger: createLogger('silent') });

    expect(await access.officerIn(8001, 8001)).toBe(false);
    expect(asked).toEqual([GROUP]);
  });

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

  it.each([
    ['does not know', 400, 'Bad Request: chat not found'],
    ['was removed from', 403, 'Forbidden: bot was kicked from the group chat'],
    ['knows under an id that moved', 400, 'Bad Request: group chat was upgraded to a supergroup chat'],
  ])('logs a chat the bot %s once an hour as a warning, still denying every lookup', async (_name, code, description) => {
    let now = Date.UTC(2026, 11, 15, 12, 0, 0);
    const refusal = Object.assign(new Error('Call to getChatMember failed'), { error_code: code, description });
    const api = { getChatMember: () => Promise.reject(refusal) } as unknown as Api;
    const lines: string[] = [];
    const access = new Access({
      api,
      people,
      register: fallbackRegister({ people, groupChatId: GROUP }),
      clock: () => new Date(now),
      logger: createLogger('info', { write: (line: string) => void lines.push(line) }),
    });

    expect(await access.allowedPerson(7001)).toBeNull();
    expect(await access.allowedPerson(7001)).toBeNull();
    now += UNREACHABLE_LOG_MS - 1;
    expect(await access.allowedPerson(7001)).toBeNull();
    expect(lines.map((l) => JSON.parse(l) as { level: number; event?: string; group?: string })).toEqual([
      expect.objectContaining({ level: 40, event: 'membership_chat_unreachable', group: 'superheroes' }),
    ]);

    now += 1;
    await access.allowedPerson(7001);
    expect(lines).toHaveLength(2);
  });

  it('still logs every other failed lookup', async () => {
    const api = { getChatMember: () => Promise.reject(Object.assign(new Error('x'), { error_code: 429, description: 'Too Many Requests' })) } as unknown as Api;
    const lines: string[] = [];
    const access = new Access({
      api,
      people,
      register: fallbackRegister({ people, groupChatId: GROUP }),
      clock: () => new Date(Date.UTC(2026, 11, 15, 12)),
      logger: createLogger('info', { write: (line: string) => void lines.push(line) }),
    });

    await access.allowedPerson(7001);
    await access.allowedPerson(7001);
    expect(lines.map((l) => (JSON.parse(l) as { msg: string }).msg)).toEqual(['membership_check_failed', 'membership_check_failed']);
  });
});

describe('probeMember', () => {
  it('allows a restricted member only when is_member is true', async () => {
    let answer: Record<string, unknown> = { status: 'restricted', is_member: true };
    const api = { getChatMember: () => Promise.resolve(answer) } as unknown as Api;
    const access = new Access({
      api,
      people,
      register: fallbackRegister({ people, groupChatId: GROUP }),
      clock: () => new Date(Date.UTC(2026, 11, 15, 12)),
      logger: createLogger('silent'),
    });

    expect(await access.probeMember(7001, GROUP)).toBe('allowed');
    answer = { status: 'restricted', is_member: false };
    expect(await access.probeMember(7001, GROUP)).toBe('denied');
    answer = { status: 'restricted' };
    expect(await access.probeMember(7001, GROUP)).toBe('denied');
    answer = { status: 'member' };
    expect(await access.probeMember(7001, GROUP)).toBe('allowed');
    answer = { status: 'left' };
    expect(await access.probeMember(7001, GROUP)).toBe('denied');
  });
});
