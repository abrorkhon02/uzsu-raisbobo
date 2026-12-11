import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP, personOf, testPrisma, TG, usingPrisma } from '../../helpers/reminderHarness';
import { TEST_LINKS } from '../../helpers/doorSpec';
import { chatMemberUpdate, groupText } from '../../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBER_CHAT = -1001000000555;

async function both() {
  return createHarness({ door: { memberChatId: MEMBER_CHAT, reminderHours: 48, links: TEST_LINKS } });
}

describe('door and reminders on together', () => {
  it('builds both features into one app', async () => {
    const h = await both();

    expect(h.full.door).not.toBeNull();
    expect(h.full.reminders).not.toBeNull();
  });

  it('a Superheroes group command still reaches the reminders composer', async () => {
    const h = await both();
    h.tg.reset();

    await h.send(groupText(TG.amina, GROUP.chatId, '/pause 3', { message_thread_id: GROUP.opsTopic, is_topic_message: true }));

    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic).join('\n')).toContain('paused reminders');
    expect((await personOf(h, TG.amina)).pausedUntil).not.toBeNull();
  });

  it('a member joining the member chat gets the HTML welcome and a stored row, the bot stays, and /pause still works in Superheroes', async () => {
    const h = await both();
    h.tg.reset();

    await h.send(chatMemberUpdate(MEMBER_CHAT, TG.stranger, 'left', 'member'));

    const welcome = h.tg.latestShown(MEMBER_CHAT);
    expect(welcome.html).toContain('@some_stranger');
    expect(h.tg.callsOf('sendMessage').at(-1)?.payload.parse_mode).toBe('HTML');
    expect(await h.store.findMember(TG.stranger.id)).toMatchObject({ userId: TG.stranger.id, welcomeMessageId: welcome.messageId, leftAt: null });
    expect(h.tg.callsOf('leaveChat')).toEqual([]);

    await h.send(groupText(TG.amina, GROUP.chatId, '/pause 3', { message_thread_id: GROUP.opsTopic, is_topic_message: true }));

    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic).join('\n')).toContain('paused reminders');
    expect((await personOf(h, TG.amina)).pausedUntil).not.toBeNull();
  });

  it('a member chat message never reaches the reminders composer', async () => {
    const h = await both();
    h.tg.reset();

    await h.send(groupText(TG.amina, MEMBER_CHAT, '/pause 3'));

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
    expect((await personOf(h, TG.amina)).pausedUntil).toBeNull();
  });
});
