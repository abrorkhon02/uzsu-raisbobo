import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NewReminder } from '../../src/reminders/types';
import type { RegisterPerson, Store } from '../../src/store/types';

const NOW = new Date('2026-10-28T10:00:00.000Z');
const TELEGRAM_ID = 7301;
const OLD = 'nilufar@example.org';
const NEW = 'nilufar.new@example.org';
const GROUP_CHAT = -1001000000300;

function reminder(personId: string, issueId: string, messageId: number): NewReminder & { messageId: number } {
  return {
    id: randomUUID(),
    issueId,
    identifier: 'OPS-1',
    title: 'Book the hall',
    url: 'https://linear.app/example/issue/OPS-1',
    teamName: 'Operations',
    kind: 'DUE',
    dueDate: '2026-10-28',
    personId,
    chatId: TELEGRAM_ID,
    messageId,
  };
}

/** What a changed e-mail of a register entry does to the person's reminder state; the same for both stores. */
export function describeEmailChange(open: () => Promise<Store>): void {
  describe('a changed e-mail of a register entry', () => {
    let store: Store;
    let entry: RegisterPerson;

    beforeEach(async () => {
      store = await open();
      entry = (await store.insertRegisterPerson({ name: 'Nilufar Example', telegramId: TELEGRAM_ID, email: OLD, source: 'card', now: NOW }))!;
    });

    async function changeEmail(over: { before?: string; stateKeptFor?: readonly number[] } = {}): Promise<string> {
      const actionId = randomUUID();
      await store.createPending({ id: actionId, telegramUserId: 5, chatId: GROUP_CHAT, kind: 'update_person', payload: {}, createdAt: NOW, expiresAt: new Date(NOW.getTime() + 600_000) });
      await store.claimPending(actionId, NOW);
      const { before = OLD, ...rest } = over;
      return store.applyRegisterChange({ actionId, personId: entry.id, before: { email: before }, after: { email: 'Nilufar.New@Example.org' }, updatedBy: 5, now: NOW, ...rest });
    }

    /** One of everything under the e-mail, about `issueId`; the group message and the private one are `messageId` and the next. */
    async function fill(email: string, issueId: string, messageId: number): Promise<string> {
      const { id } = await store.ensurePerson(email);
      await store.muteIssue(id, issueId, 'STOPPED');
      await store.scheduleSnooze(id, issueId, '2026-10-29');
      await store.claimSeen(id, { issueId, identifier: 'OPS-1', title: 'Book the hall', url: 'https://linear.app/example/issue/OPS-1', teamName: 'Operations' });
      await store.recordAnnouncement(id, issueId, GROUP_CHAT, messageId);
      const sent = reminder(id, issueId, messageId + 1);
      await store.claimReminder(sent);
      await store.markReminderSent(sent.id, sent.messageId, NOW);
      await store.recordHonk({ chatId: GROUP_CHAT, messageId, personId: id, issueId, kind: 'DUE', identifier: 'OPS-1', title: 'Book the hall', url: 'https://linear.app/example/issue/OPS-1', postedAt: NOW });
      return id;
    }

    it('takes the pause, mutes, snoozes, seen issues, sent reminders and honks to the new e-mail', async () => {
      const old = await fill(OLD, 'i1', 100);
      await store.setPause(old, new Date('2026-11-04T08:00:00.000Z'));
      await store.seedSeen(old, [], new Date('2026-10-01T08:00:00.000Z'));

      expect(await changeEmail()).toBe('done');

      expect(await store.findPersonByEmail(OLD)).toBeNull();
      const person = (await store.findPersonByEmail(NEW))!;
      expect(person).toMatchObject({ email: 'nilufar.new@example.org', pausedUntil: new Date('2026-11-04T08:00:00.000Z'), seededAt: new Date('2026-10-01T08:00:00.000Z') });
      expect(await store.listMutes(person.id)).toEqual([{ issueId: 'i1', reason: 'STOPPED', dueDate: null }]);
      expect((await store.listSnoozes(person.id, '2026-10-29')).map((snooze) => snooze.issueId)).toEqual(['i1']);
      expect([...(await store.seenIssueIds(person.id))]).toEqual(['i1']);
      expect((await store.listMessageReminders(person.id, TELEGRAM_ID, 101)).map((sent) => sent.issueId)).toEqual(['i1']);
      expect((await store.listLiveHonks(person.id, 'i1')).map((honk) => honk.messageId)).toEqual([100]);
      expect((await store.listPeople()).map((row) => row.email)).toEqual(['nilufar.new@example.org']);
    });

    it('joins the state the new e-mail already has: the later pause, and of each issue what the new one does not hold', async () => {
      const old = await fill(OLD, 'both', 100);
      await fill(OLD, 'old-only', 110);
      const kept = await fill(NEW, 'both', 200);
      // What clashes differs, so the test sees whose value stands.
      await store.unmuteIssue(kept, 'both');
      await store.muteIssue(kept, 'both', 'DONE', '2026-10-30');
      await store.scheduleSnooze(kept, 'both', '2026-10-31');
      await store.setPause(old, new Date('2026-11-04T08:00:00.000Z'));
      await store.setPause(kept, new Date('2026-11-01T08:00:00.000Z'));
      await store.seedSeen(old, [], new Date('2026-10-01T08:00:00.000Z'));

      expect(await changeEmail()).toBe('done');

      expect((await store.listPeople()).map((row) => row.email)).toEqual(['nilufar.new@example.org']);
      const person = (await store.findPersonByEmail(NEW))!;
      expect(person).toMatchObject({ pausedUntil: new Date('2026-11-04T08:00:00.000Z'), seededAt: new Date('2026-10-01T08:00:00.000Z') });
      expect((await store.listMutes(person.id)).sort((a, b) => a.issueId.localeCompare(b.issueId))).toEqual([
        { issueId: 'both', reason: 'DONE', dueDate: '2026-10-30' },
        { issueId: 'old-only', reason: 'STOPPED', dueDate: null },
      ]);
      expect((await store.listSnoozes(person.id, '2026-12-31')).map(({ issueId, sendOn }) => [issueId, sendOn])).toEqual([['old-only', '2026-10-29'], ['both', '2026-10-31']]);
      expect([...(await store.seenIssueIds(person.id))].sort()).toEqual(['both', 'old-only']);
      expect(await store.listMessageReminders(person.id, TELEGRAM_ID, 101)).toEqual([]);
      expect((await store.listMessageReminders(person.id, TELEGRAM_ID, 111)).map((sent) => sent.issueId)).toEqual(['old-only']);
      expect((await store.listMessageReminders(person.id, TELEGRAM_ID, 201)).map((sent) => sent.issueId)).toEqual(['both']);
      expect((await store.listAllLiveHonks()).map((honk) => [honk.messageId, honk.personId === person.id]).sort()).toEqual([[100, true], [110, true], [200, true]]);
    });

    it('keeps a later pause of the new e-mail', async () => {
      await store.setPause((await store.ensurePerson(OLD)).id, new Date('2026-11-01T08:00:00.000Z'));
      await store.setPause((await store.ensurePerson(NEW)).id, new Date('2026-11-04T08:00:00.000Z'));

      expect(await changeEmail()).toBe('done');

      expect((await store.findPersonByEmail(NEW))!.pausedUntil).toEqual(new Date('2026-11-04T08:00:00.000Z'));
    });

    it('leaves the state of a person of config/people.json under that file\'s e-mail', async () => {
      const old = await fill(OLD, 'i1', 100);

      expect(await changeEmail({ stateKeptFor: [TELEGRAM_ID] })).toBe('done');

      expect((await store.getRegisterPerson(entry.id))!.email).toBe('nilufar.new@example.org');
      expect((await store.listPeople()).map(({ id, email }) => ({ id, email }))).toEqual([{ id: old, email: 'nilufar@example.org' }]);
      expect(await store.listMutes(old)).toEqual([{ issueId: 'i1', reason: 'STOPPED', dueDate: null }]);
    });

    it('moves nothing when the card is refused', async () => {
      await fill(OLD, 'i1', 100);

      expect(await changeEmail({ before: 'someone@example.org' })).toBe('stale');

      expect((await store.listPeople()).map((row) => row.email)).toEqual(['nilufar@example.org']);
    });
  });
}
