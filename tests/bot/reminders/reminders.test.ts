import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { postKey, RETRY_DELAY_MS, runKey } from '../../../src/reminders/reminders';
import {
  createHarness,
  DEPARTMENTS_CONFIG,
  GROUP,
  LINEAR_IDS,
  jobStatus,
  makeIssue,
  personOf,
  qid,
  registerOwnWord,
  NINE_BERLIN,
  STATES,
  suspended,
  TEAMS,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';

// Wednesday 28 October 2026, 09:00 in Berlin.
const DUE_IN_3 = '2026-10-31';
const DUE_TODAY = '2026-10-28';
const DUE_YESTERDAY = '2026-10-27';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function assign(spec: Parameters<typeof makeIssue>[0]): void {
  h.linear.setIssue(makeIssue({ assigneeId: LINEAR_IDS.amina, ...spec }));
}

/** What was posted in the Operations topic, where Amina and Bek work. */
function texts(): string[] {
  return h.tg.textsIn(GROUP.chatId, GROUP.opsTopic);
}

/** The posts that mention one person (by name, once linked). */
function textsFor(name: string): string[] {
  return texts().filter((t) => t.split('\n')[1] === name);
}

/** The labels of an inline keyboard, row by row. */
function rows(markup: unknown): string[][] {
  return (markup as { inline_keyboard: { text: string }[][] }).inline_keyboard.map((row) => row.map((b) => b.text));
}

function advanceDays(days: number): void {
  h.now.value = new Date(h.now.value.getTime() + days * 24 * 60 * 60 * 1000);
}

describe('which day sends which reminder', () => {
  it('sends one message for each of the three kinds, with its line and its due date', async () => {
    assign({ id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: DUE_IN_3 });
    assign({ id: 'i2', identifier: 'OPS-2', title: 'Pay the invoice', dueDate: DUE_TODAY });
    assign({ id: 'i3', identifier: 'OPS-3', title: 'Send the report', dueDate: DUE_YESTERDAY });

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ date: '2026-10-28', people: 1, posted: 3, duplicates: 0, failures: 0 });
    const byId = (id: string) => texts().find((t) => t.includes(id))!;
    expect(byId('OPS-1')).toBe('🕵️ Psst. Due in 3 days\nAmina\nOPS-1 Book the hall\nTeam: Operations · Due: 31 Oct');
    expect(byId('OPS-2')).toBe('🕵️ Psst. Due today\nAmina\nOPS-2 Pay the invoice\nTeam: Operations · Due: 28 Oct');
    expect(byId('OPS-3')).toBe('🕵️ Psst. Was this one finished?\nAmina\nOPS-3 Send the report\nTeam: Operations · Due: 27 Oct\n\nIf not, maybe move the deadline in Linear.');
  });

  it.each([
    ['4 days ahead', '2026-11-01'],
    ['2 days ahead', '2026-10-30'],
    ['tomorrow', '2026-10-29'],
    ['2 days ago', '2026-10-26'],
    ['3 days ago', '2026-10-25'],
    ['5 days ago', '2026-10-23'],
    ['next month', '2026-11-28'],
  ])('sends nothing for a task due %s', async (_label, dueDate) => {
    assign({ id: 'i1', dueDate });
    expect(await h.app.reminders.run()).toMatchObject({ posted: 0 });
    expect(texts()).toEqual([]);
  });

  it('uses the Berlin date, also late in the evening when UTC is a day behind', async () => {
    assign({ id: 'i1', dueDate: '2026-10-29' });
    // 22:30 UTC on 28 October is 23:30 in Berlin: still the 28th, so a task due the 29th is not yet due.
    h.now.value = new Date('2026-10-28T22:30:00Z');
    expect(await h.app.reminders.run()).toMatchObject({ date: '2026-10-28', posted: 0 });
    // 23:30 UTC is 00:30 on the 29th in Berlin: due today.
    h.now.value = new Date('2026-10-28T23:30:00Z');
    expect(await h.app.reminders.run()).toMatchObject({ date: '2026-10-29', posted: 1 });
    expect(texts()[0]).toContain('Due today');
  });

  it('asks about an open overdue task the day after and then every third day, once per day', async () => {
    assign({ id: 'i1', identifier: 'OPS-1', dueDate: DUE_TODAY });
    const sent: number[] = [];
    for (let day = 0; day <= 8; day += 1) {
      const first = await h.app.reminders.run();
      const second = await h.app.reminders.run();
      expect(second.posted).toBe(0);
      if (first.posted === 1) sent.push(day);
      advanceDays(1);
    }
    expect(sent).toEqual([0, 1, 4, 7]);
  });

  it('follows a due date at the end of a month', async () => {
    assign({ id: 'i1', identifier: 'OPS-1', dueDate: '2026-11-02' });
    h.now.value = new Date('2026-10-30T08:00:00Z');
    expect(await h.app.reminders.run()).toMatchObject({ posted: 1 });
    expect(texts()[0]).toContain('Due in 3 days');
    expect(texts()[0]).toContain('Due: 2 Nov');
  });
});

describe('which tasks are reminded', () => {
  it('skips completed, canceled and done-state tasks, tasks without a due date, and tasks of other people', async () => {
    assign({ id: 'ok', identifier: 'OPS-1', dueDate: DUE_TODAY });
    assign({ id: 'completed', identifier: 'OPS-2', dueDate: DUE_TODAY, state: STATES.done });
    assign({ id: 'canceled', identifier: 'OPS-3', dueDate: DUE_TODAY, state: STATES.canceled });
    assign({ id: 'review', identifier: 'OPS-4', dueDate: DUE_TODAY, state: STATES.review });
    assign({ id: 'nodue', identifier: 'OPS-5', dueDate: null });
    h.linear.setIssue(makeIssue({ id: 'other', identifier: 'OPS-6', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.bek }));
    h.linear.setIssue(makeIssue({ id: 'unassigned', identifier: 'OPS-7', dueDate: DUE_TODAY, assigneeId: null }));

    await h.app.reminders.run();

    // Amina is reminded of her one eligible task; Bek, who is also in people.json, of his own.
    expect(textsFor('Amina')).toHaveLength(1);
    expect(textsFor('Amina')[0]).toContain('OPS-1');
    expect(textsFor('Bekzod')).toHaveLength(1);
    expect(textsFor('Bekzod')[0]).toContain('OPS-6');
    expect(texts()).toHaveLength(2);
  });

  it('skips a task deleted in Linear, which Linear still lists with its old state and assignee', async () => {
    assign({ id: 'trashed', identifier: 'OPS-2', dueDate: DUE_TODAY, trashed: true, archivedAt: '2026-10-28T07:00:00.000Z' });
    assign({ id: 'archived', identifier: 'OPS-3', dueDate: DUE_TODAY, archivedAt: '2026-10-20T07:00:00.000Z' });
    assign({ id: 'ok', identifier: 'OPS-1', dueDate: DUE_TODAY });

    await h.app.reminders.run();

    expect(textsFor('Amina')).toHaveLength(1);
    expect(textsFor('Amina')[0]).toContain('OPS-1');
  });

  it('matches the done state by name ignoring case, and uses the configured name', async () => {
    const custom = await createHarness({ doneStateName: 'ready for qa' });
    custom.tg.reset();
    custom.linear.teamStates.set(TEAMS.ops.id, [STATES.progress, { id: 'st-qa', name: 'Ready for QA', type: 'started', position: 3 }]);
    custom.linear.setIssue(makeIssue({ id: 'qa', identifier: 'OPS-1', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.amina, state: { id: 'st-qa', name: 'Ready for QA', type: 'started', position: 3 } }));
    custom.linear.setIssue(makeIssue({ id: 'review', identifier: 'OPS-2', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.amina, state: STATES.review }));

    await custom.app.reminders.run();

    // With "ready for qa" configured, In Review is an ordinary open state.
    expect(custom.tg.textsIn(GROUP.chatId, GROUP.opsTopic).map((t) => t.match(/OPS-\d/)![0])).toEqual(['OPS-2']);
  });

  it('skips a task whose reminders were switched off for that person', async () => {
    assign({ id: 'muted', identifier: 'OPS-1', dueDate: DUE_TODAY });
    assign({ id: 'live', identifier: 'OPS-2', dueDate: DUE_TODAY });
    const person = (await personOf(h, TG.amina));
    await h.store.muteIssue(person.id, qid('muted'), 'STOPPED');

    await h.app.reminders.run();

    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('OPS-2');
  });

  it('reminds every person of people.json, mentioning them by Telegram id with their first name', async () => {
    h.linear.setIssue(makeIssue({ id: 'b1', identifier: 'OPS-9', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.bek }));
    await h.app.reminders.run();
    expect(texts()).toEqual(['🕵️ Psst. Due today\nBekzod\nOPS-9 Task b1\nTeam: Operations · Due: 28 Oct']);
    const html = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic).html;
    expect(html.split('\n')[1]).toBe(`<a href="tg://user?id=${TG.bek.id}">Bekzod</a>`);
    // The stored state of the person holds an email and markers, never a Telegram id or a Linear user id.
    expect(await h.store.findPersonByEmail('bekzod@example.org')).toMatchObject({ email: 'bekzod@example.org', pausedUntil: null });
  });

  it('reads the due tasks of everybody at once, up to three days ahead, and nobody\'s list by itself', async () => {
    await h.app.reminders.run();
    expect(h.linear.callsOf('listDueIssues')).toEqual([[DUE_IN_3]]);
    expect(h.linear.callsOf('listAssignedOpenIssues')).toEqual([]);
  });

  it('skips a person whose email Linear does not know, without failing the run', async () => {
    h.linear.users.splice(h.linear.users.findIndex((u) => u.id === LINEAR_IDS.dilnoza), 1);
    assign({ id: 'i1', dueDate: DUE_TODAY });
    expect(await h.app.reminders.run()).toMatchObject({ people: 1, posted: 1, failures: 0 });
  });

  it('stops reminding someone whose entry is removed from people.json', async () => {
    const removed = await createHarness({
      store: h.store,
      linear: h.linear,
      people: [{ name: 'Bekzod Nurov', telegramId: TG.bek.id, telegramUsername: 'bekzod_n', linearEmail: 'bekzod@example.org' }],
    });
    assign({ id: 'a1', identifier: 'OPS-1', dueDate: DUE_TODAY });
    expect(await removed.app.reminders.run()).toMatchObject({ people: 0, posted: 0 });
    expect(removed.tg.calls.filter((c) => c.method === 'sendMessage')).toEqual([]);
  });
});

describe('where reminders are posted', () => {
  it('puts a reminder in the topic of the assignee\'s department, with the mention, the task buttons, Open in Rais App and Open in Linear, silently', async () => {
    assign({ id: 'i1', identifier: 'OPS-1', title: 'Book the hall', dueDate: DUE_TODAY, url: 'https://linear.app/example/issue/OPS-1' });
    h.linear.setIssue(makeIssue({ id: 'f1', identifier: 'FIN-1', title: 'Close the books', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.dilnoza }));

    await h.app.reminders.run();

    const ops = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic);
    const finance = h.tg.messagesIn(GROUP.chatId, GROUP.financeTopic);
    expect(ops).toHaveLength(1);
    expect(finance).toHaveLength(1);
    expect(String(finance[0]!.payload.text)).toContain('FIN-1 Close the books');
    // Silent for the group; the mention is in the text.
    expect(ops[0]!.payload.disable_notification).toBe(true);
    expect(rows(ops[0]!.payload.reply_markup)).toEqual([['✅ Done', '👍 Got it'], ['💤 Tomorrow', '🔕 Stop for this task'], ['Open in Rais App'], ['Open in Linear']]);
    const shown = h.tg.message(GROUP.chatId, ops[0]!.messageId!);
    expect(shown.buttons).toEqual([
      { text: '✅ Done', data: `d:${qid('i1')}` },
      { text: '👍 Got it', data: `g:${qid('i1')}` },
      { text: '💤 Tomorrow', data: `z:${qid('i1')}` },
      { text: '🔕 Stop for this task', data: `m:${qid('i1')}` },
      { text: 'Open in Rais App', url: 'https://t.me/raisbobo_test_bot' },
      { text: 'Open in Linear', url: 'https://linear.app/example/issue/OPS-1' },
    ]);
  });

  it('opens the app at the task with Open in Rais App once the app has a short name', async () => {
    h = await createHarness({ pages: { origin: 'rais.example.org', shortName: 'rais_app' } });
    assign({ id: 'i1', identifier: 'OPS-1', dueDate: DUE_TODAY });

    await h.app.reminders.run();

    const [post] = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic);
    expect(h.tg.message(GROUP.chatId, post!.messageId!).buttons.at(-2)).toEqual({ text: 'Open in Rais App', url: 'https://t.me/raisbobo_test_bot/rais_app?startapp=t_example_OPS-1' });
  });

  it('opens the app itself under a task whose address has no start value', async () => {
    h = await createHarness({ pages: { origin: 'rais.example.org', shortName: 'rais_app' } });
    assign({ id: 'i1', identifier: 'OPS-1', dueDate: DUE_TODAY, url: 'https://linear.app/example/project/banners' });

    await h.app.reminders.run();

    const [post] = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic);
    expect(h.tg.message(GROUP.chatId, post!.messageId!).buttons.at(-2)).toEqual({ text: 'Open in Rais App', url: 'https://t.me/raisbobo_test_bot/rais_app' });
  });

  it('mentions every person by Telegram id with their first name, on a line of their own', async () => {
    assign({ id: 'i1', identifier: 'OPS-1', dueDate: DUE_TODAY });
    h.linear.setIssue(makeIssue({ id: 'b1', identifier: 'OPS-2', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.bek }));
    await h.app.reminders.run();
    const [first, second] = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).map((c) => h.tg.message(GROUP.chatId, c.messageId!).html);
    expect(first!.split('\n')[1]).toBe(`<a href="tg://user?id=${TG.amina.id}">Amina</a>`);
    expect(second!.split('\n')[1]).toBe(`<a href="tg://user?id=${TG.bek.id}">Bekzod</a>`);
  });

  it('mentions by Telegram id, so the mention survives a username change and never uses the username', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    await h.app.reminders.run();
    const html = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic).html;
    expect(html).toContain(`tg://user?id=${TG.amina.id}`);
    expect(html).not.toContain('aminak');
  });

  it('sends nothing, and says how many people got nothing, for a person without the bot and without a department', async () => {
    const partial = await createHarness({
      departments: { ...DEPARTMENTS_CONFIG, departments: DEPARTMENTS_CONFIG.departments.filter((d) => d.key === 'finance') },
    });
    partial.linear.setIssue(makeIssue({ id: 'a1', identifier: 'OPS-1', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.amina }));
    partial.linear.setIssue(makeIssue({ id: 'f1', identifier: 'FIN-1', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.dilnoza }));

    const summary = await partial.app.reminders.run();

    expect(summary).toMatchObject({ people: 2, unreached: 1, posted: 1, failures: 0 });
    expect(partial.tg.messagesTo(GROUP.chatId).map((c) => c.payload.message_thread_id)).toEqual([GROUP.financeTopic]);
    // Only counts are logged, never who.
    const line = JSON.parse(partial.logs.find((l) => l.includes('reminder_run'))!) as Record<string, unknown>;
    expect(line.unreached).toBe(1);
    expect(partial.logs.join('')).not.toContain('amina');
  });

  it('sends nothing for a person who is not in people.json', async () => {
    h.linear.setIssue(makeIssue({ id: 'o1', identifier: 'OPS-5', dueDate: DUE_TODAY, assigneeId: 'lu-outsider' }));
    await h.app.reminders.run();
    expect(texts()).toEqual([]);
    expect(h.linear.callsOf('listAssignedOpenIssues').map(([id]) => id)).not.toContain('lu-outsider');
  });

  it('tries the private chat of someone without the bot once a day, not once per task, and posts each task in the group', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    assign({ id: 'i2', dueDate: DUE_IN_3 });
    await h.app.reminders.run();
    await h.app.reminders.runIfDue();
    const sends = h.tg.calls.filter((c) => c.method === 'sendMessage');
    const group = sends.filter((c) => c.payload.chat_id === GROUP.chatId);
    const private_ = sends.filter((c) => (c.payload.chat_id as number) > 0);
    expect(group).toHaveLength(2);
    expect(private_.map((c) => [c.payload.chat_id, c.failed])).toEqual([[TG.amina.id, true]]);
  });
});

describe('no reminder is sent twice', () => {
  it('sends nothing the second time the same day', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    expect(await h.app.reminders.run()).toMatchObject({ posted: 1, duplicates: 0 });
    expect(await h.app.reminders.run()).toMatchObject({ posted: 0, duplicates: 1 });
    expect(texts()).toHaveLength(1);
  });

  it('sends nothing after a restart', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    await h.app.reminders.run();

    const restarted = await createHarness({ store: h.store, linear: h.linear });
    expect(await restarted.app.reminders.run()).toMatchObject({ posted: 0, duplicates: 1 });
    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual([]);
  });

  it('records the private message as the reminder and the post in the group beside it', async () => {
    h = await createHarness({ started: [TG.amina] });
    assign({ id: 'i1', dueDate: DUE_TODAY });
    await h.app.reminders.run();
    const person = (await personOf(h, TG.amina));
    const record = (await h.store.findLatestReminder(person.id, qid('i1')))!;
    expect(record).toMatchObject({ kind: 'DUE', dueDate: DUE_TODAY, identifier: 'OPS-1', teamName: 'Operations' });
    expect(record.messageId).toBe(h.tg.messagesTo(TG.amina.id)[0]!.messageId);
    expect(record.chatId).toBe(TG.amina.id);
    const post = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic)[0]!;
    expect(await h.store.listLiveHonks(person.id, qid('i1'))).toMatchObject([{ chatId: GROUP.chatId, messageId: post.messageId, kind: 'DUE', identifier: 'OPS-1' }]);
    expect(record.sentAt).not.toBeNull();
  });

  it('sends the reminders of the following days as new ones', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    await h.app.reminders.run(); // DUE
    advanceDays(1);
    await h.app.reminders.run(); // OVERDUE
    advanceDays(1);
    await h.app.reminders.run(); // nothing more
    expect(texts().map((t) => t.split('\n')[0])).toEqual(['🕵️ Psst. Due today', '🕵️ Psst. Was this one finished?']);
  });

  it('treats a changed due date as a new task: its reminders follow the new date', async () => {
    assign({ id: 'i1', dueDate: DUE_IN_3 });
    await h.app.reminders.run(); // BEFORE for 31 Oct, sent on 28 Oct
    expect(texts()).toHaveLength(1);

    // The deadline moves to 1 Nov, which makes today (29 Oct) its three-days-ahead day.
    assign({ id: 'i1', dueDate: '2026-11-01' });
    advanceDays(1);
    await h.app.reminders.run();
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain('Due in 3 days');
    expect(texts()[1]).toContain('Due: 1 Nov');

    // The old date no longer produces reminders, and the new one is not repeated.
    advanceDays(2);
    await h.app.reminders.run(); // 31 Oct: the old due date; the issue is now due 1 Nov
    expect(texts()).toHaveLength(2);
    advanceDays(1);
    await h.app.reminders.run(); // 1 Nov: DUE for the new date
    expect(texts()).toHaveLength(3);
    expect(texts()[2]).toContain('Due today');
  });
});

describe('delivery failures', () => {
  it('releases the claim when Telegram refuses the message, so the next run sends it', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long');

    expect(await h.app.reminders.run()).toMatchObject({ posted: 0, failures: 1 });
    expect(texts()).toEqual([]);

    expect(await h.app.reminders.run()).toMatchObject({ posted: 1, failures: 0 });
    expect(texts()).toHaveLength(1);
  });

  it('does not count a group that removed the bot (403) as a failure, and leaves the person alone for the day', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    h.tg.failNext('sendMessage', 403, 'Forbidden: bot was kicked from the supergroup chat', GROUP.chatId);
    expect(await h.app.reminders.run()).toMatchObject({ posted: 0, failures: 0 });
    expect(await h.app.reminders.run()).toMatchObject({ posted: 0, duplicates: 1, failures: 0 });
    expect(texts()).toEqual([]);
  });

  it('waits out Telegram flood control and still delivers once', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    h.tg.rateLimitNext('sendMessage', 4);
    expect(await h.app.reminders.run()).toMatchObject({ posted: 1, failures: 0 });
    expect(h.sleeps).toEqual([4000]);
    expect(texts()).toHaveLength(1);
  });

  it('keeps the claim when only the delivery record fails, so the reminder is never sent twice', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    const original = h.store.markReminderSent.bind(h.store);
    h.store.markReminderSent = () => Promise.reject(new Error('database went away'));
    expect(await h.app.reminders.run()).toMatchObject({ posted: 1, failures: 0 });
    h.store.markReminderSent = original;
    expect(await h.app.reminders.run()).toMatchObject({ posted: 0, duplicates: 1 });
    expect(texts()).toHaveLength(1);
  });

  it('goes on with the other tasks when one cannot be recorded', async () => {
    assign({ id: 'bad', identifier: 'OPS-1', dueDate: DUE_TODAY });
    assign({ id: 'good', identifier: 'OPS-2', dueDate: DUE_TODAY });
    const original = h.store.claimJobRun.bind(h.store);
    h.store.claimJobRun = (key, at) => (key === postKey('2026-10-28', TG.amina.id, qid('bad')) ? Promise.reject(new Error('value too long')) : original(key, at));
    expect(await h.app.reminders.run()).toMatchObject({ posted: 1, failures: 1 });
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('OPS-2');
  });

  it('lets everybody of a workspace that cannot be read wait, and logs the event without the error text', async () => {
    h.tg.reset();
    assign({ id: 'a1', identifier: 'OPS-1', dueDate: DUE_TODAY });
    h.linear.setIssue(makeIssue({ id: 'b1', identifier: 'OPS-2', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.bek }));
    h.linear.failNext('listDueIssues');

    const summary = await h.app.reminders.run();

    expect(summary).toMatchObject({ people: 0, waiting: 3, posted: 0, failures: 1 });
    expect(h.logs.join('')).toContain('reminder_issue_fetch_failed');
    expect(h.logs.join('')).not.toContain('fake failure');
  });
});

describe('the daily run and the catch-up', () => {
  const status = (date: string): Promise<string | null> => jobStatus(h, runKey(date));

  it('does nothing before the reminder hour in Berlin', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    h.now.value = new Date('2026-10-28T07:59:00Z'); // 08:59 in Berlin
    expect(await h.app.reminders.runIfDue()).toBeNull();
    expect(texts()).toEqual([]);
    expect(await status('2026-10-28')).toBeNull();
  });

  it('runs at the reminder hour, records the day, and does not run again that day', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    h.now.value = new Date('2026-10-28T08:00:00Z'); // 09:00 in Berlin
    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1 });
    expect(await status('2026-10-28')).toBe('finished');
    h.now.value = new Date('2026-10-28T15:00:00Z');
    expect(await h.app.reminders.runIfDue()).toBeNull();
    expect(texts()).toHaveLength(1);
  });

  it('runs the next day again', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    await h.app.reminders.runIfDue();
    advanceDays(1);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ date: '2026-10-29', posted: 1 });
    expect(await status('2026-10-29')).toBe('finished');
  });

  it('catches up at startup when today\'s run has not completed', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    h.now.value = new Date('2026-10-28T15:20:00Z'); // 16:20 in Berlin, the bot was down at 09:00
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: h.now.value });
    expect(await restarted.app.reminders.runIfDue()).toMatchObject({ posted: 1 });
    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toHaveLength(1);
  });

  it('does not catch up after a restart when today\'s run completed', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    await h.app.reminders.runIfDue();
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: new Date('2026-10-28T15:20:00Z') });
    expect(await restarted.app.reminders.runIfDue()).toBeNull();
    expect(restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic)).toEqual([]);
  });

  it('does not back-fill days the bot missed', async () => {
    // Down from the 28th to the 30th. A task due the 28th would have had its
    // DUE reminder on the 28th and OVERDUE on the 29th; on the 30th it gets nothing.
    assign({ id: 'missed', identifier: 'OPS-1', dueDate: DUE_TODAY });
    assign({ id: 'today', identifier: 'OPS-2', dueDate: '2026-10-30' });
    h.now.value = new Date('2026-10-30T14:00:00Z');
    const restarted = await createHarness({ store: h.store, linear: h.linear, now: h.now.value });
    expect(await restarted.app.reminders.runIfDue()).toMatchObject({ date: '2026-10-30', posted: 1 });
    const sent = restarted.tg.textsIn(GROUP.chatId, GROUP.opsTopic);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('OPS-2');
  });

  it('keeps the day open while Linear does not say whose address somebody has, and reminds them at the retry', async () => {
    const register = { on: true, groups: [{ key: 'superheroes', chatId: GROUP.chatId, country: 'DE' as const, kind: 'exec' as const }], exec: [TG.noUsername.id], brief: [], mail: new Map(), owner: TG.amina.id, members: null };
    h = await createHarness({ started: [TG.noUsername], register });
    h.tg.setStatus(GROUP.chatId, TG.noUsername.id, 'member');
    h.linear.addUser({ id: 'lu-outsider', name: 'Olga Outsider', email: 'olga@example.org' });
    await registerOwnWord(h, TG.noUsername, 'Olga Outsider', 'olga@example.org', qid('lu-before'));
    assign({ id: 'o1', identifier: 'OPS-1', title: 'Seating plan', dueDate: DUE_IN_3, assigneeId: 'lu-outsider' });
    vi.spyOn(h.linear, 'account').mockRejectedValueOnce(new Error('Linear does not answer')).mockResolvedValue(suspended('lu-before', 'olga@example.org'));

    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 0, failures: 1 });
    expect(await status('2026-10-28')).toBe('failed');

    h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS + 1000);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ sent: 1, failures: 0 });
    expect(h.tg.textsTo(TG.noUsername.id)).toEqual([expect.stringContaining('Seating plan')]);
    expect(await status('2026-10-28')).toBe('finished');
  });

  it('keeps the day open after a failure and retries once the delay has passed, without repeats', async () => {
    h.tg.reset();
    assign({ id: 'a1', identifier: 'OPS-1', dueDate: DUE_TODAY });
    h.linear.setIssue(makeIssue({ id: 'b1', identifier: 'OPS-2', dueDate: DUE_TODAY, assigneeId: LINEAR_IDS.bek }));
    h.tg.failNext('sendMessage', 400, 'Bad Request: message is too long', GROUP.chatId); // Amina's post is refused; Bek's goes out

    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1, failures: 1 });
    expect(await status('2026-10-28')).toBe('failed');

    // Too soon: the next tick leaves it alone.
    h.now.value = new Date(h.now.value.getTime() + RETRY_DELAY_MS - 1000);
    expect(await h.app.reminders.runIfDue()).toBeNull();

    h.now.value = new Date(h.now.value.getTime() + 2000);
    expect(await h.app.reminders.runIfDue()).toMatchObject({ posted: 1, duplicates: 1, failures: 0 });
    expect(await status('2026-10-28')).toBe('finished');
    expect(textsFor('Bekzod')).toHaveLength(1);
    expect(textsFor('Amina')).toHaveLength(1);
    expect(texts()).toHaveLength(2);
  });

  it('never runs two at once', async () => {
    assign({ id: 'i1', dueDate: DUE_TODAY });
    const [a, b] = await Promise.all([h.app.reminders.runIfDue(), h.app.reminders.runIfDue()]);
    expect([a, b].filter((r) => r !== null)).toHaveLength(1);
    expect(texts()).toHaveLength(1);
  });

  it('uses the configured hour', async () => {
    const late = await createHarness({ reminderHour: 11, now: NINE_BERLIN });
    expect(await late.app.reminders.runIfDue()).toBeNull();
    late.now.value = new Date('2026-10-28T10:00:00Z'); // 11:00 in Berlin
    expect(await late.app.reminders.runIfDue()).not.toBeNull();
  });
});
