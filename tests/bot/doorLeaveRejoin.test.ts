import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, leave, memberOf, MINUTE, press, restart, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { specThanks, specTombstone, specWelcome, specWelcomeBack } from '../helpers/doorSpec';
import { chatMemberUpdate, groupCallback, leftMemberMessage, newMembersMessage } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('a person leaves before Done', () => {
  it('has the welcome deleted and left_at recorded', async () => {
    const welcome = await join(h, TG.amina);
    h.now.value = new Date(h.now.value.getTime() + 2 * HOUR);

    await leave(h, TG.amina);

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    const member = await memberOf(h, TG.amina);
    expect(member.leftAt).toEqual(h.now.value);
    expect(member.doneAt).toBeNull();
  });

  it('has the welcome deleted when the departure arrives as a left_chat_member service message', async () => {
    const welcome = await join(h, TG.amina);

    await h.send(leftMemberMessage(GROUP_ID, TG.amina));

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();
  });

  it('has the welcome deleted when the person is removed', async () => {
    const welcome = await join(h, TG.amina);

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'member', 'kicked'));

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
  });

  it('is handled once when both signals arrive', async () => {
    await join(h, TG.amina);

    await leave(h, TG.amina);
    await h.send(leftMemberMessage(GROUP_ID, TG.amina));

    expect(h.tg.callsOf('deleteMessage')).toHaveLength(1);
  });

  it('has the reminder deleted too', async () => {
    const reminding = await createHarness({ reminderHours: 48 });
    const welcome = await join(reminding, TG.amina);
    await reminding.advance(48 * HOUR);
    const reminder = reminding.tg.latestShown(GROUP_ID);

    await leave(reminding, TG.amina);

    expect(reminding.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(reminding.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);
    expect(reminding.tg.isDeleted(GROUP_ID, reminder.messageId)).toBe(true);
  });

  it('is recorded even when the welcome cannot be deleted', async () => {
    await join(h, TG.amina);
    h.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");

    await leave(h, TG.amina);

    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();
    expect(h.logs.join('')).toContain('delete_failed');
  });

  it('does nothing for someone the bot never saw join', async () => {
    await leave(h, TG.bek);

    expect(h.tg.callsOf('deleteMessage')).toHaveLength(0);
    expect(await h.store.findMember(TG.bek.id)).toBeNull();
  });
});

describe('a person leaves after Done', () => {
  it('keeps the thanks line until its own deletion time and records left_at', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);

    await leave(h, TG.amina);

    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specThanks('@aminak'));
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();

    h = await restart(h);
    await h.advance(47 * HOUR);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
  });
});

describe('a person rejoins', () => {
  it('who had pressed Done gets a one-line welcome back and no full welcome', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    const sentBefore = h.tg.messagesTo(GROUP_ID).length;

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(sentBefore + 1);
    const back = h.tg.latestShown(GROUP_ID);
    expect(back.html).toBe(specWelcomeBack('@aminak'));
    expect(back.buttons).toEqual([]);
    const payload = h.tg.callsOf('sendMessage').at(-1)!.payload;
    expect(payload.parse_mode).toBe('HTML');
    expect(payload.link_preview_options).toEqual({ is_disabled: true });
    const member = await memberOf(h, TG.amina);
    expect(member.leftAt).toBeNull();
    expect(member.doneAt).not.toBeNull();
  });

  it('who had pressed Done and whose rejoin cannot be saved has the welcome-back line deleted, and the retry sends one', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    const sentBefore = h.tg.callsOf('sendMessage').length;
    h.failStore('saveMemberRejoin');

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    const failedLine = h.tg.callsOf('sendMessage')[sentBefore]!.messageId!;
    expect(h.tg.isDeleted(GROUP_ID, failedLine)).toBe(true);
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();

    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));

    const retryLine = h.tg.callsOf('sendMessage')[sentBefore + 1]!.messageId!;
    expect(h.tg.isDeleted(GROUP_ID, retryLine)).toBe(false);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(sentBefore + 2);
    expect((await memberOf(h, TG.amina)).leftAt).toBeNull();
  });

  it('who had pressed Done has the welcome-back line deleted after 10 minutes', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    const back = h.tg.latestShown(GROUP_ID);

    await h.advance(9 * MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, back.messageId)).toBe(false);

    await h.advance(MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, back.messageId)).toBe(true);
  });

  it('who had pressed Done is welcomed back once when both signals arrive', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);
    h.tg.reset();

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('who had pressed Done is mentioned by the current username', async () => {
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await leave(h, TG.amina);

    await h.send(chatMemberUpdate(GROUP_ID, { ...TG.amina, username: 'amina_new' }, 'left', 'member'));

    expect(h.tg.latestShown(GROUP_ID).html).toBe(specWelcomeBack('@amina_new'));
  });

  it('who had not pressed Done gets the full welcome again, the old welcome having been settled at the leave', async () => {
    const first = await join(h, TG.amina);
    h.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");
    await leave(h, TG.amina);
    h.tg.reset();

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    const methods = h.tg.calls.filter((c) => c.method === 'deleteMessage' || c.method === 'sendMessage').map((c) => c.method);
    expect(methods).toEqual(['sendMessage']);
    expect(h.tg.message(GROUP_ID, first.messageId).html).toBe(specTombstone);
    const again = h.tg.latestShown(GROUP_ID);
    expect(again.messageId).not.toBe(first.messageId);
    expect(again.html).toBe(specWelcome('@aminak'));
    expect(again.buttons).toEqual([{ text: '✅ Tayyor / Done', data: 'done:7001' }]);
    const member = await memberOf(h, TG.amina);
    expect(member.welcomeMessageId).toBe(again.messageId);
    expect(member.leftAt).toBeNull();
  });

  it('who had not pressed Done gets the full welcome even when the old one is already gone', async () => {
    const first = await join(h, TG.amina);
    await leave(h, TG.amina);
    h.tg.markGone(GROUP_ID, first.messageId);

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(h.tg.latestShown(GROUP_ID).html).toBe(specWelcome('@aminak'));
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
  });

  it('who had not pressed Done can press Done on the new welcome, and the old button is out of date', async () => {
    const first = await join(h, TG.amina);
    await leave(h, TG.amina);
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    const again = h.tg.latestShown(GROUP_ID);

    await h.send(groupCallback(TG.amina, GROUP_ID, 'done:7001', first.messageId));
    expect(h.tg.answers.at(-1)?.text).toBe('This button is out of date.');
    expect((await memberOf(h, TG.amina)).doneAt).toBeNull();

    await press(h, TG.amina, again);
    expect(h.tg.message(GROUP_ID, again.messageId).html).toBe(specThanks('@aminak'));
  });

  it('who had not pressed Done has the old reminder settled at the leave as well', async () => {
    const reminding = await createHarness({ reminderHours: 48 });
    await join(reminding, TG.amina);
    await reminding.advance(48 * HOUR);
    const reminder = reminding.tg.latestShown(GROUP_ID);
    reminding.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");
    reminding.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");
    await leave(reminding, TG.amina);

    await reminding.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(reminding.tg.message(GROUP_ID, reminder.messageId).html).toBe(specTombstone);
    expect(reminding.tg.latestShown(GROUP_ID).html).toBe(specWelcome('@aminak'));
  });
});
