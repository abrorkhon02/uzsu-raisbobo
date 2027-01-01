import type { IsoDate } from '../clock';

/** Workflow state types in Linear that mean the work is over. */
export const CLOSED_STATE_TYPES: readonly string[] = ['completed', 'canceled'];
/** Those whose work was called off; Linear has a type of its own for duplicates. */
export const CALLED_OFF_STATE_TYPES: readonly string[] = ['canceled', 'duplicate'];

export interface LinearUser {
  id: string;
  name: string;
  email: string;
  /** An installed application, not a person. Only `teamMembers` tells. */
  app?: true;
}

export interface LinearState {
  id: string;
  name: string;
  /** Linear's state type: triage, backlog, unstarted, started, completed or canceled. */
  type: string;
  /** Order of the state on the team's board. */
  position: number;
}

export interface LinearTeam {
  id: string;
  /** The prefix of the team's identifiers, for example "OPS". */
  key: string;
  name: string;
}

/** The priority words the tools take, with Linear's numbers: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
export const PRIORITY_VALUES = { none: 0, urgent: 1, high: 2, medium: 3, low: 4 } as const;
export type PriorityChoice = keyof typeof PRIORITY_VALUES;

/** A priority number as a card shows it; null for a number Linear does not define. */
export function priorityLabel(priority: number): string | null {
  const labels = ['None', 'Urgent', 'High', 'Medium', 'Low'];
  return labels[priority] ?? null;
}

export interface LinearIssue {
  /** Linear's UUID of the issue. */
  id: string;
  /** The readable key, for example "OPS-12". */
  identifier: string;
  title: string;
  url: string;
  /** Null when the issue has no deadline. */
  dueDate: IsoDate | null;
  /** ISO instant of the last change to the issue. */
  updatedAt: string;
  team: LinearTeam;
  state: LinearState;
  /** Null when nobody is assigned. */
  assigneeId: string | null;
  /** The very account in its workspace, where `assigneeId` names the assignee by an address that may move to another one. */
  assigneeAccountId?: string;
  assigneeName: string | null;
  assigneeEmail: string | null;
  /** The id of the issue this one is a part of; null when it is a part of none. */
  parentId?: string | null;
  /** Names of all labels on the issue; absent when the source gave none or not all of them. */
  labels?: string[];
  /** Ids of the labels on the issue, for an update that adds or removes some. */
  labelIds?: string[];
  /** Markdown description; null when there is none. Only `getIssue` loads it. */
  description: string | null;
  /** Linear priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. Absent when the source did not say. */
  priority?: number;
  /** Linear keeps a deleted issue, with its old state and assignee, in the trash. Absent means false. */
  trashed?: boolean;
  /** When the issue was archived (a deleted issue is archived too). Absent or null means it was not. */
  archivedAt?: string | null;
  /** When the issue was canceled; absent or null means it is not. */
  canceledAt?: string | null;
}

/** One task as the board of its team shows it. */
export interface BoardCard {
  id: string;
  identifier: string;
  title: string;
  stateId: string;
  /** The account in its workspace; never matched by the name. */
  assignee: LinearUser | null;
  dueDate: IsoDate | null;
  priority: number;
  /** The first five. */
  labels: { id: string; name: string; color?: string }[];
  /** How many; absent when there are more than one request tells. */
  comments?: number;
  /** The issues directly below it, canceled ones left out; absent when there are more than one request tells. */
  parts?: { done: number; total: number };
  updatedAt: string;
  completedAt: string | null;
}

export interface BoardQuery {
  /** ISO instant: what was completed before it is not read. */
  doneSince: string;
  openLimit: number;
  /** At most 100. */
  doneLimit: number;
  /** Told the points of each request right before it is sent. */
  charge?: (points: number) => void;
}

/** The tasks of one team in its columns, those canceled or marked duplicate left out. */
export interface TeamBoard {
  team: LinearTeam;
  states: LinearState[];
  /** Most recently updated first. */
  open: BoardCard[];
  /** There are more open tasks than were read, `openLimit` at most. */
  cut: boolean;
  /** Those finished last, the newest first. */
  done: BoardCard[];
  /** The team has completed tasks that are not in `done`, older ones included. */
  moreDone: boolean;
  /** What the read cost of the points Linear gives an API key each hour. */
  points: number;
}

/** Filters of an issue list. Every field left out means "any". */
export interface IssueQuery {
  assigneeId?: string;
  /** Only issues without an assignee. */
  unassigned?: boolean;
  teamId?: string;
  /** Every word must appear in the title or the description, case ignored. */
  words?: readonly string[];
  /** Leave out completed and canceled issues. */
  openOnly: boolean;
  /** Only issues whose state type is one of these; replaces `openOnly` when set (for example the board query). */
  stateTypes?: readonly string[];
  /** Only issues with a due date on or before this date. */
  dueOnOrBefore?: IsoDate;
  /** Most issues returned; the client pages through Linear until it has these or there are no more. */
  limit: number;
}

/** Fields an issue update may change; a field left out stays as it is. */
export interface IssueUpdate {
  title?: string;
  /** The whole Markdown description; an empty string clears it. */
  description?: string;
  /** Labels to add; the issue's other labels stay as they are. */
  addedLabelIds?: string[];
  /** Labels to remove; the issue's other labels stay as they are. */
  removedLabelIds?: string[];
  /** Null clears the due date. */
  dueDate?: IsoDate | null;
  stateId?: string;
  /** Null removes the assignee. */
  assigneeId?: string | null;
  /** Linear priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority?: number;
}

export interface NewIssue {
  /** A UUID v4 of the caller's, made before the first attempt; a create repeated with it makes no second issue. */
  id?: string;
  teamId: string;
  title: string;
  /** The issue the new one is a part of. */
  parentId?: string;
  description?: string;
  labelIds?: string[];
  assigneeId?: string;
  dueDate?: IsoDate;
  /** The column of the new issue; left out, the team's default. */
  stateId?: string;
  /** Linear priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority?: number;
}

export interface LinearLabel {
  id: string;
  name: string;
  /** The label group it belongs to; `single` when an issue takes only one label of it. */
  group?: { id: string; name: string; single?: true };
  /** Linear takes it on no new issue. */
  retired?: true;
}

/** One comment on an issue. */
export interface LinearComment {
  id: string;
  body: string;
  /** ISO instant of the comment. */
  createdAt: string;
  /** The author's name; null when Linear gave none or one shaped like an e-mail address. */
  authorName: string | null;
  /** Written with the key of the viewer (Rais's own). */
  own: boolean;
}

/** A Linear user with the ids of the teams they are a member of. */
export interface UserTeams {
  user: LinearUser;
  teamIds: string[];
}

/** A team member with the active flag; an inactive (deactivated) user stays listed with it off. */
export interface LinearMember extends LinearUser {
  active: boolean;
}

/** An account's place in one team; `id` names the membership itself, which is what ends it. */
export interface TeamMembership {
  id: string;
  team: LinearTeam;
}

/** One account of one workspace, active, suspended or only invited, with all its team memberships. */
export interface LinearAccount {
  id: string;
  name: string;
  email: string;
  active: boolean;
  /** Not active, with an invite to its address that nobody accepted, expired or not. Linear lists such an account with its teams, like a suspended one, but can neither suspend it nor let it back in. */
  invited: boolean;
  /** That invite is still open. */
  inviteOpen: boolean;
  /** An installed application, not a person. */
  app: boolean;
  memberships: TeamMembership[];
}

/** The active accounts of one workspace; an application carries `app`. */
export interface WorkspacePeople {
  /** The account the key belongs to: Rais's own in this workspace. */
  viewerId: string;
  active: LinearUser[];
}

/** An invite nobody has accepted and that has not expired. */
export interface OpenInvite {
  id: string;
  email: string;
}

/** A Linear project as the read tools show it. Ids are the client's own; a composite client prefixes them. */
export interface LinearProject {
  id: string;
  name: string;
  /** The project status name, for example "In Progress". */
  status: string;
  /** The status type (backlog, planned, started, paused, completed, canceled) when Linear gave one. */
  statusType: string | null;
  leadName: string | null;
  /** YYYY-MM-DD; null when there is none. */
  targetDate: string | null;
  /** Share of the project done, 0 to 100. */
  progress: number;
  teams: LinearTeam[];
  /** True when the team list is a first page of a longer one, or its completeness is unknown. */
  teamsIncomplete?: true;
  url: string;
  /** Markdown description; only `getProject` loads it. */
  description: string | null;
  /** Names of the project's members; only `getProject` loads them. */
  members?: LinearMember[];
  milestones?: { name: string; targetDate: string | null }[];
}

export interface ProjectQuery {
  teamId?: string;
  /** Words of the name, case ignored. */
  query?: string;
  /** Part of the status name or the status type, case ignored. */
  state?: string;
  limit: number;
}

/** A saved custom view; its filter is never run. */
export interface LinearView {
  id: string;
  name: string;
  description: string | null;
  ownerName: string | null;
  shared: boolean;
  /** The team the view belongs to; null for a workspace-wide view. */
  teamId: string | null;
  url: string;
}

/**
 * The workspace roles an invite may give; guests see only what they are added to. 'admin' is the role of everybody in a
 * workspace on the Free plan, the only one Linear has there: elsewhere the client sends such an invite as a member's.
 */
export type InviteRole = 'member' | 'guest' | 'admin';

export interface WorkspaceInvite {
  email: string;
  role: InviteRole;
  /** A team of the target workspace the new user joins; in a composite client it also names the workspace. */
  teamId?: string;
  /** The workspace label, for a composite client when no team is given. */
  workspace?: string;
  /** Asked inside the address lock right before the mutation; false stops it with a LinearError of code ACCESS_LAPSED. */
  authorize?: Authorize;
}

/** Whether the asker may still write to Linear, asked right before a mutation is sent; it may throw to say why not. */
export type Authorize = () => Promise<boolean>;

/**
 * The outcome of adding a user to a project. `dropped` names members who were
 * on the project before the write and are missing from the read-back after
 * it: projectUpdate replaces the whole list, so another client's concurrent
 * write can remove or be removed by this one.
 */
export interface ProjectAddResult {
  outcome: 'added' | 'already';
  dropped: string[];
}

/** 'pending': an open invite for the address exists; 'existing': a user with the address exists. Neither sends a new invite. */
export type InviteOutcome = 'invited' | 'invited_as_member' | 'pending' | 'existing';

/**
 * Why a new issue or comment was looked up under its id and found there. `refused`: Linear refused the create, so an
 * earlier send had made it. `lost`: the answer to this send was lost, so this send or an earlier one made it.
 */
export type FoundAfter = 'refused' | 'lost';

export interface CreatedIssue {
  /** Linear's UUID of the issue, for a comment on it. */
  id: string;
  identifier: string;
  url: string;
  /** The create failed and the issue was found under its id; it may have changed since it was made. */
  found?: FoundAfter;
}

/** What stands below an issue over all levels. */
export interface SubIssues {
  /** How many, those in the trash or the archive left out. */
  count: number;
  /** The ids of those in the trash; what stands below one of them is not named apart. */
  trashed: string[];
}

/**
 * Everything the bot needs from Linear. The HTTP implementation lives in
 * ./http.ts; tests use a fake. Every method rejects with a LinearError when
 * the call fails.
 */
export interface LinearClient {
  /** The user behind the API key. */
  viewer(): Promise<LinearUser>;
  /** The active user with this email, or null when there is none. */
  findUserByEmail(email: string): Promise<LinearUser | null>;
  /**
   * The active user with this email in the workspace that owns `teamId`, or
   * null when that workspace has no such user. A composite client resolves
   * the team id to its workspace first; a single-workspace client is its own.
   */
  findUserInWorkspace(email: string, teamId: string): Promise<LinearUser | null>;
  /** One issue by UUID or identifier ("OPS-12"), with its description; null when it does not exist. */
  getIssue(idOrIdentifier: string): Promise<LinearIssue | null>;
  /** The newest `limit` comments of an issue, returned oldest first. */
  listComments(issueId: string, limit: number): Promise<LinearComment[]>;
  /** The whole board of one team, in one request for the first 50 open tasks and one more for every 100 after them; a board that cannot be read whole rejects, and an unknown team is NOT_FOUND. */
  teamBoard(teamId: string, query: BoardQuery): Promise<TeamBoard>;
  /** Issues matching the query, without descriptions, in Linear's order (most recently updated first). */
  listIssues(query: IssueQuery): Promise<LinearIssue[]>;
  listTeams(): Promise<LinearTeam[]>;
  /** Every active user, across all workspaces; a user in several workspaces appears once, by lowercased email. */
  listUsers(): Promise<LinearUser[]>;
  /** The configured workspace labels; only a composite client has them. */
  workspaceLabels?(): readonly string[];
  /** The workflow states of one team. */
  listTeamStates(teamId: string): Promise<LinearState[]>;
  /** The id of the state the team gives a new issue; null when Linear names none. */
  teamDefaultStateId(teamId: string): Promise<string | null>;
  /** The labels an issue of this team may carry: the team's own and the workspace's. */
  listTeamLabels(teamId: string): Promise<LinearLabel[]>;
  /**
   * The active user with this id and the ids of the teams they are a member
   * of; null when there is no such active user. A composite client adds the
   * teams of the same email in every other workspace.
   */
  userTeams(userId: string): Promise<UserTeams | null>;
  /** The active members of one team. */
  teamMembers(teamId: string): Promise<LinearUser[]>;
  /** Every member of one team with the active flag. */
  teamMembersWithState(teamId: string): Promise<LinearMember[]>;
  /** Projects, newest update first, at most `limit`. */
  listProjects(query: ProjectQuery): Promise<LinearProject[]>;
  /** One project with its members, milestones and description; null when there is none. */
  getProject(projectId: string): Promise<LinearProject | null>;
  /** Saved custom views the key can see, of one team or of all, at most `limit`. */
  listViews(query: { teamId?: string; limit: number }): Promise<LinearView[]>;
  /**
   * Adds an existing user to a team; 'already' and no change when they are a member. Every attempt (a retry after a
   * rate limit included) asks `authorize`, reads the team's members, asks `authorize` again and only then sends the
   * mutation or answers 'already'; a false answer stops it with a LinearError of code ACCESS_LAPSED, nothing sent.
   */
  addTeamMember(teamId: string, userId: string, authorize?: Authorize): Promise<'added' | 'already'>;
  /**
   * Adds an existing user to a project's members, keeping the others; 'already' when they are one. Every attempt asks
   * `authorize`, reads the member list, asks `authorize` again and then sends that list plus the user, as for
   * addTeamMember. Succeeds only when a read-back after the write shows the user as a member.
   */
  addProjectMember(projectId: string, userId: string, authorize?: Authorize): Promise<ProjectAddResult>;
  /**
   * Invites an email address to the workspace, into a team when one is given. Answers 'invited_as_member' when an admin
   * was asked for and the workspace has left the Free plan.
   * No invite is sent when the address already has a pending invite or a user.
   */
  inviteToWorkspace(invite: WorkspaceInvite): Promise<InviteOutcome>;
  /** Whether the workspace of this team or label is on the Free plan, where everybody joins as an admin. Fails when Linear does not say. */
  onFreePlan(target: Pick<WorkspaceInvite, 'teamId' | 'workspace'>): Promise<boolean>;
  /**
   * One account by id, active or suspended, read fresh; null when there is none. An answer that leaves a field or a team
   * out is an error, never a shorter list: who may act on the person hangs on it. Ids are `<LABEL>:<id>` in a composite.
   */
  account(userId: string): Promise<LinearAccount | null>;
  /** The account with this address in one workspace, as `account` reads it. The workspace label is for a composite client. Two accounts with it are the error TWO_ACCOUNTS. */
  accountByEmail(email: string, workspace?: string): Promise<LinearAccount | null>;
  /** The active accounts of one workspace and Rais's own id there, read fresh. */
  workspacePeople(workspace?: string): Promise<WorkspacePeople>;
  /** Every open invite for this address in one workspace, read fresh. */
  openInvites(email: string, workspace?: string): Promise<OpenInvite[]>;
  /**
   * The mutations on a person's access. `authorize` is asked right before every send, as for an issue mutation. A lost
   * answer is marked `mayHaveWritten` and the send is never repeated; an id Linear does not know is NOT_FOUND.
   */
  removeTeamMembership(membershipId: string, authorize: Authorize): Promise<void>;
  suspendAccount(userId: string, authorize: Authorize): Promise<void>;
  reactivateAccount(userId: string, authorize: Authorize): Promise<void>;
  cancelInvite(inviteId: string, authorize: Authorize): Promise<void>;
  /** Issue mutations: `authorize` is asked right before every send attempt; false, or an error it throws, stops the send. */
  updateIssue(issueId: string, update: IssueUpdate, authorize?: Authorize): Promise<void>;
  /**
   * With `id` (a UUID v4 made before the first attempt) a failed send is followed by one lookup of that id: when Linear
   * holds the comment the call answers why it was looked up (FoundAfter), so a repeat after a lost answer adds nothing
   * twice. When that lookup itself fails, the outcome is unknown (`mayHaveWritten`), unless both the send and the lookup
   * were refused for lack of access: then this send wrote nothing. The same for `issue.id`, answered with `found`.
   */
  addComment(issueId: string, body: string, authorize?: Authorize, id?: string): Promise<'added' | FoundAfter>;
  createIssue(issue: NewIssue, authorize?: Authorize): Promise<CreatedIssue>;
  /**
   * Moves an issue and its sub-issues of every level to Linear's trash, where they stay for 30 days. Never deletes for
   * good. Succeeds again for an issue that is in the trash already.
   */
  deleteIssue(issueId: string, authorize?: Authorize): Promise<void>;
  /**
   * Brings a deleted issue back out of the trash with every sub-issue below it, one that was in the trash before it
   * included; succeeds again when repeated.
   */
  restoreIssue(issueId: string, authorize?: Authorize): Promise<void>;
  /** One issue by UUID as `getIssue` gives it, one in the trash or the archive included (`trashed`, `archivedAt`); null when Linear holds none. */
  getIssueOrRemoved(issueId: string): Promise<LinearIssue | null>;
  /** The issues directly below this one, those in the trash or the archive included. */
  listParts(issueId: string): Promise<LinearIssue[]>;
  /** The parts of all these main issues as `listParts` gives them, in one read of each workspace; each names its `parentId`. */
  listPartsOf(issueIds: readonly string[]): Promise<LinearIssue[]>;
  /** The issues with these ids, deleted and archived ones included, read at once; one Linear does not have is left out. */
  listIssuesOrRemoved(issueIds: readonly string[]): Promise<LinearIssue[]>;
}

/**
 * A failed Linear call. The message never carries the API key. `mayHaveWritten` is set only where a mutation (a grant:
 * teamMembershipCreate, projectUpdate, organizationInviteCreate; or an issue mutation: issueCreate, issueUpdate,
 * issueDelete, issueUnarchive, commentCreate; or a mutation on a person's access) was sent and its outcome is unknown or it was applied:
 * Linear unreachable, an HTTP 5xx, an unreadable answer, an answer without an explicit `success`, or a failure after a
 * confirmed write. An explicit `success: false`, a GraphQL error, a lapsed exec check and any read before the send
 * leave it false. `notLanded` is set where a create sent under an id of the caller's was refused and a completed lookup
 * found nothing under that id: Linear will not take this id, so a repeat needs a new one.
 */
export class LinearError extends Error {
  override readonly name = 'LinearError';
  readonly mayHaveWritten: boolean;
  readonly notLanded: boolean;
  /** The GraphQL `extensions.code` of an answer that was not OK, when it is a short word; never the message. */
  readonly reason: string | undefined;
  constructor(
    message: string,
    readonly code: string,
    options: { mayHaveWritten?: boolean; notLanded?: boolean; reason?: string } = {},
  ) {
    super(message);
    this.reason = options.reason;
    this.mayHaveWritten = options.mayHaveWritten === true;
    this.notLanded = options.notLanded === true;
  }
}

/** Whether Linear itself said no to a change, for whatever reason, rather than failing to answer. */
export function refusedByLinear(error: unknown): error is LinearError {
  return error instanceof LinearError && !error.mayHaveWritten && !NO_ANSWER.test(error.code);
}
/** The codes of a missing or unreadable answer, of a wait, and of this program's own checks, which are in small letters. */
const NO_ANSWER = /^(NETWORK|HTTP_5\d\d|BAD_RESPONSE|TWO_ACCOUNTS|RATE_LIMITED|INTERNAL_SERVER_ERROR|ACCESS_LAPSED|[a-z_]+)$/;
