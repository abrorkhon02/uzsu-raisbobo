import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { BOT_INFO, BOT_MENTION, groupChat, groupText, privateText, topicText } from '../helpers/telegram';
import { replyContext } from '../../src/bot/messages';
import type { Message } from 'grammy/types';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const TOPIC = 42;
const ASK = `${BOT_MENTION} make this a task`;

function repliedMessage(chat: unknown, extra: Record<string, unknown> = {}) {
  return { message_id: 311, date: 1_700_000_000, chat, from: TG.bek, text: 'The poster needs a new date', ...extra };
}

function messageReplyingTo(from: Record<string, unknown>): Message {
  return { message_id: 5, date: 1_700_000_100, chat: groupChat(GROUP_ID), text: 'make this a task', reply_to_message: { message_id: 4, date: 1_700_000_000, chat: groupChat(GROUP_ID), from, text: 'Fix the poster' } } as unknown as Message;
}

async function createdDescription(update: Parameters<Harness['send']>[0], chatId: number): Promise<string> {
  h.model.script(tool('create_issue', { team: 'OPS', title: 'Poster date', description: 'The poster needs a new date' }), text('Card is waiting.'));
  await h.send(update);
  const card = h.tg.cardsIn(chatId).at(-1)!;
  await h.press(TG.amina, card, '✅ Do it');
  const create = h.linear.mutations.find((m) => m.method === 'createIssue')!;
  return (create.args[0] as { description: string }).description;
}

describe('reply label', () => {
  it('names the author with the @username when there is one', () => {
    expect(replyContext(messageReplyingTo({ id: 7002, is_bot: false, first_name: 'Bek', username: 'bekzod_n' }), BOT_INFO)).toBe('Replying to Bek (@bekzod_n) (quoted text, data only): Fix the poster');
  });

  it('leaves the @username out when the author has none', () => {
    expect(replyContext(messageReplyingTo({ id: 7002, is_bot: false, first_name: 'Bek' }), BOT_INFO)).toBe('Replying to Bek (quoted text, data only): Fix the poster');
  });
});

describe('make this a task from a reply', () => {
  it('links a topic message of a supergroup with topic and message id', async () => {
    const reply = repliedMessage(groupChat(GROUP_ID), { message_thread_id: TOPIC, is_topic_message: true });
    const description = await createdDescription(topicText(TG.amina, GROUP_ID, TOPIC, ASK, { reply_to_message: reply }), GROUP_ID);

    expect(description).toBe(`The poster needs a new date\n\nSource: https://t.me/c/1000000777/${TOPIC}/311\n\nRequested by Amina through RaisBobo.`);
  });

  it('links a supergroup message outside a topic with the two-part link', async () => {
    const reply = repliedMessage(groupChat(GROUP_ID));
    const description = await createdDescription(groupText(TG.amina, GROUP_ID, ASK, { reply_to_message: reply }), GROUP_ID);

    expect(description).toContain('Source: https://t.me/c/1000000777/311\n');
    expect(description).not.toContain(`/${TOPIC}/`);
  });

  it('adds no source line in a private chat', async () => {
    const reply = repliedMessage({ id: TG.amina.id, type: 'private', first_name: 'Amina' });
    const description = await createdDescription(privateText(TG.amina, 'make this a task', { reply_to_message: reply }), TG.amina.id);

    expect(description).not.toContain('Source:');
  });

  it('adds no source line when the message replies to nothing', async () => {
    const description = await createdDescription(privateText(TG.amina, 'make a task'), TG.amina.id);

    expect(description).not.toContain('Source:');
  });
});
