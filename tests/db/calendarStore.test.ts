import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { CalendarAccount, NewCalendarLinkRequest } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

const USER = 5_123_456_789;
const T0 = new Date('2026-12-18T12:00:00.000Z');
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
const hash = (char: string): string => char.repeat(64);

function request(secret: string, user = USER): NewCalendarLinkRequest {
  return { telegramUserId: user, secretHash: hash(secret), createdAt: T0, expiresAt: at(15) };
}

function account(over: Partial<CalendarAccount> = {}): CalendarAccount {
  return {
    telegramUserId: USER,
    googleEmail: 'rais.account@studentsunion.uz',
    refreshTokenEnc: 'v1:iv:tag:one',
    scopes: 'openid email',
    connectedAt: T0,
    updatedAt: T0,
    ...over,
  };
}

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('calendar link requests', () => {
  it('opens once, consumes once, and refuses expired, revoked or unknown rows', async () => {
    const first = await store.createCalendarLinkRequest(request('a'));
    const open = await store.findOpenCalendarLinkRequest(hash('a'), at(1));
    expect(open).toMatchObject({ id: first.id, telegramUserId: USER, stateHash: null, consumedAt: null });
    expect(await store.findOpenCalendarLinkRequest(hash('a'), at(16))).toBeNull();
    expect(await store.findOpenCalendarLinkRequest(hash('z'), at(1))).toBeNull();

    expect(await store.openCalendarLinkRequest(first.id, hash('s'), 'v1:verifier', at(1))).toBe(true);
    expect(await store.openCalendarLinkRequest(first.id, hash('t'), 'v1:other', at(1))).toBe(false);
    expect(await store.findOpenCalendarLinkRequest(hash('a'), at(1))).toBeNull();

    expect(await store.consumeCalendarLinkRequest(hash('s'), at(16))).toBeNull();
    const consumed = await store.consumeCalendarLinkRequest(hash('s'), at(2));
    expect(consumed).toMatchObject({ id: first.id, pkceVerifierEnc: 'v1:verifier', consumedAt: at(2) });
    expect(await store.consumeCalendarLinkRequest(hash('s'), at(2))).toBeNull();
  });

  it('revokes the earlier unconsumed request of the same user only', async () => {
    await store.createCalendarLinkRequest(request('a'));
    await store.createCalendarLinkRequest(request('o', USER + 1));
    await store.createCalendarLinkRequest(request('b'));
    expect(await store.findOpenCalendarLinkRequest(hash('a'), at(1))).toBeNull();
    expect(await store.findOpenCalendarLinkRequest(hash('b'), at(1))).not.toBeNull();
    expect(await store.findOpenCalendarLinkRequest(hash('o'), at(1))).not.toBeNull();
  });

  it('revokes every request not yet revoked, of every user, consumed ones included', async () => {
    const mine = await store.createCalendarLinkRequest(request('a'));
    await store.createCalendarLinkRequest(request('o', USER + 1));
    const done = await store.createCalendarLinkRequest(request('d', USER + 2));
    await store.openCalendarLinkRequest(mine.id, hash('s'), 'v1:verifier', at(1));
    await store.openCalendarLinkRequest(done.id, hash('t'), 'v1:verifier', at(1));
    await store.consumeCalendarLinkRequest(hash('t'), at(2));
    expect(await store.revokeCalendarLinkRequests(at(3))).toBe(3);
    expect(await store.findOpenCalendarLinkRequest(hash('o'), at(4))).toBeNull();
    expect(await store.consumeCalendarLinkRequest(hash('s'), at(4))).toBeNull();
    expect(await store.revokeCalendarLinkRequests(at(5))).toBe(0);
  });

  it('runs concurrent consumes of one state to exactly one winner', async () => {
    const created = await store.createCalendarLinkRequest(request('a'));
    await store.openCalendarLinkRequest(created.id, hash('s'), 'v1:verifier', at(1));
    const results = await Promise.all(Array.from({ length: 8 }, () => store.consumeCalendarLinkRequest(hash('s'), at(2))));
    expect(results.filter((row) => row !== null)).toHaveLength(1);
  });

  it('prunes rows created before the cutoff', async () => {
    await store.createCalendarLinkRequest(request('a'));
    await store.createCalendarLinkRequest({ ...request('b', USER + 1), createdAt: at(60 * 24), expiresAt: at(60 * 24 + 15) });
    await store.pruneCalendarLinkRequests(at(60));
    expect(await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM calendar_link_requests`).toEqual([{ n: 1n }]);
  });
});

describe('calendar account', () => {
  const rows = async (): Promise<number> => Number((await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM calendar_links`)[0]!.n);

  it('saves, replaces and reads the account', async () => {
    expect(await store.getCalendarAccount()).toBeNull();
    await store.saveCalendarAccount(account());
    expect(await store.getCalendarAccount()).toEqual(account());
    await store.saveCalendarAccount(account({ refreshTokenEnc: 'v1:iv:tag:two', updatedAt: at(5), connectedAt: at(5) }));
    expect(await store.getCalendarAccount()).toEqual(account({ refreshTokenEnc: 'v1:iv:tag:two', updatedAt: at(5), connectedAt: at(5) }));
    expect(await rows()).toBe(1);
  });

  it('leaves exactly one row after a second save, even for another admin', async () => {
    await store.saveCalendarAccount(account());
    await store.saveCalendarAccount(account({ telegramUserId: USER + 1, refreshTokenEnc: 'v1:iv:tag:other' }));
    expect(await rows()).toBe(1);
    expect(await store.getCalendarAccount()).toMatchObject({ telegramUserId: USER + 1, refreshTokenEnc: 'v1:iv:tag:other' });
  });

  it('leaves exactly one row after concurrent saves', async () => {
    await Promise.all(Array.from({ length: 6 }, (_, i) => store.saveCalendarAccount(account({ telegramUserId: USER + i, refreshTokenEnc: `v1:iv:tag:${i}` }))));
    expect(await rows()).toBe(1);
  });

  it('saves from a link only while the link is not revoked', async () => {
    const live = await store.createCalendarLinkRequest(request('a'));
    await store.openCalendarLinkRequest(live.id, hash('s'), 'v1:verifier', at(1));
    await store.consumeCalendarLinkRequest(hash('s'), at(2));
    expect(await store.saveCalendarAccountFromLink(live.id, account())).toBe(true);
    expect(await store.getCalendarAccount()).toEqual(account());

    await store.deleteCalendarAccount();
    await store.revokeCalendarLinkRequests(at(3));
    expect(await store.saveCalendarAccountFromLink(live.id, account({ refreshTokenEnc: 'v1:iv:tag:late' }))).toBe(false);
    expect(await store.getCalendarAccount()).toBeNull();
    expect(await store.saveCalendarAccountFromLink('00000000-0000-4000-8000-000000000000', account())).toBe(false);
    expect(await rows()).toBe(0);
  });

  it('rejects a second row in the table itself', async () => {
    await store.saveCalendarAccount(account());
    await expect(
      prisma.$executeRaw`
        INSERT INTO "calendar_links" ("id", "telegram_user_id", "google_email", "refresh_token_enc", "scopes", "connected_at", "updated_at")
        VALUES (false, ${BigInt(USER + 1)}, 'second@example.org', 'v1:iv:tag:two', 'x', ${T0}, ${T0})`,
    ).rejects.toThrow(/calendar_links_single_row/);
    expect(await rows()).toBe(1);
  });

  it('deletes only the token it was told to when one is given', async () => {
    await store.saveCalendarAccount(account());
    expect(await store.deleteCalendarAccount('v1:iv:tag:stale')).toBe(false);
    expect(await store.getCalendarAccount()).not.toBeNull();
    expect(await store.deleteCalendarAccount('v1:iv:tag:one')).toBe(true);
    expect(await store.getCalendarAccount()).toBeNull();
    await store.saveCalendarAccount(account());
    expect(await store.deleteCalendarAccount()).toBe(true);
    expect(await store.getCalendarAccount()).toBeNull();
    expect(await store.deleteCalendarAccount()).toBe(false);
  });
});
