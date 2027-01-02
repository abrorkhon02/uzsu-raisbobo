import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app';
import { ConfigError, envSchema } from '../../../src/config';
import { parsePeople } from '../../../src/people';
import { reminderOptions } from '../../../src/reminders/app';
import { parseDepartments } from '../../../src/reminders/departments';
import { RETRY_DELAY_MS, runKey } from '../../../src/reminders/reminders';
import { ScriptedModel } from '../../helpers/fakeModel';
import {
  createHarness,
  DEPARTMENTS_CONFIG,
  GROUP,
  jobStatus,
  LINEAR_IDS,
  loseNextAnswer,
  makeIssue,
  NINE_BERLIN,
  PEOPLE_CONFIG,
  personOf,
  qid,
  seedLinear,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';
import { FakeLinear } from '../../helpers/reminderLinear';
import { MemoryStore } from '../../helpers/memoryStore';
import { BOT_INFO, callback, TelegramStub, TEST_TOKEN } from '../../helpers/telegram';

// The morning message in private. The clock starts on Wednesday 28 October 2026, 09:00 in Berlin.

const TODAY = '2026-10-28';
const EVERYBODY = [TG.amina, TG.bek, TG.dilnoza];
const INTRO = '\n\nI write here when your Linear tasks need you. /pause stops me for a week.';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function assign(h: Harness, spec: Parameters<typeof makeIssue>[0], to: string = LINEAR_IDS.amina): void {
  h.linear.setIssue(makeIssue({ assigneeId: to, ...spec }));
}

function advanceDays(h: Harness, days: number): void {
  h.now.value = new Date(h.now.value.getTime() + days * 24 * 60 * 60 * 1000);
}

/** Every chat a message was tried in, refused ones included. */
const triedChats = (tg: TelegramStub): unknown[] => tg.calls.filter((c) => c.method === 'sendMessage').map((c) => c.payload.chat_id);

describe('the morning message', () => {
  it('shows one task with its link, date and buttons, with sound, after a silent post in the group that it links', async () => {
    const h = await createHarness({ started: EVERYBODY, pages: { origin: 'rais.example.org', shortName: 'app' } });
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: '2026-10-31', url: 'https://linear.app/example/issue/OPS-1' });

    expect(await h.app.reminders.run()).toMatchObject({ people: 1, sent: 1, posted: 1, failures: 0 });

    expect(h.tg.textsTo(TG.amina.id)).toEqual([`🕵️ PSST. Due in 3 days.\nOPS-1 Book the hall\nOperations · Sat 31 Oct\nOpen in group${INTRO}`]);
    const [call] = h.tg.messagesTo(TG.amina.id);
    expect(call!.payload.disable_notification).toBeUndefined();
    const shown = h.tg.message(TG.amina.id, call!.messageId!);
    expect(shown.html).toContain('<a href="https://linear.app/example/issue/OPS-1">OPS-1 Book the hall</a>');
    const [post] = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic);
    expect(post!.payload.disable_notification).toBe(true);
    expect(shown.html).toContain(`<a href="https://t.me/c/1000000300/11/${post!.messageId}">Open in group</a>`);
    expect(shown.buttons).toEqual([
      { text: '✅ Done', data: `d:${qid('i1')}` },
      { text: '👍 Got it', data: `g:${qid('i1')}` },
      { text: '💤 Tomorrow', data: `z:${qid('i1')}` },
      { text: '🔕 Stop for this task', data: `m:${qid('i1')}` },
      { text: 'Open in Rais App', webApp: 'https://rais.example.org/app?target=t_example_OPS-1' },
      { text: 'Open in Linear', url: 'https://linear.app/example/issue/OPS-1' },
    ]);
    expect(triedChats(h.tg)).toEqual([GROUP.chatId, TG.amina.id]);
  });

  it('puts several tasks into one message, by section', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: '2026-10-31' });
    assign(h, { id: 'i2', identifier: 'OPS-2', title: 'Pay the invoice', dueDate: TODAY });
    assign(h, { id: 'i3', identifier: 'OPS-3', title: 'Send the report', dueDate: '2026-10-27' });

    expect(await h.app.reminders.run()).toMatchObject({ people: 1, sent: 1, posted: 3, failures: 0 });

    expect(h.tg.textsTo(TG.amina.id)).toEqual([
      `🕵️ PSST. Three things of yours.\n\nToday\n• OPS-2 Pay the invoice · 28 Oct\nOpen in group\n\nIn 3 days\n• OPS-1 Book the hall · 31 Oct\nOpen in group\n\nLate\n• OPS-3 Send the report · 27 Oct\nOpen in group${INTRO}`,
    ]);
    expect(triedChats(h.tg)).toEqual([GROUP.chatId, GROUP.chatId, GROUP.chatId, TG.amina.id]);
  });

  it('asks about a late task one, four and seven days after its due date and on no day between', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Send the report', dueDate: '2026-10-27' });
    const days: string[] = [];
    for (let day = 0; day < 9; day += 1) {
      const { date, sent } = (await h.app.reminders.runIfDue())!;
      if (sent === 1) days.push(date);
      advanceDays(h, 1);
    }
    expect(days).toEqual(['2026-10-28', '2026-10-31', '2026-11-03']);
    expect(h.tg.textsTo(TG.amina.id)[1]).toBe(
      '🕵️ PSST. Is this one finished?\nOPS-1 Send the report\nOperations · Tue 27 Oct\nOpen in group\n\nIf not, maybe move the deadline in Linear.',
    );
  });

  it('explains itself in the first message a person ever gets and never again', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });
    assign(h, { id: 'i2', identifier: 'OPS-2', title: 'Book the hall', dueDate: '2026-11-01' });
    await h.app.reminders.run();
    h.linear.issues.delete('i1');
    advanceDays(h, 1);
    await h.app.reminders.run();
    expect(h.tg.textsTo(TG.amina.id)).toEqual([
      `🕵️ PSST. Due today.\nOPS-1 Pay the invoice\nOperations · Wed 28 Oct\nOpen in group${INTRO}`,
      '🕵️ PSST. Due in 3 days.\nOPS-2 Book the hall\nOperations · Sun 1 Nov\nOpen in group',
    ]);
  });
});

describe('someone who blocked the bot', () => {
  const BLOCKED = 'Forbidden: bot was blocked by the user';

  it('gets the task in the department topic, with the way into the private chat', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY });
    h.tg.failNext('sendMessage', 403, BLOCKED, TG.amina.id);

    expect(await h.app.reminders.run()).toMatchObject({ people: 1, sent: 0, posted: 1, unreached: 0, failures: 0 });

    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual(['🕵️ Psst. Due today\nAmina\nOPS-1 Book the hall\nTeam: Operations · Due: 28 Oct']);
    const [post] = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic);
    expect(h.tg.message(GROUP.chatId, post!.messageId!).buttons.at(-2)).toEqual({ text: 'Open in Rais App', url: 'https://t.me/raisbobo_test_bot' });
  });

  it('gets nothing without a department and is counted as unreached', async () => {
    const h = await createHarness({
      started: EVERYBODY,
      departments: { ...DEPARTMENTS_CONFIG, departments: DEPARTMENTS_CONFIG.departments.filter((d) => d.key === 'finance') },
    });
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: TODAY });
    h.tg.failNext('sendMessage', 403, BLOCKED, TG.amina.id);

    expect(await h.app.reminders.run()).toMatchObject({ people: 1, sent: 0, posted: 0, unreached: 1, failures: 0 });

    expect(triedChats(h.tg)).toEqual([TG.amina.id]);
  });
});

describe('REMINDERS_MODE', () => {
  it('owner: writes to the owner alone, about due and about new tasks', async () => {
    const h = await createHarness({ mode: 'owner', owner: TG.amina.id, started: EVERYBODY });
    await h.app.poll();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });
    assign(h, { id: 'b1', identifier: 'OPS-2', title: 'Print flyers', dueDate: TODAY }, LINEAR_IDS.bek);
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Close the books', dueDate: TODAY }, LINEAR_IDS.dilnoza);

    expect(await h.app.reminders.run()).toMatchObject({ people: 1, sent: 1, posted: 0, unreached: 0 });
    await h.app.poll();

    expect(triedChats(h.tg)).toEqual([TG.amina.id, TG.amina.id]);
    expect(h.tg.textsTo(TG.amina.id)[0]).toBe(`🕵️ PSST. Due today.\nOPS-1 Pay the invoice\nOperations · Wed 28 Oct${INTRO}`);
    expect(h.tg.textsTo(TG.amina.id)[1]).toContain('OPS-1 Pay the invoice');
  });

  it('owner: posts nothing in the group when the owner cannot be reached', async () => {
    const h = await createHarness({ mode: 'owner', owner: TG.amina.id });
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });

    expect(await h.app.reminders.run()).toMatchObject({ people: 1, sent: 0, posted: 0, unreached: 1 });
    await h.app.poll();

    expect(triedChats(h.tg)).toEqual([TG.amina.id]);
  });

  it('owner: refuses to start without an owner in the register', () => {
    expect(() => reminderOptions({ REMINDERS_MODE: 'owner', DONE_STATE_NAME: 'In Review', REMINDER_HOUR: 9, BRIEF_HOUR: 8 }, undefined, null, [])).toThrow(ConfigError);
  });

  it('owner: writes to nobody when it starts without an owner', async () => {
    const h = await createHarness({ mode: 'owner', started: EVERYBODY });
    await h.app.poll();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });

    await h.app.reminders.run();
    await h.app.poll();

    expect(triedChats(h.tg)).toEqual([]);
  });

  it('off, the default: sends nothing and reads nothing from Linear, not even for a button of an old message', async () => {
    const linear = seedLinear(new FakeLinear());
    linear.setIssue(makeIssue({ id: 'a1', identifier: 'OPS-1', dueDate: TODAY, assigneeId: LINEAR_IDS.amina }));
    const departments = parseDepartments(DEPARTMENTS_CONFIG);
    const mode = envSchema.shape.REMINDERS_MODE.parse(undefined);
    const options = reminderOptions({ REMINDERS_MODE: mode, DONE_STATE_NAME: 'In Review', REMINDER_HOUR: 9, BRIEF_HOUR: 8 }, TG.amina.id, departments, [linear]);
    const tg = new TelegramStub();
    tg.setStatus(GROUP.chatId, TG.amina.id, 'member');
    const app = createApp({
      token: TEST_TOKEN,
      store: new MemoryStore(),
      logger: (await createHarness()).logger,
      groupChatId: GROUP.chatId,
      people: parsePeople(JSON.stringify(PEOPLE_CONFIG)),
      knowledge: null,
      model: new ScriptedModel(),
      linear,
      doneStateName: 'In Review',
      clock: () => NINE_BERLIN,
      botInfo: BOT_INFO,
      transport: tg.transformer,
      ...(options === null ? {} : { reminders: options }),
    });

    await app.reminders?.service.run();
    await app.reminders?.poll();
    await app.bot.handleUpdate(callback(TG.amina, GROUP.chatId, 'd:a1', 77));
    await app.idle();

    expect(linear.calls).toEqual([]);
    expect(triedChats(tg)).toEqual([]);
  });
});

describe('a workspace that does not answer', () => {
  it('delays only the people who have an account there, who then get one message with everything', async () => {
    const design = new FakeLinear();
    design.addUser({ id: 'design-amina', name: 'Amina Karimova', email: 'amina.karimova@example.org' });
    design.setIssue({
      ...makeIssue({ id: 'd1', identifier: 'DES-1', title: 'Draw the poster', dueDate: TODAY }),
      assigneeId: 'design-amina',
      assigneeName: 'Amina Karimova',
      assigneeEmail: 'amina.karimova@example.org',
    });
    const h = await createHarness({ workspaces: { DESIGN: design }, started: EVERYBODY });
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });
    assign(h, { id: 'b1', identifier: 'OPS-2', title: 'Print flyers', dueDate: TODAY }, LINEAR_IDS.bek);
    design.failNext('listDueIssues');

    expect(await h.app.reminders.runIfDue()).toMatchObject({ people: 1, sent: 1, waiting: 1, failures: 1 });
    expect(triedChats(h.tg)).toEqual([GROUP.chatId, TG.bek.id]);

    h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, waiting: 0, duplicates: 1, failures: 0 });

    // The task of DESIGN has no group.
    expect(triedChats(h.tg)).toEqual([GROUP.chatId, TG.bek.id, GROUP.chatId, TG.amina.id]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([
      `🕵️ PSST. Two things of yours.\n\nToday\n• DES-1 Draw the poster · 28 Oct\n• OPS-1 Pay the invoice · 28 Oct\nOpen in group${INTRO}`,
    ]);
  });
});

describe('a restart', () => {
  it('between the claim and the send never leads to a second message that day, and the others still get theirs', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });
    assign(h, { id: 'b1', identifier: 'OPS-2', title: 'Print flyers', dueDate: TODAY }, LINEAR_IDS.bek);
    const original = h.store.claimReminder.bind(h.store);
    // The process stops once Amina's claim is written: nothing after it ever happens.
    await new Promise<void>((claimed) => {
      h.store.claimReminder = async (data) => {
        await original(data);
        claimed();
        return new Promise(() => undefined);
      };
      void h.app.reminders.runIfDue();
    });
    h.store.claimReminder = original;

    // A task that became due meanwhile must not open the way for a second message either.
    assign(h, { id: 'a2', identifier: 'OPS-3', title: 'Book the hall', dueDate: TODAY });
    await h.store.releaseInterruptedJobRuns();
    const restarted = await createHarness({ store: h.store, linear: h.linear, started: EVERYBODY });
    expect(await restarted.app.reminders.runIfDue()).toMatchObject({ sent: 1, duplicates: 1, failures: 0 });
    // The post about OPS-1 was out before the stop; those of the other two tasks are new.
    expect(triedChats(restarted.tg).filter((chat) => chat !== GROUP.chatId)).toEqual([TG.bek.id]);
    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic).map((text) => text.match(/OPS-\d/)![0]).sort()).toEqual(['OPS-2', 'OPS-3']);

    advanceDays(restarted, 1);
    expect(await restarted.app.reminders.runIfDue()).toMatchObject({ sent: 2, failures: 0 });
    expect(restarted.tg.textsTo(TG.amina.id)[0]).toBe(
      `🕵️ PSST. Two things of yours.\n\nLate\n• OPS-1 Pay the invoice · 28 Oct\nOpen in group\n• OPS-3 Book the hall · 28 Oct\nOpen in group${INTRO}`,
    );
  });
});

describe('the first start ever', () => {
  it('after the reminder hour sends nothing that day, marks it done and begins the next morning', async () => {
    const h = await createHarness({ firstStart: true, started: EVERYBODY, now: new Date('2026-10-28T08:01:00.000Z') }); // 09:01 in Berlin
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: '2026-10-29' });
    assign(h, { id: 'i2', identifier: 'OPS-2', title: 'Print flyers', dueDate: TODAY });

    expect(await h.app.reminders.runIfDue()).toBeNull();
    expect(triedChats(h.tg)).toEqual([]);
    expect(await jobStatus(h, runKey(TODAY))).toBe('finished');

    h.now.value = new Date('2026-10-29T08:00:00.000Z');
    expect(await h.app.reminders.runIfDue()).toMatchObject({ date: '2026-10-29', sent: 1 });
  });

  it('before the reminder hour sends the same morning', async () => {
    const h = await createHarness({ firstStart: true, started: EVERYBODY, now: new Date('2026-10-28T07:59:00.000Z') }); // 08:59 in Berlin
    assign(h, { id: 'i1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });

    expect(await h.app.reminders.runIfDue()).toBeNull();
    h.now.value = NINE_BERLIN;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1 });
  });
});

describe('the first morning for everybody after a day for the owner alone', () => {
  it("tells today's tasks and not those of the day before, though the owner's run failed on it", async () => {
    const trial = await createHarness({ mode: 'owner', owner: TG.bek.id, started: EVERYBODY, now: new Date('2026-10-27T18:55:00.000Z') }); // 19:55 in Berlin
    assign(trial, { id: 'b1', identifier: 'OPS-9', title: 'Print flyers', dueDate: '2026-10-27' }, LINEAR_IDS.bek);
    trial.tg.failNext('sendMessage', 400, 'Bad Request: refused', TG.bek.id);
    expect(await trial.app.reminders.runIfDue()).toMatchObject({ failures: 1 });

    const h = await createHarness({ store: trial.store, firstStart: true, started: EVERYBODY, now: new Date('2026-10-28T07:55:00.000Z') }); // 08:55 in Berlin
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: '2026-10-30' });
    assign(h, { id: 'a2', identifier: 'OPS-2', title: 'Pay the invoice', dueDate: TODAY });
    expect(await h.app.reminders.runIfDue()).toBeNull();
    h.now.value = NINE_BERLIN;
    await h.app.reminders.runIfDue();

    expect(h.tg.textsTo(TG.amina.id)).toEqual([`🕵️ PSST. Due today.\nOPS-2 Pay the invoice\nOperations · Wed 28 Oct\nOpen in group${INTRO}`]);
  });
});

describe('a task whose claim cannot be written', () => {
  /** Claims of these issues fail until the returned function is called. */
  function failClaims(h: Harness, ...ids: string[]): () => void {
    const original = h.store.claimReminder.bind(h.store);
    h.store.claimReminder = (data) => (ids.some((id) => data.issueId === qid(id)) ? Promise.reject(new Error('value too long')) : original(data));
    return () => {
      h.store.claimReminder = original;
    };
  }

  it('is left out of the message while the others go out, once', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'bad', identifier: 'OPS-1', title: 'Broken', dueDate: TODAY });
    assign(h, { id: 'good', identifier: 'OPS-2', title: 'Pay the invoice', dueDate: TODAY });
    const repair = failClaims(h, 'bad');

    expect(await h.app.reminders.runIfDue()).toMatchObject({ people: 1, sent: 1, failures: 1 });
    repair();
    h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, duplicates: 1, failures: 0 });

    expect(h.tg.textsTo(TG.amina.id)).toEqual([`🕵️ PSST. Due today.\nOPS-2 Pay the invoice\nOperations · Wed 28 Oct\nOpen in group${INTRO}`]);
  });

  it('is tried again after ten minutes when it was the only one', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'bad', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY });
    const repair = failClaims(h, 'bad');

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 1 });
    expect(triedChats(h.tg)).toEqual([GROUP.chatId]);
    repair();
    h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, duplicates: 0, failures: 0 });
    expect(triedChats(h.tg)).toEqual([GROUP.chatId, TG.amina.id]);
  });

  it('keeps its snooze, so it comes back the next day', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, { id: 'bad', identifier: 'OPS-1', title: 'Snoozed one' });
    assign(h, { id: 'good', identifier: 'OPS-2', title: 'Pay the invoice', dueDate: TODAY });
    await h.store.scheduleSnooze((await personOf(h, TG.amina)).id, qid('bad'), TODAY);
    const repair = failClaims(h, 'bad');

    expect(await h.app.reminders.run()).toMatchObject({ sent: 1, failures: 1 });
    repair();
    h.linear.issues.delete('good');
    advanceDays(h, 1);
    await h.app.reminders.run();

    expect(h.tg.textsTo(TG.amina.id)[1]).toBe('🕵️ PSST. Back from yesterday.\nOPS-1 Snoozed one\nOperations · No deadline\nOpen in group');
  });
});

describe('a message that may already have arrived', () => {
  const invoice = { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY };

  async function threeRuns(h: Harness): Promise<number> {
    let uncertain = 0;
    for (let run = 0; run < 3; run += 1) {
      uncertain += (await h.app.reminders.run()).uncertain;
      h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS);
    }
    return uncertain;
  }

  it.each([
    ['the connection reset', 'reset'],
    ['Telegram answered 502', 'gateway'],
  ] as const)('is never sent again in private when %s', async (_name, failure) => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, invoice);
    loseNextAnswer(h, TG.amina.id, failure);

    expect(await threeRuns(h)).toBe(1);

    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(1);
    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual(['🕵️ Psst. Due today\nAmina\nOPS-1 Pay the invoice\nTeam: Operations · Due: 28 Oct']);
  });

  it('is never posted again in the group when the connection reset', async () => {
    const h = await createHarness();
    assign(h, invoice);
    loseNextAnswer(h, GROUP.chatId, 'reset');

    expect(await threeRuns(h)).toBe(1);

    expect(h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });
});

describe('after 20:00 Berlin time', () => {
  const EVENING = new Date('2026-10-28T19:05:00.000Z'); // 20:05 in Berlin
  const NEXT_MORNING = new Date('2026-10-29T08:00:00.000Z');
  /** Due in three days on the 28th, and on no rhythm day on the 29th. */
  const hall = { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: '2026-10-31' };

  it('a first run sends nothing, and the next morning tells the task that was missed', async () => {
    const h = await createHarness({ started: EVERYBODY, now: EVENING });
    assign(h, hall);

    expect(await h.app.reminders.runIfDue()).toBeNull();
    expect(triedChats(h.tg)).toEqual([]);

    h.now.value = NEXT_MORNING;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1 });
    expect(h.tg.textsTo(TG.amina.id)[0]).toContain('OPS-1 Book the hall');
  });

  it('a task due the next day is told then, though a group post of the person failed until the evening', async () => {
    const h = await createHarness({ now: new Date('2026-10-28T18:55:00.000Z') }); // 19:55 in Berlin
    assign(h, hall);
    assign(h, { id: 'a2', identifier: 'OPS-2', title: 'Order the food', dueDate: '2026-10-31' });
    assign(h, { id: 'a3', identifier: 'OPS-3', title: 'Pay the invoice', dueDate: '2026-10-29' });
    // The first post goes out, the second is refused.
    let posts = 0;
    h.app.bot.api.config.use((prev, method, payload, signal) => {
      if (method === 'sendMessage' && (payload as { chat_id?: unknown }).chat_id === GROUP.chatId && (posts += 1) === 2) {
        return Promise.resolve({ ok: false, error_code: 400, description: 'Bad Request: refused' } as never);
      }
      return prev(method, payload, signal);
    });
    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1, failures: 1 });
    const posted = h.tg.textsIn(GROUP.chatId, GROUP.opsTopic)[0]!;
    const [told, refused] = posted.includes('OPS-1') ? ['OPS-1', 'OPS-2'] : ['OPS-2', 'OPS-1'];

    h.tg.notStarted.clear();
    h.now.value = NEXT_MORNING;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1 });
    const [text] = h.tg.textsTo(TG.amina.id);
    expect(text).toContain('OPS-3 Pay the invoice');
    expect(text).toContain(refused);
    expect(text).not.toContain(told);
  });

  it('a task due the next day is told then, though the process stopped between claim and send and came back in the evening', async () => {
    const h = await createHarness({ started: EVERYBODY });
    assign(h, hall);
    const claim = h.store.claimReminder.bind(h.store);
    await new Promise<void>((claimed) => {
      h.store.claimReminder = async (data) => {
        await claim(data);
        claimed();
        return new Promise(() => undefined);
      };
      void h.app.reminders.runIfDue();
    });
    h.store.claimReminder = claim;
    await h.store.releaseInterruptedJobRuns();

    const back = await createHarness({ store: h.store, linear: h.linear, started: EVERYBODY, now: EVENING });
    assign(back, { id: 'a3', identifier: 'OPS-3', title: 'Pay the invoice', dueDate: '2026-10-29' });
    expect(await back.app.reminders.runIfDue()).toBeNull();
    back.now.value = NEXT_MORNING;
    await back.app.reminders.runIfDue();

    expect(back.tg.textsTo(TG.amina.id)).toEqual([`🕵️ PSST. Due today.\nOPS-3 Pay the invoice\nOperations · Thu 29 Oct\nOpen in group${INTRO}`]);
  });

  it('a run that began before it writes to nobody in private after it, and the next morning tells the task', async () => {
    const h = await createHarness({ started: EVERYBODY, now: new Date('2026-10-28T18:59:00.000Z') });
    assign(h, hall);
    const claim = h.store.claimReminder.bind(h.store);
    h.store.claimReminder = (data) => {
      h.now.value = EVENING;
      return claim(data);
    };

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 1 });
    // The post went out at 19:59.
    expect(triedChats(h.tg)).toEqual([GROUP.chatId]);
    h.store.claimReminder = claim;

    h.now.value = NEXT_MORNING;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1 });
    expect(h.tg.textsTo(TG.amina.id)[0]).toContain('OPS-1 Book the hall');
  });
});
