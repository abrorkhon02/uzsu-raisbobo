import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createHarness,
  GROUP,
  LINEAR_IDS,
  makeIssue,
  press,
  STATES,
  TEAMS,
  testPrisma,
  TG,
  usingPrisma,
  type Harness,
} from '../../helpers/reminderHarness';
import { FakeLinear } from '../../helpers/reminderLinear';

// RaisBobo reads several Linear workspaces as one. A person's work is the
// union over the workspaces by email, and Done moves an issue to the
// configured state of the issue's own team in its own workspace.

const TODAY = '2026-10-28';
const DESIGN_TEAM = { id: 'team-design', key: 'DES', name: 'Design' };
const REVIEW = { id: 'dx-review', name: 'In Review', type: 'started', position: 3 };
const PROGRESS = { id: 'dx-progress', name: 'Doing', type: 'started', position: 2 };

let h: Harness;
let design: FakeLinear;

beforeEach(async () => {
  design = new FakeLinear();
  design.addUser({ id: 'design-amina', name: 'Amina Karimova', email: 'amina.karimova@example.org' });
  design.teamStates.set(DESIGN_TEAM.id, [PROGRESS, REVIEW, { id: 'dx-done', name: 'Done', type: 'completed', position: 4 }]);
  h = await createHarness({ workspaces: { DESIGN: design } });
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

function inMain(id: string, over: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
  h.linear.setIssue(makeIssue({ id, identifier: `OPS-${id}`, dueDate: TODAY, assigneeId: LINEAR_IDS.amina, ...over }));
}

function inDesign(id: string, over: Partial<Parameters<typeof makeIssue>[0]> = {}): void {
  design.setIssue({
    ...makeIssue({ id, identifier: `DES-${id}`, dueDate: TODAY, team: DESIGN_TEAM, state: PROGRESS, ...over }),
    assigneeId: 'design-amina',
    assigneeName: 'Amina Karimova',
    assigneeEmail: 'amina.karimova@example.org',
  });
}

const ops = (): string[] => h.tg.textsIn(GROUP.chatId, GROUP.opsTopic);

describe('reminders over two workspaces', () => {
  it('remind a person once for each task, in whichever workspace it lives, with its own workspace in the buttons', async () => {
    inMain('1');
    inDesign('1');

    expect(await h.app.reminders.run()).toMatchObject({ sent: 2, failures: 0 });

    expect(ops().map((t) => t.match(/(OPS|DES)-\d/)![0]).sort()).toEqual(['DES-1', 'OPS-1']);
    const buttons = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).map((c) => h.tg.message(GROUP.chatId, c.messageId!).buttons[0]!.data);
    expect(buttons.sort()).toEqual(['d:DESIGN:1', 'd:MAIN:1']);
  });

  it('fail the person\'s run, and send nothing for them, when one workspace cannot be read', async () => {
    inMain('1');
    inDesign('1');
    design.failNext('listAssignedOpenIssues');
    expect(await h.app.reminders.run()).toMatchObject({ failures: 1 });
    expect(ops()).toEqual([]);
  });
});

describe('Done over two workspaces', () => {
  it('moves the issue to the done state of its own team in its own workspace, and comments there', async () => {
    inMain('1');
    inDesign('9');
    await h.app.reminders.run();
    const message = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic)
      .map((c) => h.tg.message(GROUP.chatId, c.messageId!))
      .find((m) => m.text.includes('DES-9'))!;

    await press(h, TG.amina, message, 'd:DESIGN:9');

    expect(design.writes).toEqual([
      { kind: 'state', issueId: '9', value: 'In Review' },
      { kind: 'comment', issueId: '9', value: 'Marked done from Telegram by Amina Karimova.' },
    ]);
    expect(design.issues.get('9')!.state.id).toBe('dx-review');
    expect(h.linear.writes).toEqual([]);
    expect(h.tg.message(message.chatId, message.messageId).text).toContain('Moved to In Review in Linear');
  });

  it('leaves the issue alone and says so when the issue\'s team has no state with the done name', async () => {
    design.teamStates.set(DESIGN_TEAM.id, [PROGRESS, { id: 'dx-done', name: 'Done', type: 'completed', position: 4 }]);
    inDesign('9');
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);

    await press(h, TG.amina, message, 'd:DESIGN:9');

    expect(design.writes).toEqual([]);
    expect(h.tg.answers.at(-1)).toEqual({ text: 'The team Design has no state named In Review. Nothing was changed.', alert: true });
  });

  it('is decided per team: the same configured name works in one workspace and is refused in the other', async () => {
    h.linear.teamStates.set(TEAMS.ops.id, [STATES.todo, STATES.progress, STATES.done]);
    inMain('1');
    inDesign('9');
    await h.app.reminders.run();
    const messages = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).map((c) => h.tg.message(GROUP.chatId, c.messageId!));

    await press(h, TG.amina, messages.find((m) => m.text.includes('OPS-1'))!, 'd:MAIN:1');
    await press(h, TG.amina, messages.find((m) => m.text.includes('DES-9'))!, 'd:DESIGN:9');

    expect(h.linear.writes).toEqual([]);
    expect(design.writes.map((w) => w.kind)).toEqual(['state', 'comment']);
    expect(h.tg.answers.map((a) => a.alert)).toEqual([true, false]);
  });
});

describe('boards and honks over two workspaces', () => {
  it('shows tasks of both workspaces on the board of the assignee\'s department', async () => {
    inMain('1', { state: STATES.progress });
    inDesign('9');
    await h.app.poll();
    const board = h.tg.messagesIn(GROUP.chatId, GROUP.opsTopic).find((c) => String(c.payload.text).includes('📋'))!;
    const text = h.tg.message(GROUP.chatId, board.messageId!).text;
    expect(text).toContain('2 open');
    expect(text).toContain('Task 1');
    expect(text).toContain('Task 9');
  });

  it('removes the group message of a task that closed in the other workspace', async () => {
    inDesign('9');
    await h.app.reminders.run();
    const message = h.tg.latestIn(GROUP.chatId, GROUP.opsTopic);
    design.setIssue({ ...design.issues.get('9')!, state: { id: 'dx-done', name: 'Done', type: 'completed', position: 4 } });

    await h.app.honks.sweep();

    expect(h.tg.callsOf('deleteMessage').filter((c) => c.payload.chat_id === GROUP.chatId).map((c) => c.payload.message_id)).toEqual([message.messageId]);
  });
});

describe('new-task notices over two workspaces', () => {
  it('forget nothing of a workspace that answers empty for one poll, so its backlog is not announced again', async () => {
    inMain('1');
    inDesign('1');
    inDesign('2');
    await h.app.poll();
    h.tg.reset();
    const kept = [...design.issues.values()];
    design.issues.clear();

    await h.app.poll();
    for (const issue of kept) design.issues.set(issue.id, issue);
    await h.app.poll();

    expect(h.tg.callsOf('sendMessage')).toEqual([]);
  });

  it('still forgets a task that left a workspace which answered with other tasks', async () => {
    inMain('1');
    inDesign('1');
    inDesign('2');
    await h.app.poll();
    h.tg.reset();
    design.issues.delete('2');
    await h.app.poll();
    inDesign('2');

    await h.app.poll();

    expect(ops().filter((t) => t.includes('DES-2'))).toHaveLength(1);
  });
});
