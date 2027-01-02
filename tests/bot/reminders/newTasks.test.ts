import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LinearError, type LinearIssue } from '../../../src/linear/types';
import {
  createHarness,
  DEPARTMENTS_CONFIG,
  GROUP,
  LINEAR_IDS,
  loseNextAnswer,
  makeIssue,
  personOf,
  press,
  privateCallback,
  qid,
  STATES,
  TEAMS,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
  type HarnessOptions,
} from '../../helpers/reminderHarness';
import { taskEdits } from '../../../src/web/taskEdits';
import { text, tool } from '../../helpers/fakeModel';
import { privateText, user, type ApiCall, type ShownMessage } from '../../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function assign(spec: Parameters<typeof makeIssue>[0], to: string = LINEAR_IDS.amina): void {
  h.linear.setIssue(makeIssue({ assigneeId: to, ...spec }));
}

function at(utc: string): void {
  h.now.value = new Date(utc);
}

/** Lets the first poll record the existing tasks of everyone in people.json, silently. */
async function seeded(): Promise<void> {
  assign({ id: 'old1', identifier: 'OPS-1', title: 'Existing task', dueDate: '2026-11-03' });
  assign({ id: 'old2', identifier: 'OPS-2', title: 'Another existing task' });
  assign({ id: 'oldb', identifier: 'OPS-3', title: 'Bek has this already' }, LINEAR_IDS.bek);
  await h.app.poll();
  h.tg.reset();
}

/** New-task notices in the Operations topic (boards left out). */
function ops(): string[] {
  return h.tg.textsIn(GROUP.chatId, GROUP.opsTopic);
}

/** The notices that mention one person, by the second line of the message. */
function mentioning(mention: string): string[] {
  return ops().filter((t) => t.split('\n')[1] === mention);
}

describe('the first poll', () => {
  it('records everyone\'s existing tasks without a single message', async () => {
    assign({ id: 'old1', identifier: 'OPS-1', dueDate: '2026-11-03' });
    assign({ id: 'old2', identifier: 'OPS-2' }, LINEAR_IDS.bek);

    await h.app.newTasks.run();

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
    const amina = (await h.store.findPersonByEmail('amina.karimova@example.org'))!;
    const bek = (await h.store.findPersonByEmail('bekzod@example.org'))!;
    expect(await h.store.seenIssueIds(amina.id)).toEqual(new Set([qid('old1')]));
    expect(await h.store.seenIssueIds(bek.id)).toEqual(new Set([qid('old2')]));
    expect(amina.seededAt).not.toBeNull();
  });

  it('seeds a person added to people.json later on that person\'s own first poll', async () => {
    const small = await createHarness({
      people: [{ name: 'Amina Karimova', telegramId: TG.amina.id, telegramUsername: 'AminaK', linearEmail: 'Amina.Karimova@example.org' }],
    });
    small.linear.setIssue(makeIssue({ id: 'a0', identifier: 'OPS-1', assigneeId: LINEAR_IDS.amina }));
    await small.app.poll();
    small.tg.reset();

    // Bek joins people.json with a task he already has; Amina gets a new one.
    const larger = await createHarness({ store: small.store, linear: small.linear });
    small.linear.setIssue(makeIssue({ id: 'b0', identifier: 'OPS-8', title: 'Bek has this already', assigneeId: LINEAR_IDS.bek }));
    small.linear.setIssue(makeIssue({ id: 'a1', identifier: 'OPS-3', title: 'Fresh for Amina', assigneeId: LINEAR_IDS.amina }));
    await larger.app.newTasks.run();

    const texts = larger.tg.textsIn(GROUP.chatId, GROUP.opsTopic);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('OPS-3 Fresh for Amina');
  });

  it('waits for a person whom Linear does not know yet, so their existing tasks are not announced as new later', async () => {
    h.linear.users.splice(h.linear.users.findIndex((u) => u.id === LINEAR_IDS.dilnoza), 1);
    expect(await h.app.newTasks.run()).toMatchObject({ unresolved: 1, failures: 0 });
    const dilnoza = (await h.store.findPersonByEmail('dilnoza@example.org'))!;
    expect(dilnoza.seededAt).toBeNull();

    // Her Linear account appears together with a task she already has: it is recorded silently, not announced.
    h.linear.addUser({ id: LINEAR_IDS.dilnoza, name: 'Dilnoza Saidova', email: 'dilnoza@example.org' });
    h.linear.setIssue(makeIssue({ id: 'd1', identifier: 'FIN-1', assigneeId: LINEAR_IDS.dilnoza }));
    // The list of Linear users is read again after ten minutes.
    h.now.value = new Date(h.now.value.getTime() + 10 * 60 * 1000);
    await h.app.newTasks.run();
    expect(h.tg.textsIn(GROUP.chatId, GROUP.financeTopic)).toEqual([]);
    expect((await h.store.findPersonByEmail('dilnoza@example.org'))!.seededAt).not.toBeNull();

    // One poll interval later her task is still known as seen, not announced as new.
    h.now.value = new Date(h.now.value.getTime() + 5 * 60 * 1000);
    await h.app.newTasks.run();
    expect(h.tg.textsIn(GROUP.chatId, GROUP.financeTopic)).toEqual([]);
  });

  it('announces the first task of a person who had none when seeded', async () => {
    await h.app.poll();
    h.tg.reset();
    assign({ id: 'a1', identifier: 'OPS-1', title: 'First ever' });
    await h.app.poll();
    expect(ops()).toHaveLength(1);
  });
});

describe('a task given on the board of a team', () => {
  it('is told once to the colleague who got it from a member, and to nobody who took it or got it back themself', async () => {
    const MEMBERS = -1001000000400;
    h = await createHarness({
      started: [TG.amina, TG.bek],
      register: {
        on: true,
        groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE', kind: 'exec' }, { key: 'members', chatId: MEMBERS, country: 'DE', kind: 'members' }],
        exec: [TG.amina.id, TG.bek.id],
        brief: [],
        mail: new Map(),
        members: { dailyRequests: 50, maxAnswerTokens: 400 },
      },
    });
    h.tg.setStatus(MEMBERS, TG.stranger.id, 'member');
    h.linear.addUser({ id: 'lu-lola', name: 'Lola T.', email: 'lola@example.org' });
    await h.store.insertRegisterPerson({ name: 'Lola', telegramId: TG.stranger.id, email: 'lola@example.org', linearId: qid('lu-lola'), source: 'card', now: h.now.value });
    await seeded();
    for (const [n, holder] of [[1, 'lu-lola'], [2, 'lu-lola'], [3, LINEAR_IDS.bek]] as const) assign({ id: `t${n}`, identifier: `OPS-3${n}`, title: `Task ${n}` }, holder);
    await h.app.poll();
    h.tg.reset();
    const app = taskEdits({ answer: h.full.answerDeps, mayCall: () => true }).calls;
    const give = async (from: number, id: string, to: string): Promise<string> => ((await app.task_change(from, { id: qid(id), assignee: qid(to) })) as { body: { undo: string } }).body.undo;

    await give(TG.stranger.id, 't1', LINEAR_IDS.amina);
    await give(TG.bek.id, 't2', LINEAR_IDS.bek);
    const undo = await give(TG.bek.id, 't3', 'lu-lola');
    await h.app.poll();
    await app.task_undo(TG.bek.id, { undo });
    await h.app.poll();
    await h.app.poll();

    expect([...h.linear.issues.values()].filter(({ id }) => id.startsWith('t')).map(({ assigneeId }) => assigneeId)).toEqual([LINEAR_IDS.amina, LINEAR_IDS.bek, LINEAR_IDS.bek]);
    expect(h.tg.messagesTo(TG.amina.id).map(({ payload }) => payload.text)).toEqual([expect.stringContaining('OPS-31')]);
    expect(h.tg.messagesTo(TG.bek.id)).toEqual([]);
    expect(ops().filter((text) => /OPS-3[123]/.test(text))).toEqual([expect.stringContaining('OPS-31')]);
  });
});

describe('a new assignment', () => {
  it('is posted in the department topic with the mention, the task, its team, its due date, the task buttons, Open in Rais App and Open in Linear, silently', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners', dueDate: '2026-11-03', url: 'https://linear.app/example/issue/OPS-9' });

    await h.app.poll();

    expect(ops()).toEqual(['🕵️ Psst. New task for you:\nAmina\nOPS-9 Order the banners\nTeam: Operations\nDue: Tue 3 Nov']);
    const post = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).find((c) => !String(c.payload.text).startsWith('<b>📋'))!;
    expect(post.payload.disable_notification).toBe(true);
    const message = h.tg.message(GROUP.chatId, post.messageId!);
    expect(message.html).toContain('<a href="https://linear.app/example/issue/OPS-9">OPS-9 Order the banners</a>');
    expect(message.buttons).toEqual([
      { text: '✅ Done', data: `d:${qid('new1')}` },
      { text: '👍 Got it', data: `g:${qid('new1')}` },
      { text: '💤 Tomorrow', data: `z:${qid('new1')}` },
      { text: '🔕 Stop for this task', data: `m:${qid('new1')}` },
      { text: 'Open in Rais App', url: 'https://t.me/raisbobo_test_bot' },
      { text: 'Open in Linear', url: 'https://linear.app/example/issue/OPS-9' },
    ]);
  });

  it('cuts a long title to 42 characters at a word boundary and keeps the identifier', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Research prices for printing the UzSU flag and banners' });
    await h.app.poll();
    expect(ops()[0]!.split('\n')[2]).toBe('OPS-9 Research prices for printing the UzSU…');
  });

  it('mentions a linked person by Telegram id', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    await h.app.poll();
    expect(mentioning('Amina')).toHaveLength(1);
    const post = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).at(-1)!;
    expect(h.tg.message(GROUP.chatId, post.messageId!).html).toContain(`<a href="tg://user?id=${TG.amina.id}">Amina</a>`);
  });

  it('goes to the topic of the assignee\'s department', async () => {
    h.tg.setStatus(GROUP.chatId, TG.dilnoza.id, 'member');
    await seeded();
    assign({ id: 'f1', identifier: 'FIN-1', title: 'Close the books' }, LINEAR_IDS.dilnoza);
    await h.app.poll();
    // Dilnoza had no tasks when seeded, so hers is new.
    expect(h.tg.textsIn(GROUP.chatId, GROUP.financeTopic)).toEqual([
      '🕵️ Psst. New task for you:\nDilnoza\nFIN-1 Close the books\nTeam: Operations\nNo deadline',
    ]);
    expect(ops()).toEqual([]);
  });

  it('says "No deadline" for a task without a due date', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Open-ended' });
    await h.app.poll();
    expect(ops()[0]!.split('\n').at(-1)).toBe('No deadline');
  });

  it('writes to the group, and privately only the ping of each assignee', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9' });
    assign({ id: 'new2', identifier: 'OPS-10' }, LINEAR_IDS.bek);
    h.tg.reset();
    await h.app.newTasks.run();
    const sends = h.tg.calls.filter((c) => c.method === 'sendMessage');
    // Each assignee gets their group notice and, privately, only the ping that goes with it.
    expect(sends.filter((c) => c.payload.chat_id === GROUP.chatId)).toHaveLength(2);
    expect(sends.filter((c) => (c.payload.chat_id as number) > 0).map((c) => c.payload.chat_id)).toEqual([TG.amina.id, TG.bek.id]);
  });

  it('sends nothing for the same task at the next poll, nor after a restart', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9' });
    await h.app.poll();
    await h.app.poll();
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: h.now.value });
    await restarted.app.poll();
    expect(ops()).toHaveLength(1);
    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual([]);
  });

  it('announces to the other person when the task is reassigned to them, and to the first again if it comes back', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    await h.app.poll();
    expect(mentioning('Amina')).toHaveLength(1);

    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' }, LINEAR_IDS.bek);
    await h.app.poll();
    expect(mentioning('Bekzod')).toHaveLength(1);
    expect(mentioning('Bekzod')[0]).toContain('OPS-9 Order the banners');
    expect(mentioning('Amina')).toHaveLength(1);

    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    await h.app.poll();
    expect(mentioning('Amina')).toHaveLength(2);
    expect(mentioning('Bekzod')).toHaveLength(1);
  });

  it('keeps what was seen through an empty but successful answer, so the tasks are not announced again when they return', async () => {
    await seeded();
    const kept = [...h.linear.issues.values()];
    h.linear.issues.clear();
    await h.app.poll();
    expect(h.tg.callsOf('sendMessage')).toEqual([]);
    const amina = (await h.store.findPersonByEmail('amina.karimova@example.org'))!;
    expect((await h.store.seenIssueIds(amina.id)).size).toBe(2);

    for (const issue of kept) h.linear.issues.set(issue.id, issue);
    await h.app.poll();
    expect(h.tg.callsOf('sendMessage')).toEqual([]);
  });

  it('does not announce a task that is already in the done state or finished', async () => {
    await seeded();
    assign({ id: 'rev', identifier: 'OPS-5', state: STATES.review });
    assign({ id: 'fin', identifier: 'OPS-6', state: STATES.done });
    assign({ id: 'can', identifier: 'OPS-7', state: STATES.canceled });
    await h.app.poll();
    expect(ops()).toEqual([]);
    // It does not become "new" when it moves on to In Progress later.
    assign({ id: 'rev', identifier: 'OPS-5', state: STATES.progress });
    await h.app.poll();
    expect(ops()).toEqual([]);
  });

  it('reaches nobody for an assignee without the bot and without a department, or not in people.json, and counts the first', async () => {
    const partial = await createHarness({
      departments: { ...DEPARTMENTS_CONFIG, departments: DEPARTMENTS_CONFIG.departments.filter((d) => d.key === 'finance') },
    });
    await partial.app.poll();
    partial.linear.setIssue(makeIssue({ id: 'n1', identifier: 'OPS-1', assigneeId: LINEAR_IDS.amina }));
    partial.linear.setIssue(makeIssue({ id: 'n2', identifier: 'OPS-2', assigneeId: 'lu-outsider' }));
    partial.tg.reset();

    const summary = await partial.app.newTasks.run();

    expect(summary).toMatchObject({ people: 3, unreached: 1, announced: 0, posted: 0, failures: 0 });
    expect(partial.tg.callsOf('sendMessage')).toEqual([]);
  });

  it('tries again at the next poll when Telegram refused the message', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9' });
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long');
    expect(await h.app.newTasks.run()).toMatchObject({ posted: 0, failures: 1 });
    expect(ops()).toEqual([]);
    expect(await h.app.newTasks.run()).toMatchObject({ posted: 1, failures: 0 });
    expect(ops()).toHaveLength(1);
  });

  it('does not ask again every poll when the bot may not post in the group (403)', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9' });
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was kicked from the supergroup chat', GROUP.chatId);
    await h.app.newTasks.run();
    await h.app.newTasks.run();
    expect(h.tg.calls.filter((c) => c.method === 'sendMessage' && c.payload.chat_id === GROUP.chatId)).toHaveLength(1);
  });

  it('skips a person whose tasks cannot be read and goes on with the others', async () => {
    await seeded();
    assign({ id: 'a1', identifier: 'OPS-1' });
    assign({ id: 'b1', identifier: 'OPS-2' }, LINEAR_IDS.bek);
    h.linear.failNext('listAssignedOpenIssues');
    expect(await h.app.newTasks.run()).toMatchObject({ failures: 1, posted: 1 });
    expect(mentioning('Amina')).toEqual([]);
    expect(mentioning('Bekzod')).toHaveLength(1);
  });
});

describe('quiet hours', () => {
  // Berlin is on CET (UTC+1) from 25 October 2026.
  it('hold a new task from 22:00 to 08:00 Berlin time and deliver it at the first poll after 08:00', async () => {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Late assignment' });

    at('2026-10-28T21:00:00Z'); // 22:00 CET
    await h.app.newTasks.run();
    at('2026-10-29T02:00:00Z'); // 03:00
    await h.app.newTasks.run();
    at('2026-10-29T06:59:00Z'); // 07:59
    await h.app.newTasks.run();
    expect(ops()).toEqual([]);
    const amina = (await h.store.findPersonByEmail('amina.karimova@example.org'))!;
    expect((await h.store.seenIssueIds(amina.id)).has('new1')).toBe(false);

    at('2026-10-29T07:00:00Z'); // 08:00 CET
    await h.app.newTasks.run();
    expect(ops()).toHaveLength(1);
    expect(ops()[0]).toContain('OPS-9 Late assignment');

    at('2026-10-29T07:05:00Z');
    await h.app.newTasks.run();
    expect(ops()).toHaveLength(1);
  });

  it('send up to 21:59 and follow summer time', async () => {
    await seeded();
    assign({ id: 'n1', identifier: 'OPS-9' });
    at('2026-07-15T19:59:00Z'); // 21:59 CEST
    await h.app.newTasks.run();
    expect(ops()).toHaveLength(1);

    assign({ id: 'n2', identifier: 'OPS-10' });
    at('2026-07-15T20:00:00Z'); // 22:00 CEST
    await h.app.newTasks.run();
    expect(ops()).toHaveLength(1);
    at('2026-07-16T05:59:00Z'); // 07:59 CEST
    await h.app.newTasks.run();
    expect(ops()).toHaveLength(1);
    at('2026-07-16T06:00:00Z'); // 08:00 CEST
    await h.app.newTasks.run();
    expect(ops()).toHaveLength(2);
  });

  it('still seed silently', async () => {
    assign({ id: 'old1', identifier: 'OPS-1' });
    at('2026-10-28T23:30:00Z');
    await h.app.newTasks.run();
    at('2026-10-29T08:00:00Z');
    await h.app.newTasks.run();
    expect(h.tg.callsOf('sendMessage')).toEqual([]);
  });
});

describe('the buttons of a new-task notice', () => {
  async function announced() {
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners', url: 'https://linear.app/example/issue/OPS-9' });
    await h.app.newTasks.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    h.tg.calls.length = 0;
    return message;
  }

  it('remember whom the notice was for', async () => {
    const message = await announced();
    const owner = await h.store.findMessageOwner(message.chatId, message.messageId);
    expect(owner?.email).toBe('amina.karimova@example.org');
  });

  it('Done, pressed by the assignee, moves the task, comments, rewrites the message and mutes the task', async () => {
    const message = await announced();

    await press(h, TG.amina, message, `d:${qid('new1')}`);

    expect(h.linear.writes).toEqual([
      { kind: 'state', issueId: 'new1', value: 'In Review' },
      { kind: 'comment', issueId: 'new1', value: 'Marked done from Telegram by Amina Karimova.' },
    ]);
    const shown = h.tg.message(message.chatId, message.messageId);
    expect(shown.text).toBe('✅ OPS-9 Order the banners · done by Amina');
    expect(shown.buttons).toEqual([]);
    const person = (await personOf(h, TG.amina));
    expect(await h.store.mutedIssueIds(person.id)).toEqual(new Set([qid('new1')]));
  });

  it('Stop reminding rewrites the message from the stored snapshot, asking Linear only whether the group may still show the task, and removes the buttons', async () => {
    const message = await announced();
    h.linear.calls.length = 0;

    await press(h, TG.amina, message, `m:${qid('new1')}`);

    const shown = h.tg.message(message.chatId, message.messageId);
    expect(shown.text).toBe('🔕 Reminders off · OPS-9 Order the banners');
    expect(shown.buttons).toEqual([]);
    expect(h.linear.calls).toEqual([{ method: 'getIssue', args: ['new1'] }]);
    const person = (await personOf(h, TG.amina));
    expect(await h.store.mutedIssueIds(person.id)).toEqual(new Set([qid('new1')]));
  });

  it('are refused to anyone but the assignee', async () => {
    const message = await announced();
    await press(h, TG.bek, message, `m:${qid('new1')}`);
    await press(h, TG.bek, message, `d:${qid('new1')}`);
    expect(h.tg.answers.map((a) => a.text)).toEqual(['Only Amina can do this.', 'Only Amina can do this.']);
    expect(h.linear.writes).toEqual([]);
    expect(h.tg.callsOf('editMessageText')).toEqual([]);
  });

  it('work for an assignee matched by Telegram id, whatever their username is', async () => {
    await seeded();
    assign({ id: 'new2', identifier: 'OPS-10', title: 'Print flyers' }, LINEAR_IDS.bek);
    await h.app.newTasks.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    h.tg.calls.length = 0;

    await press(h, user(TG.bek.id, 'Bek', 'Bekzod_N'), message, `m:${qid('new2')}`);

    expect(h.tg.message(message.chatId, message.messageId).text).toContain('Reminders off');
  });

  it('keep a stopped task out of the daily reminders as well', async () => {
    const message = await announced();
    await press(h, TG.amina, message, `m:${qid('new1')}`);
    assign({ id: 'new1', identifier: 'OPS-9', dueDate: '2026-10-28' });
    h.tg.reset();
    await h.app.reminders.run();
    expect(ops().filter((t) => t.includes('OPS-9'))).toEqual([]);
  });
});

describe('a private message that may already have arrived', () => {
  it('is never sent again when the connection reset, and the post stays the only one', async () => {
    h = await createHarness({ started: [TG.amina] });
    await seeded();
    assign({ id: 'new1', identifier: 'OPS-9' });
    loseNextAnswer(h, TG.amina.id, 'reset');

    await h.app.newTasks.run();
    await h.app.newTasks.run();
    await h.app.newTasks.run();

    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(1);
    expect(ops()).toHaveLength(1);
  });
});

describe('a new task of someone who can be written to', () => {
  const INTRO = '\n\nI write here when your Linear tasks need you. /pause stops me for a week.';
  const CARD_BUTTONS = ['✅ Done', '👍 Got it', '💤 Tomorrow', '🔕 Stop for this task', 'Open in Linear'];

  async function reachable(options: HarnessOptions = {}): Promise<void> {
    h = await createHarness({ started: [TG.amina], ...options });
    await seeded();
  }

  /** The new-task posts in the Operations topic (boards left out). */
  const posts = (of: Harness = h): ApiCall[] => of.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).filter((call) => !String(call.payload.text).startsWith('<b>📋'));
  const linkTo = (messageId: number | undefined): string => `https://t.me/c/1000000300/11/${messageId}`;
  /** The private messages that arrived: text as sent and buttons. */
  const privately = (of: Harness = h): ShownMessage[] => of.tg.messagesTo(TG.amina.id).map((call) => of.tg.message(TG.amina.id, call.messageId!));

  it('is posted silently first, then told with sound in one short message whose one button opens the post', async () => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners', dueDate: '2026-11-03' });

    const summary = await h.app.newTasks.run();

    expect(summary).toMatchObject({ posted: 1, announced: 1, failures: 0 });
    const sends = h.tg.callsOf('sendMessage');
    expect(sends.map((call) => [call.payload.chat_id, call.payload.disable_notification])).toEqual([[GROUP.chatId, true], [TG.amina.id, undefined]]);
    const url = linkTo(posts()[0]!.messageId);
    const [message] = privately();
    expect(message!.text).toBe(`🕵️ PSST. New task for you.\nOPS-9 Order the banners · Tue 3 Nov${INTRO}`);
    expect(message!.html).toContain(`<a href="${url}">OPS-9 Order the banners</a>`);
    expect(message!.buttons).toEqual([{ text: 'Open in group', url }]);
  });

  it('is told with the others of the same poll in one message, a line linked to each post and no button', async () => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners', dueDate: '2026-11-03' });
    assign({ id: 'new2', identifier: 'OPS-10', title: 'Print flyers' });

    await h.app.newTasks.run();

    const [first, second] = posts();
    expect(posts()).toHaveLength(2);
    const messages = privately();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.text).toBe(`🕵️ PSST. 2 new tasks for you.\nOPS-9 Order the banners · Tue 3 Nov\nOPS-10 Print flyers · No deadline${INTRO}`);
    expect(messages[0]!.html).toContain(`<a href="${linkTo(first!.messageId)}">OPS-9 Order the banners</a>`);
    expect(messages[0]!.html).toContain(`<a href="${linkTo(second!.messageId)}">OPS-10 Print flyers</a>`);
    expect(messages[0]!.buttons).toEqual([]);
  });

  it('is listed up to 15 in that message, the rest counted', async () => {
    await reachable();
    for (let n = 11; n <= 26; n += 1) assign({ id: `new${n}`, identifier: `OPS-${n}` });

    await h.app.newTasks.run();

    const lines = privately()[0]!.text.split('\n');
    expect(lines.filter((line) => line.startsWith('OPS-'))).toHaveLength(15);
    expect(lines).toContain('and 1 more in Linear');
  });

  it.each([
    ['the person is not in the group', (): void => h.tg.setStatus(GROUP.chatId, TG.amina.id, 'left'), {}],
    ['Telegram cannot say whether they are in it', (): void => h.tg.failNext('getChatMember', 500, 'Internal Server Error'), {}],
    ['the post is refused', (): void => h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', GROUP.chatId), {}],
    ['the board has no place for them', (): void => undefined, { departments: { ...DEPARTMENTS_CONFIG, departments: DEPARTMENTS_CONFIG.departments.filter((d) => d.key === 'finance') } }],
  ] as const)('comes as the card with its buttons when %s', async (_why, arrange, options) => {
    await reachable(options);
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners', dueDate: '2026-11-03' });
    arrange();

    await h.app.newTasks.run();

    expect(posts().filter((call) => call.messageId !== undefined)).toEqual([]);
    const messages = privately();
    expect(messages.map((m) => m.text)).toEqual([`🕵️ PSST. New task for you.\nOPS-9 Order the banners\nOperations · Tue 3 Nov${INTRO}`]);
    expect(messages[0]!.buttons.map((b) => b.text)).toEqual(CARD_BUTTONS);
  });

  it('keeps the card for a task without a post next to the short message about the posted one', async () => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    h.linear.setIssue({ ...makeIssue({ id: 'new2', identifier: 'OPS-10', title: 'Pay the deposit', assigneeId: LINEAR_IDS.amina }), labels: ['leadership'] });

    await h.app.newTasks.run();

    expect(posts()).toHaveLength(1);
    const messages = privately();
    expect(messages.map((m) => [m.text.includes('OPS-9'), m.text.includes('OPS-10'), m.buttons.length])).toEqual([
      [true, false, 1],
      [false, true, 5],
    ]);
  });

  it('links the post that is there when the private message is refused, also once the post was pressed', async () => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', TG.amina.id);
    expect(await h.app.newTasks.run()).toMatchObject({ posted: 1, announced: 0, failures: 1 });
    const post = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    await press(h, TG.amina, post, `g:${qid('new1')}`);
    h.tg.calls.length = 0;

    await h.app.newTasks.run();
    await h.app.newTasks.run();

    expect(posts()).toEqual([]);
    expect(privately().map((m) => m.buttons)).toEqual([[{ text: 'Open in group', url: linkTo(post.messageId) }]]);
  });

  /** As the real Linear does, the list of open tasks leaves closed ones out. */
  function listsOpenOnly(): void {
    const list = h.linear.listIssues.bind(h.linear);
    h.linear.listIssues = async (query) => (await list(query)).filter((issue) => !query.openOnly || !['completed', 'canceled'].includes(issue.state.type));
  }

  const task = { id: 'new1', identifier: 'OPS-9', title: 'Order the banners' };

  it.each([
    ['Done', 'd', false],
    ['Got it', 'g', false],
    ['Done, with the private message refused,', 'd', true],
  ])('is posted anew and links the new post when the task comes back after %s was pressed and it was closed', async (_button, action, refused) => {
    await reachable();
    listsOpenOnly();
    assign(task);
    if (refused) h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', TG.amina.id);
    await h.app.poll();
    await press(h, TG.amina, h.tg.latestIn(GROUP.chatId, GROUP.opsTopic), `${action}:${qid('new1')}`);
    assign({ ...task, state: STATES.done });
    await h.app.poll();
    h.tg.calls.length = 0;

    assign(task);
    await h.app.poll();

    expect(posts()).toHaveLength(1);
    expect(privately().map((m) => m.buttons)).toEqual([[{ text: 'Open in group', url: linkTo(posts()[0]!.messageId) }]]);
  });

  it.each([
    ['closed', { state: STATES.done }],
    ['given to someone else', { assigneeId: LINEAR_IDS.bek }],
  ])('is posted again when it comes back after it was %s with the private message still refused', async (_how, change) => {
    await reachable();
    listsOpenOnly();
    assign(task);
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', TG.amina.id);
    await h.app.poll();
    assign({ ...task, ...change });
    await h.app.poll();
    h.tg.calls.length = 0;

    assign(task);
    await h.app.poll();

    expect(posts()).toHaveLength(1);
    expect(privately().map((m) => m.buttons)).toEqual([[{ text: 'Open in group', url: linkTo(posts()[0]!.messageId) }]]);
  });

  it('keeps its only post when an older one in another group is taken down before the private message arrives', async () => {
    await reachable();
    const amina = await h.store.findPersonByEmail('amina.karimova@example.org');
    const old = { chatId: -100999, messageId: 7, personId: amina!.id, issueId: qid('new1'), kind: 'NEW_TASK' as const, identifier: 'OPS-9', title: 'Order the banners', url: 'https://linear.app/example/issue/OPS-9', postedAt: new Date(h.now.value.getTime() - 3_600_000) };
    await h.store.recordHonk(old);
    await h.store.markHonkHandled(old.chatId, old.messageId, new Date(h.now.value.getTime() + 3_600_000));
    assign(task);
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', TG.amina.id);
    await h.app.poll();
    expect(posts()).toHaveLength(1);
    h.tg.calls.length = 0;

    await h.app.poll();
    await h.app.poll();

    expect(posts()).toEqual([]);
    expect(privately()).toHaveLength(1);
  });

  it('is told although the slot of another task of the same poll cannot be taken, which is told at the next', async () => {
    await reachable();
    assign(task);
    assign({ id: 'new2', identifier: 'OPS-10', title: 'Print flyers' });
    const claim = h.store.claimSeen.bind(h.store);
    let broken = true;
    h.store.claimSeen = (person, snapshot) => {
      if (!broken || snapshot.identifier !== 'OPS-10') return claim(person, snapshot);
      broken = false;
      return Promise.reject(new Error('database down'));
    };

    expect(await h.app.newTasks.run()).toMatchObject({ posted: 2, announced: 1, failures: 1 });
    expect(privately().map((m) => [m.text.includes('OPS-9'), m.text.includes('OPS-10')])).toEqual([[true, false]]);

    expect(await h.app.newTasks.run()).toMatchObject({ posted: 0, announced: 1, failures: 0 });
    expect(privately().map((m) => [m.text.includes('OPS-9'), m.text.includes('OPS-10')])).toEqual([[true, false], [false, true]]);
  });

  it('is told at the next poll when the slot of another task cannot be given back after a refusal', async () => {
    await reachable();
    assign(task);
    assign({ id: 'new2', identifier: 'OPS-10', title: 'Print flyers' });
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', TG.amina.id);
    const release = h.store.releaseSeen.bind(h.store);
    h.store.releaseSeen = (personId, issueId) => (issueId === qid('new1') ? Promise.reject(new Error('database down')) : release(personId, issueId));
    await h.app.newTasks.run();
    h.tg.calls.length = 0;

    await h.app.newTasks.run();

    expect(privately().map((m) => [m.text.includes('OPS-9'), m.text.includes('OPS-10')])).toEqual([[false, true]]);
  });

  it('asks only once whether the person is in the group for several tasks of one poll', async () => {
    await reachable();
    assign(task);
    assign({ id: 'new2', identifier: 'OPS-10', title: 'Print flyers' });

    await h.app.newTasks.run();

    expect(h.tg.callsOf('getChatMember').filter((call) => call.payload.chat_id === GROUP.chatId && call.payload.user_id === TG.amina.id)).toHaveLength(1);
  });

  it('gets no second post when the post may have arrived and the private message is then refused', async () => {
    await reachable();
    assign(task);
    loseNextAnswer(h, GROUP.chatId, 'reset');
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', TG.amina.id);

    await h.app.newTasks.run();
    await h.app.newTasks.run();

    expect(posts()).toHaveLength(1);
    expect(privately()).toHaveLength(1);
  });

  /** The process stops after the post went out and before the private message is claimed; then it starts again. */
  async function restartedAfterThePost(before: () => void = () => undefined): Promise<Harness> {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    const store = h.store;
    const whole = { claimSeen: store.claimSeen.bind(store), recordHonk: store.recordHonk.bind(store), finishJobRun: store.finishJobRun.bind(store) };
    h.store.claimSeen = () => Promise.reject(new Error('stopped'));
    before();
    await h.app.newTasks.run();
    Object.assign(store, whole);
    expect(posts()).toHaveLength(1);
    expect(privately()).toEqual([]);
    await h.store.releaseInterruptedJobRuns();
    return createHarness({ store: h.store, linear: h.linear, now: h.now.value, started: [TG.amina] });
  }

  it('sends the private message after a restart, with the post that is there, and neither twice', async () => {
    const restarted = await restartedAfterThePost();
    const url = linkTo(posts()[0]!.messageId);

    await restarted.app.newTasks.run();
    await restarted.app.newTasks.run();

    expect(posts(restarted)).toEqual([]);
    expect(privately(restarted).map((m) => m.buttons)).toEqual([[{ text: 'Open in group', url }]]);
  });

  it('posts nothing again after a restart that came before the post was written down, and sends the card', async () => {
    const restarted = await restartedAfterThePost(() => {
      h.store.recordHonk = () => Promise.reject(new Error('stopped'));
      h.store.finishJobRun = () => Promise.resolve();
    });

    await restarted.app.newTasks.run();

    expect(posts(restarted)).toEqual([]);
    expect(privately(restarted).map((m) => m.buttons.map((b) => b.text))).toEqual([CARD_BUTTONS]);
  });

  it.each([
    ['closed', { state: STATES.done }],
    ['given to someone else', { assigneeId: LINEAR_IDS.bek }],
  ])('says nothing about a task that is %s when it is read again', async (_how, change) => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9' });
    const later = makeIssue({ id: 'new1', identifier: 'OPS-9', assigneeId: LINEAR_IDS.amina, ...change });
    const read = h.linear.getIssue.bind(h.linear);
    h.linear.getIssue = (id) => (id === 'new1' ? Promise.resolve(later) : read(id));

    await h.app.newTasks.run();

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
  });

  it('is told although another task of the same poll cannot be read again', async () => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', title: 'Order the banners' });
    assign({ id: 'new2', identifier: 'OPS-10', title: 'Print flyers' });
    h.linear.failNext('getIssue');

    expect(await h.app.newTasks.run()).toMatchObject({ announced: 1, failures: 1 });
    expect(privately().map((m) => [m.text.includes('OPS-9'), m.text.includes('OPS-10')])).toEqual([[false, true]]);

    await h.app.newTasks.run();

    expect(privately().map((m) => [m.text.includes('OPS-9'), m.text.includes('OPS-10')])).toEqual([[false, true], [true, false]]);
  });

  it('has its post replaced by the post of the morning, so that only one stands', async () => {
    await reachable();
    assign({ id: 'new1', identifier: 'OPS-9', dueDate: '2026-10-28' });
    await h.app.newTasks.run();
    await h.app.reminders.run();

    expect(posts().map((call) => h.tg.isDeleted(GROUP.chatId, call.messageId!))).toEqual([true, false]);
  });
});

describe('a task for several people', () => {
  const URL = 'https://linear.app/example/issue/OPS-20';
  const HEAD = (names: string) => `🕵️ Psst. New task for you:\n${names}\nOPS-20 Prepare the hall\nTeam: Operations\nDue: Tue 3 Nov`;
  const DONE_LINE = '✅ OPS-20 Prepare the hall';
  /** Who asked: not one of the people, and not in the group. */
  const ASKER = TG.dilnoza;

  /** The main task for nobody, its row, and one part each in the order of `who`, as a press on the card leaves them. */
  async function shared(who: readonly string[] = [LINEAR_IDS.amina, LINEAR_IDS.bek], options: HarnessOptions = {}): Promise<void> {
    h = await createHarness({ started: [TG.amina, TG.bek, ASKER], ...options });
    await seeded();
    h.linear.setIssue(makeIssue({ id: 'main', identifier: 'OPS-20', title: 'Prepare the hall', dueDate: '2026-11-03', url: URL }));
    await h.store.addSharedTask({ issueId: qid('main'), askerId: ASKER.id, identifier: 'OPS-20', title: 'Prepare the hall', url: URL, passed: { title: 'Prepare the hall', dueDate: '2026-11-03', labelIds: [] }, createdAt: h.now.value });
    who.forEach((to, index) => part(index, to));
  }

  /** One person's part; `change` moves it on as Linear would. */
  function part(index: number, to: string, change: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
    assign({ id: `part${index}`, identifier: `OPS-2${index + 1}`, title: 'Prepare the hall', dueDate: '2026-11-03', parentId: 'main', ...change }, to);
  }

  /** The posts about tasks in a topic, boards left out. */
  const posts = (topic: number = GROUP.opsTopic): ApiCall[] => h.tg.messagesIn(GROUP.chatId, topic).filter((call) => !String(call.payload.text).startsWith('<b>📋'));
  const post = (): ShownMessage => h.tg.message(GROUP.chatId, posts()[0]!.messageId!);
  const mainState = (): string => h.linear.issues.get('main')!.state.name;
  const mainMoves = (): number => h.linear.writes.filter((write) => write.kind === 'state' && write.issueId === 'main').length;
  const askerGot = (): string[] => h.tg.textsTo(ASKER.id);

  it('gets one silent post for all of them with the present buttons, and each is told their own part with the others and the link', async () => {
    await shared();

    await Promise.all([h.app.newTasks.run(), h.app.newTasks.run(), h.app.poll()]);
    await h.app.poll();

    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.payload.disable_notification).toBe(true);
    expect(post().text).toBe(HEAD('Amina, Bekzod'));
    expect(post().html).toContain(`<a href="tg://user?id=${TG.amina.id}">Amina</a>, <a href="tg://user?id=${TG.bek.id}">Bekzod</a>`);
    expect(post().buttons).toEqual([
      { text: '✅ Done', data: `d:${qid('main')}` },
      { text: '👍 Got it', data: `g:${qid('main')}` },
      { text: '💤 Tomorrow', data: `z:${qid('main')}` },
      { text: '🔕 Stop for this task', data: `m:${qid('main')}` },
      { text: 'Open in Rais App', url: 'https://t.me/raisbobo_test_bot' },
      { text: 'Open in Linear', url: URL },
    ]);
    const url = `https://t.me/c/1000000300/11/${posts()[0]!.messageId}`;
    const told = (who: { id: number }) => h.tg.messagesTo(who.id).map((call) => h.tg.message(who.id, call.messageId!));
    expect(told(TG.amina).map((message) => message.text.split('\n').slice(0, 3))).toEqual([['🕵️ PSST. New task for you.', 'OPS-21 Prepare the hall · Tue 3 Nov', 'With Bekzod']]);
    expect(told(TG.bek).map((message) => message.text.split('\n').slice(0, 3))).toEqual([['🕵️ PSST. New task for you.', 'OPS-22 Prepare the hall · Tue 3 Nov', 'With Amina']]);
    expect(told(TG.amina)[0]!.html).toContain(`<a href="${url}">OPS-21 Prepare the hall</a>`);
    expect(told(TG.amina)[0]!.buttons).toEqual([{ text: '✅ Done', data: `d:${qid('part0')}` }, { text: 'Open in group', url }]);
  });

  it('offers Open in group only to somebody in that group while the post may show the task, and else the way to their part in the app, with Done beside either', async () => {
    await shared([LINEAR_IDS.amina, LINEAR_IDS.dilnoza], { pages: { origin: 'rais.example.org', shortName: 'app' } });
    h.linear.issues.delete('old1');
    const offered = (who: { id: number }) => {
      const call = h.tg.messagesTo(who.id).at(-1)!;
      return h.tg.message(who.id, call.messageId!).buttons.filter((button) => button.url !== undefined || button.webApp !== undefined).map((button) => [button.text, button.webApp ?? 'group']);
    };
    const inApp = ['Open in Rais App', 'https://rais.example.org/app?target=t_example_OPS-22'];

    await h.app.poll();

    const newTask = (who: { id: number }) => h.tg.message(who.id, h.tg.messagesTo(who.id).at(-1)!.messageId!).buttons.map((button) => button.text);
    expect(newTask(TG.amina)).toEqual(['✅ Done', 'Open in group']);
    expect(newTask(TG.dilnoza)).toEqual(['✅ Done', 'Open in Rais App']);
    expect(offered(TG.dilnoza)).toEqual([inApp]);

    at('2026-11-03T08:00:00.000Z');
    await h.app.reminders.run();

    expect(offered(TG.dilnoza)).toEqual([inApp, ['Open in Linear', 'group']]);
    expect(offered(TG.amina)).toEqual([['Open in Rais App', 'https://rais.example.org/app?target=t_example_OPS-21'], ['Open in Linear', 'group']]);

    // The task is for leadership now, which this group may not show: the post Amina was linked to is emptied.
    h.linear.labels.push({ id: 'lead', name: 'Leadership' });
    mainTask({ labelIds: ['lead'], labels: ['Leadership'] });
    at('2026-11-04T08:00:00.000Z');
    await h.app.reminders.run();

    expect(offered(TG.amina)).toEqual([['Open in Rais App', 'https://rais.example.org/app?target=t_example_OPS-21'], ['Open in Linear', 'group']]);
  });

  it('names somebody who is not in the group without a mention', async () => {
    await shared([LINEAR_IDS.amina, LINEAR_IDS.dilnoza]);

    await h.app.poll();

    expect(post().text).toBe(HEAD('Amina, Dilnoza'));
    expect(post().html).toContain(`<a href="tg://user?id=${TG.amina.id}">Amina</a>, Dilnoza\n`);
  });

  it('is posted at the next poll after Telegram refused it, and never again, also after a restart', async () => {
    await shared();
    // Each person's notice asks for the post, so both are refused.
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', GROUP.chatId);
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', GROUP.chatId);
    await h.app.newTasks.run();
    expect(posts()).toEqual([]);

    await h.app.poll();
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: h.now.value });
    await restarted.app.poll();

    expect(posts()).toHaveLength(1);
    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual([]);
  });

  it('is not posted a second time when the post may have arrived', async () => {
    await shared();
    loseNextAnswer(h, GROUP.chatId, 'reset');

    await h.app.poll();
    await h.app.poll();

    expect(posts()).toHaveLength(1);
  });

  it('ticks each person on the post as their part is done, by the button or in Linear', async () => {
    await shared();
    await h.app.poll();

    part(1, LINEAR_IDS.bek, { state: STATES.done });
    await h.app.poll();
    expect(post().text).toBe(`${HEAD('Amina, ✅ Bekzod')}\n1 of 2 done`);
    expect(post().buttons).toHaveLength(6);

    await press(h, TG.amina, post(), `d:${qid('main')}`);

    expect(h.linear.issues.get('part0')!.state.name).toBe('In Review');
    expect(post().text).toBe(`${HEAD('✅ Amina, ✅ Bekzod')}\n2 of 2 done`);
  });

  it('ticks the person at once who presses Done on their part in private', async () => {
    await shared();
    await h.app.poll();
    const told = h.tg.latestShown(TG.amina.id);

    await h.send(privateCallback(TG.amina, told.buttons[0]!.data!, told.messageId));

    expect(h.linear.issues.get('part0')!.state.name).toBe('In Review');
    expect(h.tg.message(TG.amina.id, told.messageId).text).toBe('✅ OPS-21 Prepare the hall · done by Amina');
    expect(post().text).toBe(`${HEAD('✅ Amina, Bekzod')}\n1 of 2 done`);
  });

  it('counts two presses of Done in the same second', async () => {
    await shared([LINEAR_IDS.amina, LINEAR_IDS.bek, LINEAR_IDS.dilnoza]);
    await h.app.poll();
    const shown = post();

    await Promise.all([press(h, TG.amina, shown, `d:${qid('main')}`), press(h, TG.bek, shown, `d:${qid('main')}`)]);

    expect(post().text).toBe(`${HEAD('✅ Amina, ✅ Bekzod, Dilnoza')}\n2 of 3 done`);
  });

  it('never has an older count written over a newer one by a poll that read Linear before a press', async () => {
    await shared();
    await h.app.poll();
    const shown = post();
    part(1, LINEAR_IDS.bek, { state: STATES.done });
    const read = h.linear.listPartsOf.bind(h.linear);
    const commented = h.linear.addComment.bind(h.linear);
    let readByPoll!: () => void;
    let release!: () => void;
    let moved!: () => void;
    const polled = new Promise<void>((resolve) => (readByPoll = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const written = new Promise<void>((resolve) => (moved = resolve));
    let first = true;
    h.linear.listPartsOf = async (ids) => {
      const parts = await read(ids);
      if (!first) return parts;
      first = false;
      readByPoll();
      await gate;
      return parts;
    };
    h.linear.addComment = async (...args) => {
      const added = await commented(...args);
      moved();
      return added;
    };

    const poll = h.app.poll();
    await polled;
    const pressed = press(h, TG.amina, shown, `d:${qid('main')}`);
    await written;
    // The press has had every chance to edit the post before the poll goes on.
    for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([poll, pressed]);

    expect(post().text).toBe(`${HEAD('✅ Amina, ✅ Bekzod')}\n2 of 2 done`);
  });

  it('never has names written back by a poll that read Linear while a newer read of the task was still on its way', async () => {
    await shared();
    await h.app.poll();
    const read = h.linear.listParts.bind(h.linear);
    const readAll = h.linear.listPartsOf.bind(h.linear);
    let asked!: () => void;
    let release!: () => void;
    let readByPoll!: () => void;
    const onItsWay = new Promise<void>((resolve) => (asked = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const polled = new Promise<void>((resolve) => (readByPoll = resolve));
    let first = true;
    h.linear.listParts = async (id) => {
      if (first) {
        first = false;
        asked();
        await gate;
      }
      return read(id);
    };
    h.linear.listPartsOf = async (ids) => {
      const parts = await readAll(ids);
      readByPoll();
      return parts;
    };

    // A change was told, and the answer to its read is slow.
    const told = h.full.answerDeps.taskChanged!(qid('main'));
    await onItsWay;
    const poll = h.app.poll();
    await polled;
    h.linear.labels.push({ id: 'lead', name: 'Leadership' });
    inLinear('part1', { labelIds: ['lead'], labels: ['Leadership'] });
    release();
    await Promise.all([told, poll]);

    expect(post().text).toBe('↪️ This task has moved.');
  });

  it('answers only the people of the task, and Got it, Tomorrow and Stop act on their own part without touching the post', async () => {
    await shared();
    await h.app.poll();
    const shown = post();
    h.tg.calls.length = 0;

    await press(h, TG.dilnoza, shown, `d:${qid('main')}`);
    await press(h, TG.bek, shown, `g:${qid('main')}`);
    await press(h, TG.bek, shown, `z:${qid('main')}`);
    await press(h, TG.amina, shown, `m:${qid('main')}`);

    expect(h.tg.answers.map((answer) => answer.text)).toEqual(['Only Amina and Bekzod can do this.', 'Noted.', 'You will be reminded tomorrow.', 'Reminders are off for this task.']);
    expect(h.linear.writes).toEqual([]);
    expect(h.tg.callsOf('editMessageText')).toEqual([]);
    expect(h.tg.isDeleted(shown.chatId, shown.messageId)).toBe(false);
    const amina = await personOf(h, TG.amina);
    const bek = await personOf(h, TG.bek);
    expect((await h.store.listSnoozes(bek.id, '2026-10-29')).map((snooze) => snooze.issueId)).toEqual([qid('part1')]);
    expect((await h.store.listMutes(amina.id)).map((mute) => [mute.issueId, mute.reason])).toEqual([[qid('part0'), 'STOPPED']]);
  });

  it('closes itself with the last part, and tells the asker once, in the morning, also after a restart', async () => {
    await shared();
    await h.app.poll();
    // 23:00 Berlin.
    at('2026-10-28T22:00:00.000Z');
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.review });

    await h.app.poll();

    expect(mainState()).toBe('In Review');
    expect(post().text).toBe(`${HEAD('✅ Amina, ✅ Bekzod')}\n2 of 2 done`);
    expect(post().buttons).toEqual([]);
    expect(askerGot()).toEqual([]);

    // 08:00 the next day, after a restart.
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: new Date('2026-10-29T07:00:00.000Z'), started: [ASKER] });
    await restarted.app.poll();
    await restarted.app.poll();

    expect(restarted.tg.textsTo(ASKER.id).map((said) => said.split('\n')[0])).toEqual([`${DONE_LINE}, done by both`]);
    expect(mainMoves()).toBe(1);
  });

  it('tells an asker who is not in its team any more nothing when it is finished', async () => {
    await shared();
    await h.app.poll();
    const teams = h.linear.userTeams.bind(h.linear);
    h.linear.userTeams = async (id) => {
      const found = await teams(id);
      return found === null || id !== LINEAR_IDS.dilnoza ? found : { ...found, teamIds: [TEAMS.design.id] };
    };
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.done });

    await h.app.poll();

    expect([mainState(), askerGot()]).toEqual(['In Review', []]);
  });

  it('counts the people who are still waited for when it tells the asker', async () => {
    await shared([LINEAR_IDS.amina, LINEAR_IDS.bek, LINEAR_IDS.dilnoza]);
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.done });
    part(2, LINEAR_IDS.dilnoza, { state: STATES.done });

    await h.app.poll();

    expect(askerGot().map((said) => said.split('\n')[0])).toEqual([`${DONE_LINE}, done by all three`]);
  });

  it.each([
    ['canceled', { state: STATES.canceled }],
    ['deleted', { trashed: true, archivedAt: '2026-10-28T07:00:00.000Z' }],
  ])('does not wait for a part that is %s', async (_how, change) => {
    await shared();
    await h.app.poll();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    h.linear.setIssue(makeIssue({ id: 'part1', identifier: 'OPS-22', title: 'Prepare the hall', assigneeId: LINEAR_IDS.bek, parentId: 'main', ...change }));

    await h.app.poll();

    expect(mainState()).toBe('In Review');
  });

  it('stays open while an open part is left to nobody, who is not counted among the people', async () => {
    await shared();
    await h.app.poll();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    h.linear.setIssue(makeIssue({ id: 'part1', identifier: 'OPS-22', title: 'Prepare the hall', assigneeId: null, parentId: 'main' }));

    await h.app.poll();

    expect(mainState()).toBe('In Progress');
    expect(post().text).toBe(`${HEAD('✅ Amina')}\n1 of 1 done`);
    expect(post().buttons).toHaveLength(6);
    expect(askerGot()).toEqual([]);
  });

  it('is not closed until two minutes after a part was canceled, twice as long as Undo lasts, and its post has that part again at the undo', async () => {
    await shared();
    await h.app.poll();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    await h.app.poll();
    const app = taskEdits({ answer: h.full.answerDeps, mayCall: () => true }).calls;
    const cancel = () => app.task_change(TG.bek.id, { id: qid('part1'), stateId: qid(STATES.canceled.id) });

    const canceled = (await cancel()) as { body: { undo: string } };
    await h.app.poll();

    expect(mainState()).toBe('In Progress');
    expect(post().text).toBe(`${HEAD('✅ Amina')}\n1 of 1 done`);

    await app.task_undo(TG.bek.id, { undo: canceled.body.undo });

    expect(post().text).toBe(`${HEAD('✅ Amina, Bekzod')}\n1 of 2 done`);

    await cancel();
    // 09:00:00 Berlin was the time of the cancel.
    at('2026-10-28T08:02:00.000Z');
    await h.app.poll();
    expect(mainState()).toBe('In Progress');
    expect(askerGot()).toEqual([]);
    at('2026-10-28T08:02:00.001Z');
    await h.app.poll();

    expect(mainState()).toBe('In Review');
  });

  it('reads 30 tasks at a poll with one read of their main tasks and one of all their parts', async () => {
    await shared();
    for (let n = 1; n < 30; n += 1) {
      h.linear.setIssue(makeIssue({ id: `main${n}`, identifier: `OPS-${100 + n}`, title: 'Prepare the hall' }));
      await h.store.addSharedTask({ issueId: qid(`main${n}`), askerId: ASKER.id, identifier: `OPS-${100 + n}`, title: 'Prepare the hall', url: URL, passed: { title: 'Prepare the hall', dueDate: null, labelIds: [] }, createdAt: h.now.value });
      assign({ id: `a${n}`, identifier: `OPS-${200 + n}`, title: 'Prepare the hall', parentId: `main${n}` });
      assign({ id: `b${n}`, identifier: `OPS-${300 + n}`, title: 'Prepare the hall', parentId: `main${n}` }, LINEAR_IDS.bek);
    }
    await h.app.poll();
    await h.app.poll();
    expect(posts()).toHaveLength(30);
    h.linear.calls.length = 0;

    await h.app.poll();

    const ofTasks = h.linear.calls.map((call) => call.method).filter((method) => ['getIssueOrRemoved', 'listParts', 'listPartsOf', 'listIssuesOrRemoved'].includes(method));
    expect(ofTasks.sort()).toEqual(['listIssuesOrRemoved', 'listPartsOf']);
  });

  it('waits for whoever a part was handed to', async () => {
    await shared();
    await h.app.poll();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.dilnoza);

    await h.app.poll();

    expect(mainState()).toBe('In Progress');
    expect(post().text).toBe(`${HEAD('✅ Amina, Dilnoza')}\n1 of 2 done`);
    expect(h.tg.textsTo(TG.dilnoza.id).map((said) => said.split('\n').slice(0, 4))).toEqual([['🕵️ PSST. New task for you.', 'OPS-22 Prepare the hall', 'Operations · Tue 3 Nov', 'With Amina']]);
    // Whoever had it before is reminded of it no more.
    h.linear.issues.delete('oldb');
    const bekHad = h.tg.textsTo(TG.bek.id).length;
    at('2026-11-03T08:00:00.000Z');
    await h.app.reminders.run();
    expect(h.tg.textsTo(TG.bek.id)).toHaveLength(bekHad);
  });

  it('closes nothing when every part was canceled, ends the task two minutes later and reads it no more', async () => {
    await shared();
    await h.app.poll();
    const canceled = { state: STATES.canceled, canceledAt: '2026-10-28T08:00:00.000Z' };
    part(0, LINEAR_IDS.amina, canceled);
    part(1, LINEAR_IDS.bek, canceled);

    await h.app.poll();
    expect(post().buttons).toHaveLength(6);
    at('2026-10-28T08:02:00.001Z');
    await h.app.poll();

    expect(mainState()).toBe('In Progress');
    expect(askerGot()).toEqual([]);
    expect(post().text).toBe('✅ OPS-20 Prepare the hall · closed in Linear');
    expect(post().buttons).toEqual([]);
    h.linear.calls.length = 0;
    await h.app.poll();
    expect(h.linear.callsOf('listPartsOf')).toEqual([]);
  });

  it('gains the name of a part made later, and is not closed while its card still waits', async () => {
    await shared([LINEAR_IDS.amina]);
    await h.store.createPending({
      id: '55555555-5555-4555-8555-555555555555',
      telegramUserId: ASKER.id,
      chatId: ASKER.id,
      kind: 'linear_batch',
      payload: { main: { made: { id: qid('main') } } },
      createdAt: h.now.value,
      expiresAt: new Date(h.now.value.getTime() + 60 * 60 * 1000),
    });
    await h.app.poll();
    expect(post().text).toBe(HEAD('Amina'));
    part(0, LINEAR_IDS.amina, { state: STATES.done });

    await h.app.poll();

    expect(mainState()).toBe('In Progress');
    expect(askerGot()).toEqual([]);
    expect(post().buttons).toHaveLength(6);

    // "Try again" made the missing part, and the card is over.
    part(1, LINEAR_IDS.bek);
    await h.store.cancelPending('55555555-5555-4555-8555-555555555555', h.now.value);
    await h.app.poll();

    expect(post().text).toBe(`${HEAD('✅ Amina, Bekzod')}\n1 of 2 done`);
    expect(mainState()).toBe('In Progress');
  });

  it('is forgotten by the daily purge 180 days after its main task was closed', async () => {
    await shared();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.done });
    await h.app.poll();

    at('2027-04-26T08:00:00.000Z');
    await h.full.memory.purge();
    expect(await h.store.getSharedTask(qid('main'))).not.toBeNull();
    at('2027-04-27T08:00:00.000Z');
    await h.full.memory.purge();

    expect(await h.store.getSharedTask(qid('main'))).toBeNull();
  });

  it('tells the asker at the next poll when Telegram refused the line', async () => {
    await shared();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.done });
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', ASKER.id);

    await h.app.poll();
    expect(askerGot()).toEqual([]);
    await h.app.poll();
    await h.app.poll();

    expect(askerGot().map((said) => said.split('\n')[0])).toEqual([`${DONE_LINE}, done by both`]);
  });

  /** 09:00 Berlin on the due date of the parts, and on the day after. */
  const DUE = '2026-11-03T08:00:00.000Z';
  const LATE = '2026-11-04T08:00:00.000Z';
  const REMINDER = (names: string) => `🕵️ Psst. Due today\n${names}\nOPS-20 Prepare the hall\nTeam: Operations · Due: 3 Nov`;
  const OVERDUE = (names: string) => `🕵️ Psst. Was this one finished?\n${names}\nOPS-20 Prepare the hall\nTeam: Operations · Due: 3 Nov`;
  const mentionOfTg = (who: { id: number }, name: string) => `<a href="tg://user?id=${who.id}">${name}</a>`;
  const latestPost = (): ShownMessage => h.tg.message(GROUP.chatId, posts().at(-1)!.messageId!);
  const lastTo = (who: { id: number }): string[] => h.tg.textsTo(who.id).at(-1)!.split('\n');
  const lastHtmlTo = (who: { id: number }): string => String(h.tg.messagesTo(who.id).at(-1)!.payload.text);
  /** As `shared`, with the parts as the only tasks that are due on their day. */
  async function alone(): Promise<void> {
    await shared();
    h.linear.issues.delete('old1');
  }

  it('gets one silent reminder post for all who are due, in place of the post before, and each private reminder links it and names the others', async () => {
    await alone();
    await h.app.poll();
    const before = post();
    at(DUE);

    const summary = await h.app.reminders.run();
    await h.app.reminders.run();
    await h.app.poll();

    expect(summary).toMatchObject({ posted: 1, sent: 2, failures: 0 });
    expect(posts()).toHaveLength(2);
    expect(posts()[1]!.payload.disable_notification).toBe(true);
    expect(latestPost().text).toBe(REMINDER('Amina, Bekzod'));
    expect(latestPost().html).toContain(`${mentionOfTg(TG.amina, 'Amina')}, ${mentionOfTg(TG.bek, 'Bekzod')}`);
    expect(latestPost().buttons.map((button) => button.text)).toEqual(['✅ Done', '👍 Got it', '💤 Tomorrow', '🔕 Stop for this task', 'Open in Rais App', 'Open in Linear']);
    expect(h.tg.isDeleted(GROUP.chatId, before.messageId)).toBe(true);
    const url = `https://t.me/c/1000000300/${latestPost().messageId}`;
    for (const [who, own, other] of [[TG.amina, 'OPS-21', 'Bekzod'], [TG.bek, 'OPS-22', 'Amina']] as const) {
      expect(lastTo(who).slice(0, 5)).toEqual(['🕵️ PSST. Due today.', `${own} Prepare the hall`, 'Operations · Tue 3 Nov', `With ${other}`, 'Open in group']);
      expect(lastHtmlTo(who)).toContain(`<a href="${url}">Open in group</a>`);
    }
  });

  it('is told, reminded and listed with the names of the others only to a member of its team', async () => {
    await shared();
    assign({ id: 'oldb', identifier: 'OPS-3', title: 'Bek has this already', dueDate: '2026-11-03' }, LINEAR_IDS.bek);
    const teams = h.linear.userTeams.bind(h.linear);
    h.linear.userTeams = async (id) => {
      const found = await teams(id);
      return found !== null && id === LINEAR_IDS.bek ? { ...found, teamIds: [TEAMS.design.id] } : found;
    };
    const names = (who: { id: number }): string[] => h.tg.message(who.id, h.tg.messagesTo(who.id).at(-1)!.messageId!).text.split('\n').filter((line) => line.startsWith('With '));
    const tap = async (who: typeof TG.amina, label: string): Promise<string[]> => {
      const message = h.tg.message(who.id, h.tg.messagesTo(who.id).at(-1)!.messageId!);
      await press(h, who, message, message.buttons.find((button) => button.text === label)!.data!);
      return names(who);
    };
    await h.app.poll();
    const told = [names(TG.amina), names(TG.bek)];
    at(DUE);
    await h.app.reminders.run();
    const seen = async (who: typeof TG.amina) => [names(who), [...(await tap(who, 'Go through them')), ...(await tap(who, 'Next'))], await tap(who, 'Back to the list')];

    expect(told).toEqual([['With Bekzod'], []]);
    expect([await seen(TG.amina), await seen(TG.bek)]).toEqual([[['With Bekzod'], ['With Bekzod'], ['With Bekzod']], [[], [], []]]);
    expect(posts().map((call) => h.tg.message(GROUP.chatId, call.messageId!).text)).toContain(REMINDER('Amina, Bekzod'));
  });

  it('gets one reminder post a day whatever its parts are owed, showing the most pressing and mentioning all of them', async () => {
    await alone();
    // Bek's part alone is moved, so on 4 November one is overdue and the other due.
    inLinear('part1', { dueDate: '2026-11-04' });
    at(LATE);

    await h.app.reminders.run();

    expect(posts().map((call) => h.tg.message(GROUP.chatId, call.messageId!).text)).toEqual([`${OVERDUE('Amina, Bekzod')}\n\nIf not, maybe move the deadline in Linear.`]);
    expect(latestPost().html).toContain(`${mentionOfTg(TG.amina, 'Amina')}, ${mentionOfTg(TG.bek, 'Bekzod')}`);
  });

  it('reminds nobody in private of a part closed after the run read the tasks', async () => {
    await alone();
    at(DUE);
    const scan = h.linear.listIssues.bind(h.linear);
    h.linear.listIssues = async (query) => {
      const found = await scan(query);
      inLinear('part1', { state: STATES.done });
      return found;
    };

    await h.app.reminders.run();

    expect(h.tg.textsTo(TG.bek.id)).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(1);
  });

  it('gets no second reminder post when the run stops between two people and starts again', async () => {
    await alone();
    at(DUE);
    const find = h.store.findPersonByEmail.bind(h.store);
    // The run gets no further than the first person.
    h.store.findPersonByEmail = (email) => (email.startsWith('bekzod') ? Promise.reject(new Error('stopped')) : find(email));
    await h.app.reminders.run();
    h.store.findPersonByEmail = find;
    expect(posts()).toHaveLength(1);
    expect(h.tg.textsTo(TG.bek.id)).toEqual([]);

    const restarted = await createHarness({ store: h.store, linear: h.linear, now: h.now.value, started: [TG.amina, TG.bek] });
    await restarted.app.reminders.run();

    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual([]);
    expect(String(restarted.tg.messagesTo(TG.bek.id).at(-1)!.payload.text)).toContain(`https://t.me/c/1000000300/${posts()[0]!.messageId}`);
  });

  it.each([
    ['one refused send', 1, 1],
    ['a refused send for each of them', 2, 0],
  ])('gets its one reminder post after %s', async (_what, refusals, inFirstRun) => {
    await alone();
    at(DUE);
    for (let refused = 0; refused < refusals; refused += 1) h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', GROUP.chatId);

    await h.app.reminders.run();
    expect(posts()).toHaveLength(inFirstRun);
    await h.app.reminders.run();
    await h.app.reminders.run();

    expect(posts().map((call) => h.tg.message(GROUP.chatId, call.messageId!).text)).toEqual([REMINDER('Amina, Bekzod')]);
  });

  it('ticks the presser on the reminder post, reminds nobody who is done, and replaces that post the next day', async () => {
    await alone();
    at(DUE);
    await h.app.reminders.run();
    const due = latestPost();

    await press(h, TG.amina, due, `d:${qid('main')}`);
    expect(latestPost().text).toBe(`${REMINDER('✅ Amina, Bekzod')}\n1 of 2 done`);
    const aminaHad = h.tg.textsTo(TG.amina.id).length;
    at(LATE);
    await h.app.reminders.run();

    expect(h.tg.textsTo(TG.amina.id)).toHaveLength(aminaHad);
    expect(h.tg.isDeleted(GROUP.chatId, due.messageId)).toBe(true);
    expect(latestPost().text).toBe(`${OVERDUE('✅ Amina, Bekzod')}\n1 of 2 done\n\nIf not, maybe move the deadline in Linear.`);
    expect(latestPost().html).toContain(`✅ Amina, ${mentionOfTg(TG.bek, 'Bekzod')}`);

    await press(h, TG.bek, latestPost(), `d:${qid('main')}`);

    expect(latestPost().text).toContain('✅ Amina, ✅ Bekzod');
    expect(latestPost().buttons).toEqual([]);
    expect(mainState()).toBe('In Review');
  });

  it('takes Done under a reminder post whose send had no answer', async () => {
    await alone();
    await h.app.poll();
    at(DUE);
    loseNextAnswer(h, GROUP.chatId, 'reset');
    await h.app.reminders.run();
    expect(posts()).toHaveLength(2);

    await press(h, TG.bek, latestPost(), `d:${qid('main')}`);

    expect(h.linear.issues.get('part1')!.state.name).toBe('In Review');
  });

  it('names somebody who paused on the reminder post without a mention', async () => {
    await alone();
    at(DUE);
    const bek = await personOf(h, TG.bek);
    await h.store.setPause(bek.id, new Date('2026-11-10T08:00:00.000Z'));

    await h.app.reminders.run();

    expect(latestPost().text).toBe(REMINDER('Amina, Bekzod'));
    expect(latestPost().html).toContain(`${mentionOfTg(TG.amina, 'Amina')}, Bekzod\n`);
  });

  it('reminds a part put off with Tomorrow in private only', async () => {
    await alone();
    await h.app.poll();
    await press(h, TG.amina, post(), `z:${qid('main')}`);
    // Not due on this day: nothing for the group.
    at('2026-10-29T08:00:00.000Z');
    await h.app.reminders.run();
    expect(posts()).toHaveLength(1);
    expect(lastTo(TG.amina)[0]).toContain('Back from yesterday.');

    at(DUE);
    await h.app.reminders.run();
    await press(h, TG.amina, latestPost(), `z:${qid('main')}`);
    at(LATE);
    await h.app.reminders.run();

    // Her own reminder ran first and dropped the snooze; the post made for Bek still does not call her.
    expect(lastTo(TG.amina)[0]).toContain('Is this one finished?');
    expect(latestPost().html).toContain(`Amina, ${mentionOfTg(TG.bek, 'Bekzod')}`);
    expect(latestPost().html).not.toContain(mentionOfTg(TG.amina, 'Amina'));
  });

  it('is one line of the board with those whose part is open, and one line in review once every part is', async () => {
    await shared();
    const board = async (): Promise<string> => {
      await h.app.boards.refreshAll();
      return h.tg.message(GROUP.chatId, (await h.store.getBoard('ops'))!.messageId).html;
    };
    /** The heading a line of the task stands under, and the line. */
    const listed = (html: string): [string, string][] => {
      const lines = html.split('\n');
      return lines.flatMap((line, at): [string, string][] => (line.includes('Prepare the hall') ? [[lines.slice(0, at).findLast((each) => /^\S+ <b>/.test(each))!.replace(/<[^>]+>/g, ''), line]] : []));
    };
    const line = (names: string) => `<b>3 Nov</b> · <a href="${URL}">Prepare the hall</a> · ${names}`;

    part(0, LINEAR_IDS.amina, { state: STATES.todo });
    part(1, LINEAR_IDS.bek, { state: STATES.todo });
    expect(listed(await board())).toEqual([['📝 To do', line('Amina, Bekzod')]]);

    part(1, LINEAR_IDS.bek, { state: STATES.progress });
    expect(listed(await board())).toEqual([['🛠 In progress', line('Amina, Bekzod')]]);

    part(0, LINEAR_IDS.amina, { state: STATES.review });
    expect(listed(await board())).toEqual([['🛠 In progress', line('Bekzod')]]);

    part(1, LINEAR_IDS.bek, { state: STATES.review });
    expect(listed(await board())).toEqual([['👀 In review', line('Amina, Bekzod')]]);
  });

  it('is listed by each person\'s own part, and by the main task only when no part is left', async () => {
    await shared();
    const main = (assigneeId: string | null) => h.linear.setIssue(makeIssue({ id: 'main', identifier: 'OPS-20', title: 'Prepare the hall', dueDate: '2026-11-03', url: URL, assigneeId }));
    // Taken by hand, so that the board and /tasks would list it beside the parts.
    main(LINEAR_IDS.amina);
    await h.app.boards.refreshAll();
    const board = h.tg.callsOf('editMessageText').map((call) => String(call.payload.text)).findLast((said) => said.includes('OPERATIONS'))!;
    expect(board.split('\n').filter((line) => line.includes('Prepare the hall')).map((line) => line.split(' · ').at(-1))).toEqual(['Amina, Bekzod']);
    await h.send(privateText(TG.amina, '/tasks'));
    expect(h.tg.lastTextTo(TG.amina.id)).toContain('OPS-21');
    expect(h.tg.lastTextTo(TG.amina.id)).not.toContain('OPS-20');

    main(null);
    const cancelAll = () => {
      part(0, LINEAR_IDS.amina, { state: STATES.canceled });
      part(1, LINEAR_IDS.bek, { state: STATES.canceled });
      return tool('list_issues', { assignee: 'unassigned' });
    };
    h.model.script(tool('list_issues', { assignee: 'unassigned' }), tool('list_issues', { assignee: 'Bekzod Nurov' }), cancelAll, text('Here.'));
    await h.send(privateText(TG.amina, 'What is open?'));

    const listed = (request: number): [string, string | undefined][] =>
      (JSON.parse(h.model.toolResults(request)[0]!.content as string) as { issues: { identifier: string; main_task?: string }[] }).issues.map((issue) => [issue.identifier, issue.main_task]);
    // Nobody's while a part is open; a part names its main task; nobody's again once no part is left.
    expect(listed(1)).toEqual([]);
    expect(listed(2)).toEqual([['OPS-22', 'OPS-20'], ['OPS-3', undefined]]);
    expect(listed(3)).toEqual([['OPS-20', undefined]]);
  });

  it('is found by the words of its main task, which a search by the words of the title leaves to the parts', async () => {
    await shared();
    h.linear.setIssue({ ...h.linear.issues.get('main')!, description: 'Bring 40 chairs.' });
    h.model.script(tool('list_issues', { query: 'chairs' }), tool('list_issues', { query: 'hall' }), text('Here.'));

    await h.send(privateText(TG.amina, 'Which task is about chairs?'));

    const listed = (request: number): string[] => (JSON.parse(h.model.toolResults(request)[0]!.content as string) as { issues: { identifier: string }[] }).issues.map((issue) => issue.identifier);
    expect(listed(1)).toEqual(['OPS-20']);
    expect(listed(2)).toEqual(['OPS-21', 'OPS-22']);

    // Both are done and Rais closes the main task, which is then no open task whatever words are searched.
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.done });
    await h.app.poll();
    // The first reply goes to the running summary of the chat, which the question has made first.
    h.model.script(text('Summary.'), tool('list_issues', { query: 'chairs' }), tool('list_issues', { query: 'chairs', state: 'all' }), text('Here.'));
    await h.send(privateText(TG.amina, 'And now?'));

    expect(mainState()).toBe('In Review');
    expect(listed(h.model.requests.length - 2)).toEqual([]);
    expect(listed(h.model.requests.length - 1)).toEqual(['OPS-20']);
  });

  /** The main task as Linear holds it now. */
  function mainTask(change: Partial<LinearIssue> = {}): void {
    h.linear.setIssue({ ...makeIssue({ id: 'main', identifier: 'OPS-20', title: 'Prepare the hall', dueDate: '2026-11-03', url: URL }), ...change });
  }

  /** Changes what one issue holds, as somebody does in Linear. */
  const inLinear = (id: string, change: Partial<LinearIssue>): void => h.linear.setIssue({ ...h.linear.issues.get(id)!, ...change });

  const partsNow = (count: number): LinearIssue[] => Array.from({ length: count }, (_, index) => h.linear.issues.get(`part${index}`)!);

  /** Linear takes no change of this issue until the returned function is called. */
  function refuseChanges(refused: string): () => void {
    const update = h.linear.updateIssue.bind(h.linear);
    h.linear.updateIssue = (id, change, authorize) => (id === refused ? Promise.reject(new LinearError('Linear could not be reached', 'NETWORK')) : update(id, change, authorize));
    return () => void (h.linear.updateIssue = update);
  }

  /** The lines about the task on the Operations board as it was last written. */
  const boardLines = (): string[] => {
    const board = h.tg.callsOf('editMessageText').map((call) => String(call.payload.text)).findLast((said) => said.includes('OPERATIONS'))!;
    return board.split('\n').filter((line) => line.includes('Prepare the hall'));
  };

  it('gives a leadership label to the parts before anything is said about them, and shows no part that lacks it', async () => {
    await shared();
    await h.app.poll();
    // In review: done for the count of the post, and still on the board.
    part(0, LINEAR_IDS.amina, { state: STATES.review });
    await h.app.poll();
    const before = post().text;
    expect(boardLines()).toHaveLength(1);
    h.linear.labels.push({ id: 'lead', name: 'Leadership' });
    mainTask({ labelIds: ['lead'], labels: ['Leadership'] });
    const allow = refuseChanges('part1');

    await h.app.poll();

    // The post is emptied although a part could not be labelled.
    expect(before).toContain('Prepare the hall');
    expect(post().text).toBe('↪️ This task has moved.');
    expect(post().buttons).toEqual([]);
    expect(boardLines()).toEqual([]);
    await press(h, TG.dilnoza, post(), `d:${qid('main')}`);
    expect(h.tg.answers.at(-1)!.text).toBe('Only the assignee can do this.');
    allow();

    await h.app.poll();

    expect(partsNow(2).map((each) => each.labels)).toEqual([['Leadership'], ['Leadership']]);
    expect(boardLines()).toEqual([]);
    // A part whose label was taken off by hand stays off the boards while the main task has it.
    inLinear('part1', { labelIds: [], labels: [] });
    await h.app.poll();
    expect(boardLines()).toEqual([]);
  });

  it('passes a new title, day and label to the parts that still had the old ones, finishing after a restart and changing none twice', async () => {
    await shared([LINEAR_IDS.amina, LINEAR_IDS.bek, LINEAR_IDS.dilnoza]);
    await h.app.poll();
    const group = { id: 'place', name: 'Place', single: true as const };
    h.linear.labels.push({ id: 'yard', name: 'Yard', group }, { id: 'hall', name: 'Hall', group });
    // Renamed and labelled alone: it keeps both, and still gets the day.
    inLinear('part0', { title: 'Prepare the chairs', labelIds: ['yard'], labels: ['Yard'] });
    for (const id of ['part1', 'part2']) inLinear(id, { labelIds: [] });
    mainTask({ title: 'Prepare the big hall', dueDate: '2026-11-05', labelIds: ['hall'], labels: ['Hall'] });
    const allow = refuseChanges('part2');

    await h.app.poll();
    allow();
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: h.now.value });
    await restarted.app.poll();
    await restarted.app.poll();

    expect(partsNow(3).map(({ title, dueDate, labels }) => [title, dueDate, labels])).toEqual([
      ['Prepare the chairs', '2026-11-05', ['Yard']],
      ['Prepare the big hall', '2026-11-05', ['Hall']],
      ['Prepare the big hall', '2026-11-05', ['Hall']],
    ]);
    expect(h.linear.writes.filter((write) => write.kind === 'fields').map((write) => write.issueId)).toEqual(['part0', 'part1', 'part2']);
    expect(String(restarted.tg.callsOf('editMessageText').map((call) => call.payload.text).filter((said) => String(said).includes('OPS-20')).at(-1))).toContain('Prepare the big hall</a>\nTeam: Operations\nDue: Thu 5 Nov');
  });

  it('cancels the open parts of a canceled main task, says so on the post without buttons, and pings nobody', async () => {
    await shared();
    await h.app.poll();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    await h.app.poll();
    const sent = h.tg.callsOf('sendMessage').length;
    mainTask({ state: STATES.canceled });

    await h.app.poll();
    await h.app.poll();

    expect(partsNow(2).map((each) => each.state.name)).toEqual(['Done', 'Canceled']);
    expect(post().text).toBe('✅ OPS-20 Prepare the hall · closed in Linear');
    expect(post().buttons).toEqual([]);
    expect(h.tg.callsOf('sendMessage')).toHaveLength(sent);
    expect(askerGot()).toEqual([]);
  });

  it('goes on reminding the open parts of a main task set to done by hand, and tells the asker with the last one', async () => {
    await alone();
    await h.app.poll();
    mainTask({ state: STATES.done });
    at(DUE);

    await h.app.reminders.run();
    await h.app.poll();

    expect(latestPost().text).toBe(REMINDER('Amina, Bekzod'));
    expect(latestPost().buttons).toHaveLength(6);
    expect(partsNow(2).map((each) => each.state.name)).toEqual(['In Progress', 'In Progress']);
    expect(askerGot()).toEqual([]);
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    part(1, LINEAR_IDS.bek, { state: STATES.done });

    await h.app.poll();

    expect(askerGot().map((said) => said.split('\n')[0])).toEqual([`${DONE_LINE}, done by both`]);
  });

  it('says on the post that a deleted main task is closed, reminds nobody, and has the post back once it is restored', async () => {
    await alone();
    await h.app.poll();
    // Linear takes the parts to the trash with their main task, and brings them back with it.
    const trash = { trashed: true, archivedAt: '2026-10-28T08:00:00.000Z' };
    mainTask(trash);
    for (const id of ['part0', 'part1']) inLinear(id, trash);

    await h.app.poll();

    expect(post().text).toBe('✅ OPS-20 Prepare the hall · closed in Linear');
    expect(post().buttons).toEqual([]);
    at(DUE);
    expect(await h.app.reminders.run()).toMatchObject({ sent: 0, posted: 0 });
    mainTask();
    for (const id of ['part0', 'part1']) inLinear(id, { trashed: false, archivedAt: null });

    await h.app.poll();

    expect(post().text).toBe(HEAD('Amina, Bekzod'));
    expect(post().buttons).toHaveLength(6);
  });

  it('loses the name of a deleted part, keeps the main task open while it can come back, and closes it after two minutes', async () => {
    await shared();
    await h.app.poll();
    part(0, LINEAR_IDS.amina, { state: STATES.done });
    // 09:00 Berlin, the time of the tests.
    inLinear('part1', { trashed: true, archivedAt: '2026-10-28T08:00:00.000Z' });

    await h.app.poll();

    expect(post().text).toBe(`${HEAD('✅ Amina')}\n1 of 1 done`);
    at('2026-10-28T08:02:00.000Z');
    await h.app.poll();
    expect(mainState()).toBe('In Progress');
    inLinear('part1', { trashed: false, archivedAt: null });
    await h.app.poll();
    expect(post().text).toBe(`${HEAD('✅ Amina, Bekzod')}\n1 of 2 done`);

    inLinear('part1', { trashed: true, archivedAt: '2026-10-28T08:00:00.000Z' });
    at('2026-10-28T08:02:00.001Z');
    await h.app.poll();

    expect(mainState()).toBe('In Review');
  });

  it('says on a card for the main task that it goes to all open parts, passes it on at the press, and names in the chat who is done', async () => {
    await shared();
    await h.app.poll();
    part(1, LINEAR_IDS.bek, { state: STATES.done });
    h.model.script(tool('update_issue', { identifier: 'OPS-20', title: 'Prepare the big hall' }), text('Card is waiting.'));
    await h.send(privateText(TG.amina, 'Rename OPS-20.'));
    const card = h.tg.cardsIn(TG.amina.id).at(-1)!;

    expect(card.text).toContain('Rename to Prepare the big hall\nGoes to all open parts');
    await press(h, TG.amina, card, card.buttons.find((button) => button.text === '✅ Do it')!.data!);

    expect(partsNow(2).map((each) => each.title)).toEqual(['Prepare the big hall', 'Prepare the hall']);
    // The first reply goes to the running summary of the chat, which the question has made first.
    h.model.script(text('Summary.'), tool('get_issue', { identifier: 'OPS-20' }), text('Here.'));
    await h.send(privateText(TG.amina, 'How far is OPS-20?'));
    expect(JSON.parse(h.model.toolResults(h.model.requests.length - 1)[0]!.content as string)).toMatchObject({
      identifier: 'OPS-20',
      people: [{ name: 'Amina', done: false }, { name: 'Bekzod', done: true }],
    });
  });

  it('leaves a parent and its parts that were made by hand as they were', async () => {
    h = await createHarness();
    await seeded();
    h.linear.setIssue(makeIssue({ id: 'main', identifier: 'OPS-20', title: 'Prepare the hall' }));
    assign({ id: 'part0', identifier: 'OPS-21', title: 'Chairs', parentId: 'main' });
    assign({ id: 'part1', identifier: 'OPS-22', title: 'Sound', parentId: 'main' }, LINEAR_IDS.bek);

    await h.app.poll();

    expect(ops().map((said) => said.split('\n')[2])).toEqual(['OPS-21 Chairs', 'OPS-22 Sound']);
  });
});
