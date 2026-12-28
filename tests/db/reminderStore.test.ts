import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { NewReminder, PersonRecord } from '../../src/reminders/types';
import { PrismaStore } from '../../src/store/prismaStore';
import { describeEmailChange } from '../helpers/emailChange';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** The stored state of one person of people.json, keyed by Linear email. */
async function person(email = 'amina@example.org'): Promise<PersonRecord> {
  return store.ensurePerson(email);
}

function reminder(personId: string, over: Partial<NewReminder> = {}): NewReminder {
  return {
    id: randomUUID(),
    issueId: 'issue-1',
    identifier: 'OPS-1',
    title: 'Pay the invoice',
    url: 'https://linear.app/example/issue/OPS-1',
    teamName: 'Operations',
    kind: 'DUE',
    dueDate: '2026-10-28',
    personId,
    chatId: -1001000000300,
    ...over,
  };
}

describe('people', () => {
  it('lower-cases the email and finds it by any case', async () => {
    await person('Amina.Karimova@Example.org');
    expect((await store.findPersonByEmail('AMINA.KARIMOVA@example.org'))?.email).toBe('amina.karimova@example.org');
  });

  it('creates a person once per email, in any case, with no markers set', async () => {
    const first = await store.ensurePerson('Amina@Example.org');
    const again = await store.ensurePerson('amina@example.org');
    expect(first).toMatchObject({ email: 'amina@example.org', seededAt: null, pausedUntil: null });
    expect(again.id).toBe(first.id);
    expect(await store.listPeople()).toHaveLength(1);
    expect(await store.findPersonByEmail('unknown@example.org')).toBeNull();
  });

  it('creates one row when several first uses race, and stores neither a Telegram id nor a Linear user id', async () => {
    const rows = await Promise.all(Array.from({ length: 6 }, () => store.ensurePerson('race@example.org')));
    expect(new Set(rows.map((row) => row.id)).size).toBe(1);
    expect(await prisma.reminderPerson.count()).toBe(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(['email', 'id', 'pausedUntil', 'seededAt']);
  });
});

describe('message owners', () => {
  it('finds the person of a group reminder and of a group announcement', async () => {
    const a = await person('a@example.org');
    const b = await person('b@example.org');
    const claim = (await store.claimReminder(reminder(a.id)))!;
    await store.markReminderSent(claim.id, 501, new Date());
    await store.claimSeen(b.id, { issueId: 'x', identifier: 'OPS-9', title: 'T', url: 'https://linear.app/x', teamName: 'Ops' });
    await store.recordAnnouncement(b.id, 'x', -1001000000300, 502);
    expect((await store.findMessageOwner(-1001000000300, 501))?.id).toBe(a.id);
    expect((await store.findMessageOwner(-1001000000300, 502))?.id).toBe(b.id);
    expect(await store.findMessageOwner(-1001000000300, 503)).toBeNull();
    expect(await store.findMessageOwner(-1001, 501)).toBeNull();
  });

  it('keeps the chat of a reminder', async () => {
    const a = await person();
    const claim = (await store.claimReminder(reminder(a.id)))!;
    expect(claim.chatId).toBe(-1001000000300);
  });
});

describe('reminders', () => {
  it('lets exactly one of several simultaneous claims through', async () => {
    const owner = await person();
    const results = await Promise.all(Array.from({ length: 8 }, () => store.claimReminder(reminder(owner.id))));
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(await prisma.sentReminder.count()).toBe(1);
  });

  it('lists the reminders of one message of one person in the order of their ids', async () => {
    const owner = await person('a@example.org');
    const other = await person('b@example.org');
    const sent = async (personId: string, id: string, issueId: string, chatId: number, messageId: number): Promise<void> => {
      await store.claimReminder(reminder(personId, { id, issueId, chatId }));
      await store.markReminderSent(id, messageId, new Date('2026-10-28T08:00:00Z'));
    };
    const id = (place: number): string => `00000000-0000-4000-8000-00000000000${place}`;
    await sent(owner.id, id(3), 'issue-b', 7001, 900);
    await sent(owner.id, id(1), 'issue-c', 7001, 900);
    await sent(owner.id, id(2), 'issue-a', 7001, 900);
    await sent(owner.id, id(4), 'other-message', 7001, 901);
    await sent(owner.id, id(5), 'other-chat', 7002, 900);
    await sent(other.id, id(6), 'other-person', 7001, 900);

    expect((await store.listMessageReminders(owner.id, 7001, 900)).map((row) => row.issueId)).toEqual(['issue-c', 'issue-a', 'issue-b']);
  });

  it('keys a reminder by person, issue, kind and due date', async () => {
    const owner = await person();
    expect(await store.claimReminder(reminder(owner.id))).not.toBeNull();
    expect(await store.claimReminder(reminder(owner.id))).toBeNull();
    expect(await store.claimReminder(reminder(owner.id, { kind: 'OVERDUE' }))).not.toBeNull();
    expect(await store.claimReminder(reminder(owner.id, { dueDate: '2026-11-05' }))).not.toBeNull();
    expect(await store.claimReminder(reminder(owner.id, { issueId: 'issue-2' }))).not.toBeNull();
    const other = await person('bek@example.org');
    expect(await store.claimReminder(reminder(other.id))).not.toBeNull();
    expect(await store.claimReminder(reminder(other.id))).toBeNull();
  });

  it('round-trips the due date as a calendar date', async () => {
    const owner = await person();
    const claim = await store.claimReminder(reminder(owner.id, { dueDate: '2026-02-28' }));
    expect(claim?.dueDate).toBe('2026-02-28');
  });

  it('frees the slot when a claim is released, but never releases a sent reminder', async () => {
    const owner = await person();
    const first = (await store.claimReminder(reminder(owner.id)))!;
    await store.releaseReminder(first.id);
    const second = (await store.claimReminder(reminder(owner.id)))!;
    expect(second).not.toBeNull();

    await store.markReminderSent(second.id, 4711, new Date('2026-10-28T08:00:01Z'));
    await store.releaseReminder(second.id);
    expect(await store.claimReminder(reminder(owner.id))).toBeNull();
    expect(await store.findLatestReminder(owner.id, 'issue-1')).toMatchObject({ id: second.id, messageId: 4711 });
  });

  it('finds the newest delivered reminder and ignores claims still in flight', async () => {
    const owner = await person();
    const older = (await store.claimReminder(reminder(owner.id, { kind: 'BEFORE', dueDate: '2026-10-31' })))!;
    await store.markReminderSent(older.id, 1, new Date('2026-10-28T08:00:00Z'));
    const newer = (await store.claimReminder(reminder(owner.id, { kind: 'DUE', dueDate: '2026-10-31' })))!;
    await store.markReminderSent(newer.id, 2, new Date('2026-10-31T08:00:00Z'));
    await store.claimReminder(reminder(owner.id, { kind: 'OVERDUE', dueDate: '2026-10-31' }));
    expect((await store.findLatestReminder(owner.id, 'issue-1'))?.kind).toBe('DUE');
    expect(await store.findLatestReminder(owner.id, 'unknown')).toBeNull();
  });
});

describe('mutes', () => {
  it('is idempotent and per person', async () => {
    const a = await person('a@example.org');
    const b = await person('b@example.org');
    await store.muteIssue(a.id, 'issue-1', 'STOPPED');
    await store.muteIssue(a.id, 'issue-1', 'DONE');
    await store.muteIssue(a.id, 'issue-2', 'DONE');
    expect(await store.mutedIssueIds(a.id)).toEqual(new Set(['issue-1', 'issue-2']));
    expect(await store.mutedIssueIds(b.id)).toEqual(new Set());
    expect(await prisma.issueMute.count()).toBe(2);
  });

  it('stores the due date of a Done mute, refreshes it on a repeated Done, and leaves a Stop mute without one', async () => {
    const a = await person('c@example.org');
    await store.muteIssue(a.id, 'issue-1', 'DONE', '2026-10-28');
    await store.muteIssue(a.id, 'issue-2', 'DONE');
    await store.muteIssue(a.id, 'issue-3', 'STOPPED', '2026-10-28');
    await store.muteIssue(a.id, 'issue-1', 'DONE', '2026-11-02');
    await store.muteIssue(a.id, 'issue-3', 'DONE', '2026-11-02');
    const byIssue = new Map((await store.listMutes(a.id)).map((mute) => [mute.issueId, mute]));
    expect(byIssue.get('issue-1')).toEqual({ issueId: 'issue-1', reason: 'DONE', dueDate: '2026-11-02' });
    expect(byIssue.get('issue-2')).toEqual({ issueId: 'issue-2', reason: 'DONE', dueDate: null });
    expect(byIssue.get('issue-3')).toEqual({ issueId: 'issue-3', reason: 'STOPPED', dueDate: null });
  });

  it('removes a mute for good', async () => {
    const a = await person('d@example.org');
    await store.muteIssue(a.id, 'issue-1', 'DONE', '2026-10-28');
    await store.unmuteIssue(a.id, 'issue-1');
    expect(await store.mutedIssueIds(a.id)).toEqual(new Set());
  });
});

describe('seen issues', () => {
  const snapshot = (issueId: string) => ({
    issueId,
    identifier: `OPS-${issueId}`,
    title: 'Order the banners',
    url: 'https://linear.app/example/issue/OPS-9',
    teamName: 'Operations',
  });

  it('marks a person as seeded and records their issues without a snapshot', async () => {
    const owner = await person();
    expect(owner.seededAt).toBeNull();
    await store.seedSeen(owner.id, ['a', 'b'], new Date('2026-10-30T08:00:00Z'));
    await store.seedSeen(owner.id, ['b', 'c'], new Date('2026-10-30T08:05:00Z'));
    expect(await store.seenIssueIds(owner.id)).toEqual(new Set(['a', 'b', 'c']));
    expect((await store.findPersonByEmail(owner.email))!.seededAt).toBeInstanceOf(Date);
    expect(await store.findSnapshot(owner.id, 'a')).toBeNull();
  });

  it('lets exactly one of several simultaneous claims through, and frees the slot on release', async () => {
    const owner = await person();
    const results = await Promise.all(Array.from({ length: 8 }, () => store.claimSeen(owner.id, snapshot('x'))));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.claimSeen(owner.id, snapshot('x'))).toBe(false);
    await store.releaseSeen(owner.id, 'x');
    expect(await store.claimSeen(owner.id, snapshot('x'))).toBe(true);
  });

  it('does not claim an issue that was seeded', async () => {
    const owner = await person();
    await store.seedSeen(owner.id, ['x'], new Date());
    expect(await store.claimSeen(owner.id, snapshot('x'))).toBe(false);
  });

  it('keeps the snapshot of an announcement, for Stop reminding', async () => {
    const owner = await person();
    await store.claimSeen(owner.id, snapshot('x'));
    expect(await store.findSnapshot(owner.id, 'x')).toEqual(snapshot('x'));
  });

  it('prefers the newest delivered reminder as the snapshot', async () => {
    const owner = await person();
    await store.claimSeen(owner.id, { ...snapshot('issue-1'), title: 'Old title' });
    const claim = (await store.claimReminder(reminder(owner.id)))!;
    await store.markReminderSent(claim.id, 1, new Date());
    expect((await store.findSnapshot(owner.id, 'issue-1'))?.title).toBe('Pay the invoice');
  });

  it('forgets issues that are no longer assigned, for that person only', async () => {
    const a = await person('a@example.org');
    const b = await person('b@example.org');
    await store.seedSeen(a.id, ['one', 'two', 'three'], new Date());
    await store.seedSeen(b.id, ['one', 'two'], new Date());
    await store.pruneSeen(a.id, ['two']);
    expect(await store.seenIssueIds(a.id)).toEqual(new Set(['two']));
    expect(await store.seenIssueIds(b.id)).toEqual(new Set(['one', 'two']));
    await store.pruneSeen(a.id, []);
    expect(await store.seenIssueIds(a.id)).toEqual(new Set());
  });

  it('marks one issue seen silently, idempotently', async () => {
    const owner = await person();
    await store.markSeen(owner.id, 'x');
    await store.markSeen(owner.id, 'x');
    expect(await prisma.seenIssue.count()).toBe(1);
  });
});

describe('department boards', () => {
  it('stores and updates the message of a department', async () => {
    expect(await store.getBoard('ops')).toBeNull();
    await store.saveBoard({ departmentKey: 'ops', chatId: -1001000000300, topicId: 11, messageId: 501, contentHash: 'h1', pinned: false }, new Date());
    await store.saveBoard({ departmentKey: 'ops', chatId: -1001000000300, topicId: 11, messageId: 502, contentHash: 'h2', pinned: true }, new Date());
    await store.saveBoard({ departmentKey: 'finance', chatId: -1001000000300, topicId: 12, messageId: 600, contentHash: 'h3', pinned: false }, new Date());
    expect(await store.getBoard('ops')).toEqual({ departmentKey: 'ops', chatId: -1001000000300, topicId: 11, messageId: 502, contentHash: 'h2', pinned: true });
    expect((await store.getBoard('finance'))?.messageId).toBe(600);
  });

  it('starts unpinned, and keeps the flag as saved', async () => {
    await prisma.departmentBoard.create({
      data: { departmentKey: 'legacy', chatId: BigInt(-1001000000300), topicId: 13, messageId: 7, contentHash: 'h' },
    });
    expect((await store.getBoard('legacy'))?.pinned).toBe(false);
    await store.saveBoard({ departmentKey: 'legacy', chatId: -1001000000300, topicId: 13, messageId: 7, contentHash: 'h', pinned: true }, new Date());
    expect((await store.getBoard('legacy'))?.pinned).toBe(true);
  });
});

describe('snoozes', () => {
  it('schedules one reminder per person and issue, replaces it, lists those due and deletes them', async () => {
    const owner = await person();
    const other = await person('bek@example.org');
    await store.scheduleSnooze(owner.id, 'i1', '2026-10-29');
    await store.scheduleSnooze(owner.id, 'i1', '2026-10-30');
    await store.scheduleSnooze(owner.id, 'i2', '2026-10-28');
    await store.scheduleSnooze(other.id, 'i1', '2026-10-29');

    expect(await store.listSnoozes(owner.id, '2026-10-29')).toEqual([{ personId: owner.id, issueId: 'i2', sendOn: '2026-10-28' }]);
    expect((await store.listSnoozes(owner.id, '2026-10-30')).map((s) => `${s.issueId}@${s.sendOn}`)).toEqual(['i2@2026-10-28', 'i1@2026-10-30']);
    await store.deleteSnooze(owner.id, 'i1');
    expect((await store.listSnoozes(owner.id, '2099-01-01')).map((s) => s.issueId)).toEqual(['i2']);
    expect(await store.listSnoozes(other.id, '2099-01-01')).toHaveLength(1);
  });

  it('goes with the person', async () => {
    const owner = await person();
    await store.scheduleSnooze(owner.id, 'i1', '2026-10-29');
    await prisma.reminderPerson.delete({ where: { id: owner.id } });
    expect(await prisma.snooze.count()).toBe(0);
  });

  it('keeps a SNOOZE reminder of the same issue on different days apart', async () => {
    const owner = await person();
    expect(await store.claimReminder(reminder(owner.id, { kind: 'SNOOZE', dueDate: '2026-10-29' }))).not.toBeNull();
    expect(await store.claimReminder(reminder(owner.id, { kind: 'SNOOZE', dueDate: '2026-10-29' }))).toBeNull();
    expect(await store.claimReminder(reminder(owner.id, { kind: 'SNOOZE', dueDate: '2026-10-30' }))).not.toBeNull();
  });
});

describe('honks', () => {
  const chat = -1001000000300;
  const honk = (owner: string, over: Partial<Parameters<typeof store.recordHonk>[0]> = {}) => ({
    chatId: chat,
    messageId: 100,
    personId: owner,
    issueId: 'i1',
    kind: 'DUE' as const,
    identifier: 'OPS-1',
    title: 'Book the hall',
    url: 'https://linear.app/example/issue/OPS-1',
    postedAt: new Date('2026-10-28T08:00:00.000Z'),
    ...over,
  });

  it('records a live honk, lists it by person and issue, and moves it live, handled, gone, each step once', async () => {
    const owner = await person();
    await store.recordHonk(honk(owner.id));
    await store.recordHonk(honk(owner.id, { messageId: 101, issueId: 'i2', kind: 'NEW_TASK' }));

    expect((await store.listLiveHonks(owner.id, 'i1')).map((h) => [h.messageId, h.kind, h.state])).toEqual([[100, 'DUE', 'live']]);
    expect(await store.listAllLiveHonks()).toHaveLength(2);

    const removeAfter = new Date('2026-10-29T08:00:00.000Z');
    expect(await store.markHonkHandled(chat, 100, removeAfter)).toBe(true);
    expect(await store.markHonkHandled(chat, 100, removeAfter)).toBe(false);
    expect(await store.markHonkHandled(chat, 999, removeAfter)).toBe(false);
    expect(await store.listAllLiveHonks()).toHaveLength(1);
    expect(await store.listHandledHonksDue(new Date('2026-10-29T07:59:00.000Z'))).toEqual([]);
    expect((await store.listHandledHonksDue(removeAfter)).map((h) => [h.messageId, h.state, h.removeAfter])).toEqual([[100, 'handled', removeAfter]]);

    expect(await store.markHonkGone(chat, 100)).toBe(true);
    expect(await store.markHonkGone(chat, 100)).toBe(false);
    expect(await store.listHandledHonksDue(removeAfter)).toEqual([]);
  });

  it('forgets gone honks after a while, and a re-recorded message starts live again', async () => {
    const owner = await person();
    await store.recordHonk(honk(owner.id));
    await store.markHonkGone(chat, 100);
    await store.purgeGoneHonks(new Date('2026-10-28T07:00:00.000Z'));
    expect(await prisma.honk.count()).toBe(1);
    await store.purgeGoneHonks(new Date('2026-10-29T00:00:00.000Z'));
    expect(await prisma.honk.count()).toBe(0);

    await store.recordHonk(honk(owner.id));
    await store.markHonkHandled(chat, 100, new Date('2026-10-29T08:00:00.000Z'));
    await store.recordHonk(honk(owner.id));
    expect((await store.listLiveHonks(owner.id, 'i1'))[0]!.removeAfter).toBeNull();
  });
});

describe('pauses', () => {
  it('stores the end of a pause and clears it once, optionally only when it is still the expected instant', async () => {
    const owner = await person();
    expect(owner.pausedUntil).toBeNull();
    const until = new Date('2026-11-04T08:00:00.000Z');
    await store.setPause(owner.id, until);
    expect((await store.findPersonByEmail(owner.email))?.pausedUntil).toEqual(until);

    expect(await store.clearPause(owner.id, new Date('2026-11-05T08:00:00.000Z'))).toBe(false);
    expect(await store.clearPause(owner.id, until)).toBe(true);
    expect(await store.clearPause(owner.id, until)).toBe(false);
    expect(await store.clearPause(owner.id)).toBe(false);
    await store.setPause(owner.id, until);
    expect(await store.clearPause(owner.id)).toBe(true);
    expect((await store.findPersonByEmail(owner.email))?.pausedUntil).toBeNull();
  });
});

describeEmailChange(() => Promise.resolve(store));

describe('a changed e-mail and a reminder claimed at the same moment', () => {
  /** Resolves once `count` queries on this database wait for a lock. */
  async function waiting(count: number): Promise<void> {
    await expect
      .poll(async () => (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n, { timeout: 10_000 })
      .toBe(count);
  }

  it('both come through: the move is made and the slot is held once', async () => {
    const now = new Date('2026-10-28T10:00:00.000Z');
    const entry = (await store.insertRegisterPerson({ name: 'Nilufar Example', telegramId: 7301, email: 'old@example.org', source: 'card', now }))!;
    const old = await person('old@example.org');
    const kept = await person('new@example.org');
    await store.claimReminder(reminder(old.id));
    await store.scheduleSnooze(old.id, 'issue-2', '2026-10-29');
    const actionId = randomUUID();
    await store.createPending({ id: actionId, telegramUserId: 5, chatId: -1001000000300, kind: 'update_person', payload: {}, createdAt: now, expiresAt: new Date(now.getTime() + 600_000) });
    await store.claimPending(actionId, now);

    // The row lock on the snooze holds the move halfway, with its own locks taken.
    let change: Promise<unknown> = Promise.resolve();
    let claim: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS "one" FROM "snoozes" WHERE "person_id" = ${old.id}::uuid FOR UPDATE`;
      change = store.applyRegisterChange({ actionId, personId: entry.id, before: { email: 'old@example.org' }, after: { email: 'new@example.org' }, updatedBy: 5, now, stateKeptFor: [] }).catch((error: unknown) => error);
      await waiting(1);
      claim = store.claimReminder(reminder(kept.id)).catch((error: unknown) => error);
      await waiting(2);
    }, { timeout: 20_000 });

    expect(await Promise.all([change, claim])).toEqual(['done', null]);
    expect(await prisma.sentReminder.findMany({ select: { personId: true, issueId: true } })).toEqual([{ personId: kept.id, issueId: 'issue-1' }]);
  });
});

describe('removing a person', () => {
  it('removes their reminders and mutes with them', async () => {
    const owner = await person();
    await store.claimReminder(reminder(owner.id));
    await store.muteIssue(owner.id, 'issue-1', 'STOPPED');
    await store.markSeen(owner.id, 'issue-1');
    await prisma.reminderPerson.delete({ where: { id: owner.id } });
    expect(await prisma.sentReminder.count()).toBe(0);
    expect(await prisma.issueMute.count()).toBe(0);
    expect(await prisma.seenIssue.count()).toBe(0);
  });
});

describe('the once-per-day reminder run', () => {
  const key = 'reminders:2026-10-28';

  it('is one job-run row: claimed once, retried only after a failure, finished for good', async () => {
    const at = new Date('2026-10-28T08:00:00.000Z');
    expect(await store.claimJobRun(key, at)).toBe(true);
    expect(await store.claimJobRun(key, at)).toBe(false);
    expect(await store.retryJobRun(key, at)).toBe(false); // running: never touched
    await store.failJobRun(key);
    expect(await store.retryJobRun(key, at)).toBe(true);
    await store.finishJobRun(key, at);
    expect(await store.claimJobRun(key, at)).toBe(false);
    expect(await store.retryJobRun(key, at)).toBe(false);
    expect((await prisma.jobRun.findUnique({ where: { key } }))?.status).toBe('finished');
  });
});

describe('tasks for several people', () => {
  const at = new Date('2026-10-28T08:00:00.000Z');
  const task = { issueId: 'DE:main', askerId: 7003, identifier: 'OPS-20', title: 'Prepare the hall', url: 'https://linear.app/example/issue/OPS-20', passed: { title: 'Prepare the hall', dueDate: '2026-11-03', labelIds: ['DE:lead'] }, createdAt: at };

  it('gives the post and the line to the asker each to one of two who ask at once, until it is given back', async () => {
    await store.addSharedTask(task);
    await store.addSharedTask({ ...task, askerId: 1 });

    expect((await Promise.all([store.claimSharedPost('DE:main', -1001), store.claimSharedPost('DE:main', -1001)])).sort()).toEqual([false, true]);
    expect((await Promise.all([store.claimSharedTold('DE:main', at), store.claimSharedTold('DE:main', at)])).sort()).toEqual([false, true]);
    expect(await store.listOpenSharedTasks()).toEqual([]);

    await store.releaseSharedPost('DE:main');
    await store.releaseSharedTold('DE:main');
    expect(await store.listOpenSharedTasks()).toEqual([{ ...task, chatId: null, messageId: null, postKind: null, postDay: null, postDue: null, oldChatId: null, oldMessageId: null, closedAt: null, askerToldAt: null }]);
    expect(await store.claimSharedPost('DE:main', -1001)).toBe(true);
    await store.setSharedPostMessage('DE:main', 41);
    // A post that arrived is never given back.
    await store.releaseSharedPost('DE:main');
    expect(await store.getSharedTask('DE:main')).toMatchObject({ chatId: -1001, messageId: 41 });
  });

  it('keeps a reminder as the post of a task, with its days and the message it replaced until that one is gone', async () => {
    await store.addSharedTask(task);
    await store.addSharedTask({ ...task, issueId: 'DE:other' });
    await store.setSharedReminder('DE:main', { chatId: -1001000000300, messageId: 42, kind: 'OVERDUE', day: '2026-11-04', dueDate: '2026-11-03' }, { chatId: -1001000000300, messageId: 41 });

    const post = { chatId: -1001000000300, messageId: 42, postKind: 'OVERDUE', postDay: '2026-11-04', postDue: '2026-11-03' };
    expect(await store.findSharedTasks(['DE:main', 'DE:none'])).toEqual([{ ...task, ...post, oldChatId: -1001000000300, oldMessageId: 41, closedAt: null, askerToldAt: null }]);
    expect(await store.findSharedTasks([])).toEqual([]);

    await store.clearSharedReplaced('DE:main');

    expect(await store.getSharedTask('DE:main')).toMatchObject({ ...post, oldChatId: null, oldMessageId: null });
    expect(await store.getSharedTask('DE:other')).toMatchObject({ messageId: null, postKind: null });
  });

  it('keeps what the parts were last given of the main task', async () => {
    await store.addSharedTask(task);

    await store.setSharedPassed('DE:main', { title: 'Prepare the big hall', dueDate: null, labelIds: [] });

    expect((await store.getSharedTask('DE:main'))?.passed).toEqual({ title: 'Prepare the big hall', dueDate: null, labelIds: [] });
  });

  it('forgets a task only once it is over and its main task was closed before the given time, counted from the first time it was seen closed', async () => {
    await store.addSharedTask(task);
    await store.addSharedTask({ ...task, issueId: 'DE:open' });
    await store.addSharedTask({ ...task, issueId: 'DE:parts-open' });
    await store.claimSharedTold('DE:main', at);
    await store.closeSharedTask('DE:main', at);
    await store.closeSharedTask('DE:main', new Date(at.getTime() + 60_000));
    // Set to done by hand: the asker was not told, so its parts are still waited for.
    await store.closeSharedTask('DE:parts-open', at);

    expect(await store.purgeSharedTasks(at)).toBe(0);
    expect(await store.purgeSharedTasks(new Date(at.getTime() + 1))).toBe(1);
    expect(await store.getSharedTask('DE:main')).toBeNull();
    expect(await store.getSharedTask('DE:open')).not.toBeNull();
    expect(await store.getSharedTask('DE:parts-open')).not.toBeNull();
  });

  it('stores what a card has made only while it runs', async () => {
    const id = randomUUID();
    await store.createPending({ id, telegramUserId: 7003, chatId: 7003, kind: 'linear_batch', payload: { main: {} }, createdAt: at, expiresAt: new Date(at.getTime() + 1000) });

    expect(await store.keepPayload(id, { main: { made: { id: 'DE:main' } } })).toBe(false);
    await store.claimPending(id, at);
    expect(await store.keepPayload(id, { main: { made: { id: 'DE:main' } } })).toBe(true);

    expect((await store.getPending(id))?.payload).toEqual({ main: { made: { id: 'DE:main' } } });
  });

  it('knows a card that may still make a part: one that waits with the main task made until it expires, or runs', async () => {
    const card = (id: string, payload: unknown, telegramUserId = 7003) =>
      store.createPending({ id, telegramUserId, chatId: telegramUserId, kind: 'linear_batch', payload, createdAt: at, expiresAt: new Date(at.getTime() + 1000) });
    const [waits, running, other] = [randomUUID(), randomUUID(), randomUUID()];
    await card(waits, { main: { made: { id: 'DE:main' } } });
    await card(other, { main: { made: { id: 'DE:main' } } }, 1);

    expect(await store.partsCardOpen(7003, 'DE:main', new Date(at.getTime() + 999))).toBe(true);
    expect(await store.partsCardOpen(7003, 'DE:main', new Date(at.getTime() + 1000))).toBe(false);
    expect(await store.partsCardOpen(7003, 'DE:else', at)).toBe(false);

    // A first press has not noted its main task in the card yet.
    await card(running, { main: {} });
    await store.claimPending(running, at);
    expect(await store.partsCardOpen(7003, 'DE:else', at)).toBe(true);
    await store.finishPending(running, 'done', at);
    expect(await store.partsCardOpen(7003, 'DE:else', at)).toBe(false);
  });
});
