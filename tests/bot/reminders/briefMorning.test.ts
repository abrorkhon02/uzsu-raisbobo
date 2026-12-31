import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../../src/accessRegister';
import { createBriefBuilder } from '../../../src/brief/build';
import { briefJobKey, runBriefTick } from '../../../src/brief/schedule';
import { sendBrief } from '../../../src/brief/send';
import { FakeLinear } from '../../helpers/reminderLinear';
import { WorkspaceLinearClient } from '../../../src/linear/workspaces';
import { parsePeople } from '../../../src/people';
import { findRecipient } from '../../../src/reminders/directory';
import { snoozedForToday, unreachedNames } from '../../../src/reminders/morningBrief';
import { RETRY_DELAY_MS } from '../../../src/reminders/reminders';
import { withoutMainTasks } from '../../../src/reminders/sharedTasks';
import {
  createHarness,
  DEPARTMENTS_CONFIG,
  GROUP,
  jobStatus,
  LINEAR_IDS,
  makeIssue,
  PEOPLE_CONFIG,
  personOf,
  qid,
  testPrisma,
  TG,
  usingPrisma,
  WORKSPACE,
  type Harness,
} from '../../helpers/reminderHarness';

// The morning of Amina, the owner, who has the brief at 08:00; the reminders go out at 09:00 (Wednesday 28 October 2026, Berlin).

const TODAY = '2026-10-28';
const EIGHT = new Date('2026-10-28T07:00:00.000Z');
const NINE = new Date('2026-10-28T08:00:00.000Z');

const REGISTER: AccessRegister = {
  on: true,
  groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' }],
  exec: [TG.amina.id, TG.bek.id],
  brief: [TG.amina.id, TG.bek.id],
  owner: TG.amina.id,
  mail: new Map(),
  members: null,
};

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function assign(h: Harness, spec: Parameters<typeof makeIssue>[0], to: string = LINEAR_IDS.amina): void {
  h.linear.setIssue({ ...makeIssue({ assigneeId: to, ...spec }), updatedAt: '2026-10-27T08:00:00.000Z' });
}

async function morning(options: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
  const h = await createHarness({ register: REGISTER, started: Object.values(TG), now: EIGHT, ...options });
  assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: '2026-10-31' });
  return h;
}

/** One tick of the brief job, wired as in main.ts; `send` stands in for a Telegram that refuses. */
function briefTick(
  h: Harness,
  send?: () => Promise<void>,
  recipients: readonly number[] = [TG.amina.id],
  workspaces: ConstructorParameters<typeof WorkspaceLinearClient>[0] = [{ label: WORKSPACE, client: h.linear }],
): Promise<boolean> {
  const { store } = h;
  const people = parsePeople(JSON.stringify(PEOPLE_CONFIG));
  const linear = new WorkspaceLinearClient(workspaces, { now: () => h.now.value.getTime() });
  const brief = createBriefBuilder({
    linear,
    reader: async (id) => findRecipient({ store, people, users: await linear.listUsers(), linear }, id),
    github: null,
    repos: [],
    health: { run: () => Promise.resolve([]) },
    clock: () => h.now.value,
    pick: (variants) => variants[0]!,
    snoozed: (reader, now) => snoozedForToday({ store, linear }, reader, now),
    listed: (issues) => withoutMainTasks({ store, linear, doneStateName: 'In Review' }, issues),
    unreached: { owner: TG.amina.id, names: (now) => unreachedNames(store, people, now) },
  });
  return runBriefTick({
    store,
    clock: () => h.now.value,
    logger: h.logger,
    hour: 8,
    recipients,
    build: (id) => brief.build(id),
    send: send ?? ((id, message) => sendBrief({ api: h.app.bot.api, logger: h.logger }, id, message)),
  });
}

const refuse = (): Promise<void> => Promise.reject(new Error('refused'));
const toAmina = (h: Harness): string[] => h.tg.textsTo(TG.amina.id);
/** The text under the greeting. */
const body = (text: string): string => text.split('\n').slice(2).join('\n');
const REMINDER = '🕵️ PSST. Due in 3 days.\nOPS-1 Book the hall\nOperations · Sat 31 Oct';

describe('the brief', () => {
  it('shows a task due in three days and stands for the reminder', async () => {
    const h = await morning();

    await briefTick(h);
    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 1, sent: 0, failures: 0 });

    expect(toAmina(h).map(body)).toEqual(['Linear 1 due in 3 days\n\nHealth: all quiet\n\nOperations\nDue in 3 days\n• OPS-1 Book the hall']);
  });

  it('names a task for several people once, by the own part, and never its main task', async () => {
    const h = await morning();
    // The main task taken by hand, so that it is among the tasks of the reader.
    assign(h, { id: 'm', identifier: 'OPS-20', title: 'Prepare the hall', dueDate: '2026-10-31' });
    await h.store.addSharedTask({ issueId: qid('m'), askerId: TG.bek.id, identifier: 'OPS-20', title: 'Prepare the hall', url: 'https://linear.app/example/issue/OPS-20', passed: { title: 'Prepare the hall', dueDate: '2026-10-31', labelIds: [] }, createdAt: h.now.value });
    assign(h, { id: 'p1', identifier: 'OPS-21', title: 'Prepare the hall', dueDate: '2026-10-31', parentId: 'm' });
    assign(h, { id: 'p2', identifier: 'OPS-22', title: 'Prepare the hall', dueDate: '2026-10-31', parentId: 'm' }, LINEAR_IDS.bek);

    await briefTick(h);

    expect(toAmina(h).map(body)).toEqual(['Linear 2 due in 3 days\n\nHealth: all quiet\n\nOperations\nDue in 3 days\n• OPS-1 Book the hall\n• OPS-21 Prepare the hall']);
  });

  it('shows neither a task due in two days nor one due in four as due in three', async () => {
    const h = await morning();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: '2026-10-30' });
    assign(h, { id: 'a2', identifier: 'OPS-2', title: 'Print flyers', dueDate: '2026-11-01' });

    await briefTick(h);

    expect(toAmina(h).map(body)).toEqual(['Linear, Health: all quiet']);
  });

  it('shows a task put off until today, once', async () => {
    const h = await morning();
    assign(h, { id: 'a1', identifier: 'OPS-1', title: 'Book the hall', dueDate: null });
    const { id } = await personOf(h, TG.amina);
    await h.store.scheduleSnooze(id, qid('a1'), TODAY);

    await briefTick(h);
    h.now.value = NINE;
    await h.app.reminders.runIfDue();

    expect(toAmina(h).map(body)).toEqual(['Linear 1 back from yesterday\n\nHealth: all quiet\n\nOperations\nBack from yesterday\n• OPS-1 Book the hall']);
    expect(await h.store.listSnoozes(id, TODAY)).toEqual([]);
  });
});

describe('a brief that does not come', () => {
  it('is replaced by the reminder and does not follow it', async () => {
    const h = await morning();
    await briefTick(h, refuse);
    expect(toAmina(h)).toEqual([]);

    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 0, sent: 1, failures: 0 });
    expect(await briefTick(h)).toBe(false);

    expect(toAmina(h)).toHaveLength(1);
    expect(toAmina(h)[0]).toContain(REMINDER);
  });

  it('is replaced by the reminder when it went out without the tasks because Linear did not answer', async () => {
    const h = await morning();
    h.linear.failNext('listAssignedOpenIssues');
    await briefTick(h);
    expect(toAmina(h).map(body)).toEqual(['Linear could not be read\n\nHealth: all quiet']);

    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 0, sent: 1 });

    expect(toAmina(h)[1]).toContain(REMINDER);
  });

  it('gives way to the reminder for people who are no longer on its list', async () => {
    const h = await morning({ register: { ...REGISTER, brief: [] } });
    h.now.value = NINE;

    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 0, sent: 1 });

    expect(toAmina(h)[0]).toContain(REMINDER);
  });

  it('is waited for while it is being sent, and only one of the two arrives', async () => {
    const h = await morning();
    h.now.value = NINE;
    let fail!: () => void;
    let sending!: () => void;
    const started = new Promise<void>((resolve) => (sending = resolve));
    const tick = briefTick(h, () => {
      sending();
      return new Promise((_, reject) => (fail = () => reject(new Error('refused'))));
    });
    await started;

    expect(await h.app.reminders.runIfDue()).toMatchObject({ waiting: 1, sent: 0, failures: 1 });
    fail();
    await tick;
    h.now.value = new Date(NINE.getTime() + RETRY_DELAY_MS);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ waiting: 0, sent: 1 });
    await briefTick(h);

    expect(toAmina(h)).toHaveLength(1);
  });

  it('and a reminder that start at the same moment never both arrive', async () => {
    const h = await morning();
    h.now.value = NINE;

    await Promise.all([briefTick(h), h.app.reminders.runIfDue()]);
    h.now.value = new Date(NINE.getTime() + RETRY_DELAY_MS);
    await Promise.all([h.app.reminders.runIfDue(), briefTick(h)]);

    expect(toAmina(h)).toHaveLength(1);
    expect(await jobStatus(h, briefJobKey(TODAY, TG.amina.id))).toBe('finished');
  });

  it('leaves the brief free to come later when nothing is due', async () => {
    const h = await morning();
    h.linear.issues.clear();
    await briefTick(h, refuse);
    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 0 });

    expect(await briefTick(h)).toBe(true);
  });
});

describe("a brief at the person's own days and time", () => {
  const YESTERDAY = new Date('2026-10-27T12:00:00.000Z');
  const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
  const berlin = (time: string): Date => new Date(`${TODAY}T${time}:00.000+01:00`);

  it('later than the reminders lets the reminder come at its hour, once, and then comes with the same tasks', async () => {
    const h = await morning();
    await h.store.routines.setBriefPlan(TG.amina.id, { days: EVERY_DAY, minuteOfDay: 11 * 60 }, YESTERDAY);
    expect(await briefTick(h)).toBe(false);

    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 0, waiting: 0, sent: 1, failures: 0 });
    h.now.value = berlin('11:00');
    expect(await briefTick(h)).toBe(true);
    await h.app.reminders.runIfDue();

    expect(toAmina(h)).toHaveLength(2);
    expect(toAmina(h)[0]).toContain(REMINDER);
    expect(toAmina(h)[1]).toContain('OPS-1 Book the hall');
  });

  it('on other weekdays lets the reminder come at its hour, and no brief follows', async () => {
    const h = await morning();
    await h.store.routines.setBriefPlan(TG.amina.id, { days: [1, 2], minuteOfDay: 9 * 60 }, YESTERDAY);

    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 0, waiting: 0, sent: 1 });
    expect(await briefTick(h)).toBe(false);

    expect(toAmina(h)).toHaveLength(1);
    expect(toAmina(h)[0]).toContain(REMINDER);
  });

  it('30 minutes after the reminder hour still brings the tasks alone, and a minute later no longer', async () => {
    const h = await morning();
    await h.store.routines.setBriefPlan(TG.amina.id, { days: EVERY_DAY, minuteOfDay: 9 * 60 + 30 }, YESTERDAY);
    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ waiting: 1, sent: 0 });
    h.now.value = berlin('09:30');
    expect(await briefTick(h)).toBe(true);
    h.now.value = berlin('09:40');
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 1, sent: 0 });
    expect(toAmina(h)).toHaveLength(1);

    const later = await morning();
    await later.store.routines.setBriefPlan(TG.amina.id, { days: EVERY_DAY, minuteOfDay: 9 * 60 + 31 }, YESTERDAY);
    later.now.value = NINE;
    expect(await later.app.reminders.runIfDue()).toMatchObject({ waiting: 0, sent: 1 });
  });
});

describe('a brief whose reader is matched in Linear', () => {
  it('nowhere leaves the reminder to come', async () => {
    const h = await morning();
    await briefTick(h, undefined, [TG.amina.id], [{ label: WORKSPACE, client: new FakeLinear() }]);

    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 0, sent: 1 });

    expect(toAmina(h).at(-1)).toContain(REMINDER);
  });

  it('in one of two workspaces stands for the reminder', async () => {
    const h = await morning();
    await briefTick(h, undefined, [TG.amina.id], [
      { label: WORKSPACE, client: h.linear },
      { label: 'UK', client: new FakeLinear() },
    ]);

    h.now.value = NINE;
    expect(await h.app.reminders.runIfDue()).toMatchObject({ briefed: 1, sent: 0 });

    expect(toAmina(h)).toHaveLength(1);
  });
});

describe('the people nobody could reach', () => {
  const opsOnly = { ...DEPARTMENTS_CONFIG, departments: DEPARTMENTS_CONFIG.departments.filter((d) => d.key === 'ops') };

  /** Yesterday's run: Dilnoza has neither started the bot nor a department, Bek has a department topic. */
  async function afterARun(): Promise<Harness> {
    const h = await morning({ departments: opsOnly, started: [TG.amina], now: NINE, register: { ...REGISTER, brief: [TG.amina.id], members: { dailyRequests: 50, maxAnswerTokens: 400 } } });
    h.tg.setStatus(GROUP.chatId, TG.dilnoza.id, 'member');
    h.linear.issues.clear();
    assign(h, { id: 'f1', identifier: 'FIN-1', title: 'Close the books', dueDate: TODAY }, LINEAR_IDS.dilnoza);
    assign(h, { id: 'b1', identifier: 'OPS-2', title: 'Print flyers', dueDate: TODAY }, LINEAR_IDS.bek);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1, unreached: 1 });
    h.now.value = new Date('2026-10-29T07:00:00.000Z');
    return h;
  }

  it("are named in the owner's next brief, without those who got a post in their topic", async () => {
    const h = await afterARun();

    await briefTick(h);

    expect(body(toAmina(h)[0]!)).toBe('Linear, Health: all quiet\n\nCould not reach: Dilnoza Saidova');
  });

  /** Bek has a task due and Telegram refuses the message to `chatId` at 19:45 and, unless `accepted`, at 19:55. */
  async function refusedInTheEvening(chatId: number, started: { id: number }[], accepted = false): Promise<Harness> {
    const h = await morning({ started, now: new Date('2026-10-28T18:45:00.000Z'), register: { ...REGISTER, brief: [TG.amina.id] } });
    h.linear.issues.clear();
    assign(h, { id: 'b1', identifier: 'OPS-2', title: 'Print flyers', dueDate: TODAY }, LINEAR_IDS.bek);
    h.tg.failNext('sendMessage', 400, 'Bad Request: refused', chatId);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ failures: 1 });
    h.now.value = new Date('2026-10-28T18:55:00.000Z');
    if (!accepted) h.tg.failNext('sendMessage', 400, 'Bad Request: refused', chatId);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ failures: accepted ? 0 : 1 });
    h.now.value = new Date('2026-10-28T19:05:00.000Z');
    expect(await h.app.reminders.runIfDue()).toBeNull();
    h.now.value = new Date('2026-10-29T07:00:00.000Z');
    await briefTick(h);
    return h;
  }

  it('include someone whose message Telegram refused until 20:00', async () => {
    const h = await refusedInTheEvening(TG.bek.id, [TG.amina, TG.bek]);

    expect(toAmina(h)[0]).toMatch(/\n\nCould not reach: Bekzod Nurov$/);
  });

  it('include someone whose group post Telegram refused until 20:00', async () => {
    const h = await refusedInTheEvening(GROUP.chatId, [TG.amina]);

    expect(toAmina(h)[0]).toMatch(/\n\nCould not reach: Bekzod Nurov$/);
  });

  it('leave out someone whose message was refused first and went out later that day', async () => {
    const h = await refusedInTheEvening(TG.bek.id, [TG.amina, TG.bek], true);

    expect(h.tg.textsTo(TG.bek.id)).toHaveLength(1);
    expect(toAmina(h)[0]).not.toContain('Could not reach');
  });

  it('include a register person with a Linear account and no e-mail', async () => {
    const h = await morning({ now: NINE, register: { ...REGISTER, members: { dailyRequests: 50, maxAnswerTokens: 400 } } });
    h.tg.setStatus(GROUP.chatId, 7500, 'member');
    h.linear.issues.clear();
    h.linear.addUser({ id: 'lu-nodir', name: 'Nodir Tosh', email: 'nodir@example.org' });
    await h.store.insertRegisterPerson({ name: 'Nodir Tosh', telegramId: 7500, linearId: qid('lu-nodir'), email: null, source: 'linear', now: NINE });
    h.linear.setIssue({ ...makeIssue({ id: 'n1', identifier: 'OPS-7', dueDate: TODAY, assigneeId: 'lu-nodir' }), assigneeEmail: 'nodir@example.org' });

    expect(await h.app.reminders.runIfDue()).toMatchObject({ unreached: 1 });
    h.now.value = new Date('2026-10-29T07:00:00.000Z');
    await briefTick(h);

    expect(body(toAmina(h).at(-1)!)).toBe('Linear, Health: all quiet\n\nCould not reach: Nodir Tosh');
  });

  it('are named to nobody but the owner', async () => {
    const h = await afterARun();
    h.tg.notStarted.delete(TG.bek.id);

    await briefTick(h, undefined, [TG.bek.id]);

    expect(h.tg.lastTextTo(TG.bek.id)).toContain('Print flyers');
    expect(h.tg.lastTextTo(TG.bek.id)).not.toContain('Could not reach');
  });

  it('are gone from the brief after a run that reached everybody', async () => {
    const h = await afterARun();
    h.tg.notStarted.delete(TG.dilnoza.id);
    h.now.value = new Date('2026-10-29T08:00:00.000Z');
    await h.app.reminders.runIfDue();
    h.now.value = new Date('2026-10-30T07:00:00.000Z');

    await briefTick(h);

    expect(body(toAmina(h).at(-1)!)).toBe('Linear, Health: all quiet');
  });

  it('are counted, never named, in the log', async () => {
    const h = await afterARun();

    expect(h.logs.filter((line) => line.includes('"reminder_run"')).join('')).toContain('"unreached":1');
    expect(h.logs.join('')).not.toMatch(/Dilnoza|Close the books|dilnoza@example/);
  });
});
