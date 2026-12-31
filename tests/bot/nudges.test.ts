import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { instantAt, sendTime } from '../../src/nudges/rules';
import { nudgeCopy } from '../../src/nudges/words';
import { createChatApi } from '../../src/web/chat';
import {
  createHarness,
  GROUP,
  groupText,
  loseNextAnswer,
  makeIssue,
  DEPARTMENTS_CONFIG,
  privateCallback,
  registerOwnWord,
  seedLinear,
  STATES,
  suspended,
  TEAMS,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
  type HarnessOptions,
} from '../helpers/reminderHarness';
import { FakeLinear } from '../helpers/reminderLinear';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Amina owns the register and leads; Bekzod and Dilnoza are executives of Germany. */
const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id, TG.dilnoza.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: null,
};

type Who = typeof TG.bek;

const POSTER = 'DE_OPS:p1';
const GALA = { id: 'p1', identifier: 'OPS-12', title: 'Poster for the gala', dueDate: '2026-11-07', assigneeId: 'lu-bek' };

let h: Harness;
let de: FakeLinear;
let uk: FakeLinear;

async function open(options: HarnessOptions = {}): Promise<Harness> {
  const harness = await createHarness({
    register: REGISTER,
    started: [TG.amina, TG.bek, TG.dilnoza],
    workspaces: { DE_OPS: de, UK_OPS: uk },
    ...options,
  });
  harness.tg.setStatus(GROUP.chatId, TG.dilnoza.id, 'member');
  return harness;
}

beforeEach(async () => {
  de = seedLinear(new FakeLinear());
  uk = seedLinear(new FakeLinear());
  de.setIssue(makeIssue(GALA));
  h = await open();
  for (const who of [TG.bek, TG.dilnoza]) {
    await h.store.insertRegisterPerson({ name: who.first_name, telegramId: who.id, country: 'DE', source: 'card', now: h.now.value });
  }
});

/** `who` asks in private and the model calls the tool. Returns what the tool answered. */
async function ask(who: Who, input: Record<string, unknown> = {}, words = 'remind Bekzod of the poster', name = 'remind_about_task'): Promise<string> {
  // A later turn first asks the model for a brief of the conversation, without tools: only the answer call gets the tool.
  let called = false;
  h.model.repeat((params) => {
    if (called || (params.tools ?? []).length === 0) return text('Done.');
    called = true;
    return tool(name, name === 'remind_about_task' ? { task: POSTER, ...input } : input);
  });
  await h.send(privateText(who, words));
  // A later turn may carry the tools it loads ahead of the call's own result.
  return h.model.toolResults(h.model.requests.length - 1).at(-1)!.content as string;
}

/** Dilnoza is taken out of the team of the poster in Linear. */
const leave = (): void => {
  const teamsOf = de.userTeams.bind(de);
  de.userTeams = async (userId) => {
    const found = await teamsOf(userId);
    return found === null || userId !== 'lu-dilnoza' ? found : { ...found, teamIds: [TEAMS.design.id] };
  };
};

const refusal = (why: string): string => JSON.stringify({ error: `Not proposed: ${why}` });
const cardOf = (who: Who) => h.tg.cardsIn(who.id).at(-1)!;
const shown = (who: Who, messageId: number) => h.tg.message(who.id, messageId);

async function press(who: Who, messageId: number, label: string): Promise<void> {
  const button = shown(who, messageId).buttons.find((each) => each.text === label)!;
  await h.send(privateCallback(who, button.data!, messageId));
}

/** Asks and presses Do it. */
async function set(who: Who, input: Record<string, unknown> = {}): Promise<number> {
  await ask(who, input);
  const { messageId } = cardOf(who);
  await press(who, messageId, '✅ Do it');
  return messageId;
}

/** The private messages about a task asked of somebody, or their own. */
const reminded = (harness: Harness, who: Who): string[] => harness.tg.textsTo(who.id).filter((value) => / asks about |^Your reminder:/.test(value));

async function tickAt(local: string, zone: 'Europe/Berlin' | 'Europe/London' = 'Europe/Berlin'): Promise<void> {
  const [date, time] = local.split(' ') as [string, string];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  h.now.value = instantAt(date, hour * 60 + minute, zone);
  await h.full.reminders!.nudges!.tick();
}

// A chat turn takes about 1.5 s: a private message waits for the rest of its burst.
describe('a reminder of a task, asked through Rais', { timeout: 20_000 }, () => {
  it('goes to the assignee at the asked time with who asks and the due date, and the card then says Reminded', async () => {
    const card = await set(TG.dilnoza, { when: '2026-10-29 10:00' });

    expect(shown(TG.dilnoza, card).text).toBe('Remind Bekzod of Poster for the gala, tomorrow 10:00\n\nReminder set for tomorrow 10:00.');
    expect(shown(TG.dilnoza, card).buttons.map((button) => button.text)).toEqual(['Take back']);
    await tickAt('2026-10-29 09:59');
    expect(reminded(h, TG.bek)).toEqual([]);

    await tickAt('2026-10-29 10:00');

    expect(reminded(h, TG.bek)).toHaveLength(1);
    expect(reminded(h, TG.bek)[0]).toContain('Dilnoza asks about OPS-12 Poster for the gala, due 7 November');
    const message = h.tg.messagesTo(TG.bek.id).at(-1)!;
    expect(h.tg.message(TG.bek.id, message.messageId!).buttons.map((button) => button.text)).toEqual(['✅ Done', '👍 Got it', '💤 Tomorrow', '🔕 Stop for this task', 'Open in Linear']);
    expect(shown(TG.dilnoza, card).text).toContain('✅ Reminded');
    expect(shown(TG.dilnoza, card).buttons).toEqual([]);
  });

  it('is not sent a second time when its delivery is unknown and the process starts again', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });
    loseNextAnswer(h, TG.bek.id, 'reset');
    await tickAt('2026-10-29 10:00');
    expect(reminded(h, TG.bek)).toHaveLength(1);

    const again = await open({ store: h.store, linear: h.linear, now: h.now.value });
    await again.full.recover();
    await again.full.reminders!.nudges!.tick();

    expect(reminded(again, TG.bek)).toEqual([]);
  });

  it('is sent at the next tick when its slot could not be written', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });
    vi.spyOn(h.store, 'claimReminder').mockRejectedValueOnce(new Error('database away'));

    await tickAt('2026-10-29 10:00');
    expect(reminded(h, TG.bek)).toEqual([]);
    await tickAt('2026-10-29 10:01');

    expect(reminded(h, TG.bek)).toHaveLength(1);
  });

  const at = (local: string): Date => {
    const [date, time] = local.split(' ') as [string, string];
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return instantAt(date, hour * 60 + minute, 'Europe/Berlin');
  };

  it.each([
    ['now', {}, 'now'],
    ['a time that passed while the card waited', { when: '2026-10-28 20:58' }, 'today 20:58'],
  ])('asked for %s and confirmed after 21:00, goes at 8 the next morning, as the card says', async (_case, input, said) => {
    h.now.value = at('2026-10-28 20:58');
    await ask(TG.dilnoza, input);
    const { messageId } = cardOf(TG.dilnoza);
    h.now.value = at('2026-10-28 21:01');
    await press(TG.dilnoza, messageId, '✅ Do it');

    expect(shown(TG.dilnoza, messageId).text).toBe(`Remind Bekzod of Poster for the gala, ${said}\n\nReminder set for tomorrow 08:00.`);
    await tickAt('2026-10-29 08:00');
    expect(reminded(h, TG.bek)).toHaveLength(1);
  });

  it.each([
    ['the tick comes ten minutes after 21:00', ['2026-10-28 21:10'], [1], '2026-10-28'],
    ['the tick comes a minute later than that', ['2026-10-28 21:11', '2026-10-29 07:59', '2026-10-29 08:00'], [0, 0, 1], '2026-10-29'],
    ['no tick comes until the next morning', ['2026-10-29 08:00'], [1], '2026-10-29'],
  ])('set for 21:00 is sent when %s', async (_case, ticks, sent, day) => {
    await set(TG.dilnoza, { when: '2026-10-28 21:00' });

    const counts: number[] = [];
    for (const tick of ticks) {
      await tickAt(tick);
      counts.push(reminded(h, TG.bek).length);
    }

    expect(counts).toEqual(sent);
    // It counts for the day it went: the daily run of that day leaves the task to it.
    expect([...(await h.store.nudges.heldIssues(TG.bek.id, day))]).toEqual([POSTER]);
    expect(h.tg.textsTo(TG.dilnoza.id).filter((value) => value.includes('was not sent'))).toEqual([]);
  });

  it('set for the morning is not sent the day after, and the asker is told', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });

    await tickAt('2026-10-30 08:00');

    expect(reminded(h, TG.bek)).toEqual([]);
    expect(h.tg.lastTextTo(TG.dilnoza.id)).toBe('⚠️ Reminder to Bekzod about OPS-12 was not sent: it could not be sent on its day.');
  });

  it('waits while Linear does not say whose address the assignee has, and nobody is told that the task moved', async () => {
    const olga = TG.noUsername;
    h = await open({ register: { ...REGISTER, exec: [...REGISTER.exec, olga.id] }, started: [TG.amina, olga] });
    h.tg.setStatus(GROUP.chatId, olga.id, 'member');
    de.addUser({ id: 'lu-outsider', name: 'Olga Outsider', email: 'olga@example.org' });
    await registerOwnWord(h, olga, 'Olga Outsider', 'olga@example.org', 'DE_OPS:lu-before');
    de.setIssue(makeIssue({ ...GALA, assigneeId: 'lu-outsider' }));
    const account = vi.spyOn(de, 'account').mockResolvedValue(suspended('lu-before', 'olga@example.org'));
    const made = await h.full.reminders!.nudges!.create(TG.amina.id, { issueId: POSTER, userIds: null, at: at('2026-10-29 10:00') }, '00000000-0000-4000-8000-000000000009', null);
    expect(made).toMatchObject({ rows: [{ state: 'waiting' }] });

    account.mockRejectedValueOnce(new Error('Linear does not answer'));
    await tickAt('2026-10-29 10:00');
    expect([h.tg.textsTo(TG.amina.id), reminded(h, olga)]).toEqual([[], []]);
    await tickAt('2026-10-29 10:01');

    expect(reminded(h, olga)).toEqual([expect.stringContaining('Amina asks about OPS-12')]);
  });

  it('taken back while it was being checked says nothing about not being sent', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });
    const [row] = await h.store.nudges.listWaiting(TG.dilnoza.id);
    de.setIssue(makeIssue({ ...GALA, state: STATES.done }));
    const read = de.getIssue.bind(de);
    vi.spyOn(de, 'getIssue').mockImplementationOnce(async (id) => {
      await h.full.reminders!.nudges!.takeBack(TG.dilnoza.id, { batch: row!.batch });
      return read(id);
    });

    await tickAt('2026-10-29 10:00');

    expect(h.tg.textsTo(TG.dilnoza.id).filter((value) => value.includes('was not sent'))).toEqual([]);
    expect(await h.store.nudges.batch(TG.dilnoza.id, row!.batch)).toMatchObject([{ state: 'canceled' }]);
  });

  it.each([
    ['the register has without an email', 'Olim Testov', 'Olim asks about'],
    ['only Telegram has', null, 'Umid asks about'],
  ])('names the asker by the name %s', async (_case, registered, said) => {
    const olim = 7104;
    h = await open({ register: { ...REGISTER, owner: olim, exec: [...REGISTER.exec, olim] } });
    h.tg.accounts.set(olim, { first_name: 'Umid' });
    h.tg.setStatus(GROUP.chatId, olim, 'member');
    if (registered !== null) await h.store.insertRegisterPerson({ name: registered, telegramId: olim, country: 'DE', source: 'card', now: h.now.value });

    await h.full.reminders!.nudges!.create(olim, { issueId: POSTER, userIds: null, at: null }, '00000000-0000-4000-8000-000000000009', null);

    expect(reminded(h, TG.bek)).toEqual([expect.stringContaining(said)]);
  });

  describe('by an executive who is not in the team of the task', () => {
    it('is refused in the words for a task that does not exist', async () => {
      leave();

      const outside = await ask(TG.dilnoza);
      const missing = await ask(TG.dilnoza, { task: 'DE_OPS:OPS-999' });

      expect(outside).toContain('error');
      expect(outside.replace(':p1 ', ':# ')).toBe(missing.replace(':OPS-999 ', ':# '));
      expect(h.tg.cardsIn(TG.dilnoza.id)).toEqual([]);
    });

    it('is not named to them any more while it waits', async () => {
      await set(TG.dilnoza, { when: '2026-10-29 10:00' });
      leave();
      h.now.value = instantAt('2026-10-29', 9 * 60, 'Europe/Berlin');

      const listed = await ask(TG.dilnoza, {}, 'what reminders have I set', 'list_reminders');

      expect(await h.store.nudges.listWaiting(TG.dilnoza.id)).toHaveLength(1);
      expect(listed).not.toMatch(/OPS-12|Poster|Bekzod/);
    });

    it('is not set by the press on a card made before they left', async () => {
      await ask(TG.dilnoza);
      leave();

      await press(TG.dilnoza, cardOf(TG.dilnoza).messageId, '✅ Do it');

      expect(reminded(h, TG.bek)).toEqual([]);
      expect(await h.store.nudges.listWaiting(TG.dilnoza.id)).toEqual([]);
    });

    it('is not set by the press once no Linear account is linked to them, and says that', async () => {
      await ask(TG.dilnoza);
      for (const linear of [de, uk, h.linear]) {
        const teamsOf = linear.userTeams.bind(linear);
        linear.userTeams = async (userId) => (userId === 'lu-dilnoza' ? null : teamsOf(userId));
      }

      await press(TG.dilnoza, cardOf(TG.dilnoza).messageId, '✅ Do it');

      expect(reminded(h, TG.bek)).toEqual([]);
      expect(h.tg.messagesTo(TG.dilnoza.id).map(({ payload }) => payload.text)).toContain('Not set: no Linear account is linked to you now. Leadership can connect it in the people register.');
    });

    it.each([
      ['they left while it waited', leave],
      ['the task is done and Linear does not say whether they are', (): void => {
        de.setIssue(makeIssue({ ...GALA, state: STATES.done }));
        de.userTeams = () => Promise.reject(new Error('Linear does not answer'));
      }],
    ])('is not sent when %s, and neither the notice nor the card names it', async (_case, change) => {
      const card = await set(TG.dilnoza, { when: '2026-10-29 10:00' });
      change();

      await tickAt('2026-10-29 10:00');

      expect(reminded(h, TG.bek)).toEqual([]);
      expect(h.tg.textsTo(TG.dilnoza.id).filter((value) => value.includes('was not sent'))).toEqual(['⚠️ A reminder you asked for was not sent.']);
      expect(shown(TG.dilnoza, card).text).toBe('Reminder\n\n⚠️ A reminder you asked for was not sent.');
    });
  });

  it('shows no address of an assignee who has no name in Linear', async () => {
    de.setIssue({ ...makeIssue({ ...GALA, assigneeId: 'lu-x' }), assigneeName: 'sardor.x@example.org', assigneeEmail: 'sardor.x@example.org' });

    const result = await ask(TG.dilnoza);

    expect(result).toBe(refusal('Sardor has not started Rais.'));
  });

  it('is asked about, and nothing is taken back, when a reminder of the chat matches the same words', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });
    await h.store.createChatReminder({ chatId: TG.dilnoza.id, threadId: null, createdBy: TG.dilnoza.id, createdByTier: 'exec', text: 'Hang up the poster', dueAt: at('2026-10-29 12:00'), repeat: 'none', createdAt: h.now.value });

    const result = await ask(TG.dilnoza, { reminder: 'poster' }, 'cancel the reminder about the poster', 'cancel_reminder');

    expect(result).toContain('Several reminders match');
    expect(await h.store.nudges.listWaiting(TG.dilnoza.id)).toHaveLength(1);
    expect(await h.store.listActiveChatReminders({})).toHaveLength(1);
  });

  it('is taken 60 days ahead and refused on the 61st', async () => {
    const last = await ask(TG.dilnoza, { when: '2026-12-27 10:00' });
    const over = await ask(TG.dilnoza, { when: '2026-12-28 10:00' });

    expect(last).toContain('awaiting_confirmation');
    expect(over).toBe(refusal(nudgeCopy.tooFar));
  });

  it('is not taken back by another person', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });
    const [row] = await h.store.nudges.listWaiting(TG.dilnoza.id);
    const nudges = h.full.reminders!.nudges!;

    const taken = [...(await nudges.takeBack(TG.bek.id, { id: row!.id })), ...(await nudges.takeBack(TG.bek.id, { batch: row!.batch }))];

    expect(taken).toEqual([]);
    expect(await h.store.nudges.listWaiting(TG.dilnoza.id)).toHaveLength(1);
  });

  it('that would move onto a day holding one of the task is dropped as already there, once', async () => {
    await set(TG.dilnoza, { when: '2026-10-28 21:00' });
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });

    await tickAt('2026-10-29 07:59');
    await tickAt('2026-10-29 08:00');
    await tickAt('2026-10-29 08:01');

    expect(h.tg.textsTo(TG.dilnoza.id).filter((value) => value.includes('was not sent'))).toEqual([nudgeCopy.notSent('Bekzod', 'OPS-12', 'already')]);
  });

  it('is refused upwards, with no card', async () => {
    de.setIssue(makeIssue({ ...GALA, assigneeId: 'lu-amina' }));

    const result = await ask(TG.bek, {}, 'remind Amina of the poster');

    expect(result).toBe(refusal('You cannot remind Amina.'));
    expect(h.tg.cardsIn(TG.bek.id)).toEqual([]);
  });

  it('is refused on a task of another country', async () => {
    uk.setIssue(makeIssue(GALA));

    const result = await ask(TG.dilnoza, { task: 'UK_OPS:p1' });

    expect(result).toBe(refusal('You can remind only on tasks of your own country.'));
  });

  it('reaches, for an officer, only the tasks of their own teams', async () => {
    // Bekzod and Dilnoza are officers: in the exec group, not among the executives.
    h = await open({ register: { ...REGISTER, exec: [TG.amina.id], members: { dailyRequests: 100, maxAnswerTokens: 400 } } });
    await h.store.insertRegisterPerson({ name: 'Dilnoza', telegramId: TG.dilnoza.id, linearId: 'DE_OPS:lu-dilnoza', source: 'card', now: h.now.value });
    de.userTeams = async (id) => ({ user: (await de.listUsers()).find((user) => user.id === id)!, teamIds: [TEAMS.ops.id] });
    de.setIssue(makeIssue({ id: 'd1', identifier: 'DES-1', title: 'Logo', team: TEAMS.design, assigneeId: 'lu-bek' }));

    const other = await ask(TG.dilnoza, { task: 'DE_OPS:d1' });
    const own = await ask(TG.dilnoza);

    expect(other).toContain('cannot be seen with your Linear access');
    expect(other).not.toContain('Logo');
    expect(own).toContain('awaiting_confirmation');
  });

  it('says that somebody who paused has reminders paused, and nothing more', async () => {
    const bek = await h.store.ensurePerson('bekzod@example.org');
    await h.store.setPause(bek.id, new Date('2026-11-04T08:00:00.000Z'));

    const result = await ask(TG.dilnoza);

    expect(result).toBe(refusal('Bekzod has reminders paused.'));
    expect(h.tg.cardsIn(TG.dilnoza.id)).toEqual([]);
  });

  const dueToday = (): void => de.setIssue(makeIssue({ ...GALA, dueDate: '2026-10-28' }));
  /** The private messages of the daily run about the task. */
  const daily = (): string[] => h.tg.textsTo(TG.bek.id).filter((value) => value.includes('Poster for the gala') && !value.includes(' asks about '));
  const posts = () => h.tg.textsIn(GROUP.chatId, GROUP.opsTopic);

  it('that waits changes nothing about the daily run, also once it is taken back', async () => {
    dueToday();
    const card = await set(TG.dilnoza, { when: '2026-10-28 15:00' });

    await h.app.reminders.run();
    await press(TG.dilnoza, card, 'Take back');

    expect(daily()).toHaveLength(1);
  });

  it('that waits still goes after the daily run of its day', async () => {
    dueToday();
    await set(TG.dilnoza, { when: '2026-10-28 15:00' });

    await h.app.reminders.run();
    await tickAt('2026-10-28 15:00');

    expect(daily()).toHaveLength(1);
    expect(reminded(h, TG.bek)).toHaveLength(1);
  });

  it('that was sent takes the task out of the private message of the daily run, not out of the group', async () => {
    // The group of the tests belongs to another workspace than the tasks here.
    h = await open({ store: h.store, linear: h.linear, departments: { ...DEPARTMENTS_CONFIG, workspace: 'DE_OPS' } });
    dueToday();
    await set(TG.dilnoza);

    await h.app.reminders.run();

    expect(reminded(h, TG.bek)).toHaveLength(1);
    expect(daily()).toEqual([]);
    expect(posts()).toHaveLength(1);
  });

  it('can be asked and is sent after the daily run named the task', async () => {
    dueToday();
    await h.app.reminders.run();

    await set(TG.dilnoza);

    expect(reminded(h, TG.bek)).toHaveLength(1);
  });

  it('goes on the day the daily run sent the task as one put off to it', async () => {
    await set(TG.dilnoza, { when: '2026-10-28 15:00' });
    await h.store.scheduleSnooze((await h.store.ensurePerson('bekzod@example.org')).id, POSTER, '2026-10-28');

    await h.app.reminders.run();
    await tickAt('2026-10-28 15:00');

    expect(daily()).toHaveLength(1);
    expect(reminded(h, TG.bek)).toHaveLength(1);
  });

  it('that was sent ends a snooze due that day, and keeps one set after it', async () => {
    de.setIssue(makeIssue({ ...GALA, id: 'p2', identifier: 'OPS-13', title: 'Seating plan' }));
    await set(TG.dilnoza);
    await set(TG.dilnoza, { task: 'DE_OPS:p2' });
    const bek = await h.store.ensurePerson('bekzod@example.org');
    await h.store.scheduleSnooze(bek.id, POSTER, '2026-10-28');
    await h.store.scheduleSnooze(bek.id, 'DE_OPS:p2', '2026-10-29');

    await h.app.reminders.run();

    expect((await h.store.listSnoozes(bek.id, '9999-12-31')).map(({ issueId }) => issueId)).toEqual(['DE_OPS:p2']);
  });

  it('refuses the sixth of a day to one person and names the next free day', async () => {
    for (let n = 2; n <= 6; n += 1) de.setIssue(makeIssue({ ...GALA, id: `p${n}`, identifier: `OPS-${n}` }));
    for (let n = 2; n <= 5; n += 1) {
      const request = { issueId: `DE_OPS:p${n}`, userIds: null, at: instantAt('2026-10-29', 10 * 60, 'Europe/Berlin') };
      await h.full.reminders!.nudges!.create(TG.dilnoza.id, request, `00000000-0000-4000-8000-00000000000${n}`, null);
    }

    const fifth = await ask(TG.dilnoza, { when: '2026-10-29 10:00' });
    expect(fifth).not.toContain('Not proposed');
    await press(TG.dilnoza, cardOf(TG.dilnoza).messageId, '✅ Do it');
    const sixth = await ask(TG.dilnoza, { task: 'DE_OPS:p6', when: '2026-10-29 11:00' });

    expect(sixth).toBe(refusal('Bekzod has 5 reminders that day already. The next free day is 30 October.'));
  });

  it.each([
    ['the task is done by then', () => de.setIssue(makeIssue({ ...GALA, state: STATES.done })), 'the task is done or cancelled'],
    ['the task was given to somebody else', () => de.setIssue(makeIssue({ ...GALA, assigneeId: 'lu-amina' })), 'the task is with somebody else now'],
    ['the asker is no executive any more', () => h.tg.setStatus(GROUP.chatId, TG.dilnoza.id, 'left'), 'you may no longer remind them'],
  ])('is not sent when %s, and the asker is told in one line', async (_case, change, why) => {
    const card = await set(TG.dilnoza, { when: '2026-10-29 10:00' });
    change();

    await tickAt('2026-10-29 10:00');

    expect(reminded(h, TG.bek)).toEqual([]);
    expect(h.tg.lastTextTo(TG.dilnoza.id)).toBe(`⚠️ Reminder to Bekzod about OPS-12 was not sent: ${why}.`);
    expect(shown(TG.dilnoza, card).text).toContain(`Not sent: ${why}.`);
  });

  it('is taken back from its card and never sent', async () => {
    const card = await set(TG.dilnoza, { when: '2026-10-29 10:00' });

    await press(TG.dilnoza, card, 'Take back');
    await tickAt('2026-10-29 10:00');

    expect(shown(TG.dilnoza, card).text).toContain('Reminder taken back.');
    expect(reminded(h, TG.bek)).toEqual([]);
  });

  it('is listed and taken back in words', async () => {
    await set(TG.dilnoza, { when: '2026-10-29 10:00' });

    const listed = JSON.parse(await ask(TG.dilnoza, {}, 'what reminders have I set', 'list_reminders')) as { task_reminders: { who: string; task: string; due: string }[] };
    expect(listed.task_reminders).toEqual([expect.objectContaining({ who: 'Bekzod', task: 'OPS-12 Poster for the gala', due: '29 Oct 2026, 10:00' })]);
    await ask(TG.dilnoza, { reminder: 'OPS-12' }, 'cancel the reminder about OPS-12', 'cancel_reminder');
    await tickAt('2026-10-29 10:00');

    expect(reminded(h, TG.bek)).toEqual([]);
  });

  it('is not offered in a group', async () => {
    h.model.script(tool('remind_about_task', { task: POSTER }), text('Only in private.'));

    await h.send(groupText(TG.dilnoza, GROUP.chatId, '@raisbobo_test_bot remind Bekzod of the poster'));

    expect(h.model.toolResults(h.model.requests.length - 1)[0]).toMatchObject({ is_error: true });
    expect(h.tg.cardsIn(GROUP.chatId)).toEqual([]);
  });
});

describe('a reminder of a task for several people', { timeout: 20_000 }, () => {
  beforeEach(async () => {
    de.setIssue(makeIssue({ ...GALA, assigneeId: null }));
    de.setIssue(makeIssue({ ...GALA, id: 'a', identifier: 'OPS-13', parentId: 'p1', assigneeId: 'lu-bek' }));
    de.setIssue(makeIssue({ ...GALA, id: 'b', identifier: 'OPS-14', parentId: 'p1', assigneeId: 'lu-dilnoza' }));
    await h.store.addSharedTask({
      issueId: POSTER,
      askerId: TG.amina.id,
      identifier: 'OPS-12',
      title: GALA.title,
      url: 'https://linear.app/example/issue/OPS-12',
      passed: { title: GALA.title, dueDate: GALA.dueDate, labelIds: [] },
      createdAt: h.now.value,
    });
  });

  it('reminds everybody of their own part', async () => {
    await set(TG.amina);

    expect(reminded(h, TG.bek)[0]).toContain('Amina asks about OPS-13');
    expect(reminded(h, TG.dilnoza)[0]).toContain('Amina asks about OPS-14');
  });

  it('says once that reminders go out from 8 to 21, when the press moves them and in the app', async () => {
    h.now.value = instantAt('2026-10-28', 20 * 60 + 58, 'Europe/Berlin');
    await ask(TG.amina);
    h.now.value = instantAt('2026-10-28', 21 * 60 + 1, 'Europe/Berlin');
    await press(TG.amina, cardOf(TG.amina).messageId, '✅ Do it');

    expect(h.tg.textsTo(TG.amina.id).filter((value) => value.includes('8 to 21'))).toEqual(['Bekzod and Dilnoza get it tomorrow 08:00, as reminders go out from 8 to 21.']);

    await app().handle('task_unremind', TG.amina.id, { id: POSTER });
    const answer = await app().handle('task_remind', TG.amina.id, { id: POSTER, when: 'now', key: '00000000-0000-4000-8000-000000000002' });

    expect(answer).toEqual({ kind: 'ok', body: { state: 'ok', line: 'Reminder set for tomorrow 08:00. Bekzod and Dilnoza get it tomorrow 08:00, as reminders go out from 8 to 21.' } });
  });

  it('reminds only those named', async () => {
    await set(TG.amina, { people: ['Bekzod'] });

    expect(reminded(h, TG.bek)).toHaveLength(1);
    expect(reminded(h, TG.dilnoza)).toEqual([]);
  });

  it('reaches for somebody with one part, outside the team, that part alone', async () => {
    const teamsOf = de.userTeams.bind(de);
    de.userTeams = async (userId) => {
      const found = await teamsOf(userId);
      return found === null || userId !== 'lu-bek' ? found : { ...found, teamIds: [TEAMS.design.id] };
    };

    const main = await ask(TG.bek);
    const missing = await ask(TG.bek, { task: 'DE_OPS:OPS-999' });
    expect(main).toContain('error');
    expect(main.replace(':p1 ', ':# ')).toBe(missing.replace(':OPS-999 ', ':# '));
    expect(h.tg.cardsIn(TG.bek.id)).toEqual([]);

    const reminding = (id: string, n: number) => app().handle('task_remind', TG.bek.id, { id, when: 'now', key: `00000000-0000-4000-8000-00000000010${n}` });
    expect(await reminding(POSTER, 1)).toEqual(await reminding('DE_OPS:p404', 2));
    expect([...reminded(h, TG.bek), ...reminded(h, TG.dilnoza)]).toEqual([]);

    await ask(TG.bek, { task: 'DE_OPS:a' });
    expect(cardOf(TG.bek).text).toBe('Reminder\n\nRemind Bekzod of Poster for the gala, now');
    await press(TG.bek, cardOf(TG.bek).messageId, '✅ Do it');
    expect(reminded(h, TG.bek)).toEqual([expect.stringContaining('OPS-13')]);
    expect(reminded(h, TG.dilnoza)).toEqual([]);

    const takenBack = (id: string) => app().handle('task_unremind', TG.bek.id, { id });
    expect(await takenBack(POSTER)).toEqual({ kind: 'ok', body: { state: 'ok', line: 'Nothing left to take back.' } });
    expect(await takenBack('DE_OPS:p404')).toEqual({ kind: 'ok', body: { state: 'ok', line: 'Nothing left to take back.' } });
  });

  it('reaches for whoever asked, once the team is not open to them, their own part alone', async () => {
    const { passed } = (await h.store.getSharedTask(POSTER))!;
    await h.store.addSharedTask({ issueId: 'DE_OPS:p9', askerId: TG.dilnoza.id, identifier: 'OPS-19', title: 'Seating plan', url: 'https://linear.app/example/issue/OPS-19', passed, createdAt: h.now.value });
    de.setIssue(makeIssue({ id: 'p9', identifier: 'OPS-19', title: 'Seating plan' }));
    de.setIssue(makeIssue({ id: 'c', identifier: 'OPS-20', parentId: 'p9', assigneeId: 'lu-bek' }));
    de.setIssue(makeIssue({ id: 'd', identifier: 'OPS-21', parentId: 'p9', assigneeId: 'lu-dilnoza' }));
    leave();

    const answer = await app().handle('task_remind', TG.dilnoza.id, { id: 'DE_OPS:p9', when: 'now', key: '00000000-0000-4000-8000-000000000003' });

    expect(answer).toEqual({ kind: 'ok', body: { state: 'ok', line: 'Reminded' } });
    expect(reminded(h, TG.bek)).toEqual([]);
    expect(reminded(h, TG.dilnoza)).toEqual([expect.stringContaining('OPS-21')]);
  });

  const app = () => createChatApi({ answer: h.full.answerDeps, delivery: h.full.delivery, botToken: '123:token', now: () => h.now.value });

  describe('whose main task is in another team than its parts', () => {
    const TITLE = 'Poster for the gala';

    beforeEach(() => {
      for (const [id, identifier, assigneeId] of [['a', 'OPS-13', 'lu-bek'], ['b', 'OPS-14', 'lu-dilnoza']] as const) {
        de.setIssue(makeIssue({ ...GALA, id, identifier, parentId: 'p1', assigneeId, team: TEAMS.design }));
      }
    });

    it.each<[string, string, boolean]>([
      ['no longer names it to an asker who left its team', 'Bekzod', false],
      ['still names it to an asker who left its team and has the part', 'Dilnoza', true],
    ])('%s, when the reminder goes and when it is taken back', async (_what, person, named) => {
      const going = await set(TG.dilnoza, { people: [person], when: '2026-10-29 10:00' });
      const takenBack = await set(TG.dilnoza, { people: [person], when: '2026-10-30 10:00' });
      expect([going, takenBack].map((card) => shown(TG.dilnoza, card).text.includes(TITLE))).toEqual([true, true]);
      leave();

      await tickAt('2026-10-29 10:00');
      await press(TG.dilnoza, takenBack, 'Take back');

      const cards = [going, takenBack].map((card) => shown(TG.dilnoza, card).text);
      expect(cards).toEqual([expect.stringContaining('✅ Reminded'), expect.stringContaining('Reminder taken back.')]);
      expect(cards.map((card) => card.includes(TITLE))).toEqual([named, named]);
    });
  });

  it('is set from the menu of the task, once under one key, and taken back there', async () => {
    const chat = app();
    const body = { id: POSTER, when: 'tomorrow', key: '00000000-0000-4000-8000-000000000001' };

    const first = await chat.handle('task_remind', TG.amina.id, body);
    const again = await chat.handle('task_remind', TG.amina.id, body);
    const page = await chat.handle('task', TG.amina.id, { id: POSTER });

    expect(first).toEqual({ kind: 'ok', body: { state: 'ok', line: 'Reminder set for tomorrow 09:00.' } });
    expect(again).toEqual(first);
    expect(await h.store.nudges.listWaiting(TG.amina.id)).toHaveLength(2);
    expect(page).toMatchObject({ body: { task: { mayRemind: true, remindWaiting: true } } });

    expect(await chat.handle('task_unremind', TG.amina.id, { id: POSTER })).toEqual({ kind: 'ok', body: { state: 'ok', line: 'Reminder taken back.' } });
    expect(await h.store.nudges.listWaiting(TG.amina.id)).toEqual([]);
  });

  it('is not offered in the menu to somebody who may remind none of its people', async () => {
    await h.store.addSharedTask({
      issueId: 'DE_OPS:p9',
      askerId: TG.bek.id,
      identifier: 'OPS-19',
      title: 'Seating plan',
      url: 'https://linear.app/example/issue/OPS-19',
      passed: { title: 'Seating plan', dueDate: null, labelIds: [] },
      createdAt: h.now.value,
    });
    de.setIssue(makeIssue({ id: 'p9', identifier: 'OPS-19', title: 'Seating plan' }));
    de.setIssue(makeIssue({ id: 'c', identifier: 'OPS-20', parentId: 'p9', assigneeId: 'lu-amina' }));

    const page = await app().handle('task', TG.bek.id, { id: 'DE_OPS:p9' });

    expect(page).toMatchObject({ body: { state: 'ok' } });
    expect((page as { body: { task: Record<string, unknown> } }).body.task.mayRemind).toBeUndefined();
  });
});

describe('the hours a reminder goes out in', () => {
  it('names each time once when the hours of several people move them to different ones', () => {
    const moved = nudgeCopy.moved([
      { name: 'Bekzod', at: 'tomorrow 08:00' },
      { name: 'Olim', at: 'tomorrow 09:00' },
      { name: 'Dilnoza', at: 'tomorrow 08:00' },
    ]);

    expect(moved).toBe('Bekzod and Dilnoza get it tomorrow 08:00 and Olim gets it tomorrow 09:00, as reminders go out from 8 to 21.');
  });

  const sent = (local: string, zone: 'Europe/Berlin' | 'Europe/London', asked: 'Europe/Berlin' | 'Europe/London' = zone): string => {
    const [date, time] = local.split(' ') as [string, string];
    const [hour, minute] = time.split(':').map(Number) as [number, number];
    return sendTime(instantAt(date, hour * 60 + minute, asked), zone).toISOString();
  };

  it('moves a time before 8 or after 21 of the receiver to the next 8 o’clock', () => {
    expect(sent('2026-10-29 07:59', 'Europe/Berlin')).toBe('2026-10-29T07:00:00.000Z');
    expect(sent('2026-10-29 08:00', 'Europe/Berlin')).toBe('2026-10-29T07:00:00.000Z');
    expect(sent('2026-10-29 21:00', 'Europe/Berlin')).toBe('2026-10-29T20:00:00.000Z');
    expect(sent('2026-10-29 21:01', 'Europe/Berlin')).toBe('2026-10-30T07:00:00.000Z');
    // 08:30 in Berlin is 07:30 in London.
    expect(sent('2026-10-29 08:30', 'Europe/London', 'Europe/Berlin')).toBe('2026-10-29T08:00:00.000Z');
  });
});
