import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, HOUR, join, leave, memberOf, press, testPrisma, TG, usingPrisma } from '../helpers/doorHarness';
import { chatMemberUpdate, groupCallback, newMembersMessage, privateText, user } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('flood control', () => {
  it('is waited out and the welcome is still posted once', async () => {
    const h = await createHarness();
    h.tg.rateLimitNext('sendMessage', 7);

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(h.sleeps).toEqual([7000]);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect(await h.store.findMember(TG.amina.id)).not.toBeNull();
  });

  it('is waited out for an edit too', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    h.tg.rateLimitNext('editMessageText', 2);

    await press(h, TG.amina, welcome);

    expect(h.sleeps).toEqual([2000]);
    expect(h.tg.message(GROUP_ID, welcome.messageId).buttons).toEqual([]);
  });

  it('with a wait that is too long is passed on, and the other join signal still greets the person', async () => {
    const h = await createHarness();
    h.tg.rateLimitNext('sendMessage', 120);

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
    expect(h.logs.join('')).toContain('update_failed');

    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect(h.sleeps).toEqual([]);
  });
});

describe('a failed welcome', () => {
  it('leaves no row, so a repeated join signal greets the person', async () => {
    const h = await createHarness();
    h.tg.failNext('sendMessage', 500, 'Internal Server Error');

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    expect(await h.store.findMember(TG.amina.id)).toBeNull();

    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect(await h.store.findMember(TG.amina.id)).not.toBeNull();
  });
});

describe('a restart', () => {
  it('loses nothing: the Done button, the leave and the rejoin work on the stored rows', async () => {
    const first = await createHarness();
    const welcome = await join(first, TG.amina);

    const second = await createHarness({ store: first.store, clock: first.now });
    await press(second, TG.amina, welcome);
    expect(second.tg.callsOf('editMessageText')).toHaveLength(1);

    const third = await createHarness({ store: first.store, clock: first.now });
    await leave(third, TG.amina);
    await third.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    expect(third.tg.messagesTo(GROUP_ID)).toHaveLength(2); // the goodbye and the welcome back
    expect(third.tg.latestShown(GROUP_ID).text).toContain('back already?');
  });

  it('does not greet a person again when their join is signalled after the restart', async () => {
    const first = await createHarness();
    await join(first, TG.amina);

    const second = await createHarness({ store: first.store, clock: first.now });
    await second.send(newMembersMessage(GROUP_ID, [TG.amina]));

    expect(second.tg.messagesTo(GROUP_ID)).toHaveLength(0);
  });
});

describe('every message', () => {
  it('is sent in HTML parse mode with link previews off', async () => {
    const h = await createHarness({ reminderHours: 48 });
    await join(h, TG.amina);
    await h.advance(48 * HOUR);
    await press(h, TG.amina, h.tg.latestShown(GROUP_ID));
    await leave(h, TG.amina);
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    await h.send(privateText(TG.admin, '/pending'));
    await h.send(privateText(TG.admin, '/help'));

    const texts = h.tg.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
    expect(texts.length).toBeGreaterThanOrEqual(6);
    for (const call of texts) {
      expect(call.payload.parse_mode).toBe('HTML');
      expect(call.payload.link_preview_options).toEqual({ is_disabled: true });
    }
  });
});

describe('logs', () => {
  it('carry event names and counts, and no names, ids or usernames', async () => {
    const h = await createHarness({ reminderHours: 48 });
    const person = user(5_123_456_789, 'Zaynabkhon', 'zaynab_unique');
    const welcome = await join(h, person);
    await h.advance(48 * HOUR);
    await press(h, person, welcome);
    await h.advance(48 * HOUR);
    await leave(h, person);
    await h.send(chatMemberUpdate(GROUP_ID, person, 'left', 'member'));
    await h.send(privateText(TG.admin, '/pending'));
    h.tg.failNext('deleteMessage', 400, 'Bad Request: message to delete not found');
    await leave(h, person);
    await h.advance(48 * HOUR);

    const logs = h.logs.join('');
    for (const event of ['member_joined', 'member_done', 'member_left', 'member_rejoined', 'sweep']) {
      expect(logs).toContain(event);
    }
    for (const secret of ['Zaynabkhon', 'zaynab_unique', '5123456789', '1001000000300']) {
      expect(logs).not.toContain(secret);
    }
  });
});

describe('the sweep', () => {
  it('ignores a button with data it does not know', async () => {
    const h = await createHarness();

    await h.send(groupCallback(TG.amina, GROUP_ID, 'something:else', 5));

    expect(h.tg.answers).toEqual([{ text: 'This button is out of date.', alert: false }]);
  });

  it('keeps the member row after Done, so a rejoin is recognised', async () => {
    const h = await createHarness();
    const welcome = await join(h, TG.amina);
    await press(h, TG.amina, welcome);
    await h.advance(72 * HOUR);

    expect((await memberOf(h, TG.amina)).doneAt).not.toBeNull();
  });
});
