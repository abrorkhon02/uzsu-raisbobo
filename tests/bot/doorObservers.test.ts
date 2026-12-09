import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, leave, press, testPrisma, TG, usingPrisma } from '../helpers/doorHarness';
import { chatMemberUpdate, leftMemberMessage, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('an observer', () => {
  it('gets nothing on join and no member row, through either join signal', async () => {
    const h = await createHarness({ observerUserIds: [TG.amina.id] });

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(h.tg.calls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
    expect(await h.store.listPendingMembers()).toEqual([]);
  });

  it('gets nothing on rejoin and no reminder however long they stay', async () => {
    const h = await createHarness({ observerUserIds: [TG.amina.id], reminderHours: 48 });

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'member', 'left'));
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    await h.advance(48 * HOUR);

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
  });

  it('leaves without a post, a deletion or a row, through either leave signal', async () => {
    const h = await createHarness({ observerUserIds: [TG.amina.id] });

    await leave(h, TG.amina);
    await h.send(leftMemberMessage(GROUP_ID, TG.amina));
    await h.advance(HOUR);

    expect(h.tg.calls).toEqual([]);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
  });

  it('with a row from before gets no reminder, no leave handling and no /pending entry', async () => {
    const before = await createHarness({ reminderHours: 48 });
    const welcome = await join(before, TG.amina);
    const done = await join(before, TG.bek);
    await press(before, TG.bek, done);
    await join(before, TG.dilnoza);

    const h = await createHarness({
      store: before.store,
      clock: before.now,
      reminderHours: 48,
      observerUserIds: [TG.amina.id, TG.bek.id],
    });
    await h.advance(49 * HOUR);
    await leave(h, TG.amina);
    await leave(h, TG.bek);
    await h.send(privateText(TG.admin, '/pending'));

    const posted = h.tg.callsOf('sendMessage').map((c) => c.payload.chat_id);
    expect(posted.filter((id) => id === GROUP_ID)).toHaveLength(1);
    expect(h.tg.callsOf('sendMessage').find((c) => c.payload.chat_id === GROUP_ID)!.payload.reply_parameters).not.toMatchObject({
      message_id: welcome.messageId,
    });
    // Only Bek's thanks line, due 48 hours after his Done, is deleted; leaving removes nothing of Amina's.
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([done.messageId]);
    expect((await before.store.findMember(TG.amina.id))!.leftAt).toBeNull();
    expect(h.tg.lastTextTo(TG.admin.id)).toBe(['Not done yet: 1', '1. @dilnoza_s · 28.10.2026'].join('\n'));
  });

  it('does not change what other members get', async () => {
    const h = await createHarness({ observerUserIds: [TG.amina.id], reminderHours: 48 });

    const welcome = await join(h, TG.bek);
    await h.advance(48 * HOUR);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
    await press(h, TG.bek, welcome);
    h.tg.reset();
    await leave(h, TG.bek);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect((await h.store.findMember(TG.bek.id))!.leftAt).not.toBeNull();
  });
});
