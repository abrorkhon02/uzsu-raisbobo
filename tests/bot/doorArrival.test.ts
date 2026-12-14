import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { botMembership, chatMemberUpdate } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const ARRIVAL = "👴 Evening. RaisBobo now minds the door and Do'ppi Doorman has retired. Carry on, I'm watching.";

describe('the bot arrives in the member group', () => {
  it.each(['member', 'administrator'] as const)('posts the arrival line once when added as %s', async (status) => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, status, TG.admin));

    expect(h.tg.textsTo(GROUP_ID)).toEqual([ARRIVAL]);
    const call = h.tg.callsOf('sendMessage')[0]!;
    expect(call.payload.parse_mode).toBe('HTML');
    expect(call.payload.link_preview_options).toEqual({ is_disabled: true });
    expect(call.payload.disable_notification).toBeUndefined();
    expect(h.tg.callsOf('leaveChat')).toHaveLength(0);
  });

  it('posts it again when the bot was removed and is added back', async () => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin, 'kicked'));

    expect(h.tg.textsTo(GROUP_ID)).toEqual([ARRIVAL]);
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

    expect(h.tg.textsTo(GROUP_ID).some((text) => text.includes('Evening.'))).toBe(false);
  });

  it('logs a failed send and carries on', async () => {
    h.tg.failNext('sendMessage', 403, 'Forbidden: not enough rights');

    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'member', TG.admin));

    expect(h.logs.join('')).toContain('arrival_failed');
    expect(h.tg.callsOf('leaveChat')).toHaveLength(0);
  });
});
