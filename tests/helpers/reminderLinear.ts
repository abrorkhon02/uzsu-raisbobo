import {
  LinearError,
  type Authorize,
  type CreatedIssue,
  type InviteOutcome,
  type IssueQuery,
  type IssueUpdate,
  type LinearAccount,
  type LinearClient,
  type LinearComment,
  type LinearIssue,
  type LinearLabel,
  type LinearState,
  type LinearTeam,
  type LinearUser,
  type NewIssue,
  type ProjectAddResult,
  type UserTeams,
  type WorkspacePeople,
} from '../../src/linear/types';

// In-memory Linear workspace for the reminder tests. It is wrapped in a
// WorkspaceLinearClient by the harness, like production. Reads return every
// issue of the user (or of the workspace) whatever its state, so the bot's
// own filtering is what the tests exercise. Writes change the stored issue.

export const STATES = {
  todo: { id: 'st-todo', name: 'Todo', type: 'unstarted', position: 1 },
  progress: { id: 'st-progress', name: 'In Progress', type: 'started', position: 2 },
  review: { id: 'st-review', name: 'In Review', type: 'started', position: 3 },
  done: { id: 'st-done', name: 'Done', type: 'completed', position: 4 },
  canceled: { id: 'st-canceled', name: 'Canceled', type: 'canceled', position: 5 },
} satisfies Record<string, LinearState>;

export const TEAMS = {
  ops: { id: 'team-ops', key: 'OPS', name: 'Operations' },
  /** A team whose workflow has no "In Review" state. */
  design: { id: 'team-design', key: 'DES', name: 'Design' },
} satisfies Record<string, LinearTeam>;

/** The Linear users of the tests, by id: the name and email an issue shows for its assignee. */
export const LINEAR_USERS: Record<string, { name: string; email: string }> = {
  'lu-amina': { name: 'Amina Karimova', email: 'amina.karimova@example.org' },
  'lu-bek': { name: 'Bekzod Nurov', email: 'bekzod@example.org' },
  'lu-dilnoza': { name: 'Dilnoza Saidova', email: 'dilnoza@example.org' },
  'lu-outsider': { name: 'Olga Outsider', email: 'olga@example.org' },
};

export interface IssueSpec {
  id: string;
  identifier?: string;
  title?: string;
  dueDate?: string | null;
  team?: LinearTeam;
  state?: LinearState;
  assigneeId?: string | null;
  url?: string;
  /** A task deleted in Linear: Linear keeps it, with its old state and assignee, trashed and archived. */
  trashed?: boolean;
  archivedAt?: string | null;
  /** When it was canceled. */
  canceledAt?: string;
  /** The main task this is a part of. */
  parentId?: string;
}

export function makeIssue(spec: IssueSpec): LinearIssue {
  const assigneeId = spec.assigneeId === undefined ? null : spec.assigneeId;
  return {
    id: spec.id,
    identifier: spec.identifier ?? `OPS-${spec.id.replace(/\D/g, '') || '1'}`,
    title: spec.title ?? `Task ${spec.id}`,
    url: spec.url ?? `https://linear.app/example/issue/${spec.identifier ?? spec.id}`,
    dueDate: spec.dueDate === undefined ? null : spec.dueDate,
    updatedAt: '2026-10-01T10:00:00.000Z',
    team: spec.team ?? TEAMS.ops,
    state: spec.state ?? STATES.progress,
    assigneeId,
    assigneeName: assigneeId ? (LINEAR_USERS[assigneeId]?.name ?? 'Someone') : null,
    assigneeEmail: assigneeId ? (LINEAR_USERS[assigneeId]?.email ?? null) : null,
    labels: [],
    description: null,
    trashed: spec.trashed ?? false,
    archivedAt: spec.archivedAt ?? null,
    ...(spec.canceledAt === undefined ? {} : { canceledAt: spec.canceledAt }),
    ...(spec.parentId === undefined ? {} : { parentId: spec.parentId }),
  };
}

/**
 * The names the tests use for the reads: the issues of one person
 * (`listAssignedOpenIssues`) and the board query (`listOpenIssues`) are both
 * `listIssues` calls of the client, told apart by their state-type filter.
 */
export type FakeMethod =
  | 'viewer'
  | 'findUserByEmail'
  | 'listAssignedOpenIssues'
  | 'listOpenIssues'
  | 'listDueIssues'
  | 'getIssue'
  | 'getIssueOrRemoved'
  | 'listParts'
  | 'listPartsOf'
  | 'listIssuesOrRemoved'
  | 'listTeams'
  | 'listUsers'
  | 'listTeamStates'
  | 'updateIssue'
  | 'addComment';

export class FakeLinear implements LinearClient {
  readonly users: LinearUser[] = [];
  readonly issues = new Map<string, LinearIssue>();
  readonly teamStates = new Map<string, LinearState[]>([
    [TEAMS.ops.id, [STATES.todo, STATES.progress, STATES.review, STATES.done, STATES.canceled]],
    [TEAMS.design.id, [STATES.todo, STATES.progress, STATES.done, STATES.canceled]],
  ]);
  /** Every call, by method name. */
  readonly calls: { method: FakeMethod; args: unknown[] }[] = [];
  /** Changes made through the bot: state moves, comments and, as `fields`, any other change of an issue. */
  readonly writes: { kind: 'state' | 'comment' | 'fields'; issueId: string; value: string }[] = [];
  /** The labels every team has. */
  readonly labels: LinearLabel[] = [];
  /** What Linear stamps a cancel with; the harness gives it its own clock. */
  clock: () => Date = () => new Date(0);
  private readonly failures: FakeMethod[] = [];

  addUser(user: LinearUser): void {
    this.users.push(user);
  }

  setIssue(issue: LinearIssue): void {
    this.issues.set(issue.id, issue);
  }

  /** The next call of `method` rejects with a LinearError. */
  failNext(method: FakeMethod, times = 1): void {
    for (let i = 0; i < times; i += 1) this.failures.push(method);
  }

  callsOf(method: FakeMethod): unknown[][] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }

  private enter(method: FakeMethod, args: unknown[]): void {
    this.calls.push({ method, args });
    const index = this.failures.indexOf(method);
    if (index >= 0) {
      this.failures.splice(index, 1);
      throw new LinearError('fake failure', 'NETWORK');
    }
  }

  viewer(): Promise<LinearUser> {
    this.enter('viewer', []);
    return Promise.resolve(this.users[0] ?? { id: 'viewer', name: 'Viewer', email: 'viewer@example.org' });
  }

  findUserByEmail(email: string): Promise<LinearUser | null> {
    this.enter('findUserByEmail', [email]);
    return Promise.resolve(this.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null);
  }

  findUserInWorkspace(email: string): Promise<LinearUser | null> {
    return this.findUserByEmail(email);
  }

  getIssue(issueId: string): Promise<LinearIssue | null> {
    this.enter('getIssue', [issueId]);
    const issue = this.issues.get(issueId) ?? [...this.issues.values()].find((each) => each.identifier === issueId);
    return Promise.resolve(issue ? { ...issue } : null);
  }

  /** Not used by the reminder features. */
  listComments(): Promise<LinearComment[]> {
    return Promise.resolve([]);
  }

  listIssues(query: IssueQuery): Promise<LinearIssue[]> {
    if (query.stateTypes) {
      this.enter('listOpenIssues', []);
      return Promise.resolve([...this.issues.values()].map((i) => ({ ...i })));
    }
    if (query.dueOnOrBefore !== undefined) {
      const until = query.dueOnOrBefore;
      this.enter('listDueIssues', [until]);
      return Promise.resolve([...this.issues.values()].filter((i) => i.dueDate !== null && i.dueDate <= until).map((i) => ({ ...i })));
    }
    this.enter('listAssignedOpenIssues', [query.assigneeId]);
    const asked = (i: LinearIssue): boolean => (query.unassigned === true ? i.assigneeId === null : query.assigneeId === undefined || i.assigneeId === query.assigneeId);
    const holds = (i: LinearIssue): boolean => (query.words ?? []).every((word) => `${i.title} ${i.description ?? ''}`.toLowerCase().includes(word.toLowerCase()));
    return Promise.resolve([...this.issues.values()].filter((i) => (query.teamId === undefined || i.team.id === query.teamId) && asked(i) && holds(i)).map((i) => ({ ...i })));
  }

  listTeams(): Promise<LinearTeam[]> {
    this.enter('listTeams', []);
    return Promise.resolve([TEAMS.ops, TEAMS.design]);
  }

  listUsers(): Promise<LinearUser[]> {
    this.enter('listUsers', []);
    return Promise.resolve([...this.users]);
  }

  listTeamStates(teamId: string): Promise<LinearState[]> {
    this.enter('listTeamStates', [teamId]);
    return Promise.resolve([...(this.teamStates.get(teamId) ?? [])]);
  }

  /** Not used by the reminder features. */
  teamBoard(): Promise<never> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  /** Not used by the reminder features. */
  teamDefaultStateId(): Promise<string | null> {
    return Promise.resolve(null);
  }

  listTeamLabels(): Promise<LinearLabel[]> {
    return Promise.resolve([...this.labels]);
  }

  /** Not used by the reminder features: every known user is in every team. */
  userTeams(userId: string): Promise<UserTeams | null> {
    const user = this.users.find((u) => u.id === userId);
    return Promise.resolve(user ? { user, teamIds: [TEAMS.ops.id, TEAMS.design.id] } : null);
  }

  teamMembers(_teamId: string): Promise<LinearUser[]> {
    return Promise.resolve([...this.users]);
  }

  /** Not used by the reminder features. */
  teamMembersWithState(): Promise<never[]> {
    return Promise.resolve([]);
  }

  listProjects(): Promise<never[]> {
    return Promise.resolve([]);
  }

  getProject(): Promise<null> {
    return Promise.resolve(null);
  }

  listViews(): Promise<never[]> {
    return Promise.resolve([]);
  }

  addTeamMember(): Promise<'added'> {
    return Promise.resolve('added');
  }

  addProjectMember(): Promise<ProjectAddResult> {
    return Promise.resolve({ outcome: 'added', dropped: [] });
  }

  onFreePlan(): Promise<boolean> {
    return Promise.resolve(false);
  }

  inviteToWorkspace(): Promise<InviteOutcome> {
    return Promise.resolve('invited');
  }

  /** Every user is active; a test that needs another account gives it. The mutations on accounts are not used by the reminder features. */
  account(userId: string): Promise<LinearAccount | null> {
    const user = this.users.find(({ id }) => id === userId);
    return Promise.resolve(user === undefined ? null : { id: user.id, name: user.name, email: user.email, active: true, invited: false, inviteOpen: false, app: false, memberships: [] });
  }

  accountByEmail(): Promise<null> {
    return Promise.resolve(null);
  }

  workspacePeople(): Promise<WorkspacePeople> {
    return Promise.resolve({ viewerId: 'viewer', active: [] });
  }

  openInvites(): Promise<never[]> {
    return Promise.resolve([]);
  }

  removeTeamMembership(): Promise<void> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  suspendAccount(): Promise<void> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  reactivateAccount(): Promise<void> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  cancelInvite(): Promise<void> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  async updateIssue(issueId: string, update: IssueUpdate, authorize?: Authorize): Promise<void> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.enter('updateIssue', [issueId, update]);
    const issue = this.issues.get(issueId);
    const state = update.stateId === undefined ? issue?.state : [...this.teamStates.values()].flat().find((s) => s.id === update.stateId);
    if (!issue || !state) throw new LinearError('unknown issue or state', 'REJECTED');
    const { stateId, addedLabelIds = [], removedLabelIds = [], ...fields } = update;
    const labelIds = [...(issue.labelIds ?? []).filter((id) => !removedLabelIds.includes(id)), ...addedLabelIds];
    const labelled = addedLabelIds.length + removedLabelIds.length > 0 ? { labelIds, labels: labelIds.map((id) => this.labels.find((label) => label.id === id)?.name ?? id) } : {};
    const canceled = stateId === undefined ? {} : { canceledAt: state.type === 'canceled' ? this.clock().toISOString() : null };
    const user = this.users.find(({ id }) => id === update.assigneeId);
    const assigned = update.assigneeId === undefined ? {} : { assigneeName: user?.name ?? null, assigneeEmail: user?.email ?? null };
    this.issues.set(issueId, { ...issue, ...fields, ...assigned, ...labelled, ...canceled, state });
    if (stateId !== undefined) this.writes.push({ kind: 'state', issueId, value: state.name });
    else this.writes.push({ kind: 'fields', issueId, value: JSON.stringify(update) });
  }

  async addComment(issueId: string, body: string, authorize?: Authorize): Promise<'added'> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.enter('addComment', [issueId, body]);
    this.writes.push({ kind: 'comment', issueId, value: body });
    return 'added';
  }

  createIssue(_input: NewIssue): Promise<CreatedIssue> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  /** Not used by the reminder features. */
  deleteIssue(): Promise<void> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  /** Not used by the reminder features. */
  restoreIssue(): Promise<void> {
    return Promise.reject(new LinearError('not used by the reminder features', 'UNSUPPORTED'));
  }

  getIssueOrRemoved(issueId: string): Promise<LinearIssue | null> {
    this.enter('getIssueOrRemoved', [issueId]);
    const issue = this.issues.get(issueId);
    return Promise.resolve(issue ? { ...issue } : null);
  }

  listParts(issueId: string): Promise<LinearIssue[]> {
    this.enter('listParts', [issueId]);
    return Promise.resolve([...this.issues.values()].filter((i) => i.parentId === issueId).map((i) => ({ ...i })));
  }

  listPartsOf(issueIds: readonly string[]): Promise<LinearIssue[]> {
    this.enter('listPartsOf', [issueIds]);
    return Promise.resolve([...this.issues.values()].filter((i) => issueIds.includes(i.parentId!)).map((i) => ({ ...i })));
  }

  listIssuesOrRemoved(issueIds: readonly string[]): Promise<LinearIssue[]> {
    this.enter('listIssuesOrRemoved', [issueIds]);
    return Promise.resolve([...this.issues.values()].filter((i) => issueIds.includes(i.id)).map((i) => ({ ...i })));
  }
}
