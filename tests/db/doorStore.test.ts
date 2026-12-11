import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import type { NewMemberJoin } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const T0 = new Date('2026-10-28T08:00:00.000Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

function join(userId: number, over: Partial<NewMemberJoin> = {}): NewMemberJoin {
  return { userId, firstName: 'Amina', username: 'aminak', joinedAt: T0, welcomeMessageId: 1001, reminderDueAt: null, ...over };
}

describe('members', () => {
  it('stores a join and reads it back, with a user id above 32 bits', async () => {
    await store.saveMemberJoin(join(5_123_456_789, { reminderDueAt: later(3_600_000) }));

    expect(await store.findMember(5_123_456_789)).toEqual({
      userId: 5_123_456_789,
      firstName: 'Amina',
      username: 'aminak',
      joinedAt: T0,
      welcomeMessageId: 1001,
      reminderDueAt: later(3_600_000),
      reminderClaimedAt: null,
      reminderMessageId: null,
      doneAt: null,
      leftAt: null,
    });
    expect(await store.findMember(1)).toBeNull();
  });

  it('keeps a missing username as null', async () => {
    await store.saveMemberJoin(join(7, { username: null }));

    expect((await store.findMember(7))?.username).toBeNull();
  });

  it('resets done, left and the reminder when a person gets the full welcome again', async () => {
    await store.saveMemberJoin(join(7, { reminderDueAt: later(1000) }));
    await store.claimMemberReminder(7, T0, later(2000));
    await store.setMemberReminderMessage(7, 1005);
    await store.markMemberDone(7, later(3000), []);
    await store.markMemberLeft(7, later(4000), []);

    await store.saveMemberJoin(join(7, { joinedAt: later(9000), welcomeMessageId: 1010, reminderDueAt: null }));

    expect(await store.findMember(7)).toMatchObject({
      joinedAt: later(9000),
      welcomeMessageId: 1010,
      reminderDueAt: null,
      reminderClaimedAt: null,
      reminderMessageId: null,
      doneAt: null,
      leftAt: null,
    });
  });

  it('markLeft sets left_at once', async () => {
    await store.saveMemberJoin(join(7));

    expect(await store.markMemberLeft(7, later(1000), [])).toBe(true);
    expect(await store.markMemberLeft(7, later(2000), [])).toBe(false);
    expect((await store.findMember(7))?.leftAt).toEqual(later(1000));
    expect(await store.markMemberLeft(8, later(1000), [])).toBe(false);
  });

  it('markDone sets done_at once, and not for someone who left', async () => {
    await store.saveMemberJoin(join(7));
    await store.saveMemberJoin(join(8));
    await store.markMemberLeft(8, later(500), []);

    expect(await store.markMemberDone(7, later(1000), [])).toBe(true);
    expect(await store.markMemberDone(7, later(2000), [])).toBe(false);
    expect(await store.markMemberDone(8, later(2000), [])).toBe(false);
    expect((await store.findMember(7))?.doneAt).toEqual(later(1000));
  });

  it('saveRejoin clears left_at and refreshes the name but keeps done_at', async () => {
    await store.saveMemberJoin(join(7));
    await store.markMemberDone(7, later(1000), []);
    await store.markMemberLeft(7, later(2000), []);

    await store.saveMemberRejoin(7, 'Amina K', null, { messageId: 55, userId: 7, thanksUntil: null, deleteAt: later(3000) });

    expect(await store.findMember(7)).toMatchObject({ firstName: 'Amina K', username: null, leftAt: null, doneAt: later(1000) });
  });

  it('lists the pending members, oldest join first, without those done or gone', async () => {
    await store.saveMemberJoin(join(1, { joinedAt: later(3000) }));
    await store.saveMemberJoin(join(2, { joinedAt: later(1000) }));
    await store.saveMemberJoin(join(3, { joinedAt: later(2000) }));
    await store.saveMemberJoin(join(4, { joinedAt: later(500) }));
    await store.saveMemberJoin(join(5, { joinedAt: later(600) }));
    await store.markMemberDone(3, later(5000), []);
    await store.markMemberLeft(4, later(5000), []);

    expect((await store.listPendingMembers()).map((m) => m.userId)).toEqual([5, 2, 1]);
  });
});

describe('reminders', () => {
  it('are due only for present, undone, unclaimed members whose time has come', async () => {
    await store.saveMemberJoin(join(1, { reminderDueAt: later(1000) }));
    await store.saveMemberJoin(join(2, { reminderDueAt: later(5000) }));
    await store.saveMemberJoin(join(3, { reminderDueAt: later(1000) }));
    await store.saveMemberJoin(join(4, { reminderDueAt: later(1000) }));
    await store.saveMemberJoin(join(5, { reminderDueAt: null }));
    await store.markMemberDone(3, later(100), []);
    await store.markMemberLeft(4, later(100), []);

    expect((await store.dueMemberReminders(later(2000))).map((m) => m.userId)).toEqual([1]);
    expect((await store.dueMemberReminders(later(5000))).map((m) => m.userId)).toEqual([1, 2]);
  });

  it('are claimed by one caller only, and can be released until a message is stored', async () => {
    await store.saveMemberJoin(join(1, { reminderDueAt: later(1000) }));

    const claims = await Promise.all([store.claimMemberReminder(1, T0, later(2000)), store.claimMemberReminder(1, T0, later(2000))]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(await store.dueMemberReminders(later(9000))).toEqual([]);

    await store.releaseMemberReminder(1);
    expect(await store.dueMemberReminders(later(9000))).toHaveLength(1);

    await store.claimMemberReminder(1, T0, later(3000));
    await store.setMemberReminderMessage(1, 1002);
    await store.releaseMemberReminder(1);
    expect((await store.findMember(1))?.reminderClaimedAt).toEqual(later(3000));
  });

  it('are not claimed when reminders are off, or for someone done', async () => {
    await store.saveMemberJoin(join(1, { reminderDueAt: null }));
    await store.saveMemberJoin(join(2, { reminderDueAt: later(1000) }));
    await store.markMemberDone(2, later(500), []);

    expect(await store.claimMemberReminder(1, T0, later(2000))).toBe(false);
    expect(await store.claimMemberReminder(2, T0, later(2000))).toBe(false);
  });

  it('are not claimed by a sweep that read the row before a leave and rejoin', async () => {
    await store.saveMemberJoin(join(1, { reminderDueAt: later(1000) }));
    await store.markMemberLeft(1, later(500), []);
    await store.saveMemberJoin(join(1, { joinedAt: later(900), welcomeMessageId: 1010, reminderDueAt: later(1000) }));

    expect(await store.claimMemberReminder(1, T0, later(2000))).toBe(false);
    expect(await store.claimMemberReminder(1, later(900), later(2000))).toBe(true);
  });

  it('are not claimed before they are due', async () => {
    await store.saveMemberJoin(join(1, { reminderDueAt: later(1000) }));

    expect(await store.claimMemberReminder(1, T0, later(999))).toBe(false);
  });
});

describe('purgeLeftMembers', () => {
  it('deletes only rows whose left_at is before the cutoff', async () => {
    await store.saveMemberJoin(join(1));
    await store.saveMemberJoin(join(2));
    await store.saveMemberJoin(join(3));
    await store.markMemberLeft(1, later(1000), []);
    await store.markMemberLeft(2, later(9000), []);

    expect(await store.purgeLeftMembers(later(5000))).toBe(1);

    expect(await store.findMember(1)).toBeNull();
    expect(await store.findMember(2)).not.toBeNull();
    expect(await store.findMember(3)).not.toBeNull();
  });
});

const row = (messageId: number, deleteAt: Date, userId: number | null = null, thanksUntil: Date | null = null) => ({ messageId, deleteAt, userId, thanksUntil });

describe('the cleanup ledger', () => {
  it('is due at its time, oldest first, and removed once handled', async () => {
    await store.scheduleDeletion(row(11, later(3000)));
    await store.scheduleDeletion(row(12, later(1000)));
    await store.scheduleDeletion(row(13, later(9000)));

    expect((await store.dueDeletions(later(3000))).map((d) => d.messageId)).toEqual([12, 11]);

    await store.removeDeletion(12);
    await store.removeDeletion(99);
    expect((await store.dueDeletions(later(3000))).map((d) => d.messageId)).toEqual([11]);
  });

  it('reschedules a message that is scheduled again, keeping owner and thanks cutoff', async () => {
    await store.scheduleDeletion(row(11, later(1000), 5_123_456_789, later(500)));
    await store.scheduleDeletion(row(11, later(9000), 5_123_456_789, later(500)));

    expect(await store.dueDeletions(later(2000))).toEqual([]);
    expect(await store.dueDeletions(later(9000))).toEqual([row(11, later(9000), 5_123_456_789, later(500))]);
  });

  it('round-trips the owner above 32 bits and the thanks cutoff through findDeletion', async () => {
    await store.scheduleDeletion(row(21, later(1000), 5_123_456_789, later(500)));

    expect(await store.findDeletion(21)).toEqual(row(21, later(1000), 5_123_456_789, later(500)));
    expect(await store.findDeletion(22)).toBeNull();
  });

  it('reads a row with only message_id and delete_at, the Doorman shape, as no owner and no thanks cutoff', async () => {
    await prisma.$executeRaw`INSERT INTO "scheduled_deletions" ("message_id", "delete_at") VALUES (31, ${later(1000)})`;

    expect(await store.findDeletion(31)).toEqual(row(31, later(1000), null, null));
  });
});

describe('the writes that hand messages to the ledger', () => {
  it('markMemberDone writes its removals with done_at', async () => {
    await store.saveMemberJoin(join(7));

    expect(await store.markMemberDone(7, later(1000), [row(1001, later(5000), 7, later(500)), row(1002, later(1000), 7)])).toBe(true);

    expect(await store.findDeletion(1001)).toEqual(row(1001, later(5000), 7, later(500)));
    expect(await store.findDeletion(1002)).toEqual(row(1002, later(1000), 7));
  });

  it('markMemberDone writes no row when the member is not pending', async () => {
    await store.saveMemberJoin(join(7));
    await store.saveMemberJoin(join(8));
    await store.markMemberLeft(8, later(500), []);
    await store.markMemberDone(7, later(600), []);

    expect(await store.markMemberDone(7, later(1000), [row(1001, later(5000), 7, later(500))])).toBe(false);
    expect(await store.markMemberDone(8, later(1000), [row(1002, later(5000), 8)])).toBe(false);
    expect(await store.markMemberDone(99, later(1000), [row(1003, later(5000), 99)])).toBe(false);

    expect(await store.findDeletion(1001)).toBeNull();
    expect(await store.findDeletion(1002)).toBeNull();
    expect(await store.findDeletion(1003)).toBeNull();
  });

  it('markMemberLeft writes its removals with left_at, and none when already left', async () => {
    await store.saveMemberJoin(join(7));

    expect(await store.markMemberLeft(7, later(1000), [row(1001, later(1000), 7)])).toBe(true);
    expect(await store.markMemberLeft(7, later(2000), [row(1002, later(2000), 7)])).toBe(false);

    expect(await store.findDeletion(1001)).toEqual(row(1001, later(1000), 7));
    expect(await store.findDeletion(1002)).toBeNull();
  });

  it('saveMemberRejoin writes its removal', async () => {
    await store.saveMemberJoin(join(7));
    await store.markMemberDone(7, later(1000), []);
    await store.markMemberLeft(7, later(2000), []);

    await store.saveMemberRejoin(7, 'Amina', 'aminak', row(2001, later(9000), 7));

    expect(await store.findDeletion(2001)).toEqual(row(2001, later(9000), 7));
  });
});

describe('purgeLeftMembers and the ledger', () => {
  it('keeps a member with a ledger row and purges it once the row is gone', async () => {
    await store.saveMemberJoin(join(1));
    await store.saveMemberJoin(join(2));
    await store.markMemberLeft(1, later(1000), []);
    await store.markMemberLeft(2, later(1000), []);
    await store.scheduleDeletion(row(41, later(99_000_000), 1));
    await store.scheduleDeletion(row(42, later(1000), null));

    expect(await store.purgeLeftMembers(later(5000))).toBe(1);
    expect(await store.findMember(1)).not.toBeNull();
    expect(await store.findMember(2)).toBeNull();

    await store.removeDeletion(41);
    expect(await store.purgeLeftMembers(later(5000))).toBe(1);
    expect(await store.findMember(1)).toBeNull();
  });
});
