import { afterAll, describe, expect, it } from 'vitest';
import {
  createHarness,
  doorLeaks,
  downtime,
  GROUP_ID,
  HOUR,
  join,
  leave,
  memberOf,
  MINUTE,
  press,
  restart,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../helpers/doorHarness';
import { specReminder, specThanks, specTombstone, specWelcome, specWelcomeBack } from '../helpers/doorSpec';
import { chatMemberUpdate } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DAY = 24 * HOUR;
const FOREVER = new Date('9999-12-31T00:00:00.000Z');
const CANT_DELETE = "Bad Request: message can't be deleted";
const CANT_EDIT = "Bad Request: message can't be edited";

/** I1 as an assertion, plus no payload problem on any call. */
async function expectClean(h: Harness): Promise<void> {
  expect(await doorLeaks(h)).toEqual([]);
  expect(h.tg.payloadErrors).toEqual([]);
}

const ledger = (h: Harness) => h.store.dueDeletions(FOREVER);
const rejoin = (h: Harness, who = TG.amina) => h.send(chatMemberUpdate(GROUP_ID, who, 'left', 'member'));
const sentIds = (h: Harness) => h.tg.messagesTo(GROUP_ID).map((c) => c.messageId!);

describe('the hand-over from open to due (I2)', () => {
  it('1: a leave whose store write fails changes nothing, and the next leave signal cleans up', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.failStore('markMemberLeft');

    await leave(h, TG.amina);

    expect((await memberOf(h, TG.amina)).leftAt).toBeNull();
    expect(h.tg.calls.filter((c) => c.method === 'deleteMessage' || c.method === 'editMessageText')).toEqual([]);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toHaveLength(1);
    await expectClean(h);

    await leave(h, TG.amina);

    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    await expectClean(h);
  });

  it('2: a leave whose welcome delete fails keeps a ledger row, and the next sweep deletes the welcome', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.failNext('deleteMessage', 500, 'Internal Server Error');

    await leave(h, TG.amina);

    expect(await h.store.findDeletion(welcome.messageId)).toMatchObject({ userId: TG.amina.id, thanksUntil: null });
    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });

  it('3: the same, with a restart between the leave and the sweep', async () => {
    const first = await createHarness();
    const welcome = await join(first, TG.amina);
    first.tg.failNext('deleteMessage', 500, 'Internal Server Error');
    await leave(first, TG.amina);

    const second = await restart(first);
    await second.advance(MINUTE);

    expect(second.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    expect(await ledger(second)).toEqual([]);
    await expectClean(second);
  });

  it('4: a Done whose store write fails changes nothing, and the next press works', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.failStore('markMemberDone');

    await press(h, TG.amina, welcome);

    expect((await memberOf(h, TG.amina)).doneAt).toBeNull();
    expect(h.tg.callsOf('editMessageText')).toEqual([]);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toHaveLength(1);
    await expectClean(h);

    await press(h, TG.amina, welcome);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('@aminak'));
    await expectClean(h);
  });

  it('5: a Done whose delete of the other message fails removes it at the next sweep', async () => {
    const h = await createHarness({ reminderHours: 24 });
    const welcome = await join(h, TG.amina);
    await h.advance(24 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);
    h.tg.failNext('deleteMessage', 500, 'Internal Server Error');

    await press(h, TG.amina, welcome);

    expect(h.tg.message(GROUP_ID, reminder.messageId).buttons).toHaveLength(1);
    expect(await h.store.findDeletion(reminder.messageId)).not.toBeNull();
    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
    await expectClean(h);
  });

  it('6: a goodbye whose store write fails is deleted at once', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    h.failStore('scheduleDeletion');

    await leave(h, TG.amina);

    const goodbye = sentIds(h).at(-1)!;
    expect(goodbye).not.toBe(welcome.messageId);
    expect(h.tg.isDeleted(GROUP_ID, goodbye)).toBe(true);
    await expectClean(h);
  });

  it('7: a reminder whose id cannot be stored is deleted, and the next sweep sends one reminder', async () => {
    const h = await createHarness();
    await join(h, TG.amina);
    h.failStore('setMemberReminderMessage');

    await h.advance(48 * HOUR);

    const failed = sentIds(h).at(-1)!;
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
    expect(h.tg.isDeleted(GROUP_ID, failed)).toBe(true);

    await h.advance(MINUTE);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(3);
    const reminders = h.tg.visible(GROUP_ID).filter((m) => m.html === specReminder('@aminak') && m.buttons.length === 1);
    expect(reminders).toHaveLength(1);
    await expectClean(h);
  });

  it('8: a welcome whose row cannot be saved and whose delete fails gets a ledger row, and the next sweep deletes it', async () => {
    const h = await createHarness();
    h.failStore('saveMemberJoin');
    h.tg.failNext('deleteMessage', 500, 'Internal Server Error');

    await rejoin(h);

    const orphan = sentIds(h).at(-1)!;
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
    expect(await h.store.findDeletion(orphan)).toMatchObject({ userId: TG.amina.id });
    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, orphan)).toBe(true);
    await expectClean(h);
  });
});

describe('the exits of the ledger (I3)', () => {
  it('9: a message removed by someone else drops its row with no tombstone edit', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.markGone(GROUP_ID, welcome.messageId);

    await leave(h, TG.amina);

    expect(await ledger(h)).toEqual([]);
    expect(h.tg.calls.filter((c) => c.method === 'editMessageText')).toEqual([]);
    await expectClean(h);
  });

  it('10: a copied message with no owner that cannot be deleted or edited is dropped and logged as abandoned', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await h.store.scheduleDeletion({ messageId: welcome.messageId, userId: null, thanksUntil: null, deleteAt: h.now.value });
    h.tg.failNext('deleteMessage', 400, CANT_DELETE);
    h.tg.failNext('editMessageText', 400, CANT_EDIT);

    await h.advance(MINUTE);

    expect(await ledger(h)).toEqual([]);
    expect(h.logs.join('')).toContain('door_cleanup_abandoned');
    expect(h.tg.payloadErrors).toEqual([]);
  });

  it('10b: an own message that cannot be deleted or edited stays in the ledger and is tried again in 24 hours', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.failNext('deleteMessage', 400, CANT_DELETE);
    h.tg.failNext('editMessageText', 400, CANT_EDIT);
    const leftAt = h.now.value.getTime();

    await leave(h, TG.amina);

    expect((await h.store.findDeletion(welcome.messageId))?.deleteAt.getTime()).toBe(leftAt + DAY);
    expect(h.logs.join('')).not.toContain('door_cleanup_abandoned');
    expect(h.logs.join('')).toContain('tombstone_failed');

    await h.advance(DAY);

    expect(await ledger(h)).toEqual([]);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    await expectClean(h);
  });

  it('11: a 403 on both calls keeps the row for 24 hours, then settles it', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.failNext('deleteMessage', 403, 'Forbidden: bot is not a member of the supergroup chat');
    h.tg.failNext('editMessageText', 403, 'Forbidden: bot is not a member of the supergroup chat');
    const leftAt = h.now.value.getTime();

    await leave(h, TG.amina);

    const row = await h.store.findDeletion(welcome.messageId);
    expect(row?.deleteAt.getTime()).toBe(leftAt + DAY);
    const cleanupCalls = () => h.tg.calls.filter((c) => c.method === 'deleteMessage' || c.method === 'editMessageText').length;
    const before = cleanupCalls();
    await h.advance(MINUTE);
    expect(cleanupCalls()).toBe(before);
    expect(await h.store.findDeletion(welcome.messageId)).not.toBeNull();

    await h.advance(DAY);

    expect(await ledger(h)).toEqual([]);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    await expectClean(h);
  });

  it('12: a refused delete and a failed edit keep the row, and the next sweep shows the tombstone', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await h.advance(48 * HOUR);
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');

    await leave(h, TG.amina);

    expect(await h.store.findDeletion(welcome.messageId)).not.toBeNull();
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toHaveLength(1);

    await h.advance(MINUTE);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });

  it('13: an unknown 400 on the edit keeps the row for 24 hours', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await h.advance(48 * HOUR);
    h.tg.failNext('editMessageText', 400, 'Bad Request: something nobody has seen');
    const leftAt = h.now.value.getTime();

    await leave(h, TG.amina);

    expect((await h.store.findDeletion(welcome.messageId))?.deleteAt.getTime()).toBe(leftAt + DAY);
    const editsBefore = h.tg.calls.filter((c) => c.method === 'editMessageText').length;
    await h.advance(MINUTE);
    expect(h.tg.calls.filter((c) => c.method === 'editMessageText')).toHaveLength(editsBefore);

    await h.advance(DAY);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });
});

describe('downtime of any length (I4)', () => {
  it('14: a thanks line becomes the tombstone after 72 hours of downtime', async () => {
    const first = await createHarness();
    const welcome = await join(first, TG.amina);
    await press(first, TG.amina, welcome);

    const h = await downtime(first, 72 * HOUR);
    await h.advance(0);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });

  it('15: a welcome-back line and a goodbye line become tombstones after 72 hours of downtime', async () => {
    const first = await createHarness();
    const welcome = await join(first, TG.amina);
    await press(first, TG.amina, welcome);
    await leave(first, TG.amina);
    await rejoin(first);
    const [goodbye, back] = sentIds(first).slice(-2) as [number, number];
    expect(first.tg.message(GROUP_ID, back).html).toBe(specWelcomeBack('@aminak'));

    const h = await downtime(first, 72 * HOUR);
    await h.advance(0);

    expect(h.tg.message(GROUP_ID, goodbye).html).toBe(specTombstone);
    expect(h.tg.message(GROUP_ID, back).html).toBe(specTombstone);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });

  it('16: a failed thanks edit and 72 hours of downtime turn the welcome with its live button into the tombstone', async () => {
    const first = await createHarness();
    const welcome = await join(first, TG.amina);
    first.tg.failNext('editMessageText', 500, 'Internal Server Error');
    await press(first, TG.amina, welcome);
    expect(first.tg.message(GROUP_ID, welcome.messageId).buttons).toHaveLength(1);

    const h = await downtime(first, 72 * HOUR);
    await h.advance(0);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);
    await expectClean(h);
  });

  it('17: a member who leaves 72 hours after joining has the old welcome tombstoned and the fresh reminder deleted', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await h.advance(48 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);
    await h.advance(24 * HOUR);

    await leave(h, TG.amina);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
    await expectClean(h);
  });

  it('18a: a delete one millisecond before 48 hours succeeds', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.now.value = new Date(h.now.value.getTime() + 48 * HOUR - 1);

    await leave(h, TG.amina);

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    await expectClean(h);
  });

  it('18b: a delete at exactly 48 hours is refused and the message becomes the tombstone', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.now.value = new Date(h.now.value.getTime() + 48 * HOUR);

    await leave(h, TG.amina);

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);
    expect(h.tg.calls.filter((c) => c.method === 'deleteMessage' && c.failed)).toHaveLength(1);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    await expectClean(h);
  });

  it('19: a restart shares the chat and continues the id range', async () => {
    const first = await createHarness();
    const welcome = await join(first, TG.amina);

    const second = await restart(first);

    expect(second.tg.visible(GROUP_ID).map((m) => m.messageId)).toEqual([welcome.messageId]);
    const next = await join(second, TG.bek);
    expect(next.messageId).toBeGreaterThan(welcome.messageId);
    expect(second.tg.visible(GROUP_ID)).toHaveLength(2);
    await expectClean(second);
  });
});

describe('one thanks line (I5)', () => {
  it('20: a failed thanks edit and a failed delete at 47 hours never end in a thanks line after the time', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');
    await press(h, TG.amina, welcome);
    h.tg.failNext('deleteMessage', 500, 'Internal Server Error');
    await h.advance(47 * HOUR);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);
    h.now.value = new Date(h.now.value.getTime() + MINUTE);

    await press(h, TG.amina, welcome);

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    expect(h.tg.callsOf('editMessageText')).toEqual([]);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });

  it('21: a repeat press before the time heals a failed thanks edit, and the thanks appears once', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');
    await press(h, TG.amina, welcome);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).not.toBe(specThanks('@aminak'));

    await press(h, TG.amina, welcome);
    await press(h, TG.amina, welcome);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('@aminak'));
    expect(h.tg.callsOf('editMessageText')).toHaveLength(1);
    await expectClean(h);
  });

  it('22: a member with a ledger row is not purged, and is purged once the row settles', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    await h.store.scheduleDeletion({ messageId: 9999, userId: TG.amina.id, thanksUntil: null, deleteAt: new Date(h.now.value.getTime() + 400 * DAY) });

    await h.advance(91 * DAY);
    expect(await h.store.findMember(TG.amina.id)).not.toBeNull();
    await rejoin(h);
    const back = h.tg.latestShown(GROUP_ID);
    expect(back.html).toBe(specWelcomeBack('@aminak'));
    await leave(h, TG.amina);
    await h.advance(91 * DAY);
    expect(await h.store.findMember(TG.amina.id)).not.toBeNull();

    await h.store.removeDeletion(9999);
    await h.advance(MINUTE);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();

    await rejoin(h);
    expect(h.tg.latestShown(GROUP_ID).html).toBe(specWelcome('@aminak'));
    await expectClean(h);
  });

  it('23: Done, downtime, a leave, a purge and a rejoin leave exactly one thanks line', async () => {
    const first = await createHarness();
    const original = await join(first, TG.amina);
    await press(first, TG.amina, original);
    const h = await downtime(first, 72 * HOUR);
    await h.advance(0);
    expect(h.tg.message(GROUP_ID, original.messageId).html).toBe(specTombstone);
    await leave(h, TG.amina);

    await h.advance(91 * DAY);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
    await rejoin(h);
    const fresh = h.tg.latestShown(GROUP_ID);
    expect(fresh.html).toBe(specWelcome('@aminak'));
    await press(h, TG.amina, fresh);

    const thanks = h.tg.visible(GROUP_ID).filter((m) => m.html === specThanks('@aminak'));
    expect(thanks.map((m) => m.messageId)).toEqual([fresh.messageId]);
    expect(h.tg.message(GROUP_ID, original.messageId).html).toBe(specTombstone);
    await expectClean(h);
  });
});

describe('the thanks cutoff is not the retry time (I5)', () => {
  it('24: backoff at hour 49 and a repeat press never produce a thanks line', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    const joinedAt = h.now.value.getTime();
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');
    await press(h, TG.amina, welcome);
    h.tg.failNext('deleteMessage', 400, CANT_DELETE);
    h.tg.failNext('editMessageText', 400, 'Bad Request: something nobody has seen');

    await h.advance(49 * HOUR);

    const row = await h.store.findDeletion(welcome.messageId);
    expect(row?.deleteAt.getTime()).toBe(joinedAt + 49 * HOUR + DAY);
    expect(row?.thanksUntil?.getTime()).toBe(joinedAt + 47 * HOUR);
    await press(h, TG.amina, welcome);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(h.tg.visible(GROUP_ID).filter((m) => m.html === specThanks('@aminak'))).toEqual([]);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });

  it('25: a clock that passes the cutoff between the Done write and the edit sends no thanks', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    const cutoff = h.now.value.getTime() + 47 * HOUR;
    h.now.value = new Date(cutoff - 1000);
    h.onStore('markMemberDone', () => {
      h.now.value = new Date(cutoff);
    });

    await press(h, TG.amina, welcome);

    expect(h.tg.callsOf('editMessageText')).toEqual([]);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    expect(await ledger(h)).toEqual([]);
    await expectClean(h);
  });
});

describe('a welcome back that cannot be saved (I1)', () => {
  it('26: a failed save, a failed delete and a failed ledger write still end in the tombstone', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    h.failStore('saveMemberRejoin');
    h.failStore('scheduleDeletion');
    h.tg.failNext('deleteMessage', 500, 'Internal Server Error');

    await rejoin(h);

    const line = sentIds(h).at(-1)!;
    expect(h.tg.message(GROUP_ID, line).html).toBe(specTombstone);
    expect(h.tg.message(GROUP_ID, line).buttons).toEqual([]);
    expect(h.logs.join('')).not.toContain('door_message_untracked');
    await expectClean(h);
  });

  it('27: a purge between the read and the rejoin write gives the person the full welcome', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    await h.advance(89 * DAY);
    h.onStore('saveMemberRejoin', async () => {
      await h.rawStore.purgeLeftMembers(FOREVER);
    });

    await rejoin(h);

    const lines = h.tg.visible(GROUP_ID).filter((m) => m.html === specWelcomeBack('@aminak'));
    expect(lines).toEqual([]);
    const fresh = h.tg.latestShown(GROUP_ID);
    expect(fresh.html).toBe(specWelcome('@aminak'));
    expect(fresh.buttons).toHaveLength(1);
    expect((await memberOf(h, TG.amina)).doneAt).toBeNull();
    await expectClean(h);
  });
});
