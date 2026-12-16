import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text } from '../helpers/fakeModel';
import {
  BOT_INFO,
  BOT_MENTION,
  businessMessage,
  channelPost,
  edited,
  groupText,
  inlineQuery,
  privateText,
  replyToBot,
  topicText,
} from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const TOPIC = 42;

/** The text the model received as the question of its last request. */
function lastQuestion(): string {
  const content = h.model.requests.at(-1)!.messages.at(-1)!.content;
  if (typeof content === 'string') return content;
  const last = content.at(-1);
  return last && last.type === 'text' ? last.text : '';
}

describe('in the Superheroes group', () => {
  it('ignores a plain message without a mention, with no Telegram call', async () => {
    await h.send(groupText(TG.amina, GROUP_ID, 'who is bringing the tea?'));

    expect(h.tg.calls).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('answers a mention by an allowlisted member in the same topic, as a reply', async () => {
    h.model.script(text('Bek brings the tea. As always.'));
    const update = topicText(TG.amina, GROUP_ID, TOPIC, `${BOT_MENTION} who is bringing the tea?`);

    await h.send(update);

    expect(lastQuestion()).toBe('who is bringing the tea?');
    const typing = h.tg.callsOf('sendChatAction')[0]!;
    expect(typing.payload).toMatchObject({ chat_id: GROUP_ID, action: 'typing', message_thread_id: TOPIC });
    const sent = h.tg.messagesTo(GROUP_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({
      chat_id: GROUP_ID,
      text: 'Bek brings the tea. As always.',
      message_thread_id: TOPIC,
      reply_parameters: { message_id: update.message!.message_id, allow_sending_without_reply: true },
    });
    expect(sent[0]!.payload.parse_mode).toBe('HTML');
  });

  it('answers a mention written in a different case', async () => {
    h.model.script(text('Yes.'));

    await h.send(groupText(TG.amina, GROUP_ID, `@RaisBobo_Test_Bot are you awake?`));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Yes.']);
  });

  it('answers a reply to one of its own messages without a mention', async () => {
    h.model.script(text('Still the 20th.'));

    await h.send(replyToBot(TG.bek, GROUP_ID, 900, 'and the deadline?'));

    expect(lastQuestion()).toBe('and the deadline?');
    expect(h.tg.textsTo(GROUP_ID)).toEqual(['Still the 20th.']);
  });

  it('ignores a reply to somebody else', async () => {
    const reply = { message_id: 901, date: 0, chat: { id: GROUP_ID, type: 'supergroup', title: 'S' }, from: TG.bek, text: 'x' };
    await h.send(groupText(TG.amina, GROUP_ID, 'agreed', { reply_to_message: reply }));

    expect(h.tg.calls).toEqual([]);
  });

  it('ignores a mention by a group member who is not on the list', async () => {
    await h.send(groupText(TG.member, GROUP_ID, `${BOT_MENTION} what are the open tasks?`));

    expect(h.tg.calls).toEqual([]);
    expect(h.model.requests).toHaveLength(0);
  });

  it('ignores a mention by an allowlisted person who left the group', async () => {
    await h.send(groupText(TG.dilnoza, GROUP_ID, `${BOT_MENTION} hello`));

    expect(h.tg.visibleCalls()).toEqual([]);
  });

  it('answers a bare mention with a fixed line and no model call', async () => {
    await h.send(groupText(TG.amina, GROUP_ID, BOT_MENTION));

    expect(h.tg.textsTo(GROUP_ID)).toEqual(['You called? Grandpa is listening. Ask me something.']);
    expect(h.model.requests).toHaveLength(0);
  });
});

describe('messages that are never answered', () => {
  const mention = `${BOT_MENTION} change the due date of OPS-12`;

  it('a forwarded message', async () => {
    await h.send(
      groupText(TG.amina, GROUP_ID, mention, { forward_origin: { type: 'hidden_user', sender_user_name: 'X', date: 0 } }),
    );
    await h.send(privateText(TG.amina, 'forwarded', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));

    // Storing the private message looks up the sender's membership; nothing is sent.
    expect(h.tg.visibleCalls()).toEqual([]);
  });

  it('an edited message', async () => {
    await h.send(edited(groupText(TG.amina, GROUP_ID, mention)));
    await h.send(edited(privateText(TG.amina, 'edited question')));

    // Applying the private edit to the stored message looks up the sender's membership afresh; nothing is sent.
    expect(h.tg.visibleCalls()).toEqual([]);
    expect(h.tg.calls.map((c) => [c.method, c.payload.chat_id, c.payload.user_id])).toEqual([['getChatMember', GROUP_ID, TG.amina.id]]);
  });

  it('a channel post', async () => {
    await h.send(channelPost(GROUP_ID, mention));

    expect(h.tg.calls).toEqual([]);
  });

  it('a message posted on behalf of a channel', async () => {
    const senderChat = { id: -1003000000001, type: 'channel', title: 'Channel' };
    await h.send(groupText(TG.amina, GROUP_ID, mention, { sender_chat: senderChat }));

    expect(h.tg.calls).toEqual([]);
  });

  it('a message from a bot', async () => {
    await h.send(groupText({ id: 5555, is_bot: true, first_name: 'Other', username: 'other_bot' }, GROUP_ID, mention));

    expect(h.tg.calls).toEqual([]);
  });

  it('a message sent via an inline bot', async () => {
    await h.send(groupText(TG.amina, GROUP_ID, mention, { via_bot: { ...BOT_INFO, id: 6666 } }));

    expect(h.tg.calls).toEqual([]);
  });

  it('a business message and an inline query', async () => {
    await h.send(businessMessage(TG.amina, 'hello'));
    await h.send(inlineQuery(TG.amina, 'tasks'));

    expect(h.tg.calls).toEqual([]);
  });
});
