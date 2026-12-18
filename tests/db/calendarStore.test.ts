import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { CalendarAccount, NewCalendarLinkRequest, NewCalendarMeeting } from '../../src/store/types';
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

describe('calendar meetings', () => {
  const ID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
  const LINK = 'https://meet.google.com/abc-defg-hij';
  function meeting(over: Partial<NewCalendarMeeting> = {}): NewCalendarMeeting {
    return {
      id: ID,
      eventId: 'event-one',
      title: 'Planning',
      startAt: at(60),
      endAt: at(120),
      inviteeCount: 3,
      creatorTelegramId: USER,
      chatId: USER,
      threadId: null,
      createdAt: T0,
      ...over,
    };
  }
  /** A meeting Google confirmed: reserved without a quota, then activated. */
  async function active(over: Partial<NewCalendarMeeting> = {}): Promise<NewCalendarMeeting> {
    const row = meeting(over);
    expect(await store.reserveCalendarMeeting(row, null)).toBe(true);
    expect(await store.activateCalendarMeeting(row.id, LINK)).toBe(true);
    return row;
  }
  const rowId = (n: number): string => `b0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('reserves a pending meeting, activates it once with its Meet link and refuses a second row for the same event', async () => {
    expect(await store.reserveCalendarMeeting(meeting(), null)).toBe(true);
    expect(await store.getCalendarMeeting(ID)).toEqual({ ...meeting(), meetLink: null, state: 'pending', revision: 0, cancelledAt: null });
    expect(await store.listCalendarMeetings({ endsAfter: T0 })).toEqual([]);
    expect(await store.activateCalendarMeeting(ID, LINK)).toBe(true);
    expect(await store.activateCalendarMeeting(ID, 'https://meet.google.com/zzz-zzzz-zzz')).toBe(false);
    expect(await store.getCalendarMeeting(ID)).toEqual({ ...meeting(), meetLink: LINK, state: 'active', revision: 0, cancelledAt: null });
    expect(await store.getCalendarMeeting('00000000-0000-4000-8000-000000000000')).toBeNull();
    await expect(store.reserveCalendarMeeting(meeting({ id: '11111111-1111-4111-8111-111111111111' }), null)).rejects.toThrow();
  });

  it('refuses a reservation at the limit, counting every state, and reserves without a quota whatever the count', async () => {
    for (let n = 1; n <= 3; n += 1) expect(await store.reserveCalendarMeeting(meeting({ id: rowId(n), eventId: `q${n}`, createdAt: at(n) }), { limit: 3, since: T0 })).toBe(true);
    await store.activateCalendarMeeting(rowId(1), LINK);
    await store.claimCalendarMeetingDiscard(rowId(2));
    await store.finishCalendarMeetingDiscard(rowId(2), at(5));
    expect(await store.reserveCalendarMeeting(meeting({ id: rowId(4), eventId: 'q4', createdAt: at(6) }), { limit: 3, since: T0 })).toBe(false);
    expect(await store.getCalendarMeeting(rowId(4))).toBeNull();
    // Meetings created before the day start do not count.
    expect(await store.reserveCalendarMeeting(meeting({ id: rowId(5), eventId: 'q5', createdAt: at(6) }), { limit: 3, since: at(2) })).toBe(true);
    expect(await store.reserveCalendarMeeting(meeting({ id: rowId(6), eventId: 'q6', createdAt: at(7) }), null)).toBe(true);
  });

  it('lets exactly one of two concurrent reservations take the last place of the day', async () => {
    for (let n = 1; n <= 4; n += 1) await store.reserveCalendarMeeting(meeting({ id: rowId(n), eventId: `r${n}`, createdAt: at(n) }), null);
    const quota = { limit: 5, since: T0 };
    const results = await Promise.all([
      store.reserveCalendarMeeting(meeting({ id: rowId(5), eventId: 'r5', createdAt: at(10) }), quota),
      store.reserveCalendarMeeting(meeting({ id: rowId(6), eventId: 'r6', createdAt: at(10) }), quota),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.countCalendarMeetingsCreatedSince(USER, T0)).toBe(5);
  });

  it('lists active meetings that have not ended, soonest first, of one creator when asked', async () => {
    await active({ id: 'a0000000-0000-4000-8000-000000000001', eventId: 'e1', startAt: at(300), endAt: at(360) });
    await active({ id: 'a0000000-0000-4000-8000-000000000002', eventId: 'e2', startAt: at(60), endAt: at(120), creatorTelegramId: USER + 1 });
    await active({ id: 'a0000000-0000-4000-8000-000000000003', eventId: 'e3', startAt: at(-120), endAt: at(-60) });
    await active({ id: 'a0000000-0000-4000-8000-000000000004', eventId: 'e4', startAt: at(90), endAt: at(150) });
    await store.cancelCalendarMeeting('a0000000-0000-4000-8000-000000000004', at(1));
    await store.reserveCalendarMeeting(meeting({ id: 'a0000000-0000-4000-8000-000000000005', eventId: 'e5', startAt: at(70), endAt: at(80) }), null);

    const all = await store.listCalendarMeetings({ endsAfter: T0 });
    expect(all.map((m) => m.eventId)).toEqual(['e2', 'e1']);
    const mine = await store.listCalendarMeetings({ endsAfter: T0, creatorTelegramId: USER });
    expect(mine.map((m) => m.eventId)).toEqual(['e1']);
  });

  it('lists pending and discarding meetings created before a time, oldest first', async () => {
    await store.reserveCalendarMeeting(meeting({ id: rowId(1), eventId: 'p1', createdAt: at(-10) }), null);
    await store.reserveCalendarMeeting(meeting({ id: rowId(2), eventId: 'p2', createdAt: at(-20) }), null);
    await store.reserveCalendarMeeting(meeting({ id: rowId(3), eventId: 'p3', createdAt: at(0) }), null);
    await active({ id: rowId(4), eventId: 'p4', createdAt: at(-30) });
    await store.reserveCalendarMeeting(meeting({ id: rowId(5), eventId: 'p5', createdAt: at(-40) }), null);
    await store.claimCalendarMeetingDiscard(rowId(5));
    await store.finishCalendarMeetingDiscard(rowId(5), at(1));
    await store.reserveCalendarMeeting(meeting({ id: rowId(6), eventId: 'p6', createdAt: at(-15) }), null);
    await store.claimCalendarMeetingDiscard(rowId(6));

    expect((await store.listStrandedCalendarMeetings(at(-5))).map((m) => [m.eventId, m.state])).toEqual([
      ['p2', 'pending'],
      ['p6', 'discarding'],
      ['p1', 'pending'],
    ]);
  });

  it('lets exactly one of activation and the cleanup claim take a pending meeting', async () => {
    await store.reserveCalendarMeeting(meeting({ id: rowId(1), eventId: 'x1' }), null);
    await store.reserveCalendarMeeting(meeting({ id: rowId(2), eventId: 'x2' }), null);
    expect(await store.activateCalendarMeeting(rowId(1), LINK)).toBe(true);
    expect(await store.claimCalendarMeetingDiscard(rowId(1))).toBe(false);
    expect(await store.claimCalendarMeetingDiscard(rowId(2))).toBe(true);
    expect(await store.activateCalendarMeeting(rowId(2), LINK)).toBe(false);
    expect(await store.claimCalendarMeetingDiscard(rowId(2))).toBe(false);
    expect(await store.cancelCalendarMeeting(rowId(2), at(1))).toBe(false);
    expect(await store.finishCalendarMeetingDiscard(rowId(1), at(1))).toBe(false);
    expect(await store.finishCalendarMeetingDiscard(rowId(2), at(1))).toBe(true);
    expect(await store.getCalendarMeeting(rowId(2))).toMatchObject({ state: 'cancelled', cancelledAt: at(1), meetLink: null });
    await store.reserveCalendarMeeting(meeting({ id: rowId(4), eventId: 'x4' }), null);
    const both = await Promise.all([store.activateCalendarMeeting(rowId(4), LINK), store.claimCalendarMeetingDiscard(rowId(4))]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });

  it('claims an active meeting at its revision once, raising the revision before any change is written', async () => {
    await store.reserveCalendarMeeting(meeting(), null);
    expect(await store.claimCalendarMeeting(ID, 0)).toBe(false);
    await store.activateCalendarMeeting(ID, LINK);
    const claims = await Promise.all([store.claimCalendarMeeting(ID, 0), store.claimCalendarMeeting(ID, 0)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await store.getCalendarMeeting(ID)).toMatchObject({ title: 'Planning', revision: 1, state: 'active' });
    expect(await store.updateCalendarMeeting(ID, 0, { title: 'Stale', startAt: at(200), endAt: at(230), inviteeCount: 1 })).toBe(false);
    expect(await store.updateCalendarMeeting(ID, 1, { title: 'Claimed', startAt: at(200), endAt: at(230), inviteeCount: 1 })).toBe(true);
    expect(await store.getCalendarMeeting(ID)).toMatchObject({ title: 'Claimed', revision: 2 });
  });

  it('rewrites an active meeting at its revision only, raising the revision, and nothing else of it', async () => {
    await store.reserveCalendarMeeting(meeting(), null);
    expect(await store.updateCalendarMeeting(ID, 0, { title: 'Early', startAt: at(200), endAt: at(230), inviteeCount: 5 })).toBe(false);
    await store.activateCalendarMeeting(ID, LINK);
    expect(await store.updateCalendarMeeting(ID, 0, { title: 'Moved', startAt: at(200), endAt: at(230), inviteeCount: 5 })).toBe(true);
    expect(await store.getCalendarMeeting(ID)).toMatchObject({ title: 'Moved', startAt: at(200), endAt: at(230), inviteeCount: 5, eventId: 'event-one', creatorTelegramId: USER, revision: 1 });
    expect(await store.updateCalendarMeeting(ID, 0, { title: 'Stale', startAt: at(200), endAt: at(230), inviteeCount: 1 })).toBe(false);
    await store.cancelCalendarMeeting(ID, at(5));
    expect(await store.updateCalendarMeeting(ID, 1, { title: 'Late', startAt: at(200), endAt: at(230), inviteeCount: 1 })).toBe(false);
    expect((await store.getCalendarMeeting(ID))!.title).toBe('Moved');
    expect(await store.updateCalendarMeeting('00000000-0000-4000-8000-000000000000', 0, { title: 'x', startAt: at(1), endAt: at(2), inviteeCount: 0 })).toBe(false);
  });

  it('cancels an active meeting once and keeps the first cancellation time, and leaves a pending one to cleanup', async () => {
    await active();
    expect(await store.cancelCalendarMeeting(ID, at(5))).toBe(true);
    expect(await store.cancelCalendarMeeting(ID, at(9))).toBe(false);
    expect(await store.getCalendarMeeting(ID)).toMatchObject({ state: 'cancelled', cancelledAt: at(5) });
    await store.reserveCalendarMeeting(meeting({ id: rowId(1), eventId: 'pending-one' }), null);
    expect(await store.cancelCalendarMeeting(rowId(1), at(6))).toBe(false);
    expect(await store.getCalendarMeeting(rowId(1))).toMatchObject({ state: 'pending' });
  });

  it('counts what one person created since a time, whatever the state', async () => {
    await active({ id: rowId(1), eventId: 'c1', createdAt: at(-60) });
    await active({ id: rowId(2), eventId: 'c2', createdAt: at(10) });
    await active({ id: rowId(3), eventId: 'c3', createdAt: at(20) });
    await active({ id: rowId(4), eventId: 'c4', createdAt: at(20), creatorTelegramId: USER + 1 });
    await store.reserveCalendarMeeting(meeting({ id: rowId(5), eventId: 'c5', createdAt: at(25) }), null);
    await store.cancelCalendarMeeting(rowId(3), at(30));

    expect(await store.countCalendarMeetingsCreatedSince(USER, T0)).toBe(3);
    expect(await store.countCalendarMeetingsCreatedSince(USER, at(-120))).toBe(4);
    expect(await store.countCalendarMeetingsCreatedSince(USER + 2, at(-120))).toBe(0);
  });

  it('prunes active and cancelled meetings that ended before the date, and never a pending or discarding one', async () => {
    await active({ id: 'c0000000-0000-4000-8000-000000000001', eventId: 'p1', startAt: at(-300), endAt: at(-240) });
    await active({ id: 'c0000000-0000-4000-8000-000000000002', eventId: 'p2', startAt: at(-100), endAt: at(-50) });
    await store.reserveCalendarMeeting(meeting({ id: 'c0000000-0000-4000-8000-000000000003', eventId: 'p3', startAt: at(-300), endAt: at(-240) }), null);
    await store.reserveCalendarMeeting(meeting({ id: 'c0000000-0000-4000-8000-000000000004', eventId: 'p4', startAt: at(-300), endAt: at(-240) }), null);
    await store.claimCalendarMeetingDiscard('c0000000-0000-4000-8000-000000000004');
    await active({ id: 'c0000000-0000-4000-8000-000000000005', eventId: 'p5', startAt: at(-300), endAt: at(-240) });
    await store.cancelCalendarMeeting('c0000000-0000-4000-8000-000000000005', at(-200));
    expect(await store.pruneCalendarMeetings(at(-100))).toBe(2);
    expect(await store.getCalendarMeeting('c0000000-0000-4000-8000-000000000003')).toMatchObject({ state: 'pending' });
    expect(await store.getCalendarMeeting('c0000000-0000-4000-8000-000000000004')).toMatchObject({ state: 'discarding' });
    expect(await store.getCalendarMeeting('c0000000-0000-4000-8000-000000000005')).toBeNull();
    expect(await store.getCalendarMeeting('c0000000-0000-4000-8000-000000000001')).toBeNull();
    expect(await store.getCalendarMeeting('c0000000-0000-4000-8000-000000000002')).not.toBeNull();
  });
});
