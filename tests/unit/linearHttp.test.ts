import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { HttpLinearClient } from '../../src/linear/http';
import { LinearError } from '../../src/linear/types';
import { createLogger } from '../../src/logger';

const KEY = 'lin_api_test_key_not_real';

interface Sent {
  query: string;
  variables: Record<string, unknown>;
  authorization: string;
}

function client(answers: (Response | Error)[]) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer | string, _e, cb) {
        logs.push(chunk.toString());
        cb();
      },
    }),
  );
  const fetchStub = (_url: unknown, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(init?.body as string) as { query: string; variables: Record<string, unknown> };
    sent.push({ ...body, authorization: String((init?.headers as Record<string, string>).Authorization) });
    const next = answers.shift();
    if (!next) return Promise.reject(new Error('no answer'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const linear = new HttpLinearClient({ apiKey: KEY, logger, fetch: fetchStub, sleep: () => Promise.resolve() });
  return { linear, sent, logs };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ISSUE = {
  id: 'uuid-1',
  identifier: 'OPS-12',
  title: 'Book the hall',
  url: 'https://linear.app/x/issue/OPS-12',
  dueDate: '2026-11-20',
  updatedAt: '2026-11-18T10:00:00.000Z',
  team: { id: 't1', key: 'OPS', name: 'Operations' },
  state: { id: 's1', name: 'Todo', type: 'unstarted', position: 1 },
  assignee: null,
  description: 'Ask first.',
  trashed: false,
  archivedAt: null,
};

describe('HttpLinearClient', () => {
  it('sends the bare key and maps an issue', async () => {
    const { linear, sent } = client([json({ data: { issue: ISSUE } })]);

    const issue = await linear.getIssue('OPS-12');

    expect(sent[0]!.authorization).toBe(KEY);
    expect(sent[0]!.variables).toEqual({ id: 'OPS-12' });
    expect(issue).toMatchObject({ identifier: 'OPS-12', team: { key: 'OPS' }, assigneeId: null, description: 'Ask first.' });
  });

  it('answers null for a missing, trashed or archived issue', async () => {
    const { linear } = client([
      json({ data: null, errors: [{ message: 'Entity not found: Issue', extensions: { code: 'INPUT_ERROR' } }] }),
      json({ data: { issue: { ...ISSUE, trashed: true } } }),
      json({ data: { issue: { ...ISSUE, archivedAt: '2026-01-01T00:00:00Z' } } }),
    ]);

    expect(await linear.getIssue('OPS-1')).toBeNull();
    expect(await linear.getIssue('OPS-12')).toBeNull();
    expect(await linear.getIssue('OPS-12')).toBeNull();
  });

  it('builds the issue filter from the query', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [ISSUE] } } }), json({ data: { issues: { nodes: [] } } })]);

    await linear.listIssues({ assigneeId: 'u1', teamId: 't1', openOnly: true, dueOnOrBefore: '2026-11-15', limit: 50 });
    await linear.listIssues({ unassigned: true, openOnly: false, limit: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 50,
      after: null,
      filter: {
        assignee: { id: { eq: 'u1' } },
        team: { id: { eq: 't1' } },
        state: { type: { nin: ['completed', 'canceled'] } },
        dueDate: { lte: '2026-11-15' },
      },
    });
    expect(sent[1]!.variables).toEqual({ first: 10, after: null, filter: { assignee: { null: true } } });
  });

  it('filters issues whose title or description holds every word, case ignored', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [] } } })]);

    await linear.listIssues({ words: ['spring', 'poster'], openOnly: false, limit: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 10,
      after: null,
      filter: {
        and: [
          { or: [{ title: { containsIgnoreCase: 'spring' } }, { description: { containsIgnoreCase: 'spring' } }] },
          { or: [{ title: { containsIgnoreCase: 'poster' } }, { description: { containsIgnoreCase: 'poster' } }] },
        ],
      },
    });
  });

  it('keeps the team filter beside the word filter', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [] } } })]);

    await linear.listIssues({ words: ['venue'], teamId: 'team-ops', openOnly: false, limit: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 10,
      after: null,
      filter: {
        team: { id: { eq: 'team-ops' } },
        and: [{ or: [{ title: { containsIgnoreCase: 'venue' } }, { description: { containsIgnoreCase: 'venue' } }] }],
      },
    });
  });

  it('pages through the matches with the cursor until there are no more, up to the limit', async () => {
    const page = (identifiers: string[], next: string | null) =>
      json({
        data: {
          issues: {
            nodes: identifiers.map((identifier) => ({ ...ISSUE, id: identifier, identifier })),
            pageInfo: { hasNextPage: next !== null, endCursor: next },
          },
        },
      });
    const { linear, sent } = client([page(['OPS-1', 'OPS-2'], 'c1'), page(['OPS-3'], null)]);

    const issues = await linear.listIssues({ openOnly: true, limit: 500 });

    expect(issues.map((i) => i.identifier)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect(sent.map((s) => [s.variables.first, s.variables.after])).toEqual([
      [100, null],
      [100, 'c1'],
    ]);
    expect(sent[0]!.query).toContain('pageInfo { hasNextPage endCursor }');
    expect(sent[0]!.query).toContain('orderBy: updatedAt');

    const capped = client([page(['OPS-1', 'OPS-2'], 'c1'), page(['OPS-3'], 'c2')]);
    expect((await capped.linear.listIssues({ openOnly: true, limit: 3 })).map((i) => i.identifier)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect(capped.sent.map((s) => s.variables.first)).toEqual([3, 1]);
    expect(capped.logs.join('')).toContain('linear_issue_list_capped');
  });

  it('sends only the fields of an update, with null to clear', async () => {
    const { linear, sent } = client([json({ data: { issueUpdate: { success: true } } }), json({ data: { issueUpdate: { success: true } } })]);

    await linear.updateIssue('uuid-1', { dueDate: null });
    await linear.updateIssue('uuid-1', { assigneeId: 'u2' });

    expect(sent.map((s) => s.variables)).toEqual([
      { id: 'uuid-1', input: { dueDate: null } },
      { id: 'uuid-1', input: { assigneeId: 'u2' } },
    ]);
    expect(sent[0]!.query).toContain('issueUpdate(id: $id, input: $input)');
  });

  it('selects the priority and keeps only integers 0 to 4', async () => {
    const values = [0, 2, null, 7, 1, 1.5, 4];
    const { linear, sent } = client(values.map((priority) => json({ data: { issue: { ...ISSUE, priority } } })));

    const seen = [];
    for (let i = 0; i < values.length; i++) seen.push((await linear.getIssue('OPS-12'))?.priority);

    expect(sent[0]!.query).toContain('priority');
    expect(seen).toEqual([0, 2, undefined, undefined, 1, undefined, 4]);
  });

  it('sends priority 0 and 2 in an update', async () => {
    const { linear, sent } = client([json({ data: { issueUpdate: { success: true } } }), json({ data: { issueUpdate: { success: true } } })]);

    await linear.updateIssue('uuid-1', { priority: 0 });
    await linear.updateIssue('uuid-1', { priority: 2 });

    expect(sent.map((s) => s.variables)).toEqual([
      { id: 'uuid-1', input: { priority: 0 } },
      { id: 'uuid-1', input: { priority: 2 } },
    ]);
  });

  it('sends the priority of a new issue', async () => {
    const { linear, sent } = client([json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } })]);

    await linear.createIssue({ teamId: 't1', title: 'New', priority: 2 });

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', priority: 2 } });
  });

  it('creates an issue and comments', async () => {
    const { linear, sent } = client([
      json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } }),
      json({ data: { commentCreate: { success: true } } }),
    ]);

    expect(await linear.createIssue({ teamId: 't1', title: 'New', dueDate: '2026-12-01' })).toEqual({
      id: 'uuid-99',
      identifier: 'OPS-99',
      url: 'https://linear.app/x/issue/OPS-99',
    });
    await linear.addComment('uuid-1', 'RaisBobo, for Amina:\n\nhi');

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', dueDate: '2026-12-01' } });
    expect(sent[1]!.variables).toEqual({ issueId: 'uuid-1', body: 'RaisBobo, for Amina:\n\nhi' });
  });

  it('lists a team\'s labels with the team filter, pages with the cursor and skips group labels', async () => {
    const { linear, sent } = client([
      json({
        data: {
          issueLabels: {
            nodes: [
              { id: 'l1', name: 'Event', isGroup: false },
              { id: 'l2', name: 'Priority', isGroup: true },
              { id: 'bad', name: '' },
            ],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
          },
        },
      }),
      json({ data: { issueLabels: { nodes: [{ id: 'l3', name: 'design', isGroup: false }], pageInfo: { hasNextPage: false, endCursor: null } } } }),
    ]);

    expect(await linear.listTeamLabels('t1')).toEqual([
      { id: 'l1', name: 'Event' },
      { id: 'l3', name: 'design' },
    ]);

    expect(sent.map((s) => s.variables)).toEqual([
      { team: 't1', after: null },
      { team: 't1', after: 'c1' },
    ]);
    expect(sent[0]!.query).toContain('filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }');
    expect(sent[0]!.query).toContain('isGroup');
  });

  it('reads the labels of an issue and bounds the nested connection', async () => {
    const { linear, sent } = client([json({ data: { issue: { ...ISSUE, labels: { nodes: [{ id: 'l1', name: 'Event' }, { id: 'l3', name: 'design' }, { name: 'bad' }] } } } }), json({ data: { issue: ISSUE } })]);

    const issue = await linear.getIssue('OPS-12');
    const plain = await linear.getIssue('OPS-12');

    expect(issue).toMatchObject({ labels: ['Event', 'design'], labelIds: ['l1', 'l3'] });
    expect(plain).not.toHaveProperty('labels');
    expect(sent[0]!.query).toContain('labels(first: 20) { nodes { id name } }');
  });

  it('sends the title and the label delta of an update, and the labels of a new issue', async () => {
    const { linear, sent } = client([
      json({ data: { issueUpdate: { success: true } } }),
      json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } }),
    ]);

    await linear.updateIssue('uuid-1', { title: 'Hall booked', addedLabelIds: ['l1'], removedLabelIds: ['l2'] });
    await linear.createIssue({ teamId: 't1', title: 'New', labelIds: ['l1', 'l3'] });

    expect(sent[0]!.variables).toEqual({ id: 'uuid-1', input: { title: 'Hall booked', addedLabelIds: ['l1'], removedLabelIds: ['l2'] } });
    expect(sent[1]!.variables).toEqual({ input: { teamId: 't1', title: 'New', labelIds: ['l1', 'l3'] } });
  });

  it('rejects an unsuccessful mutation', async () => {
    const { linear } = client([json({ data: { issueUpdate: { success: false } } })]);

    await expect(linear.updateIssue('uuid-1', { stateId: 's2' })).rejects.toMatchObject({ code: 'REJECTED' });
  });

  it('waits out one rate limit, and never puts the key into an error or a log', async () => {
    const { linear, logs } = client([new Response('', { status: 429, headers: { 'retry-after': '1' } }), json({ data: { teams: { nodes: [] } } })]);
    expect(await linear.listTeams()).toEqual([]);

    const failing = client([new Error(`connect failed with ${KEY}`)]);
    const error = (await failing.linear.viewer().catch((e: unknown) => e)) as LinearError;
    expect(error).toBeInstanceOf(LinearError);
    expect(error.code).toBe('NETWORK');
    expect(error.message).not.toContain(KEY);
    expect([...logs, ...failing.logs].join('')).not.toContain(KEY);
  });

  it('lists active users page by page with the cursor and skips deactivated and malformed ones', async () => {
    const { linear, sent } = client([
      json({
        data: {
          users: {
            nodes: [
              { id: 'u1', name: 'Amina K.', email: 'amina@uzsu.example', active: true },
              { id: 'u2', name: 'Gone', email: 'gone@uzsu.example', active: false },
              { id: 'u3', name: 'No Email' },
            ],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
          },
        },
      }),
      json({ data: { users: { nodes: [{ id: 'u4', name: 'Bek N.', email: 'bek@uzsu.example', active: true }], pageInfo: { hasNextPage: false, endCursor: null } } } }),
    ]);

    expect(await linear.listUsers()).toEqual([
      { id: 'u1', name: 'Amina K.', email: 'amina@uzsu.example' },
      { id: 'u4', name: 'Bek N.', email: 'bek@uzsu.example' },
    ]);
    expect(sent.map((request) => request.variables)).toEqual([{ after: null }, { after: 'c1' }]);
  });
  it('adds a user to a team only when they are not a member, and sends the membership input', async () => {
    const empty = { data: { team: { members: { nodes: [{ id: 'u1', name: 'A', email: 'a@example.test', active: true }], pageInfo: { hasNextPage: false, endCursor: null } } } } };
    const { linear, sent } = client([json(empty), json(empty), json({ data: { teamMembershipCreate: { success: true } } })]);

    expect(await linear.addTeamMember('t1', 'u1')).toBe('already');
    expect(await linear.addTeamMember('t1', 'u2')).toBe('added');
    expect(sent.map((request) => request.variables)).toEqual([{ id: 't1', after: null }, { id: 't1', after: null }, { input: { teamId: 't1', userId: 'u2' } }]);
    expect(sent[2]!.query).toContain('teamMembershipCreate');
  });

  it('adds a project member by sending the whole member list, and reports an existing member without a mutation', async () => {
    const members = { data: { project: { members: { nodes: [{ id: 'u1' }, { id: 'u2' }], pageInfo: { hasNextPage: false, endCursor: null } } } } };
    const { linear, sent } = client([json(members), json({ data: { projectUpdate: { success: true } } }), json(members)]);

    expect(await linear.addProjectMember('p1', 'u3')).toBe('added');
    expect(await linear.addProjectMember('p1', 'u2')).toBe('already');
    expect(sent[1]!.variables).toEqual({ id: 'p1', input: { memberIds: ['u1', 'u2', 'u3'] } });
    expect(sent).toHaveLength(3);
  });

  it('sends a workspace invite with the role and team, and maps a permission refusal to FORBIDDEN without its text', async () => {
    const { linear, sent } = client([
      json({ data: { organizationInviteCreate: { success: true } } }),
      json({ errors: [{ message: 'Forbidden: you need admin access to invite users', extensions: { code: 'FORBIDDEN' } }], data: null }),
    ]);

    await linear.inviteToWorkspace({ email: 'new@example.test', role: 'member', teamId: 't1' });
    expect(sent[0]!.variables).toEqual({ input: { email: 'new@example.test', role: 'user', teamIds: ['t1'] } });
    const error = await linear.inviteToWorkspace({ email: 'new@example.test', role: 'guest' }).catch((e: unknown) => e as LinearError);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as LinearError).code).toBe('FORBIDDEN');
    expect((error as LinearError).message).not.toContain('admin access');
    expect(sent[1]!.variables).toEqual({ input: { email: 'new@example.test', role: 'guest' } });
  });

  it('reads projects with status, lead, teams and percent, filters by status, and reads one with members and milestones', async () => {
    const node = (id: string, name: string, status: string) => ({
      id,
      name,
      url: `https://linear.app/x/project/${id}`,
      targetDate: '2026-12-20',
      progress: 0.456,
      status: { name: status, type: status === 'Done' ? 'completed' : 'started' },
      lead: { name: 'Lead' },
      teams: { nodes: [{ id: 't1', key: 'OPS', name: 'Operations' }] },
    });
    const { linear, sent } = client([
      json({ data: { projects: { nodes: [node('p1', 'One', 'In Progress'), node('p2', 'Two', 'Done')], pageInfo: { hasNextPage: false, endCursor: null } } } }),
      json({ data: { project: { ...node('p1', 'One', 'In Progress'), description: 'Text', members: { nodes: [{ id: 'u1', name: 'A', email: 'a@example.test', active: true }] }, projectMilestones: { nodes: [{ name: 'M1', targetDate: '2026-11-30' }] } } } }),
    ]);

    const projects = await linear.listProjects({ state: 'started', query: 'o', limit: 50 });
    expect(projects.map((project) => [project.name, project.status, project.progress, project.leadName, project.teams[0]!.key])).toEqual([['One', 'In Progress', 46, 'Lead', 'OPS']]);
    expect(sent[0]!.variables).toMatchObject({ filter: { name: { containsIgnoreCase: 'o' } } });
    const detail = await linear.getProject('p1');
    expect(detail).toMatchObject({ description: 'Text', milestones: [{ name: 'M1', targetDate: '2026-11-30' }], members: [{ id: 'u1', name: 'A', active: true }] });
  });

  it('lists views with their team, owner and link, keeping only the asked team', async () => {
    const view = (id: string, team: string | null) => ({ id, name: id, description: null, shared: true, slugId: `slug-${id}`, team: team === null ? null : { id: team }, owner: { name: 'Owner' } });
    const { linear } = client([json({ data: { organization: { urlKey: 'example' }, customViews: { nodes: [view('v1', 't1'), view('v2', 't2'), view('v3', null)], pageInfo: { hasNextPage: false, endCursor: null } } } })]);

    expect(await linear.listViews({ teamId: 't1', limit: 50 })).toEqual([
      { id: 'v1', name: 'v1', description: null, ownerName: 'Owner', shared: true, teamId: 't1', url: 'https://linear.app/example/view/slug-v1' },
    ]);
  });
});
