import { afterAll, describe, expect, it } from 'vitest';
import { allowedUpdates } from '../../src/app';
import { createHarness as createBase, GROUP_ID, MEMBER_GROUP_ID, MINUTE, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { text } from '../helpers/fakeModel';
import { createHarness as createDoor, join, leave } from '../helpers/doorHarness';
import { BOT_MENTION, botMembership, chatMemberUpdate, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('with the door off (MEMBER_GROUP_CHAT_ID unset)', () => {
  it('asks Telegram for no chat_member updates and for them only with the door on', () => {
    expect(allowedUpdates(false)).toEqual(['message', 'callback_query', 'my_chat_member']);
    expect(allowedUpdates(true)).toEqual(['message', 'callback_query', 'my_chat_member', 'chat_member']);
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
