import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, leave, MINUTE, press, testPrisma, TG, usingPrisma } from '../helpers/doorHarness';
import { specTombstone } from '../helpers/doorSpec';
import { chatMemberUpdate, newMembersMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DAY = 24 * HOUR;

describe('a scheduled deletion that fails', () => {
  it('stays scheduled after a transient error and is tried again', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    h.tg.failNext('deleteMessage', 500, 'Internal Server Error');

    await h.advance(47 * HOUR);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(false);
    expect(await h.store.dueDeletions(new Date('2100-01-01'))).toHaveLength(1);

    await h.advance(30 * MINUTE);
    expect(h.tg.isDeleted(GROUP_ID, welcome.messageId)).toBe(true);
    expect(await h.store.dueDeletions(new Date('2100-01-01'))).toEqual([]);
  });

  it('is replaced by the tombstone after a permanent error', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    h.tg.failNext('deleteMessage', 400, "Bad Request: message can't be deleted");

    await h.advance(48 * HOUR);

    expect(h.tg.calls.filter((c) => c.method === 'deleteMessage')).toHaveLength(1);
    expect(h.tg.message(GROUP_ID, welcome.messageId).html).toBe(specTombstone);
    expect(await h.store.dueDeletions(new Date('2100-01-01'))).toEqual([]);
  });
});

describe('a welcome whose row cannot be saved', () => {
  it('is deleted again, and the second join signal sends one welcome', async () => {
    const h = await createHarness();
    h.failStore('saveMemberJoin');

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    const first = h.tg.callsOf('sendMessage');
    expect(first).toHaveLength(1);
    expect(h.tg.callsOf('deleteMessage')).toHaveLength(1);
    expect(h.tg.isDeleted(GROUP_ID, first[0]!.messageId!)).toBe(true);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();

    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));
    expect(h.tg.callsOf('sendMessage')).toHaveLength(2);
    expect(h.tg.callsOf('deleteMessage')).toHaveLength(1);
    expect(await h.store.findMember(TG.amina.id)).not.toBeNull();
  });
});

describe('retention of member rows', () => {
  it('purges rows that left more than 90 days ago and keeps newer and present ones', async () => {
    const h = await createHarness();
    await join(h, TG.amina);
    await leave(h, TG.amina);
    await join(h, TG.bek);

    await h.advance(90 * DAY - HOUR);
    expect(await h.store.findMember(TG.amina.id)).not.toBeNull();

    await h.advance(2 * HOUR);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
    expect(await h.store.findMember(TG.bek.id)).not.toBeNull();
  });
});
