import { afterAll, describe, expect, it } from 'vitest';
import { createHarness, LINEAR_IDS, makeIssue, personOf, press, qid, STATES, testPrisma, TG, usingPrisma, type Harness } from '../../helpers/reminderHarness';

// "Go through them": the tasks of one morning message, one at a time in that message.

const TODAY = '2026-10-28';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function assign(h: Harness, spec: Parameters<typeof makeIssue>[0]): void {
  h.linear.setIssue(makeIssue({ assigneeId: LINEAR_IDS.amina, ...spec }));
}

const invoice = { id: 'a1', identifier: 'OPS-1', title: 'Pay the invoice', dueDate: TODAY };
const hall = { id: 'a2', identifier: 'OPS-2', title: 'Book the hall', dueDate: '2026-10-31' };
const flyers = { id: 'a3', identifier: 'OPS-3', title: 'Print flyers', dueDate: '2026-10-27' };

const LIST = '🕵️ PSST. Three things of yours.\n\nToday\n• OPS-1 Pay the invoice · 28 Oct\nOpen in group\n\nIn 3 days\n• OPS-2 Book the hall · 31 Oct\nOpen in group\n\nLate\n• OPS-3 Print flyers · 27 Oct\nOpen in group';
const INVOICE = '🕵️ 1 of 3. Due today.\nOPS-1 Pay the invoice\nOperations · Wed 28 Oct\nOpen in group';
const HALL = '🕵️ 2 of 3. Due in 3 days.\nOPS-2 Book the hall\nOperations · Sat 31 Oct\nOpen in group';
const FLYERS = '🕵️ 3 of 3. Is this one finished?\nOPS-3 Print flyers\nOperations · Tue 27 Oct\nOpen in group\n\nIf not, maybe move the deadline in Linear.';

/** Amina's morning message with three tasks. */
async function morning(): Promise<Harness> {
  const h = await createHarness({ started: Object.values(TG), pages: { origin: 'rais.example.org', shortName: 'app' } });
  for (const task of [flyers, hall, invoice]) assign(h, task);
  expect(await h.app.reminders.run()).toMatchObject({ sent: 1 });
  return h;
}

const shown = (h: Harness) => h.tg.message(TG.amina.id, h.tg.messagesTo(TG.amina.id)[0]!.messageId!);
const labels = (h: Harness): string[] => shown(h).buttons.map((button) => button.text);

/** Presses the button with this label as the message shows it now. */
async function tap(h: Harness, label: string): Promise<void> {
  const button = shown(h).buttons.find((candidate) => candidate.text === label);
  if (button?.data === undefined) throw new Error(`no button ${label} under: ${shown(h).text}`);
  await press(h, TG.amina, shown(h), button.data);
}

const FOUR = ['✅ Done', '👍 Got it', '💤 Tomorrow', '🔕 Stop for this task'];

describe('going through the list', () => {
  it('shows one task after the other in the same message, and the list again', async () => {
    const h = await morning();
    expect(shown(h).text).toContain(LIST);
    expect(labels(h)).toEqual(['Go through them']);

    await tap(h, 'Go through them');
    expect(shown(h).text).toBe(INVOICE);
    expect(labels(h)).toEqual([...FOUR, 'Open in Rais App', 'Open in Linear', 'Next', 'Back to the list']);
    await tap(h, 'Next');
    expect(shown(h).text).toBe(HALL);
    await tap(h, 'Next');
    expect(shown(h).text).toBe(FLYERS);
    expect(labels(h)).toEqual([...FOUR, 'Open in Rais App', 'Open in Linear', 'Back to the list']);
    await tap(h, 'Back to the list');

    expect(shown(h).text).toBe(LIST);
    expect(labels(h)).toEqual(['Go through them']);
    expect(h.tg.messagesTo(TG.amina.id)).toHaveLength(1);
    expect(h.linear.writes).toEqual([]);
  });

  it('goes on to the next task after every one of the four buttons', async () => {
    const h = await morning();
    await tap(h, 'Go through them');

    await tap(h, '✅ Done');
    expect(shown(h).text).toBe(`✅ OPS-1 Pay the invoice · done by Amina\n\n${HALL}`);
    await tap(h, '💤 Tomorrow');
    expect(shown(h).text).toBe(`💤 Amina snoozed OPS-2 Book the hall until tomorrow\n\n${FLYERS}`);
    await tap(h, '🔕 Stop for this task');

    expect(shown(h).text).toBe('🔕 Reminders off · OPS-3 Print flyers\n\n🕵️ That was the last one.');
    expect(labels(h)).toEqual(['Back to the list']);
    expect(h.linear.issues.get('a1')!.state.name).toBe('In Review');
    const { id } = await personOf(h, TG.amina);
    expect(await h.store.listSnoozes(id, '2026-10-29')).toEqual([{ personId: id, issueId: qid('a2'), sendOn: '2026-10-29' }]);
    expect((await h.store.listMutes(id)).map((mute) => [mute.issueId, mute.reason]).sort()).toEqual([[qid('a1'), 'DONE'], [qid('a3'), 'STOPPED']]);
  });

  it('says that a task was finished meanwhile and that one was moved, and skips both', async () => {
    const h = await morning();
    assign(h, { ...invoice, state: STATES.done });
    assign(h, { ...hall, dueDate: '2026-11-06' });

    await tap(h, 'Go through them');

    expect(shown(h).text).toBe(`✅ OPS-1 Pay the invoice · already closed\n📅 OPS-2 Book the hall · moved to Fri 6 Nov\n\n${FLYERS}`);
    await tap(h, 'Back to the list');
    expect(shown(h).text).toBe('🕵️ PSST. Is this one finished?\nOPS-3 Print flyers\nOperations · Tue 27 Oct\nOpen in group\n\nIf not, maybe move the deadline in Linear.');
  });

  it("never shows the new title of a task that went to somebody else", async () => {
    const h = await morning();
    h.linear.setIssue(makeIssue({ ...invoice, title: 'Secret plan', assigneeId: LINEAR_IDS.bek }));

    await tap(h, 'Go through them');

    expect(shown(h).text).toBe(`↪️ OPS-1 Pay the invoice · no longer yours\n\n${HALL}`);
  });

  it('goes on where it was after a restart', async () => {
    const before = await morning();
    await tap(before, 'Go through them');
    const message = shown(before);
    const next = message.buttons.find((button) => button.text === 'Next')!.data!;
    const h = await createHarness({ store: before.store, linear: before.linear, started: Object.values(TG) });

    await press(h, TG.amina, message, next);

    expect(h.tg.callsOf('editMessageText').map((call) => [call.payload.message_id, String(call.payload.text).split('\n')[0]])).toEqual([[message.messageId, '🕵️ <b>2 of 3. Due in 3 days.</b>']]);
  });

  it('carries out two presses of Done at once a single time and stays on the next task', async () => {
    const h = await morning();
    await tap(h, 'Go through them');
    const message = shown(h);

    await Promise.all([press(h, TG.amina, message, `d:${qid('a1')}`), press(h, TG.amina, message, `d:${qid('a1')}`)]);

    expect(h.linear.writes.map((write) => write.kind)).toEqual(['state', 'comment']);
    expect(shown(h).text).toBe(`✅ OPS-1 Pay the invoice · done by Amina\n\n${HALL}`);
  });

  it("refuses somebody else's press on the message", async () => {
    const h = await morning();

    await press(h, TG.bek, shown(h), 'w:0');

    expect(h.tg.answers).toEqual([{ text: 'Only Amina can do this.', alert: false }]);
    expect(shown(h).text).toContain(LIST);
  });

  it('keeps the message when Linear does not answer, and works at the next press', async () => {
    const h = await morning();
    h.linear.failNext('getIssue');

    await tap(h, 'Go through them');
    expect(h.tg.answers).toEqual([{ text: 'Linear did not answer. Nothing was changed. Please try again later.', alert: false }]);
    expect(shown(h).text).toContain(LIST);

    await tap(h, 'Go through them');
    expect(shown(h).text).toBe(INVOICE);
  });

  it('keeps the message within the Telegram limit when a long list is all done', async () => {
    const h = await createHarness({ started: Object.values(TG) });
    const tasks = Array.from({ length: 70 }, (_, index) => ({ id: `t${index}`, identifier: `OPS-${index + 100}`, title: 'Forty two characters of a long title here', dueDate: TODAY }));
    for (const task of tasks) assign(h, task);
    await h.app.reminders.run();
    for (const task of tasks) assign(h, { ...task, state: STATES.done });

    await tap(h, 'Go through them');

    const lines = shown(h).text.split('\n');
    expect(lines).toHaveLength(8);
    expect(lines.slice(4)).toEqual(['✅ OPS-104 Forty two characters of a long title here · already closed', 'and 65 more done or moved', '', '🕵️ That was the last one.']);
  });
});

describe('going through the list the day after', () => {
  it('calls a task that was due yesterday late, not due today', async () => {
    const h = await morning();
    h.now.value = new Date('2026-10-29T08:00:00.000Z');

    await tap(h, 'Go through them');

    expect(shown(h).text).toBe('🕵️ 1 of 3. Is this one finished?\nOPS-1 Pay the invoice\nOperations · Wed 28 Oct\nOpen in group\n\nIf not, maybe move the deadline in Linear.');
  });
});
