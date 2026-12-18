import type { Clock } from '../clock';
import { MAX_LABEL_NAME_CHARS, MAX_TITLE_CHARS } from '../tools/definitions';
import { cardStatus, linearStatus, updateIssuesStatus } from '../copy';
import { KeyedLock } from '../keyedLock';
import { OFFICER_CHANGE_KINDS, OFFICER_DAILY_CHANGES, officerChangesToday, recordUnloggedOfficerSuccess, type OfficerScopes } from '../linear/officerScope';
import { priorityLabel, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import { formatDayMonth } from '../reminders/dates';
import { safeUrl } from '../reminders/html';
import type { ActionOutcome, PendingAction, Store } from '../store/types';
import { escapeHtml, singleLine, truncate } from '../text';
import { parsePayload, type ActionPayload, type CardNote, type CardState, type CreatedIssue, type ExecutionResult, type IssuesItemResult, type LinearNote, type UpdateIssueItemPayload } from '../tools/actions';

/** An existing issue's title only identifies it on a card, so it may be shortened. */
export const MAX_TITLE_ON_CARD = 120;
export const MAX_NAME_ON_CARD = 80;

/** How many Open buttons a resolved update_issues card may show. */
export const MAX_RESULT_LINKS = 5;

/** Who may run a card: an exec, or an officer for a Linear change only. */
export type AskerRole = 'exec' | 'officer' | 'member';

/** An officer's Linear card the press refuses before any change, with the reason its card shows. */
export class LinearRejection extends Error {
  constructor(readonly note: LinearNote) {
    super(`linear card rejected: ${note}`);
  }
}

/** A name or title from Linear or the config, as one card row may show it. */
export function shown(text: string, max: number = MAX_NAME_ON_CARD): string {
  return truncate(singleLine(text), max);
}

/** A date as "18 Dec", with the year ("18 Dec 2027") when it is not `today`'s year; the text itself when it is not a calendar date. */
export function dayLabel(date: string, today?: string): string {
  try {
    const label = formatDayMonth(date);
    return today !== undefined && date.slice(0, 4) !== today.slice(0, 4) ? `${label} ${date.slice(0, 4)}` : label;
  } catch {
    return singleLine(date);
  }
}

/** The change fields of one issue update as the card and its result show them. */
export interface IssueChangeFields {
  newTitle?: string | undefined;
  addedLabelNames?: string[] | undefined;
  removedLabelNames?: string[] | undefined;
  stateName?: string | undefined;
  dueDate?: string | null | undefined;
  assigneeId?: string | null | undefined;
  assigneeName?: string | null | undefined;
  priority?: number | undefined;
  priorityBefore?: number | undefined;
}

/** The past-tense lines of one issue's changes when they were applied. */
export function issueDoneLines(item: IssueChangeFields & { identifier: string; stateId?: string | undefined }, today: string | undefined): string[] {
  const id = escapeHtml(item.identifier);
  const when = (date: string | null): string => (date === null ? 'removed' : `moved to ${escapeHtml(dayLabel(date, today))}`);
  const lines: string[] = [];
  if (item.newTitle !== undefined) lines.push(`${id} renamed to ${escapeHtml(shown(item.newTitle, MAX_TITLE_CHARS))}.`);
  if (item.addedLabelNames && item.addedLabelNames.length > 0) lines.push(`${id} labelled ${item.addedLabelNames.map((name) => escapeHtml(shown(name, MAX_LABEL_NAME_CHARS))).join(', ')}.`);
  if (item.removedLabelNames && item.removedLabelNames.length > 0) lines.push(`Removed ${item.removedLabelNames.map((name) => escapeHtml(shown(name, MAX_LABEL_NAME_CHARS))).join(', ')} from ${id}.`);
  if (item.stateId !== undefined) lines.push(`${id} moved to ${escapeHtml(shown(item.stateName ?? ''))}.`);
  if (item.dueDate !== undefined) lines.push(item.dueDate === null ? `Due date of ${id} removed.` : `Due date of ${id} ${when(item.dueDate)}.`);
  if (item.assigneeId !== undefined) {
    lines.push(item.assigneeId === null ? `Assignee removed from ${id}.` : `${id} assigned to ${escapeHtml(shown(item.assigneeName ?? 'someone'))}.`);
  }
  if (item.priority !== undefined) lines.push(`Priority of ${id} set to ${escapeHtml(priorityLabel(item.priority) ?? String(item.priority))}.`);
  return lines;
}

/** Ends a short result with a period unless it already ends with punctuation. */
export function sentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

function isLinearRejection(note: CardNote | undefined): note is LinearNote {
  return note !== undefined && Object.prototype.hasOwnProperty.call(linearStatus.rejected, note);
}

/**
 * One line per issue of a resolved update_issues card: its done line, or its
 * failure reason with the identifier. A stopped run keeps the lines of the
 * items already handled and names the unrun ones in the interrupted line.
 */
export function updateIssuesResultText(
  payload: Extract<ActionPayload, { kind: 'update_issues' }>,
  state: CardState,
  today: string | undefined,
  note: CardNote | undefined,
  results: readonly IssuesItemResult[] | undefined,
): string {
  const doneLine = (item: UpdateIssueItemPayload): string => {
    const lines = issueDoneLines(item, today);
    return lines.length === 0 ? sentence(`Updated ${escapeHtml(shown(item.identifier, 32))}`) : lines.join(' ');
  };
  const failedLine = (item: UpdateIssueItemPayload, reason: LinearNote | undefined): string =>
    `${escapeHtml(shown(item.identifier, 32))}: ${reason === undefined ? cardStatus.failed : linearStatus.rejected[reason]}`;
  const interruptedLine = (items: readonly UpdateIssueItemPayload[]): string => {
    const identifiers = items.map((item) => {
      const identifier = escapeHtml(shown(item.identifier, 32));
      const url = item.url === undefined ? null : safeUrl(item.url);
      return url === null ? identifier : `<a href="${escapeHtml(url)}">${identifier}</a>`;
    });
    return `${updateIssuesStatus.interrupted} ${identifiers.join(', ')}`;
  };
  const notChangedLine = (items: readonly UpdateIssueItemPayload[]): string =>
    `${updateIssuesStatus.notChanged} ${items.map((item) => escapeHtml(shown(item.identifier, 32))).join(', ')}`;
  if (state === 'interrupted') {
    if (results === undefined) return interruptedLine(payload.items);
    const lines: string[] = [];
    const remaining: UpdateIssueItemPayload[] = [];
    for (const [index, item] of payload.items.entries()) {
      const result = results[index];
      if (result?.state === 'done') lines.push(doneLine(item));
      else if (result?.state === 'failed') lines.push(failedLine(item, result.note));
      else remaining.push(item);
    }
    if (remaining.length > 0) lines.push(notChangedLine(remaining));
    return lines.join('\n');
  }
  if (results !== undefined && (state === 'done' || state === 'failed')) {
    return payload.items
      .map((item, index) => {
        const result = results[index];
        if (result?.state === 'done') return doneLine(item);
        return failedLine(item, result?.state === 'failed' ? result.note : undefined);
      })
      .join('\n');
  }
  if (state === 'cancelled') return cardStatus.cancelled;
  if (state === 'done') return payload.items.map(doneLine).join('\n');
  const status = state === 'failed' && isLinearRejection(note) ? linearStatus.rejected[note] : cardStatus[state];
  return status === null ? '' : payload.items.map((item) => `${escapeHtml(shown(item.identifier, 32))}: ${status}`).join('\n');
}

/** The Open buttons of a resolved update_issues card, one per named issue, at most MAX_RESULT_LINKS in all. */
export function updateIssuesResultLinks(
  payload: Extract<ActionPayload, { kind: 'update_issues' }>,
  state: CardState,
  results?: readonly IssuesItemResult[],
): { label: string; url: string }[] {
  if (state === 'interrupted' && results === undefined) {
    return payload.items
      .flatMap((item) => {
        const url = item.url === undefined ? null : safeUrl(item.url);
        return url === null ? [] : [{ label: `Open ${shown(item.identifier, 32)}`, url }];
      })
      .slice(0, MAX_RESULT_LINKS);
  }
  if (results === undefined) return [];
  return payload.items
    .flatMap((item, index) => {
      if (results[index]?.state !== 'done') return [];
      const url = item.url === undefined ? null : safeUrl(item.url);
      return url === null ? [] : [{ label: `Open ${shown(item.identifier, 32)}`, url }];
    })
    .slice(0, MAX_RESULT_LINKS);
}

/** The officer check an update_issues item needs at the press: Linear, the store, the clock and the logger. */
export interface OfficerCheckDeps {
  officers?: OfficerScopes | undefined;
  linear: LinearClient;
  store: Store;
  clock: Clock;
  logger: Logger;
}

/**
 * An officer's Linear change, checked again right before the change against
 * Linear as it is now, past every cache: the officer is still linked, under
 * the daily cap, a member of the issue's current team (or the new issue's
 * team), and a new assignee is a member of that team. Any refusal, or a
 * check that cannot be made, throws LinearRejection.
 */
export async function checkOfficer(deps: OfficerCheckDeps, row: PendingAction, payload: ActionPayload): Promise<void> {
  const { officers, linear, store, clock, logger } = deps;
  try {
    if (officers === undefined || !OFFICER_CHANGE_KINDS.includes(payload.kind)) throw new LinearRejection('team');
    const scope = await officers.forTelegram(row.telegramUserId, { fresh: true });
    if (scope === null) throw new LinearRejection('unlinked');
    if ((await officerChangesToday(store, clock, row.telegramUserId, { excludeId: row.id, countRunning: false })) >= OFFICER_DAILY_CHANGES) throw new LinearRejection('limit');
    let teamId: string;
    let assigneeId: string | null | undefined;
    if (payload.kind === 'create_issue') {
      teamId = payload.teamId;
      assigneeId = payload.assigneeId;
    } else if ('issueId' in payload) {
      const issue = await linear.getIssue(payload.issueId);
      if (issue === null) throw new LinearRejection('team');
      teamId = issue.team.id;
      assigneeId = payload.kind === 'assign' || payload.kind === 'update_issue' ? payload.assigneeId : undefined;
    } else {
      throw new LinearRejection('team');
    }
    if (!scope.teamIds.has(teamId)) throw new LinearRejection('team');
    if (typeof assigneeId === 'string' && !(await linear.teamMembers(teamId)).some((member) => member.id === assigneeId)) {
      throw new LinearRejection('assignee');
    }
  } catch (error) {
    if (error instanceof LinearRejection) {
      logger.info({ event: 'officer_action_refused', kind: payload.kind, note: error.note }, 'officer action refused');
      throw error;
    }
    logError(logger, error, 'officer_check_failed');
    throw new LinearRejection('unchecked');
  }
}

/** The dependencies of one update_issues card run. */
export interface UpdateIssuesDeps extends OfficerCheckDeps {
  dispatched: Set<string>;
  /** The same fresh authorization the start of a run used, asked again before every item. */
  authorize: () => Promise<AskerRole | null>;
  execute: (linear: LinearClient, payload: ActionPayload) => Promise<ExecutionResult>;
  editCard: (
    row: PendingAction,
    payload: ActionPayload,
    state: CardState,
    created?: CreatedIssue,
    note?: CardNote,
    results?: readonly IssuesItemResult[],
  ) => Promise<void>;
}

/** One officer's cards run one at a time in this process, so two presses never count against the daily cap together. */
const officerLocks = new KeyedLock();

/** Runs one card's work under the per-user officer lock. */
export function withOfficerLock<T>(telegramUserId: number, work: () => Promise<T>): Promise<T> {
  return officerLocks.run(`officer:${telegramUserId}`, work);
}

/** The store, clock and logger a silent cancel needs. */
export interface CancelDeps {
  store: Store;
  clock: Clock;
  logger: Logger;
}

/** Ends a card silently as cancelled with no Linear write and no card edit: state, cleared payload and one audit row. */
export async function dropCancelled(deps: CancelDeps, row: PendingAction, identifier: string | null): Promise<void> {
  try {
    await deps.store.finishPending(row.id, 'cancelled', deps.clock());
  } catch (error) {
    logError(deps.logger, error, 'pending_finish_failed');
  }
  try {
    await deps.store.clearPayload(row.id);
  } catch (error) {
    logError(deps.logger, error, 'payload_clear_failed');
  }
  try {
    await deps.store.logAction({ at: deps.clock(), telegramUserId: row.telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome: 'cancelled' });
  } catch (error) {
    logError(deps.logger, error, 'action_log_failed');
  }
  deps.logger.info({ event: 'action_dropped_access_lost', kind: row.kind }, 'action dropped, access lost');
}

/** One issue's audit row; false when the store refused it. */
export async function logIssue(
  deps: Pick<UpdateIssuesDeps, 'store' | 'clock' | 'logger'>,
  row: PendingAction,
  identifier: string,
  outcome: ActionOutcome,
): Promise<boolean> {
  try {
    await deps.store.logAction({
      at: deps.clock(),
      telegramUserId: row.telegramUserId,
      kind: row.kind,
      linearIdentifier: identifier,
      outcome,
    });
    return true;
  } catch (error) {
    logError(deps.logger, error, 'action_log_failed');
    return false;
  }
}

type IssuesOutcome = 'done' | 'failed' | 'interrupted' | 'cancelled' | 'dropped';

/** The stored row while it is still running with a payload; false otherwise or when it cannot be read. */
async function stillRunning(deps: Pick<UpdateIssuesDeps, 'store' | 'logger'>, id: string): Promise<boolean> {
  try {
    const current = await deps.store.getPending(id);
    return current?.state === 'running' && parsePayload(current.payload) !== null;
  } catch (error) {
    logError(deps.logger, error, 'pending_read_failed');
    return false;
  }
}

/**
 * Applies a confirmed update_issues card item by item, in order. An item
 * that fails does not stop the others; the card shows one line per issue
 * and only the succeeded issues get an Open button. Each item's audit row is
 * written right after it is applied or fails. When access is lost before any
 * item runs the card ends silently as cancelled; when access is lost later
 * or an officer's audit row cannot be written, the remaining items are not
 * run and the card ends as interrupted with the results already obtained.
 * Officer cards of one person run one at a time.
 */
export async function runIssues(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: Extract<ActionPayload, { kind: 'update_issues' }>,
  role: AskerRole,
): Promise<void> {
  deps.dispatched.add(row.id);
  let outcome: IssuesOutcome = 'done';
  try {
    const work = async (): Promise<IssuesOutcome> => applyItems(deps, row, payload, role);
    outcome = role === 'officer' ? await withOfficerLock(row.telegramUserId, work) : await work();
  } finally {
    deps.dispatched.delete(row.id);
  }
  if (outcome !== 'cancelled' && outcome !== 'dropped') {
    deps.logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
  }
}

async function applyItems(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: Extract<ActionPayload, { kind: 'update_issues' }>,
  role: AskerRole,
): Promise<IssuesOutcome> {
  const { store, clock, logger } = deps;
  if (role === 'officer' && !(await stillRunning(deps, row.id))) {
    logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
    return 'dropped';
  }
  const results: IssuesItemResult[] = [];
  let stopped = false;
  for (let index = 0; index < payload.items.length; index += 1) {
    const item = payload.items[index]!;
    if ((await deps.authorize()) === null) {
      if (index === 0) {
        await dropCancelled(deps, row, null);
        return 'cancelled';
      }
      stopped = true;
      break;
    }
    const change: ActionPayload = { kind: 'update_issue', askerName: payload.askerName, ...item };
    let result: IssuesItemResult;
    try {
      if (role === 'officer') await checkOfficer(deps, row, change);
      await deps.execute(deps.linear, change);
      result = { state: 'done' };
    } catch (error) {
      if (error instanceof LinearRejection) {
        result = { state: 'failed', note: error.note };
      } else {
        logError(logger, error, 'action_failed');
        result = { state: 'failed' };
      }
    }
    results.push(result);
    const logged = await logIssue(deps, row, item.identifier, result.state === 'done' ? 'done' : 'failed');
    if (!logged && role === 'officer') {
      if (result.state === 'done') recordUnloggedOfficerSuccess(deps.store, deps.clock, row.telegramUserId);
      stopped = true;
      break;
    }
  }
  if (stopped) {
    while (results.length < payload.items.length) results.push({ state: 'not_run' });
    try {
      await store.interruptPending(row.id, clock());
    } catch (error) {
      logError(logger, error, 'pending_finish_failed');
    }
    await deps.editCard(row, payload, 'interrupted', undefined, undefined, results);
    try {
      await store.clearPayload(row.id);
    } catch (error) {
      logError(logger, error, 'payload_clear_failed');
    }
    return 'interrupted';
  }
  const outcome: 'done' | 'failed' = results.every((result) => result.state === 'done') ? 'done' : 'failed';
  try {
    await store.finishPending(row.id, outcome, clock());
  } catch (error) {
    logError(logger, error, 'pending_finish_failed');
  } finally {
    await deps.editCard(row, payload, outcome, undefined, undefined, results);
  }
  try {
    await store.clearPayload(row.id);
  } catch (error) {
    logError(logger, error, 'payload_clear_failed');
  }
  return outcome;
}
