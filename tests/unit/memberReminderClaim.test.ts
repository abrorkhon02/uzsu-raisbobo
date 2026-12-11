import { describe, expect, it } from 'vitest';
import type { NewMemberJoin } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

const T0 = new Date('2026-10-28T08:00:00.000Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

function join(over: Partial<NewMemberJoin> = {}): NewMemberJoin {
  return { userId: 1, firstName: 'Amina', username: 'aminak', joinedAt: T0, welcomeMessageId: 1001, reminderDueAt: later(1000), ...over };
}

describe('claiming a member reminder', () => {
  it('claims the row that was read', async () => {
    const store = new MemoryStore();
    await store.saveMemberJoin(join());

    expect(await store.claimMemberReminder(1, T0, later(2000))).toBe(true);
    expect((await store.findMember(1))?.reminderClaimedAt).toEqual(later(2000));
  });

  it('refuses a claim with the joinedAt of a row replaced by a leave and rejoin', async () => {
    const store = new MemoryStore();
    await store.saveMemberJoin(join());
    await store.markMemberLeft(1, later(500), []);
    await store.saveMemberJoin(join({ joinedAt: later(900), welcomeMessageId: 1010 }));

    expect(await store.claimMemberReminder(1, T0, later(2000))).toBe(false);
    expect((await store.findMember(1))?.reminderClaimedAt).toBeNull();
    expect(await store.claimMemberReminder(1, later(900), later(2000))).toBe(true);
  });

  it('refuses a claim before the reminder is due', async () => {
    const store = new MemoryStore();
    await store.saveMemberJoin(join());

    expect(await store.claimMemberReminder(1, T0, later(999))).toBe(false);
  });
});
