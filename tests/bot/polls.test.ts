import { afterAll, describe, expect, it } from 'vitest';
import { allowedUpdates } from '../../src/app';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { poll, pollAnswer } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const SEEDED = [{ persistentId: 'id-Pizza', text: 'Pizza', addedBy: null }, { persistentId: 'id-Sushi', text: 'Sushi', addedBy: null }, { persistentId: 'id-Soup', text: 'Soup', addedBy: null }];
const CREATED = new Date('2026-11-08T12:00:00.000Z');

async function seedPoll(h: Harness, telegramPollId = 'poll-1') {
  return h.rawStore.savePoll({
    telegramPollId,
    chatId: GROUP_ID,
    threadId: 7,
    messageId: 55,
    question: 'Lunch?',
    options: ['Pizza', 'Sushi', 'Soup'],
    anonymous: false,
    multiple: true,
    createdBy: TG.amina.id,
    createdAt: CREATED,
  });
}

describe('poll updates', () => {
  it('asks Telegram for poll and poll_answer updates', () => {
    expect(allowedUpdates(false)).toEqual(expect.arrayContaining(['poll', 'poll_answer']));
    expect(allowedUpdates(true)).toEqual(expect.arrayContaining(['poll', 'poll_answer']));
  });

  it('records a vote on a poll Rais created', async () => {
    const h = await createHarness();
    const stored = await seedPoll(h);
    h.now.value = new Date('2026-11-08T12:05:00.000Z');

    await h.send(pollAnswer(TG.bek, 'poll-1', [0, 2], ['id-Pizza', 'id-Soup']));

    expect(await h.rawStore.pollAnswers(stored.id)).toEqual([
      { pollId: stored.id, telegramUserId: TG.bek.id, optionIds: [0, 2], optionPersistentIds: ['id-Pizza', 'id-Soup'], voterName: TG.bek.first_name, answeredAt: h.now.value },
    ]);
  });

  it('replaces a person\'s earlier vote when they change it', async () => {
    const h = await createHarness();
    const stored = await seedPoll(h);

    await h.send(pollAnswer(TG.bek, 'poll-1', [0]));
    await h.send(pollAnswer(TG.bek, 'poll-1', [1]));
    await h.send(pollAnswer(TG.amina, 'poll-1', [2]));

    const answers = await h.rawStore.pollAnswers(stored.id);
    expect(answers.map((a) => [a.telegramUserId, a.optionIds]).sort()).toEqual([
      [TG.amina.id, [2]],
      [TG.bek.id, [1]],
    ].sort());
  });

  it('deletes the vote when the person retracts it', async () => {
    const h = await createHarness();
    const stored = await seedPoll(h);

    await h.send(pollAnswer(TG.bek, 'poll-1', [1]));
    await h.send(pollAnswer(TG.amina, 'poll-1', [0]));
    await h.send(pollAnswer(TG.bek, 'poll-1', []));

    const answers = await h.rawStore.pollAnswers(stored.id);
    expect(answers.map((a) => a.telegramUserId)).toEqual([TG.amina.id]);
  });

  it('ignores votes and updates of a poll Rais did not create', async () => {
    const h = await createHarness();
    const stored = await seedPoll(h);

    await h.send(pollAnswer(TG.bek, 'someone-elses', [0]));
    await h.send(poll('someone-elses', { counts: [3, 1], closed: true }));

    expect(await h.rawStore.pollAnswers(stored.id)).toEqual([]);
    expect(await h.rawStore.findPollByTelegramId('someone-elses')).toBeNull();
    expect((await h.rawStore.findPollByTelegramId('poll-1'))!.totals).toBeNull();
    expect(h.logs.join('\n')).not.toContain('poll_answer_failed');
  });

  it('stores the totals and the closed state from poll updates', async () => {
    const h = await createHarness();
    await seedPoll(h);

    await h.send(poll('poll-1', { texts: ['Pizza', 'Sushi', 'Soup'], counts: [2, 1, 0] }));
    let stored = (await h.rawStore.findPollByTelegramId('poll-1'))!;
    expect(stored.totals).toEqual({ counts: [2, 1, 0], voters: 3, options: SEEDED });
    expect(stored.closedAt).toBeNull();

    h.now.value = new Date('2026-11-08T13:00:00.000Z');
    await h.send(poll('poll-1', { texts: ['Pizza', 'Sushi', 'Soup'], counts: [3, 1, 0], closed: true }));
    stored = (await h.rawStore.findPollByTelegramId('poll-1'))!;
    expect(stored.totals).toEqual({ counts: [3, 1, 0], voters: 4, options: SEEDED });
    expect(stored.closedAt).toEqual(h.now.value);

    h.now.value = new Date('2026-11-08T14:00:00.000Z');
    await h.send(poll('poll-1', { texts: ['Pizza', 'Sushi', 'Soup'], counts: [3, 1, 0], closed: true }));
    expect((await h.rawStore.findPollByTelegramId('poll-1'))!.closedAt).toEqual(new Date('2026-11-08T13:00:00.000Z'));
  });

  it('replaces the stored options with the latest list when a member adds one or one is gone', async () => {
    const h = await createHarness();
    await seedPoll(h);

    await h.send(poll('poll-1', { texts: ['Pizza', 'Sushi', 'Soup', 'Tacos'], counts: [1, 0, 0, 2], addedBy: { 3: 'Dilnoza' } }));
    expect((await h.rawStore.findPollByTelegramId('poll-1'))!.totals).toEqual({
      counts: [1, 0, 0, 2],
      voters: 3,
      options: [...SEEDED, { persistentId: 'id-Tacos', text: 'Tacos', addedBy: 'Dilnoza' }],
    });

    await h.send(poll('poll-1', { texts: ['Pizza', 'Soup', 'Tacos'], counts: [1, 0, 2], addedBy: { 2: 'Dilnoza' } }));
    expect((await h.rawStore.findPollByTelegramId('poll-1'))!.totals).toEqual({
      counts: [1, 0, 2],
      voters: 3,
      options: [{ persistentId: 'id-Pizza', text: 'Pizza', addedBy: null }, { persistentId: 'id-Soup', text: 'Soup', addedBy: null }, { persistentId: 'id-Tacos', text: 'Tacos', addedBy: 'Dilnoza' }],
    });
  });

  it('writes no row for a vote on an anonymous poll', async () => {
    const h = await createHarness();
    const stored = await h.rawStore.savePoll({ telegramPollId: 'anon-1', chatId: GROUP_ID, threadId: null, messageId: 56, question: 'Secret?', options: ['A', 'B'], anonymous: true, multiple: false, createdBy: TG.amina.id, createdAt: CREATED });

    await h.send(pollAnswer(TG.bek, 'anon-1', [0]));

    expect(await h.rawStore.pollAnswers(stored.id)).toEqual([]);
  });

  it('keeps the closed counts when an older open update arrives after the close', async () => {
    const h = await createHarness();
    await seedPoll(h);
    await h.send(poll('poll-1', { texts: ['Pizza', 'Sushi', 'Soup'], counts: [3, 1, 0], closed: true }));
    await h.send(poll('poll-1', { texts: ['Pizza', 'Sushi', 'Soup'], counts: [1, 0, 0] }));

    const stored = (await h.rawStore.findPollByTelegramId('poll-1'))!;
    expect(stored.totals).toEqual({ counts: [3, 1, 0], voters: 4, options: SEEDED });
    expect(stored.closedAt).not.toBeNull();
    await h.rawStore.updatePollTotals(stored.id, { counts: [0, 0, 0], voters: 0 }, null);
    expect((await h.rawStore.findPollById(stored.id))!.totals).toEqual({ counts: [3, 1, 0], voters: 4, options: SEEDED });
  });

  it('deletes polls and their votes with the daily memory purge after 180 days', async () => {
    const h = await createHarness();
    const stored = await seedPoll(h);
    await h.send(pollAnswer(TG.bek, 'poll-1', [0]));
    h.now.value = new Date(CREATED.getTime() + 181 * 24 * 60 * 60 * 1000);

    await h.app.memory.purge();

    expect(await h.rawStore.findPollById(stored.id)).toBeNull();
    expect(await h.rawStore.pollAnswers(stored.id)).toEqual([]);
  });

  it('keeps no voter identity in the logs', async () => {
    const h = await createHarness();
    await seedPoll(h);
    await h.send(pollAnswer(TG.bek, 'poll-1', [0]));
    expect(h.logs.join('\n')).not.toContain(TG.bek.first_name);
  });
});

describe('poll store', () => {
  it('lists the polls of a chat newest first and saves a Telegram poll id once', async () => {
    const h = await createHarness();
    const first = await seedPoll(h, 'poll-a');
    const again = await seedPoll(h, 'poll-a');
    await h.rawStore.savePoll({
      telegramPollId: 'poll-b',
      chatId: GROUP_ID,
      threadId: null,
      messageId: 60,
      question: 'Later?',
      options: ['A', 'B'],
      anonymous: true,
      multiple: false,
      createdBy: TG.amina.id,
      createdAt: new Date(CREATED.getTime() + 1000),
    });
    await h.rawStore.savePoll({
      telegramPollId: 'poll-c',
      chatId: -1009999,
      threadId: null,
      messageId: 1,
      question: 'Elsewhere?',
      options: ['A', 'B'],
      anonymous: true,
      multiple: false,
      createdBy: TG.amina.id,
      createdAt: CREATED,
    });

    expect(again.id).toBe(first.id);
    const listed = await h.rawStore.listPollsInChat(GROUP_ID, 10);
    expect(listed.map((p) => p.telegramPollId)).toEqual(['poll-b', 'poll-a']);
    expect(listed[1]).toMatchObject({ threadId: 7, question: 'Lunch?', options: ['Pizza', 'Sushi', 'Soup'], multiple: true, anonymous: false, createdBy: TG.amina.id });
    expect(await h.rawStore.listPollsInChat(GROUP_ID, 1)).toHaveLength(1);
  });
});
