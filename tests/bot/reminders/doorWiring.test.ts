import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP, personOf, testPrisma, TG, usingPrisma } from '../../helpers/reminderHarness';
import { TEST_LINKS } from '../../helpers/doorSpec';
import { groupText } from '../../helpers/telegram';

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

  it('a member chat message never reaches the reminders composer', async () => {
    const h = await both();
    h.tg.reset();

    await h.send(groupText(TG.amina, MEMBER_CHAT, '/pause 3'));

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
    expect((await personOf(h, TG.amina)).pausedUntil).toBeNull();
  });
});
