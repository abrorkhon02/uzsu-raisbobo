import {
  type Authorize,
  type BoardCard,
  type BoardQuery,
  LinearError,
  type CreatedIssue,
  type FoundAfter,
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
  type LinearView,
  type NewIssue,
  type OpenInvite,
  type ProjectQuery,
  type TeamBoard,
  type UserTeams,
  type WorkspaceInvite,
  type WorkspacePeople,
  type InviteOutcome,
  type ProjectAddResult,
} from './types';

/** One workspace and the client that reaches it. */
export interface WorkspaceEntry {
  label: string;
  client: LinearClient;
}

/** The user ids of the composite are email addresses, resolved per workspace. */
const EMAIL_PREFIX = 'email:';
/** How long a team list and an email lookup stay valid. */
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface WorkspaceLinearOptions {
  /** Defaults to Date.now; tests pass a clock to reach the cache expiry. */
  now?: () => number;
}

interface Decoded {
  workspace: WorkspaceEntry;
  rawId: string;
}

interface TeamEntry {
  workspace: WorkspaceEntry;
  team: LinearTeam;
}

/**
 * One LinearClient over several Linear workspaces. Every issue, team and
 * state id carries its workspace label as a prefix, so a caller (and the
 * model) sees one merged Linear and every call goes to the workspace that
 * owns the id. Users are matched by email across workspaces: their composite
 * id is `email:<address>`, resolved to the real user id of the target
 * workspace only when a write or an issue list needs it.
 */
export class WorkspaceLinearClient implements LinearClient {
  private readonly workspaces: WorkspaceEntry[];
  /** Case-insensitive label lookup: a WORKSPACE: prefix may be typed in any case. */
  private readonly byLabelLower = new Map<string, WorkspaceEntry>();
  private readonly now: () => number;
  private readonly assigneeCache = new Map<string, { at: number; user: LinearUser }>();
  private teamIndex: { at: number; entries: TeamEntry[] } | null = null;

  constructor(workspaces: readonly WorkspaceEntry[], options: WorkspaceLinearOptions = {}) {
    if (workspaces.length === 0) throw new Error('at least one Linear workspace is required');
    const sorted = [...workspaces].sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    for (const workspace of sorted) {
      if (workspace.label.length === 0) throw new Error('a Linear workspace label is required');
      // A prefix is recognised case-insensitively, so labels differing only
      // by case would be ambiguous.
      if (this.byLabelLower.has(workspace.label.toLowerCase())) {
        throw new Error(`duplicate Linear workspace label ${workspace.label}`);
      }
      this.byLabelLower.set(workspace.label.toLowerCase(), workspace);
    }
    this.workspaces = sorted;
    this.now = options.now ?? Date.now;
  }

  workspaceLabels(): readonly string[] {
    return this.workspaces.map((workspace) => workspace.label);
  }

  async viewer(): Promise<LinearUser> {
    const user = await this.workspaces[0]!.client.viewer();
    return { ...user, id: emailId(user.email) };
  }

  async findUserByEmail(email: string): Promise<LinearUser | null> {
    // Every workspace in parallel; a failure rejects the whole call, so a
    // partial answer is never mistaken for a complete one.
    const found = await Promise.all(this.workspaces.map((workspace) => workspace.client.findUserByEmail(email)));
    const user = found.find((candidate): candidate is LinearUser => candidate !== null);
    if (!user) return null;
    return { id: emailId(email), name: user.name, email: user.email };
  }

  async findUserInWorkspace(email: string, teamId: string): Promise<LinearUser | null> {
    const target = this.decode(teamId);
    const user = await this.resolveEmail(target.workspace, email);
    // Prefixed, so the caller can pass it straight back as an assignee id;
    // the write then checks it belongs to the same workspace.
    return user === null ? null : { ...user, id: prefixId(target.workspace.label, user.id) };
  }

  async getIssue(idOrIdentifier: string): Promise<LinearIssue | null> {
    // WORKSPACE:IDENT qualifies only when the part before the colon names a
    // configured workspace; anything else is a whole identifier.
    const at = idOrIdentifier.indexOf(':');
    if (at > 0 && this.byLabelLower.has(idOrIdentifier.slice(0, at).toLowerCase())) {
      const direct = this.decode(idOrIdentifier);
      const issue = await direct.workspace.client.getIssue(direct.rawId);
      return issue ? prefixIssue(direct.workspace.label, issue) : null;
    }
    const parsed = /^([A-Za-z0-9]+)-\d+$/.exec(idOrIdentifier);
    if (!parsed) return null;
    const key = parsed[1]!.toUpperCase();
    let matches = teamMatches(await this.teamEntries(false), key);
    if (matches.length === 0) matches = teamMatches(await this.teamEntries(true), key);
    if (matches.length === 0) return null;
    if (matches.length > 1) {
      throw new LinearError(
        `team key ${key} exists in more than one workspace; use WORKSPACE:IDENT, for example IT:${key}-12`,
        'ambiguous_team_key',
      );
    }
    const workspace = matches[0]!.workspace;
    const issue = await workspace.client.getIssue(idOrIdentifier);
    return issue ? prefixIssue(workspace.label, issue) : null;
  }

  async listComments(issueId: string, limit: number): Promise<LinearComment[]> {
    const target = this.decode(issueId);
    const comments = await target.workspace.client.listComments(target.rawId, limit);
    return comments.map((comment) => ({ ...comment, id: prefixId(target.workspace.label, comment.id) }));
  }

  async listIssues(query: IssueQuery): Promise<LinearIssue[]> {
    if (query.teamId !== undefined) {
      const target = this.decode(query.teamId);
      const single: IssueQuery = { ...query, teamId: target.rawId };
      if (query.assigneeId !== undefined) {
        const resolved = await this.resolveAssignee(target.workspace, query.assigneeId);
        if (resolved === null) return [];
        single.assigneeId = resolved;
      }
      const issues = await target.workspace.client.listIssues(single);
      return issues.map((issue) => prefixIssue(target.workspace.label, issue));
    }
    // Every workspace in parallel, then interleaved round-robin in label
    // order: one large workspace cannot crowd the others out of the limit.
    const lists = await Promise.all(
      this.workspaces.map(async (workspace) => {
        const scoped: IssueQuery = { ...query };
        if (query.assigneeId !== undefined) {
          const resolved = await this.resolveAssignee(workspace, query.assigneeId);
          if (resolved === null) return [];
          scoped.assigneeId = resolved;
        }
        const issues = await workspace.client.listIssues(scoped);
        return issues.map((issue) => prefixIssue(workspace.label, issue));
      }),
    );
    const merged: LinearIssue[] = [];
    const longest = Math.max(0, ...lists.map((list) => list.length));
    for (let index = 0; index < longest; index += 1) {
      for (const list of lists) {
        const issue = list[index];
        if (issue !== undefined) merged.push(issue);
      }
    }
    return merged.slice(0, query.limit);
  }

  async teamBoard(teamId: string, query: BoardQuery): Promise<TeamBoard> {
    const { workspace, rawId } = this.decode(teamId);
    const { label, client } = workspace;
    const { team, states, open, done, ...rest } = await client.teamBoard(rawId, query);
    const prefixCard = (card: BoardCard): BoardCard => ({
      ...card,
      id: prefixId(label, card.id),
      stateId: prefixId(label, card.stateId),
      assignee: card.assignee === null ? null : { ...card.assignee, id: prefixId(label, card.assignee.id) },
      labels: card.labels.map((each) => ({ ...each, id: prefixId(label, each.id) })),
    });
    return { ...rest, team: { ...team, id: prefixId(label, team.id) }, states: states.map((state) => ({ ...state, id: prefixId(label, state.id) })), open: open.map(prefixCard), done: done.map(prefixCard) };
  }

  async listTeams(): Promise<LinearTeam[]> {
    const lists = await Promise.all(
      this.workspaces.map(async (workspace) => ({
        workspace,
        teams: await workspace.client.listTeams(),
      })),
    );
    return lists.flatMap(({ workspace, teams }) =>
      teams.map((team) => ({ ...team, id: prefixId(workspace.label, team.id) })),
    );
  }

  async listUsers(): Promise<LinearUser[]> {
    // A failure in one workspace rejects the whole call, so a partial list is never taken for a complete one.
    const lists = await Promise.all(this.workspaces.map(async (workspace) => (await workspace.client.listUsers()).map((user) => ({ label: workspace.label, user }))));
    // One stable id per person: the user id of the first workspace by label that has the email, prefixed by its label.
    // The order is fixed here, never by which workspace answered first, so the id survives an email change.
    const ordered = lists.flat().sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
    const byEmail = new Map<string, LinearUser>();
    for (const { label, user } of ordered) {
      const key = user.email.toLowerCase();
      if (!byEmail.has(key)) byEmail.set(key, { id: prefixId(label, user.id), name: user.name, email: user.email });
    }
    return [...byEmail.values()];
  }

  async listTeamStates(teamId: string): Promise<LinearState[]> {
    const target = this.decode(teamId);
    const states = await target.workspace.client.listTeamStates(target.rawId);
    return states.map((state) => ({ ...state, id: prefixId(target.workspace.label, state.id) }));
  }

  async teamDefaultStateId(teamId: string): Promise<string | null> {
    const target = this.decode(teamId);
    const stateId = await target.workspace.client.teamDefaultStateId(target.rawId);
    return stateId === null ? null : prefixId(target.workspace.label, stateId);
  }

  async listTeamLabels(teamId: string): Promise<LinearLabel[]> {
    const target = this.decode(teamId);
    const labels = await target.workspace.client.listTeamLabels(target.rawId);
    return labels.map((label) => ({ ...label, id: prefixId(target.workspace.label, label.id) }));
  }

  /**
   * The teams of one person across every workspace. A prefixed user id is
   * read in its own workspace first, which gives the email; an `email:` id
   * starts from the email. The same email is then looked up in every other
   * workspace. A failure in any workspace rejects the whole call, so a
   * partial answer is never taken for a complete one.
   */
  async userTeams(userId: string): Promise<UserTeams | null> {
    let email: string;
    let home: { label: string; found: UserTeams } | null = null;
    if (userId.startsWith(EMAIL_PREFIX)) {
      email = userId.slice(EMAIL_PREFIX.length);
    } else {
      const decoded = this.decode(userId);
      const found = await decoded.workspace.client.userTeams(decoded.rawId);
      if (found === null) return null;
      home = { label: decoded.workspace.label, found };
      email = found.user.email;
    }
    const lists = await Promise.all(
      this.workspaces.map(async (workspace): Promise<UserTeams | null> => {
        if (home !== null && workspace.label === home.label) return home.found;
        // Past the cache: an address may stand for another account by now.
        const user = await this.resolveEmail(workspace, email, { fresh: true });
        return user === null ? null : workspace.client.userTeams(user.id);
      }),
    );
    let user: LinearUser | null = null;
    const teamIds: string[] = [];
    for (const [index, found] of lists.entries()) {
      if (found === null) continue;
      user ??= found.user;
      const label = this.workspaces[index]!.label;
      teamIds.push(...found.teamIds.map((id) => prefixId(label, id)));
    }
    if (user === null) return null;
    return { user: { id: emailId(user.email), name: user.name, email: user.email }, teamIds };
  }

  async teamMembers(teamId: string): Promise<LinearUser[]> {
    const target = this.decode(teamId);
    const members = await target.workspace.client.teamMembers(target.rawId);
    return members.map((member) => ({ ...member, id: prefixId(target.workspace.label, member.id) }));
  }

  async teamMembersWithState(teamId: string): Promise<LinearMember[]> {
    const target = this.decode(teamId);
    const members = await target.workspace.client.teamMembersWithState(target.rawId);
    return members.map((member) => ({ ...member, id: prefixId(target.workspace.label, member.id) }));
  }

  async listProjects(query: ProjectQuery): Promise<LinearProject[]> {
    if (query.teamId !== undefined) {
      const target = this.decode(query.teamId);
      const projects = await target.workspace.client.listProjects({ ...query, teamId: target.rawId });
      return projects.map((project) => prefixProject(target.workspace.label, project));
    }
    // A failure in one workspace rejects the whole call, so a partial list is never taken for a complete one.
    const lists = await Promise.all(
      this.workspaces.map(async (workspace) => (await workspace.client.listProjects(query)).map((project) => prefixProject(workspace.label, project))),
    );
    return lists.flat().slice(0, query.limit);
  }

  async getProject(projectId: string): Promise<LinearProject | null> {
    const target = this.decode(projectId);
    const project = await target.workspace.client.getProject(target.rawId);
    return project ? prefixProject(target.workspace.label, project) : null;
  }

  async listViews(query: { teamId?: string; limit: number }): Promise<LinearView[]> {
    const prefixView = (label: string, view: LinearView): LinearView => ({
      ...view,
      id: prefixId(label, view.id),
      teamId: view.teamId === null ? null : prefixId(label, view.teamId),
    });
    if (query.teamId !== undefined) {
      const target = this.decode(query.teamId);
      const views = await target.workspace.client.listViews({ ...query, teamId: target.rawId });
      return views.map((view) => prefixView(target.workspace.label, view));
    }
    const lists = await Promise.all(this.workspaces.map(async (workspace) => (await workspace.client.listViews(query)).map((view) => prefixView(workspace.label, view))));
    return lists.flat().slice(0, query.limit);
  }

  async addTeamMember(teamId: string, userId: string, authorize?: Authorize): Promise<'added' | 'already'> {
    const target = this.decode(teamId);
    const resolved = await this.resolveAssignee(target.workspace, userId);
    if (resolved === null) throw userNotInWorkspace(target.workspace);
    return target.workspace.client.addTeamMember(target.rawId, resolved, authorize);
  }

  async addProjectMember(projectId: string, userId: string, authorize?: Authorize): Promise<ProjectAddResult> {
    const target = this.decode(projectId);
    const resolved = await this.resolveAssignee(target.workspace, userId);
    if (resolved === null) throw userNotInWorkspace(target.workspace);
    return target.workspace.client.addProjectMember(target.rawId, resolved, authorize);
  }

  async onFreePlan({ teamId, workspace }: Pick<WorkspaceInvite, 'teamId' | 'workspace'>): Promise<boolean> {
    return (teamId === undefined ? this.named(workspace) : this.decode(teamId).workspace).client.onFreePlan({});
  }

  /** The workspace of this label; without one, the only workspace there is. */
  private named(label: string | undefined): WorkspaceEntry {
    const workspace = label === undefined ? (this.workspaces.length === 1 ? this.workspaces[0] : undefined) : this.byLabelLower.get(label.toLowerCase());
    if (workspace === undefined) throw unknownWorkspace(label ?? '');
    return workspace;
  }

  async inviteToWorkspace(invite: WorkspaceInvite): Promise<InviteOutcome> {
    if (invite.teamId !== undefined) {
      const target = this.decode(invite.teamId);
      return target.workspace.client.inviteToWorkspace({ email: invite.email, role: invite.role, teamId: target.rawId, ...(invite.authorize === undefined ? {} : { authorize: invite.authorize }) });
    }
    return this.named(invite.workspace).client.inviteToWorkspace({ email: invite.email, role: invite.role, ...(invite.authorize === undefined ? {} : { authorize: invite.authorize }) });
  }

  async account(userId: string): Promise<LinearAccount | null> {
    const { workspace, rawId } = this.decode(userId);
    return prefixAccount(workspace.label, await workspace.client.account(rawId));
  }

  /** Asked of Linear every time, past the cache of `resolveEmail`, which also knows no suspended account. */
  async accountByEmail(email: string, workspace?: string): Promise<LinearAccount | null> {
    const { label, client } = this.named(workspace);
    return prefixAccount(label, await client.accountByEmail(email));
  }

  async workspacePeople(workspace?: string): Promise<WorkspacePeople> {
    const { label, client } = this.named(workspace);
    const { viewerId, active } = await client.workspacePeople();
    return { viewerId: prefixId(label, viewerId), active: active.map((user) => ({ ...user, id: prefixId(label, user.id) })) };
  }

  async openInvites(email: string, workspace?: string): Promise<OpenInvite[]> {
    const { label, client } = this.named(workspace);
    return (await client.openInvites(email)).map((invite) => ({ ...invite, id: prefixId(label, invite.id) }));
  }

  async removeTeamMembership(membershipId: string, authorize: Authorize): Promise<void> {
    const { workspace, rawId } = this.decode(membershipId);
    await workspace.client.removeTeamMembership(rawId, authorize);
  }

  async suspendAccount(userId: string, authorize: Authorize): Promise<void> {
    const { workspace, rawId } = this.decode(userId);
    await workspace.client.suspendAccount(rawId, authorize);
  }

  async reactivateAccount(userId: string, authorize: Authorize): Promise<void> {
    const { workspace, rawId } = this.decode(userId);
    await workspace.client.reactivateAccount(rawId, authorize);
  }

  async cancelInvite(inviteId: string, authorize: Authorize): Promise<void> {
    const { workspace, rawId } = this.decode(inviteId);
    await workspace.client.cancelInvite(rawId, authorize);
  }

  async updateIssue(issueId: string, update: IssueUpdate, authorize?: Authorize): Promise<void> {
    const target = this.decode(issueId);
    const scoped: IssueUpdate = { ...update };
    if (update.stateId !== undefined) scoped.stateId = this.inWorkspace(target.workspace, update.stateId, 'state');
    if (update.assigneeId !== undefined && update.assigneeId !== null) {
      const resolved = await this.resolveAssignee(target.workspace, update.assigneeId);
      if (resolved === null) throw userNotInWorkspace(target.workspace);
      scoped.assigneeId = resolved;
    }
    if (update.addedLabelIds !== undefined) scoped.addedLabelIds = update.addedLabelIds.map((id) => this.inWorkspace(target.workspace, id, 'label'));
    if (update.removedLabelIds !== undefined) scoped.removedLabelIds = update.removedLabelIds.map((id) => this.inWorkspace(target.workspace, id, 'label'));
    await target.workspace.client.updateIssue(target.rawId, scoped, authorize);
  }

  async addComment(issueId: string, body: string, authorize?: Authorize, id?: string): Promise<'added' | FoundAfter> {
    const target = this.decode(issueId);
    return target.workspace.client.addComment(target.rawId, body, authorize, id);
  }

  async createIssue(issue: NewIssue, authorize?: Authorize): Promise<CreatedIssue> {
    const target = this.decode(issue.teamId);
    const scoped: NewIssue = { ...issue, teamId: target.rawId };
    if (issue.assigneeId !== undefined) {
      const resolved = await this.resolveAssignee(target.workspace, issue.assigneeId);
      if (resolved === null) throw userNotInWorkspace(target.workspace);
      scoped.assigneeId = resolved;
    }
    if (issue.labelIds !== undefined) scoped.labelIds = issue.labelIds.map((id) => this.inWorkspace(target.workspace, id, 'label'));
    if (issue.parentId !== undefined) scoped.parentId = this.inWorkspace(target.workspace, issue.parentId, 'parent issue');
    if (issue.stateId !== undefined) scoped.stateId = this.inWorkspace(target.workspace, issue.stateId, 'state');
    const created = await target.workspace.client.createIssue(scoped, authorize);
    return { ...created, id: prefixId(target.workspace.label, created.id) };
  }

  async deleteIssue(issueId: string, authorize?: Authorize): Promise<void> {
    const target = this.decode(issueId);
    await target.workspace.client.deleteIssue(target.rawId, authorize);
  }

  async restoreIssue(issueId: string, authorize?: Authorize): Promise<void> {
    const target = this.decode(issueId);
    await target.workspace.client.restoreIssue(target.rawId, authorize);
  }

  async getIssueOrRemoved(issueId: string): Promise<LinearIssue | null> {
    const at = issueId.indexOf(':');
    if (at <= 0 || at === issueId.length - 1 || !this.byLabelLower.has(issueId.slice(0, at).toLowerCase())) return null;
    const target = this.decode(issueId);
    const issue = await target.workspace.client.getIssueOrRemoved(target.rawId);
    return issue === null ? null : prefixIssue(target.workspace.label, issue);
  }

  async listParts(issueId: string): Promise<LinearIssue[]> {
    const { workspace, rawId } = this.decode(issueId);
    return (await workspace.client.listParts(rawId)).map((part) => prefixIssue(workspace.label, part));
  }

  listPartsOf(issueIds: readonly string[]): Promise<LinearIssue[]> {
    return this.perWorkspace(issueIds, (client, ids) => client.listPartsOf(ids));
  }

  listIssuesOrRemoved(issueIds: readonly string[]): Promise<LinearIssue[]> {
    return this.perWorkspace(issueIds, (client, ids) => client.listIssuesOrRemoved(ids));
  }

  /** One read in each workspace that holds some of these issues. */
  private async perWorkspace(issueIds: readonly string[], read: (client: LinearClient, ids: string[]) => Promise<LinearIssue[]>): Promise<LinearIssue[]> {
    const rawIds = new Map<WorkspaceEntry, string[]>();
    for (const issueId of issueIds) {
      const { workspace, rawId } = this.decode(issueId);
      rawIds.set(workspace, [...(rawIds.get(workspace) ?? []), rawId]);
    }
    const found = await Promise.all([...rawIds].map(async ([workspace, ids]) => (await read(workspace.client, ids)).map((issue) => prefixIssue(workspace.label, issue))));
    return found.flat();
  }

  /** Splits a prefixed id and rejects a prefix that names no configured workspace. */
  private decode(id: string): Decoded {
    const at = id.indexOf(':');
    if (at <= 0) throw unknownWorkspace(id);
    const workspace = this.byLabelLower.get(id.slice(0, at).toLowerCase());
    const rawId = id.slice(at + 1);
    if (!workspace || rawId.length === 0) throw unknownWorkspace(id);
    return { workspace, rawId };
  }

  /** An id of another resource (state, label) must belong to the workspace the issue lives in. */
  private inWorkspace(workspace: WorkspaceEntry, id: string, what: string): string {
    const decoded = this.decode(id);
    if (decoded.workspace.label !== workspace.label) {
      throw new LinearError(`the ${what} does not belong to workspace ${workspace.label}`, 'workspace_mismatch');
    }
    return decoded.rawId;
  }

  /** The team list, cached for ten minutes unless a refresh is forced. */
  private async teamEntries(force: boolean): Promise<TeamEntry[]> {
    const cached = this.teamIndex;
    if (!force && cached && this.now() - cached.at < CACHE_TTL_MS) return cached.entries;
    const lists = await Promise.all(
      this.workspaces.map(async (workspace) => ({
        workspace,
        teams: await workspace.client.listTeams(),
      })),
    );
    const entries = lists.flatMap(({ workspace, teams }) => teams.map((team) => ({ workspace, team })));
    this.teamIndex = { at: this.now(), entries };
    return entries;
  }

  /**
   * Resolves a composite assignee id inside one workspace: an email to that
   * workspace's user id (cached for ten minutes), or a prefixed user id when
   * it belongs to the same workspace. Null means the workspace cannot use it.
   */
  private async resolveAssignee(workspace: WorkspaceEntry, assigneeId: string): Promise<string | null> {
    if (assigneeId.startsWith(EMAIL_PREFIX)) {
      const email = assigneeId.slice(EMAIL_PREFIX.length);
      const user = await this.resolveEmail(workspace, email);
      return user ? user.id : null;
    }
    const decoded = this.decode(assigneeId);
    if (decoded.workspace.label !== workspace.label) return null;
    return decoded.rawId;
  }

  private async resolveEmail(workspace: WorkspaceEntry, email: string, { fresh = false }: { fresh?: boolean } = {}): Promise<LinearUser | null> {
    const key = `${workspace.label}\u0000${email.toLowerCase()}`;
    const cached = this.assigneeCache.get(key);
    if (!fresh && cached && this.now() - cached.at < CACHE_TTL_MS) return cached.user;
    const user = await workspace.client.findUserByEmail(email);
    // Only found users are cached: a user Linear does not know yet must be looked up again at the next call.
    if (user === null) this.assigneeCache.delete(key);
    else this.assigneeCache.set(key, { at: this.now(), user });
    return user;
  }
}

function prefixId(label: string, id: string): string {
  return `${label}:${id}`;
}

export function emailId(email: string): string {
  return `${EMAIL_PREFIX}${email.toLowerCase()}`;
}

/** The composite view of one issue: every id named with its workspace. */
function prefixIssue(label: string, issue: LinearIssue): LinearIssue {
  const assigneeId = issue.assigneeEmail
    ? emailId(issue.assigneeEmail)
    : issue.assigneeId
      ? prefixId(label, issue.assigneeId)
      : null;
  return {
    ...issue,
    id: prefixId(label, issue.id),
    team: { ...issue.team, id: prefixId(label, issue.team.id) },
    state: { ...issue.state, id: prefixId(label, issue.state.id) },
    ...(issue.labelIds === undefined ? {} : { labelIds: issue.labelIds.map((id) => prefixId(label, id)) }),
    assigneeId,
    ...(issue.assigneeId ? { assigneeAccountId: prefixId(label, issue.assigneeId) } : {}),
    ...(issue.parentId == null ? {} : { parentId: prefixId(label, issue.parentId) }),
  };
}

/** The composite view of one account: its id, its memberships' ids and their teams' ids named with the workspace. */
function prefixAccount(label: string, account: LinearAccount | null): LinearAccount | null {
  if (account === null) return null;
  return {
    ...account,
    id: prefixId(label, account.id),
    memberships: account.memberships.map(({ id, team }) => ({ id: prefixId(label, id), team: { ...team, id: prefixId(label, team.id) } })),
  };
}

/** The composite view of one project: its id and its teams' ids named with the workspace. */
function prefixProject(label: string, project: LinearProject): LinearProject {
  return {
    ...project,
    id: prefixId(label, project.id),
    teams: project.teams.map((team) => ({ ...team, id: prefixId(label, team.id) })),
    ...(project.members === undefined ? {} : { members: project.members.map((member) => ({ ...member, id: prefixId(label, member.id) })) }),
  };
}

function teamMatches(entries: TeamEntry[], key: string): TeamEntry[] {
  return entries.filter((entry) => entry.team.key.toUpperCase() === key);
}

function unknownWorkspace(id: string): LinearError {
  const shown = id.length > 80 ? `${id.slice(0, 80)}...` : id;
  return new LinearError(`no workspace prefix in id ${JSON.stringify(shown)}`, 'unknown_workspace');
}

function userNotInWorkspace(workspace: WorkspaceEntry): LinearError {
  return new LinearError(`the user is not in workspace ${workspace.label}`, 'user_not_in_workspace');
}
