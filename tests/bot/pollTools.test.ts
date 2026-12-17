import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { memberToolList } from '../../src/tools/definitions';
import { MEMBER_TOOL_REFUSAL } from '../../src/tools/runner';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, poll as pollUpdate, pollAnswer, privateText, topicText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const OTHER_CHAT = -1001000000999;
const MEMBER_REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: { telegramId: TG.amina.id, name: 'Amina' } as never,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

/** Amina asks in the exec group; the model calls one tool. Returns the tool result. */
async function ask(h: Harness, name: string, input: unknown, send = () => groupText(TG.amina, GROUP_ID, `${BOT_MENTION} please`)) {
  h.model.script(tool(name, input), text('Done.'));
  await h.send(send());
  return h.model.toolResults(h.model.requests.length - 1)[0]!;
}

const parsed = (result: { content?: unknown }): Record<string, unknown> => JSON.parse(result.content as string) as Record<string, unknown>;
const lastCard = (h: Harness) => h.tg.cardsIn(GROUP_ID).at(-1)!;

async function postPoll(h: Harness, input: Record<string, unknown> = { question: 'Lunch?', options: ['Pizza', 'Sushi'] }) {
  await ask(h, 'create_poll', input);
  const card = lastCard(h);
  await h.press(TG.amina, card, '✅ Do it');
  return card;
}

describe('create_poll', () => {
  it('posts a card and sends nothing before the press', async () => {
    const h = await createHarness();
    const result = await ask(h, 'create_poll', { question: 'Lunch?', options: ['Pizza', 'Sushi'] });

    expect(parsed(result)).toEqual({ status: 'awaiting_confirmation' });
    expect(lastCard(h).text).toBe('Post a poll\n\nLunch?\n1. Pizza\n2. Sushi');
    expect(h.tg.callsOf('sendPoll')).toEqual([]);
  });

  it('sends one named single-answer poll on the press, and a second press sends nothing', async () => {
    const h = await createHarness();
    const card = await postPoll(h);
    await h.press(TG.amina, card, '✅ Do it');

    const sent = h.tg.callsOf('sendPoll');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({
      chat_id: GROUP_ID,
      question: 'Lunch?',
      options: [{ text: 'Pizza' }, { text: 'Sushi' }],
      is_anonymous: false,
      allows_multiple_answers: false,
    });
    const stored = await h.rawStore.listPollsInChat(GROUP_ID, 10);
    expect(stored.map((p) => [p.question, p.options, p.anonymous, p.multiple, p.messageId, p.createdBy])).toEqual([
      ['Lunch?', ['Pizza', 'Sushi'], false, false, sent[0]!.messageId, TG.amina.id],
    ]);
    expect(lastCard(h).text).toContain('✅ Poll posted');
  });

  it('sends an anonymous multiple-answer poll when asked, in the topic it was asked in', async () => {
    const h = await createHarness();
    await ask(h, 'create_poll', { question: 'Days?', options: ['Mon', 'Tue', 'Wed'], anonymous: true, multiple: true }, () => topicText(TG.amina, GROUP_ID, 9, `${BOT_MENTION} please`));
    expect(lastCard(h).text).toBe('Post an anonymous poll\n\nDays?\n1. Mon\n2. Tue\n3. Wed\nSeveral answers allowed');
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('sendPoll')[0]!.payload).toMatchObject({ is_anonymous: true, allows_multiple_answers: true, message_thread_id: 9 });
    expect((await h.rawStore.listPollsInChat(GROUP_ID, 10))[0]).toMatchObject({ anonymous: true, multiple: true, threadId: 9 });
  });

  it('refuses fewer than 2 and more than 10 options, and an overlong question or option', async () => {
    const h = await createHarness();
    const eleven = Array.from({ length: 11 }, (_, i) => `O${i}`);
    for (const input of [
      { question: 'Q', options: ['one'] },
      { question: 'Q', options: eleven },
      { question: 'Q'.repeat(301), options: ['a', 'b'] },
      { question: 'Q', options: ['a', 'b'.repeat(101)] },
    ]) {
      const result = await ask(h, 'create_poll', input);
      expect(result.is_error).toBe(true);
    }
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('is refused for a person who is not an exec, with no card and no poll', async () => {
    const h = await createHarness();
    h.model.script(tool('create_poll', { question: 'Q', options: ['a', 'b'] }), text('No.'));
    await h.send(groupText(TG.member, GROUP_ID, `${BOT_MENTION} please`));

    expect(h.tg.callsOf('sendPoll')).toEqual([]);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('refuses the tool to a member', async () => {
    const h = await createHarness({ register: MEMBER_REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    const result = await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'] }, () => privateText(TG.member, 'please'));

    expect(result.content).toBe(JSON.stringify({ error: MEMBER_TOOL_REFUSAL }));
    expect(h.tg.callsOf('sendPoll')).toEqual([]);
  });
});

describe('close_poll', () => {
  it('stops the poll on the press, stores the final counts and refuses a second close', async () => {
    const h = await createHarness();
    await postPoll(h);
    const messageId = h.tg.callsOf('sendPoll')[0]!.messageId!;
    h.tg.setPollCounts(GROUP_ID, messageId, [3, 1]);

    await ask(h, 'close_poll', {});
    expect(lastCard(h).text).toBe('Close a poll\n\nLunch?');
    expect(h.tg.callsOf('stopPoll')).toEqual([]);
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('stopPoll').map((c) => c.payload)).toMatchObject([{ chat_id: GROUP_ID, message_id: messageId }]);
    const stored = (await h.rawStore.listPollsInChat(GROUP_ID, 10))[0]!;
    expect(stored.closedAt).not.toBeNull();
    expect(stored.totals).toEqual({ counts: [3, 1], voters: 4 });
    expect(lastCard(h).text).toContain('✅ Poll closed');

    const again = await ask(h, 'close_poll', {});
    expect(again.is_error).toBe(true);
  });

  it('finds no poll in a chat where Rais made none', async () => {
    const h = await createHarness();
    const result = await ask(h, 'close_poll', {});

    expect(result.is_error).toBe(true);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });
});

describe('poll_results', () => {
  async function votedPoll(h: Harness, anonymous: boolean) {
    await postPoll(h, { question: 'Lunch?', options: ['Pizza', 'Sushi'], anonymous });
    const messageId = h.tg.callsOf('sendPoll')[0]!.messageId!;
    const pollId = h.tg.pollIdOf(GROUP_ID, messageId);
    if (!anonymous) {
      await h.send(pollAnswer(TG.bek, pollId, [1]));
      await h.send(pollAnswer(TG.member, pollId, [0]));
    }
    await h.send(pollUpdate(pollId, { texts: ['Pizza', 'Sushi'], counts: [1, 1], anonymous }));
    return pollId;
  }

  it('names who voted what in a named poll: register name first, then the first name', async () => {
    const h = await createHarness();
    await h.rawStore.insertRegisterPerson({ name: 'Bek Register', telegramId: TG.bek.id, source: 'card', now: new Date('2026-11-08T12:00:00.000Z') });
    await votedPoll(h, false);

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ question: 'Lunch?', anonymous: false, closed: false, voters: 2, options: [{ text: 'Pizza', votes: 1 }, { text: 'Sushi', votes: 1 }] });
    const votes = (result.votes as { voter: string; choices: string[] }[]).slice().sort((a, b) => a.voter.localeCompare(b.voter));
    expect(votes.map((vote) => vote.choices)).toEqual([['Sushi'], ['Pizza']]);
    expect(votes[0]!.voter).toBe('Bek Register');
    expect(votes[1]!.voter).not.toBe('');
  });

  it('gives counts only for an anonymous poll', async () => {
    const h = await createHarness();
    await votedPoll(h, true);

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ anonymous: true, voters: 2, options: [{ text: 'Pizza', votes: 1 }, { text: 'Sushi', votes: 1 }] });
    expect(result).not.toHaveProperty('votes');
  });

  it('lets a member read a poll of a chat they are in, and no poll of another chat', async () => {
    const h = await createHarness({ register: MEMBER_REGISTER });
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    await h.rawStore.savePoll({ telegramPollId: 'p-mine', chatId: DE_MEMBERS, threadId: null, messageId: 10, question: 'Our poll', options: ['A', 'B'], anonymous: true, multiple: false, createdBy: TG.amina.id, createdAt: new Date('2026-11-08T12:00:00.000Z') });
    await h.rawStore.savePoll({ telegramPollId: 'p-other', chatId: OTHER_CHAT, threadId: null, messageId: 11, question: 'Secret poll', options: ['X', 'Y'], anonymous: true, multiple: false, createdBy: TG.amina.id, createdAt: new Date('2026-11-08T13:00:00.000Z') });

    const own = parsed(await ask(h, 'poll_results', {}, () => privateText(TG.member, 'how did it go')));
    expect(own).toMatchObject({ question: 'Our poll', options: [{ text: 'A', votes: 0 }, { text: 'B', votes: 0 }] });

    const secret = await ask(h, 'poll_results', { poll: 'Secret' }, () => privateText(TG.member, 'and the secret one'));
    expect(secret.is_error).toBe(true);
    expect(secret.content).not.toContain('Secret poll');
  });
});

describe('pin_message and unpin_message', () => {
  const repliedTo = () =>
    groupText(TG.amina, GROUP_ID, `${BOT_MENTION} pin this`, {
      reply_to_message: { message_id: 4242, date: 0, chat: { id: GROUP_ID, type: 'supergroup', title: 'Group' }, from: TG.bek, text: 'Meeting at 6' },
    });

  it('pins the replied-to message silently on the press only', async () => {
    const h = await createHarness();
    await ask(h, 'pin_message', {}, repliedTo);
    expect(lastCard(h).text).toBe('Pin a message\n\nThe message you replied to\nWithout a notification');
    expect(h.tg.callsOf('pinChatMessage')).toEqual([]);

    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('pinChatMessage').map((c) => c.payload)).toEqual([{ chat_id: GROUP_ID, message_id: 4242, disable_notification: true }]);
    expect(lastCard(h).text).toContain('✅ Pinned');
  });

  it('pins and unpins the latest poll when there is no reply', async () => {
    const h = await createHarness();
    await postPoll(h);
    const messageId = h.tg.callsOf('sendPoll')[0]!.messageId!;

    await ask(h, 'pin_message', {});
    expect(lastCard(h).text).toBe('Pin a message\n\nPoll: Lunch?\nWithout a notification');
    await h.press(TG.amina, lastCard(h), '✅ Do it');
    expect(h.tg.callsOf('pinChatMessage')[0]!.payload).toMatchObject({ message_id: messageId, disable_notification: true });

    await ask(h, 'unpin_message', {});
    await h.press(TG.amina, lastCard(h), '✅ Do it');
    expect(h.tg.callsOf('unpinChatMessage').map((c) => c.payload)).toEqual([{ chat_id: GROUP_ID, message_id: messageId }]);
    expect(lastCard(h).text).toContain('✅ Unpinned');
  });

  it('has nothing to pin without a reply or a poll', async () => {
    const h = await createHarness();
    const result = await ask(h, 'pin_message', {});

    expect(result.is_error).toBe(true);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('ends the card with a clear status when the bot may not pin', async () => {
    const h = await createHarness();
    await ask(h, 'pin_message', {}, repliedTo);
    h.tg.failNext('pinChatMessage', 400, 'Bad Request: not enough rights to pin a message');

    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(lastCard(h).text).toContain('⚠️ Not done: I have no right to pin messages here. Make me an admin who can pin, then ask again.');
  });
});

describe('the member tool list', () => {
  it('holds poll_results and no other poll or pin tool', () => {
    const names = memberToolList(true).map((t) => t.name);
    expect(names).toContain('poll_results');
    expect(names.filter((name) => /poll|pin/.test(name))).toEqual(['poll_results']);
  });
});
