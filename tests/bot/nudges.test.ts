import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { instantAt, sendTime } from '../../src/nudges/rules';
import { createChatApi } from '../../src/web/chat';
import {
  createHarness,
  GROUP,
  groupText,
  loseNextAnswer,
  makeIssue,
  privateCallback,
  seedLinear,
  STATES,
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

  it('takes the place of the daily reminder of that task on its day', async () => {
    de.setIssue(makeIssue({ ...GALA, dueDate: '2026-10-28' }));
    await set(TG.dilnoza, { when: '2026-10-28 15:00' });

    await h.app.reminders.run();
    expect(h.tg.textsTo(TG.bek.id)).toEqual([]);
    await tickAt('2026-10-28 15:00');

    expect(h.tg.textsTo(TG.bek.id)).toHaveLength(1);
  });

  it('is refused once the daily run reminded of the task today, and names tomorrow morning', async () => {
    de.setIssue(makeIssue({ ...GALA, dueDate: '2026-10-28' }));
    await h.app.reminders.run();

    const result = await ask(TG.dilnoza);

    expect(result).toBe(refusal('Bekzod already has a reminder of OPS-12 today. Tomorrow morning is the next chance.'));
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

  it('reminds only those named', async () => {
    await set(TG.amina, { people: ['Bekzod'] });

    expect(reminded(h, TG.bek)).toHaveLength(1);
    expect(reminded(h, TG.dilnoza)).toEqual([]);
  });

  const app = () => createChatApi({ answer: h.full.answerDeps, delivery: h.full.delivery, botToken: '123:token', now: () => h.now.value });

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
