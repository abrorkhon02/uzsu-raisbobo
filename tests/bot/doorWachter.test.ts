import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/doorHarness';
import { bot, chatMemberUpdate, leftMemberMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const WACHTER = bot(615864162, 'Wachter');
const FAREWELL = "🚪 Wachter just left the building. Didn't greet anyone on the way out either. Consistent to the end.";

describe('the old bot Wachter leaves the member group', () => {
  it('gets a farewell when an administrator removes it', async () => {
    const h = await createHarness({ wachterUserId: WACHTER.id });

    await h.send(chatMemberUpdate(GROUP_ID, WACHTER, 'administrator', 'kicked', { by: TG.admin }));

    expect(h.tg.textsTo(GROUP_ID)).toEqual([FAREWELL]);
    expect(h.tg.callsOf('sendMessage')[0]!.payload.disable_notification).toBeUndefined();
  });

  it('gets a farewell when it leaves on its own, and the line is never scheduled for deletion', async () => {
    const h = await createHarness({ wachterUserId: WACHTER.id });

    await h.send(chatMemberUpdate(GROUP_ID, WACHTER, 'member', 'left'));
    await h.advance(72 * 60 * 60 * 1000);

    expect(h.tg.textsTo(GROUP_ID)).toEqual([FAREWELL]);
    expect(h.tg.callsOf('deleteMessage')).toHaveLength(0);
  });

  it('gets a farewell from the left_chat_member service message alone', async () => {
    const h = await createHarness({ wachterUserId: WACHTER.id });

    await h.send(leftMemberMessage(GROUP_ID, WACHTER, TG.admin));

    expect(h.tg.textsTo(GROUP_ID)).toEqual([FAREWELL]);
  });

  it.each(['update first', 'message first'])('gets one farewell when both signals arrive (%s)', async (order) => {
    const h = await createHarness({ wachterUserId: WACHTER.id });
    const update = chatMemberUpdate(GROUP_ID, WACHTER, 'administrator', 'kicked', { by: TG.admin });
    const message = leftMemberMessage(GROUP_ID, WACHTER, TG.admin);

    await h.send(order === 'update first' ? update : message);
    await h.send(order === 'update first' ? message : update);

    expect(h.tg.textsTo(GROUP_ID)).toEqual([FAREWELL]);
  });

  it('gets no farewell when another bot leaves', async () => {
    const h = await createHarness({ wachterUserId: WACHTER.id });
    const other = bot(8001, 'Helper');

    await h.send(chatMemberUpdate(GROUP_ID, other, 'member', 'left'));
    await h.send(leftMemberMessage(GROUP_ID, other, TG.admin));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('gets no farewell when WACHTER_USER_ID is not set', async () => {
    const h = await createHarness();

    await h.send(chatMemberUpdate(GROUP_ID, WACHTER, 'member', 'left'));
    await h.send(leftMemberMessage(GROUP_ID, WACHTER));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('logs a failed farewell and carries on', async () => {
    const h = await createHarness({ wachterUserId: WACHTER.id });
    h.tg.failNext('sendMessage', 403, 'Forbidden: not enough rights');

    await h.send(chatMemberUpdate(GROUP_ID, WACHTER, 'member', 'left'));

    expect(h.logs.join('')).toContain('wachter_farewell_failed');
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
  });
});
