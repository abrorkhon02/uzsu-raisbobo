import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { intro } from '../../src/copy';
import { botMembership, chatMemberUpdate } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});


describe('the bot arrives in the member group', () => {
  it.each(['member', 'administrator'] as const)('posts the door-only introduction when added as %s, and no old arrival line', async (status) => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, status, TG.admin));

    const calls = h.tg.callsOf('sendMessage');
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.payload.text).toBe(intro.doorOnlyLead);
    expect(call.payload.text).not.toContain('Ask me anything');
    expect(call.payload.text).not.toContain('Evening.');
    expect(call.payload.parse_mode).toBe('HTML');
    expect(call.payload.disable_notification).toBeUndefined();
    expect(h.tg.callsOf('leaveChat')).toHaveLength(0);
  });

  it('posts the member introduction when the member chat is a registered members group', async () => {
    const members = await createHarness({
      register: {
        on: true,
        groups: [{ key: 'de-members', chatId: GROUP_ID, country: 'DE', kind: 'members' }],
        exec: [TG.amina.id],
        brief: [],
        mail: new Map(),
        owner: TG.amina.id,
        members: { dailyRequests: 100, maxAnswerTokens: 400 },
      },
    });
    await members.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));

    const text = members.tg.callsOf('sendMessage')[0]!.payload.text as string;
    expect(text.startsWith(`${intro.memberLead}\n\n${intro.howToAsk}`)).toBe(true);
  });

  it('posts it again when the bot was removed and is added back', async () => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin, 'kicked'));

    expect(h.tg.textsTo(GROUP_ID)).toHaveLength(1);
  });

  it('posts nothing when the bot is promoted from member to administrator', async () => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'administrator', TG.admin, 'member'));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('posts nothing when the bot is removed from the group', async () => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'left', TG.admin, 'administrator'));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('posts nothing for ordinary member updates', async () => {
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(h.tg.textsTo(GROUP_ID).some((text) => text.includes("I'm RaisBobo"))).toBe(false);
  });

  it('logs a failed send as intro_failed and carries on', async () => {
    h.tg.failNext('sendMessage', 403, 'Forbidden: not enough rights');

    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));

    expect(h.logs.join('')).toContain('intro_failed');
    expect(h.tg.callsOf('leaveChat')).toHaveLength(0);
  });
});
