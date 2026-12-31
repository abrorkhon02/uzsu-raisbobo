import {
  CLOSED_STATE_TYPES,
  type Authorize,
  type BoardCard,
  type BoardQuery,
  type CreatedIssue,
  type FoundAfter,
  type InviteOutcome,
  type IssueQuery,
  type IssueUpdate,
  type LinearAccount,
  type LinearClient,
  type LinearComment,
  type LinearIssue,
  type LinearLabel,
  type LinearMember,
  type LinearProject,
  type LinearState,
  type LinearTeam,
  type LinearUser,
  LinearError,
  type LinearView,
  type NewIssue,
  type OpenInvite,
  type ProjectAddResult,
  type ProjectQuery,
  type TeamBoard,
  type UserTeams,
  type WorkspaceInvite,
  type WorkspacePeople,
} from '../../src/linear/types';

// In-memory Linear workspace. Mutations are recorded in `mutations`, so a
// test can prove that nothing was written.

export interface Mutation {
  method: 'updateIssue' | 'deleteIssue' | 'restoreIssue' | 'addComment' | 'createIssue' | 'addTeamMember' | 'addProjectMember' | 'inviteToWorkspace' | 'removeTeamMembership' | 'suspendAccount' | 'reactivateAccount' | 'cancelInvite';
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

export const LABELS: Record<string, LinearLabel[]> = {
  '*': [{ id: 'label-design', name: 'design' }],
  'team-ops': [
    { id: 'label-high-prio', name: 'High Prio' },
    { id: 'label-event', name: 'Event' },
  ],
  'team-it': [{ id: 'label-bug', name: 'Bug' }],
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
  /** Team id to the labels of that team; the key `*` holds the workspace labels every team may use. */
  labels?: Record<string, LinearLabel[]>;
  projects?: LinearProject[];
  /** Project id to the ids of its members. */
  projectMembers?: Record<string, string[]>;
  views?: LinearView[];
  /** Team id to the state Linear gives its new issues; a team left out has none. */
  defaultStates?: Record<string, string>;
  /** Ids of users whose account is deactivated: listed by `teamMembersWithState` only. */
  inactive?: string[];
  /** Addresses with an open workspace invite: inviting one sends nothing and answers 'pending'. */
  pendingInvites?: string[];
  /** Issue id to its comments, oldest first. */
  comments?: Record<string, LinearComment[]>;
}

/** Takes the value out of the list; false when it was not there. */
function take(list: string[], value: string): boolean {
  const at = list.indexOf(value);
  if (at >= 0) list.splice(at, 1);
  return at >= 0;
}

export class FakeLinear implements LinearClient {
  readonly mutations: Mutation[] = [];
  /** Names of every read call, in order. */
  readonly reads: string[] = [];
  /** The next call of any method rejects with this error. */
  failNext: LinearError | null = null;
  /** The next call of the named mutation rejects with the error; other calls are unaffected. */
  failOn: Partial<Record<Mutation['method'], LinearError>> = {};
  /** While set, every mutation waits for this promise before it answers, like a slow Linear. */
  gate: Promise<void> | null = null;
  readonly teams: LinearTeam[];
  readonly states: Record<string, LinearState[]>;
  readonly users: LinearUser[];
  readonly issues: LinearIssue[];
  /** Team id to the ids of its members; a test changes it to move people between teams. */
  readonly members: Record<string, string[]>;
  /** Team id to the labels of that team; the key `*` holds the workspace labels. */
  readonly labels: Record<string, LinearLabel[]>;
  readonly projects: LinearProject[];
  /** Project id to the ids of its members; a mutation changes it. */
  readonly projectMembers: Record<string, string[]>;
  readonly views: LinearView[];
  readonly defaultStates: Record<string, string>;
  readonly inactive: string[];
  readonly pendingInvites: string[];
  /** Ids of the users who never joined; `invite` adds one. */
  private readonly neverJoined: string[] = [];
  readonly comments: Record<string, LinearComment[]>;
  private nextComment = 0;
  /** The id every create and comment was sent with, in order; `mutations` leaves them out. */
  readonly sentIds: string[] = [];
  /** What Linear holds under an id a caller made: a second create or comment with it adds nothing, as the client promises. */
  private readonly landed = new Map<string, CreatedIssue | null>();
  /** The issues made here, by id, as `getIssue` gives them; no list has them. */
  readonly made = new Map<string, LinearIssue>();
  /** Identifiers of created issues somebody deleted in Linear since. */
  readonly deletedIssues = new Set<string>();
  /** While set, the answer to the next create or comment is lost; one that is new lands. */
  loseNextAnswer = false;
  private nextNumber = 100;
  /** When an issue was finished; one that is not here, when it was changed last. */
  readonly completedAt: Record<string, string> = {};
  /** What the read of a board costs. */
  boardPoints = 2_000;
  /** Child issue id to its parent's. */
  readonly parents: Record<string, string> = {};

  /** How the send of an id Linear holds failed: with its answer lost while `loseNextAnswer` is set, else refused. */
  private foundAfter(): FoundAfter {
    const lost = this.loseNextAnswer;
    this.loseNextAnswer = false;
    return lost ? 'lost' : 'refused';
  }

  private lose(): void {
    if (!this.loseNextAnswer) return;
    this.loseNextAnswer = false;
    throw new LinearError('Linear could not be reached', 'NETWORK', { mayHaveWritten: true });
  }

  constructor(options: FakeLinearOptions = {}) {
    this.teams = options.teams ?? [...TEAMS];
    this.states = options.states ?? STATES;
    this.users = options.users ?? [...USERS];
    this.issues = options.issues ?? defaultIssues();
    this.labels = options.labels ?? LABELS;
    this.projects = options.projects ?? [];
    this.projectMembers = options.projectMembers ?? {};
    this.views = options.views ?? [];
    this.defaultStates = options.defaultStates ?? {};
    this.inactive = options.inactive ?? [];
    this.pendingInvites = options.pendingInvites ?? [];
    this.comments = Object.fromEntries(Object.entries(options.comments ?? {}).map(([issueId, list]) => [issueId, [...list]]));
    this.members = options.members ?? Object.fromEntries(this.teams.map((team) => [team.id, this.users.map((user) => user.id)]));
  }

  private check(method?: Mutation['method']): void {
    const targeted = method === undefined ? undefined : this.failOn[method];
    if (method !== undefined && targeted !== undefined) {
      delete this.failOn[method];
      throw targeted;
    }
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
    return Promise.resolve(this.activeByEmail(email));
  }

  /** Like the HTTP client, a lookup by address knows no deactivated account. */
  private activeByEmail(email: string): LinearUser | null {
    return this.users.find((u) => u.email.toLowerCase() === email.toLowerCase() && !this.inactive.includes(u.id)) ?? null;
  }

  /** A fake workspace is one workspace, so every team id belongs to it. */
  findUserInWorkspace(email: string): Promise<LinearUser | null> {
    this.reads.push('findUserInWorkspace');
    this.check();
    return Promise.resolve(this.activeByEmail(email));
  }

  getIssue(idOrIdentifier: string): Promise<LinearIssue | null> {
    this.reads.push('getIssue');
    this.check();
    const found = this.issues.find((i) => i.id === idOrIdentifier || i.identifier === idOrIdentifier.toUpperCase()) ?? this.made.get(idOrIdentifier);
    // Like the HTTP client: Linear answers with a removed issue, and the client gives none.
    return Promise.resolve(found && found.trashed !== true && !found.archivedAt ? { ...found } : null);
  }

  getIssueOrRemoved(issueId: string): Promise<LinearIssue | null> {
    this.reads.push('getIssueOrRemoved');
    this.check();
    const found = this.issues.find((i) => i.id === issueId);
    const parentId = this.parents[issueId];
    return Promise.resolve(found ? { ...found, ...(parentId === undefined ? {} : { parentId }) } : null);
  }

  /** The issues below this one over all levels, removed ones included. */
  private below(issueId: string): LinearIssue[] {
    return this.issues.filter((i) => this.parents[i.id] === issueId).flatMap((child) => [child, ...this.below(child.id)]);
  }

  listParts(issueId: string): Promise<LinearIssue[]> {
    this.reads.push('listParts');
    this.check();
    return Promise.resolve(this.issues.filter((i) => this.parents[i.id] === issueId).map((i) => ({ ...i, parentId: issueId })));
  }

  listIssuesOrRemoved(issueIds: readonly string[]): Promise<LinearIssue[]> {
    this.reads.push('listIssuesOrRemoved');
    this.check();
    return Promise.resolve(this.issues.filter((i) => issueIds.includes(i.id)).map((i) => ({ ...i })));
  }

  listPartsOf(issueIds: readonly string[]): Promise<LinearIssue[]> {
    this.reads.push('listPartsOf');
    this.check();
    return Promise.resolve(this.issues.filter((i) => issueIds.includes(this.parents[i.id]!)).map((i) => ({ ...i, parentId: this.parents[i.id]! })));
  }

  listComments(issueId: string, limit: number): Promise<LinearComment[]> {
    this.reads.push('listComments');
    this.check();
    return Promise.resolve([...(this.comments[issueId] ?? [])].slice(-limit));
  }

  listIssues(query: IssueQuery): Promise<LinearIssue[]> {
    this.reads.push('listIssues');
    this.check();
    const result = this.issues
      .filter((i) => (query.assigneeId ? i.assigneeId === query.assigneeId : true))
      .filter((i) => (query.unassigned ? i.assigneeId === null : true))
      .filter((i) => (query.teamId ? i.team.id === query.teamId : true))
      .filter((i) =>
        query.words
          ? query.words.every((word) => {
              const wanted = word.toLowerCase();
              return i.title.toLowerCase().includes(wanted) || (i.description ?? '').toLowerCase().includes(wanted);
            })
          : true,
      )
      .filter((i) => (query.stateTypes ? query.stateTypes.includes(i.state.type) : query.openOnly ? !CLOSED_STATE_TYPES.includes(i.state.type) : true))
      .filter((i) => (query.dueOnOrBefore ? i.dueDate !== null && i.dueDate <= query.dueOnOrBefore : true))
      .slice(0, query.limit)
      .map((i) => ({ ...i, description: null }));
    return Promise.resolve(result);
  }

  teamDefaultStateId(teamId: string): Promise<string | null> {
    this.reads.push('teamDefaultStateId');
    this.check();
    return Promise.resolve(this.defaultStates[teamId] ?? null);
  }

  listTeams(): Promise<LinearTeam[]> {
    this.reads.push('listTeams');
    this.check();
    return Promise.resolve([...this.teams]);
  }

  listUsers(): Promise<LinearUser[]> {
    this.reads.push('listUsers');
    this.check();
    return Promise.resolve(this.users.filter(({ id }) => this.isActive(id)));
  }

  teamBoard(teamId: string, { doneSince, openLimit, doneLimit, charge }: BoardQuery): Promise<TeamBoard> {
    this.reads.push('teamBoard');
    this.check();
    const team = this.teams.find(({ id }) => id === teamId);
    if (team === undefined) return Promise.reject(new LinearError('Entity not found: Team', 'NOT_FOUND'));
    charge?.(this.boardPoints);
    const finishedAt = (issue: LinearIssue): string => this.completedAt[issue.id] ?? issue.updatedAt;
    const cardOf = (issue: LinearIssue): BoardCard => {
      const parts = this.issues.filter((part) => this.parents[part.id] === issue.id && !part.trashed && part.state.type !== 'canceled');
      return {
        id: issue.id,
        identifier: issue.identifier,
        title: issue.title,
        stateId: issue.state.id,
        assignee: issue.assigneeId === null ? null : { id: issue.assigneeId, name: issue.assigneeName!, email: issue.assigneeEmail! },
        dueDate: issue.dueDate,
        priority: issue.priority ?? 0,
        labels: (issue.labelIds ?? []).map((id, at) => ({ id, name: issue.labels?.[at] ?? id, color: '#EB5757' })),
        comments: (this.comments[issue.id] ?? []).length,
        parts: { done: parts.filter(({ state }) => state.type === 'completed').length, total: parts.length },
        updatedAt: issue.updatedAt,
        completedAt: issue.state.type === 'completed' ? finishedAt(issue) : null,
      };
    };
    const held = this.issues.filter((issue) => issue.team.id === teamId && issue.trashed !== true && !issue.archivedAt);
    const open = held.filter(({ state }) => !['completed', 'canceled', 'duplicate'].includes(state.type));
    const completed = held.filter(({ state }) => state.type === 'completed');
    const done = completed.filter((issue) => finishedAt(issue) >= doneSince).slice(0, doneLimit);
    return Promise.resolve({ team, states: [...(this.states[teamId] ?? [])], open: open.slice(0, openLimit).map(cardOf), cut: open.length > openLimit, done: done.map(cardOf), moreDone: completed.length > done.length, points: this.boardPoints });
  }

  listTeamStates(teamId: string): Promise<LinearState[]> {
    this.reads.push('listTeamStates');
    this.check();
    return Promise.resolve([...(this.states[teamId] ?? [])]);
  }

  listTeamLabels(teamId: string): Promise<LinearLabel[]> {
    this.reads.push('listTeamLabels');
    this.check();
    return Promise.resolve([...(this.labels['*'] ?? []), ...(this.labels[teamId] ?? [])]);
  }

  userTeams(userId: string): Promise<UserTeams | null> {
    this.reads.push('userTeams');
    this.check();
    const user = this.users.find((u) => u.id === userId);
    if (!user || !this.isActive(userId)) return Promise.resolve(null);
    const teamIds = this.teams.filter((team) => (this.members[team.id] ?? []).includes(userId)).map((team) => team.id);
    return Promise.resolve({ user: { ...user }, teamIds });
  }

  teamMembers(teamId: string): Promise<LinearUser[]> {
    this.reads.push('teamMembers');
    this.check();
    const ids = this.members[teamId] ?? [];
    // Like the HTTP client, a deactivated account is in no member list but the one that tells its state.
    return Promise.resolve(this.users.filter((u) => ids.includes(u.id) && !this.inactive.includes(u.id)).map((u) => ({ ...u })));
  }

  teamMembersWithState(teamId: string): Promise<LinearMember[]> {
    this.reads.push('teamMembersWithState');
    this.check();
    const ids = this.members[teamId] ?? [];
    return Promise.resolve(this.users.filter((u) => ids.includes(u.id)).map((u) => ({ ...u, active: !this.inactive.includes(u.id) })));
  }

  listProjects(query: ProjectQuery): Promise<LinearProject[]> {
    this.reads.push('listProjects');
    this.check();
    const state = query.state?.toLowerCase();
    const words = query.query?.toLowerCase();
    return Promise.resolve(
      this.projects
        .filter((p) => (query.teamId ? p.teams.some((t) => t.id === query.teamId) : true))
        .filter((p) => (words ? p.name.toLowerCase().includes(words) : true))
        .filter((p) => (state ? `${p.status} ${p.statusType ?? ''}`.toLowerCase().includes(state) : true))
        .slice(0, query.limit)
        .map((p) => ({ ...p, description: null })),
    );
  }

  getProject(projectId: string): Promise<LinearProject | null> {
    this.reads.push('getProject');
    this.check();
    const project = this.projects.find((p) => p.id === projectId);
    if (!project) return Promise.resolve(null);
    const ids = this.projectMembers[projectId] ?? [];
    return Promise.resolve({ ...project, members: this.users.filter((u) => ids.includes(u.id)).map((u) => ({ ...u, active: !this.inactive.includes(u.id) })) });
  }

  listViews(query: { teamId?: string; limit: number }): Promise<LinearView[]> {
    this.reads.push('listViews');
    this.check();
    return Promise.resolve(this.views.filter((v) => (query.teamId ? v.teamId === query.teamId : true)).slice(0, query.limit));
  }

  async addTeamMember(teamId: string, userId: string, authorize?: Authorize): Promise<'added' | 'already'> {
    // Like the HTTP client, the exec check runs for a member already in as well: a lapse wins over 'already'.
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.mutations.push({ method: 'addTeamMember', args: [teamId, userId] });
    this.check();
    await this.gate;
    const ids = (this.members[teamId] ??= []);
    if (ids.includes(userId)) return 'already';
    ids.push(userId);
    return 'added';
  }

  async addProjectMember(projectId: string, userId: string, authorize?: Authorize): Promise<ProjectAddResult> {
    // Like the HTTP client, the exec check runs before the member list is read, so a lapse wins over a member already in.
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.mutations.push({ method: 'addProjectMember', args: [projectId, userId] });
    this.check('addProjectMember');
    await this.gate;
    const ids = (this.projectMembers[projectId] ??= []);
    if (ids.includes(userId)) return { outcome: 'already', dropped: [] };
    ids.push(userId);
    return { outcome: 'added', dropped: [] };
  }

  /** Set true for a workspace on the Free plan. */
  freePlan = false;

  onFreePlan(): Promise<boolean> {
    return Promise.resolve(this.freePlan);
  }

  async inviteToWorkspace(invite: WorkspaceInvite): Promise<InviteOutcome> {
    const wanted = invite.email.toLowerCase();
    if (this.pendingInvites.some((email) => email.toLowerCase() === wanted)) return 'pending';
    if (this.users.some(({ id, email }) => email.toLowerCase() === wanted && !this.neverJoined.includes(id))) return 'existing';
    if (invite.authorize !== undefined && !(await invite.authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    const { authorize: _authorize, ...recorded } = invite;
    this.mutations.push({ method: 'inviteToWorkspace', args: [recorded] });
    this.check('inviteToWorkspace');
    await this.gate;
    this.pendingInvites.push(invite.email);
    return 'invited';
  }

  private isActive(userId: string): boolean {
    return !this.inactive.includes(userId) && !this.neverJoined.includes(userId);
  }

  /** Turns a user into one who was invited and has not accepted: listed with the teams, not active, with an open invite. */
  invite(userId: string): void {
    this.neverJoined.push(userId);
    this.pendingInvites.push(this.users.find(({ id }) => id === userId)!.email);
  }

  /** The one invited joins: active from now on, and the invite is used up. */
  accept(userId: string): void {
    take(this.neverJoined, userId);
    take(this.pendingInvites, this.users.find(({ id }) => id === userId)!.email);
  }

  /** A membership's id is `<team id>/<user id>`. */
  account(userId: string): Promise<LinearAccount | null> {
    this.reads.push('account');
    this.check();
    const user = this.users.find(({ id }) => id === userId);
    if (user === undefined) return Promise.resolve(null);
    const memberships = this.teams.filter(({ id }) => this.members[id]?.includes(userId)).map((team) => ({ id: `${team.id}/${userId}`, team }));
    const active = this.isActive(userId);
    const invited = this.neverJoined.includes(userId);
    const inviteOpen = invited && this.pendingInvites.some((email) => email.toLowerCase() === user.email.toLowerCase());
    return Promise.resolve({ id: user.id, name: user.name, email: user.email, active, invited, inviteOpen, app: user.app === true, memberships });
  }

  async accountByEmail(email: string): Promise<LinearAccount | null> {
    this.check();
    const users = this.users.filter((entry) => entry.email.toLowerCase() === email.toLowerCase());
    if (users.length > 1) throw new LinearError('two accounts with one address', 'TWO_ACCOUNTS');
    return users[0] === undefined ? null : this.account(users[0].id);
  }

  /** The account of the key; a test changes it to protect another one. */
  viewerId = USERS[2]!.id;

  workspacePeople(): Promise<WorkspacePeople> {
    this.reads.push('workspacePeople');
    this.check();
    return Promise.resolve({ viewerId: this.viewerId, active: this.users.filter(({ id }) => this.isActive(id)).map((user) => ({ ...user })) });
  }

  /** An invite's id is `invite/<address>`. */
  openInvites(email: string): Promise<OpenInvite[]> {
    this.reads.push('openInvites');
    this.check();
    return Promise.resolve(this.pendingInvites.filter((entry) => entry.toLowerCase() === email.toLowerCase()).map((entry) => ({ id: `invite/${entry}`, email: entry })));
  }

  /** One access mutation: the check, the record, then `apply`, which answers whether Linear knew the id. */
  private async changeAccess(method: Mutation['method'], id: string, authorize: Authorize, apply: () => boolean): Promise<void> {
    if (!(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.mutations.push({ method, args: [id] });
    this.check(method);
    await this.gate;
    if (!apply()) throw new LinearError('Linear returned GraphQL errors', 'NOT_FOUND');
  }

  removeTeamMembership(membershipId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('removeTeamMembership', membershipId, authorize, () => {
      const [teamId = '', userId = ''] = membershipId.split('/');
      return take(this.members[teamId] ?? [], userId);
    });
  }

  suspendAccount(userId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('suspendAccount', userId, authorize, () => {
      if (!this.users.some(({ id }) => id === userId)) return false;
      if (this.neverJoined.includes(userId)) throw new LinearError('cannot suspend invited user', 'GRAPHQL');
      if (!this.inactive.includes(userId)) this.inactive.push(userId);
      return true;
    });
  }

  reactivateAccount(userId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('reactivateAccount', userId, authorize, () => {
      if (!take(this.inactive, userId)) throw new LinearError('user not suspended error', 'GRAPHQL');
      return this.users.some(({ id }) => id === userId);
    });
  }

  cancelInvite(inviteId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('cancelInvite', inviteId, authorize, () => take(this.pendingInvites, inviteId.replace('invite/', '')));
  }

  async updateIssue(issueId: string, update: IssueUpdate, authorize?: Authorize): Promise<void> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.mutations.push({ method: 'updateIssue', args: [issueId, update] });
    this.check('updateIssue');
    await this.gate;
    const issue = this.issues.find((candidate) => candidate.id === issueId);
    if (issue) {
      if (update.title !== undefined) issue.title = update.title;
      if (update.description !== undefined) issue.description = update.description;
      if (update.dueDate !== undefined) issue.dueDate = update.dueDate;
      if (update.priority !== undefined) issue.priority = update.priority;
      if (update.assigneeId !== undefined) {
        const user = this.users.find((candidate) => candidate.id === update.assigneeId) ?? null;
        issue.assigneeId = user?.id ?? null;
        issue.assigneeName = user?.name ?? null;
        issue.assigneeEmail = user?.email ?? null;
      }
    }
    if (issue && update.stateId !== undefined) {
      const state = Object.values(this.states).flat().find((candidate) => candidate.id === update.stateId);
      if (state) issue.state = state;
    }
    if (issue && (update.addedLabelIds || update.removedLabelIds)) {
      const known = Object.values(this.labels).flat();
      const ids = [...(issue.labelIds ?? []), ...(update.addedLabelIds ?? [])].filter((id, at, all) => all.indexOf(id) === at && !(update.removedLabelIds ?? []).includes(id));
      issue.labelIds = ids;
      issue.labels = ids.map((id) => known.find((label) => label.id === id)?.name ?? id);
    }
  }

  async addComment(issueId: string, body: string, authorize?: Authorize, id?: string): Promise<'added' | FoundAfter> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    if (id !== undefined) this.sentIds.push(id);
    if (id !== undefined && this.landed.has(id)) return this.foundAfter();
    this.mutations.push({ method: 'addComment', args: [issueId, body] });
    this.check();
    await this.gate;
    if (id !== undefined) this.landed.set(id, null);
    this.nextComment += 1;
    (this.comments[issueId] ??= []).push({
      id: id ?? `comment-${this.nextComment}`,
      body,
      createdAt: '2026-11-08T12:00:00.000Z',
      authorName: USERS[2]?.name ?? null,
      own: true,
    });
    this.lose();
    return 'added';
  }

  async createIssue({ id, ...input }: NewIssue, authorize?: Authorize): Promise<CreatedIssue> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    if (id !== undefined) this.sentIds.push(id);
    const earlier = id === undefined ? undefined : this.landed.get(id);
    // Like the HTTP client: Linear refuses an id it has held, and the lookup finds nothing once the issue is deleted.
    if (earlier && this.deletedIssues.has(earlier.identifier)) throw new LinearError('issueCreate was not successful', 'REJECTED', { notLanded: true });
    if (earlier) return { ...earlier, found: this.foundAfter() };
    this.mutations.push({ method: 'createIssue', args: [input] });
    this.check('createIssue');
    await this.gate;
    const team = this.teams.find((t) => t.id === input.teamId)!;
    this.nextNumber += 1;
    const identifier = `${team.key}-${this.nextNumber}`;
    const created = { id: `issue-${identifier}`, identifier, url: `https://linear.app/example/issue/${identifier}` };
    if (id !== undefined) this.landed.set(id, created);
    const state = this.states[team.id]?.[0] ?? { id: 'todo', name: 'Todo', type: 'unstarted', position: 0 };
    this.made.set(created.id, { ...created, title: input.title, description: null, dueDate: null, updatedAt: '2026-11-08T10:00:00.000Z', team, state, assigneeId: null, assigneeName: null, assigneeEmail: null });
    if (input.parentId !== undefined) this.parents[created.id] = input.parentId;
    this.lose();
    return created;
  }

  /** As the real Linear does it: every level goes, and a repeat succeeds and changes nothing. */
  async deleteIssue(issueId: string, authorize?: Authorize): Promise<void> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.mutations.push({ method: 'deleteIssue', args: [issueId] });
    this.check('deleteIssue');
    await this.gate;
    const issue = this.issues.find((candidate) => candidate.id === issueId);
    if (issue === undefined) throw new LinearError('Entity not found: Issue', 'NOT_FOUND');
    if (issue.trashed !== true) {
      for (const each of [issue, ...this.below(issueId)]) Object.assign(each, { trashed: true, archivedAt: '2026-11-08T12:00:00.000Z' });
    }
    this.lose();
  }

  /** As the real Linear does it: every level comes back, whenever it went to the trash, and a repeat succeeds and changes nothing. */
  async restoreIssue(issueId: string, authorize?: Authorize): Promise<void> {
    if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    this.mutations.push({ method: 'restoreIssue', args: [issueId] });
    this.check('restoreIssue');
    await this.gate;
    const issue = this.issues.find((candidate) => candidate.id === issueId);
    if (issue === undefined) throw new LinearError('Entity not found: Issue', 'NOT_FOUND');
    if (issue.trashed === true) {
      for (const each of [issue, ...this.below(issueId)]) if (each.trashed === true) Object.assign(each, { trashed: false, archivedAt: null });
    }
    this.lose();
  }
}
