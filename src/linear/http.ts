import { isIsoDate } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { realSleep, type Sleep } from '../text';
import { shownName } from './comments';
import {
  CALLED_OFF_STATE_TYPES,
  CLOSED_STATE_TYPES,
  LinearError,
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
  type LinearView,
  type NewIssue,
  type OpenInvite,
  type ProjectAddResult,
  type ProjectQuery,
  type TeamBoard,
  type TeamMembership,
  type UserTeams,
  type WorkspaceInvite,
  type WorkspacePeople,
} from './types';

export const LINEAR_ENDPOINT = 'https://api.linear.app/graphql';

const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_AFTER_SECONDS = 2;
const MAX_RETRY_AFTER_SECONDS = 30;
const PAGE_SIZE = 100;
/** Pages read for a list that is filtered after Linear answered (views, projects by status). */
const MAX_FILTER_PAGES = 5;

export interface HttpLinearOptions {
  apiKey: string;
  logger: Logger;
  /** Defaults to the global fetch; tests pass a stub. */
  fetch?: typeof fetch;
  /** Waits out a rate limit; tests pass one that does not wait. */
  sleep?: Sleep;
  endpoint?: string;
  /** The current time, to tell an open invite from an expired one; tests pass a fixed one. */
  now?: () => Date;
}

/**
 * Serialises read, write and read-back of one project's member list inside
 * this process. Linear has no atomic add (projectUpdate.memberIds replaces the
 * list), so two adds to one project from this bot must not interleave. Writes
 * by other Linear clients are not covered; the read-back reports them.
 */
const projectLock = new KeyedLock();

/** Serialises the preflight and the mutation of workspace invites per address inside this process. */
const inviteLock = new KeyedLock();

/** The grant mutations; each is sent only through `grant`, which owns the exec check and the may-have-written mark. */
type GrantMutation = 'teamMembershipCreate' | 'projectUpdate' | 'organizationInviteCreate';

/** The mutations on a person's access, each sent through `mutate`. */
type AccessMutation = 'teamMembershipDelete' | 'userSuspend' | 'userUnsuspend' | 'organizationInviteDelete';

/** What a grant sends, or 'already' when the read before the send found the user in place and nothing is written. */
type GrantVariables = Record<string, unknown> | 'already';

/** A send failure after which Linear may have applied the mutation: the answer was lost, cut or unreadable. */
function outcomeUnknown(code: string): boolean {
  return code === 'NETWORK' || code === 'BAD_RESPONSE' || /^HTTP_5\d\d$/.test(code);
}

/** Whether Linear refused the call because the key may not make it, so nothing of it was applied. */
function accessRefused(error: unknown): boolean {
  return error instanceof LinearError && !error.mayHaveWritten && (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN');
}

/** The same failure, marked as one after which the grant may have been written. */
function markWritten(error: unknown): unknown {
  if (!(error instanceof LinearError) || error.mayHaveWritten) return error;
  return new LinearError(error.message, error.code, { mayHaveWritten: true });
}

interface GraphQlResponse {
  data?: unknown;
  errors?: { message?: unknown; extensions?: { code?: unknown } }[];
}

const ISSUE_FIELDS = `
  id
  identifier
  title
  url
  dueDate
  priority
  updatedAt
  team { id key name }
  state { id name type position }
  assignee { id name email }
  parent { id }
  labels(first: 50) { nodes { id name } pageInfo { hasNextPage } }
  trashed
  archivedAt
  canceledAt
`;

/** Linear has no count of comments or sub-tasks, so a card asks for this many and says a number only below it. */
const CARD_COMMENTS = 10;
const CARD_PARTS = 6;
/** What a card needs. */
const CARD_FIELDS = `
  id
  identifier
  title
  dueDate
  priority
  updatedAt
  completedAt
  state { id }
  assignee { id name email }
  labels(first: 5) { nodes { id name color } }
  comments(first: ${CARD_COMMENTS}) { nodes { id } }
  children(first: ${CARD_PARTS}) { nodes { state { type } } }
`;
/**
 * The points of one card by Linear's rule: 0.1 for a field, 1 for an object, and a list counts its `first` times, whatever
 * it holds. The page a list says it is on is counted as often, since the rule leaves that open. A request may have 10,000 points and an API key 3,000,000 an hour.
 */
const CARD_POINTS = 35.4;
/** The points of the first request of a board without its cards: the team, its columns and the rest. */
const BOARD_POINTS = 143;
/** The open tasks the first request of a board brings; those after them come in pages of PAGE_SIZE. */
const FIRST_OPEN = 50;

const PROJECT_FIELDS = `
  id
  name
  url
  targetDate
  progress
  status { name type }
  lead { name }
  teams(first: 50) { pageInfo { hasNextPage } nodes { id key name } }
`;

/**
 * Linear over GraphQL with `fetch`, authenticated with one workspace API key
 * (the Authorization header carries the bare key). The key is never logged
 * and never put into an error.
 */
export class HttpLinearClient implements LinearClient {
  private readonly apiKey: string;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly sleep: Sleep;
  private readonly endpoint: string;
  private readonly now: () => Date;

  constructor(options: HttpLinearOptions) {
    this.apiKey = options.apiKey;
    this.logger = options.logger;
    this.fetchImpl = options.fetch;
    this.sleep = options.sleep ?? realSleep;
    this.endpoint = options.endpoint ?? LINEAR_ENDPOINT;
    this.now = options.now ?? (() => new Date());
  }

  async viewer(): Promise<LinearUser> {
    const data = await this.request<{ viewer?: unknown }>('query Viewer { viewer { id name email } }', {});
    const user = parseUser(data.viewer);
    if (!user) throw new LinearError('unexpected viewer answer', 'BAD_RESPONSE');
    return user;
  }

  async findUserByEmail(email: string): Promise<LinearUser | null> {
    const data = await this.request<{ users?: { nodes?: unknown[] } }>(
      `query UserByEmail($email: String!) {
         users(filter: { email: { eqIgnoreCase: $email } }, first: 5) { nodes { id name email active } }
       }`,
      { email },
    );
    const wanted = email.toLowerCase();
    for (const node of data.users?.nodes ?? []) {
      const user = parseUser(node);
      if (user && user.email.toLowerCase() === wanted && (node as { active?: unknown }).active !== false) return user;
    }
    return null;
  }

  /** This client reaches one workspace, so every team id belongs to it. */
  findUserInWorkspace(email: string, _teamId: string): Promise<LinearUser | null> {
    return this.findUserByEmail(email);
  }

  async getIssue(idOrIdentifier: string): Promise<LinearIssue | null> {
    try {
      const data = await this.request<{ issue?: unknown }>(
        `query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description } }`,
        { id: idOrIdentifier },
      );
      const node = asObject(data.issue);
      if (!node || node.trashed === true || str(node.archivedAt)) return null;
      return parseIssue(node);
    } catch (error) {
      if (error instanceof LinearError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  async listComments(issueId: string, limit: number): Promise<LinearComment[]> {
    if (limit <= 0) return [];
    let viewerId: string | null = null;
    let newest: LinearComment[] = [];
    let after: string | null = null;
    for (;;) {
      const data: { viewer?: unknown; issue?: { comments?: { nodes?: unknown[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } } } =
        await this.request(
          `query IssueComments($id: String!, $first: Int!, $after: String) {
             viewer { id }
             issue(id: $id) {
               comments(first: $first, after: $after) {
                 nodes { id body createdAt user { id name } }
                 pageInfo { hasNextPage endCursor }
               }
             }
           }`,
          { id: issueId, first: PAGE_SIZE, after },
        );
      viewerId ??= str(asObject(data.viewer)?.id);
      for (const node of data.issue?.comments?.nodes ?? []) {
        const comment = parseComment(node, viewerId);
        if (comment) newest.push(comment);
      }
      // By their own time: Linear does not say in which direction it pages.
      newest = newest.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-limit);
      const info = asObject(data.issue?.comments?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) return newest;
      after = next;
    }
  }

  async listIssues(query: IssueQuery): Promise<LinearIssue[]> {
    const filter: Record<string, unknown> = {};
    if (query.assigneeId) filter.assignee = { id: { eq: query.assigneeId } };
    else if (query.unassigned) filter.assignee = { null: true };
    if (query.teamId) filter.team = { id: { eq: query.teamId } };
    if (query.words?.length) {
      filter.and = query.words.map((word) => ({
        or: [{ title: { containsIgnoreCase: word } }, { description: { containsIgnoreCase: word } }],
      }));
    }
    if (query.stateTypes) filter.state = { type: { in: [...query.stateTypes] } };
    else if (query.openOnly) filter.state = { type: { nin: CLOSED_STATE_TYPES } };
    if (query.dueOnOrBefore) filter.dueDate = { lte: query.dueOnOrBefore };
    // Linear orders only by createdAt or updatedAt, so a caller that sorts
    // by due date gets every match, page by page, up to its limit.
    const issues: LinearIssue[] = [];
    let after: string | null = null;
    while (issues.length < query.limit) {
      const data: { issues?: { nodes?: unknown[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } } =
        await this.request(
          `query Issues($first: Int!, $after: String, $filter: IssueFilter) {
             issues(first: $first, after: $after, filter: $filter, orderBy: updatedAt) {
               nodes { ${ISSUE_FIELDS} }
               pageInfo { hasNextPage endCursor }
             }
           }`,
          { first: Math.min(PAGE_SIZE, query.limit - issues.length), after, filter },
        );
      for (const node of data.issues?.nodes ?? []) {
        const issue = parseIssue(node);
        if (issue) issues.push(issue);
      }
      const info = data.issues?.pageInfo;
      if (!info?.hasNextPage || !info.endCursor) return issues;
      after = info.endCursor;
    }
    this.logger.warn({ event: 'linear_issue_list_capped', limit: query.limit }, 'issue list capped');
    return issues;
  }

  async teamBoard(teamId: string, { doneSince, doneLimit, openLimit, charge }: BoardQuery): Promise<TeamBoard> {
    const inTeam = { team: { id: { eq: teamId } } };
    const completed = { ...inTeam, state: { type: { eq: 'completed' } } };
    const filter = { ...inTeam, state: { type: { nin: [...new Set([...CLOSED_STATE_TYPES, ...CALLED_OFF_STATE_TYPES])] } } };
    let first = Math.min(FIRST_OPEN, openLimit);
    /** What the pages may bring together, whatever they do bring. */
    let asked = first;
    let points = 0;
    const pay = (cost: number): void => {
      points += cost;
      charge?.(Math.ceil(cost));
    };
    pay(BOARD_POINTS + (doneLimit + first) * CARD_POINTS);
    const data = await this.request<{ team?: unknown; done?: unknown; older?: unknown; issues?: unknown }>(
      `query TeamBoard($id: String!, $doneFirst: Int!, $done: IssueFilter, $older: IssueFilter, $first: Int!, $filter: IssueFilter) {
         team(id: $id) { id key name states(first: 100) { nodes { id name type position } } }
         done: issues(first: $doneFirst, filter: $done, sort: [{ completedAt: { order: Descending } }]) { nodes { ${CARD_FIELDS} } pageInfo { hasNextPage endCursor } }
         older: issues(first: 1, filter: $older) { nodes { id } }
         issues(first: $first, filter: $filter, orderBy: updatedAt) { nodes { ${CARD_FIELDS} } pageInfo { hasNextPage endCursor } }
       }`,
      { id: teamId, doneFirst: doneLimit, done: { ...completed, completedAt: { gte: doneSince } }, older: { ...completed, completedAt: { lt: doneSince } }, first, filter },
    );
    const team = parseTeam(data.team);
    const states = asObject(asObject(data.team)?.states)?.nodes;
    const older = asObject(data.older)?.nodes;
    if (team === null || !Array.isArray(states) || !Array.isArray(older)) throw unreadable('board');
    const done = parseCards(data.done);
    let page = parseCards(data.issues);
    // By id, since a task that changes between two pages may stand on both.
    const open = new Map(page.cards.map((card) => [card.id, card]));
    while (page.next !== null && asked < openLimit) {
      first = Math.min(PAGE_SIZE, openLimit - asked);
      asked += first;
      pay(first * CARD_POINTS);
      const more: { issues?: unknown } = await this.request(
        `query BoardTasks($first: Int!, $after: String, $filter: IssueFilter) {
           issues(first: $first, after: $after, filter: $filter, orderBy: updatedAt) { nodes { ${CARD_FIELDS} } pageInfo { hasNextPage endCursor } }
         }`,
        { first, after: page.next, filter },
      );
      page = parseCards(more.issues);
      for (const card of page.cards) open.set(card.id, card);
    }
    return {
      team,
      states: states.flatMap((node) => parseState(node) ?? []),
      open: [...open.values()],
      cut: page.next !== null,
      done: done.cards,
      moreDone: done.next !== null || older.length > 0,
      points: Math.ceil(points),
    };
  }

  listParts(issueId: string): Promise<LinearIssue[]> {
    return this.allIssuesWhere('$id: ID!', '{ parent: { id: { eq: $id } } }', { id: issueId });
  }

  listPartsOf(issueIds: readonly string[]): Promise<LinearIssue[]> {
    return issueIds.length === 0 ? Promise.resolve([]) : this.allIssuesWhere('$ids: [ID!]!', '{ parent: { id: { in: $ids } } }', { ids: [...issueIds] });
  }

  listIssuesOrRemoved(issueIds: readonly string[]): Promise<LinearIssue[]> {
    return issueIds.length === 0 ? Promise.resolve([]) : this.allIssuesWhere('$ids: [ID!]!', '{ id: { in: $ids } }', { ids: [...issueIds] });
  }

  /** Every issue the filter matches, archived and deleted ones included; a list that may be incomplete is refused. */
  private async allIssuesWhere(declared: string, filter: string, variables: Record<string, unknown>): Promise<LinearIssue[]> {
    const parts: LinearIssue[] = [];
    let after: string | null = null;
    do {
      const data: { issues?: unknown } = await this.request(
        `query Parts(${declared}, $first: Int!, $after: String) {
           issues(filter: ${filter}, first: $first, after: $after, includeArchived: true) {
             nodes { ${ISSUE_FIELDS} }
             pageInfo { hasNextPage endCursor }
           }
         }`,
        { ...variables, first: PAGE_SIZE, after },
      );
      const page = asObject(data.issues);
      const info = asObject(page?.pageInfo);
      const next = str(info?.endCursor);
      // A list that may lack a part would close a task that is not done.
      if (!Array.isArray(page?.nodes) || typeof info?.hasNextPage !== 'boolean' || (info.hasNextPage && next === null)) throw new LinearError('unexpected sub-issue answer', 'BAD_RESPONSE');
      for (const node of page.nodes) {
        const part = parseIssue(node);
        if (part === null) throw new LinearError('unexpected sub-issue answer', 'BAD_RESPONSE');
        parts.push(part);
      }
      after = info.hasNextPage ? next : null;
    } while (after !== null);
    return parts;
  }

  async listTeams(): Promise<LinearTeam[]> {
    const data = await this.request<{ teams?: { nodes?: unknown[] } }>(
      'query Teams { teams(first: 100) { nodes { id key name } } }',
      {},
    );
    return (data.teams?.nodes ?? []).flatMap((node) => {
      const team = parseTeam(node);
      return team ? [team] : [];
    });
  }

  async listUsers(): Promise<LinearUser[]> {
    const users: LinearUser[] = [];
    let after: string | null = null;
    for (;;) {
      const data: { users?: { nodes?: unknown[]; pageInfo?: unknown } } = await this.request(
        `query Users($after: String) {
           users(filter: { active: { eq: true } }, first: 100, after: $after) { nodes { id name email active } pageInfo { hasNextPage endCursor } }
         }`,
        { after },
      );
      for (const node of data.users?.nodes ?? []) {
        const user = parseUser(node);
        if (user && (node as { active?: unknown }).active !== false) users.push(user);
      }
      const info = asObject(data.users?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) return users;
      after = next;
    }
  }

  async listTeamStates(teamId: string): Promise<LinearState[]> {
    const data = await this.request<{ team?: { states?: { nodes?: unknown[] } } }>(
      'query TeamStates($id: String!) { team(id: $id) { states(first: 100) { nodes { id name type position } } } }',
      { id: teamId },
    );
    return (data.team?.states?.nodes ?? []).flatMap((node) => {
      const state = parseState(node);
      return state ? [state] : [];
    });
  }

  async teamDefaultStateId(teamId: string): Promise<string | null> {
    const data = await this.request<{ team?: { defaultIssueState?: unknown } }>('query TeamDefaultState($id: String!) { team(id: $id) { defaultIssueState { id } } }', { id: teamId });
    return str(asObject(data.team?.defaultIssueState)?.id);
  }

  async listTeamLabels(teamId: string): Promise<LinearLabel[]> {
    const labels: LinearLabel[] = [];
    let after: string | null = null;
    for (;;) {
      const data: { issueLabels?: { nodes?: unknown[]; pageInfo?: unknown } } = await this.request(
        `query TeamLabels($team: ID, $after: String) {
           issueLabels(filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }, first: 100, after: $after) {
             nodes { id name isGroup retiredBy { id } parent { id name groupType } }
             pageInfo { hasNextPage endCursor }
           }
         }`,
        { team: teamId, after },
      );
      for (const node of data.issueLabels?.nodes ?? []) {
        if (asObject(node)?.isGroup === true) continue;
        const label = parseLabel(node);
        if (label) labels.push(label);
      }
      const info = asObject(data.issueLabels?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) return labels;
      after = next;
    }
  }

  async userTeams(userId: string): Promise<UserTeams | null> {
    try {
      const data = await this.request<{ user?: unknown }>(
        `query UserTeams($id: String!) {
           user(id: $id) { id name email active teams(first: 100) { nodes { id } } }
         }`,
        { id: userId },
      );
      const node = asObject(data.user);
      const user = parseUser(node);
      if (!node || !user || node.active === false) return null;
      const nodes = asObject(node.teams)?.nodes;
      const teamIds = (Array.isArray(nodes) ? nodes : []).flatMap((team) => {
        const id = str(asObject(team)?.id);
        return id ? [id] : [];
      });
      return { user, teamIds };
    } catch (error) {
      if (error instanceof LinearError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  async teamMembers(teamId: string): Promise<LinearUser[]> {
    const users: LinearUser[] = [];
    let after: string | null = null;
    for (;;) {
      const data: { team?: { members?: { nodes?: unknown[]; pageInfo?: unknown } } } = await this.request(
        `query TeamMembers($id: String!, $after: String) {
           team(id: $id) { members(first: 100, after: $after) { nodes { id name email active app } pageInfo { hasNextPage endCursor } } }
         }`,
        { id: teamId, after },
      );
      for (const node of data.team?.members?.nodes ?? []) {
        const user = parseUser(node);
        if (user && (node as { active?: unknown }).active !== false) users.push({ ...user, ...((node as { app?: unknown }).app === true ? { app: true as const } : {}) });
      }
      const info = asObject(data.team?.members?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) return users;
      after = next;
    }
  }

  async teamMembersWithState(teamId: string): Promise<LinearMember[]> {
    const members: LinearMember[] = [];
    let after: string | null = null;
    for (;;) {
      const data: { team?: { members?: { nodes?: unknown[]; pageInfo?: unknown } } } = await this.request(
        `query TeamMembersAll($id: String!, $after: String) {
           team(id: $id) { members(first: 100, after: $after, includeDisabled: true) { nodes { id name email active } pageInfo { hasNextPage endCursor } } }
         }`,
        { id: teamId, after },
      );
      for (const node of data.team?.members?.nodes ?? []) {
        const member = parseMember(node);
        if (member) members.push(member);
      }
      const info = asObject(data.team?.members?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) return members;
      after = next;
    }
  }

  async listProjects(query: ProjectQuery): Promise<LinearProject[]> {
    const filter: Record<string, unknown> = {};
    if (query.query) filter.name = { containsIgnoreCase: query.query };
    const wantedState = query.state?.trim().toLowerCase();
    const projects: LinearProject[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_FILTER_PAGES && projects.length < query.limit; page += 1) {
      let connection: unknown;
      if (query.teamId !== undefined) {
        const data: { team?: { projects?: unknown } } = await this.request(
          `query TeamProjects($id: String!, $first: Int!, $after: String, $filter: ProjectFilter) {
             team(id: $id) { projects(first: $first, after: $after, filter: $filter, orderBy: updatedAt) { nodes { ${PROJECT_FIELDS} } pageInfo { hasNextPage endCursor } } }
           }`,
          { id: query.teamId, first: PAGE_SIZE, after, filter },
        );
        connection = data.team?.projects;
      } else {
        const data: { projects?: unknown } = await this.request(
          `query Projects($first: Int!, $after: String, $filter: ProjectFilter) {
             projects(first: $first, after: $after, filter: $filter, orderBy: updatedAt) { nodes { ${PROJECT_FIELDS} } pageInfo { hasNextPage endCursor } }
           }`,
          { first: PAGE_SIZE, after, filter },
        );
        connection = data.projects;
      }
      const nodes = asObject(connection)?.nodes;
      for (const node of Array.isArray(nodes) ? nodes : []) {
        const project = parseProject(node);
        if (!project) continue;
        if (wantedState && !`${project.status} ${project.statusType ?? ''}`.toLowerCase().includes(wantedState)) continue;
        projects.push(project);
      }
      const info = asObject(asObject(connection)?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) break;
      after = next;
    }
    return projects.slice(0, query.limit);
  }

  async getProject(projectId: string): Promise<LinearProject | null> {
    try {
      const data = await this.request<{ project?: unknown }>(
        `query Project($id: String!) {
           project(id: $id) {
             ${PROJECT_FIELDS}
             description
             members(first: 100) { nodes { id name email active } }
             projectMilestones(first: 50) { nodes { name targetDate } }
           }
         }`,
        { id: projectId },
      );
      const node = asObject(data.project);
      const project = parseProject(node);
      if (!node || !project) return null;
      const members = asObject(node.members)?.nodes;
      const milestones = asObject(node.projectMilestones)?.nodes;
      return {
        ...project,
        description: typeof node.description === 'string' ? node.description : null,
        members: (Array.isArray(members) ? members : []).flatMap((member) => {
          const parsed = parseMember(member);
          return parsed ? [parsed] : [];
        }),
        milestones: (Array.isArray(milestones) ? milestones : []).flatMap((milestone) => {
          const name = str(asObject(milestone)?.name);
          return name ? [{ name, targetDate: parseDate(asObject(milestone)?.targetDate) }] : [];
        }),
      };
    } catch (error) {
      if (error instanceof LinearError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  async listViews(query: { teamId?: string; limit: number }): Promise<LinearView[]> {
    const views: LinearView[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_FILTER_PAGES && views.length < query.limit; page += 1) {
      const data: { organization?: { urlKey?: unknown }; customViews?: { nodes?: unknown[]; pageInfo?: unknown } } = await this.request(
        `query Views($first: Int!, $after: String) {
           organization { urlKey }
           customViews(first: $first, after: $after) { nodes { id name description shared slugId team { id } owner { name } } pageInfo { hasNextPage endCursor } }
         }`,
        { first: PAGE_SIZE, after },
      );
      const urlKey = str(data.organization?.urlKey);
      for (const node of data.customViews?.nodes ?? []) {
        const view = asObject(node);
        const id = str(view?.id);
        const name = str(view?.name);
        const slug = str(view?.slugId);
        if (!view || !id || !name) continue;
        const teamId = str(asObject(view.team)?.id);
        if (query.teamId !== undefined && teamId !== query.teamId) continue;
        views.push({
          id,
          name,
          description: str(view.description),
          ownerName: str(asObject(view.owner)?.name),
          shared: view.shared === true,
          teamId,
          url: urlKey && slug ? `https://linear.app/${urlKey}/view/${slug}` : 'https://linear.app',
        });
      }
      const info = asObject(data.customViews?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) break;
      after = next;
    }
    return views.slice(0, query.limit);
  }

  async addTeamMember(teamId: string, userId: string, authorize?: Authorize): Promise<'added' | 'already'> {
    const sent = await this.grant(
      'teamMembershipCreate',
      `mutation AddTeamMember($input: TeamMembershipCreateInput!) {
         teamMembershipCreate(input: $input) { success }
       }`,
      async () => ((await this.teamMembersWithState(teamId)).some((member) => member.id === userId) ? 'already' : { input: { teamId, userId } }),
      authorize,
    );
    return sent === 'sent' ? 'added' : 'already';
  }

  async addProjectMember(projectId: string, userId: string, authorize?: Authorize): Promise<ProjectAddResult> {
    return projectLock.run(projectId, async () => {
      // projectUpdate replaces the whole member list and Linear has no add-only input, so the list written is read on
      // every attempt after the first exec check, and the write is that list plus the one user: a member removed in
      // Linear while the first check runs stays removed. Residual race: a member removed by a Linear admin while the
      // second check runs (one Telegram call) is written back, because that check sits between the read and the send.
      let before: { id: string; name: string }[] = [];
      const sent = await this.grant(
        'projectUpdate',
        `mutation AddProjectMember($id: String!, $input: ProjectUpdateInput!) {
           projectUpdate(id: $id, input: $input) { success }
         }`,
        async () => {
          before = await this.projectMembers(projectId);
          if (before.some((member) => member.id === userId)) return 'already';
          return { id: projectId, input: { memberIds: [...before.map((member) => member.id), userId] } };
        },
        authorize,
      );
      if (sent === 'already') return { outcome: 'already', dropped: [] };
      // Linear confirmed the write, so any failure from here on is one after the list was replaced.
      let after: Set<string>;
      try {
        after = new Set((await this.projectMembers(projectId)).map((member) => member.id));
      } catch (error) {
        throw markWritten(error);
      }
      if (!after.has(userId)) throw new LinearError('project member not confirmed', 'NOT_CONFIRMED', { mayHaveWritten: true });
      return { outcome: 'added', dropped: before.filter((member) => !after.has(member.id)).map((member) => member.name) };
    });
  }

  /** Every member of one project, all pages, id and name. */
  private async projectMembers(projectId: string): Promise<{ id: string; name: string }[]> {
    const members: { id: string; name: string }[] = [];
    let after: string | null = null;
    for (;;) {
      const data: { project?: { members?: { nodes?: unknown[]; pageInfo?: unknown } } } = await this.request(
        `query ProjectMembers($id: String!, $after: String) {
           project(id: $id) { members(first: 100, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }
         }`,
        { id: projectId, after },
      );
      if (!data.project) throw new LinearError('project not found', 'NOT_FOUND');
      for (const node of data.project.members?.nodes ?? []) {
        const object = asObject(node);
        const id = str(object?.id);
        if (id) members.push({ id, name: str(object?.name) ?? id });
      }
      const info = asObject(data.project.members?.pageInfo);
      const next = str(info?.endCursor);
      if (info?.hasNextPage !== true || next === null) break;
      after = next;
    }
    return members;
  }

  async inviteToWorkspace(invite: WorkspaceInvite): Promise<InviteOutcome> {
    // One client serves one workspace, so the address alone keys the lock: preflight and mutation of two presses for
    // one address cannot interleave, and the second sees the first one's invite.
    const email = invite.email.trim();
    return inviteLock.run(email.toLowerCase(), () => this.inviteLocked({ ...invite, email }));
  }

  private async inviteLocked(invite: WorkspaceInvite): Promise<InviteOutcome> {
    const known = await this.knownAddress(invite.email);
    if (known !== null) return known;
    let role: 'admin' | 'user' | 'guest' = 'user';
    // The press was authorized before this call waited for the lock; `grant` asks again right before every send.
    try {
      await this.grant(
        'organizationInviteCreate',
        `mutation InviteToWorkspace($input: OrganizationInviteCreateInput!) {
           organizationInviteCreate(input: $input) { success }
         }`,
        async () => {
          // The plan is read again before every send: a workspace that has been upgraded since the card was made gets no
          // new admin, and one that has gone back to Free takes no guest.
          const free = invite.role !== 'member' && (await this.onFreePlan());
          if (invite.role === 'guest' && free) throw new LinearError('no guests on the Free plan', 'FORBIDDEN', { reason: 'guest_on_free' });
          role = invite.role === 'guest' ? 'guest' : free ? 'admin' : 'user';
          return { input: { email: invite.email, role, ...(invite.teamId === undefined ? {} : { teamIds: [invite.teamId] }) } };
        },
        invite.authorize,
      );
    } catch (error) {
      if (!(error instanceof LinearError) || !error.mayHaveWritten) throw error;
      // The answer was lost or unreadable, not refused: the invite may exist. The same check decides before anyone
      // retries; when that check fails too, the first failure stands, still marked as one that may have written.
      const found = await this.knownAddress(invite.email).catch(() => null);
      if (found === null) throw error;
    }
    return invite.role === 'admin' && role === 'user' ? 'invited_as_member' : 'invited';
  }

  async onFreePlan(): Promise<boolean> {
    const data = await this.request<{ organization?: unknown }>('query WorkspacePlan { organization { subscription { id } trialEndsAt } }', {});
    const organization = asObject(data.organization);
    // Only a plain null is the Free plan: a field that is missing says nothing about the plan.
    if (organization?.subscription === undefined || organization.trialEndsAt === undefined) throw new LinearError('Linear did not say the plan', 'BAD_RESPONSE');
    const trialEnds = organization.trialEndsAt === null ? 0 : Date.parse(str(organization.trialEndsAt) ?? '');
    if (Number.isNaN(trialEnds)) throw new LinearError('Linear did not say the plan', 'BAD_RESPONSE');
    return organization.subscription === null && trialEnds <= this.now().getTime();
  }

  /**
   * 'pending' when an open invite has the address, 'existing' when an account has it, else null. An account that is not
   * active and whose invite expired never joined: it counts as nobody, so that the person can be invited again.
   */
  private async knownAddress(email: string): Promise<'existing' | 'pending' | null> {
    const invites = invitesTo(email, await this.everyPage((after) => this.invitesPage(after)));
    if (this.stillOpen(invites).length > 0) return 'pending';
    const wanted = email.toLowerCase();
    const data = await this.request<{ users?: { nodes?: unknown[] } }>(
      `query InviteUser($email: String!) {
         users(filter: { email: { eqIgnoreCase: $email } }, includeDisabled: true, first: 5) { nodes { id email active } }
       }`,
      { email },
    );
    const holders = (data.users?.nodes ?? []).map(asObject).filter((node) => str(node?.email)?.toLowerCase() === wanted);
    return holders.some((node) => node?.active !== false || !neverJoined(invites)) ? 'existing' : null;
  }

  async account(userId: string): Promise<LinearAccount | null> {
    // One reading per page: the last one stands, so a person suspended between two pages is not read as active.
    const readings: { person: PersonFields; invites: unknown }[] = [];
    try {
      const nodes = await this.everyPage(async (after) => {
        const data = await this.request<{ user?: unknown; organizationInvites?: unknown }>(
          `query Account($id: String!, $after: String) {
             user(id: $id) {
               id name email active app
               teamMemberships(first: 100, after: $after) { nodes { id team { id key name } } pageInfo { hasNextPage endCursor } }
             }
             organizationInvites(first: 100) { nodes { id email acceptedAt expiresAt } pageInfo { hasNextPage endCursor } }
           }`,
          { id: userId, after },
        );
        readings.push({ person: parsePerson(data.user), invites: data.organizationInvites });
        return asObject(data.user)?.teamMemberships;
      });
      const { person, invites } = readings.at(-1)!;
      // Only an account that is not active needs the invites after the first page.
      const kept = person.active ? [] : invitesTo(person.email, await this.everyPage((after) => (after === null ? Promise.resolve(invites) : this.invitesPage(after))));
      const invited = neverJoined(kept);
      return { ...person, invited, inviteOpen: invited && this.stillOpen(kept).length > 0, memberships: nodes.map(parseMembership) };
    } catch (error) {
      if (error instanceof LinearError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  async accountByEmail(email: string): Promise<LinearAccount | null> {
    const wanted = email.trim().toLowerCase();
    const data = await this.request<{ users?: { nodes?: unknown } }>(
      `query AccountByEmail($email: String!) {
         users(filter: { email: { eqIgnoreCase: $email } }, includeDisabled: true, first: 5) { nodes { id email } }
       }`,
      { email: wanted },
    );
    const nodes = data.users?.nodes;
    if (!Array.isArray(nodes)) throw unreadable('users');
    const ids = nodes.flatMap((node) => (str(asObject(node)?.email)?.toLowerCase() === wanted ? [str(asObject(node)?.id)] : []));
    if (ids.length === 0) return null;
    // Two accounts with one address name nobody.
    if (ids.length > 1) throw new LinearError('two accounts with one address', 'TWO_ACCOUNTS');
    if (ids[0] == null) throw unreadable('users');
    return this.account(ids[0]);
  }

  async workspacePeople(): Promise<WorkspacePeople> {
    let viewerId = '';
    const nodes = await this.everyPage(async (after) => {
      const data = await this.request<{ viewer?: unknown; users?: unknown }>(
        `query ActivePeople($after: String) {
           viewer { id }
           users(filter: { active: { eq: true } }, first: 100, after: $after) { nodes { id name email active app } pageInfo { hasNextPage endCursor } }
         }`,
        { after },
      );
      viewerId = str(asObject(data.viewer)?.id) ?? '';
      return data.users;
    });
    if (viewerId === '') throw unreadable('viewer');
    const active = nodes.flatMap((node): LinearUser[] => {
      const user = parseUser(node);
      if (user === null || asObject(node)?.active !== true) return [];
      // Counted as a person only when Linear says it is not an application.
      return [asObject(node)?.app === false ? user : { ...user, app: true }];
    });
    return { viewerId, active };
  }

  async openInvites(email: string): Promise<OpenInvite[]> {
    return this.stillOpen(invitesTo(email, await this.everyPage((after) => this.invitesPage(after)))).map(({ id, email: address }) => ({ id, email: address }));
  }

  private async invitesPage(after: string | null): Promise<unknown> {
    const data = await this.request<{ organizationInvites?: unknown }>(
      `query OpenInvitesOf($after: String) {
         organizationInvites(first: 100, after: $after) { nodes { id email acceptedAt expiresAt } pageInfo { hasNextPage endCursor } }
       }`,
      { after },
    );
    return data.organizationInvites;
  }

  private stillOpen(invites: readonly KeptInvite[]): KeptInvite[] {
    const now = this.now().getTime();
    return invites.filter(({ accepted, expiresAt }) => !accepted && (expiresAt === null || Date.parse(expiresAt) > now));
  }

  /** Every node of a paged list. A page that does not say whether more follow is an error, never the end of the list. */
  private async everyPage(page: (after: string | null) => Promise<unknown>): Promise<unknown[]> {
    const all: unknown[] = [];
    let after: string | null = null;
    for (;;) {
      const connection = asObject(await page(after));
      const info = asObject(connection?.pageInfo);
      if (!Array.isArray(connection?.nodes) || typeof info?.hasNextPage !== 'boolean') throw unreadable('list');
      all.push(...(connection.nodes as unknown[]));
      if (!info.hasNextPage) return all;
      after = str(info.endCursor);
      if (after === null) throw unreadable('list');
    }
  }

  removeTeamMembership(membershipId: string, authorize: Authorize): Promise<void> {
    // Without alsoLeaveParentTeams, so only the named team is left.
    return this.changeAccess('teamMembershipDelete', membershipId, authorize);
  }

  suspendAccount(userId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('userSuspend', userId, authorize);
  }

  reactivateAccount(userId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('userUnsuspend', userId, authorize);
  }

  cancelInvite(inviteId: string, authorize: Authorize): Promise<void> {
    return this.changeAccess('organizationInviteDelete', inviteId, authorize);
  }

  private async changeAccess(mutation: AccessMutation, id: string, authorize: Authorize): Promise<void> {
    const data = await this.mutate<unknown>(`mutation ChangeAccess($id: String!) { ${mutation}(id: $id) { success } }`, { id }, authorize);
    settle(mutation, asObject(asObject(data)?.[mutation])?.success);
  }

  async updateIssue(issueId: string, update: IssueUpdate, authorize?: Authorize): Promise<void> {
    const input: Record<string, unknown> = {};
    if (update.title !== undefined) input.title = update.title;
    if (update.description !== undefined) input.description = update.description;
    if (update.addedLabelIds !== undefined) input.addedLabelIds = update.addedLabelIds;
    if (update.removedLabelIds !== undefined) input.removedLabelIds = update.removedLabelIds;
    if (update.dueDate !== undefined) input.dueDate = update.dueDate;
    if (update.stateId !== undefined) input.stateId = update.stateId;
    if (update.assigneeId !== undefined) input.assigneeId = update.assigneeId;
    if (update.priority !== undefined) input.priority = update.priority;
    const data = await this.mutate<{ issueUpdate?: { success?: boolean } }>(
      `mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) {
         issueUpdate(id: $id, input: $input) { success }
       }`,
      { id: issueId, input },
      authorize,
    );
    settle('issueUpdate', data.issueUpdate?.success);
  }

  async addComment(issueId: string, body: string, authorize?: Authorize, id?: string): Promise<'added' | FoundAfter> {
    return this.orLanded(
      id,
      async () => {
        const data = await this.mutate<{ commentCreate?: { success?: boolean } }>(
          `mutation AddComment($input: CommentCreateInput!) {
             commentCreate(input: $input) { success }
           }`,
          { input: { ...(id === undefined ? {} : { id }), issueId, body } },
          authorize,
        );
        settle('commentCreate', data.commentCreate?.success);
        return 'added' as const;
      },
      async (sentId, found) => {
        const data = await this.request<{ comment?: unknown }>('query LandedComment($id: String!) { comment(id: $id) { id issue { id } } }', { id: sentId });
        if (data.comment === null) return null;
        const comment = asObject(data.comment);
        if (str(comment?.id) !== sentId || comment?.issue === undefined) throw new LinearError('unexpected comment answer', 'BAD_RESPONSE');
        // Under this id on another task: this comment is not there.
        return str(asObject(comment.issue)?.id) === issueId ? found : null;
      },
    );
  }

  /**
   * Runs a create sent under an id of the caller's. When it fails after a send, `landed` looks that id up once: found
   * means this attempt or an earlier one reached Linear (which refuses an id it holds already), so the call succeeds.
   * A completed lookup that finds nothing leaves a lost answer as it was and marks a refusal `notLanded`. A lookup that
   * fails tells nothing, so the first failure is thrown as one after which the create may have been written. Only when
   * Linear refused both for lack of access is it thrown as it was: this send wrote nothing, and since an earlier one
   * under the id may have landed, it is not `notLanded` either.
   */
  private async orLanded<T extends CreatedIssue | 'added' | FoundAfter>(id: string | undefined, create: () => Promise<T>, landed: (id: string, found: FoundAfter) => Promise<T | null>): Promise<T> {
    try {
      return await create();
    } catch (error) {
      if (id === undefined || !(error instanceof LinearError) || error.code === 'ACCESS_LAPSED' || error.code === 'RATE_LIMITED') throw error;
      let found: T | null;
      try {
        found = await landed(id, error.mayHaveWritten ? 'lost' : 'refused');
      } catch (lookupError) {
        if (accessRefused(error) && accessRefused(lookupError)) throw error;
        if (!(lookupError instanceof LinearError && lookupError.code === 'NOT_FOUND')) throw markWritten(error);
        found = null;
      }
      if (found !== null) return found;
      throw error.mayHaveWritten ? error : new LinearError(error.message, error.code, { notLanded: true });
    }
  }

  async createIssue(issue: NewIssue, authorize?: Authorize): Promise<CreatedIssue> {
    const input: Record<string, unknown> = { ...(issue.id === undefined ? {} : { id: issue.id }), teamId: issue.teamId, title: issue.title };
    if (issue.parentId !== undefined) input.parentId = issue.parentId;
    if (issue.description !== undefined) input.description = issue.description;
    if (issue.labelIds !== undefined) input.labelIds = issue.labelIds;
    if (issue.assigneeId !== undefined) input.assigneeId = issue.assigneeId;
    if (issue.dueDate !== undefined) input.dueDate = issue.dueDate;
    if (issue.priority !== undefined) input.priority = issue.priority;
    if (issue.stateId !== undefined) input.stateId = issue.stateId;
    return this.orLanded<CreatedIssue>(
      issue.id,
      async () => {
        const data = await this.mutate<{ issueCreate?: { success?: boolean; issue?: unknown } }>(
          `mutation CreateIssue($input: IssueCreateInput!) {
             issueCreate(input: $input) { success issue { id identifier url } }
           }`,
          { input },
          authorize,
        );
        settle('issueCreate', data.issueCreate?.success);
        const created = asObject(data.issueCreate?.issue);
        const id = str(created?.id);
        const identifier = str(created?.identifier);
        const url = str(created?.url);
        // Linear confirmed the create: the issue exists even when its reference came back unreadable.
        if (!id || !identifier || !url) throw new LinearError('issueCreate answered without the issue', 'BAD_RESPONSE', { mayHaveWritten: true });
        return { id, identifier, url };
      },
      async (sentId, found) => {
        const data = await this.request<{ issue?: unknown }>('query LandedIssue($id: String!) { issue(id: $id) { id identifier url trashed archivedAt } }', { id: sentId });
        const node = asObject(data.issue);
        // A deleted issue keeps its id in the trash, and counts as not there.
        if (data.issue === null || node?.trashed === true || str(node?.archivedAt)) return null;
        const identifier = str(node?.identifier);
        const url = str(node?.url);
        if (str(node?.id) !== sentId || !identifier || !url) throw new LinearError('unexpected issue answer', 'BAD_RESPONSE');
        return { id: sentId, identifier, url, found };
      },
    );
  }

  async deleteIssue(issueId: string, authorize?: Authorize): Promise<void> {
    const data = await this.mutate<{ issueDelete?: { success?: boolean } }>('mutation DeleteIssue($id: String!) { issueDelete(id: $id) { success } }', { id: issueId }, authorize);
    settle('issueDelete', data.issueDelete?.success);
  }

  async restoreIssue(issueId: string, authorize?: Authorize): Promise<void> {
    const data = await this.mutate<{ issueUnarchive?: { success?: boolean } }>('mutation RestoreIssue($id: String!) { issueUnarchive(id: $id) { success } }', { id: issueId }, authorize);
    settle('issueUnarchive', data.issueUnarchive?.success);
  }

  async getIssueOrRemoved(issueId: string): Promise<LinearIssue | null> {
    let data: { issue?: unknown };
    try {
      data = await this.request<{ issue?: unknown }>(`query IssueOrRemoved($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description } }`, { id: issueId });
    } catch (error) {
      if (error instanceof LinearError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
    if (data.issue === null) return null;
    const issue = parseIssue(data.issue);
    if (issue === null) throw new LinearError('unexpected issue answer', 'BAD_RESPONSE');
    return issue;
  }

  /**
   * One issue mutation (issueCreate, issueUpdate, issueDelete, issueUnarchive, commentCreate) or one on a person's access. `authorize` is the last await before every send
   * attempt, the retry after a rate limit included; a false answer throws ACCESS_LAPSED with nothing sent. A failure after the send whose outcome is unknown carries `mayHaveWritten`.
   */
  private async mutate<T>(query: string, variables: Record<string, unknown>, authorize: Authorize | undefined): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
      const outcome = await this.send(query, variables);
      if (outcome.kind === 'ok') return outcome.data as T;
      if (outcome.kind === 'rate_limited') {
        await this.waitOutRateLimit(attempt, outcome.waitSeconds);
        continue;
      }
      throw outcomeUnknown(outcome.error.code) ? markWritten(outcome.error) : outcome.error;
    }
  }

  /**
   * One GraphQL call. A rate-limited answer (HTTP 429, or a GraphQL error
   * coded RATELIMITED) is waited out once and repeated; a second refusal is
   * thrown for the caller to handle. Mutations never go through here: grants
   * are sent by `grant`, issue mutations and those on a person's access by `mutate`.
   */
  private async request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await this.send(query, variables);
      if (outcome.kind === 'ok') return outcome.data as T;
      if (outcome.kind === 'rate_limited') {
        await this.waitOutRateLimit(attempt, outcome.waitSeconds);
        continue;
      }
      throw outcome.error;
    }
  }

  /**
   * Sends one grant mutation, the only path that sends teamMembershipCreate, projectUpdate or organizationInviteCreate.
   *
   * Every attempt, a retry after a rate limit included, runs in this order: the exec check, the read that builds the
   * variables (when `variables` is a function), the exec check again, then the send. The second check is the only
   * await between the read and the send, so no mutation goes out unless a check completed after every other await of
   * that attempt. When the read answers 'already' nothing is sent, but only after the second check: a lapse wins over
   * a user who is in place already. A false check throws ACCESS_LAPSED with nothing sent.
   *
   * Errors thrown after the send carry `mayHaveWritten` when Linear may have applied the mutation (the answer was lost,
   * cut, an HTTP 5xx, or carried no explicit `success`). An explicit `success: false` or a GraphQL error is a refusal
   * and is not marked, nor is a second rate limit, a lapse or a failed read.
   */
  private async grant(mutation: GrantMutation, query: string, variables: Record<string, unknown> | (() => Promise<GrantVariables>), authorize: Authorize | undefined): Promise<'sent' | 'already'> {
    const check = async (): Promise<void> => {
      if (authorize !== undefined && !(await authorize())) throw new LinearError('the asker is no longer an exec', 'ACCESS_LAPSED');
    };
    for (let attempt = 0; ; attempt += 1) {
      await check();
      let prepared: GrantVariables;
      if (typeof variables === 'function') {
        prepared = await variables();
        await check();
      } else {
        prepared = variables;
      }
      if (prepared === 'already') return 'already';
      const outcome = await this.send(query, prepared);
      if (outcome.kind === 'rate_limited') {
        await this.waitOutRateLimit(attempt, outcome.waitSeconds);
        continue;
      }
      if (outcome.kind === 'failed') throw outcomeUnknown(outcome.error.code) ? markWritten(outcome.error) : outcome.error;
      const success = asObject(asObject(outcome.data)?.[mutation])?.success;
      if (success === true) return 'sent';
      if (success === false) throw new LinearError(`${mutation} was not successful`, 'REJECTED');
      throw new LinearError(`${mutation} was not confirmed`, 'BAD_RESPONSE', { mayHaveWritten: true });
    }
  }

  /** Waits out the first rate limit of a call; a second one is thrown as RATE_LIMITED. */
  private async waitOutRateLimit(attempt: number, waitSeconds: number): Promise<void> {
    if (attempt >= 1) throw new LinearError('rate limited by Linear', 'RATE_LIMITED');
    logError(this.logger, new LinearError('rate limited', 'RATE_LIMITED'), 'linear_rate_limited');
    await this.sleep(waitSeconds * 1000);
  }

  private async send(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<
    | { kind: 'ok'; data: unknown }
    | { kind: 'rate_limited'; waitSeconds: number }
    | { kind: 'failed'; error: LinearError }
  > {
    const doFetch = this.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await doFetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: this.apiKey },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'failed', error: new LinearError('Linear could not be reached', 'NETWORK') };
    }
    if (response.status === 429) return { kind: 'rate_limited', waitSeconds: retryAfterSeconds(response) };

    // An HTTP 5xx is classified before the body is read: whatever it says, the write may have landed.
    if (response.status >= 500) return { kind: 'failed', error: new LinearError(`Linear answered HTTP ${response.status}`, `HTTP_${response.status}`) };

    let body: GraphQlResponse | null = null;
    try {
      body = parseBody(await response.json());
    } catch {
      body = null;
    }
    const codes = (body?.errors ?? []).map((e) => (typeof e.extensions?.code === 'string' ? e.extensions.code : ''));
    if (codes.includes('RATELIMITED')) return { kind: 'rate_limited', waitSeconds: retryAfterSeconds(response) };
    const reason = codes.find((entry) => SHORT_CODE.test(entry));
    if (!response.ok) {
      const code = response.status === 401 || response.status === 403 ? 'UNAUTHORIZED' : `HTTP_${response.status}`;
      return { kind: 'failed', error: new LinearError(`Linear answered HTTP ${response.status}`, code, reason === undefined ? {} : { reason }) };
    }
    if (body?.errors && body.errors.length > 0) {
      // A missing id is answered with HTTP 200, data null and this error.
      const notFound = codes.includes('INPUT_ERROR') && /^entity not found/i.test(firstMessage(body));
      // A key without the rights for a call is answered with a permission error; one code lets callers tell it apart.
      const forbidden = codes.includes('FORBIDDEN') || /forbidden|not authori[sz]ed|insufficient permission|admin(istrator)? (access|rights|role|privileges)|requires admin/i.test(firstMessage(body));
      return {
        kind: 'failed',
        error: new LinearError('Linear returned GraphQL errors', notFound ? 'NOT_FOUND' : forbidden ? 'FORBIDDEN' : (codes[0] || 'GRAPHQL'), {
          ...(reason === undefined ? {} : { reason }),
        }),
      };
    }
    if (!body || body.data === undefined || body.data === null) {
      return { kind: 'failed', error: new LinearError('Linear sent no data', 'BAD_RESPONSE') };
    }
    return { kind: 'ok', data: body.data };
  }
}

/** A GraphQL error code that may be logged: one short word. */
const SHORT_CODE = /^[A-Za-z0-9_]{1,40}$/;

/** Settles an issue mutation answer: explicit true passes, explicit false is a refusal, anything else may have written. */
function settle(mutation: string, success: unknown): void {
  if (success === true) return;
  if (success === false) throw new LinearError(`${mutation} was not successful`, 'REJECTED');
  throw new LinearError(`${mutation} was not confirmed`, 'BAD_RESPONSE', { mayHaveWritten: true });
}

/** The response body in the shape the client reads, or null when it has another shape: a malformed answer is BAD_RESPONSE, never a thrown TypeError. */
function parseBody(value: unknown): GraphQlResponse | null {
  const body = asObject(value);
  if (body === null) return null;
  const errors = body.errors;
  if (errors !== undefined && (!Array.isArray(errors) || !errors.every(isErrorEntry))) return null;
  return {
    data: body.data,
    errors: (errors as Loose[] | undefined)?.map((entry) => ({ message: entry.message, extensions: asObject(entry.extensions) ?? undefined })),
  };
}

/** A GraphQL error as the spec defines it: an object with a string message. */
function isErrorEntry(value: unknown): boolean {
  const entry = asObject(value);
  return entry !== null && !Array.isArray(value) && typeof entry.message === 'string';
}

function firstMessage(body: GraphQlResponse): string {
  const message = body.errors?.[0]?.message;
  return typeof message === 'string' ? message : '';
}

function retryAfterSeconds(response: Response): number {
  const header = Number(response.headers.get('retry-after'));
  const seconds = Number.isFinite(header) && header > 0 ? header : DEFAULT_RETRY_AFTER_SECONDS;
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
}

type Loose = Record<string, unknown>;

function asObject(value: unknown): Loose | null {
  return value && typeof value === 'object' ? (value as Loose) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function parseUser(value: unknown): LinearUser | null {
  const node = asObject(value);
  const id = str(node?.id);
  const email = str(node?.email);
  if (!node || !id || !email) return null;
  return { id, name: str(node.name) ?? email, email };
}

function parseMember(value: unknown): LinearMember | null {
  const user = parseUser(value);
  return user ? { ...user, active: asObject(value)?.active !== false } : null;
}

function unreadable(what: string): LinearError {
  return new LinearError(`unexpected ${what} answer`, 'BAD_RESPONSE');
}

/** An invite as Linear keeps it, accepted and expired ones included. */
interface KeptInvite extends OpenInvite {
  accepted: boolean;
  expiresAt: string | null;
}

function invitesTo(email: string, invites: readonly unknown[]): KeptInvite[] {
  const wanted = email.trim().toLowerCase();
  return invites.flatMap((node) => {
    const invite = asObject(node);
    const address = str(invite?.email);
    if (address?.toLowerCase() !== wanted) return [];
    const id = str(invite?.id);
    if (id === null) throw unreadable('organizationInvites');
    return [{ id, email: address, accepted: str(invite?.acceptedAt) !== null, expiresAt: str(invite?.expiresAt) }];
  });
}

/** Whether an account that is not active was invited and never joined; one that accepted any invite was suspended since. */
const neverJoined = (invites: readonly KeptInvite[]): boolean => invites.length > 0 && !invites.some(({ accepted }) => accepted);

type PersonFields = Omit<LinearAccount, 'memberships' | 'invited' | 'inviteOpen'>;

/** The person fields of an account; one that is missing is an error, since rights are decided on them. */
function parsePerson(value: unknown): PersonFields {
  const user = parseUser(value);
  const node = asObject(value);
  if (user === null || typeof node?.active !== 'boolean' || typeof node.app !== 'boolean') throw unreadable('user');
  return { id: user.id, name: user.name, email: user.email, active: node.active, app: node.app };
}

function parseMembership(value: unknown): TeamMembership {
  const id = str(asObject(value)?.id);
  const team = parseTeam(asObject(value)?.team);
  if (id === null || team === null) throw unreadable('teamMemberships');
  return { id, team };
}

function parseDate(value: unknown): string | null {
  return typeof value === 'string' && isIsoDate(value.slice(0, 10)) ? value.slice(0, 10) : null;
}

function parseProject(value: unknown): LinearProject | null {
  const node = asObject(value);
  const id = str(node?.id);
  const name = str(node?.name);
  const url = str(node?.url);
  if (!node || !id || !name || !url) return null;
  const status = asObject(node.status);
  const teams = asObject(node.teams)?.nodes;
  const rawTeams: unknown[] = Array.isArray(teams) ? teams : [];
  const parsedTeams = rawTeams.flatMap((team) => {
    const parsed = parseTeam(team);
    return parsed ? [parsed] : [];
  });
  const progress = typeof node.progress === 'number' && Number.isFinite(node.progress) ? Math.round(Math.min(1, Math.max(0, node.progress)) * 100) : 0;
  return {
    id,
    name,
    status: str(status?.name) ?? 'Unknown',
    statusType: str(status?.type),
    leadName: str(asObject(node.lead)?.name),
    targetDate: parseDate(node.targetDate),
    progress,
    teams: parsedTeams,
    // Whether the list is cut short (more pages, or a team node discarded); a group never shows such a project.
    ...(asObject(asObject(node.teams)?.pageInfo)?.hasNextPage === false && parsedTeams.length === rawTeams.length ? {} : { teamsIncomplete: true as const }),
    url,
    description: null,
  };
}

function parseTeam(value: unknown): LinearTeam | null {
  const node = asObject(value);
  const id = str(node?.id);
  const key = str(node?.key);
  const name = str(node?.name);
  return node && id && key && name ? { id, key, name } : null;
}

function parseLabel(value: unknown): LinearLabel | null {
  const node = asObject(value);
  const id = str(node?.id);
  const name = str(node?.name);
  if (!node || !id || !name) return null;
  const parent = asObject(node.parent);
  const groupId = str(parent?.id);
  const groupName = str(parent?.name);
  // Only a group that says so takes one label; Linear itself refuses what it does not take.
  const single = parent?.groupType === 'singleSelect';
  const retired = str(asObject(node.retiredBy)?.id) !== null;
  return { id, name, ...(retired ? { retired: true as const } : {}), ...(groupId && groupName ? { group: { id: groupId, name: groupName, ...(single ? { single: true as const } : {}) } } : {}) };
}

function parseState(value: unknown): LinearState | null {
  const node = asObject(value);
  const id = str(node?.id);
  const name = str(node?.name);
  const type = str(node?.type);
  const position = typeof node?.position === 'number' ? node.position : 0;
  return node && id && name && type ? { id, name, type, position } : null;
}

function parseComment(value: unknown, viewerId: string | null): LinearComment | null {
  const node = asObject(value);
  const id = str(node?.id);
  const createdAt = str(node?.createdAt);
  if (!node || !id || !createdAt || typeof node.body !== 'string') return null;
  const user = asObject(node.user);
  const authorName = shownName(str(user?.name));
  const authorId = str(user?.id);
  return { id, body: node.body, createdAt, authorName, own: viewerId !== null && authorId === viewerId };
}

function parseIssue(value: unknown): LinearIssue | null {
  const node = asObject(value);
  if (!node) return null;
  const id = str(node.id);
  const identifier = str(node.identifier);
  const title = typeof node.title === 'string' ? node.title : null;
  const url = str(node.url);
  const team = parseTeam(node.team);
  const state = parseState(node.state);
  if (!id || !identifier || title === null || !url || !team || !state) return null;
  const rawDue = node.dueDate;
  const dueDate = typeof rawDue === 'string' && isIsoDate(rawDue.slice(0, 10)) ? rawDue.slice(0, 10) : null;
  const assignee = asObject(node.assignee);
  return {
    id,
    identifier,
    title,
    url,
    dueDate,
    updatedAt: str(node.updatedAt) ?? '',
    team,
    state,
    assigneeId: str(assignee?.id),
    assigneeName: str(assignee?.name),
    assigneeEmail: str(assignee?.email),
    parentId: str(asObject(node.parent)?.id),
    ...parseLabels(node.labels),
    description: typeof node.description === 'string' ? node.description : null,
    ...(typeof node.priority === 'number' && Number.isInteger(node.priority) && node.priority >= 0 && node.priority <= 4 ? { priority: node.priority } : {}),
    ...(node.trashed === true ? { trashed: true } : {}),
    ...(str(node.archivedAt) ? { archivedAt: str(node.archivedAt) } : {}),
    ...(str(node.canceledAt) ? { canceledAt: str(node.canceledAt) } : {}),
  };
}

/** One page of cards and the cursor of the next; a page that cannot be read whole is refused, since a board would miss a task without a word. */
function parseCards(value: unknown): { cards: BoardCard[]; next: string | null } {
  const page = asObject(value);
  const info = asObject(page?.pageInfo);
  const next = info?.hasNextPage === true ? str(info.endCursor) : null;
  if (!Array.isArray(page?.nodes) || typeof info?.hasNextPage !== 'boolean' || (info.hasNextPage && next === null)) throw unreadable('board');
  return { cards: page.nodes.map(parseCard), next };
}

function parseCard(value: unknown): BoardCard {
  const node = asObject(value);
  const id = str(node?.id);
  const identifier = str(node?.identifier);
  const stateId = str(asObject(node?.state)?.id);
  const assignee = parseUser(node?.assignee);
  if (node === null || id === null || identifier === null || stateId === null || (node.assignee != null && assignee === null)) throw unreadable('board');
  const nodesOf = (list: unknown): unknown[] => {
    const nodes = asObject(list)?.nodes;
    return Array.isArray(nodes) ? nodes : [];
  };
  const [comments, children] = [nodesOf(node.comments), nodesOf(node.children)];
  const parts = children
    .map((part) => str(asObject(asObject(part)?.state)?.type) ?? '')
    .filter((type) => !CALLED_OFF_STATE_TYPES.includes(type));
  return {
    id,
    identifier,
    title: str(node.title) ?? '',
    stateId,
    assignee,
    dueDate: parseDate(node.dueDate),
    priority: typeof node.priority === 'number' && Number.isInteger(node.priority) && node.priority >= 0 && node.priority <= 4 ? node.priority : 0,
    labels: nodesOf(node.labels).flatMap((label) => {
      const color = str(asObject(label)?.color);
      const parsed = parseLabel(label);
      return parsed === null ? [] : [{ id: parsed.id, name: parsed.name, ...(color === null ? {} : { color }) }];
    }),
    ...(comments.length < CARD_COMMENTS ? { comments: comments.length } : {}),
    ...(children.length < CARD_PARTS ? { parts: { done: parts.filter((type) => type === 'completed').length, total: parts.length } } : {}),
    updatedAt: str(node.updatedAt) ?? '',
    completedAt: str(node.completedAt),
  };
}

/** The names only when every label was read, because a missing one may decide who may see the issue. */
function parseLabels(value: unknown): { labels?: string[]; labelIds?: string[] } {
  const connection = asObject(value);
  const nodes = connection?.nodes;
  if (!Array.isArray(nodes)) return {};
  const parsed = nodes.flatMap((node) => {
    const label = parseLabel(node);
    return label ? [label] : [];
  });
  const complete = asObject(connection?.pageInfo)?.hasNextPage !== true;
  return { ...(complete ? { labels: parsed.map((label) => label.name) } : {}), labelIds: parsed.map((label) => label.id) };
}
