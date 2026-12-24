import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  DEPARTMENTS_CONFIG,
  GROUP,
  LINEAR_IDS,
  loseNextAnswer,
  makeIssue,
  personOf,
  press,
  qid,
  STATES,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
  type HarnessOptions,
} from '../../helpers/reminderHarness';
import { user, type ApiCall, type ShownMessage } from '../../helpers/telegram';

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

describe('a new assignment', () => {
  it('is posted in the department topic with the mention, the task, its team, its due date, the task buttons, Open in Linear and Open Rais, silently', async () => {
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
      { text: 'Open in Linear', url: 'https://linear.app/example/issue/OPS-9' },
      { text: 'Open Rais', url: 'https://t.me/raisbobo_test_bot' },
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
