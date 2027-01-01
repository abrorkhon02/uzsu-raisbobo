import { describe, expect, it, vi } from 'vitest';
import { LinearError, type LinearIssue, type LinearState, type LinearUser } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import type { Started } from '../helpers/chatWeb';
import { FakeLinear, STATES, type FakeLinearOptions } from '../helpers/fakeLinear';
import { text, tool } from '../helpers/fakeModel';
import { routineRunner } from '../../src/skills/schedule';
import { SCHEDULED_TURN_REFUSAL } from '../../src/tools/runner';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_INFO, BOT_MENTION, groupText, privateText, type ShownMessage } from '../helpers/telegram';
import { AMINA, BEK, call, MEMBER, MEMBERS, outcome, REFUSED, register, start } from '../helpers/webConversations';
import { OPERATIONS, IT, amina, bek, lola, urlOf, task, workspaces } from '../helpers/webTasks';

/** Every person and task here is invented. The harness starts on Sunday 8 November 2026, 13:00 in Berlin. */
const tasks = async (server: Started, userId = AMINA, body: object = {}): Promise<unknown> => outcome(await call(server, 'tasks', body, userId));
const settings = async (server: Started, userId = AMINA): Promise<unknown> => outcome(await call(server, 'settings', {}, userId));
const taskOf = async (server: Started, id: unknown, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task', { id }, userId));
const setState = async (server: Started, id: unknown, stateId: unknown, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_state', { id, stateId }, userId));
const comment = async (server: Started, id: unknown, key: unknown, text: unknown, userId = AMINA): Promise<unknown> =>
  outcome(await call(server, 'task_comment', { id, key, text }, userId));
const change = async (server: Started, id: unknown, what: object, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_change', { id, ...what }, userId));
const choices = async (server: Started, body: object, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_choices', body, userId));
const takeBack = async (server: Started, undo: unknown, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_undo', { undo }, userId));
const create = async (server: Started, body: object, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_create', body, userId));
const createTeams = async (server: Started, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_teams', {}, userId));
const boardOf = async (server: Started, userId = AMINA, body: object = {}): Promise<unknown> => outcome(await call(server, 'board', { teamId: 'DE:team-ops', ...body }, userId));
const boardTeams = async (server: Started, userId = AMINA): Promise<unknown> => outcome(await call(server, 'board_teams', {}, userId));
const DONE = [200, { state: 'ok' }];
const ANY_UNDO: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/);
/** A change that went through and can be taken back. */
const UNDOABLE = [200, { state: 'ok', undo: ANY_UNDO }];
const CHANGED = [200, { state: 'changed' }];
const ok = (open: number, late: number): unknown => [200, { state: 'ok', open, late, first: null, groups: [], done: 0, total: 0 }];

describe('the tasks of the My tasks page', () => {
  it('are the own open ones of every workspace, whoever the body names', async () => {
    const { linearClient } = workspaces(
      [task(1, 'Order the tea', amina, null), task(2, 'Pay the hall', bek, '2026-11-02'), task(3, 'Book the hall', amina, '2026-11-06'), task(4, 'Print the flyers', amina, '2026-11-01', OPERATIONS, 3), task(5, 'Sort the photos', amina, '2026-11-01', OPERATIONS, 4)],
      [task(6, 'Renew the domain', amina, '2026-11-05', IT, 0), task(7, 'Move the mail', bek, null, IT, 0)],
    );
    const server = await start({ linearClient });

    expect(await tasks(server, AMINA, { userId: BEK, telegramId: BEK, email: 'bek@uzsu.example', assigneeEmail: 'bek@uzsu.example', person: 'Bek' })).toEqual([
      200,
      {
        state: 'ok',
        open: 4,
        late: 3,
        first: 'DE:issue-4',
        groups: [
          { key: 'review', tasks: [{ id: 'DE:issue-4', title: 'Print the flyers', team: 'Operations', due: '2026-11-01', late: 7, status: 'review', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-4', url: urlOf(4), mayDelete: true }] },
          {
            key: 'todo',
            tasks: [
              { id: 'UK:issue-6', title: 'Renew the domain', team: 'Germany IT', due: '2026-11-05', late: 3, status: 'todo', urgent: false, workspace: 'UK', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-6', url: urlOf(6), mayDelete: true },
              { id: 'DE:issue-3', title: 'Book the hall', team: 'Operations', due: '2026-11-06', late: 2, status: 'todo', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-3', url: urlOf(3), mayDelete: true },
              { id: 'DE:issue-1', title: 'Order the tea', team: 'Operations', due: null, late: 0, status: 'todo', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-1', url: urlOf(1), mayDelete: true },
            ],
          },
          { key: 'done', tasks: [{ id: 'DE:issue-5', title: 'Sort the photos', team: 'Operations', due: '2026-11-01', late: 7, status: 'done', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-5', url: urlOf(5), mayDelete: true }] },
        ],
        done: 1,
        total: 5,
      },
    ]);
  });

  it('are none of an account that only a username ties to the person', async () => {
    const { linearClient } = workspaces([task(1, 'Pack the boxes', lola, null)]);
    const server = await start({ linearClient });
    const { rawStore, now } = server.h;
    await rawStore.insertRegisterPerson({ name: 'Lola', telegramUsername: 'lola_t', email: lola.email, source: 'card', now: now.value });
    await rawStore.recordGroupMembership({ chatId: MEMBERS, telegramId: MEMBER, status: 'member', source: 'join', profile: { name: 'Lola', username: 'lola_t' }, at: now.value, allowNewPerson: true });

    expect(await rawStore.findRegisterPeople({ limit: 5 })).toMatchObject([{ email: 'lola@uzsu.example', telegramId: MEMBER, telegramIdByUsername: true }]);
    expect(await tasks(server, MEMBER)).toEqual([200, { state: 'none' }]);
    expect(await taskOf(server, 'DE:issue-1', MEMBER)).toEqual(REFUSED);
  });

  it.each([
    ['are none of an address that the person alone wrote', MEMBER, null, [200, { state: 'none' }], REFUSED],
    ['are those of an address that somebody else wrote', AMINA, null, [200, expect.objectContaining({ state: 'ok', first: 'DE:issue-1' })], [200, expect.objectContaining({ state: 'ok' })]],
    ['are none of an address that the person alone wrote, beside a link whose Linear user is gone', MEMBER, 'DE:nobody', [200, { state: 'none' }], REFUSED],
    ['are those of an address that the person wrote, beside a link to a suspended account in another country that has it', MEMBER, `UK:${lola.id}`, [200, expect.objectContaining({ state: 'ok', first: 'DE:issue-1' })], [200, expect.objectContaining({ state: 'ok' })]],
    ['are those of an address that somebody else wrote, beside such a link', AMINA, 'DE:nobody', [200, expect.objectContaining({ state: 'ok', first: 'DE:issue-1' })], [200, expect.objectContaining({ state: 'ok' })]],
  ])('%s', async (_what, writer, linearId, listed, shown) => {
    const { linearClient, uk } = workspaces([task(1, 'Pack the boxes', lola, '2026-11-08')]);
    uk.inactive.push(lola.id);
    const server = await start({ linearClient });
    const { rawStore, now } = server.h;
    const entry = (await rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, linearId, source: 'card', now: now.value }))!;
    if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { emailBy: BigInt(writer) } });
    else (rawStore as MemoryStore).register.set(entry.id, { ...entry, emailBy: writer });

    expect(await tasks(server, MEMBER)).toEqual(listed);
    expect(await taskOf(server, 'DE:issue-1', MEMBER)).toEqual(shown);
  });

  it('go to a member who is known in Linear, as to anyone else', async () => {
    const { linearClient } = workspaces([task(1, 'Pack the boxes', lola, '2026-11-08'), task(2, 'Pay the hall', bek, null)]);
    const server = await start({ linearClient });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, source: 'card', now: server.h.now.value });

    expect(await tasks(server, MEMBER)).toEqual([
      200,
      {
        state: 'ok',
        open: 1,
        late: 0,
        first: 'DE:issue-1',
        groups: [{ key: 'todo', tasks: [{ id: 'DE:issue-1', title: 'Pack the boxes', team: 'Operations', due: '2026-11-08', late: 0, status: 'todo', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-1', url: urlOf(1) }] }],
        done: 0,
        total: 1,
      },
    ]);
  });

  it('are refused to somebody without access', async () => {
    const { linearClient, de, uk } = workspaces([task(1, 'Pack the boxes', lola, null)]);
    const server = await start({ linearClient, statuses: [{ chatId: MEMBERS, userId: MEMBER, status: 'left' }] });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, source: 'card', now: server.h.now.value });

    expect(await tasks(server, MEMBER)).toEqual([403, { state: 'not_available' }]);
    expect(await settings(server, MEMBER)).toEqual([403, { state: 'not_available' }]);
    expect([...de.reads, ...uk.reads]).toEqual([]);
  });

  it('are late from the first minute of the Berlin day after the due date', async () => {
    const { linearClient } = workspaces([task(1, 'No day', amina, null), task(2, 'On the 8th', amina, '2026-11-08')], [task(3, 'On the 7th', amina, '2026-11-07', IT, 0)]);
    const server = await start({ linearClient });
    const counted = async (at: string): Promise<unknown> => {
      server.h.now.value = new Date(at);
      const [, { open, late }] = (await tasks(server)) as [number, { open: number; late: number }];
      return { open, late };
    };

    // 23:59 in Berlin.
    expect(await counted('2026-11-08T22:59:00.000Z')).toEqual({ open: 3, late: 1 });
    // Midnight.
    expect(await counted('2026-11-08T23:00:00.000Z')).toEqual({ open: 3, late: 2 });
  });

  it('are not listed at all when one workspace does not answer', async () => {
    const { linearClient, uk } = workspaces([task(1, 'Order the tea', amina, null)]);
    const server = await start({ linearClient });
    expect(await tasks(server)).toMatchObject([200, { state: 'ok', open: 1 }]);

    uk.listIssues = () => Promise.reject(new Error('Order the tea'));

    expect(await tasks(server)).toEqual([200, { state: 'down' }]);
  });

  it('tell a person nobody knows in Linear from one with nothing to do', async () => {
    const { linearClient } = workspaces([]);
    const server = await start({ linearClient });

    expect(await tasks(server, MEMBER)).toEqual([200, { state: 'none' }]);
    expect(await tasks(server)).toEqual(ok(0, 0));
  });

  it('are listed 500 at most, and all of them counted', async () => {
    const all = Array.from({ length: 501 }, (_, n) => task(n + 1, `Task ${n + 1}`, amina, '2026-11-01'));
    const { linearClient, de } = workspaces(all.slice(0, 500));
    const server = await start({ linearClient });
    const counted = async (): Promise<unknown> => {
      const [, { open, late, total, groups }] = (await tasks(server)) as [number, { open: number; late: number; total: number; groups: { tasks: { title: string }[] }[] }];
      const listed = groups.flatMap((group) => group.tasks);
      return { open, late, total, listed: listed.length, last: listed.at(-1)?.title };
    };

    expect(await counted()).toEqual({ open: 500, late: 500, total: 500, listed: 500, last: 'Task 500' });
    de.issues.push(all[500]!);
    expect(await counted()).toEqual({ open: 501, late: 501, total: 501, listed: 500, last: 'Task 500' });
  });

  it('carry the name of their workspace, Linear’s priority number, when they changed and their identifier', async () => {
    const users = [amina];
    const fakes = ['DE_IT', 'DE_OPS', 'UK_OPS', 'UK_EXEC', 'NEW_LAB'].map((label, n) => ({
      label,
      client: new FakeLinear({ users, issues: [task(n + 1, `Task ${n + 1}`, amina, `2026-11-1${n}`, OPERATIONS, 1, { priority: n, updatedAt: `2026-11-0${n + 1}T08:00:00.000Z` })] }),
    }));
    const server = await start({ linearClient: new WorkspaceLinearClient(fakes) });

    const [, { groups }] = (await tasks(server)) as [number, { groups: { tasks: Record<string, unknown>[] }[] }];

    expect(groups.flatMap((group) => group.tasks).map(({ workspace, priority, updatedAt, identifier }) => [workspace, priority, updatedAt, identifier])).toEqual([
      ['Germany Exec & IT', 0, '2026-11-01T08:00:00.000Z', 'T-1'],
      ['Germany', 1, '2026-11-02T08:00:00.000Z', 'T-2'],
      ['UK', 2, '2026-11-03T08:00:00.000Z', 'T-3'],
      ['UK Exec', 3, '2026-11-04T08:00:00.000Z', 'T-4'],
      ['NEW LAB', 4, '2026-11-05T08:00:00.000Z', 'T-5'],
    ]);
  });

  it('leave their number in the log and none of their words', async () => {
    const { linearClient, uk } = workspaces([task(1, 'Order the tea', amina, null)]);
    const server = await start({ linearClient });
    const logged = async (): Promise<string> => {
      server.h.logs.length = 0;
      await tasks(server);
      return server.h.logs.join('');
    };

    const listed = await logged();
    uk.listIssues = () => Promise.reject(new Error('Order the tea'));
    const down = await logged();

    expect(listed).toContain('"count":1');
    expect(down).toContain('tasks_fetch_failed');
    expect(listed + down).not.toMatch(/Order the tea|T-1|amina@/);
  });

  it('are given 60 times in ten minutes to one person', async () => {
    const server = await start({ linearClient: workspaces([]).linearClient });
    for (let n = 0; n < 60; n += 1) expect(await tasks(server)).toEqual(ok(0, 0));
    // Past the minute of the limit per address.
    server.h.now.value = new Date(server.h.now.value.getTime() + 61_000);

    expect(await tasks(server)).toEqual([429, { state: 'rate_limited', notice: 'limit' }]);
    expect(await tasks(server, BEK)).toEqual(ok(0, 0));
    expect(await settings(server)).toMatchObject([200, { reminders: 0 }]);
  });
});

describe('the My tasks row of the side menu', () => {
  const listed = async (server: Started, userId: number): Promise<[number, boolean | undefined]> => {
    const [status, body] = outcome(await call(server, 'conversations', {}, userId)) as [number, { tasks?: boolean }];
    return [status, body.tasks];
  };

  it('is told with the conversations to a person Linear knows and to one with no linked account, never to somebody without access', async () => {
    const { linearClient, de, uk } = workspaces([task(1, 'Order the tea', amina, null)]);
    const server = await start({ linearClient });

    const known = await listed(server, AMINA);
    const asked = [...de.reads, ...uk.reads];
    const again = await listed(server, AMINA);
    // No account is linked to them: the row is where they ask to be linked.
    const unlinked = await listed(server, MEMBER);
    server.h.tg.setStatus(MEMBERS, 700_700, 'left');
    const outsider = await listed(server, 700_700);

    expect({ known, again, unlinked, outsider, asked, after: [...de.reads, ...uk.reads] }).toEqual({
      known: [200, true],
      again: [200, true],
      unlinked: [200, true],
      outsider: [403, undefined],
      asked: ['listUsers', 'listUsers'],
      after: ['listUsers', 'listUsers'],
    });
  });

  it('is left out, and the list still answers, while Linear is silent', async () => {
    const { linearClient, de } = workspaces([]);
    const server = await start({ linearClient });
    de.listUsers = () => Promise.reject(new Error('down'));

    expect(await listed(server, AMINA)).toEqual([200, undefined]);
  });

  it('never holds the list on a Linear that does not answer: who was found before keeps the row, anybody else goes without', async () => {
    const { linearClient, de } = workspaces([]);
    const server = await start({ linearClient });
    const before = await listed(server, AMINA);
    // The users are read anew after ten minutes, and this time no answer comes.
    server.h.now.value = new Date(server.h.now.value.getTime() + 11 * 60_000);
    de.listUsers = () => new Promise(() => {});

    const kept = await listed(server, AMINA);
    const stranger = await listed(server, MEMBER);

    expect({ before, kept, stranger }).toEqual({ before: [200, true], kept: [200, true], stranger: [200, undefined] });
  });
});

describe('one task of a person', () => {
  const KEY = '11111111-1111-4111-8111-111111111111';

  it('lists the open tasks in their groups and the ones completed in the last 14 days, without those removed, canceled or somebody else’s', async () => {
    const { linearClient } = workspaces([
      task(1, 'Fix the roof', amina, '2026-11-06', OPERATIONS, 2, { priority: 1 }),
      task(2, 'Check the list', amina, null, OPERATIONS, 3),
      task(3, 'Buy cups', amina, '2026-11-12', IT, 0),
      task(4, 'Old idea', amina, null, OPERATIONS, 0),
      task(5, 'Canceled job', amina, null, OPERATIONS, 5),
      task(6, 'Trashed job', amina, '2026-11-01', OPERATIONS, 1, { trashed: true }),
      task(7, 'Archived job', amina, '2026-11-01', OPERATIONS, 1, { archivedAt: '2026-11-02T00:00:00.000Z' }),
      task(8, 'Bek job', bek, '2026-11-01', OPERATIONS, 1),
      task(9, 'Edge done', amina, null, OPERATIONS, 4, { updatedAt: '2026-10-25T12:00:00.000Z' }),
      task(10, 'Old done', amina, null, OPERATIONS, 4, { updatedAt: '2026-10-25T11:59:59.999Z' }),
      task(11, 'New done', amina, null, OPERATIONS, 4, { updatedAt: '2026-11-05T09:00:00.000Z' }),
    ]);
    const server = await start({ linearClient });

    expect(await tasks(server)).toEqual([
      200,
      {
        state: 'ok',
        open: 4,
        late: 1,
        first: 'DE:issue-1',
        groups: [
          { key: 'progress', tasks: [{ id: 'DE:issue-1', title: 'Fix the roof', team: 'Operations', due: '2026-11-06', late: 2, status: 'progress', urgent: true, workspace: 'DE', priority: 1, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-1', url: urlOf(1), mayDelete: true }] },
          { key: 'review', tasks: [{ id: 'DE:issue-2', title: 'Check the list', team: 'Operations', due: null, late: 0, status: 'review', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-2', url: urlOf(2), mayDelete: true }] },
          { key: 'todo', tasks: [{ id: 'DE:issue-3', title: 'Buy cups', team: 'Germany IT', due: '2026-11-12', late: 0, status: 'todo', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-3', url: urlOf(3), mayDelete: true }] },
          { key: 'backlog', tasks: [{ id: 'DE:issue-4', title: 'Old idea', team: 'Operations', due: null, late: 0, status: 'backlog', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-01T10:00:00.000Z', identifier: 'T-4', url: urlOf(4), mayDelete: true }] },
          {
            key: 'done',
            tasks: [
              { id: 'DE:issue-11', title: 'New done', team: 'Operations', due: null, late: 0, status: 'done', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-11-05T09:00:00.000Z', identifier: 'T-11', url: urlOf(11), mayDelete: true },
              { id: 'DE:issue-9', title: 'Edge done', team: 'Operations', due: null, late: 0, status: 'done', urgent: false, workspace: 'DE', priority: 0, updatedAt: '2026-10-25T12:00:00.000Z', identifier: 'T-9', url: urlOf(9), mayDelete: true },
            ],
          },
        ],
        done: 2,
        total: 6,
      },
    ]);
  });

  it('names the longest overdue task first, an urgent one before it, else one due today, else an urgent one, else none', async () => {
    const { linearClient, de } = workspaces([
      task(1, 'Old overdue', amina, '2026-11-01'),
      task(2, 'Latest overdue', amina, '2026-11-06'),
      task(3, 'Due today', amina, '2026-11-08'),
      { ...task(4, 'Urgent no date', amina, null), priority: 1 },
      { ...task(5, 'Plain no date', amina, null), priority: 2 },
    ]);
    const server = await start({ linearClient });
    const first = async (): Promise<string | null> => ((await tasks(server)) as [number, { first: string | null }])[1].first;

    expect(await first()).toBe('DE:issue-1');
    de.issues[1] = { ...task(2, 'Latest overdue', amina, '2026-11-06'), priority: 1 };
    expect(await first()).toBe('DE:issue-2');
    de.issues.splice(0, de.issues.length, task(3, 'Due today', amina, '2026-11-08'), { ...task(4, 'Urgent no date', amina, null), priority: 1 }, { ...task(5, 'Plain no date', amina, null), priority: 2 });
    expect(await first()).toBe('DE:issue-3');
    de.issues.splice(0, de.issues.length, { ...task(4, 'Urgent no date', amina, null), priority: 1 }, { ...task(5, 'Plain no date', amina, null), priority: 2 });
    expect(await first()).toBe('DE:issue-4');
    de.issues.splice(0, de.issues.length, { ...task(5, 'Plain no date', amina, null), priority: 2 });
    expect(await first()).toBeNull();
  });

  it('reads one task with its text cut at 10,000 characters, its team’s states on the board and its comments under their names', async () => {
    const opsStates: LinearState[] = [
      STATES['team-ops']![3]!,
      STATES['team-ops']![1]!,
      { id: 'ops-triage', name: 'Triage', type: 'triage', position: 0 },
      STATES['team-ops']![2]!,
      STATES['team-ops']![4]!,
      STATES['team-ops']![5]!,
    ];
    const de = new FakeLinear({
      users: [amina, bek, lola],
      states: { ...STATES, 'team-ops': opsStates },
      issues: [task(1, 'Fix the sign', amina, '2026-11-06', OPERATIONS, 2, { description: 'd'.repeat(10_005), priority: 2, labelIds: ['label-event'], labels: ['Event'] })],
      comments: {
        'issue-1': [
          { id: 'c1', body: 'RaisBobo, for Amina:\n\nLooked at it', createdAt: '2026-11-07T10:00:00.000Z', authorName: 'RaisBobo', own: true },
          { id: 'c2', body: 'Note from Telegram', createdAt: '2026-11-07T11:00:00.000Z', authorName: 'RaisBobo', own: true },
          { id: 'c3', body: 'Bek says hi', createdAt: '2026-11-07T12:00:00.000Z', authorName: 'Bek N.', own: false },
          { id: 'c4', body: 'Mail author', createdAt: '2026-11-07T13:00:00.000Z', authorName: null, own: false },
          { id: 'c5', body: 'RaisBobo, for Bek:\n\nWrong person', createdAt: '2026-11-07T14:00:00.000Z', authorName: 'RaisBobo', own: true },
          { id: 'c6', body: 'y'.repeat(10_002), createdAt: '2026-11-07T15:00:00.000Z', authorName: 'Bek N.', own: false },
        ],
      },
    });
    const server = await start({ linearClient: new WorkspaceLinearClient([{ label: 'DE', client: de }]) });

    expect(await taskOf(server, 'DE:issue-1')).toEqual([
      200,
      {
        state: 'ok',
        task: {
          id: 'DE:issue-1',
          title: 'Fix the sign',
          team: 'Operations',
          due: '2026-11-06',
          late: 2,
          status: 'progress',
          urgent: false,
          text: `${'d'.repeat(9_999)}…`,
          long: true,
          url: urlOf(1),
          priority: 2,
          labels: [{ id: 'DE:label-event', name: 'Event' }],
          mine: true,
          assignee: 'Amina',
          version: expect.stringMatching(/^[\w-]{43}$/) as string,
          states: [
            { id: 'DE:ops-todo', name: 'Todo', key: 'todo' },
            { id: 'DE:ops-progress', name: 'In Progress', key: 'progress' },
            { id: 'DE:ops-review', name: 'In Review', key: 'review' },
            { id: 'DE:ops-done', name: 'Done', key: 'done' },
          ],
          stateId: 'DE:ops-progress',
          mayDelete: true,
          comments: [
            { id: 'DE:c1', name: 'Amina', at: '2026-11-07T10:00:00.000Z', text: 'Looked at it' },
            { id: 'DE:c2', name: 'Rais', at: '2026-11-07T11:00:00.000Z', text: 'Note from Telegram' },
            { id: 'DE:c3', name: 'Bek N.', at: '2026-11-07T12:00:00.000Z', text: 'Bek says hi' },
            { id: 'DE:c4', name: null, at: '2026-11-07T13:00:00.000Z', text: 'Mail author' },
            { id: 'DE:c5', name: 'Bek', at: '2026-11-07T14:00:00.000Z', text: 'Wrong person' },
            { id: 'DE:c6', name: 'Bek N.', at: '2026-11-07T15:00:00.000Z', text: `${'y'.repeat(9_999)}…` },
          ],
        },
      },
    ]);
  });

  it('is refused for its board, for reading and for every change to anyone outside its team, as is an id that does not exist, also while the teams cannot be read', async () => {
    const { linearClient, de, uk } = workspaces([task(1, 'Amina task', amina, null)]);
    de.members['team-ops'] = ['amina', 'lola'];
    uk.members['team-ops'] = ['amina'];
    const server = await start({ linearClient });
    const asked = async (id: string, teamId: string): Promise<unknown[]> => [
      await boardOf(server, BEK, { teamId }),
      await taskOf(server, id, BEK),
      await setState(server, id, 'DE:ops-progress', BEK),
      await comment(server, id, KEY, 'Trying', BEK),
      await choices(server, { id }, BEK),
      await create(server, { id: KEY, team: teamId, title: 'Mine' }, BEK),
      await change(server, id, { stateId: 'DE:ops-progress' }, BEK),
      await change(server, id, { priority: 1 }, BEK),
      await change(server, id, { due: '2026-11-20' }, BEK),
      await change(server, id, { assignee: 'DE:amina' }, BEK),
      await change(server, id, { assignee: null }, BEK),
      await change(server, id, { labels: { added: ['DE:label-event'] } }, BEK),
      await change(server, id, { title: 'Mine', text: '', version: 'any' }, BEK),
    ];

    const refused = Array.from({ length: 13 }, () => REFUSED);
    expect(await asked('DE:issue-1', 'DE:team-ops')).toEqual(refused);
    expect(await asked('DE:issue-9', 'DE:team-hr')).toEqual(refused);
    expect(await taskOf(server, 42)).toEqual(REFUSED);
    // The team of the same id in another workspace, and the id without one.
    expect([await boardOf(server, BEK, { teamId: 'UK:team-ops' }), await boardOf(server, BEK, { teamId: 'team-ops' })]).toEqual([REFUSED, REFUSED]);
    // Two workspaces have a team OPS and none has XYZ, which nobody outside is told apart.
    expect([await taskOf(server, 'OPS-1', BEK), await taskOf(server, 'XYZ-1', BEK)]).toEqual([REFUSED, REFUSED]);
    // The owner of the register reaches every team, and no team that is not there.
    expect([await boardOf(server, AMINA, { teamId: 'DE:team-hr' }), await boardOf(server, AMINA, { teamId: 'nowhere' })]).toEqual([REFUSED, REFUSED]);
    // Past the minute of the limit per address, and the teams read before.
    server.h.now.value = new Date(server.h.now.value.getTime() + 11 * 60_000);
    de.userTeams = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK'));
    const down = Array.from({ length: 13 }, () => [200, { state: 'down' }]);
    expect(await asked('DE:issue-1', 'DE:team-ops')).toEqual(down);
    expect(await asked('DE:issue-9', 'DE:team-hr')).toEqual(down);
    expect(de.mutations).toEqual([]);
  });

  it('is what a link to it leads to for its own person, in the workspace the address names, and nothing for anyone else', async () => {
    const named = (n: number, title: string, who: typeof amina, workspace: string, due: string | null) =>
      task(n, title, who, due, OPERATIONS, 1, { identifier: `OPS-${n}`, url: `https://linear.app/${workspace}/issue/OPS-${n}/words` });
    const { linearClient } = workspaces(
      [named(1, 'Order the tea', amina, 'germany', '2026-11-08'), named(2, 'Pay the hall', bek, 'germany', null)],
      [named(1, 'Renew the domain', amina, 'britain', '2026-11-13')],
    );
    const server = await start({ linearClient });
    const at = async (url: unknown): Promise<unknown> => outcome(await call(server, 'link_target', { url }));

    expect(await at('https://linear.app/germany/issue/OPS-1/order-the-tea')).toEqual([200, { state: 'ok', kind: 'task', id: 'DE:issue-1', title: 'Order the tea', line: 'OPS-1, due today', status: 'todo' }]);
    expect(await at('https://linear.app/britain/issue/OPS-1')).toEqual([200, { state: 'ok', kind: 'task', id: 'UK:issue-1', title: 'Renew the domain', line: 'OPS-1, due Fri 13 Nov', status: 'todo' }]);
    // Somebody else's, an unknown one, an unknown workspace and addresses that name no task are refused alike.
    for (const url of [
      'https://linear.app/germany/issue/OPS-2',
      'https://linear.app/germany/issue/OPS-9',
      'https://linear.app/elsewhere/issue/OPS-1',
      'https://linear.app/germany/issue/OPS',
      'https://linear.app/germany/view/OPS-1',
      'http://linear.app/germany/issue/OPS-1',
      'https://linear.app.example/germany/issue/OPS-1',
      'not an address',
      42,
    ]) {
      expect([url, await at(url)]).toEqual([url, REFUSED]);
    }
    expect(server.h.logs.join('')).not.toMatch(/OPS-1|Order the tea|germany|issue-1/);
  });

  it('of a team that is not its person’s is not written when it is given to somebody else between the check and the write', async () => {
    const { linearClient, de } = workspaces([task(1, 'Bek task', bek, null), task(2, 'Bek other', bek, null), task(3, 'Bek third', bek, null)]);
    de.members['team-ops'] = ['amina'];
    const server = await start({ linearClient });
    const original = de.getIssue.bind(de);
    const seen = new Map<string, number>();
    de.getIssue = async (id: string) => {
      const issue = await original(id);
      const count = (seen.get(id) ?? 0) + 1;
      seen.set(id, count);
      // The first read sees the task as the person's; the check before the write finds it given to somebody else.
      return issue !== null && count > 1 ? { ...issue, assigneeId: lola.id, assigneeName: lola.name, assigneeEmail: lola.email } : issue;
    };

    expect(await setState(server, 'DE:issue-1', 'DE:ops-progress', BEK)).toEqual(REFUSED);
    expect(await comment(server, 'DE:issue-2', KEY, 'Hello', BEK)).toEqual(REFUSED);
    expect(await change(server, 'DE:issue-3', { priority: 1 }, BEK)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('is not written when its person loses access between the check and the write', async () => {
    const { linearClient, de } = workspaces([task(1, 'Lola task', lola, null)]);
    const server = await start({ linearClient });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, source: 'card', now: server.h.now.value });
    const original = de.getIssue.bind(de);
    de.getIssue = (id: string) => {
      server.h.tg.setStatus(MEMBERS, MEMBER, 'left');
      return original(id);
    };

    for (const write of [() => setState(server, 'DE:issue-1', 'DE:ops-progress', MEMBER), () => comment(server, 'DE:issue-1', KEY, 'Hello', MEMBER), () => change(server, 'DE:issue-1', { priority: 1 }, MEMBER)]) {
      server.h.tg.setStatus(MEMBERS, MEMBER, 'member');
      expect(await write()).toEqual(REFUSED);
    }
    expect(de.mutations).toEqual([]);
  });

  it('is changed as often as a person can, 600 times an hour by one person, and opened 240 times', async () => {
    const { linearClient } = workspaces([task(1, 'Amina task', amina, null)]);
    const server = await start({ linearClient });
    const { now } = server.h;
    const began = now.value.getTime();
    const refused: unknown[] = [];
    for (let n = 0; n < 600; n += 1) {
      now.value = new Date(began + Math.floor(n / 50) * 60_000);
      const answer = await change(server, 'DE:issue-1', { priority: 0 });
      if ((answer as [number])[0] !== 200) refused.push(answer);
    }
    expect(refused).toEqual([]);
    now.value = new Date(began + 13 * 60_000);
    expect(await change(server, 'DE:issue-1', { priority: 1 })).toEqual([429, { state: 'rate_limited', notice: 'limit' }]);

    // Looks ask Linear too, which has one allowance an hour for everybody.
    for (const [look, times] of [[(n: number) => (n % 2 === 0 ? taskOf(server, 'DE:issue-1') : choices(server, { id: 'DE:issue-1' })), 240], [() => boardTeams(server), 120], [() => boardOf(server), 600]] as const) {
      const from = now.value.getTime() + 60_000;
      const answers: unknown[] = [];
      for (let n = 0; n <= times; n += 1) {
        now.value = new Date(from + Math.floor(n / 50) * 60_000);
        answers.push(((await look(n)) as [number])[0]);
      }
      expect(answers).toEqual([...Array.from({ length: times }, () => 200), 429]);
    }
  });

  it('adds one comment with the person’s prefix for a repeated key and trims the text', async () => {
    const { linearClient, de } = workspaces([task(1, 'Amina task', amina, null)]);
    const server = await start({ linearClient });

    expect(await comment(server, 'DE:issue-1', KEY, '  Hello team  ')).toEqual([200, { state: 'ok' }]);
    expect(await comment(server, 'DE:issue-1', KEY, '  Hello team  ')).toEqual([200, { state: 'ok' }]);
    expect(de.mutations).toEqual([{ method: 'addComment', args: ['issue-1', 'RaisBobo, for Amina:\n\nHello team'] }]);
    expect(de.sentIds).toEqual([KEY, KEY]);
    const logged = server.h.logs.join('');
    expect(logged).toContain('task_comment_added');
    expect(logged).not.toContain('Hello team');
    expect(logged).not.toContain('RaisBobo');
  });

  it('refuses a state of another team and moves to a state of its own team once, without a second write for the state it is in', async () => {
    const { linearClient, de } = workspaces([task(1, 'Move the boxes', amina, null, OPERATIONS, 1)]);
    const server = await start({ linearClient });

    expect(await setState(server, 'DE:issue-1', 'DE:it-progress')).toEqual(REFUSED);
    expect(await setState(server, 'DE:issue-1', 'DE:ops-canceled')).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
    expect(await setState(server, 'DE:issue-1', 'DE:ops-done')).toEqual(UNDOABLE);
    expect(await setState(server, 'DE:issue-1', 'DE:ops-done')).toEqual(DONE);
    expect(de.mutations).toEqual([{ method: 'updateIssue', args: ['issue-1', { stateId: 'ops-done' }] }]);
    const logged = server.h.logs.join('');
    expect(logged).toContain('task_state_set');
    expect(logged).not.toContain('Move the boxes');
    expect(logged).not.toContain('RaisBobo');
  });

  it('answers down for a failed read and unsure for a write that may have landed, logging the error code', async () => {
    const { linearClient, de } = workspaces([task(1, 'Amina task', amina, null, OPERATIONS, 1)]);
    const server = await start({ linearClient });
    const original = de.getIssue.bind(de);
    de.getIssue = () => Promise.reject(new LinearError('Linear answered HTTP 502', 'HTTP_502'));
    server.h.logs.length = 0;

    expect(await taskOf(server, 'DE:issue-1')).toEqual([200, { state: 'down' }]);
    const read = server.h.logs.join('');
    expect(read).toContain('task_failed');
    expect(read).toContain('"code":"HTTP_502"');

    de.getIssue = original;
    de.failOn.updateIssue = new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true });
    server.h.logs.length = 0;
    expect(await setState(server, 'DE:issue-1', 'DE:ops-progress')).toEqual([200, { state: 'unsure' }]);
    const write = server.h.logs.join('');
    expect(write).toContain('task_failed');
    expect(write).toContain('"code":"NETWORK"');
  });

  it('shows no e-mail address as the name of a comment’s author, and none in any answer', async () => {
    const { linearClient, de } = workspaces([task(1, 'Plain task', amina, null)]);
    de.comments['issue-1'] = [
      { id: 'c1', body: 'No address here', createdAt: '2026-11-07T10:00:00.000Z', authorName: 'amina@uzsu.example', own: false },
      { id: 'c2', body: 'RaisBobo, for Amina:\n\nMine', createdAt: '2026-11-07T11:00:00.000Z', authorName: 'RaisBobo', own: true },
    ];
    const server = await start({ linearClient });

    const replies = [
      await tasks(server),
      await taskOf(server, 'DE:issue-1'),
      await setState(server, 'DE:issue-1', 'DE:ops-progress'),
      await comment(server, 'DE:issue-1', KEY, 'Posted'),
      await choices(server, { id: 'DE:issue-1' }),
      await choices(server, { team: 'DE:team-ops' }),
      await createTeams(server),
    ];
    expect(JSON.stringify(replies)).not.toContain('@');
    const [, { task: shown }] = replies[1] as [number, { task: { comments: { name: string | null }[] } }];
    expect(shown.comments.map(({ name }) => name)).toEqual([null, 'Amina']);
  });
});

const bot: LinearUser = { id: 'bot', name: 'Deploy Bot', email: 'bot@apps.example', app: true };
const gone: LinearUser = { id: 'gone', name: 'Gone G.', email: 'gone@uzsu.example' };
const zara: LinearUser = { id: 'zara', name: 'zara.k90@uzsu.example', email: 'zara.k90@uzsu.example' };
const SIZE = { id: 'g-size', name: 'Size', single: true as const };
const EDIT_LABELS = {
  '*': [{ id: 'l-design', name: 'Design' }],
  'team-ops': [
    { id: 'l-old', name: 'Old', retired: true as const },
    { id: 'l-small', name: 'Small', group: SIZE },
    { id: 'l-large', name: 'Large', group: SIZE },
    { id: 'l-event', name: 'Event' },
  ],
  'team-it': [{ id: 'l-bug', name: 'Bug' }],
};
const NEW_ID = '55555555-5555-4555-8555-555555555555';

/** One workspace with a bot, a suspended account, a retired label and a group that takes one label. */
function edited(issues: LinearIssue[], extra: FakeLinearOptions = {}, label = 'DE'): { de: FakeLinear; linearClient: WorkspaceLinearClient } {
  const de = new FakeLinear({ users: [amina, bek, lola, bot, gone, zara], issues, labels: EDIT_LABELS, inactive: ['gone'], ...extra });
  return { de, linearClient: new WorkspaceLinearClient([{ label, client: de }]) };
}

const undoOf = (reply: unknown): string => (reply as [number, { undo: string }])[1].undo;
/** The version of the title and text, as the page reads it with the task. */
const versionOf = async (server: Started, id: string): Promise<string> => ((await taskOf(server, id)) as [number, { task: { version: string } }])[1].task.version;
/** Linear holds the task under the id the page sent, as the real one does; the fake numbers its own. */
const holds = (de: FakeLinear, id: string, title: string, assignee: LinearUser, team = OPERATIONS, extra: Partial<LinearIssue> = {}): void => void de.issues.push({ ...task(90, title, assignee, null, team, 1, extra), id });
const writes = (de: FakeLinear): unknown[] => de.mutations.map(({ method, args }) => (method === 'updateIssue' ? args[1] : args.at(-1)));
/** Changes the task in Linear right after the server read it for the `reads`-th time, as somebody else would. */
function changedAfter(de: FakeLinear, reads: number, apply: (issue: LinearIssue) => void): void {
  const original = de.getIssue.bind(de);
  let count = 0;
  de.getIssue = async (id: string) => {
    const read = await original(id);
    count += 1;
    if (count === reads) apply(de.issues[0]!);
    return read;
  };
}

describe('the changes of one task', () => {
  it('offer the states with Canceled, the labels that fit with their group and the active people of the team', async () => {
    const { linearClient } = edited([task(1, 'Paint the door', amina, '2026-11-20', OPERATIONS, 1, { priority: 2, labelIds: ['l-small'], labels: ['Small'] })]);
    const server = await start({ linearClient });

    expect(await choices(server, { id: 'DE:issue-1' })).toEqual([
      200,
      {
        state: 'ok',
        subTasks: 0,
        states: [
          { id: 'DE:ops-backlog', name: 'Backlog', key: 'backlog' },
          { id: 'DE:ops-todo', name: 'Todo', key: 'todo' },
          { id: 'DE:ops-progress', name: 'In Progress', key: 'progress' },
          { id: 'DE:ops-review', name: 'In Review', key: 'review' },
          { id: 'DE:ops-done', name: 'Done', key: 'done' },
          { id: 'DE:ops-canceled', name: 'Canceled', key: 'canceled' },
        ],
        labels: [
          { id: 'DE:l-design', name: 'Design' },
          { id: 'DE:l-small', name: 'Small', group: SIZE },
          { id: 'DE:l-large', name: 'Large', group: SIZE },
          { id: 'DE:l-event', name: 'Event' },
        ],
        members: [
          { id: 'DE:amina', name: 'Amina' },
          { id: 'DE:bek', name: 'Bek' },
          { id: 'DE:lola', name: 'Lola T.' },
          { id: 'DE:zara', name: 'Zara' },
        ],
        present: { stateId: 'DE:ops-todo', priority: 2, due: '2026-11-20', assigneeId: 'DE:amina', labels: [{ id: 'DE:l-small', name: 'Small' }] },
      },
    ]);
  });

  it.each<[string, number, LinearUser, Partial<Parameters<typeof start>[0]>]>([
    ['a leader', AMINA, amina, { register: LED }],
    ['an executive', BEK, bek, {}],
    ['an officer', MEMBER, lola, {}],
  ])('of an own task in a team that is not theirs leave out, for %s, its people and a new assignee, and nothing else', async (_rank, userId, user, options) => {
    const { linearClient, de } = edited([task(1, 'Paint the door', user, null)]);
    const others = [amina, bek, lola].filter(({ id }) => id !== user.id).map(({ id }) => id);
    de.members['team-ops'] = others;
    const server = await start({ linearClient, ...options });
    server.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, linearId: 'DE:lola', source: 'card', now: server.h.now.value });

    expect(await choices(server, { id: 'DE:issue-1' }, userId)).toMatchObject([200, { state: 'ok', members: [], present: { stateId: 'DE:ops-todo' } }]);
    expect(await change(server, 'DE:issue-1', { assignee: `DE:${others[0]!}` }, userId)).toEqual(REFUSED);
    expect(await change(server, 'DE:issue-1', { assignee: null }, userId)).toEqual(REFUSED);
    expect(await change(server, 'DE:issue-1', { priority: 2 }, userId)).toEqual(UNDOABLE);
    expect(writes(de)).toEqual([{ priority: 2 }]);
  });

  it('of an own task keep the status, priority and due date when the teams of its person cannot be read', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    const server = await start({ linearClient, register: LED });
    de.userTeams = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK'));

    const [status, sheet] = (await choices(server, { id: 'DE:issue-1' })) as [number, { state: string; members: unknown[]; states: { key: string }[] }];
    expect([status, sheet.state, sheet.members]).toEqual([200, 'ok', []]);
    expect(sheet.states.map(({ key }) => key)).toEqual(['backlog', 'todo', 'progress', 'review', 'done', 'canceled']);
    expect(await setState(server, 'DE:issue-1', 'DE:ops-progress')).toMatchObject([200, { state: 'ok' }]);
    expect(await change(server, 'DE:issue-1', { priority: 2 })).toEqual(UNDOABLE);
    expect(await change(server, 'DE:issue-1', { due: '2026-11-30' })).toMatchObject([200, { state: 'ok' }]);
    expect(writes(de).slice(0, 3)).toEqual([{ stateId: 'ops-progress' }, { priority: 2 }, { dueDate: '2026-11-30' }]);
  });

  it('give nothing to anybody once the team is lost right before the write', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    const server = await start({ linearClient, register: LED });
    const write = de.updateIssue.bind(de);
    de.updateIssue = (...args) => {
      de.members['team-ops'] = ['bek', 'lola'];
      return write(...args);
    };

    expect(await change(server, 'DE:issue-1', { assignee: 'DE:bek' })).toEqual(REFUSED);
    expect(de.issues[0]!.assigneeId).toBe('amina');
  });

  it('write one value a call and leave the log comment only for a new deadline or assignee', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    const server = await start({ linearClient });
    const version = await versionOf(server, 'DE:issue-1');

    for (const what of [
      { priority: 1 },
      { stateId: 'DE:ops-progress' },
      { labels: { added: ['DE:l-small'] } },
      { labels: { added: ['DE:l-large'], removed: ['DE:l-small'] } },
      { title: 'Paint both doors', text: 'Green', version },
      { due: '2026-11-20' },
      { due: null },
      { assignee: 'DE:bek' },
    ]) {
      expect(await change(server, 'DE:issue-1', what)).toMatchObject(DONE);
    }

    expect(writes(de)).toEqual([
      { priority: 1 },
      { stateId: 'ops-progress' },
      { addedLabelIds: ['l-small'] },
      { addedLabelIds: ['l-large'], removedLabelIds: ['l-small'] },
      { title: 'Paint both doors', description: 'Green' },
      { dueDate: '2026-11-20' },
      'Log: Amina asked to set the deadline to 2026-11-20. Done.',
      { dueDate: null },
      'Log: Amina asked to remove the deadline 2026-11-20. Done.',
      { assigneeId: 'bek' },
      'Log: Amina asked to reassign from Amina K. to Bek. Done.',
    ]);
  });

  it('write nothing for a value the task already has, nor for a body that asks for two changes or none', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, '2026-11-20', OPERATIONS, 1, { priority: 2, labelIds: ['l-event'], labels: ['Event'], description: 'Green' })]);
    const server = await start({ linearClient });

    for (const what of [{ stateId: 'DE:ops-todo' }, { priority: 2 }, { due: '2026-11-20' }, { assignee: 'DE:amina' }, { labels: { added: ['DE:l-event'], removed: ['DE:l-design'] } }, { title: 'Paint the door', text: 'Green', version: 'an older one' }]) {
      expect(await change(server, 'DE:issue-1', what)).toEqual(DONE);
    }
    for (const what of [{ priority: 1, due: null }, {}, { priority: 5 }, { priority: 1.5 }, { due: '2026-02-30' }, { title: 'No version', text: '' }, { title: ' ', text: 'Green', version: 'any' }]) {
      expect(await change(server, 'DE:issue-1', what)).toEqual([400, { state: 'bad_request' }]);
    }
    expect(de.mutations).toEqual([]);
  });

  it('keep a change whose log comment fails', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    de.failOn.addComment = new LinearError('Linear answered HTTP 502', 'HTTP_502');
    de.addComment = () => Promise.reject(new LinearError('Linear answered HTTP 502', 'HTTP_502'));
    const server = await start({ linearClient });

    expect(await change(server, 'DE:issue-1', { due: '2026-11-20' })).toEqual(UNDOABLE);
    expect(de.issues[0]!.dueDate).toBe('2026-11-20');
  });

  it('refuse a state, label or person of another team, a retired label, a suspended account, a bot and two labels of one group', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null, OPERATIONS, 1, { labelIds: ['l-small'], labels: ['Small'] })], {
      members: { 'team-ops': ['amina', 'bek', 'bot', 'gone'], 'team-it': ['amina', 'lola'] },
    });
    const server = await start({ linearClient });

    for (const what of [
      { stateId: 'DE:it-progress' },
      { assignee: 'DE:lola' },
      { assignee: 'DE:gone' },
      { assignee: 'DE:bot' },
      { labels: { added: ['DE:l-bug'] } },
      { labels: { added: ['DE:l-old'] } },
      { labels: { added: ['DE:l-large'] } },
    ]) {
      expect(await change(server, 'DE:issue-1', what)).toEqual(REFUSED);
    }
    expect(await change(server, 'DE:issue-1', { labels: { added: ['DE:l-small', 'DE:l-large'], removed: [] } })).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('do not add a label when another of its group arrives between the read and the write', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    const server = await start({ linearClient });
    changedAfter(de, 1, (issue) => Object.assign(issue, { labelIds: ['l-small'], labels: ['Small'] }));

    expect(await change(server, 'DE:issue-1', { labels: { added: ['DE:l-large'] } })).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('do not overwrite a text changed since the page read it, not even right before the write, and mind no other change of the task', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null, OPERATIONS, 1, { description: 'Green' })]);
    const server = await start({ linearClient });
    const rewrite = { title: 'Paint the door', text: 'Blue', version: await versionOf(server, 'DE:issue-1') };

    de.issues[0]!.description = 'Red';
    expect(await change(server, 'DE:issue-1', rewrite)).toEqual(CHANGED);
    de.issues[0]!.description = 'Green';
    changedAfter(de, 1, (issue) => Object.assign(issue, { description: 'Red' }));
    expect(await change(server, 'DE:issue-1', rewrite)).toEqual(CHANGED);
    expect(de.mutations).toEqual([]);
    // A priority changed meanwhile moves when the task changed, and nothing of the words.
    Object.assign(de.issues[0]!, { description: 'Green', priority: 1, updatedAt: '2026-11-02T10:00:00.000Z' });
    expect(await change(server, 'DE:issue-1', rewrite)).toEqual(UNDOABLE);
    expect(writes(de)).toEqual([{ description: 'Blue' }]);
  });

  it('rename a task whose text is longer than the page is given without cutting it, and take 10,000 characters of any script', async () => {
    const long = 'd'.repeat(10_005);
    const { linearClient, de } = edited([task(1, 'Long', amina, null, OPERATIONS, 1, { description: long }), task(2, 'Short', amina, null), task(3, 'Full', amina, null, OPERATIONS, 1, { description: 'd'.repeat(10_000) })]);
    const server = await start({ linearClient });
    const [, { task: shown }] = (await taskOf(server, 'DE:issue-1')) as [number, { task: { text: string; version: string } }];
    // The last length the app can change.
    expect(((await taskOf(server, 'DE:issue-3')) as [number, { task: object }])[1].task).not.toHaveProperty('long');
    const cyrillic = 'Ж'.repeat(10_000);

    expect(await change(server, 'DE:issue-1', { title: 'Renamed', text: shown.text, version: shown.version })).toEqual(UNDOABLE);
    expect(await change(server, 'DE:issue-1', { title: 'Renamed', text: 'Short now', version: await versionOf(server, 'DE:issue-1') })).toEqual([200, { state: 'long' }]);
    expect(await change(server, 'DE:issue-2', { title: 'Short', text: cyrillic, version: await versionOf(server, 'DE:issue-2') })).toEqual(UNDOABLE);
    expect(writes(de)).toEqual([{ title: 'Renamed' }, { description: cyrillic }]);
  });

  it('name a person Linear knows by their address only as Rais shows them in the log comment', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', { ...amina, name: amina.email }, null)]);
    const server = await start({ linearClient });

    expect(await change(server, 'DE:issue-1', { assignee: 'DE:zara' })).toMatchObject(DONE);
    expect(writes(de)).toEqual([{ assigneeId: 'zara' }, 'Log: Amina asked to reassign from Amina to Zara. Done.']);
  });

  it('are logged by their kind, with no word, name or id', async () => {
    const { linearClient } = edited([task(1, 'Secret plan', amina, null)]);
    const server = await start({ linearClient });
    server.h.logs.length = 0;

    await change(server, 'DE:issue-1', { labels: { added: ['DE:l-event'] } });
    const undo = undoOf(await change(server, 'DE:issue-1', { assignee: 'DE:bek' }));
    await takeBack(server, undo);

    const logged = server.h.logs.join('');
    expect(logged).toContain('"change":"labels","added":1,"removed":0');
    expect(logged).toContain('task_change_undone');
    for (const secret of [undo, 'Secret plan', 'Bek', 'uzsu.example', 'issue-1', 'l-event']) expect(logged).not.toContain(secret);
  });
});

describe('the board of a team', () => {
  const nobody = { assigneeId: null, assigneeName: null, assigneeEmail: null };
  /** Lola is a member of Operations with no rank in Rais, linked to her account. */
  async function member(issues: LinearIssue[], extra: FakeLinearOptions = {}): Promise<{ server: Started; de: FakeLinear }> {
    const { linearClient, de } = edited(issues, { members: { 'team-ops': ['bek', 'lola'], 'team-it': ['bek'] }, ...extra });
    const server = await start({ linearClient });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, linearId: 'DE:lola', source: 'card', now: server.h.now.value });
    return { server, de };
  }

  it('is whole for a member with no rank, in the columns of the team, with the own tasks marked and no address', async () => {
    const position = (at: number, extra: Partial<LinearState>): LinearState => ({ ...STATES['team-ops']![at]!, ...extra });
    // Linear counts the position within each type, so Done may stand before In Review by its number.
    const states = [position(4, { position: 3 }), position(3, { position: 1002 }), position(5, {}), { id: 'ops-duplicate', name: 'Duplicate', type: 'duplicate', position: 0 }, position(2, { position: 2 }), position(1, {}), position(0, {}), { id: 'ops-triage', name: 'Triage', type: 'triage', position: 9 }];
    const { server, de } = await member(
      [
        task(1, 'Pack the boxes', lola, '2026-11-09'),
        task(2, 'Pay the hall', bek, '2026-11-07', OPERATIONS, 2, { priority: 1, labelIds: ['l-event'], labels: ['Event'] }),
        task(3, 'Old idea', amina, null, OPERATIONS, 0, nobody),
        task(4, 'Canceled', bek, null, OPERATIONS, 5),
        task(5, 'Finished', { ...zara }, '2026-11-01', OPERATIONS, 4, { updatedAt: '2026-11-05T09:00:00.000Z' }),
        // Finished before the one above and edited after it.
        task(8, 'Finished first', bek, null, OPERATIONS, 4, { updatedAt: '2026-11-07T09:00:00.000Z' }),
        task(6, 'Finished long ago', bek, null, OPERATIONS, 4, { updatedAt: '2026-10-20T09:00:00.000Z' }),
        task(7, 'Elsewhere', bek, null, IT, 0),
      ],
      { states: { ...STATES, 'team-ops': states }, comments: { 'issue-2': [{ id: 'c1', body: 'Paid', createdAt: '2026-11-07T10:00:00.000Z', authorName: 'Bek N.', own: false }] } },
    );
    de.parents['issue-1'] = 'issue-2';
    de.completedAt['issue-8'] = '2026-11-03T09:00:00.000Z';

    expect([await boardTeams(server, MEMBER), await boardTeams(server, BEK), await boardTeams(server)]).toEqual([
      [200, { state: 'ok', teams: [{ id: 'DE:team-ops', name: 'Operations' }] }],
      [200, { state: 'ok', teams: [{ id: 'DE:team-it', name: 'Germany IT' }, { id: 'DE:team-ops', name: 'Operations' }] }],
      // The owner of the register, who is in neither.
      [200, { state: 'ok', teams: [{ id: 'DE:team-it', name: 'Germany IT' }, { id: 'DE:team-ops', name: 'Operations' }] }],
    ]);
    const shown = await boardOf(server, MEMBER);
    const at = '2026-11-01T10:00:00.000Z';
    expect(shown).toEqual([
      200,
      {
        state: 'ok',
        team: { id: 'DE:team-ops', name: 'Operations' },
        at: '2026-11-08T12:00:00.000Z',
        me: 'DE:lola',
        columns: [
          { id: 'DE:ops-triage', name: 'Triage', type: 'triage' },
          { id: 'DE:ops-backlog', name: 'Backlog', type: 'backlog' },
          { id: 'DE:ops-todo', name: 'Todo', type: 'unstarted' },
          { id: 'DE:ops-progress', name: 'In Progress', type: 'started' },
          { id: 'DE:ops-review', name: 'In Review', type: 'started' },
          { id: 'DE:ops-done', name: 'Done', type: 'completed' },
        ],
        tasks: [
          { id: 'DE:issue-2', ref: 'T-2', title: 'Pay the hall', stateId: 'DE:ops-progress', assignee: { id: 'DE:bek', name: 'Bek' }, due: '2026-11-07', late: true, priority: 1, labels: [{ id: 'DE:l-event', name: 'Event', color: '#EB5757' }], comments: 1, parts: { done: 0, total: 1 }, updatedAt: at },
          { id: 'DE:issue-1', ref: 'T-1', title: 'Pack the boxes', stateId: 'DE:ops-todo', assignee: { id: 'DE:lola', name: 'Lola T.' }, mine: true, due: '2026-11-09', priority: 0, labels: [], updatedAt: at },
          { id: 'DE:issue-3', ref: 'T-3', title: 'Old idea', stateId: 'DE:ops-backlog', assignee: null, due: null, priority: 0, labels: [], updatedAt: at },
          { id: 'DE:issue-5', ref: 'T-5', title: 'Finished', stateId: 'DE:ops-done', assignee: { id: 'DE:zara', name: 'Zara' }, due: '2026-11-01', priority: 0, labels: [], updatedAt: '2026-11-05T09:00:00.000Z' },
          { id: 'DE:issue-8', ref: 'T-8', title: 'Finished first', stateId: 'DE:ops-done', assignee: { id: 'DE:bek', name: 'Bek' }, due: null, priority: 0, labels: [], updatedAt: '2026-11-07T09:00:00.000Z' },
        ],
        done: { more: true },
        open: 3,
        late: 1,
        nobody: 1,
      },
    ]);
    // Nobody links this person to an account.
    server.h.tg.setStatus(MEMBERS, 700_700, 'member');
    expect(await boardTeams(server, 700_700)).toEqual([200, { state: 'nolink' }]);
  });

  it('lets a member with no rank change the task of a colleague, shows each change at once, and deletes nothing', async () => {
    const { server, de } = await member([task(1, 'Pay the hall', bek, null)], { states: { ...STATES, 'team-ops': [...STATES['team-ops']!, { id: 'ops-triage', name: 'Triage', type: 'triage', position: 9 }] } });
    const first = async (): Promise<Record<string, unknown>> => ((await boardOf(server, MEMBER)) as [number, { tasks: Record<string, unknown>[] }])[1].tasks[0]!;

    const [, { task: opened }] = (await taskOf(server, 'DE:issue-1', MEMBER)) as [number, { task: object }];
    expect(opened).toMatchObject({ title: 'Pay the hall', mine: false, assignee: 'Bek' });
    expect(await first()).toMatchObject({ stateId: 'DE:ops-todo', priority: 0 });
    // A column that My tasks does not offer.
    const undo = undoOf(await setState(server, 'DE:issue-1', 'DE:ops-triage', MEMBER));
    expect(await first()).toMatchObject({ stateId: 'DE:ops-triage' });
    expect(await takeBack(server, undo, MEMBER)).toEqual(DONE);
    expect(await first()).toMatchObject({ stateId: 'DE:ops-todo' });
    expect(await change(server, 'DE:issue-1', { priority: 1 }, MEMBER)).toEqual(UNDOABLE);
    expect(await first()).toMatchObject({ priority: 1 });
    expect(await comment(server, 'DE:issue-1', NEW_ID, 'Paid', MEMBER)).toEqual(DONE);
    expect(await first()).toMatchObject({ comments: 1 });
    expect(await change(server, 'DE:issue-1', { assignee: 'DE:lola' }, MEMBER)).toEqual(UNDOABLE);
    expect(await first()).toMatchObject({ assignee: { id: 'DE:lola' }, mine: true });
    const off = undoOf(await change(server, 'DE:issue-1', { assignee: null }, MEMBER));
    expect(await change(server, 'DE:issue-1', { assignee: null }, MEMBER)).toEqual(DONE);
    expect(await boardOf(server, MEMBER)).toMatchObject([200, { nobody: 1, tasks: [{ assignee: null }] }]);
    expect(await takeBack(server, off, MEMBER)).toEqual(DONE);
    expect(await boardOf(server, MEMBER)).toMatchObject([200, { nobody: 0, tasks: [{ assignee: { id: 'DE:lola' } }] }]);
    expect(await remove(server, 'DE:issue-1', 0, MEMBER)).toEqual(REFUSED);
    expect(writes(de)).toEqual([{ stateId: 'ops-triage' }, { stateId: 'ops-todo' }, { priority: 1 }, 'RaisBobo, for Lola:\n\nPaid', { assigneeId: 'lola' }, 'Log: Lola asked to reassign from Bek N. to Lola T. Done.', { assigneeId: null }, 'Log: Lola asked to remove the assignee Lola T. Done.', { assigneeId: 'lola' }, 'Log: Lola asked to assign Lola T. Done.']);
  });

  it('refuses every change once the membership ended or cannot be read, or the task went to another team, right before the send', async () => {
    const { server, de } = await member([task(1, 'Pay the hall', bek, null)]);
    const undo = undoOf(await change(server, 'DE:issue-1', { priority: 1 }, MEMBER));
    const version = await versionOf(server, 'DE:issue-1');
    de.mutations.length = 0;
    const [update, say, teams] = [de.updateIssue.bind(de), de.addComment.bind(de), de.userTeams.bind(de)];
    let happens = (): void => undefined;
    de.updateIssue = (...args) => (happens(), update(...args));
    de.addComment = (...args) => (happens(), say(...args));
    const all = async (): Promise<unknown[]> => {
      const answers: unknown[] = [];
      for (const send of [
        () => setState(server, 'DE:issue-1', 'DE:ops-progress', MEMBER),
        () => comment(server, 'DE:issue-1', NEW_ID, 'Paid', MEMBER),
        ...[{ priority: 3 }, { due: '2026-11-20' }, { assignee: 'DE:lola' }, { assignee: null }, { labels: { added: ['DE:l-event'] } }, { title: 'Mine', text: '', version }].map((what) => () => change(server, 'DE:issue-1', what, MEMBER)),
        () => takeBack(server, undo, MEMBER),
      ]) {
        de.members['team-ops'] = ['bek', 'lola'];
        de.issues[0]!.team = OPERATIONS;
        de.userTeams = teams;
        answers.push(await send());
      }
      return answers;
    };

    happens = () => void (de.userTeams = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK')));
    expect(await all()).toEqual(Array.from({ length: 9 }, () => [200, { state: 'down' }]));
    happens = () => void (de.members['team-ops'] = ['bek']);
    expect(await all()).toEqual(Array.from({ length: 9 }, () => REFUSED));
    // Lola is still in Operations, and the task is not.
    happens = () => void (de.issues[0]!.team = IT);
    expect(await all()).toEqual(Array.from({ length: 9 }, () => REFUSED));
    expect(de.mutations).toEqual([]);

    // What is kept of an account that a fresh look finds no more opens no board either.
    Object.assign(de.issues[0]!, { team: OPERATIONS, assigneeId: 'lola', assigneeName: lola.name, assigneeEmail: lola.email });
    expect(await boardOf(server, BEK)).toMatchObject([200, { state: 'ok' }]);
    de.users.splice(de.users.findIndex(({ id }) => id === 'bek'), 1);
    expect(await change(server, 'DE:issue-1', { priority: 2 }, BEK)).toEqual(REFUSED);
    expect(await boardOf(server, BEK)).toEqual(REFUSED);
  });

  it('is read from Linear once for everybody within 30 seconds or longer by its cost, past that copy once in 5, within an allowance of the hour, and never from a read that a change overtook', async () => {
    const { server, de } = await member([task(1, 'Pay the hall', bek, null)]);
    const { now } = server.h;
    const began = now.value.getTime();
    const reads = (): number => de.reads.filter((name) => name === 'teamBoard').length;
    const original = de.teamBoard.bind(de);
    /** Holds the next read, made already, until it is let go. */
    const held = (): { made: Promise<void>; go: () => void } => {
      let go = (): void => undefined;
      let tell = (): void => undefined;
      const made = new Promise<void>((resolve) => (tell = resolve));
      const gate = new Promise<void>((resolve) => (go = resolve));
      de.teamBoard = async (...args) => {
        de.teamBoard = original;
        const read = await original(...args);
        tell();
        await gate;
        return read;
      };
      return { made, go };
    };

    const both = held();
    const answers = [boardOf(server, MEMBER), boardOf(server, BEK)];
    await both.made;
    await new Promise((resolve) => setTimeout(resolve, 100));
    both.go();
    expect((await Promise.all(answers)).map((answer) => (answer as [number, { me: string }])[1].me)).toEqual(['DE:lola', 'DE:bek']);
    expect(reads()).toBe(1);
    now.value = new Date(began + 4_999);
    await boardOf(server, MEMBER, { fresh: true });
    expect(reads()).toBe(1);
    now.value = new Date(began + 5_000);
    await boardOf(server, MEMBER, { fresh: true });
    await boardOf(server, BEK, { fresh: true });
    expect(reads()).toBe(2);
    now.value = new Date(began + 34_999);
    await boardOf(server, BEK);
    expect(reads()).toBe(2);

    now.value = new Date(began + 35_000);
    const old = held();
    const asked = boardOf(server, BEK);
    await old.made;
    await change(server, 'DE:issue-1', { priority: 1 }, MEMBER);
    old.go();
    await asked;
    expect(await boardOf(server, MEMBER)).toMatchObject([200, { tasks: [{ priority: 1 }] }]);
    expect(reads()).toBe(4);
    const lookedUp = de.reads.length;
    await boardOf(server, MEMBER);
    // A look at a copy asks Linear nothing at all.
    expect(de.reads.length).toBe(lookedUp);

    // Read less often the more it costs, and all boards together for a third of the points of an hour: the copy with its age is given meanwhile.
    {
      const { server, de } = await member([task(1, 'Pay the hall', bek, null), task(2, 'Renew', bek, null, IT)]);
      const { now } = server.h;
      const began = now.value.getTime();
      const minute = (n: number): void => void (now.value = new Date(began + n * 60_000));
      const read: string[] = [];
      const original = de.teamBoard.bind(de);
      de.teamBoard = (teamId, query) => (read.push(teamId), original(teamId, query));
      const at = async (body: object = {}): Promise<string> => ((await boardOf(server, BEK, body)) as [number, { at: string }])[1].at;

      // 25,000 points are five minutes, and a look past the copy is paid from 150,000 an hour.
      de.boardPoints = 25_000;
      for (let n = 0; n < 5; n += 1) {
        minute(n);
        await at();
      }
      expect(read).toHaveLength(1);
      for (let n = 5; n < 25; n += 1) {
        minute(n);
        await at({ fresh: true });
      }
      expect(read).toHaveLength(9);

      // One board that is changed all the time takes half of it, and the other one is still read.
      for (let n = 0; n < 40; n += 1) {
        now.value = new Date(began + 25 * 60_000 + n * 2_000);
        await change(server, 'DE:issue-1', { priority: 1 + (n % 2) }, MEMBER);
        await at();
      }
      expect(read).toHaveLength(20);
      minute(30);
      const old = await at({ fresh: true });
      expect(Date.parse(old)).toBeLessThan(began + 27 * 60_000);
      expect(await at({ teamId: 'DE:team-it' })).toBe(now.value.toISOString());
      for (let n = 0; n < 40; n += 1) {
        await change(server, 'DE:issue-2', { priority: 1 + (n % 2) }, BEK);
        await at({ teamId: 'DE:team-it' });
      }
      expect(read.length * de.boardPoints).toBe(900_000);
      // The last tenth is for a board without a copy.
      de.teams.push({ id: 'team-new', key: 'NEW', name: 'Newcomers' });
      minute(32);
      const newcomers = (): Promise<unknown> => boardOf(server, AMINA, { teamId: 'DE:team-new' });
      expect(await newcomers()).toMatchObject([200, { state: 'ok', at: now.value.toISOString() }]);

      // An hour on there is room again.
      minute(100);
      expect(await at()).toBe(now.value.toISOString());

      // What was sent counts, also when a later page failed.
      const whole = de.teamBoard.bind(de);
      de.teamBoard = (_teamId, { charge }) => (charge!(300_000), charge!(200_000), Promise.reject(new LinearError('Linear could not be reached', 'NETWORK')));
      expect(await newcomers()).toEqual([200, { state: 'down' }]);
      de.teamBoard = whole;
      expect(await newcomers()).toEqual([200, { state: 'down' }]);
      minute(161);
      expect(await newcomers()).toMatchObject([200, { state: 'ok' }]);
    }
  });

  it('is cut at 500 open tasks, and says so in the answer and the log', async () => {
    const { server } = await member(Array.from({ length: 501 }, (_, n) => task(n + 1, `Secret ${n + 1}`, bek, null)));

    expect(await boardOf(server, MEMBER)).toMatchObject([200, { open: 500, cut: true }]);
    expect(server.h.logs.join('')).toContain('"event":"board_cut","open":500');
    expect(server.h.logs.join('')).not.toMatch(/Secret|bek@|team-ops/);
  });
});

describe('taking a change back', () => {
  it('gives a task given away back to its person, once, up to 60 seconds later', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null), task(2, 'Print', amina, null)]);
    const server = await start({ linearClient });
    const { now } = server.h;
    const began = now.value.getTime();
    const first = undoOf(await change(server, 'DE:issue-1', { assignee: 'DE:bek' }));
    const second = undoOf(await change(server, 'DE:issue-2', { assignee: 'DE:bek' }));

    expect(await takeBack(server, first, BEK)).toEqual(REFUSED);
    now.value = new Date(began + 60_000);
    de.mutations.length = 0;
    expect(await takeBack(server, first)).toEqual(DONE);
    expect(writes(de)).toEqual([{ assigneeId: 'amina' }, 'Log: Amina asked to reassign from Bek N. to Amina. Done.']);
    // Given away again, so the task has the value the first change gave it once more.
    await change(server, 'DE:issue-1', { assignee: 'DE:bek' });
    expect(await takeBack(server, first)).toEqual(REFUSED);
    now.value = new Date(began + 60_001);
    expect(await takeBack(server, second)).toEqual(REFUSED);
    expect(de.issues[1]!.assigneeId).toBe('bek');
  });

  it('leaves a task with the person it was given to once its team is not theirs, be it at the press or right before the write', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null), task(2, 'Print', amina, null)]);
    const server = await start({ linearClient, register: LED });
    const inTeam = [...de.members['team-ops']!];
    const undos = [undoOf(await change(server, 'DE:issue-1', { assignee: 'DE:bek' })), undoOf(await change(server, 'DE:issue-2', { assignee: 'DE:bek' }))];
    const leave = (): void => void (de.members['team-ops'] = ['bek', 'lola']);

    leave();
    expect(await takeBack(server, undos[0])).toEqual(REFUSED);
    de.members['team-ops'] = inTeam;
    const write = de.updateIssue.bind(de);
    de.updateIssue = (...args) => {
      leave();
      return write(...args);
    };
    expect(await takeBack(server, undos[1])).toEqual(REFUSED);
    expect(de.issues.map(({ assigneeId }) => assigneeId)).toEqual(['bek', 'bek']);
  });

  it('gives back the old value of every kind of change, a move by task_state and nobody as the person included, and leaves a text somebody wrote since', async () => {
    const before = { priority: 2, labelIds: ['l-small'], labels: ['Small'], description: 'Green', assigneeId: null, assigneeName: null, assigneeEmail: null };
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, '2026-11-20', OPERATIONS, 2, before)]);
    const server = await start({ linearClient });
    const was = structuredClone(de.issues[0]!);
    const words = async () => ({ title: 'Paint both doors', text: 'Blue', version: await versionOf(server, 'DE:issue-1') });

    for (const changed of [
      () => change(server, 'DE:issue-1', { stateId: 'DE:ops-canceled' }),
      () => setState(server, 'DE:issue-1', 'DE:ops-done'),
      () => change(server, 'DE:issue-1', { priority: 1 }),
      () => change(server, 'DE:issue-1', { due: null }),
      () => change(server, 'DE:issue-1', { assignee: 'DE:bek' }),
      () => change(server, 'DE:issue-1', { labels: { added: ['DE:l-large', 'DE:l-event'], removed: ['DE:l-small'] } }),
      async () => change(server, 'DE:issue-1', await words()),
    ]) {
      const undo = undoOf(await changed());
      expect(de.issues[0]).not.toEqual(was);
      expect(await takeBack(server, undo)).toEqual(DONE);
      expect(de.issues[0]).toEqual(was);
    }

    const undo = undoOf(await change(server, 'DE:issue-1', await words()));
    de.issues[0]!.description = 'Red';
    expect(await takeBack(server, undo)).toEqual(REFUSED);
    expect(de.issues[0]).toMatchObject({ title: 'Paint both doors', description: 'Red' });

    // What somebody else changed between the first read and the write is what comes back.
    {
      const midway = { priority: 3, dueDate: '2026-11-25', labelIds: ['l-small', 'l-event'], labels: ['Small', 'Event'], state: STATES['team-ops']![2]!, assigneeId: 'lola', assigneeName: lola.name, assigneeEmail: lola.email };
      for (const send of [
        (server: Started) => change(server, 'DE:issue-1', { stateId: 'DE:ops-canceled' }),
        (server: Started) => setState(server, 'DE:issue-1', 'DE:ops-done'),
        (server: Started) => change(server, 'DE:issue-1', { priority: 1 }),
        (server: Started) => change(server, 'DE:issue-1', { due: null }),
        (server: Started) => change(server, 'DE:issue-1', { assignee: 'DE:bek' }),
        (server: Started) => change(server, 'DE:issue-1', { labels: { added: ['DE:l-large', 'DE:l-event'], removed: ['DE:l-small'] } }),
      ]) {
        const { linearClient, de } = edited([task(1, 'Paint the door', amina, '2026-11-20', OPERATIONS, 1, { priority: 2, labelIds: ['l-small'], labels: ['Small'] })]);
        const server = await start({ linearClient });
        changedAfter(de, 1, (issue) => Object.assign(issue, structuredClone(midway)));

        expect(await takeBack(server, undoOf(await send(server)))).toEqual(DONE);
        expect({ ...de.issues[0]!, labelIds: de.issues[0]!.labelIds!.toSorted(), labels: de.issues[0]!.labels!.toSorted() }).toMatchObject({ ...midway, labelIds: ['l-event', 'l-small'], labels: ['Event', 'Small'] });
      }

      // A label the change did not add, since it was there, and that somebody took off meanwhile is none of its own.
      const { linearClient, de } = edited([task(1, 'Paint the door', amina, null, OPERATIONS, 1, { labelIds: ['l-small', 'l-event'], labels: ['Small', 'Event'] })]);
      const server = await start({ linearClient });
      changedAfter(de, 1, (issue) => Object.assign(issue, { labelIds: ['l-small'], labels: ['Small'] }));
      const undo = undoOf(await change(server, 'DE:issue-1', { labels: { added: ['DE:l-event', 'DE:l-design'], removed: ['DE:l-small'] } }));
      expect(de.issues[0]!.labelIds).toEqual(['l-design']);
      expect(await takeBack(server, undo)).toEqual(DONE);
      expect(de.issues[0]!.labelIds).toEqual(['l-small']);
    }
  });

  it('drops the older undo once a newer change of that kind went through, so that it brings nothing old back', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null), task(2, 'Print', amina, null), task(3, 'Buy', amina, null)]);
    const server = await start({ linearClient });
    const cancel = { stateId: 'DE:ops-canceled' };

    // Canceled, moved on from the app and canceled again.
    const older = undoOf(await change(server, 'DE:issue-1', cancel));
    await change(server, 'DE:issue-1', { stateId: 'DE:ops-progress' });
    const newer = undoOf(await change(server, 'DE:issue-1', cancel));
    expect(await takeBack(server, older)).toEqual(REFUSED);
    expect(await takeBack(server, newer)).toEqual(DONE);
    expect(de.issues[0]!.state.name).toBe('In Progress');

    // Moved on by a page opened before, then canceled in Linear.
    const before = undoOf(await change(server, 'DE:issue-2', cancel));
    expect(await setState(server, 'DE:issue-2', 'DE:ops-progress')).toEqual(UNDOABLE);
    de.issues[1]!.state = STATES['team-ops']![5]!;
    expect(await takeBack(server, before)).toEqual(REFUSED);
    expect(de.issues[1]!.state.name).toBe('Canceled');

    // Given away, given back in Linear and given away again.
    const first = undoOf(await change(server, 'DE:issue-3', { assignee: 'DE:bek' }));
    Object.assign(de.issues[2]!, { assigneeId: 'amina', assigneeEmail: amina.email });
    const second = undoOf(await change(server, 'DE:issue-3', { assignee: 'DE:bek' }));
    expect(await takeBack(server, first)).toEqual(REFUSED);
    expect(await takeBack(server, second)).toEqual(DONE);
  });

  it('keeps no undo to ask again once a newer change went through while it was under way', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    const server = await start({ linearClient });
    const older = undoOf(await change(server, 'DE:issue-1', { stateId: 'DE:ops-canceled' }));
    const original = de.getIssue.bind(de);
    let newer = '';
    de.getIssue = async () => {
      de.getIssue = original;
      await change(server, 'DE:issue-1', { stateId: 'DE:ops-progress' });
      newer = undoOf(await change(server, 'DE:issue-1', { stateId: 'DE:ops-canceled' }));
      throw new LinearError('Linear answered HTTP 502', 'HTTP_502');
    };

    expect(await takeBack(server, older)).toEqual([200, { state: 'down' }]);
    expect(await takeBack(server, older)).toEqual(REFUSED);
    expect(await takeBack(server, newer)).toEqual(DONE);
    expect(de.issues[0]!.state.name).toBe('In Progress');
  });

  it('leaves a value somebody changed since, also right before the write', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null), task(2, 'Print', amina, null), task(3, 'Buy', amina, null)]);
    const server = await start({ linearClient });
    const given = undoOf(await change(server, 'DE:issue-1', { assignee: 'DE:bek' }));
    const canceled = undoOf(await change(server, 'DE:issue-2', { stateId: 'DE:ops-canceled' }));
    const raced = undoOf(await change(server, 'DE:issue-3', { assignee: 'DE:bek' }));
    Object.assign(de.issues[0]!, { assigneeId: 'lola', assigneeEmail: lola.email });
    de.issues[1]!.state = STATES['team-ops']![4]!;
    de.mutations.length = 0;

    expect(await takeBack(server, given)).toEqual(REFUSED);
    expect(await takeBack(server, canceled)).toEqual(REFUSED);
    const original = de.getIssue.bind(de);
    let reads = 0;
    de.getIssue = async (id: string) => {
      const read = await original(id);
      reads += 1;
      if (reads === 1) Object.assign(de.issues[2]!, { assigneeId: 'lola', assigneeEmail: lola.email });
      return read;
    };
    expect(await takeBack(server, raced)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('is refused to somebody who lost access meanwhile', async () => {
    const { linearClient, de } = edited([task(1, 'Lola task', lola, null)]);
    const server = await start({ linearClient });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, source: 'card', now: server.h.now.value });
    const undo = undoOf(await change(server, 'DE:issue-1', { assignee: 'DE:bek' }, MEMBER));
    server.h.tg.setStatus(MEMBERS, MEMBER, 'left');
    de.mutations.length = 0;

    expect(await takeBack(server, undo, MEMBER)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('can be asked again when Linear did not answer the first time', async () => {
    const { linearClient, de } = edited([task(1, 'Paint the door', amina, null)]);
    const server = await start({ linearClient });
    const undo = undoOf(await change(server, 'DE:issue-1', { assignee: 'DE:bek' }));
    de.failNext = new LinearError('Linear answered HTTP 502', 'HTTP_502');

    expect(await takeBack(server, undo)).toEqual([200, { state: 'down' }]);
    expect(await takeBack(server, undo)).toEqual(DONE);
    expect(de.issues[0]!.assigneeId).toBe('amina');
  });
});

describe('a new task from the page', () => {
  const wanted = { id: NEW_ID, team: 'DE:team-ops', title: 'Buy tea', priority: 2, assignee: 'DE:bek', due: '2026-11-20', labels: ['DE:l-event'], text: 'Green' };
  const TEAM_CHOICES = [
    { id: 'DE:team-ops', name: 'Operations', workspace: 'DE' },
    { id: 'DE:team-it', name: 'Germany IT', workspace: 'DE' },
  ];

  it('is made as a card makes it, in the to-do column, and once for a repeated id', async () => {
    const { linearClient, de } = edited([], { defaultStates: { 'team-ops': 'ops-backlog' } });
    const server = await start({ linearClient });

    expect(await createTeams(server)).toEqual([200, { state: 'ok', teams: TEAM_CHOICES }]);
    expect(await choices(server, { team: 'DE:team-ops' })).toMatchObject([200, { state: 'ok', present: { stateId: 'DE:ops-todo', priority: 0, due: null, assigneeId: 'DE:amina', labels: [] } }]);
    expect(await create(server, wanted)).toEqual([200, { state: 'ok', id: `DE:${NEW_ID}` }]);
    expect(await create(server, wanted)).toEqual([200, { state: 'ok', id: `DE:${NEW_ID}` }]);

    expect(de.mutations).toEqual([
      {
        method: 'createIssue',
        args: [{ teamId: 'team-ops', title: 'Buy tea', description: 'Green\n\nRequested by Amina through RaisBobo.', labelIds: ['l-event'], assigneeId: 'bek', dueDate: '2026-11-20', priority: 2, stateId: 'ops-todo' }],
      },
      { method: 'addComment', args: ['issue-OPS-101', 'Log: Amina asked to create this issue. Done.'] },
    ]);
    expect(de.sentIds).toEqual([NEW_ID, NEW_ID]);
    expect(await server.h.actionLog()).toEqual([{ telegramUserId: AMINA, kind: 'create_issue', linearIdentifier: 'OPS-101', outcome: 'done' }]);
  });

  it('is the person’s own when nobody else is named, and nobody’s when they say so, also for the owner outside the team', async () => {
    const { linearClient, de } = edited([], { members: { 'team-ops': ['bek'] } });
    const server = await start({ linearClient });

    await create(server, { id: NEW_ID, team: 'DE:team-ops', title: 'Mine' });
    await create(server, { id: '66666666-6666-4666-8666-666666666666', team: 'DE:team-ops', title: 'Open', assignee: null, stateId: 'DE:ops-backlog' });

    expect(de.mutations.filter(({ method }) => method === 'createIssue').map(({ args }) => args[0])).toEqual([
      { teamId: 'team-ops', title: 'Mine', description: 'Requested by Amina through RaisBobo.', assigneeId: 'amina', stateId: 'ops-todo' },
      { teamId: 'team-ops', title: 'Open', description: 'Requested by Amina through RaisBobo.', stateId: 'ops-backlog' },
    ]);
  });

  it('answers unsure when the answer was lost, and the same id then makes nothing twice', async () => {
    const { linearClient, de } = edited([]);
    const server = await start({ linearClient });
    de.loseNextAnswer = true;

    expect(await create(server, wanted)).toEqual([200, { state: 'unsure' }]);
    expect(await create(server, wanted)).toEqual([200, { state: 'ok', id: `DE:${NEW_ID}` }]);
    expect(de.mutations.filter(({ method }) => method === 'createIssue')).toHaveLength(1);
  });

  it('does not say the new words were saved when the task under its id differs in anything that was sent', async () => {
    const { linearClient, de } = edited([]);
    const server = await start({ linearClient });
    const asked = { ...wanted, stateId: 'DE:ops-todo' };
    // The answer to the first send is lost; Linear holds what it was given.
    de.loseNextAnswer = true;
    expect(await create(server, asked)).toEqual([200, { state: 'unsure' }]);
    const [made] = de.mutations.map(({ args }) => args[0] as { description: string; priority: number; dueDate: string; labelIds: string[] });
    holds(de, NEW_ID, 'Buy tea', bek, OPERATIONS, { description: made!.description, priority: made!.priority, dueDate: made!.dueDate, labelIds: made!.labelIds });
    de.mutations.length = 0;
    const exists = [200, { state: 'exists', id: `DE:${NEW_ID}` }];

    for (const other of [
      { title: 'Buy coffee' },
      { team: 'DE:team-it', assignee: null, labels: [], stateId: undefined },
      { text: 'Black' },
      { priority: 1 },
      { assignee: 'DE:amina' },
      { assignee: null },
      { due: '2026-11-21' },
      { due: null },
      { labels: [] },
      { labels: ['DE:l-event', 'DE:l-design'] },
      { stateId: 'DE:ops-backlog' },
    ]) {
      expect([other, await create(server, { ...asked, ...other })]).toEqual([other, exists]);
    }
    const saved = [200, { state: 'ok', id: `DE:${NEW_ID}` }];
    expect(await create(server, asked)).toEqual(saved);
    // No column was asked for, so the one it stands in by now is no difference.
    de.issues[0]!.state = STATES['team-ops']![2]!;
    expect(await create(server, wanted)).toEqual(saved);
    // Moved to another team since, and nothing else.
    de.issues[0]!.team = IT;
    expect(await create(server, wanted)).toEqual(exists);
    expect(de.mutations).toEqual([]);
  });

  it('is refused for a column, label, person or team it would not be offered, and for a title or id it cannot take', async () => {
    const { linearClient, de } = edited([], { members: { 'team-ops': ['amina', 'bek', 'bot', 'gone'], 'team-it': ['amina', 'lola'] } });
    const server = await start({ linearClient });

    for (const bad of [{ stateId: 'DE:ops-canceled' }, { stateId: 'DE:it-todo' }, { labels: ['DE:l-old'] }, { labels: ['DE:l-bug'] }, { labels: ['DE:l-small', 'DE:l-large'] }, { assignee: 'DE:lola' }, { assignee: 'DE:bot' }, { assignee: 'DE:gone' }, { team: 'DE:team-hr' }]) {
      expect(await create(server, { ...wanted, ...bad })).toEqual(REFUSED);
    }
    for (const bad of [{ title: '  ' }, { title: 'x'.repeat(201) }, { id: 'mine' }, { due: 'soon' }, { priority: 7 }]) {
      expect(await create(server, { ...wanted, ...bad })).toEqual([400, { state: 'bad_request' }]);
    }
    expect(de.mutations).toEqual([]);
  });

  it('is not made when its person loses access before the write', async () => {
    const { linearClient, de } = edited([]);
    const server = await start({ linearClient });
    const original = de.createIssue.bind(de);
    // Gone only once everything was read: what is left is the check right before the send.
    de.createIssue = (...sent) => {
      server.h.tg.setStatus(GROUP_ID, AMINA, 'left');
      return original(...sent);
    };

    expect(await create(server, wanted)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('is made by a member with no rank in their own teams, any number a day, and by nobody without a linked account', async () => {
    const { linearClient, de } = edited([], { members: { 'team-ops': ['amina'], 'team-it': ['lola', 'bek'] } });
    const server = await start({ linearClient });
    expect([await createTeams(server, MEMBER), await create(server, itTask(1), MEMBER)]).toEqual([[200, { state: 'ok', teams: [] }], REFUSED]);
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, linearId: 'DE:lola', source: 'card', now: server.h.now.value });

    expect(await createTeams(server, MEMBER)).toEqual([200, { state: 'ok', teams: [TEAM_CHOICES[1]] }]);
    expect(await create(server, { ...itTask(1), team: 'DE:team-ops' }, MEMBER)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
    for (let n = 1; n <= 21; n += 1) expect(await create(server, itTask(n), MEMBER)).toMatchObject([200, { state: 'ok' }]);
    expect(de.mutations[0]).toMatchObject({ method: 'createIssue', args: [{ teamId: 'team-it', assigneeId: 'lola', description: 'Requested by Lola through RaisBobo.' }] });
    // Out of the team right before the send.
    const make = de.createIssue.bind(de);
    de.createIssue = (...sent) => {
      de.members['team-it'] = ['bek'];
      return make(...sent);
    };
    expect(await create(server, itTask(22), MEMBER)).toEqual(REFUSED);
    expect(de.mutations.filter(({ method }) => method === 'createIssue')).toHaveLength(21);
  });

  /** A non-exec in the exec group, linked to Lola in Linear, a member of the IT team only. */
  async function officer(linearId: string | null = 'DE:lola'): Promise<{ server: Started; de: FakeLinear }> {
    const { linearClient, de } = edited([], { members: { 'team-ops': ['amina'], 'team-it': ['lola', 'bek'] } });
    const server = await start({ linearClient });
    server.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, ...(linearId === null ? {} : { linearId }), source: 'card', now: server.h.now.value });
    return { server, de };
  }
  const itTask = (n: number) => ({ id: `77777777-7777-4777-8777-${String(n).padStart(12, '0')}`, team: 'DE:team-it', title: `Task ${n}` });

  it('goes into an executive’s own teams only, and into every team for the owner', async () => {
    const { linearClient, de } = edited([], { members: { 'team-ops': ['amina'], 'team-it': ['bek'] } });
    const server = await start({ linearClient });

    expect(await createTeams(server, BEK)).toEqual([200, { state: 'ok', teams: [TEAM_CHOICES[1]] }]);
    expect([await choices(server, { team: 'DE:team-ops' }, BEK), await create(server, { ...wanted, assignee: null }, BEK)]).toEqual([REFUSED, REFUSED]);
    expect(await createTeams(server)).toEqual([200, { state: 'ok', teams: TEAM_CHOICES }]);
    expect(de.mutations).toEqual([]);
  });

  it('goes into an officer’s own teams only, for their members', async () => {
    const { server, de } = await officer();

    expect(await createTeams(server, MEMBER)).toEqual([200, { state: 'ok', teams: [TEAM_CHOICES[1]] }]);
    expect(await choices(server, { team: 'DE:team-ops' }, MEMBER)).toEqual(REFUSED);
    expect(await choices(server, { team: 'DE:team-it' }, MEMBER)).toMatchObject([200, { state: 'ok', members: [{ id: 'DE:bek' }, { id: 'DE:lola' }] }]);
    expect(await create(server, { ...itTask(1), team: 'DE:team-ops' }, MEMBER)).toEqual(REFUSED);
    expect(await create(server, { ...itTask(1), assignee: 'DE:amina' }, MEMBER)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
    expect(await create(server, { ...itTask(1), assignee: 'DE:bek' }, MEMBER)).toMatchObject([200, { state: 'ok' }]);
    expect(de.mutations[0]).toMatchObject({ method: 'createIssue', args: [{ teamId: 'team-it', assigneeId: 'bek', description: 'Requested by Lola through RaisBobo.' }] });
  });

  it('is none for an officer without a Linear account in the register', async () => {
    const { server, de } = await officer(null);

    expect(await createTeams(server, MEMBER)).toEqual([200, { state: 'ok', teams: [] }]);
    expect(await create(server, itTask(1), MEMBER)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);
  });

  it('has no limit of a day, and one sent again is not made twice', async () => {
    const { server, de } = await officer();
    for (let n = 1; n <= 20; n += 1) await server.h.rawStore.logAction({ at: server.h.now.value, telegramUserId: MEMBER, kind: 'create_issue', linearIdentifier: null, outcome: 'done' });

    expect(await create(server, itTask(21), MEMBER)).toMatchObject([200, { state: 'ok' }]);
    holds(de, itTask(21).id, itTask(21).title, lola, IT, { description: 'Requested by Lola through RaisBobo.' });
    expect(await create(server, itTask(21), MEMBER)).toEqual([200, { state: 'ok', id: `DE:${itTask(21).id}` }]);
    expect(de.mutations.filter(({ method }) => method === 'createIssue')).toHaveLength(1);
  });
});

/** The register of the deletion tests: Amina leads, Bek is an exec like any other, and nobody is the owner. */
const { owner: _owner, ...noOwner } = register;
const LED = { ...noOwner, leaders: [{ telegramId: AMINA, country: 'DE' as const }] };
/** A workspace of the country Amina leads. */
const german = (issues: LinearIssue[]) => edited(issues, {}, 'DE_OPS');
const LINE = 'Deleted by Amina through Rais, 8 Nov 2026';
const remove = async (server: Started, id: string, subTasks: unknown = 0, userId = AMINA): Promise<unknown> => outcome(await call(server, 'task_delete', { id, subTasks }, userId));
/** `left`: of the minute of a delete that an earlier press made. */
const removed = (undo: unknown, left?: number): unknown => [200, { state: 'ok', undo, ...(left === undefined ? {} : { left }) }];
/** The deletions of the Berlin day that count for this person. */
const counted = ({ h }: Started, userId = AMINA): Promise<number> => h.rawStore.countChanges({ telegramUserId: userId, since: new Date('2026-11-07T23:00:00.000Z'), kinds: ['delete_issue'] });
const loggedDeletion = ({ h }: Started, at: string, n: number): Promise<void> =>
  h.rawStore.logAction({ at: new Date(at), telegramUserId: AMINA, kind: 'delete_issue', linearIdentifier: null, outcome: 'done', writeId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
const trashedIn = (de: FakeLinear): string[] => de.issues.filter((issue) => issue.trashed === true).map((issue) => issue.id);
/** Does `then` once, right after the line about the deletion stands in Linear. */
function afterLine(de: FakeLinear, then: () => void): void {
  const original = de.addComment.bind(de);
  de.addComment = async (...args) => {
    const answer = await original(...args);
    de.addComment = original;
    then();
    return answer;
  };
}
/** A task with two sub-tasks and one below those. */
function family(): { de: FakeLinear; linearClient: WorkspaceLinearClient } {
  const made = german([task(1, 'Secret plan', amina, null), task(2, 'Paint', bek, null), task(3, 'Print', lola, null), task(4, 'Buy ink', bek, null), task(5, 'Other', amina, null)]);
  Object.assign(made.de.parents, { 'issue-2': 'issue-1', 'issue-3': 'issue-1', 'issue-4': 'issue-3' });
  return made;
}

/** A main task Amina asked for, nobody's, with a part each for Bek and Lola. */
async function several(leaders = LED.leaders, extra: { text?: string; lolaState?: number } = {}): Promise<{ server: Started; de: FakeLinear }> {
  const part = { parentId: 'issue-1' };
  const { de, linearClient } = german([
    { ...task(1, 'Hall', amina, null), assigneeId: null, assigneeName: null, assigneeEmail: null, description: extra.text ?? null },
    task(2, 'Hall', bek, null, OPERATIONS, 1, part),
    task(3, 'Hall', lola, null, OPERATIONS, extra.lolaState ?? 1, part),
  ]);
  Object.assign(de.parents, { 'issue-2': 'issue-1', 'issue-3': 'issue-1' });
  const server = await start({ linearClient, register: { ...LED, leaders } });
  await server.h.rawStore.addSharedTask({ issueId: 'DE_OPS:issue-1', askerId: AMINA, identifier: 'T-1', title: 'Hall', url: urlOf(1), passed: { title: 'Hall', dueDate: null, labelIds: [] }, createdAt: server.h.now.value });
  return { server, de };
}

const MAIN = 'DE_OPS:issue-1';

describe('deleting a task', () => {
  it('is offered to a leader on their own tasks, with the sub-tasks of all levels counted, and to no other exec', async () => {
    const { linearClient } = family();
    const server = await start({ linearClient, register: LED });
    const offered = async (id: string, userId: number): Promise<unknown> => {
      const [, { groups }] = (await tasks(server, userId)) as [number, { groups: { tasks: { id: string; mayDelete?: boolean }[] }[] }];
      const [, { task: shown }] = (await taskOf(server, id, userId)) as [number, { task: object }];
      const [, chosen] = (await choices(server, { id }, userId)) as [number, object];
      return { list: groups.flatMap((group) => group.tasks).find((each) => each.id === id)?.mayDelete, task: 'mayDelete' in shown, subTasks: (chosen as { subTasks?: number }).subTasks };
    };

    expect(await offered('DE_OPS:issue-1', AMINA)).toEqual({ list: true, task: true, subTasks: 3 });
    expect(await offered('DE_OPS:issue-2', BEK)).toEqual({ list: undefined, task: false, subTasks: undefined });
  });

  it('is a leader’s for the workspaces of their own country only', async () => {
    const linear = { de: new FakeLinear({ users: [amina], issues: [task(1, 'Mine', amina, null)] }), uk: new FakeLinear({ users: [amina], issues: [task(2, 'Paint', amina, null)] }) };
    const linearClient = new WorkspaceLinearClient([{ label: 'DE_OPS', client: linear.de }, { label: 'UK_OPS', client: linear.uk }]);
    const server = await start({ linearClient, register: { ...noOwner, leaders: [{ telegramId: AMINA, country: 'UK' }] } });
    const [, { groups }] = (await tasks(server)) as [number, { groups: { tasks: { id: string; mayDelete?: boolean }[] }[] }];
    const [, { task: shown }] = (await taskOf(server, 'DE_OPS:issue-1')) as [number, { task: object }];
    const [, chosen] = (await choices(server, { id: 'DE_OPS:issue-1' })) as [number, object];

    expect(groups.flatMap((group) => group.tasks).map(({ id, mayDelete }) => [id, mayDelete])).toEqual([
      ['DE_OPS:issue-1', undefined],
      ['UK_OPS:issue-2', true],
    ]);
    expect(['mayDelete' in shown, 'subTasks' in chosen]).toEqual([false, false]);
    expect(await remove(server, 'DE_OPS:issue-1')).toEqual(REFUSED);
    expect(linear.de.mutations).toEqual([]);
    expect(await remove(server, 'UK_OPS:issue-2')).toEqual(removed(ANY_UNDO));
  });

  it('leaves the other choices of the task standing when its sub-tasks cannot be counted', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null)]);
    const server = await start({ linearClient, register: LED });
    de.listPartsOf = () => Promise.reject(new LinearError('Linear answered HTTP 502', 'HTTP_502'));

    const [status, body] = (await choices(server, { id: 'DE_OPS:issue-1' })) as [number, object];

    expect([status, body]).toMatchObject([200, { state: 'ok', present: { stateId: 'DE_OPS:ops-todo', due: null } }]);
    expect(body).not.toHaveProperty('subTasks');
  });

  it('leaves a line in Linear first, then moves the task and its sub-tasks to the trash and out of the lists', async () => {
    const { linearClient, de } = family();
    // One in the trash, with one below it, and one in the archive are not counted.
    de.issues.push(task(6, 'Old draft', amina, null, OPERATIONS, 1, { trashed: true }), task(7, 'Its note', amina, null, OPERATIONS, 3), task(8, 'Last year', amina, null, OPERATIONS, 3, { archivedAt: '2026-01-10T09:00:00.000Z' }));
    Object.assign(de.parents, { 'issue-6': 'issue-1', 'issue-7': 'issue-6', 'issue-8': 'issue-1' });
    const server = await start({ linearClient, register: LED });
    server.h.logs.length = 0;

    expect(await remove(server, 'DE_OPS:issue-1', 3)).toEqual(removed(ANY_UNDO));

    expect(de.mutations).toEqual([
      { method: 'addComment', args: ['issue-1', LINE] },
      { method: 'deleteIssue', args: ['issue-1'] },
    ]);
    expect(trashedIn(de)).toEqual(expect.arrayContaining(['issue-1', 'issue-2', 'issue-3', 'issue-4']));
    expect(trashedIn(de)).not.toContain('issue-5');
    expect(await tasks(server)).toMatchObject([200, { open: 1 }]);
    expect(await counted(server)).toBe(1);
    const logged = server.h.logs.join('');
    expect(logged).toContain('"event":"task_deleted","subTasks":3');
    for (const secret of ['Secret plan', 'Amina', 'uzsu.example', 'issue-1']) expect(logged).not.toContain(secret);
  });

  it('is refused to an exec who is no leader, for a task of somebody else, and to a leader who left the exec group', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null), task(2, 'Paint', bek, null), task(3, 'Binned', bek, null, OPERATIONS, 1, { trashed: true })]);
    const server = await start({ linearClient, register: LED, statuses: [{ chatId: MEMBERS, userId: AMINA, status: 'member' }] });

    expect(await remove(server, 'DE_OPS:issue-2', 0, BEK)).toEqual(REFUSED);
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual(REFUSED);
    // Somebody else's in the trash is not told apart from any other.
    expect(await remove(server, 'DE_OPS:issue-3')).toEqual(REFUSED);
    expect(await remove(server, 'nowhere')).toEqual(REFUSED);
    server.h.tg.setStatus(GROUP_ID, AMINA, 'left');
    expect(await remove(server, 'DE_OPS:issue-1')).toEqual(REFUSED);
    expect(await tasks(server)).toMatchObject([200, { state: 'ok', open: 1 }]);
    expect(de.mutations).toEqual([]);
  });

  it.each<[string, (server: Started, mine: LinearIssue) => void]>([
    ['the right is lost', (server) => server.h.tg.setStatus(GROUP_ID, AMINA, 'left')],
    ['the task is given away', (_server, mine) => void Object.assign(mine, { assigneeId: bek.id, assigneeName: bek.name, assigneeEmail: bek.email })],
  ])('stops when %s between the line and the delete, and says so in Linear', async (_name, happens) => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null)]);
    const server = await start({ linearClient, register: LED, statuses: [{ chatId: MEMBERS, userId: AMINA, status: 'member' }] });
    afterLine(de, () => happens(server, de.issues[0]!));

    expect(await remove(server, 'DE_OPS:issue-1')).toEqual(REFUSED);

    expect(writes(de)).toEqual([LINE, 'Not deleted']);
    expect(trashedIn(de)).toEqual([]);
    expect(await counted(server)).toBe(0);
  });

  it('asks again when the number of sub-tasks is another one, also right before the delete', async () => {
    const { linearClient, de } = family();
    const server = await start({ linearClient, register: LED });

    expect(await remove(server, 'DE_OPS:issue-1', 2)).toEqual([200, { state: 'subtasks', count: 3 }]);
    expect(await remove(server, 'DE_OPS:issue-1', null)).toEqual([400, { state: 'bad_request' }]);
    expect(de.mutations).toEqual([]);
    afterLine(de, () => Object.assign(de.parents, { 'issue-5': 'issue-4' }));
    expect(await remove(server, 'DE_OPS:issue-1', 3)).toEqual([200, { state: 'subtasks', count: 4 }]);

    expect(trashedIn(de)).toEqual([]);
    expect(await counted(server)).toBe(0);
  });

  it('deletes nothing when the line cannot be written', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null)]);
    const server = await start({ linearClient, register: LED });
    de.addComment = () => Promise.reject(new LinearError('commentCreate was not successful', 'REJECTED'));

    expect(await remove(server, 'DE_OPS:issue-1')).toEqual([200, { state: 'down' }]);

    expect(de.mutations).toEqual([]);
    // Linear may hold a line whose answer was lost, so the next one says how it ended.
    const lines: string[] = [];
    de.addComment = (_id, body) => {
      lines.push(body);
      return lines.length === 1 ? Promise.reject(new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true })) : Promise.resolve('added');
    };
    expect(await remove(server, 'DE_OPS:issue-1')).toEqual([200, { state: 'down' }]);
    expect(lines).toEqual([LINE, 'Not deleted']);
    expect(trashedIn(de)).toEqual([]);
    expect(await counted(server)).toBe(0);
  });

  it('ends for the Berlin day with the tenth, counted in the database, and an undo gives one back', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null), task(2, 'Paint', amina, null), task(3, 'Print', amina, null)]);
    const server = await start({ linearClient, register: LED });
    // One in the last second of the day before, and nine of today that this server never saw.
    await loggedDeletion(server, '2026-11-07T22:59:59.000Z', 0);
    for (let n = 1; n <= 9; n += 1) await loggedDeletion(server, '2026-11-07T23:00:00.000Z', n);

    const undo = undoOf(await remove(server, 'DE_OPS:issue-1'));
    expect(trashedIn(de)).toEqual(['issue-1']);
    de.mutations.length = 0;
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual([200, { state: 'limit' }]);
    expect(de.mutations).toEqual([]);
    expect(await takeBack(server, undo)).toEqual(DONE);
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual(removed(ANY_UNDO));
    expect(await remove(server, 'DE_OPS:issue-3')).toEqual([200, { state: 'limit' }]);
    server.h.now.value = new Date('2026-11-08T23:00:00.000Z');
    expect(await remove(server, 'DE_OPS:issue-3')).toEqual(removed(ANY_UNDO));
  });

  it('happens once and counts once for two devices and a second press', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null)]);
    const server = await start({ linearClient, register: LED });

    // The second device presses while the line of the first is on its way, and gets every chance to overtake it.
    let second: Promise<unknown> = Promise.resolve();
    const original = de.addComment.bind(de);
    de.addComment = async (...args) => {
      de.addComment = original;
      let admitted = false;
      server.h.tg.onCall = () => void (admitted = true);
      second = remove(server, 'DE_OPS:issue-1');
      await vi.waitFor(() => expect(admitted).toBe(true));
      for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
      return original(...args);
    };
    const one = await remove(server, 'DE_OPS:issue-1');
    const two = await second;
    expect(one).toEqual(removed(ANY_UNDO));
    expect(two).toEqual(removed(undoOf(one), 60_000));
    expect(await remove(server, 'DE_OPS:issue-1')).toEqual(two);

    expect(writes(de)).toEqual([LINE, 'issue-1']);
    expect(await counted(server)).toBe(1);
  });

  it('gives up the undo of an earlier deletion of the same task', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null)]);
    const server = await start({ linearClient, register: LED });
    const first = undoOf(await remove(server, 'DE_OPS:issue-1'));
    // Somebody brings it back in Linear.
    Object.assign(de.issues[0]!, { trashed: false, archivedAt: null });

    const second = undoOf(await remove(server, 'DE_OPS:issue-1'));

    expect(second).not.toBe(first);
    expect(await remove(server, 'DE_OPS:issue-1')).toEqual(removed(second, 60_000));
    expect(await takeBack(server, first)).toEqual(REFUSED);
    expect(trashedIn(de)).toEqual(['issue-1']);
    expect(await takeBack(server, second)).toEqual(DONE);
  });

  it('says that somebody else deleted it, also when that happens right before the delete', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null, OPERATIONS, 1, { trashed: true, archivedAt: '2026-11-08T09:00:00.000Z' }), task(2, 'Paint', amina, null)]);
    const server = await start({ linearClient, register: LED });

    expect(await remove(server, 'DE_OPS:issue-1')).toEqual([200, { state: 'gone' }]);
    afterLine(de, () => Object.assign(de.issues[1]!, { trashed: true }));
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual([200, { state: 'gone' }]);

    expect(de.mutations.filter(({ method }) => method === 'deleteIssue')).toEqual([]);
    expect(await counted(server)).toBe(0);
  });

  it('reads the task again when the answer to the delete is lost, and says what is known', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null), task(2, 'Paint', amina, null), task(3, 'Print', amina, null)]);
    const server = await start({ linearClient, register: LED });
    const lost = new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true });

    // It went through.
    afterLine(de, () => void (de.loseNextAnswer = true));
    expect(await remove(server, 'DE_OPS:issue-1')).toEqual(removed(ANY_UNDO));
    expect(await counted(server)).toBe(1);
    // It did not.
    de.failOn.deleteIssue = lost;
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual([200, { state: 'down' }]);
    expect(de.comments['issue-2']!.map(({ body }) => body)).toEqual([LINE, 'Not deleted']);
    expect(await counted(server)).toBe(1);
    // It went through and cannot be read: the next press finds it in the trash.
    const original = de.deleteIssue.bind(de);
    de.deleteIssue = async (...args) => {
      await original(...args);
      de.failNext = new LinearError('Linear answered HTTP 502', 'HTTP_502');
      throw lost;
    };
    expect(await remove(server, 'DE_OPS:issue-3')).toEqual([200, { state: 'unsure' }]);
    expect(await counted(server)).toBe(2);
    // Taking it back ends a minute after the first press, not after the one that found it.
    const pressed = server.h.now.value.getTime();
    server.h.now.value = new Date(pressed + 59_000);
    const found = await remove(server, 'DE_OPS:issue-3');
    expect(found).toEqual(removed(ANY_UNDO, 1000));
    const undo = undoOf(found);
    expect(await counted(server)).toBe(2);
    server.h.now.value = new Date(pressed + 60_001);
    expect(await takeBack(server, undo)).toEqual(REFUSED);
    server.h.now.value = new Date(pressed + 60_000);
    expect(await takeBack(server, undo)).toEqual(DONE);
    expect(trashedIn(de)).toEqual(['issue-1']);

    // Once found, it is sure: brought back in Linear and deleted anew, both deletions count.
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual([200, { state: 'unsure' }]);
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual(removed(ANY_UNDO, 60_000));
    Object.assign(de.issues[1]!, { trashed: false, archivedAt: null });
    de.deleteIssue = original;
    expect(await remove(server, 'DE_OPS:issue-2')).toEqual(removed(ANY_UNDO));
    expect(await counted(server)).toBe(3);
  });

  it('is taken back with its sub-tasks by the same person, once, up to 60 seconds later', async () => {
    const { linearClient, de } = family();
    const server = await start({ linearClient, register: { ...LED, leaders: [...LED.leaders, { telegramId: BEK, country: 'DE' }] } });
    const { now } = server.h;
    const began = now.value.getTime();
    const undo = undoOf(await remove(server, 'DE_OPS:issue-1', 3));
    const other = undoOf(await remove(server, 'DE_OPS:issue-5'));
    de.mutations.length = 0;

    expect(await takeBack(server, undo, BEK)).toEqual(REFUSED);
    expect(trashedIn(de)).toHaveLength(5);
    now.value = new Date(began + 60_000);
    expect(await Promise.all([takeBack(server, undo), takeBack(server, undo)])).toEqual([DONE, REFUSED]);
    expect(trashedIn(de)).toEqual(['issue-5']);
    expect(de.mutations).toEqual([
      { method: 'restoreIssue', args: ['issue-1'] },
      { method: 'addComment', args: ['issue-1', 'Restored by Amina through Rais'] },
    ]);
    now.value = new Date(began + 60_001);
    expect(await takeBack(server, other)).toEqual(REFUSED);
    expect(trashedIn(de)).toEqual(['issue-5']);
  });

  it('leaves in the trash, when taken back, the sub-tasks that were there before', async () => {
    const { linearClient, de } = family();
    const server = await start({ linearClient, register: LED });
    for (const old of [de.issues[2]!, de.issues[3]!]) Object.assign(old, { trashed: true, archivedAt: '2026-11-01T09:00:00.000Z' });

    expect(await takeBack(server, undoOf(await remove(server, 'DE_OPS:issue-1', 1)))).toEqual(DONE);
    expect(trashedIn(de)).toEqual(['issue-3', 'issue-4']);

    // The task is back all the same when that second step fails.
    const undo = undoOf(await remove(server, 'DE_OPS:issue-1', 1));
    de.failOn.deleteIssue = new LinearError('Linear answered HTTP 502', 'HTTP_502');
    server.h.logs.length = 0;
    expect(await takeBack(server, undo)).toEqual(DONE);
    expect(trashedIn(de)).toEqual([]);
    expect(server.h.logs.join('')).toContain('task_trash_again_failed');

    // One of them was brought back in Linear and moved below another task before Undo: it stays there. The other goes back.
    delete de.failOn.deleteIssue;
    Object.assign(de.parents, { 'issue-4': 'issue-2' });
    for (const old of [de.issues[2]!, de.issues[3]!]) Object.assign(old, { trashed: true, archivedAt: '2026-11-01T09:00:00.000Z' });
    const moved = undoOf(await remove(server, 'DE_OPS:issue-1', 1));
    Object.assign(de.issues[2]!, { trashed: false, archivedAt: null });
    Object.assign(de.parents, { 'issue-3': 'issue-5' });
    expect(await takeBack(server, moved)).toEqual(DONE);
    expect(trashedIn(de)).toEqual(['issue-4']);
    Object.assign(de.parents, { 'issue-3': 'issue-1', 'issue-4': 'issue-3' });

    // Somebody brought all of it back in Linear before Undo: it stays as they left it.
    for (const old of [de.issues[2]!, de.issues[3]!]) Object.assign(old, { trashed: true, archivedAt: '2026-11-01T09:00:00.000Z' });
    const left = undoOf(await remove(server, 'DE_OPS:issue-1', 1));
    for (const issue of de.issues) Object.assign(issue, { trashed: false, archivedAt: null });
    de.mutations.length = 0;
    expect(await takeBack(server, left)).toEqual(DONE);
    expect(trashedIn(de)).toEqual([]);
    expect(writes(de)).toEqual([]);
  });

  it('is not taken back by a leader who left the exec group meanwhile', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null), task(2, 'Paint', amina, null)]);
    const server = await start({ linearClient, register: LED, statuses: [{ chatId: MEMBERS, userId: AMINA, status: 'member' }] });
    const undo = undoOf(await remove(server, 'DE_OPS:issue-1'));
    server.h.tg.setStatus(GROUP_ID, AMINA, 'left');

    expect(await takeBack(server, undo)).toEqual(REFUSED);
    expect(trashedIn(de)).toEqual(['issue-1']);

    // Nor by one who leaves it at the last moment, as the task is read right before the restore.
    server.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    const last = undoOf(await remove(server, 'DE_OPS:issue-2'));
    const original = de.getIssueOrRemoved.bind(de);
    let reads = 0;
    de.getIssueOrRemoved = (id) => {
      reads += 1;
      if (reads === 2) server.h.tg.setStatus(GROUP_ID, AMINA, 'left');
      return original(id);
    };
    expect(await takeBack(server, last)).toEqual(REFUSED);
    expect(reads).toBe(2);
    expect(trashedIn(de)).toEqual(['issue-1', 'issue-2']);
  });

  it('can be taken back again when Linear did not answer the first time', async () => {
    const { linearClient, de } = german([task(1, 'Mine', amina, null), task(2, 'Paint', bek, null)]);
    const server = await start({ linearClient, register: LED });
    const undo = undoOf(await remove(server, 'DE_OPS:issue-1'));
    de.failOn.restoreIssue = new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true });

    expect(await takeBack(server, undo)).toEqual([200, { state: 'down' }]);
    expect(await takeBack(server, undo)).toEqual(DONE);
    expect(trashedIn(de)).toEqual([]);
    expect(await counted(server)).toBe(0);

    // The task came back, but neither the answer nor the read after it did: the old sub-task goes back at the second try.
    Object.assign(de.parents, { 'issue-2': 'issue-1' });
    Object.assign(de.issues[1]!, { trashed: true, archivedAt: '2026-11-01T09:00:00.000Z' });
    const again = undoOf(await remove(server, 'DE_OPS:issue-1'));
    const original = de.restoreIssue.bind(de);
    de.restoreIssue = async (...args) => {
      await original(...args);
      de.failNext = new LinearError('Linear answered HTTP 502', 'HTTP_502');
      throw new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true });
    };
    expect(await takeBack(server, again)).toEqual([200, { state: 'unsure' }]);
    expect(await takeBack(server, again)).toEqual(DONE);
    expect(trashedIn(de)).toEqual(['issue-2']);
  });
});

describe('deleting a task with a part that is not open to its person', () => {
  const HIDDEN = 'This task has parts you cannot see, so it cannot be deleted here.';

  it('is refused in the app without a number, before the question, at the press and right before the delete, and so is Undo', async () => {
    const { de, linearClient } = family();
    de.members['team-it'] = ['bek'];
    const server = await start({ linearClient, register: LED });
    const ID = 'DE_OPS:issue-1';
    // Two levels below, and of Bek.
    const lies = (team: typeof IT): void => void Object.assign(de.issues[3]!, { team });
    const refused = [200, { state: 'hidden', line: HIDDEN }];

    lies(IT);
    const [, chosen] = (await choices(server, { id: ID })) as [number, Record<string, unknown>];
    expect([chosen.refusal, 'subTasks' in chosen]).toEqual([HIDDEN, false]);
    // Asked with another number than there are, which would else be told.
    expect(await remove(server, ID, 0)).toEqual(refused);
    expect(de.mutations).toEqual([]);

    lies(OPERATIONS);
    afterLine(de, () => lies(IT));
    expect(await remove(server, ID, 3)).toEqual(refused);
    expect(trashedIn(de)).toEqual([]);

    // It moves while the right to delete is read for the last time.
    lies(OPERATIONS);
    const leads = server.h.app.access.leadership.bind(server.h.app.access);
    afterLine(de, () => {
      vi.spyOn(server.h.app.access, 'leadership').mockImplementationOnce((...args) => {
        lies(IT);
        return leads(...args);
      });
    });
    expect(await remove(server, ID, 3)).toEqual(refused);
    expect(trashedIn(de)).toEqual([]);

    lies(OPERATIONS);
    const undo = undoOf(await remove(server, ID, 3));
    const gone = trashedIn(de);
    lies(IT);
    expect(await takeBack(server, undo)).toEqual(REFUSED);
    expect([gone.includes('issue-1'), trashedIn(de)]).toEqual([true, gone]);
  });

  it('is refused for the main task of several people too, and Undo leaves a part that moves meanwhile in the trash and brings back the others', async () => {
    const { server, de } = await several();
    de.members['team-it'] = ['bek'];
    de.issues[2]!.team = IT;

    expect(await choices(server, { id: MAIN })).toMatchObject([200, { state: 'ok', refusal: HIDDEN }]);
    expect(await remove(server, MAIN, 2)).toEqual([200, { state: 'hidden', line: HIDDEN }]);
    expect(de.mutations).toEqual([]);

    de.issues[2]!.team = OPERATIONS;
    const undo = undoOf(await remove(server, MAIN, 2));
    expect(trashedIn(de)).toEqual(['issue-1', 'issue-2', 'issue-3']);
    // Linear brings back the main task alone, and one part moves before its own turn.
    const restorer = de.restoreIssue.bind(de);
    de.restoreIssue = async (id, authorize) => {
      await restorer(id, authorize);
      if (id !== 'issue-1') return;
      for (const part of de.issues.slice(1)) Object.assign(part, { trashed: true, archivedAt: '2026-11-08T12:00:00.000Z' });
      de.issues[2]!.team = IT;
    };
    expect(await takeBack(server, undo)).toEqual([200, { state: 'parts', failed: ['Lola'] }]);
    expect(trashedIn(de)).toEqual(['issue-3']);
  });

  it('gets no card in the chat, and the card made before is refused at the press and its Undo brings nothing back', async () => {
    const { linearClient, de } = german([numbered(1, 'Order the banners', amina), numbered(3, 'Paint', bek)]);
    de.parents['issue-3'] = 'issue-1';
    de.members['team-it'] = ['bek'];
    const server = await start({ linearClient, register: LED });
    const lies = (team: typeof IT): void => void Object.assign(de.issues[1]!, { team });

    lies(IT);
    await refusedToDelete(server, 'OPS-1');
    expect([repliesTo(server, AMINA), cardsOf(server)]).toEqual([[HIDDEN], []]);

    lies(OPERATIONS);
    await askToDelete(server, ['OPS-1'], 'delete OPS-1');
    lies(IT);
    await server.h.press(TG.amina, cardsOf(server).at(-1)!, 'Delete');
    expect(de.mutations).toEqual([]);
    expect(shownNow(server, cardsOf(server).at(-1)!).text).toContain('This task has parts you cannot see, so it cannot be deleted here');

    lies(OPERATIONS);
    await askToDelete(server, ['OPS-1'], 'delete OPS-1');
    const card = cardsOf(server).at(-1)!;
    await server.h.press(TG.amina, card, 'Delete');
    const gone = trashedIn(de);
    lies(IT);
    await server.h.press(TG.amina, shownNow(server, card), 'Undo');
    expect([gone.includes('issue-1'), trashedIn(de)]).toEqual([true, gone]);
  });
});

describe('deleting a task for several people', () => {
  const both = { telegramId: BEK, country: 'DE' as const };

  const lost = (): LinearError => new LinearError('Linear answered HTTP 502', 'HTTP_502');
  it('names the parts that go with it, names one that did not go or come back, and does only the rest at the next press', async () => {
    const { server, de } = await several();
    expect(await choices(server, { id: MAIN })).toMatchObject([200, { state: 'ok', subTasks: 2, parts: ['Bek', 'Lola'] }]);
    const third = de.issues[2]!;
    // Linear leaves Lola's part where it is, and refuses it once on its own.
    const remover = de.deleteIssue.bind(de);
    let refusals = 1;
    de.deleteIssue = async (id, authorize) => {
      if (id === 'issue-3' && refusals-- > 0) throw lost();
      await remover(id, authorize);
      if (id === 'issue-1') Object.assign(third, { trashed: false, archivedAt: null });
    };

    const first = await remove(server, MAIN, 2);

    expect(first).toEqual([200, { state: 'parts', failed: ['Lola'], undo: ANY_UNDO }]);
    expect(trashedIn(de)).toEqual(['issue-1', 'issue-2']);
    de.mutations.length = 0;
    const undo = undoOf(first);
    expect(await remove(server, MAIN, 2)).toEqual(removed(undo, 60_000));
    expect(de.mutations).toEqual([{ method: 'deleteIssue', args: ['issue-3'] }]);
    expect(await counted(server)).toBe(1);

    // The same on the way back.
    const restorer = de.restoreIssue.bind(de);
    let refused = 1;
    de.restoreIssue = async (id, authorize) => {
      if (id === 'issue-3' && refused-- > 0) throw lost();
      await restorer(id, authorize);
      if (id === 'issue-1') Object.assign(third, { trashed: true, archivedAt: '2026-11-08T12:00:00.000Z' });
    };
    de.mutations.length = 0;
    const began = server.h.now.value.getTime();
    server.h.now.value = new Date(began + 59_000);
    expect(await takeBack(server, undo)).toEqual([200, { state: 'parts', failed: ['Lola'] }]);
    // The minute runs from the press that failed.
    server.h.now.value = new Date(began + 119_000);
    expect(await takeBack(server, undo)).toEqual(DONE);

    expect(trashedIn(de)).toEqual([]);
    expect(writes(de)).toEqual(['issue-1', 'Restored by Amina through Rais', 'issue-3']);
    expect(await counted(server)).toBe(0);
  });

  it('takes one part alone with its own right, and leaves the main task to whoever asked for it and may delete it', async () => {
    const { server, de } = await several([both]);
    // A leader with a part, who did not ask for it.
    expect(((await choices(server, { id: MAIN }, BEK)) as [number, object])[1]).not.toHaveProperty('subTasks');
    expect(await remove(server, MAIN, 2, BEK)).toEqual(REFUSED);
    // Who asked, without being a leader.
    expect(((await choices(server, { id: MAIN })) as [number, object])[1]).not.toHaveProperty('subTasks');
    expect(await remove(server, MAIN, 2)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);

    const undo = undoOf(await remove(server, 'DE_OPS:issue-2', 0, BEK));

    expect(trashedIn(de)).toEqual(['issue-2']);
    expect(await takeBack(server, undo, BEK)).toEqual(DONE);
    expect(trashedIn(de)).toEqual([]);
  });
});

describe('a task for several people on the page', () => {
  it('lists each part once with how many are done, and reads all parts at once in each workspace', async () => {
    const nobody = { assigneeId: null, assigneeName: null, assigneeEmail: null };
    const workspace = (first: number, parts: number, others: number) => {
      const issues: LinearIssue[] = [];
      for (let at = 0; at < parts; at += 1) {
        const main = first + at * 3;
        issues.push(task(main, 'Hall', amina, null, OPERATIONS, 1, nobody));
        issues.push(task(main + 1, 'Hall', amina, null, OPERATIONS, 1, { parentId: `issue-${main}` }));
        issues.push(task(main + 2, 'Hall', bek, null, OPERATIONS, 3, { parentId: `issue-${main}` }));
      }
      for (let at = 0; at < others; at += 1) issues.push(task(first + 100 + at, 'Plain', amina, null));
      return issues;
    };
    const { linearClient, de, uk } = workspaces(workspace(1, 9, 30), workspace(501, 1, 0));
    for (const fake of [de, uk]) for (const issue of fake.issues) if (issue.parentId != null) fake.parents[issue.id] = issue.parentId;
    const server = await start({ linearClient });
    for (const [label, fake] of [['DE', de], ['UK', uk]] as const) {
      for (const main of fake.issues.filter((issue) => issue.assigneeId === null)) {
        await server.h.rawStore.addSharedTask({ issueId: `${label}:${main.id}`, askerId: BEK, identifier: main.identifier, title: 'Hall', url: main.url, passed: { title: 'Hall', dueDate: null, labelIds: [] }, createdAt: server.h.now.value });
      }
    }
    // The first read also learns who is who in Linear.
    await tasks(server);
    de.reads.length = 0;
    uk.reads.length = 0;

    const [, { groups }] = (await tasks(server)) as [number, { groups: { tasks: { id: string; shared?: object }[] }[] }];
    const rows = groups.flatMap((group) => group.tasks);

    expect(rows.length).toBe(40);
    expect(rows.filter((row) => row.shared !== undefined).length).toBe(10);
    expect(rows.find((row) => row.id === 'DE:issue-2')?.shared).toEqual({ others: 1, total: 2, rest: true });
    expect(rows.find((row) => row.id === 'DE:issue-101')).not.toHaveProperty('shared');
    for (const fake of [de, uk]) expect([...fake.reads].sort()).toEqual(['listIssues', 'listIssues', 'listPartsOf']);
  });

  it('opens a part made by the card with its people, who asked and the text of the task until somebody writes on the part, and no address', async () => {
    const { de, linearClient } = german([]);
    // Holds what each create of the card sent, as Linear would.
    const make = de.createIssue.bind(de);
    de.createIssue = async (input, authorize) => {
      const made = await make(input, authorize);
      const to = [bek, lola].find((user) => user.id === input.assigneeId);
      de.issues.push({ ...task(1, input.title, bek, null), ...made, assigneeId: to?.id ?? null, assigneeName: to?.name ?? null, assigneeEmail: to?.email ?? null, description: input.description ?? null, ...(input.parentId === undefined ? {} : { parentId: input.parentId }) });
      return made;
    };
    const server = await start({ linearClient, register: LED });
    const step = (assignee: string) => ({ action: 'create', team: 'OPS', title: 'Hall', description: 'Chairs and sound.', due_date: '2026-11-30', assignee });
    server.h.model.script(tool('linear_batch', { steps: [step('Bek'), step('Lola')] }), text('Card is waiting.'));
    await server.h.send(privateText(TG.amina, 'Bek and Lola, prepare the hall.'));
    await server.h.press(TG.amina, server.h.tg.cardsIn(AMINA)[0]!, '✅ Do it');
    const part = de.issues.find((issue) => issue.assigneeId === 'bek')!;
    const opened = async () => ((await taskOf(server, `DE_OPS:${part.id}`, BEK)) as [number, { task: { sharedText?: string; text: string; askedBy: string; people: unknown } }])[1].task;

    const made = await opened();

    expect(made).toMatchObject({ askedBy: 'Amina', sharedText: 'Chairs and sound.\n\nRequested by Amina through RaisBobo.', text: 'Requested by Amina through RaisBobo.' });
    expect(made.people).toEqual([
      { name: 'Bek', done: false, mine: true, rest: true },
      { name: 'Lola', done: false },
    ]);
    expect(JSON.stringify(made)).not.toContain('@');

    part.description = 'Bring your own tape.\n\nRequested by Amina through RaisBobo.';
    const written = await opened();

    expect([written.text, 'sharedText' in written]).toEqual(['Bring your own tape.\n\nRequested by Amina through RaisBobo.', false]);
  });

  it('shows a part in a team that is not its person’s with the text of the task, and neither the other people nor how many are done', async () => {
    const { server, de } = await several(LED.leaders, { text: 'Chairs and sound.', lolaState: 3 });
    de.members['team-ops'] = ['amina', 'lola'];

    const [, { task: shown }] = (await taskOf(server, 'DE_OPS:issue-2', BEK)) as [number, { task: object }];
    const [, { groups }] = (await tasks(server, BEK)) as [number, { groups: { tasks: object[] }[] }];

    expect(shown).toMatchObject({ title: 'Hall', askedBy: 'Amina', sharedText: 'Chairs and sound.' });
    expect(shown).not.toHaveProperty('people');
    expect(groups.flatMap((group) => group.tasks)).toMatchObject([{ id: 'DE_OPS:issue-2' }]);
    expect(groups[0]!.tasks[0]).not.toHaveProperty('shared');

    // A colleague in the team of the part alone sees the part, and nothing of the task in a team that is not theirs.
    de.members['team-it'] = ['bek', 'lola'];
    de.issues[2]!.team = IT;
    const [, { task: colleagues }] = (await taskOf(server, 'DE_OPS:issue-3', BEK)) as [number, { task: object }];
    expect(colleagues).toMatchObject({ title: 'Hall', mine: false, assignee: 'Lola T.' });
    for (const key of ['askedBy', 'people', 'sharedText']) expect(colleagues).not.toHaveProperty(key);
    de.issues[2]!.team = OPERATIONS;

    // Rais reads it as the page shows it.
    server.h.model.script(tool('get_issue', { identifier: `DE_OPS:${de.issues[1]!.identifier}` }), text('Done.'));
    await server.h.send(privateText(TG.bek, 'what is my task about?'));
    expect(JSON.parse(toldModel(server))).toMatchObject({ title: 'Hall', asked_by: 'Amina', description: 'Chairs and sound.' });
    expect(toldModel(server)).not.toContain('Lola');
  });

  it('gives an asker who is a leader the main task to read, to open by its link and to delete or bring back only while its team is theirs', async () => {
    const { server, de } = await several();
    const undo = undoOf(await remove(server, MAIN, 2));
    de.members['team-ops'] = ['bek', 'lola'];
    const written = de.mutations.length;

    expect(await takeBack(server, undo)).toEqual(REFUSED);
    for (const issue of de.issues) Object.assign(issue, { trashed: false, archivedAt: null });
    expect([await taskOf(server, MAIN), outcome(await call(server, 'link_target', { url: urlOf(1) })), await choices(server, { id: MAIN }), await remove(server, MAIN, 2)]).toEqual([REFUSED, REFUSED, REFUSED, REFUSED]);
    expect(de.mutations.length).toBe(written);
  });

  it('gives an asker who is an officer the main task only while its team is theirs', async () => {
    const nobody = { assigneeId: null, assigneeName: null, assigneeEmail: null };
    const { de, linearClient } = edited([task(1, 'Hall', amina, null, IT, 1, nobody)], { members: { 'team-it': ['lola'] } });
    const server = await start({ linearClient });
    server.h.tg.setStatus(GROUP_ID, MEMBER, 'member');
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, linearId: 'DE:lola', source: 'card', now: server.h.now.value });
    await server.h.rawStore.addSharedTask({ issueId: 'DE:issue-1', askerId: MEMBER, identifier: 'T-1', title: 'Hall', url: urlOf(1), passed: { title: 'Hall', dueDate: null, labelIds: [] }, createdAt: server.h.now.value });
    const opened = async (): Promise<unknown[]> => [await taskOf(server, 'DE:issue-1', MEMBER), outcome(await call(server, 'link_target', { url: urlOf(1) }, MEMBER))];

    expect(await opened()).toMatchObject([[200, { state: 'ok', task: { title: 'Hall', askedBy: 'you', mine: false, assignee: null } }], [200, { kind: 'task', id: 'DE:issue-1' }]]);

    de.members['team-it'] = ['bek'];

    expect(await opened()).toEqual([REFUSED, REFUSED]);
  });

  it('gives its main task to its team with the people of it, the right to delete it to whoever asked alone, and to nobody outside', async () => {
    const { server, de } = await several(LED.leaders, { text: 'Chairs and sound.' });
    const link = async (userId: number): Promise<unknown> => outcome(await call(server, 'link_target', { url: urlOf(1) }, userId));
    const shown = { title: 'Hall', mine: false, assignee: null, text: 'Chairs and sound.', people: [{ name: 'Bek', done: false }, { name: 'Lola', done: false }] };

    expect(await taskOf(server, MAIN)).toMatchObject([200, { state: 'ok', task: { ...shown, askedBy: 'you', mayDelete: true } }]);
    expect(await link(AMINA)).toMatchObject([200, { kind: 'task', id: MAIN }]);
    // Somebody with a part who did not ask, and somebody with no account.
    const [, { task: seen }] = (await taskOf(server, MAIN, BEK)) as [number, { task: object }];
    expect(seen).toMatchObject({ ...shown, askedBy: 'Amina' });
    expect(seen).not.toHaveProperty('mayDelete');
    expect(await taskOf(server, MAIN, MEMBER)).toEqual(REFUSED);
    expect([await link(BEK), await link(MEMBER)]).toEqual([REFUSED, REFUSED]);
    expect(await remove(server, MAIN, 2, BEK)).toEqual(REFUSED);
    expect(de.mutations).toEqual([]);

    // Lola's part lies in a team that is not Bek's: it is named to whoever asked, and not to him.
    de.issues[2]!.team = IT;
    de.members['team-it'] = ['lola'];
    expect(await taskOf(server, MAIN)).toMatchObject([200, { task: { people: [{ name: 'Bek' }, { name: 'Lola' }] } }]);
    expect(((await taskOf(server, MAIN, BEK)) as [number, { task: { people: unknown } }])[1].task.people).toEqual([{ name: 'Bek', done: false }]);
  });
});

/** Amina writes `said` to Rais, and the model answers it by asking to delete these tasks. */
async function askToDelete(server: Started, tasks: string[], said = 'delete the task Order the banners, it was a test'): Promise<void> {
  server.h.model.script(tool('delete_task', { tasks }), text('Done.'));
  await server.h.send(privateText(TG.amina, said));
}
/** As `askToDelete`, where Rais answers with its own line and the model is not asked again. */
async function refusedToDelete(server: Started, ref: string, who = TG.amina): Promise<void> {
  server.h.model.script(tool('delete_task', { tasks: [ref] }));
  await server.h.send(privateText(who, `delete ${ref}`));
}
/** A task with the number its team gives it in Linear, by which it is looked up. */
const numbered = (n: number, title: string, who: LinearUser): LinearIssue => task(n, title, who, null, OPERATIONS, 1, { identifier: `OPS-${n}` });
const cardsOf = (server: Started): ShownMessage[] => server.h.tg.cardsIn(TG.amina.id);
const shownNow = (server: Started, card: ShownMessage): ShownMessage => server.h.tg.message(TG.amina.id, card.messageId);
const labels = (card: ShownMessage): string[] => card.buttons.map((button) => button.text);
const idOf = (card: ShownMessage): string => card.buttons[0]!.data!.split(':')[2]!;
/** What the model was told of its last call. */
const toldModel = (server: Started): string => server.h.model.toolResults(server.h.model.requests.length - 1)[0]!.content as string;
const repliesTo = (server: Started, chatId: number): unknown[] => server.h.tg.messagesTo(chatId).map(({ payload }) => payload.text);

describe('deleting a task by writing to Rais', () => {
  const banners = () => german([numbered(1, 'Order the banners', amina), numbered(2, 'Book the hall', amina), numbered(3, 'Paint', bek)]);

  it('asks on a card with the title and number, deletes on Delete with the line in Linear and takes it back on Undo', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED });

    await askToDelete(server, ['Order the banners']);
    const card = cardsOf(server)[0]!;
    expect([card.text, labels(card)]).toEqual(['Delete "Order the banners"?\n\nOPS-1', ['Delete', 'Cancel', 'Open OPS-1']]);
    expect(de.mutations).toEqual([]);
    await server.h.press(TG.amina, card, 'Delete');

    expect(trashedIn(de)).toEqual(['issue-1']);
    expect(de.comments['issue-1']!.map(({ body }) => body)).toEqual([LINE]);
    expect([shownNow(server, card).text, labels(shownNow(server, card))]).toEqual(['Deleted: Order the banners OPS-1', ['Undo']]);
    await server.h.press(TG.amina, shownNow(server, card), 'Undo');

    expect(trashedIn(de)).toEqual([]);
    expect([shownNow(server, card).text, labels(shownNow(server, card))]).toEqual(['Restored: Order the banners OPS-1', []]);
    expect(await counted(server)).toBe(0);
  });

  it('runs on the app’s yes and Undo, for the asker alone', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED });
    await askToDelete(server, ['OPS-1'], 'delete OPS-1');
    const id = idOf(cardsOf(server)[0]!);

    expect(outcome(await call(server, 'confirm', { own: id }))).toEqual([200, { cards: [{ id, state: 'done', undo: true }] }]);
    expect(outcome(await call(server, 'confirm', { undo: id }, BEK))).toEqual([200, { cards: [{ id, state: 'refused' }] }]);
    expect(trashedIn(de)).toEqual(['issue-1']);
    expect(outcome(await call(server, 'confirm', { undo: id }))).toEqual([200, { cards: [{ id, state: 'done' }] }]);
    expect(trashedIn(de)).toEqual([]);
  });

  it('takes a delete back for a minute, and then takes the button away', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED });
    const deleteOne = async (ref: string): Promise<ShownMessage> => {
      await askToDelete(server, [ref], `delete ${ref}`);
      const card = cardsOf(server).at(-1)!;
      await server.h.press(TG.amina, card, 'Delete');
      return shownNow(server, card);
    };

    const first = await deleteOne('OPS-1');
    server.h.now.value = new Date(server.h.now.value.getTime() + 60_000);
    await server.h.press(TG.amina, first, 'Undo');
    expect(trashedIn(de)).toEqual([]);

    const second = await deleteOne('OPS-2');
    server.h.now.value = new Date(server.h.now.value.getTime() + 60_001);
    await server.h.press(TG.amina, second, 'Undo');
    expect(trashedIn(de)).toEqual(['issue-2']);

    const third = await deleteOne('OPS-1');
    await server.h.advance(61_000);
    expect([shownNow(server, third).text, labels(shownNow(server, third))]).toEqual(['Deleted: Order the banners OPS-1', []]);
  });

  describe('of the main task somebody asked for several people', () => {
    const asked = async (): Promise<{ server: Started; de: FakeLinear; card: ShownMessage }> => {
      const { server, de } = await several();
      await askToDelete(server, ['Hall'], 'delete the task Hall');
      return { server, de, card: cardsOf(server)[0]! };
    };
    const leave = (de: FakeLinear): void => {
      de.members['team-ops'] = ['bek', 'lola'];
    };

    it('deletes it with its parts for an asker still in its team, and not for one who left it before the press', async () => {
      const stays = await asked();
      await stays.server.h.press(TG.amina, stays.card, 'Delete');
      expect(trashedIn(stays.de)).toContain('issue-1');

      const left = await asked();
      leave(left.de);
      await left.server.h.press(TG.amina, left.card, 'Delete');
      expect([left.de.mutations, trashedIn(left.de)]).toEqual([[], []]);
    });

    it('is not brought back by the Undo of an asker who left its team meanwhile', async () => {
      const { server, de, card } = await asked();
      await server.h.press(TG.amina, card, 'Delete');
      const before = trashedIn(de);
      const written = de.mutations.length;
      leave(de);

      await server.h.press(TG.amina, shownNow(server, card), 'Undo');

      expect(before).toContain('issue-1');
      expect([trashedIn(de), de.mutations.length]).toEqual([before, written]);
    });

    it.each(['Hall', 'T-1'])('is answered as a task that does not exist once its team is not theirs, asked for as %s', async (ref) => {
      const { server, de } = await several();
      leave(de);
      const answered = async (name: string): Promise<string> => {
        await askToDelete(server, [name], `delete the task ${name}`);
        return toldModel(server).replaceAll(name, '#');
      };

      expect(await answered(ref)).toBe(await answered(ref === 'Hall' ? 'Nowhere' : 'T-999'));
      expect(cardsOf(server)).toEqual([]);
    });
  });

  it('gives no card in a group, or to somebody without the right, and says so in one line', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED });
    server.h.model.script(tool('delete_task', { tasks: ['OPS-1'] }));
    await server.h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} delete OPS-1`));
    expect(repliesTo(server, GROUP_ID)).toEqual(['🗑 I delete tasks only in our private chat or in the app. Ask me there.']);

    // Bek is an exec and leads nothing.
    await refusedToDelete(server, 'OPS-3', TG.bek);
    expect(repliesTo(server, BEK)).toEqual(['You cannot delete this task, ask your executive.']);
    // Somebody else's task, asked by a leader.
    await refusedToDelete(server, 'OPS-3');
    expect(repliesTo(server, AMINA)).toEqual(['Only your own tasks can be deleted here, ask your executive about this one.']);

    expect([...server.h.tg.cardsIn(GROUP_ID), ...server.h.tg.cardsIn(BEK), ...cardsOf(server)]).toEqual([]);
    expect(de.mutations).toEqual([]);
  });

  it('deletes nothing when the right ended after the card, before the press or right before the delete', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED, statuses: [{ chatId: MEMBERS, userId: AMINA, status: 'member' }] });
    await askToDelete(server, ['OPS-1'], 'delete OPS-1');
    server.h.tg.setStatus(GROUP_ID, AMINA, 'left');
    await server.h.press(TG.amina, cardsOf(server)[0]!, 'Delete');
    expect(de.mutations).toEqual([]);

    server.h.tg.setStatus(GROUP_ID, AMINA, 'member');
    await askToDelete(server, ['OPS-2'], 'delete OPS-2');
    afterLine(de, () => server.h.tg.setStatus(GROUP_ID, AMINA, 'left'));
    await server.h.press(TG.amina, cardsOf(server)[1]!, 'Delete');

    expect(writes(de)).toEqual([LINE, 'Not deleted']);
    expect(shownNow(server, cardsOf(server)[1]!).text).toBe('You cannot delete this task, ask your executive: Book the hall OPS-2');
  });

  it('asks which one when several tasks match, also when the model picked one of two with the same name', async () => {
    const { linearClient } = german([numbered(1, 'Order the banners', amina), numbered(2, 'Order the banners', amina), numbered(3, 'Banners for Berlin', amina)]);
    const server = await start({ linearClient, register: LED });

    await askToDelete(server, ['banners'], 'delete the banners task');
    expect(toldModel(server)).toContain('3 of their tasks match');
    await askToDelete(server, ['OPS-2'], 'delete the task Order the banners');
    expect(toldModel(server)).toContain('2 of their tasks match');
    expect(cardsOf(server)).toEqual([]);
    // The person who names the number gets that one.
    await askToDelete(server, ['OPS-2'], 'delete OPS-2');
    expect(cardsOf(server).map((card) => card.text)).toEqual(['Delete "Order the banners"?\n\nOPS-2']);
  });

  it('holds at most three tasks on a card and counts each, so that the eleventh of the day stays', async () => {
    const { linearClient, de } = german([1, 2, 3, 4].map((n) => numbered(n, `Stall ${n}`, amina)));
    const server = await start({ linearClient, register: LED });
    for (let n = 1; n <= 8; n += 1) await loggedDeletion(server, '2026-11-08T09:00:00.000Z', n);

    await askToDelete(server, ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4'], 'delete OPS-1, OPS-2, OPS-3 and OPS-4');
    expect(cardsOf(server)).toEqual([]);
    await askToDelete(server, ['OPS-1', 'OPS-2', 'OPS-3'], 'delete OPS-1, OPS-2 and OPS-3');
    const card = cardsOf(server)[0]!;
    expect(card.text).toBe('Delete 3 tasks?\n\nStall 1 OPS-1\nStall 2 OPS-2\nStall 3 OPS-3');
    await server.h.press(TG.amina, card, 'Delete');

    expect(trashedIn(de)).toEqual(['issue-1', 'issue-2']);
    expect(shownNow(server, card).text).toBe('Deleted: Stall 1 OPS-1\nDeleted: Stall 2 OPS-2\nDaily limit of 10 deletions reached: Stall 3 OPS-3');
    expect(await counted(server)).toBe(10);
  });

  it('runs once for a double press, and once when the app and the card delete the same task at once', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED });
    await askToDelete(server, ['OPS-1'], 'delete OPS-1');
    const first = cardsOf(server)[0]!;
    await Promise.all([server.h.press(TG.amina, first, 'Delete'), server.h.press(TG.amina, first, 'Delete')]);
    expect(de.mutations.map(({ method }) => method)).toEqual(['addComment', 'deleteIssue']);
    // After a restart the card's button does nothing, also once the task is back in Linear.
    await de.restoreIssue('issue-1');
    const restarted = await createHarness({ register: LED, linearClient, store: server.h.store, world: server.h.tg.world });
    await restarted.press(TG.amina, first, 'Delete');
    expect(trashedIn(de)).toEqual([]);

    await askToDelete(server, ['OPS-2'], 'delete OPS-2');
    const second = cardsOf(server)[1]!;
    // The app presses after the card's last check and before its delete, and gets every chance to overtake it.
    let inApp: Promise<unknown> = Promise.resolve();
    const original = de.deleteIssue.bind(de);
    de.deleteIssue = async (id, authorize) => {
      de.deleteIssue = original;
      await original(id, async () => {
        const allowed = await authorize!();
        let admitted = false;
        server.h.tg.onCall = () => void (admitted = true);
        inApp = remove(server, 'DE_OPS:issue-2');
        await vi.waitFor(() => expect(admitted).toBe(true));
        for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
        return allowed;
      });
    };
    await server.h.press(TG.amina, second, 'Delete');
    await inApp;

    expect(de.mutations.map(({ method }) => method)).toEqual(['addComment', 'deleteIssue', 'restoreIssue', 'addComment', 'deleteIssue']);
    expect(de.comments['issue-2']!.map(({ body }) => body)).toEqual([LINE]);
    expect(await counted(server)).toBe(2);
    // Gone already: said, with no card.
    await askToDelete(server, ['OPS-2'], 'delete OPS-2');
    expect([toldModel(server).includes('It may be deleted already'), cardsOf(server).length]).toEqual([true, 2]);
  });

  it('names whose parts go with a main task, and leaves it when they are no longer the same', async () => {
    const { server, de } = await several();
    await askToDelete(server, ['Hall'], 'delete the whole Hall task');
    const card = cardsOf(server)[0]!;
    expect(card.text).toBe('Delete "Hall"?\n\nT-1\n2 parts: Bek, Lola.');
    // Lola's part goes to somebody else while the card waits.
    Object.assign(de.issues[2]!, { assigneeId: amina.id, assigneeName: amina.name, assigneeEmail: amina.email });
    await server.h.press(TG.amina, card, 'Delete');

    expect(de.mutations).toEqual([]);
    expect(shownNow(server, card).text).toBe('Changed meanwhile, left as it is: Hall T-1');
  });

  it('says in the app that Undo brought back only a part, and stores what each Undo brought back', async () => {
    const { server, de } = await several();
    await askToDelete(server, ['Hall'], 'delete the whole Hall task');
    const id = idOf(cardsOf(server)[0]!);
    const listed = async (): Promise<unknown> => {
      const [, { cards }] = outcome(await call(server, 'changes', {})) as [number, { cards: { id: string; state: string; restored?: string }[] }];
      return cards.map(({ state, restored }) => ({ state, restored }));
    };
    await call(server, 'confirm', { own: id });
    // Linear gives everything back but Lola's part, once.
    const third = de.issues[2]!;
    const restorer = de.restoreIssue.bind(de);
    let refused = 1;
    de.restoreIssue = async (issueId, authorize) => {
      if (issueId === 'issue-3' && refused-- > 0) throw new LinearError('Linear answered HTTP 502', 'HTTP_502');
      await restorer(issueId, authorize);
      if (issueId === 'issue-1') Object.assign(third, { trashed: true, archivedAt: '2026-11-08T12:00:00.000Z' });
    };

    expect(outcome(await call(server, 'confirm', { undo: id }))).toEqual([200, { cards: [{ id, state: 'failed', restored: 'part', undo: true }] }]);
    expect(await listed()).toEqual([{ state: 'done', restored: 'part' }]);

    const [, { cards }] = outcome(await call(server, 'changes', {})) as [number, { cards: { results: { state: string; sentence: string }[] }[] }];
    expect(cards[0]!.results.map(({ state, sentence }) => [state, sentence])).toEqual([['done', 'Restored, but not every part (Lola)']]);

    // A second try that fails takes nothing back from what the first brought.
    const reader = de.getIssueOrRemoved.bind(de);
    de.getIssueOrRemoved = () => Promise.reject(new LinearError('Linear answered HTTP 502', 'HTTP_502'));
    expect(outcome(await call(server, 'confirm', { undo: id }))).toEqual([200, { cards: [{ id, state: 'failed', restored: 'part', undo: true }] }]);
    expect(shownNow(server, cardsOf(server)[0]!).text).toBe('Restored, but not every part (Lola): Hall T-1');
    de.getIssueOrRemoved = reader;

    await server.h.press(TG.amina, shownNow(server, cardsOf(server)[0]!), 'Undo');

    expect(trashedIn(de)).toEqual([]);
    expect(await listed()).toEqual([{ state: 'done', restored: 'all' }]);
    // The app, which has not read that yet, is told so by its own press.
    expect(outcome(await call(server, 'confirm', { undo: id }))).toEqual([200, { cards: [{ id, state: 'done' }] }]);
  });

  it('says in the app that restoring failed where the same Undo from Telegram failed for good', async () => {
    const { server, de } = await several();
    await askToDelete(server, ['Hall'], 'delete the whole Hall task');
    const card = cardsOf(server)[0]!;
    const id = idOf(card);
    await server.h.press(TG.amina, card, 'Delete');
    de.getIssueOrRemoved = () => Promise.reject(new Error('the workspace is gone'));

    const [, inApp] = await Promise.all([server.h.press(TG.amina, shownNow(server, card), 'Undo'), call(server, 'confirm', { undo: id })]);

    expect(outcome(inApp)).toEqual([200, { cards: [{ id, state: 'failed' }] }]);
  });

  it('keeps the new Undo after a second press while the first runs, and restores nothing twice', async () => {
    const { server, de } = await several();
    await askToDelete(server, ['Hall'], 'delete the whole Hall task');
    const card = cardsOf(server)[0]!;
    await server.h.press(TG.amina, card, 'Delete');
    const deleted = shownNow(server, card);
    const third = de.issues[2]!;
    const restorer = de.restoreIssue.bind(de);
    let refused = 1;
    let second: Promise<unknown> = Promise.resolve();
    de.restoreIssue = async (issueId, authorize) => {
      if (issueId === 'issue-3' && refused-- > 0) throw new LinearError('Linear answered HTTP 502', 'HTTP_502');
      await restorer(issueId, authorize);
      if (issueId !== 'issue-1') return;
      Object.assign(third, { trashed: true, archivedAt: '2026-11-08T12:00:00.000Z' });
      let answered = false;
      server.h.tg.onCall = () => void (answered = true);
      second = server.h.press(TG.amina, deleted, 'Undo');
      await vi.waitFor(() => expect(answered).toBe(true));
    };

    // One press at the same moment as the first, and one while the first is bringing the tasks back.
    await Promise.all([server.h.press(TG.amina, deleted, 'Undo'), server.h.press(TG.amina, deleted, 'Undo')]);
    await second;

    expect(labels(shownNow(server, card))).toEqual(['Undo']);
    expect(trashedIn(de)).toEqual(['issue-3']);
  });

  it('is confirmed on its own card only, and never proposed on forwarded words or by a routine', async () => {
    const { linearClient, de } = banners();
    const server = await start({ linearClient, register: LED });
    await askToDelete(server, ['OPS-1'], 'delete OPS-1');
    const id = idOf(cardsOf(server)[0]!);
    expect(outcome(await call(server, 'confirm', { cards: [id] }))).toEqual([200, { cards: [{ id, state: 'refused' }] }]);

    server.h.model.script(tool('delete_task', { tasks: ['OPS-2'] }), text('Done.'));
    await server.h.send(privateText(TG.amina, 'delete OPS-2', { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
    expect(toldModel(server)).toContain('only when the person asks in their own words');

    const dueAt = new Date(server.h.now.value.getTime() - 60_000);
    await server.h.rawStore.routines.create(AMINA, { title: 'Clean up', text: 'delete OPS-2', days: [1, 2, 3, 4, 5, 6, 7], minuteOfDay: 540, quiet: false, on: true, dueAt }, 'refuse', server.h.now.value);
    server.h.model.script(tool('delete_task', { tasks: ['OPS-2'] }), text('Done.'));
    await routineRunner({ answer: { ...server.h.app.answerDeps, botUsername: () => BOT_INFO.username }, delivery: server.h.app.delivery }).tick();
    expect(toldModel(server)).toContain(SCHEDULED_TURN_REFUSAL);

    expect(cardsOf(server)).toHaveLength(1);
    expect(de.mutations).toEqual([]);
  });

  it('proposes no delete for words that say cancel, and one for a task with cancel in its title', async () => {
    const { linearClient } = german([numbered(1, 'Order the banners', amina), numbered(2, 'Cancel the old booking', amina)]);
    const server = await start({ linearClient, register: LED });

    await askToDelete(server, ['Order the banners'], 'cancel the task Order the banners');
    expect(toldModel(server)).toContain('they said cancel');
    expect(cardsOf(server)).toEqual([]);
    await askToDelete(server, ['OPS-2'], 'delete the task Cancel the old booking, OPS-2');
    expect(cardsOf(server).map((card) => card.text)).toEqual(['Delete "Cancel the old booking"?\n\nOPS-2']);
  });
});
