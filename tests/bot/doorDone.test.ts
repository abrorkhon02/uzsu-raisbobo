import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, memberOf, MINUTE, press, restart, START_TIME, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { specThanks, specTombstone } from '../helpers/doorSpec';
import { groupCallback } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('the Done button', () => {
  it('edits the welcome in place to the thanks line, without buttons, and posts nothing new', async () => {
    const welcome = await join(h, TG.amina);
    const sentBefore = h.tg.callsOf('sendMessage').length;

    await h.send(groupCallback(TG.amina, GROUP_ID, 'done:7001', welcome.messageId));

    const edit = h.tg.callsOf('editMessageText').at(-1)!;
    expect(edit.payload.chat_id).toBe(GROUP_ID);
    expect(edit.payload.message_id).toBe(welcome.messageId);
    expect(edit.payload.parse_mode).toBe('HTML');
    expect(edit.payload.link_preview_options).toEqual({ is_disabled: true });
    const now = h.tg.message(GROUP_ID, welcome.messageId);
    expect(now.html).toBe(specThanks('@aminak'));
    expect(now.buttons).toEqual([]);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(sentBefore);
    expect(h.tg.answers).toEqual([{ text: undefined, alert: false }]);
  });

  it('records done_at', async () => {
    const welcome = await join(h, TG.amina);
    h.now.value = new Date(START_TIME.getTime() + 5 * MINUTE);

    await press(h, TG.amina, welcome);

    expect((await memberOf(h, TG.amina)).doneAt).toEqual(new Date(START_TIME.getTime() + 5 * MINUTE));
  });

  it('thanks a person with no username by a tg://user mention', async () => {
    const welcome = await join(h, TG.hidden);

    await press(h, TG.hidden, welcome);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('<a href="tg://user?id=7998">Hidden</a>'));
  });

  it('refuses anyone else with an alert and changes nothing', async () => {
    const welcome = await join(h, TG.amina);
    h.tg.reset();

    await press(h, TG.bek, welcome);

    expect(h.tg.answers).toEqual([
      { text: "Nice try. This button has someone else's name on it.", alert: true },
    ]);
    expect(h.tg.callsOf('editMessageText')).toHaveLength(0);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toHaveLength(1);
    expect((await memberOf(h, TG.amina)).doneAt).toBeNull();
  });

  it('refuses the group administrator too', async () => {
    const welcome = await join(h, TG.amina);

    await press(h, TG.admin, welcome);

    expect(h.tg.answers.at(-1)?.alert).toBe(true);
    expect((await memberOf(h, TG.amina)).doneAt).toBeNull();
  });

  it('answers a second press with a short toast and changes nothing', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    const doneAt = (await memberOf(h, TG.amina)).doneAt;
    h.tg.reset();

    await h.send(groupCallback(TG.amina, GROUP_ID, 'done:7001', welcome.messageId));

    expect(h.tg.answers).toEqual([{ text: "You're already in. The door doesn't open wider.", alert: false }]);
    expect(h.tg.callsOf('editMessageText')).toHaveLength(0);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
    expect((await memberOf(h, TG.amina)).doneAt).toEqual(doneAt);
  });

  it('counts two presses at the same moment as one Done', async () => {
    const welcome = await join(h, TG.amina);

    await Promise.all([press(h, TG.amina, welcome), press(h, TG.amina, welcome)]);

    expect(h.tg.callsOf('editMessageText')).toHaveLength(1);
    expect(h.tg.answers.map((a) => a.text)).toEqual([undefined, "You're already in. The door doesn't open wider."]);
  });

  it('answers a button that belongs to nobody the bot knows with an out-of-date toast', async () => {
    await h.send(groupCallback(TG.amina, GROUP_ID, 'done:7001', 4321));

    expect(h.tg.answers).toEqual([{ text: 'This button is out of date.', alert: false }]);
    expect(h.tg.callsOf('editMessageText')).toHaveLength(0);
  });

  it('shows the thanks line at the next press when the first edit failed', async () => {
    const welcome = await join(h, TG.amina);
    h.tg.failNext('editMessageText', 500, 'Internal Server Error');
    await press(h, TG.amina, welcome);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).not.toEqual([]);

    await press(h, TG.amina, welcome);

    const now = h.tg.message(GROUP_ID, welcome.messageId);
    expect(now.html).toBe(specThanks('@aminak'));
    expect(now.buttons).toEqual([]);
  });

  it('still counts as done when the welcome can no longer be edited', async () => {
    const welcome = await join(h, TG.amina);
    h.tg.markGone(GROUP_ID, welcome.messageId);

    await press(h, TG.amina, welcome);

    expect((await memberOf(h, TG.amina)).doneAt).not.toBeNull();
    expect(h.logs.join('')).toContain('thanks_edit_failed');
  });
});

describe('the thanks line', () => {
  it('is deleted 47 hours after the welcome was sent, inside the 48 hour deletion window, and not before', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);

    await h.advance(47 * HOUR - MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);

    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
  });

  it('after a Done 46 hours after the join is edited, then deleted before the window closes', async () => {
    const welcome = await join(h, TG.amina);
    await h.advance(46 * HOUR);
    await press(h, TG.amina, welcome);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('@aminak'));

    await h.advance(HOUR - MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);

    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
  });

  it('after a Done 50 hours after the join is never edited into a thanks line, and becomes the tombstone', async () => {
    const late = await createHarness({ reminderHours: 100 });
    const welcome = await join(late, TG.amina);
    await late.advance(50 * HOUR);
    late.tg.reset();

    await press(late, TG.amina, welcome);

    expect(late.tg.calls.filter((c) => c.method === 'deleteMessage' && c.failed)).toHaveLength(1);
    expect(late.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);
    expect(late.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(late.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);
    expect(late.tg.callsOf('editMessageText').every((c) => c.payload.text === specTombstone)).toBe(true);
    expect(await late.store.dueDeletions(new Date('2100-01-01'))).toEqual([]);
    expect((await memberOf(late, TG.amina)).doneAt).not.toBeNull();
  });

  it('after a repeat press on the other message adds no second thanks line and removes it', async () => {
    const both = await createHarness({ reminderHours: 24 });
    const welcome = await join(both, TG.amina);
    await both.advance(24 * HOUR);
    const reminder = both.tg.latestShown(GROUP_ID);
    both.tg.failNext('deleteMessage', 500, 'Internal Server Error');
    await press(both, TG.amina, welcome);
    expect(both.tg.message(GROUP_ID, reminder.messageId).buttons).toHaveLength(1);
    both.tg.reset();

    await press(both, TG.amina, reminder);

    expect(both.tg.callsOf('editMessageText')).toEqual([]);
    expect(both.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
    expect(both.tg.message(GROUP_ID, reminder.messageId).html).not.toBe(specThanks('@aminak'));
    expect(both.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('@aminak'));
  });

  it('with the default 48 hour reminder keeps both buttons live, then shows one thanks line and the tombstone', async () => {
    const def = await createHarness();
    const welcome = await join(def, TG.amina);
    await def.advance(48 * HOUR + MINUTE);
    const reminder = def.tg.latestShown(GROUP_ID);
    expect(reminder.messageId).not.toBe(welcome.messageId);
    expect(def.tg.message(GROUP_ID, welcome.messageId).buttons).toHaveLength(1);
    expect(reminder.buttons).toHaveLength(1);

    await def.advance(HOUR);
    await press(def, TG.amina, reminder);

    expect(def.tg.message(GROUP_ID, reminder.messageId).html).toBe(specThanks('@aminak'));
    expect(def.tg.message(GROUP_ID, reminder.messageId).buttons).toEqual([]);
    expect(def.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(def.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);

    await def.advance(46 * HOUR);
    expect(def.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
  });

  it('counts the window of a reminder from the moment it was sent', async () => {
    await join(h, TG.amina);
    await h.advance(48 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);
    await h.advance(20 * HOUR);
    await press(h, TG.amina, reminder);

    await h.advance(27 * HOUR - MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(false);

    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
  });

  it('is logged and replaced by the tombstone when it cannot be deleted, and not tried again', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    h.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");

    await h.advance(48 * HOUR);
    await h.advance(HOUR);

    expect(h.logs.join('')).toContain('delete_failed');
    expect(h.tg.calls.filter((c) => c.method === 'deleteMessage')).toHaveLength(1);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(await h.store.dueDeletions(new Date('2100-01-01'))).toEqual([]);
  });

  it('is deleted after a restart, because the due time is stored', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);

    const restarted = await restart(h);
    await restarted.advance(47 * HOUR);

    const deleted = restarted.tg.callsOf('deleteMessage').map((c) => c.payload.message_id);
    expect(deleted).toEqual([welcome.messageId]);
  });
});
