import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { allowedUpdates } from '../../src/app';
import { createHarness as createBase, GROUP_ID, HOUR, MEMBER_GROUP_ID, MINUTE, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { text } from '../helpers/fakeModel';
import { createHarness as createDoor, join, leave, memberOf, press } from '../helpers/doorHarness';
import { BOT_MENTION, botMembership, chatMemberUpdate, groupText, privateText, replyToBot } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('with the door off (MEMBER_GROUP_CHAT_ID unset)', () => {
  it('always asks Telegram for chat_member updates, with the door on or off', () => {
    expect(allowedUpdates(false)).toEqual(['message', 'edited_message', 'callback_query', 'my_chat_member', 'poll', 'poll_answer', 'chat_member']);
    expect(allowedUpdates(true)).toEqual(['message', 'edited_message', 'callback_query', 'my_chat_member', 'poll', 'poll_answer', 'chat_member']);
  });

  it('changes nothing: the member chat is just another chat and is left silently', async () => {
    const h = await createBase();

    await h.send(botMembership({ id: MEMBER_GROUP_ID, type: 'supergroup' }, 'member', TG.amina));
    await h.send(chatMemberUpdate(MEMBER_GROUP_ID, TG.member, 'left', 'member'));

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
    expect(h.tg.callsOf('leaveChat').map((c) => c.payload.chat_id)).toEqual([MEMBER_GROUP_ID, MEMBER_GROUP_ID]);
    expect(h.app.door).toBeNull();
  });

  it('does not answer /pending: it is an ordinary message for a person, silence for a stranger', async () => {
    const h = await createBase();

    await h.send(privateText(TG.stranger, '/pending'));

    expect(h.tg.calls).toEqual([]);
  });
});

describe('with the door on', () => {
  it('does only the door work in the member chat: no question is answered there', async () => {
    const h = await createDoor();
    h.model.script(text('should never be sent'));

    await h.send(groupText(TG.amina, MEMBER_GROUP_ID, `${BOT_MENTION} who is bringing the tea?`));
    await h.send(groupText(TG.amina, MEMBER_GROUP_ID, `${BOT_MENTION} /brief`));

    expect(h.tg.calls).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('keeps answering in the Superheroes group and does not greet there', async () => {
    const h = await createDoor();
    h.model.script(text('Bek brings the tea.'));

    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} who is bringing the tea?`));
    await h.send(chatMemberUpdate(GROUP_ID, TG.member, 'left', 'member'));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Bek brings the tea.']);
    expect(h.tg.callsOf('leaveChat')).toEqual([]);
    expect(await h.store.findMember(TG.member.id)).toBeNull();
  });

  it('answers /pending to an executive who is not an administrator of the member chat with the refusal, not a model answer', async () => {
    const h = await createDoor();

    await h.send(privateText(TG.amina, '/pending'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(["Staff only. Nice do'ppi though."]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('greets a new member who is not in people.json, since the door is not for executives only', async () => {
    const h = await createDoor();

    const welcome = await join(h, TG.stranger);

    expect(welcome.chatId).toBe(MEMBER_GROUP_ID);
  });

  it('lets one failing sweep half not stop the other', async () => {
    const h = await createDoor();
    const welcome = await join(h, TG.amina);
    await leave(h, TG.amina);
    expect(h.tg.isDeleted(MEMBER_GROUP_ID, welcome.messageId)).toBe(true);
    const bye = await join(h, TG.bek);
    await h.store.scheduleDeletion({ messageId: bye.messageId, userId: null, thanksUntil: null, deleteAt: new Date(h.now.value.getTime() + MINUTE) });
    h.failStore('duePendingExpiries');

    await expect(h.advance(2 * MINUTE)).rejects.toThrow('store unavailable');

    expect(h.tg.isDeleted(MEMBER_GROUP_ID, bye.messageId)).toBe(true);
  });
});

describe('with the door on and the member chat a registered members group', () => {
  const register: AccessRegister = {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'de-members', chatId: MEMBER_GROUP_ID, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 3, maxAnswerTokens: 400 },
  };

  it('passes addressed text on to member Q&A and keeps joins and the Done button', async () => {
    const h = await createDoor({ register });
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    h.model.script(text('mention answer'), text('reply answer'));

    const welcome = await join(h, TG.hidden);
    await h.send(groupText(TG.member, MEMBER_GROUP_ID, `${BOT_MENTION} who is bringing the tea?`));
    const answer = h.tg.latestShown(MEMBER_GROUP_ID);
    await h.send(replyToBot(TG.member, MEMBER_GROUP_ID, answer.messageId, 'and the cups?'));
    await h.send(groupText(TG.member, MEMBER_GROUP_ID, 'just chatting'));
    await press(h, TG.hidden, welcome);

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(MEMBER_GROUP_ID).slice(1)).toEqual(['mention answer', 'reply answer']);
    expect((await memberOf(h, TG.hidden)).doneAt).not.toBeNull();
  });

  it('answers a reply to the introduction in the member chat', async () => {
    const h = await createDoor({ register });
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    h.model.script(text('intro reply answer'));

    await h.send(botMembership({ id: MEMBER_GROUP_ID, type: 'supergroup' }, 'member', TG.admin));
    const introduction = h.tg.latestShown(MEMBER_GROUP_ID);
    await h.send(replyToBot(TG.member, MEMBER_GROUP_ID, introduction.messageId, 'who is bringing the tea?'));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(MEMBER_GROUP_ID).at(-1)).toBe('intro reply answer');
  });

  it('takes a reply to the welcome, the welcome back or a reminder as talk with the newcomer, not a question', async () => {
    const h = await createDoor({ register, reminderHours: 24 });
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    h.model.script(text('should never be sent'));

    const welcome = await join(h, TG.hidden);
    await h.advance(24 * HOUR);
    const reminder = h.tg.latestShown(MEMBER_GROUP_ID);
    const firstWelcome = await join(h, TG.amina);
    await press(h, TG.amina, firstWelcome);
    await leave(h, TG.amina);
    await h.send(chatMemberUpdate(MEMBER_GROUP_ID, TG.amina, 'left', 'member'));
    const back = h.tg.latestShown(MEMBER_GROUP_ID);
    expect(new Set([welcome.messageId, reminder.messageId, back.messageId]).size).toBe(3);
    const shown = h.tg.textsTo(MEMBER_GROUP_ID).length;

    for (const message of [welcome, reminder, back]) {
      await h.send(replyToBot(TG.member, MEMBER_GROUP_ID, message.messageId, 'Welcome, nice to have you!'));
    }

    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(MEMBER_GROUP_ID)).toHaveLength(shown);
  });

  it('still answers a mention made in a reply to a door message', async () => {
    const h = await createDoor({ register });
    h.tg.setStatus(MEMBER_GROUP_ID, TG.member.id, 'member');
    h.model.script(text('mention answer'));

    const welcome = await join(h, TG.hidden);
    await h.send(replyToBot(TG.member, MEMBER_GROUP_ID, welcome.messageId, `${BOT_MENTION} when is the next meetup?`));

    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(MEMBER_GROUP_ID).at(-1)).toBe('mention answer');
  });

  it('keeps the member chat silent when the register lists it as an exec group, not a members group', async () => {
    const asExec: AccessRegister = {
      ...register,
      groups: register.groups.map((group) => (group.chatId === MEMBER_GROUP_ID ? { ...group, kind: 'exec' as const } : group)),
    };
    const h = await createDoor({ register: asExec });
    h.tg.setStatus(GROUP_ID, TG.amina.id, 'member');
    h.tg.setStatus(MEMBER_GROUP_ID, TG.amina.id, 'member');
    h.model.script(text('should never be sent'));

    await h.send(groupText(TG.amina, MEMBER_GROUP_ID, `${BOT_MENTION} who is bringing the tea?`));

    expect(h.tg.textsTo(MEMBER_GROUP_ID)).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a stranger in the member chat as a member', async () => {
    const h = await createDoor({ register });
    h.model.script(text('Hello from the member chat.'));

    await h.send(groupText(TG.stranger, MEMBER_GROUP_ID, `${BOT_MENTION} hello`));

    expect(h.tg.textsTo(MEMBER_GROUP_ID)).toEqual(['Hello from the member chat.']);
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.callsOf('getChatMember')).toEqual([]);
  });
});
