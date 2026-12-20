import type { Clock } from '../clock';
import { MAX_LABEL_NAME_CHARS, MAX_TITLE_CHARS } from '../tools/definitions';
import { cardStatus, linearStatus, updateIssuesStatus } from '../copy';
import { KeyedLock } from '../keyedLock';
import { OFFICER_CHANGE_KINDS, OFFICER_DAILY_CHANGES, officerChangesToday, recordUnloggedOfficerSuccess, type OfficerScopes } from '../linear/officerScope';
import { LinearError, priorityLabel, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import { formatDayMonth } from '../reminders/dates';
import { safeUrl } from '../reminders/html';
import type { ActionOutcome, PendingAction, Store } from '../store/types';
import { escapeHtml, singleLine, truncate } from '../text';
import { parsePayload, type ActionPayload, type CardNote, type CardState, type ExecutionResult, type IssuesItemResult, type LinearNote, type BatchPayload, type BatchStep, stepPayload } from '../tools/actions';
import type { BatchPage, BatchResult, ShownResult } from './batchPages';

/** An existing issue's title only identifies it on a card, so it may be shortened. */
export const MAX_TITLE_ON_CARD = 120;
export const MAX_NAME_ON_CARD = 80;

/** How many Open buttons a resolved linear_batch card may show. */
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

/** What a step is about on its result line: the issue identifier, the created issue's key, or the new title. */
function stepTarget(step: BatchStep, result?: IssuesItemResult): string {
  if (step.action !== 'create') return escapeHtml(shown(step.identifier, 32));
  if (result?.identifier !== undefined) return escapeHtml(shown(result.identifier, 32));
  return escapeHtml(shown(step.title, MAX_TITLE_ON_CARD));
}

/** The page a step's issue has: the existing issue's, or the one a create step made. */
function stepUrl(step: BatchStep, result?: IssuesItemResult): string | null {
  const url = step.action === 'create' ? result?.url : step.url;
  return url === undefined ? null : safeUrl(url);
}

/** The past-tense line of one step that ran. */
function stepDoneLine(step: BatchStep, result: IssuesItemResult, today: string | undefined): string {
  switch (step.action) {
    case 'create':
      return result.identifier === undefined
        ? sentence(`Created ${escapeHtml(shown(step.title, MAX_TITLE_ON_CARD))}`)
        : sentence(`Created ${escapeHtml(shown(result.identifier, 32))}: ${escapeHtml(shown(step.title, MAX_TITLE_ON_CARD))}`);
    case 'update': {
      const lines = issueDoneLines(step, today);
      return lines.length === 0 ? sentence(`Updated ${escapeHtml(shown(step.identifier, 32))}`) : lines.join(' ');
    }
    case 'comment':
      return `Comment added to ${escapeHtml(shown(step.identifier, 32))}.`;
  }
}

/** The line of a step that did not succeed: the not-confirmed line of a lost answer, or its failure reason with what it was about. */
function failedLine(step: BatchStep, result: IssuesItemResult | undefined): string {
  return result?.state === 'unknown'
    ? updateIssuesStatus.unknown(stepTarget(step, result))
    : `${stepTarget(step, result)}: ${result?.note === undefined ? cardStatus.failed : linearStatus.rejected[result.note]}`;
}

/** The lines of the steps from `from` on that did not succeed, the not-confirmed ones first, each as the result card words it. */
export function batchUnconfirmedLines(payload: BatchPayload, results: readonly IssuesItemResult[], from: number): { unknown: string[]; failed: string[] } {
  const lines: { unknown: string[]; failed: string[] } = { unknown: [], failed: [] };
  for (let index = from; index < payload.steps.length; index += 1) {
    const result = results[index];
    if (result?.state === 'unknown') lines.unknown.push(failedLine(payload.steps[index]!, result));
    else if (result?.state === 'failed') lines.failed.push(failedLine(payload.steps[index]!, result));
  }
  return lines;
}

/**
 * One line per step of a resolved linear_batch card: its done line, or its
 * failure reason with what it was about. A stopped run keeps the lines of the
 * steps already handled and names the unrun ones in the not-changed line. On a
 * card of several pages (`page` given) a result with a line for each step
 * shows the lines of that page under "Page N of M"; a card that ended without
 * results (expired, interrupted by a restart) is too long to list step by step
 * and shows one line for all its changes.
 */
export function batchResultText(
  payload: BatchPayload,
  state: CardState,
  today: string | undefined,
  note: CardNote | undefined,
  results: readonly IssuesItemResult[] | undefined,
  page?: BatchPage,
): string {
  const interruptedLine = (steps: readonly BatchStep[]): string => {
    const targets = steps.map((step) => {
      const target = stepTarget(step);
      const url = stepUrl(step);
      return url === null ? target : `<a href="${escapeHtml(url)}">${target}</a>`;
    });
    return `${updateIssuesStatus.interrupted} ${targets.join(', ')}`;
  };
  const paged = page !== undefined && page.pages > 1;
  const from = paged ? page.from : 0;
  const to = paged ? page.to : payload.steps.length;
  const pageLine = paged ? [updateIssuesStatus.page(page.index + 1, page.pages)] : [];
  const listed = results !== undefined && (state === 'done' || state === 'failed' || state === 'interrupted');
  if (paged && !listed && state !== 'cancelled') {
    const total = escapeHtml(`${payload.steps.length} Linear changes`);
    return state === 'interrupted' ? `${updateIssuesStatus.interrupted} ${total}` : `${total}: ${cardStatus[state] ?? ''}`;
  }
  if (state === 'interrupted') {
    if (results === undefined) return interruptedLine(payload.steps);
    const lines: string[] = [];
    const remaining: BatchStep[] = [];
    for (let index = from; index < to; index += 1) {
      const step = payload.steps[index]!;
      const result = results[index];
      if (result?.state === 'done') lines.push(stepDoneLine(step, result, today));
      else if (result?.state === 'failed' || result?.state === 'unknown') lines.push(failedLine(step, result));
      else remaining.push(step);
    }
    if (remaining.length > 0) lines.push(`${updateIssuesStatus.notChanged} ${remaining.map((step) => stepTarget(step)).join(', ')}`);
    return [...pageLine, ...lines].join('\n');
  }
  if (results !== undefined && (state === 'done' || state === 'failed')) {
    const lines = payload.steps.slice(from, to).map((step, offset) => {
      const result = results[from + offset];
      return result?.state === 'done' ? stepDoneLine(step, result, today) : failedLine(step, result?.state === 'failed' || result?.state === 'unknown' ? result : undefined);
    });
    return [...pageLine, ...lines].join('\n');
  }
  if (state === 'cancelled') return cardStatus.cancelled;
  if (state === 'done') return payload.steps.map((step) => stepDoneLine(step, { state: 'done' }, today)).join('\n');
  const status = state === 'failed' && isLinearRejection(note) ? linearStatus.rejected[note] : cardStatus[state];
  return status === null ? '' : payload.steps.map((step) => `${stepTarget(step)}: ${status}`).join('\n');
}

/**
 * The Open buttons of a resolved linear_batch card, one per issue a step
 * changed or made, at most MAX_RESULT_LINKS in all; on a card of several pages,
 * those of the page shown.
 */
export function batchResultLinks(payload: BatchPayload, state: CardState, results?: readonly IssuesItemResult[], page?: BatchPage): { label: string; url: string }[] {
  const link = (step: BatchStep, result?: IssuesItemResult): { label: string; url: string }[] => {
    const url = stepUrl(step, result);
    return url === null ? [] : [{ label: `Open ${buttonTarget(step, result)}`, url }];
  };
  const from = page !== undefined && page.pages > 1 ? page.from : 0;
  const to = page !== undefined && page.pages > 1 ? page.to : payload.steps.length;
  if (state === 'interrupted' && results === undefined) return payload.steps.flatMap((step) => link(step)).slice(0, MAX_RESULT_LINKS);
  if (results === undefined) return [];
  return payload.steps
    .slice(from, to)
    .flatMap((step, offset) => {
      const result = results[from + offset];
      return result?.state === 'done' ? link(step, result) : [];
    })
    .slice(0, MAX_RESULT_LINKS);
}

/** The identifier an Open button names, as plain text: the existing issue's or the created one's. */
function buttonTarget(step: BatchStep, result?: IssuesItemResult): string {
  return shown(step.action === 'create' ? (result?.identifier ?? step.title) : step.identifier, 32);
}

/** The officer check a linear_batch step needs at the press: Linear, the store, the clock and the logger. */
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

/** The dependencies of one linear_batch card run. */
export interface UpdateIssuesDeps extends OfficerCheckDeps {
  dispatched: Set<string>;
  /** The same fresh authorization the start of a run used, asked again before every step and every write. */
  authorize: () => Promise<AskerRole | null>;
  /** Runs one step's change; `authorize` is asked as the last step before every write to Linear. */
  execute: (linear: LinearClient, payload: ActionPayload, authorize: () => Promise<boolean>) => Promise<ExecutionResult>;
  /** The result pages of a card of several pages, rendered before its row is finished; null for a card of one page. */
  resultPages: (row: PendingAction, payload: BatchPayload, state: 'done' | 'failed' | 'interrupted', results: readonly IssuesItemResult[]) => BatchResult | null;
  /** Shows the card's outcome: the first of its result pages when it has several (`shown`), otherwise the usual result card. */
  editCard: (
    row: PendingAction,
    payload: BatchPayload,
    state: 'done' | 'failed' | 'interrupted',
    results: readonly IssuesItemResult[],
    shown: ShownResult | null,
  ) => Promise<void>;
  /** Shows how many steps have run; given only for a card of several pages. Never rejects. */
  progress?: (row: PendingAction, payload: BatchPayload, done: number) => Promise<void>;
}

/** A long card reports progress after every this many steps... */
export const PROGRESS_EVERY_STEPS = 10;
/** ...and never more often than this, so the edits stay inside Telegram's edit rate. */
export const PROGRESS_MIN_GAP_MS = 2000;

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

/** One step's audit row, with the issue it changed or made (null when a create step made none); false when the store refused it. */
export async function logIssue(
  deps: Pick<UpdateIssuesDeps, 'store' | 'clock' | 'logger'>,
  row: PendingAction,
  identifier: string | null,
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

/** Drops the card's stored payload, which can hold comment or issue text. */
async function clearPayload(deps: Pick<UpdateIssuesDeps, 'store' | 'logger'>, row: PendingAction): Promise<void> {
  try {
    await deps.store.clearPayload(row.id);
  } catch (error) {
    logError(deps.logger, error, 'payload_clear_failed');
  }
}

/**
 * Ends the row as `outcome`. A card of several pages stores its rendered result
 * pages in the same write that finishes it, so a crash never leaves a finished
 * row without them; when that write fails the row is finished as usual, and the
 * pages are shown without buttons. Never rejects.
 */
async function finishRow(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: BatchPayload,
  outcome: 'done' | 'failed' | 'interrupted',
  results: readonly IssuesItemResult[],
): Promise<ShownResult | null> {
  const { store, clock, logger } = deps;
  const result = deps.resultPages(row, payload, outcome, results);
  if (result !== null) {
    try {
      if (await store.finishWithResult(row.id, outcome, clock(), result)) return { result, kept: true };
    } catch (error) {
      logError(logger, error, 'batch_result_keep_failed');
    }
  }
  try {
    if (outcome === 'interrupted') await store.interruptPending(row.id, clock());
    else await store.finishPending(row.id, outcome, clock());
  } catch (error) {
    logError(logger, error, 'pending_finish_failed');
  }
  return result === null ? null : { result, kept: false };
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
 * Runs a confirmed linear_batch card step by step, in order. Each step runs
 * as its own single-change payload (create_issue, update_issue or
 * add_comment), after the fresh access check and, for an officer, the
 * officer check. A step refused before its write (LinearRejection) does not
 * stop the others; the card shows one line per step and only the succeeded
 * steps get an Open button. Each step's audit row is written right after it
 * is applied or fails. The asker's role must equal the one the run started
 * with, at the start of every step and as the last step before every write
 * (`authorize` of the client). When it does not before any step is sent the
 * card ends silently as cancelled. When it does not later, an officer's audit
 * row cannot be written, or a write fails with an unknown outcome (any other
 * error: it may have reached Linear; one that was sent and unanswered is
 * recorded as `unknown` and never sent again), the remaining steps are not
 * run, each gets an interrupted audit row, and the card ends as interrupted
 * with the results already obtained. Officer cards of one person run one at a time.
 */
export async function runIssues(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: BatchPayload,
  role: AskerRole,
): Promise<void> {
  deps.dispatched.add(row.id);
  let outcome: StepsOutcome = { state: 'done', done: 0, failed: 0 };
  try {
    const work = async (): Promise<StepsOutcome> => applySteps(deps, row, payload, role);
    outcome = role === 'officer' ? await withOfficerLock(row.telegramUserId, work) : await work();
  } finally {
    deps.dispatched.delete(row.id);
  }
  if (outcome.state !== 'cancelled' && outcome.state !== 'dropped') {
    deps.logger.info(
      { event: `action_${outcome.state}`, kind: payload.kind, steps: payload.steps.length, done: outcome.done, failed: outcome.failed },
      `action ${outcome.state}`,
    );
  }
}

/** How a card run ended, with the counts its log line carries. */
interface StepsOutcome {
  state: IssuesOutcome;
  done: number;
  failed: number;
}

async function applySteps(deps: UpdateIssuesDeps, row: PendingAction, payload: BatchPayload, role: AskerRole): Promise<StepsOutcome> {
  const state = await applyStepsInOrder(deps, row, payload, role);
  return { state: state.outcome, done: state.results.filter((result) => result.state === 'done').length, failed: state.results.filter((result) => result.state === 'failed').length };
}

async function applyStepsInOrder(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: BatchPayload,
  role: AskerRole,
): Promise<{ outcome: IssuesOutcome; results: IssuesItemResult[] }> {
  const { clock, logger } = deps;
  if (role === 'officer' && !(await stillRunning(deps, row.id))) {
    logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
    return { outcome: 'dropped', results: [] };
  }
  // The role the run started with: a run never goes on under another one, so an exec run is never continued as an officer's.
  const sameRole = async (): Promise<boolean> => (await deps.authorize()) === role;
  const results: IssuesItemResult[] = [];
  let stopped = false;
  let reportedAt: number | null = null;
  for (let index = 0; index < payload.steps.length; index += 1) {
    const step = payload.steps[index]!;
    if (!(await sameRole())) {
      if (index === 0) {
        await dropCancelled(deps, row, null);
        return { outcome: 'cancelled', results };
      }
      stopped = true;
      break;
    }
    const change = stepPayload(payload.askerName, step);
    let result: IssuesItemResult;
    let outcomeUnknown = false;
    try {
      if (role === 'officer') await checkOfficer(deps, row, change);
      // The client asks `sameRole` as the last step before every write, so no read sits between that check and the send.
      const executed = await deps.execute(deps.linear, change, sameRole);
      result =
        step.action === 'create' && executed.identifier !== null
          ? { state: 'done', identifier: executed.identifier, ...(executed.url === undefined ? {} : { url: executed.url }) }
          : { state: 'done' };
    } catch (error) {
      if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') {
        // Nothing of this step was sent: the run ends here, and this step is reported as not run with the rest.
        if (index === 0) {
          await dropCancelled(deps, row, null);
          return { outcome: 'cancelled', results };
        }
        stopped = true;
        break;
      }
      if (error instanceof LinearRejection) {
        result = { state: 'failed', note: error.note };
      } else {
        logError(logger, error, 'action_failed');
        // A sent write whose answer was lost may have landed: it is reported as unknown and never sent again.
        result = { state: error instanceof LinearError && error.mayHaveWritten ? 'unknown' : 'failed' };
        outcomeUnknown = true;
      }
    }
    results.push(result);
    const logged = await logIssue(deps, row, step.action === 'create' ? (result.identifier ?? null) : step.identifier, result.state === 'done' ? 'done' : 'failed');
    if (!logged && role === 'officer') {
      if (result.state === 'done') recordUnloggedOfficerSuccess(deps.store, deps.clock, row.telegramUserId);
      stopped = true;
      break;
    }
    if (outcomeUnknown) {
      stopped = true;
      break;
    }
    const finished = index + 1;
    if (deps.progress !== undefined && finished % PROGRESS_EVERY_STEPS === 0 && finished < payload.steps.length) {
      const at = clock().getTime();
      if (reportedAt === null || at - reportedAt >= PROGRESS_MIN_GAP_MS) {
        reportedAt = at;
        await deps.progress(row, payload, finished);
      }
    }
  }
  if (stopped) {
    const unrun = payload.steps.slice(results.length);
    while (results.length < payload.steps.length) results.push({ state: 'not_run' });
    const shown = await finishRow(deps, row, payload, 'interrupted', results);
    for (const step of unrun) await logIssue(deps, row, step.action === 'create' ? null : step.identifier, 'interrupted');
    await deps.editCard(row, payload, 'interrupted', results, shown);
    if (shown?.kept !== true) await clearPayload(deps, row);
    return { outcome: 'interrupted', results };
  }
  const outcome: 'done' | 'failed' = results.every((result) => result.state === 'done') ? 'done' : 'failed';
  const shown = await finishRow(deps, row, payload, outcome, results);
  await deps.editCard(row, payload, outcome, results, shown);
  if (shown?.kept !== true) await clearPayload(deps, row);
  return { outcome, results };
}
