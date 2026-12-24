import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../../src/accessRegister';
import { createHarness, GROUP, makeIssue, NINE_BERLIN, press, qid, testPrisma, TG, usingPrisma, type Harness } from '../../helpers/reminderHarness';
import { privateText, user } from '../../helpers/telegram';

// An officer known only from the people register: not in config/people.json and not an exec.

const TODAY = '2026-10-28';
const NODIR = user(7100, 'Nodir', 'nodir_t');
const EMAIL = 'nodir@example.org';

const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

async function withOfficer(): Promise<Harness> {
  const h = await createHarness({ register: REGISTER, started: [TG.amina, TG.bek] });
  h.linear.addUser({ id: 'lu-nodir', name: 'Nodir Tosh', email: EMAIL });
  await h.store.insertRegisterPerson({ name: 'Nodir Tosh', telegramId: NODIR.id, linearId: qid('lu-nodir'), email: EMAIL, source: 'linear', now: NINE_BERLIN });
  h.tg.setStatus(GROUP.chatId, NODIR.id, 'member');
  return h;
}

function assign(h: Harness, spec: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
  h.linear.setIssue({ ...makeIssue({ id: 'n1', identifier: 'OPS-7', title: 'Order the badges', dueDate: TODAY, ...spec }), assigneeId: 'lu-nodir', assigneeName: 'Nodir Tosh', assigneeEmail: EMAIL });
}

/** The officer has one task due today and the reminder about it. */
async function reminded(): Promise<Harness> {
  const h = await withOfficer();
  assign(h);
  expect(await h.app.reminders.run()).toMatchObject({ sent: 1 });
  return h;
}

const message = (h: Harness) => h.tg.message(NODIR.id, h.tg.messagesTo(NODIR.id)[0]!.messageId!);

describe('an officer known only from the register', () => {
  it('moves their own task to the done state with Done', async () => {
    const h = await reminded();

    await press(h, NODIR, message(h), `d:${qid('n1')}`);

    expect(h.linear.issues.get('n1')!.state.name).toBe('In Review');
    expect(h.linear.writes.map((write) => write.kind)).toEqual(['state', 'comment']);
    expect(message(h).text).toBe('✅ OPS-7 Order the badges · done by Nodir');
    expect(h.tg.answers).toEqual([{ text: 'Marked as done in Linear.', alert: false }]);
  });

  it('says Got it', async () => {
    const h = await reminded();

    await press(h, NODIR, message(h), `g:${qid('n1')}`);

    expect(message(h).text).toBe('👍 Nodir saw it: OPS-7 Order the badges · Wed 28 Oct');
  });

  it('gets the task again the day after Tomorrow', async () => {
    const h = await reminded();
    assign(h, { dueDate: null });

    await press(h, NODIR, message(h), `z:${qid('n1')}`);
    expect(message(h).text).toBe('💤 Nodir snoozed OPS-7 Order the badges until tomorrow');
    h.now.value = new Date('2026-10-29T08:00:00.000Z');
    await h.app.reminders.run();

    expect(h.tg.textsTo(NODIR.id)[1]).toBe('🕵️ PSST. Back from yesterday.\nOPS-7 Order the badges\nOperations · No deadline');
  });

  it('gets no more reminders of a task after Stop', async () => {
    const h = await reminded();

    await press(h, NODIR, message(h), `m:${qid('n1')}`);
    expect(message(h).text).toBe('🔕 Reminders off · OPS-7 Order the badges');
    h.now.value = new Date('2026-10-29T08:00:00.000Z');

    expect(await h.app.reminders.run()).toMatchObject({ people: 0, sent: 0 });
  });

  it('pauses the reminders with /pause and has them back with /resume', async () => {
    const h = await withOfficer();
    assign(h);

    await h.send(privateText(NODIR, '/pause 3d'));
    expect(h.tg.textsTo(NODIR.id)).toEqual([
      'Reminders are paused until Sat 31 Oct, 09:00 Berlin time. No reminders and no new-task messages until then. /resume ends the pause early.',
    ]);
    expect(await h.app.reminders.run()).toMatchObject({ sent: 0, paused: 1 });

    await h.send(privateText(NODIR, '/resume'));
    expect(h.tg.textsTo(NODIR.id)[1]).toBe('Reminders are back on.');
    expect(await h.app.reminders.run()).toMatchObject({ sent: 1, paused: 0 });
  });

  it('is reminded again of a done task that was reopened without a deadline and then got the old one back', async () => {
    const h = await reminded();
    await press(h, NODIR, message(h), `d:${qid('n1')}`);

    assign(h, { dueDate: null });
    h.now.value = new Date('2026-10-29T08:00:00.000Z');
    await h.app.reminders.run();
    assign(h);

    expect(await h.app.reminders.run()).toMatchObject({ sent: 1 });
  });
});

describe('a press that is refused', () => {
  it.each(['d', 'g', 'z', 'm'])('%s by an officer whose access ended a moment ago changes nothing and says nothing', async (code) => {
    const h = await reminded();
    const before = message(h).text;
    h.tg.setStatus(GROUP.chatId, NODIR.id, 'left');

    await press(h, NODIR, message(h), `${code}:${qid('n1')}`);

    expect(h.tg.answers).toEqual([{ text: undefined, alert: false }]);
    expect(h.linear.writes).toEqual([]);
    expect(message(h).text).toBe(before);
    const person = (await h.store.findPersonByEmail(EMAIL))!;
    expect([await h.store.listMutes(person.id), await h.store.listSnoozes(person.id, '2026-12-31')]).toEqual([[], []]);
  });

  it('Done by an officer whose access ends between the press and the write moves nothing', async () => {
    const h = await reminded();
    const states = h.linear.listTeamStates.bind(h.linear);
    h.linear.listTeamStates = (teamId) => {
      h.tg.setStatus(GROUP.chatId, NODIR.id, 'left');
      return states(teamId);
    };

    await press(h, NODIR, message(h), `d:${qid('n1')}`);

    expect(h.linear.writes).toEqual([]);
    expect(h.tg.answers).toEqual([{ text: undefined, alert: false }]);
  });

  it("Done by an exec on an officer's task names the officer and moves nothing", async () => {
    const h = await reminded();

    await press(h, TG.amina, { ...message(h), chatId: TG.amina.id }, `d:${qid('n1')}`);

    expect(h.tg.answers).toEqual([{ text: 'Only Nodir can do this.', alert: false }]);
    expect(h.linear.writes).toEqual([]);
  });

  it('Done on a task that went to somebody else since names the new assignee and moves nothing', async () => {
    const h = await reminded();
    h.linear.setIssue(makeIssue({ id: 'n1', identifier: 'OPS-7', title: 'Order the badges', dueDate: TODAY, assigneeId: 'lu-bek' }));

    await press(h, NODIR, message(h), `d:${qid('n1')}`);

    expect(h.tg.answers).toEqual([{ text: 'Only Bekzod can do this.', alert: false }]);
    expect(h.linear.writes).toEqual([]);
  });
});

describe('two presses of Done at once', () => {
  it('move the task and comment on it once', async () => {
    const h = await reminded();

    await Promise.all([press(h, NODIR, message(h), `d:${qid('n1')}`), press(h, NODIR, message(h), `d:${qid('n1')}`)]);

    expect(h.linear.writes.map((write) => write.kind)).toEqual(['state', 'comment']);
    expect(h.tg.answers.map((answer) => answer.text).sort()).toEqual(['Marked as done in Linear.', 'This task is already done in Linear.']);
  });
});
