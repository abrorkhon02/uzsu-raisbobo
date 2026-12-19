import type { Api } from 'grammy';
import { describe, expect, it } from 'vitest';
import { Access, MEMBERSHIP_TTL_MS, UNREACHABLE_LOG_MS } from '../../src/access';
import { fallbackRegister, type AccessRegister } from '../../src/accessRegister';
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

  it('logs a chat the bot cannot see once an hour, still denying every lookup', async () => {
    let now = Date.UTC(2026, 11, 15, 12, 0, 0);
    const notFound = Object.assign(new Error('Call to getChatMember failed'), { error_code: 400, description: 'Bad Request: chat not found' });
    const api = { getChatMember: () => Promise.reject(notFound) } as unknown as Api;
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
    expect(lines.map((l) => JSON.parse(l) as { msg: string; event?: string; group?: string })).toEqual([
      expect.objectContaining({ event: 'membership_chat_unreachable', group: expect.any(String) as string }),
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

describe('inTeamGroups', () => {
  const IT_DE = -1001000000501;
  const IT_GLOBAL = -1001000000502;
  const OPS = -1001000000503;
  const MEMBERS = -1001000000504;
  const register: AccessRegister = {
    ...fallbackRegister({ people, groupChatId: GROUP }),
    groups: [
      { key: 'de-it', chatId: IT_DE, country: 'DE', kind: 'exec', branch: 'DE', team: 'it' },
      { key: 'global-it', chatId: IT_GLOBAL, country: 'DE', kind: 'exec', branch: 'Global', team: 'it' },
      { key: 'de-ops', chatId: OPS, country: 'DE', kind: 'exec', branch: 'DE', team: 'operations' },
      { key: 'members', chatId: MEMBERS, country: 'DE', kind: 'members' },
    ],
  };
  const build = (statuses: Record<number, string>): Access => {
    const api = {
      getChatMember: (chatId: number) => (statuses[chatId] === 'fail' ? Promise.reject(new Error('boom')) : Promise.resolve({ status: statuses[chatId] ?? 'left' })),
    } as unknown as Api;
    return new Access({ api, people, register, clock: () => new Date(Date.UTC(2026, 11, 15, 12, 0, 0)), logger: createLogger('silent') });
  };

  it('allows a member of any IT exec group, any branch, ignoring case', async () => {
    expect(await build({ [IT_DE]: 'member' }).inTeamGroups(9001, 'it')).toBe(true);
    expect(await build({ [IT_GLOBAL]: 'administrator' }).inTeamGroups(9001, 'IT')).toBe(true);
  });

  it('denies a member of a group of another team or of a members group only', async () => {
    expect(await build({ [OPS]: 'member', [MEMBERS]: 'member' }).inTeamGroups(9001, 'it')).toBe(false);
  });

  it('denies when the lookup failed everywhere', async () => {
    expect(await build({ [IT_DE]: 'fail', [IT_GLOBAL]: 'fail' }).inTeamGroups(9001, 'it')).toBe(false);
  });

  it('allows when one group answers member though another lookup failed', async () => {
    expect(await build({ [IT_DE]: 'fail', [IT_GLOBAL]: 'member' }).inTeamGroups(9001, 'it')).toBe(true);
  });

  it('denies a team no configured exec group covers', async () => {
    expect(await build({ [IT_DE]: 'member' }).inTeamGroups(9001, 'finance-coop')).toBe(false);
  });
});
