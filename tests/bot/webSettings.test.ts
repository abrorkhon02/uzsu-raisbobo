import { describe, expect, it } from 'vitest';
import type { LinearIssue, LinearUser } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import type { Started } from '../helpers/chatWeb';
import { FakeLinear, STATES, TEAMS } from '../helpers/fakeLinear';
import { TG } from '../helpers/harness';
import { AMINA, BEK, call, MEMBER, MEMBERS, outcome, register, start } from '../helpers/webConversations';

/** Every person and task here is invented. The harness starts on Sunday 8 November 2026, 13:00 in Berlin. */
const [OPERATIONS, IT] = TEAMS as [(typeof TEAMS)[0], (typeof TEAMS)[0]];
const amina: LinearUser = { id: 'amina', name: 'Amina K.', email: 'amina@uzsu.example' };
const bek: LinearUser = { id: 'bek', name: 'Bek N.', email: 'bek@uzsu.example' };
const lola: LinearUser = { id: 'lola', name: 'Lola T.', email: 'lola@uzsu.example' };

const urlOf = (n: number): string => `https://linear.app/example/issue/T-${n}`;
const task = (n: number, title: string, { id, name, email }: LinearUser, dueDate: string | null, team = OPERATIONS, state = 1): LinearIssue => ({
  id: `issue-${n}`,
  identifier: `T-${n}`,
  title,
  url: urlOf(n),
  dueDate,
  updatedAt: '2026-11-01T10:00:00.000Z',
  team,
  state: STATES[team.id]![state]!,
  assigneeId: id,
  assigneeName: name,
  assigneeEmail: email,
  description: null,
});

/** Two workspaces, DE and UK, with everybody in both. */
function workspaces(de: LinearIssue[], uk: LinearIssue[] = []): { linearClient: WorkspaceLinearClient; de: FakeLinear; uk: FakeLinear } {
  const users = [amina, bek, lola];
  const fakes = { de: new FakeLinear({ users, issues: de }), uk: new FakeLinear({ users, issues: uk }) };
  return { ...fakes, linearClient: new WorkspaceLinearClient([{ label: 'DE', client: fakes.de }, { label: 'UK', client: fakes.uk }]) };
}

const tasks = async (server: Started, userId = AMINA, body: object = {}): Promise<unknown> => outcome(await call(server, 'tasks', body, userId));
const settings = async (server: Started, userId = AMINA): Promise<unknown> => outcome(await call(server, 'settings', {}, userId));
const ok = (open: number, late: number, listed: unknown[], more = 0): unknown => [200, { state: 'ok', open, late, tasks: listed, more }];

describe('the tasks on the Settings page', () => {
  it('are the own open ones of every workspace, whoever the body names', async () => {
    const { linearClient } = workspaces(
      [task(1, 'Order the tea', amina, null), task(2, 'Pay the hall', bek, '2026-11-02'), task(3, 'Book the hall', amina, '2026-11-06'), task(4, 'Print the flyers', amina, '2026-11-01', OPERATIONS, 3), task(5, 'Sort the photos', amina, '2026-11-01', OPERATIONS, 4)],
      [task(6, 'Renew the domain', amina, '2026-11-05', IT, 0), task(7, 'Move the mail', bek, null, IT, 0)],
    );
    const server = await start({ linearClient });

    expect(await tasks(server, AMINA, { userId: BEK, telegramId: BEK, email: 'bek@uzsu.example', assigneeEmail: 'bek@uzsu.example', person: 'Bek' })).toEqual(
      ok(3, 2, [
        { title: 'Renew the domain', team: 'Germany IT', due: '2026-11-05', url: 'https://linear.app/example/issue/T-6', group: 'late' },
        { title: 'Book the hall', team: 'Operations', due: '2026-11-06', url: 'https://linear.app/example/issue/T-3', group: 'late' },
        { title: 'Order the tea', team: 'Operations', due: null, url: 'https://linear.app/example/issue/T-1', group: 'none' },
      ]),
    );
  });

  it('are none of an account that only a username ties to the person', async () => {
    const { linearClient } = workspaces([task(1, 'Pack the boxes', lola, null)]);
    const server = await start({ linearClient });
    const { rawStore, now } = server.h;
    await rawStore.insertRegisterPerson({ name: 'Lola', telegramUsername: 'lola_t', email: lola.email, source: 'card', now: now.value });
    await rawStore.recordGroupMembership({ chatId: MEMBERS, telegramId: MEMBER, status: 'member', source: 'join', profile: { name: 'Lola', username: 'lola_t' }, at: now.value, allowNewPerson: true });

    expect(await rawStore.findRegisterPeople({ limit: 5 })).toMatchObject([{ email: 'lola@uzsu.example', telegramId: MEMBER, telegramIdByUsername: true }]);
    expect(await tasks(server, MEMBER)).toEqual([200, { state: 'none' }]);
  });

  it('go to a member who is known in Linear, as to anyone else', async () => {
    const { linearClient } = workspaces([task(1, 'Pack the boxes', lola, '2026-11-08'), task(2, 'Pay the hall', bek, null)]);
    const server = await start({ linearClient });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, source: 'card', now: server.h.now.value });

    expect(await tasks(server, MEMBER)).toEqual(ok(1, 0, [{ title: 'Pack the boxes', team: 'Operations', due: '2026-11-08', url: 'https://linear.app/example/issue/T-1', group: 'week' }]));
  });

  it('are refused to somebody without access', async () => {
    const { linearClient, de, uk } = workspaces([task(1, 'Pack the boxes', lola, null)]);
    const server = await start({ linearClient, statuses: [{ chatId: MEMBERS, userId: MEMBER, status: 'left' }] });
    await server.h.rawStore.insertRegisterPerson({ name: 'Lola', telegramId: MEMBER, email: lola.email, source: 'card', now: server.h.now.value });

    expect(await tasks(server, MEMBER)).toEqual([403, { state: 'not_available' }]);
    expect(await settings(server, MEMBER)).toEqual([403, { state: 'not_available' }]);
    expect([...de.reads, ...uk.reads]).toEqual([]);
  });

  it('are late from the first minute of the Berlin day after the due date, and this week for seven days', async () => {
    const { linearClient } = workspaces(
      [task(1, 'No day', amina, null), task(2, 'On the 16th', amina, '2026-11-16'), task(3, 'On the 8th', amina, '2026-11-08')],
      [task(4, 'On the 15th', amina, '2026-11-15', IT, 0), task(5, 'On the 7th', amina, '2026-11-07', IT, 0), task(6, 'On the 14th', amina, '2026-11-14', IT, 0)],
    );
    const server = await start({ linearClient });
    const groups = async (at: string): Promise<unknown> => {
      server.h.now.value = new Date(at);
      const [, { late, tasks: listed }] = (await tasks(server)) as [number, { late: number; tasks: { title: string; group: string }[] }];
      return [late, listed.map(({ title, group }) => [title, group])];
    };

    // 23:59 in Berlin.
    expect(await groups('2026-11-08T22:59:00.000Z')).toEqual([1, [['On the 7th', 'late'], ['On the 8th', 'week'], ['On the 14th', 'week'], ['On the 15th', 'later'], ['On the 16th', 'later'], ['No day', 'none']]]);
    // Midnight.
    expect(await groups('2026-11-08T23:00:00.000Z')).toEqual([2, [['On the 7th', 'late'], ['On the 8th', 'late'], ['On the 14th', 'week'], ['On the 15th', 'week'], ['On the 16th', 'later'], ['No day', 'none']]]);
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
    expect(await tasks(server)).toEqual(ok(0, 0, []));
  });

  it('are the first 50, with the number of those left out', async () => {
    const all = Array.from({ length: 51 }, (_, n) => task(n + 1, `Task ${n + 1}`, amina, '2026-11-01'));
    const { linearClient, de } = workspaces(all.slice(0, 50));
    const server = await start({ linearClient });
    const counted = async (): Promise<unknown> => {
      const [, { tasks: listed, ...counts }] = (await tasks(server)) as [number, { tasks: { title: string }[] }];
      return { ...counts, listed: listed.length, last: listed.at(-1)?.title };
    };

    expect(await counted()).toEqual({ state: 'ok', open: 50, late: 50, more: 0, listed: 50, last: 'Task 50' });
    de.issues.push(all[50]!);
    expect(await counted()).toEqual({ state: 'ok', open: 51, late: 51, more: 1, listed: 50, last: 'Task 50' });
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
    for (let n = 0; n < 60; n += 1) expect(await tasks(server)).toEqual(ok(0, 0, []));
    // Past the minute of the limit per address.
    server.h.now.value = new Date(server.h.now.value.getTime() + 61_000);

    expect(await tasks(server)).toEqual([429, { state: 'rate_limited', notice: 'limit' }]);
    expect(await tasks(server, BEK)).toEqual(ok(0, 0, []));
    expect(await settings(server)).toMatchObject([200, { reminders: 0 }]);
  });
});

describe('the rows of the Settings page', () => {
  /** Two routines, two reminders and two skills of this person, one routine and one reminder of them off. */
  async function fill({ h: { rawStore, now } }: Started, userId: number): Promise<void> {
    const at = now.value;
    for (const [n, on] of [true, false].entries()) {
      await rawStore.routines.create(userId, { title: `Routine ${n}`, text: 'List what is late', days: [1], minuteOfDay: 540, quiet: false, on, dueAt: new Date('2026-11-09T08:00:00.000Z') }, 'refuse', at);
      const { id } = await rawStore.createChatReminder({ chatId: userId, threadId: null, createdBy: userId, createdByTier: 'exec', text: `Reminder ${n}`, dueAt: new Date('2026-11-10T17:00:00.000Z'), repeat: 'none', createdAt: at });
      if (!on) await rawStore.switchPrivateReminder(userId, id, null, 20);
      await rawStore.skills.create(userId, { name: `skill${n}`, text: 'List what is late' }, at);
    }
  }
  const withBrief = { register: { ...register, brief: [AMINA] }, brief: { build: () => Promise.reject(new Error('not asked')) }, briefHour: 9 };

  it('stand at once: the state of each comes without a question to Linear', async () => {
    const { linearClient, de, uk } = workspaces([task(1, 'Order the tea', amina, null)]);
    const server = await start({ ...withBrief, linearClient });
    await fill(server, AMINA);

    expect(await settings(server)).toEqual([200, { brief: { on: true, days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' }, routines: 1, reminders: 1, notes: { enabled: true, count: 0 }, skills: 2 }]);
    expect([...de.reads, ...uk.reads]).toEqual([]);

    await server.h.rawStore.routines.setBriefOn(AMINA, false);
    expect(await settings(server)).toMatchObject([200, { brief: { on: false } }]);
  });

  it('are those a person has: no brief for an exec who gets none, and neither brief nor routines for a member', async () => {
    const server = await start({ ...withBrief, register: { ...register, brief: [AMINA, TG.stranger.id] } });
    await fill(server, MEMBER);

    expect(await settings(server, BEK)).toEqual([200, { routines: 0, reminders: 0, notes: { enabled: true, count: 0 }, skills: 0 }]);
    expect(await settings(server, MEMBER)).toEqual([200, { reminders: 1, notes: { enabled: true, count: 0 }, skills: 2 }]);
  });
});
