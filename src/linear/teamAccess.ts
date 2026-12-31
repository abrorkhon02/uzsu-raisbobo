import type { People } from '../people';
import { findRecipient } from '../reminders/directory';
import type { LinearUsers } from '../reminders/dueReads';
import { isAssignedTo } from '../reminders/issues';
import type { Store } from '../store/types';
import type { GroupTeams } from './groupTeams';
import type { OfficerScope, OfficerScopes } from './officerScope';
import { LinearError, type LinearClient, type LinearIssue, type LinearProject, type SubIssues } from './types';
import { idWorkspacePrefix } from './identifier';
import { emailId } from './workspaces';

export interface TeamAccessDeps {
  /** The one person who reaches every team; undefined when nobody is named. */
  owner: number | undefined;
  officers: OfficerScopes;
  store: Pick<Store, 'findRegisterPeople'>;
  people: People;
  linear: LinearClient;
  users: Pick<LinearUsers, 'read'>;
  /** The teams a group chat may be shown; absent, none in any. */
  groupTeams?: Pick<GroupTeams, 'of'>;
}

/**
 * What a change is about: a task that exists, by its id, `reassigns` when the change names who has it; one known by its
 * key alone; or the team a new one is for, with the task it becomes a part of. `inTeam`, when there, is the only team the task may lie in.
 */
export type ChangeTarget = { issueId: string; reassigns?: boolean; inTeam?: string | undefined } | { key: string } | { teamId: string; parentId?: string | undefined };

/** The teams and the account of one person in one chat. */
interface Reach {
  teamIds: ReadonlySet<string>;
  /** Whether a Linear account is linked to them; without one there is no team. */
  linked: boolean;
  /** The account their tasks are assigned to; null when none is known. */
  account: { id: string; email: string } | null;
  /** Whether the tasks assigned to them are theirs wherever these lie: in the private chat alone. */
  ownTasks: boolean;
}

/** Linear as one person may see it in one chat, to read alone: a change is sent by its card, behind `writeGate`. */
export interface SeenLinear {
  linear: LinearClient;
  /** The teams that are open; null for every team. */
  teamIds: ReadonlySet<string> | null;
  /** What the model is told beside whatever a tool finds or does not find; null when nothing is left out. */
  note: string | null;
}

/**
 * The one rule about whose boards and tasks somebody reaches, to see and to change alike: those of the Linear teams they
 * are a member of, whatever their rank. Only the owner reaches every team. A rank gives no team here; what a member of a
 * team may do in it is decided by the rank elsewhere. A task assigned to somebody is theirs in the private chat wherever
 * it lies: that task, and nothing beside it. Without a linked Linear account there is no team. A membership that cannot
 * be read rejects, so the caller refuses.
 */
export class TeamAccess {
  constructor(private readonly deps: TeamAccessDeps) {}

  /** The teams this person reaches; null for the owner, who reaches all. `fresh` reads Linear past the cache. */
  async teamsOf(userId: number, options: { fresh?: boolean } = {}): Promise<ReadonlySet<string> | null> {
    return userId === this.deps.owner ? null : (await this.scopeOf(userId, options))?.teamIds ?? new Set<string>();
  }

  /** Whether this person reaches this team. `fresh` for the check right before a write. */
  async inTeam(userId: number, teamId: string, options: { fresh?: boolean } = {}): Promise<boolean> {
    const teamIds = await this.teamsOf(userId, options);
    return teamIds === null || teamIds.has(teamId);
  }

  /** Whether a Linear account is linked to this person; without one no team is theirs. `fresh` for the check right before a write. */
  async hasAccount(userId: number, options: { fresh?: boolean } = {}): Promise<boolean> {
    return (await this.scopeOf(userId, options)) !== null;
  }

  /** Whether the register links this person to an account with a team, in a group one that the group may be shown. By what is kept of the teams; Linear is asked only when they were not read in the last ten minutes. */
  async hasBoards(userId: number, chatId: number): Promise<boolean> {
    const { officers } = this.deps;
    const shown = chatId < 0 ? await this.shownIn(chatId) : null;
    if (shown?.size === 0) return false;
    const teamIds = (await officers.forTelegram(userId))?.teamIds ?? new Set<string>();
    return shown === null ? teamIds.size > 0 : [...teamIds].some((id) => shown.has(id));
  }

  /** The name of this person beside their linked account; null without one. */
  async nameOf(userId: number): Promise<string | null> {
    return (await this.scopeOf(userId, {}))?.name ?? null;
  }

  /** Linear as this person may see it in this chat: whatever lies outside is not there, so no answer can tell of it. */
  async linearFor(userId: number, chatId: number, options: { fresh?: boolean } = {}): Promise<SeenLinear> {
    const { linear } = this.deps;
    const reach = await this.reach(userId, chatId, options);
    if (reach === null) return { linear, teamIds: null, note: null };
    return { linear: withinTeams(linear, reach), teamIds: reach.teamIds, note: reachNote(reach) };
  }

  /** The account of this person, the owner's too, under the id their own tasks are listed by: the linked one, and in the private chat the one the app lists them by; null without one. */
  async accountOf(userId: number, chatId: number): Promise<{ id: string; email: string } | null> {
    const scope = await this.scopeOf(userId, {});
    if (scope !== null) return { id: scope.userId, email: scope.email };
    return chatId > 0 ? this.assigneeAccount(userId) : null;
  }

  /** The main task of this part, which holds its text: for whoever has the part, in the private chat, and for whoever reaches the main task itself. */
  async mainOf(userId: number, chatId: number, part: LinearIssue): Promise<LinearIssue | null> {
    const main = part.parentId == null ? null : await this.deps.linear.getIssue(part.parentId);
    if (main === null) return null;
    const reach = await this.reach(userId, chatId);
    return reach === null || holds(reach, main) || isOwn(reach, part) ? main : null;
  }

  /** Whether the register links this person to a Linear account that is not active now. */
  async accountGone(userId: number): Promise<boolean> {
    return (await this.deps.officers.linked(userId)) && !(await this.hasAccount(userId));
  }

  /**
   * What `linearFor` gives, with the teams beside it that this person may invite to by their rank: these can be named and
   * their members read, and nothing on their boards. `mayInvite` judges the workspace of a team.
   */
  async linearForInvites(userId: number, chatId: number, mayInvite: (workspace: string | null) => Promise<boolean>): Promise<SeenLinear> {
    const { linear: all } = this.deps;
    const seen = await this.linearFor(userId, chatId);
    const { teamIds } = seen;
    if (teamIds === null) return seen;
    const teams = await all.listTeams();
    const invited = new Map(await Promise.all([...new Set(teams.map(({ id }) => idWorkspacePrefix(id)))].map(async (workspace) => [workspace, await mayInvite(workspace)] as const)));
    const named = teams.filter(({ id }) => teamIds.has(id) || invited.get(idWorkspacePrefix(id)) === true);
    return {
      ...seen,
      linear: {
        ...seen.linear,
        listTeams: () => Promise.resolve(named),
        teamMembers: async (teamId) => (named.some(({ id }) => id === teamId) ? all.teamMembers(teamId) : []),
      },
    };
  }

  /**
   * Whether this person may make this change now, asked in this chat. Read past the cache, for the check right before a
   * write; a task in the trash counts as the one it was. Who has a task is changed in its team alone: an own task
   * elsewhere stays with its person. `asShown`, in a group: only in the teams that the group may be shown besides.
   */
  async mayChange(userId: number, chatId: number, target: ChangeTarget, { asShown = false }: { asShown?: boolean } = {}): Promise<boolean> {
    const shown = asShown && chatId < 0 ? await this.shownIn(chatId) : null;
    const own = await this.reach(userId, chatId, { fresh: true });
    if (own === null && shown === null) return true;
    const reach: Reach = own === null ? { teamIds: shown!, linked: true, account: null, ownTasks: false } : shown === null ? own : { ...own, teamIds: new Set([...own.teamIds].filter((id) => shown.has(id))) };
    if ('teamId' in target) {
      if (!reach.teamIds.has(target.teamId)) return false;
      if (target.parentId === undefined) return true;
    }
    const { linear } = this.deps;
    const issue = 'key' in target ? await linear.getIssue(target.key) : await linear.getIssueOrRemoved('teamId' in target ? target.parentId! : target.issueId);
    // A main task that Linear does not hold gives nothing away, and Linear itself refuses a part of it.
    if (issue === null) return 'teamId' in target;
    if ('inTeam' in target && target.inTeam !== issue.team.id) return false;
    return 'issueId' in target && target.reassigns === true ? reach.teamIds.has(issue.team.id) : holds(reach, issue);
  }

  /**
   * What stands below this task on all levels, which a delete takes along and an undo brings back; null while any of it,
   * the trash included, is not open to this person in this chat. One read past the cache serves the right and the count.
   * `itself` judges the task too.
   */
  async partsBelow(userId: number, chatId: number, issueId: string, { itself = false }: { itself?: boolean } = {}): Promise<SubIssues | null> {
    const { linear } = this.deps;
    const reach = await this.reach(userId, chatId, { fresh: true });
    const isOpen = (issue: LinearIssue | null): boolean => issue !== null && (reach === null || holds(reach, issue));
    if (itself && !isOpen(await linear.getIssueOrRemoved(issueId))) return null;
    const found: SubIssues = { count: 0, trashed: [] };
    const seen = new Set([issueId]);
    /** The parts in the trash with all below them, which is neither counted nor named apart. */
    const inTrash = new Set<string>();
    let level = [issueId];
    while (level.length > 0) {
      const parts = (await linear.listPartsOf(level)).filter(({ id }) => !seen.has(id));
      if (!parts.every(isOpen)) return null;
      level = [];
      for (const { id, parentId, trashed, archivedAt } of parts) {
        if (seen.has(id)) continue;
        seen.add(id);
        level.push(id);
        if (parentId != null && inTrash.has(parentId)) inTrash.add(id);
        else if (trashed === true) {
          inTrash.add(id);
          found.trashed.push(id);
        } else if (archivedAt == null) found.count += 1;
      }
    }
    return found;
  }

  /** Whether this person may see this task, asked in this chat. `asShown`, in a group: only in the teams that the group may be shown besides. */
  async maySee(userId: number, chatId: number, issue: Pick<LinearIssue, 'team' | 'assigneeEmail'>, { asShown = false }: { asShown?: boolean } = {}): Promise<boolean> {
    if (asShown && chatId < 0 && !(await this.shownIn(chatId)).has(issue.team.id)) return false;
    const reach = await this.reach(userId, chatId);
    return reach === null || holds(reach, issue);
  }

  private async shownIn(chatId: number): Promise<ReadonlySet<string>> {
    return (await this.deps.groupTeams?.of(chatId)) ?? new Set<string>();
  }

  private async reach(userId: number, chatId: number, options: { fresh?: boolean } = {}): Promise<Reach | null> {
    if (userId === this.deps.owner) return null;
    const ownTasks = chatId > 0;
    const scope = await this.scopeOf(userId, options);
    if (scope !== null) return { teamIds: scope.teamIds, linked: true, account: { id: scope.userId, email: scope.email }, ownTasks };
    return { teamIds: new Set(), linked: false, account: ownTasks ? await this.assigneeAccount(userId) : null, ownTasks };
  }

  /** By the Linear link of the register entry, else by the address in config/people.json. An address somebody gave themselves opens no team. */
  private async scopeOf(userId: number, options: { fresh?: boolean }): Promise<OfficerScope | null> {
    const { officers, people } = this.deps;
    const listed = people.byTelegramId(userId);
    return (await officers.forTelegram(userId, options)) ?? (listed === undefined ? null : officers.forEmail(listed.name, listed.linearEmail, options));
  }

  /** Without a link: the address the reminders and the task list find this person's own tasks under. */
  private async assigneeAccount(userId: number): Promise<{ id: string; email: string } | null> {
    const { store, people, users, linear } = this.deps;
    const email = (await findRecipient({ store, people, users: await users.read(), linear }, userId))?.assigneeEmail;
    return email === undefined ? null : { id: emailId(email), email };
  }
}

const isOwn = (reach: Reach, issue: Pick<LinearIssue, 'assigneeEmail'>): boolean => reach.ownTasks && reach.account !== null && isAssignedTo(issue, reach.account.email);

const holds = (reach: Reach, issue: Pick<LinearIssue, 'team' | 'assigneeEmail'>): boolean => reach.teamIds.has(issue.team.id) || isOwn(reach, issue);

/** The same words whether or not something lies outside. */
function reachNote({ teamIds, linked, ownTasks }: Reach): string {
  const never = 'Never say or hint whether a team, project or task exists beyond that.';
  if (!linked) {
    return `This person has no Linear account connected, so no boards are open to them${ownTasks ? ', only the tasks assigned to them' : ''}. Say so in one plain sentence, and that leadership can connect it in the people register. ${never}`;
  }
  const own = ownTasks ? ', and the tasks assigned to them' : '';
  return `Only the boards and tasks of ${teamIds.size === 0 ? 'Linear teams this person is a member of are shown, which is none so far' : 'the Linear teams this person is a member of are shown'}${own}. If they asked for something else, say that in one plain sentence. ${never}`;
}

/** Nothing is written through what one person sees. */
const notHere = (): Promise<never> => Promise.reject(new Error('a change of Linear is sent by its card, behind the write gate'));

/**
 * `all` with nothing but these teams and, when they count, the person's own tasks. Of the team of an own task only the
 * columns and labels are there, which a change of that task needs. Accounts and invites are those of `all`: they have a
 * rule of their own.
 */
function withinTeams(all: LinearClient, reach: Reach): LinearClient {
  const { teamIds, account } = reach;
  /** The ids of the tasks read and found to be theirs, and of the teams of their own tasks. */
  const opened = new Set<string>();
  const open = (issue: LinearIssue | null): LinearIssue | null => {
    if (issue === null || !holds(reach, issue)) return null;
    opened.add(issue.id);
    opened.add(issue.team.id);
    return issue;
  };
  const openAll = (issues: readonly LinearIssue[]): LinearIssue[] => issues.filter((issue) => open(issue) !== null);
  const isOpen = async (issueId: string): Promise<boolean> => opened.has(issueId) || open(await all.getIssueOrRemoved(issueId)) !== null;
  const hasTeam = (teamId: string): boolean => teamIds.has(teamId) || opened.has(teamId);
  /** One read for each team, each thing once: a read over all teams would cut its list before what is theirs. */
  const perTeam = async <T extends { id: string }>(read: (teamId: string) => Promise<T[]>): Promise<T[]> =>
    [...new Map((await Promise.all([...teamIds].map(read))).flat().map((item) => [item.id, item])).values()];
  const ownTeams = (project: LinearProject): LinearProject => {
    const teams = project.teams.filter(({ id }) => teamIds.has(id));
    return teams.length === project.teams.length ? project : { ...project, teams, teamsIncomplete: true };
  };
  const listProjects: LinearClient['listProjects'] = async (query) => {
    const { teamId } = query;
    if (teamId !== undefined && !teamIds.has(teamId)) return [];
    const projects = teamId === undefined ? await perTeam((id) => all.listProjects({ ...query, teamId: id })) : await all.listProjects(query);
    return projects.map(ownTeams).slice(0, query.limit);
  };

  // Every method by name, so that a new one of the interface is decided here before it compiles.
  return {
    ...(all.workspaceLabels === undefined ? {} : { workspaceLabels: () => all.workspaceLabels!() }),
    viewer: () => all.viewer(),
    findUserByEmail: (email) => all.findUserByEmail(email),
    findUserInWorkspace: (email, teamId) => all.findUserInWorkspace(email, teamId),
    listUsers: () => all.listUsers(),
    userTeams: async (userId) => {
      const found = await all.userTeams(userId);
      return found === null ? null : { ...found, teamIds: found.teamIds.filter((id) => teamIds.has(id)) };
    },
    addTeamMember: notHere,
    addProjectMember: notHere,
    inviteToWorkspace: notHere,
    onFreePlan: (target) => all.onFreePlan(target),
    account: (userId) => all.account(userId),
    accountByEmail: (email, workspace) => all.accountByEmail(email, workspace),
    workspacePeople: (workspace) => all.workspacePeople(workspace),
    openInvites: (email, workspace) => all.openInvites(email, workspace),
    removeTeamMembership: notHere,
    suspendAccount: notHere,
    reactivateAccount: notHere,
    cancelInvite: notHere,

    listTeams: async () => (await all.listTeams()).filter(({ id }) => teamIds.has(id)),
    teamBoard: (teamId, query) => (teamIds.has(teamId) ? all.teamBoard(teamId, query) : Promise.reject(new LinearError('no such team', 'NOT_FOUND'))),
    listTeamStates: async (teamId) => (hasTeam(teamId) ? all.listTeamStates(teamId) : []),
    teamDefaultStateId: async (teamId) => (hasTeam(teamId) ? all.teamDefaultStateId(teamId) : null),
    listTeamLabels: async (teamId) => (hasTeam(teamId) ? all.listTeamLabels(teamId) : []),
    teamMembers: async (teamId) => (teamIds.has(teamId) ? all.teamMembers(teamId) : []),
    teamMembersWithState: async (teamId) => (teamIds.has(teamId) ? all.teamMembersWithState(teamId) : []),
    listProjects,
    getProject: async (projectId) => {
      const project = await all.getProject(projectId);
      return project !== null && project.teams.some(({ id }) => teamIds.has(id)) ? ownTeams(project) : null;
    },
    // A view of a whole workspace belongs to no team.
    listViews: async (query) => {
      const { teamId } = query;
      if (teamId !== undefined) return teamIds.has(teamId) ? all.listViews(query) : [];
      return (await perTeam((id) => all.listViews({ ...query, teamId: id }))).filter((view) => view.teamId !== null && teamIds.has(view.teamId)).slice(0, query.limit);
    },

    getIssue: async (idOrIdentifier) => {
      try {
        return open(await all.getIssue(idOrIdentifier));
      } catch (error) {
        if (!(error instanceof LinearError) || error.code !== 'ambiguous_team_key') throw error;
        // Two workspaces have this team key: only a task that is theirs counts, and nothing tells of another one.
        const key = idOrIdentifier.slice(0, idOrIdentifier.indexOf('-')).toUpperCase();
        const teams = (await all.listTeams()).filter((team) => team.key.toUpperCase() === key && (reach.ownTasks || teamIds.has(team.id)));
        const labels = [...new Set(teams.flatMap(({ id }) => idWorkspacePrefix(id) ?? []))];
        const found = openAll((await Promise.all(labels.map((label) => all.getIssue(`${label}:${idOrIdentifier}`)))).filter((issue) => issue !== null));
        if (found.length > 1) throw error;
        return found[0] ?? null;
      }
    },
    getIssueOrRemoved: async (issueId) => open(await all.getIssueOrRemoved(issueId)),
    listIssues: async (query) => {
      const { teamId, assigneeId } = query;
      if (teamId === undefined && reach.ownTasks && account !== null && (assigneeId === account.id || assigneeId === emailId(account.email))) return openAll(await all.listIssues(query));
      if (teamId !== undefined) return teamIds.has(teamId) ? openAll(await all.listIssues(query)) : [];
      const found = await Promise.all([...teamIds].map((id) => all.listIssues({ ...query, teamId: id })));
      return openAll(found.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, query.limit));
    },
    listComments: async (issueId, limit) => ((await isOpen(issueId)) ? all.listComments(issueId, limit) : []),
    listParts: async (issueId) => ((await isOpen(issueId)) ? openAll(await all.listParts(issueId)) : []),
    listPartsOf: async (issueIds) => openAll(await all.listPartsOf(issueIds)),
    listIssuesOrRemoved: async (issueIds) => openAll(await all.listIssuesOrRemoved(issueIds)),
    updateIssue: notHere,
    addComment: notHere,
    createIssue: notHere,
    deleteIssue: notHere,
    restoreIssue: notHere,
  };
}
