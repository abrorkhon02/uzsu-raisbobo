import {
  CLOSED_STATE_TYPES,
  type CreatedIssue,
  type IssueQuery,
  type IssueUpdate,
  type LinearClient,
  type LinearIssue,
  type LinearState,
  type LinearTeam,
  type LinearUser,
  type LinearError,
  type NewIssue,
  type UserTeams,
} from '../../src/linear/types';

// In-memory Linear workspace. Mutations are recorded in `mutations`, so a
// test can prove that nothing was written.

export interface Mutation {
  method: 'updateIssue' | 'addComment' | 'createIssue';
  args: unknown[];
}

export const TEAMS: LinearTeam[] = [
  { id: 'team-ops', key: 'OPS', name: 'Operations' },
  { id: 'team-it', key: 'IT', name: 'Germany IT' },
];

export const STATES: Record<string, LinearState[]> = {
  'team-ops': [
    { id: 'ops-backlog', name: 'Backlog', type: 'backlog', position: 0 },
    { id: 'ops-todo', name: 'Todo', type: 'unstarted', position: 1 },
    { id: 'ops-progress', name: 'In Progress', type: 'started', position: 2 },
    { id: 'ops-review', name: 'In Review', type: 'started', position: 3 },
    { id: 'ops-done', name: 'Done', type: 'completed', position: 4 },
    { id: 'ops-canceled', name: 'Canceled', type: 'canceled', position: 5 },
  ],
  'team-it': [
    { id: 'it-todo', name: 'Todo', type: 'unstarted', position: 1 },
    { id: 'it-progress', name: 'Doing', type: 'started', position: 2 },
    { id: 'it-done', name: 'Shipped', type: 'completed', position: 3 },
    { id: 'it-canceled', name: 'Dropped', type: 'canceled', position: 4 },
  ],
};

export const USERS: LinearUser[] = [
  { id: 'lu-amina', name: 'Amina K.', email: 'amina@uzsu.example' },
  { id: 'lu-bek', name: 'Bek N.', email: 'bek@uzsu.example' },
  { id: 'lu-bot', name: 'RaisBobo', email: 'raisbobo@uzsu.example' },
];

function issue(
  n: number,
  team: LinearTeam,
  title: string,
  stateId: string,
  assignee: LinearUser | null,
  dueDate: string | null,
  description: string | null = null,
): LinearIssue {
  const state = STATES[team.id]!.find((s) => s.id === stateId)!;
  return {
    id: `issue-${team.key}-${n}`,
    identifier: `${team.key}-${n}`,
    title,
    url: `https://linear.app/example/issue/${team.key}-${n}`,
    dueDate,
    updatedAt: '2026-11-01T10:00:00.000Z',
    team,
    state,
    assigneeId: assignee?.id ?? null,
    assigneeName: assignee?.name ?? null,
    assigneeEmail: assignee?.email ?? null,
    description,
  };
}

function defaultIssues(): LinearIssue[] {
  return [
    issue(12, TEAMS[0]!, 'Book the hall for the winter meetup', 'ops-todo', USERS[0]!, '2026-11-20', 'Ask the university first.'),
    issue(13, TEAMS[0]!, 'Order tea for the meetup', 'ops-progress', USERS[1]!, '2026-11-10'),
    issue(14, TEAMS[0]!, 'Archive old photos', 'ops-done', USERS[0]!, null),
    issue(7, TEAMS[1]!, 'Renew the domain', 'it-todo', null, '2026-12-01'),
  ];
}

/** What a fake workspace holds; every field defaults to the module fixtures. */
export interface FakeLinearOptions {
  teams?: LinearTeam[];
  states?: Record<string, LinearState[]>;
  users?: LinearUser[];
  issues?: LinearIssue[];
  /** Team id to the ids of its members; every user is in every team when left out. */
  members?: Record<string, string[]>;
}

export class FakeLinear implements LinearClient {
  readonly mutations: Mutation[] = [];
  /** Names of every read call, in order. */
  readonly reads: string[] = [];
  /** The next call of any method rejects with this error. */
  failNext: LinearError | null = null;
  /** While set, every mutation waits for this promise before it answers, like a slow Linear. */
  gate: Promise<void> | null = null;
  readonly teams: LinearTeam[];
  readonly states: Record<string, LinearState[]>;
  readonly users: LinearUser[];
  readonly issues: LinearIssue[];
  /** Team id to the ids of its members; a test changes it to move people between teams. */
  readonly members: Record<string, string[]>;
  private nextNumber = 100;

  constructor(options: FakeLinearOptions = {}) {
    this.teams = options.teams ?? [...TEAMS];
    this.states = options.states ?? STATES;
    this.users = options.users ?? [...USERS];
    this.issues = options.issues ?? defaultIssues();
    this.members = options.members ?? Object.fromEntries(this.teams.map((team) => [team.id, this.users.map((user) => user.id)]));
  }

  private check(): void {
    const error = this.failNext;
    if (error) {
      this.failNext = null;
      throw error;
    }
  }

  viewer(): Promise<LinearUser> {
    this.reads.push('viewer');
    return Promise.resolve(USERS[2]!);
  }

  findUserByEmail(email: string): Promise<LinearUser | null> {
    this.reads.push('findUserByEmail');
    this.check();
    return Promise.resolve(this.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null);
  }

  /** A fake workspace is one workspace, so every team id belongs to it. */
  findUserInWorkspace(email: string): Promise<LinearUser | null> {
    this.reads.push('findUserInWorkspace');
    this.check();
    return Promise.resolve(this.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null);
  }

  getIssue(idOrIdentifier: string): Promise<LinearIssue | null> {
    this.reads.push('getIssue');
    this.check();
    const found = this.issues.find((i) => i.id === idOrIdentifier || i.identifier === idOrIdentifier.toUpperCase());
    return Promise.resolve(found ? { ...found } : null);
  }

  listIssues(query: IssueQuery): Promise<LinearIssue[]> {
    this.reads.push('listIssues');
    this.check();
    const result = this.issues
      .filter((i) => (query.assigneeId ? i.assigneeId === query.assigneeId : true))
      .filter((i) => (query.unassigned ? i.assigneeId === null : true))
      .filter((i) => (query.teamId ? i.team.id === query.teamId : true))
      .filter((i) => (query.titleContains ? i.title.toLowerCase().includes(query.titleContains.toLowerCase()) : true))
      .filter((i) => (query.openOnly ? !CLOSED_STATE_TYPES.includes(i.state.type) : true))
      .filter((i) => (query.dueOnOrBefore ? i.dueDate !== null && i.dueDate <= query.dueOnOrBefore : true))
      .slice(0, query.limit)
      .map((i) => ({ ...i, description: null }));
    return Promise.resolve(result);
  }

  listTeams(): Promise<LinearTeam[]> {
    this.reads.push('listTeams');
    this.check();
    return Promise.resolve([...this.teams]);
  }

  listUsers(): Promise<LinearUser[]> {
    this.reads.push('listUsers');
    this.check();
    return Promise.resolve([...this.users]);
  }

  listTeamStates(teamId: string): Promise<LinearState[]> {
    this.reads.push('listTeamStates');
    this.check();
    return Promise.resolve([...(this.states[teamId] ?? [])]);
  }

  userTeams(userId: string): Promise<UserTeams | null> {
    this.reads.push('userTeams');
    this.check();
    const user = this.users.find((u) => u.id === userId);
    if (!user) return Promise.resolve(null);
    const teamIds = this.teams.filter((team) => (this.members[team.id] ?? []).includes(userId)).map((team) => team.id);
    return Promise.resolve({ user: { ...user }, teamIds });
  }

  teamMembers(teamId: string): Promise<LinearUser[]> {
    this.reads.push('teamMembers');
    this.check();
    const ids = this.members[teamId] ?? [];
    return Promise.resolve(this.users.filter((u) => ids.includes(u.id)).map((u) => ({ ...u })));
  }

  async updateIssue(issueId: string, update: IssueUpdate): Promise<void> {
    this.mutations.push({ method: 'updateIssue', args: [issueId, update] });
    this.check();
    await this.gate;
  }

  async addComment(issueId: string, body: string): Promise<void> {
    this.mutations.push({ method: 'addComment', args: [issueId, body] });
    this.check();
    await this.gate;
  }

  async createIssue(input: NewIssue): Promise<CreatedIssue> {
    this.mutations.push({ method: 'createIssue', args: [input] });
    this.check();
    await this.gate;
    const team = this.teams.find((t) => t.id === input.teamId)!;
    this.nextNumber += 1;
    const identifier = `${team.key}-${this.nextNumber}`;
    return { id: `issue-${identifier}`, identifier, url: `https://linear.app/example/issue/${identifier}` };
  }
}
