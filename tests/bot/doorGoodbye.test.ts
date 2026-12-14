import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, join, leave, memberOf, MINUTE, press, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { specGoodbye } from '../helpers/doorSpec';
import { chatMemberUpdate, leftMemberMessage, user } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

async function doneMember(harness: Harness, who = TG.amina): Promise<void> {
  const welcome = await join(harness, who);
  await press(harness, who, welcome);
  harness.tg.reset();
}

describe('a member who pressed Done leaves on their own', () => {
  it('gets one goodbye with the first name as plain text, deleted ten minutes later', async () => {
    await doneMember(h);

    await leave(h, TG.amina);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
    const goodbye = h.tg.latestShown(GROUP_ID);
    expect(goodbye.html).toBe('🚪 Amina has left the building. The tea is still warm. We\'ll pretend we\'re fine.');
    expect(goodbye.html).not.toContain('@');
    expect(goodbye.html).not.toContain('tg://');
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();

    await h.advance(10 * MINUTE - 1);
    expect(h.tg.callsOf('deleteMessage')).toHaveLength(0);
    await h.advance(1);
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([goodbye.messageId]);
  });

  it('has the name escaped and is never mentioned by link, even without a username', async () => {
    const odd = user(7500, '<b>Ann & "Q"</b>');
    await doneMember(h, odd);

    await leave(h, odd);

    expect(h.tg.latestShown(GROUP_ID).html).toBe(
      '🚪 &lt;b&gt;Ann &amp; &quot;Q&quot;&lt;/b&gt; has left the building. The tea is still warm. We\'ll pretend we\'re fine.',
    );
  });

  it('gets a goodbye from the left_chat_member service message when no chat_member update arrives', async () => {
    await doneMember(h);

    await h.send(leftMemberMessage(GROUP_ID, TG.amina));

    expect(h.tg.latestShown(GROUP_ID).html).toBe('🚪 Amina has left the building. The tea is still warm. We\'ll pretend we\'re fine.');
  });

  it.each([
    ['chat_member first', 'update'],
    ['service message first', 'message'],
  ])('gets at most one goodbye when both signals arrive (%s)', async (_label, first) => {
    await doneMember(h);
    const update = chatMemberUpdate(GROUP_ID, TG.amina, 'member', 'left');
    const message = leftMemberMessage(GROUP_ID, TG.amina);

    await h.send(first === 'update' ? update : message);
    await h.send(first === 'update' ? message : update);

    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(1);
  });

  it('uses the rotation: the fourth variant is posted when the picker chooses it', async () => {
    const picky = await createHarness({ pick: (variants) => variants[variants.length - 1]! });
    await doneMember(picky);

    await leave(picky, TG.amina);

    expect(picky.tg.latestShown(GROUP_ID).html).toBe(
      "🥀 Amina left UzSU Germany. The do'ppi stays on, but my heart is off duty for five minutes.",
    );
    expect(specGoodbye('Amina', 4)).toBe(picky.tg.latestShown(GROUP_ID).html);
  });

  it('is logged and ignored when the goodbye cannot be sent', async () => {
    await doneMember(h);
    h.tg.failNext('sendMessage', 403, 'Forbidden: not enough rights');

    await leave(h, TG.amina);

    expect(h.logs.join('')).toContain('goodbye_failed');
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(0);
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();
  });
});

describe('no goodbye', () => {
  it('when an administrator removes the member (chat_member update)', async () => {
    await doneMember(h);

    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'member', 'kicked', { by: TG.admin }));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();
  });

  it('when an administrator removes the member (service message)', async () => {
    await doneMember(h);

    await h.send(leftMemberMessage(GROUP_ID, TG.amina, TG.admin));

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
    expect((await memberOf(h, TG.amina)).leftAt).not.toBeNull();
  });

  it('when the member leaves before pressing Done, and the welcome is deleted as before', async () => {
    const welcome = await join(h, TG.amina);
    h.tg.reset();

    await leave(h, TG.amina);

    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
    expect(h.tg.callsOf('deleteMessage').map((c) => c.payload.message_id)).toEqual([welcome.messageId]);
  });
});
