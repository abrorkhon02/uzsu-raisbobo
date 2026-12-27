import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LinearError } from '../../src/linear/types';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';

let h: Harness;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

/** Amina asks; the model calls one write tool. Returns the card. */
async function propose(name: string, input: unknown) {
  h.model.script(tool(name, input), text('Card is waiting.'));
  await h.send(privateText(TG.amina, 'please'));
  return h.tg.cardsIn(TG.amina.id).at(-1)!;
}

async function confirm(name: string, input: unknown): Promise<void> {
  const card = await propose(name, input);
  await h.press(TG.amina, card, '✅ Do it');
}

describe('Linear action log comments', () => {
  it('logs a deadline change with the old date', async () => {
    await confirm('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-20' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-12-20' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to update deadline from 2026-11-20 to 2026-12-20. Done.'] },
    ]);
  });

  it('logs a deadline set on an issue that had none', async () => {
    h.linear.issues[0]!.dueDate = null;
    await confirm('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-20' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-12-20' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to set the deadline to 2026-12-20. Done.'] },
    ]);
  });

  it('logs a cleared deadline with the old date', async () => {
    await confirm('set_due_date', { identifier: 'OPS-12', due_date: null });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: null }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to remove the deadline 2026-11-20. Done.'] },
    ]);
  });

  it('still logs an unchanged deadline without "from"', async () => {
    await confirm('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-20' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-20' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to set the deadline to 2026-11-20. Done.'] },
    ]);
  });

  it('logs a status move from the old state to the new one', async () => {
    await confirm('set_state', { identifier: 'OPS-12', state: 'done' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { stateId: 'ops-done' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to move the status from Todo to Done. Done.'] },
    ]);
  });

  it('logs a reassign from the old assignee to the new one', async () => {
    await confirm('assign', { identifier: 'OPS-12', person: 'bek' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { assigneeId: 'lu-bek' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to reassign from Amina K. to Bek. Done.'] },
    ]);
  });

  it('names a person Linear knows by their address only as Rais shows them, never by the address', async () => {
    h = await createHarness({ people: [{ name: 'Gulya', telegramId: 7050, linearEmail: 'g.sobirova@uzsu.example' }] });
    h.linear.issues[0]!.assigneeName = 'g.sobirova@uzsu.example';
    h.linear.users[1] = { ...h.linear.users[1]!, name: 'bek@uzsu.example' };
    h.linear.issues[1]!.assigneeName = 'zara.k90@uzsu.example';
    await confirm('assign', { identifier: 'OPS-12', person: 'bek' });
    await confirm('update_issue', { identifier: 'OPS-13', state: 'done', person: 'amina' });
    expect(h.linear.mutations.filter(({ method }) => method === 'addComment').map(({ args }) => args[1])).toEqual([
      'Log: Amina asked to reassign from Gulya to Bek. Done.',
      'Log: Amina asked to move the status from In Progress to Done and reassign from Zara to Amina. Done.',
    ]);
  });

  it('logs an unassign with the old assignee', async () => {
    await confirm('assign', { identifier: 'OPS-13', person: 'nobody' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-13', { assigneeId: null }] },
      { method: 'addComment', args: ['issue-OPS-13', 'Log: Amina asked to remove the assignee Bek N. Done.'] },
    ]);
  });

  it('logs an assign on an issue with none before', async () => {
    await confirm('assign', { identifier: 'IT-7', person: 'bek' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-IT-7', { assigneeId: 'lu-bek' }] },
      { method: 'addComment', args: ['issue-IT-7', 'Log: Amina asked to assign Bek. Done.'] },
    ]);
  });

  it('logs two changes in one comment with both clauses', async () => {
    await confirm('update_issue', { identifier: 'OPS-12', state: 'in_progress', due_date: '2026-12-20' });
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { stateId: 'ops-progress', dueDate: '2026-12-20' }] },
      {
        method: 'addComment',
        args: ['issue-OPS-12', 'Log: Amina asked to move the status from Todo to In Progress and update deadline from 2026-11-20 to 2026-12-20. Done.'],
      },
    ]);
  });

  it('still applies the change and logs without "from" when the issue cannot be read', async () => {
    const card = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-20' });
    h.linear.getIssue = () => Promise.reject(new LinearError('read failed', 'NETWORK'));
    await h.press(TG.amina, card, '✅ Do it');
    expect(h.linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-12-20' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Amina asked to set the deadline to 2026-12-20. Done.'] },
    ]);
  });

  it('posts no log when the update fails', async () => {
    h.linear.updateIssue = (issueId, update) => {
      h.linear.mutations.push({ method: 'updateIssue', args: [issueId, update] });
      return Promise.reject(new LinearError('nope', 'REJECTED'));
    };
    await confirm('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-20' });
    expect(h.linear.mutations).toEqual([{ method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-12-20' }] }]);
  });

  it('posts the create log on a new issue', async () => {
    await confirm('create_issue', { team: 'ops', title: 'Plan the spring trip' });
    expect(h.linear.mutations).toEqual([
      { method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Plan the spring trip', description: 'Requested by Amina through RaisBobo.', stateId: 'ops-todo' }] },
      { method: 'addComment', args: ['issue-OPS-101', 'Log: Amina asked to create this issue. Done.'] },
    ]);
  });

  it('keeps a created issue when the create log cannot be posted', async () => {
    const card = await propose('create_issue', { team: 'ops', title: 'Plan the spring trip' });
    h.linear.addComment = () => Promise.reject(new LinearError('refused', 'REJECTED'));
    await h.press(TG.amina, card, '✅ Do it');
    expect(h.linear.mutations).toEqual([
      { method: 'createIssue', args: [{ teamId: 'team-ops', title: 'Plan the spring trip', description: 'Requested by Amina through RaisBobo.', stateId: 'ops-todo' }] },
    ]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe('Created OPS-101.');
  });
});
