import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { HttpLinearClient } from '../../../src/linear/http';
import { WorkspaceLinearClient, emailId } from '../../../src/linear/workspaces';
import { createLogger } from '../../../src/logger';
import { assigneeLabel, isAssignedTo, isOpen, isRemoved, listAssigned, listBoardIssues, OPEN_STATE_TYPES } from '../../../src/reminders/issues';
import { FakeLinear, makeIssue, STATES, TEAMS } from '../../helpers/reminderLinear';

// The reads the reminder features added to the Linear clients: a state-type
// filter for the board query, the trashed and archived markers, and the
// union of a person's work over several workspaces by email.

interface Sent {
  query: string;
  variables: Record<string, unknown>;
}

function httpClient(answers: unknown[]) {
  const sent: Sent[] = [];
  const logger = createLogger('trace', new Writable({ write: (_c, _e, cb) => cb() }));
  const fetchStub = (_url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push(JSON.parse(init?.body as string) as Sent);
    return Promise.resolve(new Response(JSON.stringify(answers.shift()), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  return { linear: new HttpLinearClient({ apiKey: 'lin_api_test_key_not_real', logger, fetch: fetchStub, sleep: () => Promise.resolve() }), sent };
}

const NODE = {
  id: 'uuid-1',
  identifier: 'OPS-1',
  title: 'Book the hall',
  url: 'https://linear.app/x/issue/OPS-1',
  dueDate: '2026-11-20',
  updatedAt: '2026-11-18T10:00:00.000Z',
  team: { id: 't1', key: 'OPS', name: 'Operations' },
  state: { id: 's1', name: 'In Progress', type: 'started', position: 2 },
  assignee: { id: 'u1', name: 'Amina', email: 'amina@uzsu.example' },
};

describe('HttpLinearClient list reads for the reminder features', () => {
  it('filters by state types for the board query, and by "not closed" otherwise', async () => {
    const { linear, sent } = httpClient([{ data: { issues: { nodes: [], pageInfo: { hasNextPage: false } } } }, { data: { issues: { nodes: [], pageInfo: { hasNextPage: false } } } }]);
    await linear.listIssues({ openOnly: true, stateTypes: ['unstarted', 'started'], limit: 3000 });
    await linear.listIssues({ assigneeId: 'u1', openOnly: true, limit: 1000 });
    expect(sent[0]!.variables.filter).toEqual({ state: { type: { in: ['unstarted', 'started'] } } });
    expect(sent[1]!.variables.filter).toEqual({ assignee: { id: { eq: 'u1' } }, state: { type: { nin: ['completed', 'canceled'] } } });
  });

  it('asks for the trashed and archived markers and keeps them on the issue only when set', async () => {
    const { linear, sent } = httpClient([
      {
        data: {
          issues: {
            nodes: [NODE, { ...NODE, id: 'uuid-2', identifier: 'OPS-2', trashed: true, archivedAt: '2026-11-18T09:00:00.000Z' }],
            pageInfo: { hasNextPage: false },
          },
        },
      },
    ]);
    const [live, removed] = await linear.listIssues({ openOnly: true, limit: 10 });
    expect(sent[0]!.query).toContain('trashed');
    expect(sent[0]!.query).toContain('archivedAt');
    expect(live).not.toHaveProperty('trashed');
    expect(isRemoved(live!)).toBe(false);
    expect(removed).toMatchObject({ trashed: true, archivedAt: '2026-11-18T09:00:00.000Z' });
    expect(isRemoved(removed!)).toBe(true);
  });
});

/** A second workspace: its own team, whose review state has another name. */
const DESIGN_STATES = [
  { id: 'dx-todo', name: 'Todo', type: 'unstarted', position: 1 },
  { id: 'dx-qa', name: 'Ready for QA', type: 'started', position: 2 },
  { id: 'dx-done', name: 'Done', type: 'completed', position: 3 },
];

describe('a person\'s work over several workspaces', () => {
  function workspaces() {
    const main = new FakeLinear();
    main.addUser({ id: 'main-amina', name: 'Amina Karimova', email: 'amina@uzsu.example' });
    main.setIssue(makeIssue({ id: 'm1', identifier: 'OPS-1', dueDate: '2026-10-28', assigneeId: 'lu-amina', team: TEAMS.ops }));
    // The fake knows users by LINEAR_USERS ids; give Amina the id of the main workspace.
    main.setIssue({ ...main.issues.get('m1')!, assigneeId: 'main-amina', assigneeEmail: 'amina@uzsu.example' });
    const design = new FakeLinear();
    design.addUser({ id: 'design-amina', name: 'Amina Karimova', email: 'Amina@UzSU.example' });
    design.teamStates.set('team-design', DESIGN_STATES);
    design.setIssue({
      ...makeIssue({ id: 'd1', identifier: 'DES-1', dueDate: '2026-10-29', team: TEAMS.design, state: DESIGN_STATES[1]! }),
      assigneeId: 'design-amina',
      assigneeName: 'Amina Karimova',
      assigneeEmail: 'amina@uzsu.example',
    });
    design.setIssue({
      ...makeIssue({ id: 'd2', identifier: 'DES-2', team: TEAMS.design, state: STATES.todo }),
      assigneeId: 'design-other',
      assigneeName: 'Other',
      assigneeEmail: 'other@uzsu.example',
    });
    const client = new WorkspaceLinearClient([
      { label: 'MAIN', client: main },
      { label: 'DESIGN', client: design },
    ]);
    return { main, design, client };
  }

  it('lists the union of the issues assigned to an email, each id carrying its workspace', async () => {
    const { client } = workspaces();
    const issues = await listAssigned(client, 'AMINA@uzsu.example');
    expect(issues.map((i) => i.id).sort()).toEqual(['DESIGN:d1', 'MAIN:m1']);
    expect(issues.every((i) => isAssignedTo(i, 'amina@uzsu.example'))).toBe(true);
    expect(issues.every((i) => i.assigneeId === emailId('amina@uzsu.example'))).toBe(true);
  });

  it('matches the review state by name in whichever workspace the issue lives', async () => {
    const { client } = workspaces();
    const issues = await listAssigned(client, 'amina@uzsu.example');
    const main = issues.find((i) => i.id === 'MAIN:m1')!;
    const design = issues.find((i) => i.id === 'DESIGN:d1')!;
    expect(isOpen(main, 'In Review')).toBe(true);
    expect(isOpen(design, 'In Review')).toBe(true);
    // With the design workspace's review state configured, only its issue is in review.
    expect(isOpen(design, 'Ready for QA')).toBe(false);
    expect(isOpen(main, 'Ready for QA')).toBe(true);
  });

  it('reads the board query from every workspace, with the state types passed through', async () => {
    const { client, main, design } = workspaces();
    const issues = await listBoardIssues(client);
    expect(issues.map((i) => i.id).sort()).toEqual(['DESIGN:d1', 'DESIGN:d2', 'MAIN:m1']);
    expect(OPEN_STATE_TYPES).toEqual(['unstarted', 'started']);
    expect(main.callsOf('listOpenIssues')).toHaveLength(1);
    expect(design.callsOf('listOpenIssues')).toHaveLength(1);
  });

  it('names an assignee on a board by the people file, then Linear, never by an email', async () => {
    const { client } = workspaces();
    const [issue] = (await listBoardIssues(client)).filter((i) => i.id === 'DESIGN:d2');
    expect(assigneeLabel(issue!, { byEmail: () => undefined })).toBe('Other');
  });

  it('fails the whole read when one workspace fails, so a partial answer is never taken for a complete one', async () => {
    const { client, design } = workspaces();
    design.failNext('listAssignedOpenIssues');
    await expect(listAssigned(client, 'amina@uzsu.example')).rejects.toThrow();
  });
});
