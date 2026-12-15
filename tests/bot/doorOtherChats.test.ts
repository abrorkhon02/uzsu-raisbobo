import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/doorHarness';
import { botMembership, chatMemberUpdate, groupCallback, groupText, newMembersMessage } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const OTHER_GROUP = -1002000000001;
const CHANNEL = -1002000000002;

const leftChats = (): unknown[] => h.tg.callsOf('leaveChat').map((c) => c.payload.chat_id);

describe('other chats', () => {
  it('are left at once when the bot is added to another group, after one wrong-door line', async () => {
    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'member', TG.stranger));

    expect(leftChats()).toEqual([OTHER_GROUP]);
    expect(h.tg.textsTo(OTHER_GROUP)).toEqual(['🚪 Wrong door. I only work one club. Bye.']);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(1);
    const order = h.tg.calls.map((c) => c.method).filter((m) => m === 'sendMessage' || m === 'leaveChat');
    expect(order).toEqual(['sendMessage', 'leaveChat']);
  });

  it('get the wrong-door line in a basic group when the bot is added as an administrator', async () => {
    await h.send(botMembership({ id: OTHER_GROUP, type: 'group' }, 'administrator', TG.stranger));

    expect(h.tg.textsTo(OTHER_GROUP)).toEqual(['🚪 Wrong door. I only work one club. Bye.']);
    expect(leftChats()).toEqual([OTHER_GROUP]);
  });

  it('are still left when the wrong-door line cannot be sent, and the failure is logged', async () => {
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was kicked');

    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'member', TG.stranger));

    expect(leftChats()).toEqual([OTHER_GROUP]);
    expect(h.logs.join('')).toContain('wrong_door_failed');
  });

  it('are left when the bot is added to a channel, without any message', async () => {
    await h.send(botMembership({ id: CHANNEL, type: 'channel' }, 'administrator', TG.stranger));

    expect(leftChats()).toEqual([CHANNEL]);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('are left when someone writes there, and the message is not handled', async () => {
    await h.send(groupText(TG.stranger, OTHER_GROUP, '/pending'));

    expect(leftChats()).toEqual([OTHER_GROUP]);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
  });

  it('are left when someone joins there, and nobody is welcomed', async () => {
    await h.send(chatMemberUpdate(OTHER_GROUP, TG.amina, 'left', 'member'));
    await h.send(newMembersMessage(OTHER_GROUP, [TG.bek]));

    expect(leftChats()).toEqual([OTHER_GROUP, OTHER_GROUP]);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(0);
    expect(await h.store.findMember(TG.amina.id)).toBeNull();
  });

  it('are left when a button is pressed there', async () => {
    await h.send(groupCallback(TG.amina, OTHER_GROUP, 'done:7001', 55));

    expect(leftChats()).toEqual([OTHER_GROUP]);
    expect(h.tg.callsOf('answerCallbackQuery')).toHaveLength(0);
  });

  it('are not left again when the bot was already removed from them', async () => {
    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'kicked', TG.stranger));
    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'left', TG.stranger));

    expect(leftChats()).toEqual([]);
  });

  it('are logged when leaving fails, without the chat id', async () => {
    h.tg.failNext('leaveChat', 400, 'Bad Request: chat not found');

    await h.send(botMembership({ id: OTHER_GROUP, type: 'supergroup' }, 'member', TG.stranger));

    const logs = h.logs.join('');
    expect(logs).toContain('leave_unknown_chat_failed');
    expect(logs).not.toContain(String(OTHER_GROUP));
  });

  it('never include the member group', async () => {
    await h.send(botMembership({ id: GROUP_ID, type: 'supergroup' }, 'administrator', TG.admin));
    await h.send(groupText(TG.amina, GROUP_ID, 'hello'));
    await h.send(chatMemberUpdate(GROUP_ID, TG.amina, 'left', 'member'));

    expect(leftChats()).toEqual([]);
    expect(h.tg.messagesTo(GROUP_ID)).toHaveLength(2); // the introduction and the welcome
    expect(h.tg.textsTo(GROUP_ID)[0]).toContain("I'm RaisBobo, the grandpa of UzSU");
  });
});
