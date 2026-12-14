import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  GROUP_ID,
  join,
  memberOf,
  START_TIME,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../helpers/doorHarness';
import { specWelcome } from '../helpers/doorSpec';
import { bot, BOT_INFO, chatMemberUpdate, newMembersMessage, user } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('a person joins', () => {
  it('is greeted with the welcome text, their mention and one Done button', async () => {
    const welcome = await join(h, TG.amina);

    expect(welcome.chatId).toBe(GROUP_ID);
    expect(welcome.html).toBe(specWelcome('@aminak'));
    expect(welcome.buttons).toEqual([{ text: '✅ Tayyor / Done', data: 'done:7001' }]);
  });

  it('notifies normally and sends the welcome with HTML and no link preview', async () => {
    await join(h, TG.amina);

    const payload = h.tg.callsOf('sendMessage')[0]!.payload;
    expect(payload.parse_mode).toBe('HTML');
    expect(payload.link_preview_options).toEqual({ is_disabled: true });
    expect(payload).not.toHaveProperty('disable_notification');
  });

  it('is mentioned by a tg://user link when there is no username', async () => {
    const welcome = await join(h, TG.hidden);

    expect(welcome.html).toBe(specWelcome('<a href="tg://user?id=7998">Hidden</a>'));
  });

  it('has the name escaped in the mention', async () => {
    const odd = user(7500, '<b>Ann & "Q"</b>');

    const welcome = await join(h, odd);

    expect(welcome.html).toBe(specWelcome('<a href="tg://user?id=7500">&lt;b&gt;Ann &amp; &quot;Q&quot;&lt;/b&gt;</a>'));
    expect(welcome.text).toContain('<b>Ann & "Q"</b>');
  });

  it('records the user id, first name, join time and welcome message id', async () => {
    const welcome = await join(h, TG.bigId);

    const member = await memberOf(h, TG.bigId);
    expect(member).toMatchObject({
      userId: 5_123_456_789,
      firstName: 'Big',
      username: 'big_id_user',
      joinedAt: START_TIME,
      welcomeMessageId: welcome.messageId,
      doneAt: null,
      leftAt: null,
    });
  });

  it('is greeted from the new_chat_members service message when no chat_member update arrives', async () => {
    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    expect(h.tg.latestShown(GROUP_ID).html).toBe(specWelcome('@aminak'));
  });

  it('is greeted once when both signals arrive, chat_member first', async () => {
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));
    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is greeted once when both signals arrive, the service message first', async () => {
    await h.send(newMembersMessage(GROUP_ID, [TG.amina]));
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is greeted once when both signals arrive at the same moment', async () => {
    await Promise.all([
      h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member')),
      h.send(newMembersMessage(GROUP_ID, [TG.amina])),
    ]);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is greeted when approved through a join request', async () => {
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member', { viaJoinRequest: true }));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is greeted when the person joins already restricted but inside', async () => {
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'restricted-in'));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('is greeted when someone who was removed is let back in', async () => {
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'kicked', 'member'));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('greets each person of a service message that lists several', async () => {
    await h.send(newMembersMessage(GROUP_ID, [TG.amina, TG.bek]));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2);
    expect(h.tg.textsTo(GROUP_ID)[0]).toContain('@aminak');
    expect(h.tg.textsTo(GROUP_ID)[1]).toContain('@bekzod_n');
  });

  it.each([
    ['promoted to administrator', 'member', 'administrator'],
    ['demoted to member', 'administrator', 'member'],
    ['restricted but still inside', 'member', 'restricted-in'],
    ['released from a restriction', 'restricted-in', 'member'],
    ['banned after leaving', 'left', 'kicked'],
    ['restricted while outside', 'left', 'restricted-out'],
  ] as const)('is not a join when the person is %s', async (_name, from, to) => {
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, from, to));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
  });

  it('ignores bots, in both signals', async () => {
    const other = bot(8001, 'Helper');

    await h.send(chatMemberUpdate(GROUP_ID, other, 'left', 'member'));
    await h.send(newMembersMessage(GROUP_ID, [other, BOT_INFO]));

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
    expect(await h.store.findMember(other.id)).toBeNull();
  });
});
