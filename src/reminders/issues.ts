import { emailId } from '../linear/workspaces';
import { CLOSED_STATE_TYPES, type LinearClient, type LinearIssue } from '../linear/types';
import type { People, Person } from '../people';
import { oneLine, truncate } from './html';
import type { IssueSnapshot } from './types';

/** Workflow state types that count as open work on a board. */
export const OPEN_STATE_TYPES: readonly string[] = ['unstarted', 'started'];

/** Most issues read for one person, and for the whole board query. */
export const PERSON_ISSUE_LIMIT = 1000;
export const BOARD_ISSUE_LIMIT = 3000;

/** An issue deleted or archived in Linear: it keeps its old state and assignee, but its work is over. */
export function isRemoved(issue: Pick<LinearIssue, 'trashed' | 'archivedAt'>): boolean {
  return issue.trashed === true || (issue.archivedAt !== undefined && issue.archivedAt !== null);
}

/**
 * Whether the work on an issue is still open: not deleted or archived, not
 * completed, not canceled and not in the configured "done" state (by name,
 * ignoring case).
 */
export function isOpen(issue: LinearIssue, doneStateName: string): boolean {
  if (isRemoved(issue)) return false;
  if (CLOSED_STATE_TYPES.includes(issue.state.type)) return false;
  return !isDoneState(issue, doneStateName);
}

/** Whether the issue is in the state named like DONE_STATE_NAME (the review state), ignoring case. */
export function isDoneState(issue: Pick<LinearIssue, 'state'>, doneStateName: string): boolean {
  return issue.state.name.trim().toLowerCase() === doneStateName.trim().toLowerCase();
}

/** Whether an issue is assigned to the person with this Linear email, in whichever workspace it lives. */
export function isAssignedTo(issue: Pick<LinearIssue, 'assigneeEmail'>, email: string): boolean {
  return issue.assigneeEmail !== null && issue.assigneeEmail.toLowerCase() === email.toLowerCase();
}

/** Whether a later read of an issue still has the assignee of the earlier one. */
export function hasSameAssignee(later: Pick<LinearIssue, 'assigneeEmail'>, earlier: Pick<LinearIssue, 'assigneeEmail'>): boolean {
  return earlier.assigneeEmail !== null && isAssignedTo(later, earlier.assigneeEmail);
}

/**
 * The issues assigned to a person whose state is not completed or canceled:
 * the union over every Linear workspace, matched by the person's email. A
 * failure of any workspace fails the read, so a partial answer is never
 * taken for a complete one.
 */
export async function listAssigned(linear: LinearClient, email: string): Promise<LinearIssue[]> {
  const issues = await linear.listIssues({ assigneeId: emailId(email), openOnly: true, limit: PERSON_ISSUE_LIMIT });
  return issues.filter((issue) => isAssignedTo(issue, email));
}

/** Every issue of every workspace whose state type is unstarted or started, assigned or not, for the boards. */
export function listBoardIssues(linear: LinearClient): Promise<LinearIssue[]> {
  return linear.listIssues({ openOnly: true, stateTypes: OPEN_STATE_TYPES, limit: BOARD_ISSUE_LIMIT });
}

const firstWord = (name: string): string => name.trim().split(/\s+/)[0] ?? '';

/** The first name of a person of the people file. */
export function firstName(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] || 'the assignee';
}

/**
 * How an assignee is named on a board: the first word of the name in
 * people.json, else of the Linear name unless that is an email address, else
 * the part of the email before any digit or dot, capitalised. Never an email.
 */
export function assigneeLabel(
  issue: Pick<LinearIssue, 'assigneeName' | 'assigneeEmail'>,
  people: Pick<People, 'byEmail'>,
): string {
  const entry: Person | undefined = issue.assigneeEmail ? people.byEmail(issue.assigneeEmail) : undefined;
  const fromEntry = entry ? firstWord(entry.name) : '';
  if (fromEntry) return fromEntry;
  const linearName = issue.assigneeName?.trim() ?? '';
  if (linearName && !linearName.includes('@')) return firstWord(linearName);
  const source = linearName.includes('@') ? linearName : (issue.assigneeEmail ?? '');
  return addressName(source);
}

/** The name made of an address for somebody who has no other: the part before any digit or dot, capitalised. Never an email. */
export function addressName(address: string): string {
  const local = ((address.split('@')[0] ?? '').split(/[\d.]/)[0] ?? '').trim();
  return local ? local.charAt(0).toUpperCase() + local.slice(1).toLowerCase() : 'Someone';
}

/** Longest title and team name kept; the database columns are wider, and the message shortens the title further. */
const MAX_TITLE = 400;
const MAX_TEAM_NAME = 100;

export function snapshotOf(issue: LinearIssue): IssueSnapshot {
  return {
    issueId: issue.id,
    identifier: issue.identifier,
    title: truncate(oneLine(issue.title), MAX_TITLE),
    url: issue.url,
    teamName: truncate(oneLine(issue.team.name), MAX_TEAM_NAME),
  };
}

/** Open tasks in the order /tasks shows them: soonest deadline first, tasks without one last. */
export function orderTasks<T extends Pick<LinearIssue, 'dueDate' | 'identifier'>>(issues: readonly T[]): T[] {
  return [...issues].sort((a, b) => {
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    if (a.dueDate && !b.dueDate) return -1;
    if (!a.dueDate && b.dueDate) return 1;
    return a.identifier.localeCompare(b.identifier, 'en', { numeric: true });
  });
}
