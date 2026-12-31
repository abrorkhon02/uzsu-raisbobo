import { describe, expect, it } from 'vitest';
import { LinearError, type LinearIssue, type LinearState, type LinearTeam, type LinearUser } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { FakeLinear } from '../helpers/fakeLinear';

const IT_TEAM: LinearTeam = { id: 'it-team', key: 'IT', name: 'Germany IT' };
const OPS_TEAM: LinearTeam = { id: 'ops-team', key: 'OPS', name: 'Operations' };

const IT_STATES: LinearState[] = [
  { id: 'it-todo', name: 'Todo', type: 'unstarted', position: 1 },
  { id: 'it-progress', name: 'Doing', type: 'started', position: 2 },
  { id: 'it-done', name: 'Shipped', type: 'completed', position: 3 },
];
const OPS_STATES: LinearState[] = [
  { id: 'ops-todo', name: 'Todo', type: 'unstarted', position: 1 },
  { id: 'ops-progress', name: 'In Progress', type: 'started', position: 2 },
  { id: 'ops-done', name: 'Done', type: 'completed', position: 3 },
];

const AMINA: LinearUser = { id: 'it-amina', name: 'Amina', email: 'Amina@UzSU.example' };
const BEK: LinearUser = { id: 'ops-bek', name: 'Bek', email: 'bek@uzsu.example' };

function anIssue(
  team: LinearTeam,
  state: LinearState,
  n: number,
  assignee: LinearUser | null,
  overrides: Partial<LinearIssue> = {},
): LinearIssue {
  return {
    id: `${team.key.toLowerCase()}-uuid-${n}`,
    identifier: `${team.key}-${n}`,
    title: `${team.key} issue ${n}`,
    url: `https://linear.app/example/issue/${team.key}-${n}`,
    dueDate: null,
    updatedAt: '2026-11-01T10:00:00.000Z',
    team,
    state,
    assigneeId: assignee?.id ?? null,
    assigneeName: assignee?.name ?? null,
    assigneeEmail: assignee?.email ?? null,
    description: null,
    ...overrides,
  };
}

/** Two workspaces, IT and OPS, with one assigned and one unassigned open issue each. */
function setup() {
  const it = new FakeLinear({
    teams: [IT_TEAM],
    states: { [IT_TEAM.id]: IT_STATES },
    users: [AMINA],
    issues: [anIssue(IT_TEAM, IT_STATES[0]!, 7, AMINA), anIssue(IT_TEAM, IT_STATES[1]!, 8, null)],
  });
  const ops = new FakeLinear({
    teams: [OPS_TEAM],
    states: { [OPS_TEAM.id]: OPS_STATES },
    users: [BEK],
    issues: [anIssue(OPS_TEAM, OPS_STATES[0]!, 12, BEK), anIssue(OPS_TEAM, OPS_STATES[1]!, 13, null)],
  });
  // Given out of order on purpose: the composite orders workspaces by label.
  const linear = new WorkspaceLinearClient([
    { label: 'OPS', client: ops },
    { label: 'IT', client: it },
  ]);
  return { it, ops, linear };
}

describe('WorkspaceLinearClient', () => {
  it('routes an identifier to the workspace that owns its team key', async () => {
    const { it, ops, linear } = setup();

    const issue = await linear.getIssue('OPS-12');

    expect(issue?.id).toBe('OPS:ops-uuid-12');
    expect(issue?.identifier).toBe('OPS-12');
    expect(issue?.team).toEqual({ id: 'OPS:ops-team', key: 'OPS', name: 'Operations' });
    expect(issue?.state.id).toBe('OPS:ops-todo');
    expect(ops.reads).toContain('getIssue');
    expect(it.reads).not.toContain('getIssue');
  });

  it('routes a prefixed id straight to its workspace, with no team lookup', async () => {
    const { it, ops, linear } = setup();

    const issue = await linear.getIssue('IT:it-uuid-7');

    expect(issue?.id).toBe('IT:it-uuid-7');
    expect(issue?.identifier).toBe('IT-7');
    expect(it.reads).toContain('getIssue');
    expect(ops.reads).toEqual([]);
  });

  it('round trips prefixed issue, team and state ids through update and comment', async () => {
    const { it, ops, linear } = setup();

    expect((await linear.listTeamStates('IT:it-team')).map((state) => state.id)).toEqual([
      'IT:it-todo',
      'IT:it-progress',
      'IT:it-done',
    ]);
    expect(it.reads).toContain('listTeamStates');

    await linear.updateIssue('IT:it-uuid-7', { stateId: 'IT:it-done' });
    expect(it.mutations).toEqual([{ method: 'updateIssue', args: ['it-uuid-7', { stateId: 'it-done' }] }]);

    await linear.addComment('OPS:ops-uuid-12', 'hello');
    expect(ops.mutations).toEqual([{ method: 'addComment', args: ['ops-uuid-12', 'hello'] }]);

    it.comments['it-uuid-7'] = [{ id: 'c1', body: 'hi', createdAt: '2026-11-07T10:00:00.000Z', authorName: 'Amina', own: false }];
    expect(await linear.listComments('IT:it-uuid-7', 10)).toEqual([{ id: 'IT:c1', body: 'hi', createdAt: '2026-11-07T10:00:00.000Z', authorName: 'Amina', own: false }]);
    expect(await linear.listComments('OPS:ops-uuid-12', 10)).toEqual([
      { id: 'OPS:comment-1', body: 'hello', createdAt: '2026-11-08T12:00:00.000Z', authorName: 'RaisBobo', own: true },
    ]);
    expect(it.reads).toContain('listComments');
  });

  it('matches a user by email across every workspace and names the id by email', async () => {
    const { it, ops, linear } = setup();

    const found = await linear.findUserByEmail('AMINA@uzsu.example');

    expect(found).toEqual({ id: 'email:amina@uzsu.example', name: 'Amina', email: 'Amina@UzSU.example' });
    expect(it.reads).toContain('findUserByEmail');
    expect(ops.reads).toContain('findUserByEmail');
  });

  it('resolves an email assignee to the real user id inside the target workspace', async () => {
    const { it, ops, linear } = setup();

    await linear.updateIssue('OPS:ops-uuid-12', { assigneeId: 'email:BEK@uzsu.example' });
    expect(ops.mutations).toEqual([
      { method: 'updateIssue', args: ['ops-uuid-12', { assigneeId: 'ops-bek' }] },
    ]);
    expect(it.reads).not.toContain('findUserByEmail');

    const created = await linear.createIssue({
      teamId: 'OPS:ops-team',
      title: 'New issue',
      assigneeId: 'email:bek@uzsu.example',
    });
    expect(created.identifier).toBe('OPS-101');
    // The id carries the workspace label, so a comment on the new issue reaches the same workspace.
    expect(created.id).toBe('OPS:issue-OPS-101');
    expect(ops.mutations[1]).toEqual({
      method: 'createIssue',
      args: [{ teamId: 'ops-team', title: 'New issue', assigneeId: 'ops-bek' }],
    });
  });

  it('sends the parent of a new issue to its workspace without the workspace name, and refuses one of another', async () => {
    const { ops, linear } = setup();

    await linear.createIssue({ teamId: 'OPS:ops-team', title: 'Part', parentId: 'OPS:ops-uuid-12' });

    expect(ops.mutations).toEqual([{ method: 'createIssue', args: [{ teamId: 'ops-team', title: 'Part', parentId: 'ops-uuid-12' }] }]);
    await expect(linear.createIssue({ teamId: 'OPS:ops-team', title: 'Part', parentId: 'IT:it-uuid-7' })).rejects.toMatchObject({ code: 'workspace_mismatch' });
  });

  it('rejects a write whose email assignee is not in the target workspace', async () => {
    const { ops, linear } = setup();

    await expect(
      linear.updateIssue('OPS:ops-uuid-12', { assigneeId: 'email:amina@uzsu.example' }),
    ).rejects.toMatchObject({ name: 'LinearError', code: 'user_not_in_workspace' });
    await expect(
      linear.createIssue({ teamId: 'OPS:ops-team', title: 'New issue', assigneeId: 'email:amina@uzsu.example' }),
    ).rejects.toMatchObject({ name: 'LinearError', code: 'user_not_in_workspace' });
    expect(ops.mutations).toEqual([]);
  });

  it('skips a workspace without the email assignee when listing issues', async () => {
    const { ops, linear } = setup();

    const issues = await linear.listIssues({
      assigneeId: 'email:amina@uzsu.example',
      openOnly: true,
      limit: 25,
    });

    expect(issues.map((issue) => issue.identifier)).toEqual(['IT-7']);
    expect(issues[0]?.assigneeId).toBe('email:amina@uzsu.example');
    expect(ops.reads).not.toContain('listIssues');
  });

  it('interleaves the workspaces in label order and cuts once to the limit', async () => {
    const { linear } = setup();

    expect((await linear.listIssues({ openOnly: true, limit: 3 })).map((issue) => issue.identifier)).toEqual([
      'IT-7',
      'OPS-12',
      'IT-8',
    ]);
    expect((await linear.listIssues({ openOnly: true, limit: 1 })).map((issue) => issue.id)).toEqual([
      'IT:it-uuid-7',
    ]);
  });

  it('lists only the workspace named by a prefixed team id', async () => {
    const { it, linear } = setup();

    const issues = await linear.listIssues({ teamId: 'OPS:ops-team', openOnly: true, limit: 10 });

    expect(issues.map((issue) => issue.id)).toEqual(['OPS:ops-uuid-12', 'OPS:ops-uuid-13']);
    expect(it.reads).not.toContain('listIssues');
  });

  it('keeps both teams with the same key but refuses an ambiguous identifier', async () => {
    const aTeam: LinearTeam = { id: 'a-ops', key: 'OPS', name: 'A Operations' };
    const bTeam: LinearTeam = { id: 'b-ops', key: 'OPS', name: 'B Operations' };
    const a = new FakeLinear({
      teams: [aTeam],
      states: { 'a-ops': OPS_STATES },
      users: [],
      issues: [anIssue(aTeam, OPS_STATES[0]!, 1, null)],
    });
    const b = new FakeLinear({
      teams: [bTeam],
      states: { 'b-ops': OPS_STATES },
      users: [],
      issues: [anIssue(bTeam, OPS_STATES[0]!, 2, null)],
    });
    const linear = new WorkspaceLinearClient([
      { label: 'A', client: a },
      { label: 'B', client: b },
    ]);

    expect((await linear.listTeams()).map((team) => team.id)).toEqual(['A:a-ops', 'B:b-ops']);
    await expect(linear.getIssue('OPS-1')).rejects.toMatchObject({
      name: 'LinearError',
      code: 'ambiguous_team_key',
    });
  });

  it('refreshes a cached team list once when an identifier key is not found', async () => {
    const { ops, linear } = setup();
    expect(await linear.getIssue('NEW-1')).toBeNull();

    const newTeam: LinearTeam = { id: 'new-team', key: 'NEW', name: 'New Team' };
    const newState: LinearState = { id: 'new-todo', name: 'Todo', type: 'unstarted', position: 1 };
    ops.teams.push(newTeam);
    ops.states[newTeam.id] = [newState];
    ops.issues.push(anIssue(newTeam, newState, 1, null));

    const issue = await linear.getIssue('NEW-1');
    expect(issue?.id).toBe('OPS:new-uuid-1');
  });

  it('qualifies an identifier with a workspace label in any case, choosing the owner of a shared key', async () => {
    const aTeam: LinearTeam = { id: 'a-ops', key: 'OPS', name: 'A Operations' };
    const bTeam: LinearTeam = { id: 'b-ops', key: 'OPS', name: 'B Operations' };
    const a = new FakeLinear({
      teams: [aTeam],
      states: { 'a-ops': OPS_STATES },
      users: [],
      issues: [anIssue(aTeam, OPS_STATES[0]!, 1, null)],
    });
    const b = new FakeLinear({
      teams: [bTeam],
      states: { 'b-ops': OPS_STATES },
      users: [],
      issues: [anIssue(bTeam, OPS_STATES[0]!, 2, null)],
    });
    const linear = new WorkspaceLinearClient([
      { label: 'A', client: a },
      { label: 'B', client: b },
    ]);

    const issue = await linear.getIssue('b:OPS-2');

    expect(issue?.id).toBe('B:ops-uuid-2');
    expect(b.reads).toContain('getIssue');
    expect(a.reads).not.toContain('getIssue');
  });

  it('returns the workspace user id from findUserInWorkspace, ready to pass back as an assignee', async () => {
    const { it, linear } = setup();

    const user = await linear.findUserInWorkspace('AMINA@uzsu.example', 'IT:it-team');

    expect(user).toEqual({ id: 'IT:it-amina', name: 'Amina', email: 'Amina@UzSU.example' });
    expect(it.reads).toContain('findUserByEmail');

    await linear.updateIssue('IT:it-uuid-7', { assigneeId: user!.id });
    expect(it.mutations).toEqual([{ method: 'updateIssue', args: ['it-uuid-7', { assigneeId: 'it-amina' }] }]);
  });

  it('rejects an id without a known workspace prefix', async () => {
    const { linear } = setup();

    await expect(linear.updateIssue('it-uuid-7', { dueDate: null })).rejects.toMatchObject({
      name: 'LinearError',
      code: 'unknown_workspace',
    });
    // A prefix that names no configured workspace is not a qualification, so
    // the whole string is an identifier and matches no issue.
    expect(await linear.getIssue('NOPE:it-uuid-7')).toBeNull();
    await expect(linear.listTeamStates('MISSING:it-team')).rejects.toMatchObject({ code: 'unknown_workspace' });
    await expect(linear.addComment('IT:', 'hi')).rejects.toMatchObject({ code: 'unknown_workspace' });
  });

  it('rejects the whole fan-out when one workspace fails', async () => {
    const { ops, linear } = setup();

    ops.failNext = new LinearError('workspace is down', 'NETWORK');
    await expect(linear.listIssues({ openOnly: true, limit: 10 })).rejects.toMatchObject({ code: 'NETWORK' });

    ops.failNext = new LinearError('workspace is down', 'NETWORK');
    await expect(linear.listTeams()).rejects.toMatchObject({ code: 'NETWORK' });

    ops.failNext = new LinearError('workspace is down', 'NETWORK');
    await expect(linear.findUserByEmail('amina@uzsu.example')).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('rewrites an issue assignee to an email id, a prefixed id or null', async () => {
    const ghost: LinearIssue = anIssue(IT_TEAM, IT_STATES[0]!, 9, null, {
      assigneeId: 'ghost-user',
      assigneeName: 'Ghost',
      assigneeEmail: null,
    });
    const only = new FakeLinear({
      teams: [IT_TEAM],
      states: { [IT_TEAM.id]: IT_STATES },
      users: [AMINA],
      issues: [anIssue(IT_TEAM, IT_STATES[0]!, 7, AMINA), ghost, anIssue(IT_TEAM, IT_STATES[1]!, 8, null)],
    });
    const linear = new WorkspaceLinearClient([{ label: 'IT', client: only }]);

    const issues = await linear.listIssues({ openOnly: true, limit: 10 });

    expect(issues.map((issue) => issue.assigneeId)).toEqual([
      'email:amina@uzsu.example',
      'IT:ghost-user',
      null,
    ]);
  });

  it('serves the first workspace viewer under an email id', async () => {
    const { linear } = setup();

    expect((await linear.viewer()).id).toBe('email:raisbobo@uzsu.example');
  });

  it('gives the teams of the account that holds the address now, when it went to another account between two reads', async () => {
    const it = new FakeLinear({ teams: [IT_TEAM], users: [AMINA], members: { [IT_TEAM.id]: [AMINA.id] } });
    const ops = new FakeLinear({ teams: [OPS_TEAM], users: [{ id: 'ops-amina', name: 'Amina', email: 'amina@uzsu.example' }], members: { [OPS_TEAM.id]: ['ops-amina'] } });
    const linear = new WorkspaceLinearClient([{ label: 'IT', client: it }, { label: 'OPS', client: ops }]);
    const teams = async (): Promise<readonly string[] | undefined> => (await linear.userTeams('IT:it-amina'))?.teamIds;

    expect(await teams()).toEqual(['IT:it-team', 'OPS:ops-team']);
    ops.users.splice(0, 1, { id: 'ops-amina', name: 'Amina', email: 'old@uzsu.example' }, { id: 'ops-other', name: 'Amina Other', email: 'amina@uzsu.example' });
    expect(await teams()).toEqual(['IT:it-team']);
  });

  it('caches an assignee lookup per workspace for ten minutes', async () => {
    let now = 0;
    const { it, ops } = setup();
    const linear = new WorkspaceLinearClient(
      [
        { label: 'IT', client: it },
        { label: 'OPS', client: ops },
      ],
      { now: () => now },
    );

    await linear.updateIssue('OPS:ops-uuid-12', { assigneeId: 'email:bek@uzsu.example' });
    await linear.updateIssue('OPS:ops-uuid-12', { assigneeId: 'email:bek@uzsu.example' });
    expect(ops.reads.filter((read) => read === 'findUserByEmail')).toHaveLength(1);

    now = 10 * 60 * 1000;
    await linear.updateIssue('OPS:ops-uuid-12', { assigneeId: 'email:bek@uzsu.example' });
    expect(ops.reads.filter((read) => read === 'findUserByEmail')).toHaveLength(2);
  });

  it('prefixes ids even with one workspace', async () => {
    const only = new FakeLinear({
      teams: [IT_TEAM],
      states: { [IT_TEAM.id]: IT_STATES },
      users: [AMINA],
      issues: [anIssue(IT_TEAM, IT_STATES[0]!, 7, AMINA)],
    });
    const linear = new WorkspaceLinearClient([{ label: 'IT', client: only }]);

    expect((await linear.listTeams()).map((team) => team.id)).toEqual(['IT:it-team']);
    expect((await linear.getIssue('IT-7'))?.id).toBe('IT:it-uuid-7');
    expect((await linear.listIssues({ openOnly: true, limit: 10 })).map((issue) => issue.id)).toEqual([
      'IT:it-uuid-7',
    ]);
    expect((await linear.findUserByEmail('amina@uzsu.example'))?.id).toBe('email:amina@uzsu.example');
  });

  it('lists the users of every workspace once per email, and fails whole when one workspace fails', async () => {
    const a = new FakeLinear({ teams: [IT_TEAM], states: { [IT_TEAM.id]: IT_STATES }, users: [AMINA, { id: 'a-x', name: 'Only A', email: 'a@uzsu.example' }], issues: [] });
    const b = new FakeLinear({ teams: [OPS_TEAM], states: { [OPS_TEAM.id]: OPS_STATES }, users: [{ ...AMINA, id: 'b-amina', email: 'amina@uzsu.example' }, BEK], issues: [] });
    const linear = new WorkspaceLinearClient([
      { label: 'A', client: a },
      { label: 'B', client: b },
    ]);

    expect(await linear.listUsers()).toEqual([
      { id: 'A:it-amina', name: 'Amina', email: 'Amina@UzSU.example' },
      { id: 'A:a-x', name: 'Only A', email: 'a@uzsu.example' },
      { id: 'B:ops-bek', name: 'Bek', email: 'bek@uzsu.example' },
    ]);

    b.failNext = new LinearError('down', 'NETWORK');
    await expect(linear.listUsers()).rejects.toMatchObject({ code: 'NETWORK' });
  });
  it('gives a person the same id whichever workspace answers first', async () => {
    const make = () => {
      const a = new FakeLinear({ teams: [IT_TEAM], states: { [IT_TEAM.id]: IT_STATES }, users: [AMINA], issues: [] });
      const b = new FakeLinear({ teams: [OPS_TEAM], states: { [OPS_TEAM.id]: OPS_STATES }, users: [{ ...AMINA, id: 'b-amina' }], issues: [] });
      return { a, b };
    };
    const slow = <T extends FakeLinear>(client: T, ms: number): T => {
      const real = client.listUsers.bind(client);
      client.listUsers = async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return real();
      };
      return client;
    };
    const first = make();
    const aFirst = new WorkspaceLinearClient([
      { label: 'A', client: slow(first.a, 1) },
      { label: 'B', client: slow(first.b, 30) },
    ]);
    const second = make();
    const bFirst = new WorkspaceLinearClient([
      { label: 'B', client: slow(second.b, 1) },
      { label: 'A', client: slow(second.a, 30) },
    ]);

    expect((await aFirst.listUsers()).map((u) => u.id)).toEqual(['A:it-amina']);
    expect((await bFirst.listUsers()).map((u) => u.id)).toEqual(['A:it-amina']);
  });

  describe('labels', () => {
    const ITL = [{ id: 'it-label-event', name: 'Event' }];
    const OPSL = [{ id: 'ops-label-bug', name: 'Bug' }];

    function labelled() {
      const it = new FakeLinear({
        teams: [IT_TEAM],
        states: { [IT_TEAM.id]: IT_STATES },
        users: [AMINA],
        labels: { [IT_TEAM.id]: ITL },
        issues: [anIssue(IT_TEAM, IT_STATES[0]!, 7, AMINA, { labels: ['Event'], labelIds: ['it-label-event'] })],
      });
      const ops = new FakeLinear({
        teams: [OPS_TEAM],
        states: { [OPS_TEAM.id]: OPS_STATES },
        users: [BEK],
        labels: { [OPS_TEAM.id]: OPSL },
        issues: [anIssue(OPS_TEAM, OPS_STATES[0]!, 12, BEK)],
      });
      const linear = new WorkspaceLinearClient([
        { label: 'IT', client: it },
        { label: 'OPS', client: ops },
      ]);
      return { it, ops, linear };
    }

    it('prefixes label ids of a team list and of an issue', async () => {
      const { linear } = labelled();

      expect(await linear.listTeamLabels('IT:it-team')).toEqual([{ id: 'IT:it-label-event', name: 'Event' }]);
      expect((await linear.getIssue('IT-7'))?.labelIds).toEqual(['IT:it-label-event']);
    });

    it('strips the prefix of label ids on update and create', async () => {
      const { it, linear } = labelled();

      await linear.updateIssue('IT:it-uuid-7', { addedLabelIds: ['IT:it-label-event'], removedLabelIds: ['IT:it-label-old'] });
      await linear.createIssue({ teamId: 'IT:it-team', title: 'New', labelIds: ['IT:it-label-event'] });

      expect(it.mutations[0]).toEqual({ method: 'updateIssue', args: ['it-uuid-7', { addedLabelIds: ['it-label-event'], removedLabelIds: ['it-label-old'] }] });
      expect(it.mutations[1]!.args[0]).toMatchObject({ teamId: 'it-team', labelIds: ['it-label-event'] });
    });

    it('refuses a label id of another workspace', async () => {
      const { it, ops, linear } = labelled();

      await expect(linear.updateIssue('IT:it-uuid-7', { addedLabelIds: ['OPS:ops-label-bug'] })).rejects.toMatchObject({ code: 'workspace_mismatch' });
      await expect(linear.updateIssue('IT:it-uuid-7', { removedLabelIds: ['OPS:ops-label-bug'] })).rejects.toMatchObject({ code: 'workspace_mismatch' });
      await expect(linear.createIssue({ teamId: 'IT:it-team', title: 'New', labelIds: ['OPS:ops-label-bug'] })).rejects.toMatchObject({ code: 'workspace_mismatch' });
      expect(it.mutations).toEqual([]);
      expect(ops.mutations).toEqual([]);
    });
  });
});
