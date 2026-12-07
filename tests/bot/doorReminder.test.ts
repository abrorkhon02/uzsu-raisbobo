import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, leave, memberOf, MINUTE, press, testPrisma, TG, usingPrisma } from '../helpers/doorHarness';
import { specReminder, specThanks } from '../helpers/doorSpec';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('the reminder', () => {
  it('is off by default: nothing is posted however long the person waits', async () => {
    const h = await createHarness();
    await join(h, TG.amina);

    await h.advance(30 * 24 * HOUR);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is off when REMINDER_HOURS is 0', async () => {
    const h = await createHarness({ reminderHours: 0 });
    await join(h, TG.amina);

    await h.advance(10 * 24 * HOUR);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect((await memberOf(h, TG.amina)).reminderDueAt).toBeNull();
  });

  it('is posted once, as a reply to the welcome with the same Done button, after the configured hours', async () => {
    const h = await createHarness({ reminderHours: 24 });
    const welcome = await join(h, TG.amina);

    await h.advance(24 * HOUR - MINUTE);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);

    await h.advance(MINUTE);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
    const reminder = h.tg.latestShown(GROUP_ID);
    expect(reminder.html).toBe(specReminder('@aminak'));
    expect(reminder.buttons).toEqual([{ text: '✅ Tayyor / Done', data: 'done:7001' }]);
    const payload = h.tg.callsOf('sendMessage').at(-1)!.payload;
    expect(payload.reply_parameters).toMatchObject({ message_id: welcome.messageId });
    expect(payload.parse_mode).toBe('HTML');
    expect(payload.link_preview_options).toEqual({ is_disabled: true });
  });

  it('is never posted twice for one join', async () => {
    const h = await createHarness({ reminderHours: 24 });
    await join(h, TG.amina);

    await h.advance(24 * HOUR);
    await h.advance(HOUR);
    await h.advance(72 * HOUR);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
  });

  it('is not posted twice by two sweeps that run at the same moment', async () => {
    const h = await createHarness({ reminderHours: 1 });
    await join(h, TG.amina);
    h.now.value = new Date(h.now.value.getTime() + HOUR);

    await Promise.all([h.app.sweep(), h.app.sweep(), h.app.door!.sweep()]);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
  });

  it('is not posted to someone who already pressed Done', async () => {
    const h = await createHarness({ reminderHours: 24 });
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);

    await h.advance(48 * HOUR);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is not posted to someone who left', async () => {
    const h = await createHarness({ reminderHours: 24 });
    await join(h, TG.amina);
    await leave(h, TG.amina);

    await h.advance(48 * HOUR);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is posted after a restart, because the due time is stored', async () => {
    const first = await createHarness({ reminderHours: 24 });
    const welcome = await join(first, TG.amina);

    const restarted = await createHarness({ store: first.store, clock: first.now, reminderHours: 24 });
    await restarted.advance(25 * HOUR);

    expect(restarted.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect(restarted.tg.callsOf('sendMessage')[0]!.payload.reply_parameters).toMatchObject({ message_id: welcome.messageId });
  });

  it('is counted from the latest welcome when the person left and came back before Done', async () => {
    const h = await createHarness({ reminderHours: 24 });
    await join(h, TG.amina);
    await h.advance(HOUR);
    await leave(h, TG.amina);
    await h.advance(HOUR);
    await join(h, TG.amina);

    await h.advance(24 * HOUR - MINUTE);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);

    await h.advance(MINUTE);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(3);
  });

  it('is tried again at the next sweep when Telegram fails with a server error', async () => {
    const h = await createHarness({ reminderHours: 1 });
    await join(h, TG.amina);
    h.tg.failNext('sendMessage', 500, 'Internal Server Error');

    await h.advance(HOUR);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);

    await h.advance(MINUTE);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
    expect(h.logs.join('')).toContain('reminder_failed');
  });

  it('is given up when Telegram refuses it for good', async () => {
    const h = await createHarness({ reminderHours: 1 });
    await join(h, TG.amina);
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot is not a member of the supergroup chat');

    await h.advance(HOUR);
    await h.advance(HOUR);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('waits out flood control and still posts one reminder', async () => {
    const h = await createHarness({ reminderHours: 1 });
    await join(h, TG.amina);
    h.tg.rateLimitNext('sendMessage', 4);

    await h.advance(HOUR);

    expect(h.sleeps).toEqual([4000]);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
  });
});

describe('Done after a reminder', () => {
  it('turns the reminder into the one thanks line and deletes the welcome when pressed on the reminder', async () => {
    const h = await createHarness({ reminderHours: 24 });
    const welcome = await join(h, TG.amina);
    await h.advance(24 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);

    await press(h, TG.amina, reminder);

    const now = h.tg.message(GROUP_ID, reminder.messageId);
    expect(now.html).toBe(specThanks('@aminak'));
    expect(now.buttons).toEqual([]);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
  });

  it('turns the welcome into the one thanks line and deletes the reminder when pressed on the welcome', async () => {
    const h = await createHarness({ reminderHours: 24 });
    const welcome = await join(h, TG.amina);
    await h.advance(24 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);

    await press(h, TG.amina, welcome);

    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('@aminak'));
    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
  });

  it('deletes the thanks line 48 hours later', async () => {
    const h = await createHarness({ reminderHours: 24 });
    await join(h, TG.amina);
    await h.advance(24 * HOUR);
    const reminder = h.tg.latestShown(GROUP_ID);
    await press(h, TG.amina, reminder);
    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(false);

    await h.advance(48 * HOUR);

    expect(h.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
  });

  it('refuses anyone else on the reminder button too', async () => {
    const h = await createHarness({ reminderHours: 24 });
    await join(h, TG.amina);
    await h.advance(24 * HOUR);

    await press(h, TG.bek, h.tg.latestShown(GROUP_ID));

    expect(h.tg.answers.at(-1)).toEqual({
      text: "Nice try. This button has someone else's name on it.",
      alert: true,
    });
    expect((await memberOf(h, TG.amina)).doneAt).toBeNull();
  });
});
