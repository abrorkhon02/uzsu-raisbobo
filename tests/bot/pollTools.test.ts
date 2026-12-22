import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { memberToolList } from '../../src/tools/definitions';
import type { ActionPayload } from '../../src/tools/actions';
import { MEMBER_TOOL_REFUSAL } from '../../src/tools/runner';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, poll as pollUpdate, pollAnswer, privateText, topicText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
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
      allow_adding_options: false,
    });
    const stored = await h.rawStore.listPollsInChat(GROUP_ID, 10);
    expect(stored.map((p) => [p.question, p.options, p.anonymous, p.multiple, p.messageId, p.createdBy])).toEqual([
      ['Lunch?', ['Pizza', 'Sushi'], false, false, sent[0]!.messageId, TG.amina.id],
    ]);
    expect(lastCard(h).text).toBe('Poll posted.');
  });

  it('sends an anonymous multiple-answer poll when asked, in the topic it was asked in', async () => {
    const h = await createHarness();
    await ask(h, 'create_poll', { question: 'Days?', options: ['Mon', 'Tue', 'Wed'], anonymous: true, multiple: true }, () => topicText(TG.amina, GROUP_ID, 9, `${BOT_MENTION} please`));
    expect(lastCard(h).text).toBe('Post an anonymous poll\n\nDays?\n1. Mon\n2. Tue\n3. Wed\nSeveral answers allowed');
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('sendPoll')[0]!.payload).toMatchObject({ is_anonymous: true, allows_multiple_answers: true, allow_adding_options: false, message_thread_id: 9 });
    expect((await h.rawStore.listPollsInChat(GROUP_ID, 10))[0]).toMatchObject({ anonymous: true, multiple: true, threadId: 9 });
  });

  it('refuses fewer than 2 and more than 12 options, and an overlong question or option', async () => {
    const h = await createHarness();
    const thirteen = Array.from({ length: 13 }, (_, i) => `O${i}`);
    for (const input of [
      { question: 'Q', options: ['one'] },
      { question: 'Q', options: thirteen },
      { question: 'Q'.repeat(301), options: ['a', 'b'] },
      { question: 'Q', options: ['a', 'b'.repeat(101)] },
    ]) {
      const result = await ask(h, 'create_poll', input);
      expect(result.is_error).toBe(true);
    }
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('accepts 12 options', async () => {
    const h = await createHarness();
    const twelve = Array.from({ length: 12 }, (_, i) => `O${i}`);
    await postPoll(h, { question: 'Q', options: twelve });
    expect(h.tg.callsOf('sendPoll')[0]!.payload.options).toHaveLength(12);
  });

  it('sends allow_adding_options false for a stored create_poll card that predates the option', async () => {
    const h = await createHarness();
    const legacy = { kind: 'create_poll', askerName: 'Amina', question: 'Old?', options: ['a', 'b'], anonymous: false, multiple: false } satisfies ActionPayload;
    expect(await h.app.actions.propose(legacy, TG.amina.id, { chatId: GROUP_ID })).toBe(true);
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('sendPoll')[0]!.payload).toMatchObject({ allow_adding_options: false });
  });

  it('lets members add options, and says so on the card, only when that was asked for', async () => {
    const h = await createHarness();
    await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'], allow_adding_options: true });
    expect(lastCard(h).text).toBe('Post a poll\n\nQ\n1. a\n2. b\nMembers can add options');
    await h.press(TG.amina, lastCard(h), '✅ Do it');
    expect(h.tg.callsOf('sendPoll')[0]!.payload).toMatchObject({ allow_adding_options: true });
  });

  it('leaves member-added options off when turned off for a named poll', async () => {
    const h = await createHarness();
    await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'], allow_adding_options: false });
    expect(lastCard(h).text).not.toContain('Members can add options');
    await h.press(TG.amina, lastCard(h), '✅ Do it');
    expect(h.tg.callsOf('sendPoll')[0]!.payload).toMatchObject({ allow_adding_options: false });
  });

  it('refuses an anonymous poll that is set to let members add options, before any card', async () => {
    const h = await createHarness();
    const result = await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'], anonymous: true, allow_adding_options: true });
    expect(result.is_error).toBe(true);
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
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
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
    expect(stored.totals).toEqual({ counts: [3, 1], voters: 4, options: [{ persistentId: 'id-Pizza', text: 'Pizza', addedBy: null }, { persistentId: 'id-Sushi', text: 'Sushi', addedBy: null }] });
    expect(lastCard(h).text).toBe('Poll closed.');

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
      await h.send(pollAnswer(TG.bek, pollId, [1], ['id-Sushi']));
      await h.send(pollAnswer(TG.member, pollId, [0], ['id-Pizza']));
    }
    await h.send(pollUpdate(pollId, { texts: ['Pizza', 'Sushi'], counts: [1, 1], anonymous }));
    return pollId;
  }

  it('names who voted what in a named poll: register name first, then the stored Telegram name', async () => {
    const h = await createHarness();
    await h.rawStore.insertRegisterPerson({ name: 'Bek Register', telegramId: TG.bek.id, source: 'card', now: new Date('2026-11-08T12:00:00.000Z') });
    await votedPoll(h, false);

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ question: 'Lunch?', chat: 'group', anonymous: false, closed: false, voters: 2, shown: 2, truncated: false, options: [{ n: 1, text: 'Pizza', votes: 1 }, { n: 2, text: 'Sushi', votes: 1 }] });
    const votes = (result.votes as { voter: string; choices: number[] }[]).slice().sort((a, b) => a.voter.localeCompare(b.voter));
    expect(votes.map((vote) => vote.choices)).toEqual([[2], [1]]);
    expect(votes[0]!.voter).toBe('Bek Register');
    expect(votes[1]!.voter).toBe(TG.member.first_name);
  });

  it('shows a member-added option with its label, count and who added it', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.amina, pollId, [2], ['id-Tacos']));
    await h.send(pollUpdate(pollId, { texts: ['Pizza', 'Sushi', 'Tacos'], counts: [1, 1, 1], addedBy: { 2: 'Dilnoza' } }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result.options).toEqual([
      { n: 1, text: 'Pizza', votes: 1 },
      { n: 2, text: 'Sushi', votes: 1 },
      { n: 3, text: 'Tacos', addedBy: 'Dilnoza', votes: 1 },
    ]);
    expect(result.voters).toBe(3);
  });

  it('keeps a voter under their option by persistent id after another option is removed', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.bek, pollId, [1], ['id-Sushi']));
    await h.send(pollAnswer(TG.member, pollId, [0], ['id-Pizza']));
    await h.send(pollUpdate(pollId, { texts: ['Sushi'], counts: [1] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result.options).toMatchObject([{ n: 1, text: 'Sushi', votes: 1 }]);
    const votes = result.votes as { voter: string; choices: number[] }[];
    expect(votes.find((vote) => vote.voter === TG.bek.first_name)?.choices).toEqual([1]);
  });

  it('stores the option list with persistent ids when the poll is sent', async () => {
    const h = await createHarness();
    await postPoll(h);

    const stored = (await h.rawStore.listPollsInChat(GROUP_ID, 10))[0]!;

    expect(stored.totals).toEqual({
      counts: [0, 0],
      voters: 0,
      options: [{ persistentId: 'id-Pizza', text: 'Pizza', addedBy: null }, { persistentId: 'id-Sushi', text: 'Sushi', addedBy: null }],
    });
  });

  it('does not show a vote for Sushi under Pizza when Pizza is removed before any update arrives', async () => {
    const h = await createHarness();
    await postPoll(h, { question: 'Lunch?', options: ['Pizza', 'Sushi'] });
    const pollId = h.tg.pollIdOf(GROUP_ID, h.tg.callsOf('sendPoll')[0]!.messageId!);
    await h.send(pollAnswer(TG.bek, pollId, [0], ['id-Sushi']));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result.options).toEqual([{ n: 1, text: 'Pizza', votes: 0 }, { n: 2, text: 'Sushi', votes: 0 }]);
    expect(result.votes).toEqual([{ voter: TG.bek.first_name, choices: [2] }]);
  });

  it('does not give a replacement option with another persistent id the vote of the option it replaced', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.bek, pollId, [0], ['id-Pizza']));
    await h.send(pollUpdate(pollId, { texts: ['Burgers', 'Sushi'], counts: [0, 0] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ voters: 0, unattributed: 0, shown: 0, votes: [], options: [{ n: 1, text: 'Burgers', votes: 0 }, { n: 2, text: 'Sushi', votes: 0 }] });
  });

  it('reports totals 0 and voters 0 when a newer snapshot has no votes, whatever answers are stored', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.bek, pollId, [1], ['id-Sushi']));
    await h.send(pollUpdate(pollId, { texts: ['Pizza', 'Sushi'], counts: [0, 0] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ voters: 0, options: [{ n: 1, votes: 0 }, { n: 2, votes: 0 }] });
  });

  it('flags the names as possibly outdated when a stored named vote disagrees with the counts', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.bek, pollId, [0], ['id-Pizza']));
    await h.send(pollAnswer(TG.member, pollId, [1]));
    await h.send(pollUpdate(pollId, { texts: ['Pizza', 'Sushi'], counts: [0, 1] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ voters: 1, note: 'Some names may be out of date. Give the counts, and say in plain words that a name or two may have changed.', options: [{ n: 1, votes: 0 }, { n: 2, votes: 1 }] });
  });

  it('tells the model to go by the names when Telegram has not sent the counts yet', async () => {
    const h = await createHarness();
    await postPoll(h);
    const pollId = h.tg.pollIdOf(GROUP_ID, h.tg.callsOf('sendPoll')[0]!.messageId!);
    await h.send(pollAnswer(TG.bek, pollId, [1], ['id-Sushi']));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result.votes).toEqual([{ voter: TG.bek.first_name, choices: [2] }]);
    expect(result.note).toBe('The counts have not caught up with the named votes. Give the result from the names in votes, and say nothing about counts, tallies or how votes are stored.');
  });

  it('says that the poll is not in this group, not that polls cannot be read, when it was posted elsewhere', async () => {
    const h = await createHarness();
    await postPoll(h);

    const result = parsed(await ask(h, 'poll_results', { poll: 'picnic' }));

    expect(result).toEqual({
      error:
        'Rais can read the polls he posted, but none matches in this group; polls of another group are read there or in the private chat with Rais. Recent polls: "Lunch?". Give that as the reason; do not guess, and never say that you cannot read polls.',
    });
  });

  it('never places a vote stored without persistent ids, and counts it as unattributed', async () => {
    const h = await createHarness();
    await postPoll(h);
    const pollId = h.tg.pollIdOf(GROUP_ID, h.tg.callsOf('sendPoll')[0]!.messageId!);
    await h.send(pollAnswer(TG.bek, pollId, [0]));
    await h.send(pollUpdate(pollId, { texts: ['Pizza', 'Sushi'], counts: [1, 0] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ voters: 1, unattributed: 1, shown: 0, votes: [], options: [{ n: 1, votes: 1 }, { n: 2, votes: 0 }] });
  });

  it('counts one voter and lists no empty-choice voter when another voted for a deleted option', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.bek, pollId, [1], ['id-Sushi']));
    await h.send(pollAnswer(TG.member, pollId, [0], ['id-Pizza']));
    await h.send(pollUpdate(pollId, { texts: ['Sushi'], counts: [1] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ voters: 1, shown: 1, truncated: false, votes: [{ voter: TG.bek.first_name, choices: [1] }] });
  });

  it('does not place a vote stored without ids under an option once the options changed', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, false);
    await h.send(pollAnswer(TG.bek, pollId, [0]));
    await h.send(pollUpdate(pollId, { texts: ['Sushi'], counts: [0] }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ voters: 0, unattributed: 0, shown: 0, votes: [], options: [{ n: 1, text: 'Sushi', votes: 0 }] });
  });

  it('lists only the options Telegram still reports, with their own counts', async () => {
    const h = await createHarness();
    const pollId = await votedPoll(h, true);
    await h.send(pollUpdate(pollId, { texts: ['Sushi'], counts: [4], anonymous: true }));

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result.options).toEqual([{ n: 1, text: 'Sushi', votes: 4 }]);
  });

  it('gives counts only for an anonymous poll', async () => {
    const h = await createHarness();
    await votedPoll(h, true);

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ anonymous: true, voters: 2, options: [{ text: 'Pizza', votes: 1 }, { text: 'Sushi', votes: 1 }] });
    expect(result).not.toHaveProperty('votes');
  });

  it('refuses poll_results to a member', async () => {
    const h = await createHarness({ register: MEMBER_REGISTER });
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
    const result = await ask(h, 'poll_results', {}, () => privateText(TG.member, 'how did it go'));

    expect(result.content).toBe(JSON.stringify({ error: MEMBER_TOOL_REFUSAL }));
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
    expect(lastCard(h).text).toBe('Message pinned.');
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
    expect(lastCard(h).text).toBe('Message unpinned.');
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
  it('holds no poll or pin tool', () => {
    expect(memberToolList({ knowledge: true }).map((t) => t.name).filter((name) => /poll|pin/.test(name))).toEqual([]);
  });
});

describe('poll tool hardening', () => {
  it('lists at most 50 votes, takes totals from Telegram, reports the unlisted ones as truncated, and shows option numbers', async () => {
    const h = await createHarness();
    const stored = await h.rawStore.savePoll({ telegramPollId: 'big', chatId: GROUP_ID, threadId: null, messageId: 70, question: 'Big?', options: ['A', 'B'], anonymous: false, multiple: false, createdBy: TG.amina.id, createdAt: new Date('2026-11-08T12:00:00.000Z'), totals: { counts: [30, 30], voters: 60, options: [{ persistentId: 'id-A', text: 'A', addedBy: null }, { persistentId: 'id-B', text: 'B', addedBy: null }] } });
    for (let i = 0; i < 60; i += 1) await h.rawStore.recordPollAnswer({ pollId: stored.id, telegramUserId: 9000 + i, optionIds: [i % 2], optionPersistentIds: [i % 2 === 0 ? 'id-A' : 'id-B'], voterName: `Voter ${i}`, answeredAt: new Date(2026, 10, 8, 12, 0, i) });

    const result = parsed(await ask(h, 'poll_results', {}));

    expect(result).toMatchObject({ shown: 50, truncated: true, voters: 60, options: [{ n: 1, votes: 30 }, { n: 2, votes: 30 }] });
    expect(result.votes).toHaveLength(50);
    expect(JSON.stringify(result)).not.toContain(String(GROUP_ID));
  });

  it('refuses create_poll in a chat excluded from memory', async () => {
    const h = await createHarness({ register: { ...MEMBER_REGISTER, memory: { exclude: [GROUP_ID] } } });
    const result = await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'] });

    expect(result.is_error).toBe(true);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('ends a close card as closed when Telegram says the poll was already closed', async () => {
    const h = await createHarness();
    await postPoll(h);
    await ask(h, 'close_poll', {});
    h.tg.failNext('stopPoll', 400, 'Bad Request: poll has already been closed');
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(lastCard(h).text).toContain('already closed');
  });

  it('ends a close card as closed when the poll closed between the card and the press', async () => {
    const h = await createHarness();
    await postPoll(h);
    await ask(h, 'close_poll', {});
    const stored = (await h.rawStore.listPollsInChat(GROUP_ID, 1))[0]!;
    await h.rawStore.updatePollTotals(stored.id, { counts: [1, 0], voters: 1 }, new Date());
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('stopPoll')).toEqual([]);
    expect(lastCard(h).text).toContain('already closed');
  });

  it('refuses a press by someone other than the asker', async () => {
    const h = await createHarness();
    await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'] });
    await h.press(TG.bek, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('sendPoll')).toEqual([]);
  });

  it('refuses a press by an exec whose access was revoked', async () => {
    const h = await createHarness();
    await ask(h, 'create_poll', { question: 'Q', options: ['a', 'b'] });
    h.revoke(TG.amina);
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('sendPoll')).toEqual([]);
  });

  it('refuses a close card whose poll belongs to another chat, with no stopPoll call', async () => {
    const h = await createHarness();
    const elsewhere = await h.rawStore.savePoll({ telegramPollId: 'other', chatId: DE_MEMBERS, threadId: null, messageId: 91, question: 'Elsewhere?', options: ['A', 'B'], anonymous: false, multiple: false, createdBy: TG.amina.id, createdAt: new Date('2026-11-08T12:00:00.000Z') });
    const listing = vi.spyOn(h.rawStore, 'listPollsInChat').mockResolvedValueOnce([elsewhere]);
    await ask(h, 'close_poll', {});
    listing.mockRestore();
    expect(lastCard(h).text).toBe('Close a poll\n\nElsewhere?');
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(h.tg.callsOf('stopPoll')).toEqual([]);
    expect(lastCard(h).text).toContain('already closed');
    expect((await h.rawStore.findPollById(elsewhere.id))!.closedAt).toBeNull();
  });

  it('says there is nothing to unpin without a reply or a poll', async () => {
    const h = await createHarness();
    const result = await ask(h, 'unpin_message', {});

    expect(result.is_error).toBe(true);
    expect(result.content).toBe(JSON.stringify({ error: 'Nothing to unpin: ask the person to reply to the pinned message, or create a poll first. Nothing was proposed.' }));
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('closes the poll of the topic it was asked in over a newer poll of another topic', async () => {
    const h = await createHarness();
    const base = { chatId: GROUP_ID, options: ['A', 'B'], anonymous: false, multiple: false, createdBy: TG.amina.id };
    await h.rawStore.savePoll({ ...base, telegramPollId: 'p5', threadId: 5, messageId: 51, question: 'Topic five?', createdAt: new Date('2026-11-08T12:00:00.000Z') });
    await h.rawStore.savePoll({ ...base, telegramPollId: 'p6', threadId: 6, messageId: 61, question: 'Topic six?', createdAt: new Date('2026-11-08T13:00:00.000Z') });
    await ask(h, 'close_poll', {}, () => topicText(TG.amina, GROUP_ID, 5, `${BOT_MENTION} please`));

    expect(lastCard(h).text).toBe('Close a poll\n\nTopic five?');
  });

  it('lists the 5 newest poll questions when poll_results finds no match', async () => {
    const h = await createHarness();
    for (let i = 1; i <= 6; i += 1) {
      await h.rawStore.savePoll({ telegramPollId: `r${i}`, chatId: GROUP_ID, threadId: null, messageId: 100 + i, question: `Question ${i}?`, options: ['A', 'B'], anonymous: false, multiple: false, createdBy: TG.amina.id, createdAt: new Date(2026, 10, 8, 12, i) });
    }
    const result = await ask(h, 'poll_results', { poll: 'nomatch' });

    expect(result.is_error).toBe(true);
    expect(result.content).toBe(
      JSON.stringify({ error: 'Rais can read the polls he posted, but none matches in this group; polls of another group are read there or in the private chat with Rais. Recent polls: "Question 6?"; "Question 5?"; "Question 4?"; "Question 3?"; "Question 2?". Give that as the reason; do not guess, and never say that you cannot read polls.' }),
    );
  });

  it('gives the poll-specific message, not the Linear one, when the store fails in a poll tool', async () => {
    const h = await createHarness();
    const expected = JSON.stringify({ error: 'Polls could not be read or stored just now. Tell the person to try again later.' });

    h.failStore('listPollsInChat');
    const closing = await ask(h, 'close_poll', {});
    expect(closing.is_error).toBe(true);
    expect(closing.content).toBe(expected);

    h.failStore('listPollsInChat');
    const results = await ask(h, 'poll_results', {});
    expect(results.is_error).toBe(true);
    expect(results.content).toBe(expected);
  });

  it('says the unpin has no right when the bot may not unpin', async () => {
    const h = await createHarness();
    await postPoll(h);
    await ask(h, 'unpin_message', {});
    h.tg.failNext('unpinChatMessage', 400, 'Bad Request: not enough rights to unpin a message');
    await h.press(TG.amina, lastCard(h), '✅ Do it');

    expect(lastCard(h).text).toContain('no right to pin');
  });
});
