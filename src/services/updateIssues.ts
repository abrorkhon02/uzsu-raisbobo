import type { Clock } from '../clock';
import { MAX_LABEL_NAME_CHARS, MAX_NOT_INCLUDED_CHARS, MAX_TITLE_CHARS } from '../tools/definitions';
import { cardStatus, linearStatus, updateIssuesStatus } from '../copy';
import { KeyedLock } from '../keyedLock';
import { recordUnloggedOfficerChange } from '../linear/officerScope';
import { redactEmails } from '../notion/write';
import { LinearError, priorityLabel, type Authorize, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import { joinNames } from '../reminders/copy';
import { formatDayMonth } from '../reminders/dates';
import { safeUrl } from '../reminders/html';
import type { ActionLogEntry, PendingAction, Store } from '../store/types';
import { escapeHtml, singleLine, truncate } from '../text';
import { type ActionPayload, type CardState, type ExecutionResult, type FoundNote, type IssuesItemResult, type BatchPayload, type BatchStep, hasMainTask, isLeftOut, mainTaskPayload, partPayload, stepPayload, stepsToRun } from '../tools/actions';
import type { LookupLog } from '../access';
import type { BatchPage, BatchResult, ShownResult } from './batchPages';
import { builtResults, cardEnd, finishKeeping, type CardEnd, type CardResult } from './cardEnd';
import { failedIds, foundNote, LinearRejection, writeGate, writeIdsFor, type AskerRole, type WriteGateDeps, type WriteIds } from './linearWrites';

/** An existing issue's title only identifies it on a card, so it may be shortened. */
export const MAX_TITLE_ON_CARD = 120;
export const MAX_NAME_ON_CARD = 80;

/** How many Open buttons a resolved linear_batch card may show. */
export const MAX_RESULT_LINKS = 5;

/** A name or title from Linear or the config, as one card row may show it. */
export function shown(text: string, max: number = MAX_NAME_ON_CARD): string {
  return truncate(singleLine(text), max);
}

/** What a list card says was asked for and is not on it, as plain text without an e-mail address; null when it says nothing. */
export function notIncludedNote({ notIncluded }: BatchPayload): string | null {
  return notIncluded === undefined ? null : shown(redactEmails(notIncluded), MAX_NOT_INCLUDED_CHARS) || null;
}

/** The last line of a list card for `notIncludedNote`, escaped HTML; none when there is no note. */
export function notIncludedLines(payload: BatchPayload): string[] {
  const note = notIncludedNote(payload);
  return note === null ? [] : [`${updateIssuesStatus.notIncluded} ${escapeHtml(note)}`];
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
  stateNameBefore?: string | undefined;
  dueDateBefore?: string | undefined;
  assigneeNameBefore?: string | undefined;
  /** A change of the main task of a task for several people that goes to its open parts. */
  toParts?: true | undefined;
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

/** What a step is about on its result line: the issue identifier, the created issue's key, or the new title. */
function stepTarget(step: BatchStep, result?: IssuesItemResult): string {
  if (step.action !== 'create') return escapeHtml(shown(step.identifier, 32));
  if (result?.identifier !== undefined) return escapeHtml(shown(result.identifier, 32));
  return escapeHtml(shown(step.title, MAX_TITLE_ON_CARD));
}

/** The page a step's issue has: the existing issue's, or the one a create step made. */
export function stepUrl(step: BatchStep, result?: IssuesItemResult): string | null {
  const url = step.action === 'create' ? result?.url : step.url;
  return url === undefined ? null : safeUrl(url);
}

/** The result line of a repeated new issue that was found in Linear. */
export function issueFoundLine(identifier: string, note: FoundNote): string {
  return `${escapeHtml(shown(identifier, 32))}: ${linearStatus.found[note]}`;
}

/** The result line of a repeated comment that was found in Linear. */
export function commentFoundLine(identifier: string, note: FoundNote): string {
  return `Comment on ${escapeHtml(shown(identifier, 32))}: ${linearStatus.found[note]}`;
}

/** The past-tense line of one step that ran. */
function stepDoneLine(step: BatchStep, result: IssuesItemResult, today: string | undefined): string {
  if (result.found !== undefined && step.action === 'comment') return commentFoundLine(step.identifier, result.found);
  if (result.found !== undefined && result.identifier !== undefined) return issueFoundLine(result.identifier, result.found);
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

/** Why a step failed. */
const failedReason = (result: IssuesItemResult | undefined): string => (result?.note === undefined ? cardStatus.failed : linearStatus.rejected[result.note]);

/** What a step that ran or was to run says without naming its issue, when it is not done. */
export function stepSentence(result: IssuesItemResult): string {
  return result.state === 'unknown' ? cardStatus.unconfirmed : result.state === 'not_run' ? updateIssuesStatus.notRun : failedReason(result);
}

/** The line of a step that did not succeed: the not-confirmed line of a lost answer, or its failure reason with what it was about. */
function failedLine(step: BatchStep, result: IssuesItemResult | undefined): string {
  return result?.state === 'unknown'
    ? updateIssuesStatus.unknown(stepTarget(step, result))
    : `${stepTarget(step, result)}: ${failedReason(result)}`;
}

/** The lines of the steps from `from` up to `to` that did not succeed, the not-confirmed ones apart; a step without a result counts as failed only when `ended`, a left-out one never. */
export function batchProblemLines(payload: BatchPayload, results: readonly IssuesItemResult[], from: number, to: number, ended = false): { unknown: string[]; failed: string[] } {
  const lines: { unknown: string[]; failed: string[] } = { unknown: [], failed: [] };
  for (let index = from; index < to; index += 1) {
    const result = results[index];
    if (result?.state === 'unknown') lines.unknown.push(failedLine(payload.steps[index]!, result));
    else if (result?.state === 'failed') lines.failed.push(failedLine(payload.steps[index]!, result));
    else if (ended && result?.state !== 'done' && result?.state !== 'left_out') lines.failed.push(failedLine(payload.steps[index]!, undefined));
  }
  return lines;
}

/** The line of the main task a press made. */
const mainLine = (step: BatchStep, identifier: string): string => sentence(`Created ${escapeHtml(shown(identifier, 32))}: ${escapeHtml(shown(step.title, MAX_TITLE_ON_CARD))}`);

/** Whose part a step is, as its result line names it. */
const personOf = (step: BatchStep): string => (step.action === 'create' && step.assigneeName !== null ? escapeHtml(shown(step.assigneeName)) : stepTarget(step));

/** The lines of a main task with parts on the steps from `from` up to `to`: the main task, then each person with their part or why they have none. */
function partLines(payload: BatchPayload, identifier: string, results: readonly IssuesItemResult[] | undefined, from: number, to: number): string[] {
  const lines = [mainLine(payload.steps[0]!, identifier)];
  for (let index = from; index < to; index += 1) {
    if (isLeftOut(payload, index)) continue;
    const step = payload.steps[index]!;
    const result = results?.[index];
    const key = result === undefined ? (step.action === 'create' ? step.made?.identifier : undefined) : result.state === 'done' ? result.identifier : undefined;
    lines.push(`${personOf(step)}: ${key === undefined ? (result === undefined ? 'not made' : escapeHtml(stepSentence(result))) : escapeHtml(shown(key, 32))}`);
  }
  return lines;
}

/**
 * With every part made, what was made is one task: said once, with whom it is for, the first two by name when there are
 * more than three. Null while a part is missing.
 */
function madeForLines(payload: BatchPayload, identifier: string, results: readonly IssuesItemResult[]): string[] | null {
  const ran = payload.steps.filter((_, index) => !isLeftOut(payload, index));
  if (results.some(({ state }) => state !== 'done' && state !== 'left_out')) return null;
  const names = ran.map(personOf);
  const said = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return [sentence(`Task created for ${joinNames(said)}`), sentence(`${escapeHtml(shown(identifier, 32))}: ${escapeHtml(shown(ran[0]!.title, MAX_TITLE_ON_CARD))}`)];
}

/**
 * One line per step of a resolved linear_batch card: its done line, or its
 * failure reason with what it was about. The not-confirmed steps come first,
 * then the failed ones, then the done ones. A stopped run keeps the lines of the
 * steps already handled and names the unrun ones in the not-changed line. The
 * steps the asker left out are named in the left-out line at the end. On a
 * card of several pages (`page` given) a result with a line for each step
 * shows the lines of that page under "Page N of M", and the first page also the
 * steps of later pages that did not succeed (`page.elsewhere`). A card
 * that ended without results (expired, interrupted by a restart) shows
 * one line for all its changes, however many pages it had; what they were stays
 * in the chat memory (`batchTitles`).
 */
export function batchResultText(
  payload: BatchPayload,
  state: CardState,
  today: string | undefined,
  results: readonly IssuesItemResult[] | undefined,
  page?: BatchPage,
): string {
  const chosen = stepsToRun(payload);
  const paged = page !== undefined && page.pages > 1;
  const from = paged ? page.from : 0;
  const to = paged ? page.to : payload.steps.length;
  const pageLine = paged ? [updateIssuesStatus.page(page.index + 1, page.pages)] : [];
  const leftOut = payload.steps.slice(from, to).filter((_, offset) => isLeftOut(payload, from + offset));
  const leftOutLine = leftOut.length === 0 ? [] : [`${updateIssuesStatus.leftOut} ${leftOut.map((step) => stepTarget(step)).join(', ')}`];
  // Only a card that lists its results still says what it did not hold: one that ended without a run is asked for again.
  const noteLine = notIncludedLines(payload);
  const listed = results !== undefined && (state === 'done' || state === 'failed' || state === 'interrupted');
  const main = payload.main?.made;
  // A card that waited again and then ended without a run still names what exists in Linear.
  if (main !== undefined && (listed || state === 'cancelled' || state === 'expired')) {
    const lines = (listed ? madeForLines(payload, main.identifier, results) : null) ?? partLines(payload, main.identifier, listed ? results : undefined, from, to);
    return [...pageLine, ...lines, ...leftOutLine, ...noteLine].join('\n');
  }
  if (state === 'expired') return updateIssuesStatus.expired(chosen.length, chosen.every((step) => step.action === 'create'));
  if (state === 'interrupted' && !listed) return `${updateIssuesStatus.interrupted} ${interruptedTargets(payload, from, to)}`;
  if (results !== undefined && listed) {
    const own = batchProblemLines(payload, results, from, to, state !== 'interrupted');
    const elsewhere = page?.elsewhere;
    const lines = [...own.unknown, ...(elsewhere?.unknown ?? []), ...own.failed, ...(elsewhere?.failed ?? [])];
    if (elsewhere !== undefined && elsewhere.more > 0) lines.push(updateIssuesStatus.moreNotDone(elsewhere.more));
    const unrun: string[] = [];
    for (let index = from; index < to; index += 1) {
      const step = payload.steps[index]!;
      const result = results[index];
      if (result?.state === 'left_out') continue;
      if (result?.state === 'done') lines.push(stepDoneLine(step, result, today));
      else if (state === 'interrupted' && result?.state !== 'failed' && result?.state !== 'unknown') unrun.push(stepTarget(step));
    }
    if (unrun.length > 0) lines.push(`${updateIssuesStatus.notChanged} ${unrun.join(', ')}`);
    return [...pageLine, ...lines, ...leftOutLine, ...noteLine].join('\n');
  }
  if (state === 'cancelled') return cardStatus.cancelled;
  if (state === 'done') return [...chosen.map((step) => stepDoneLine(step, { state: 'done' }, today)), ...leftOutLine, ...noteLine].join('\n');
  // A waiting card has no result yet, and a failed run always comes with its results.
  return '';
}

const changeCount = (count: number): string => `${count} Linear ${count === 1 ? 'change' : 'changes'}`;

/** The most new tasks the line of a broken-off run names. */
const MAX_NEW_TASKS_NAMED = 10;

/**
 * What to check in Linear after a broken-off run, of the steps from `from` up to `to`, the page the chat had seen: each
 * existing issue with its link, then the new tasks by title, and how many changes of the whole run are not named.
 */
function interruptedTargets(payload: BatchPayload, from: number, to: number): string {
  const steps = payload.steps.slice(from, to).filter((_, offset) => !isLeftOut(payload, from + offset));
  const existing = steps.filter((step) => step.action !== 'create').map((step) => {
    const url = stepUrl(step);
    return url === null ? stepTarget(step) : `<a href="${escapeHtml(url)}">${stepTarget(step)}</a>`;
  });
  const created = steps.filter((step) => step.action === 'create').slice(0, MAX_NEW_TASKS_NAMED).map((step) => stepTarget(step));
  const names = [...existing, ...created];
  const more = stepsToRun(payload).length - names.length;
  if (names.length === 0) return changeCount(more);
  return `${names.join(', ')}${more === 0 ? '' : ` ${updateIssuesStatus.more(more)}`}`;
}

/** The most the memory of a card repeats of the names of its changes. */
const MAX_TITLES_IN_MEMORY = 3000;

/**
 * What the changes of a list that ended without results were about, as plain text for the chat memory, without addresses.
 * Only what the posted card had shown: of a card of several pages its first one (`page`), since the others were never
 * open to the whole chat. Null for any other end.
 */
export function batchTitles(payload: BatchPayload, state: CardState, results: readonly IssuesItemResult[] | undefined, page?: BatchPage): string | null {
  if (results !== undefined || (state !== 'expired' && state !== 'interrupted')) return null;
  const listed = payload.steps.slice(page?.from ?? 0, page?.to).filter((_, offset) => !isLeftOut(payload, (page?.from ?? 0) + offset));
  const names = listed.map((step) => {
    const title = shown(redactEmails(step.title), MAX_TITLE_ON_CARD);
    return step.action === 'create' ? title : `${shown(step.identifier, 32)} ${title}`.trimEnd();
  });
  return truncate(names.join('; '), MAX_TITLES_IN_MEMORY);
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
  if (state === 'interrupted' && results === undefined) return stepsToRun(payload).flatMap((step) => link(step)).slice(0, MAX_RESULT_LINKS);
  if (results === undefined) return [];
  const made = payload.main?.made;
  const url = made === undefined ? null : safeUrl(made.url);
  const main = url === null ? [] : [{ label: `Open ${shown(made!.identifier, 32)}`, url }];
  return [
    ...main,
    ...payload.steps.slice(from, to).flatMap((step, offset) => {
      const result = results[from + offset];
      return result?.state === 'done' ? link(step, result) : [];
    }),
  ].slice(0, MAX_RESULT_LINKS);
}

/** The identifier an Open button names, as plain text: the existing issue's or the created one's. */
function buttonTarget(step: BatchStep, result?: IssuesItemResult): string {
  return shown(step.action === 'create' ? (result?.identifier ?? step.title) : step.identifier, 32);
}

/** The dependencies of one linear_batch card run. */
export interface UpdateIssuesDeps extends WriteGateDeps, CancelDeps {
  dispatched: Set<string>;
  /** The stored row while it is still running with a payload, else null; a failed read marks the card as unsent, so it is asked only before the first step. */
  currentRun: (id: string) => Promise<PendingAction | null>;
  /** Runs one step's change; `authorize` is asked as the last step before every write to Linear. */
  execute: (linear: LinearClient, payload: ActionPayload, authorize: Authorize) => Promise<ExecutionResult>;
  /** The result pages of a card of several pages, rendered before its row is finished; null for a card of one page. */
  resultPages: (row: PendingAction, payload: BatchPayload, state: 'done' | 'failed' | 'interrupted', results: readonly IssuesItemResult[]) => BatchResult | null;
  /** What the Mini App tells of each step once the card has ended. */
  told: (payload: BatchPayload, results: readonly IssuesItemResult[]) => CardResult[] | null;
  /** Shows the card's outcome: the first of its result pages when it has several (`shown`), otherwise the usual result card. */
  editCard: (
    row: PendingAction,
    payload: BatchPayload,
    state: 'done' | 'failed' | 'interrupted',
    results: readonly IssuesItemResult[],
    shown: ShownResult | null,
  ) => Promise<void>;
  /** Shows a card that waits again, after a press that could not make all of its main task and parts. */
  waitAgain: (row: PendingAction, payload: BatchPayload) => Promise<void>;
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

/** What a silent cancel needs. */
export interface CancelDeps {
  store: Store;
  clock: Clock;
  logger: Logger;
  /** Notes that this action sent nothing although its row stays running, so recovery does not log it as possibly sent. */
  markUnsent: (id: string) => void;
}

/**
 * Ends a card silently as cancelled with no card edit: state, cleared payload and one audit row. Only for a run that
 * sent nothing: a row whose end cannot be stored is marked as unsent. `lookups` tells access that ended from access that
 * could not be checked; the answer returned does too.
 */
export async function dropCancelled(deps: CancelDeps, row: PendingAction, identifier: string | null, lookups: LookupLog): Promise<CardEnd> {
  const end = cardEnd({ state: 'cancelled', access: lookups.failed ? 'unknown' : 'refused' });
  try {
    await deps.store.finishPending(row.id, 'cancelled', deps.clock());
  } catch (error) {
    logError(deps.logger, error, 'pending_finish_failed');
    deps.markUnsent(row.id);
  }
  try {
    await deps.store.clearPayload(row.id, end);
  } catch (error) {
    logError(deps.logger, error, 'payload_clear_failed');
  }
  try {
    await deps.store.logAction({ at: deps.clock(), telegramUserId: row.telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome: 'cancelled', actionId: row.id });
  } catch (error) {
    logError(deps.logger, error, 'action_log_failed');
  }
  deps.logger.info({ event: 'action_dropped_access_lost', kind: row.kind }, 'action dropped, access lost');
  return end;
}

/** The audit row of step `step` (counted from 1; none for a single card), with the issue it changed or made (null when a create step made none); false when the store refused it. */
export async function logStep(
  deps: Pick<UpdateIssuesDeps, 'store' | 'clock' | 'logger'>,
  row: PendingAction,
  entry: Pick<ActionLogEntry, 'linearIdentifier' | 'outcome' | 'step'> & WriteIds,
): Promise<boolean> {
  try {
    await deps.store.logAction({ at: deps.clock(), telegramUserId: row.telegramUserId, kind: row.kind, actionId: row.id, ...entry });
    return true;
  } catch (error) {
    logError(deps.logger, error, 'action_log_failed');
    return false;
  }
}

/** Drops the card's stored payload, which can hold comment or issue text, and keeps how the card ended. */
async function clearPayload(deps: Pick<UpdateIssuesDeps, 'store' | 'logger'>, row: PendingAction, end: CardEnd): Promise<void> {
  try {
    await deps.store.clearPayload(row.id, end);
  } catch (error) {
    logError(deps.logger, error, 'payload_clear_failed');
  }
}

/**
 * Ends the row as `outcome`, with what became of each step and, for a card of several pages, its rendered result pages
 * in the same write, so a crash never leaves a finished row without them. When that write fails the row is finished
 * without them, its payload is still to be cleared (`kept` false), and the pages are shown without buttons. Never rejects.
 */
async function finishRow(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: BatchPayload,
  outcome: 'done' | 'failed' | 'interrupted',
  results: readonly IssuesItemResult[],
  end: CardEnd,
): Promise<{ kept: boolean; shown: ShownResult | null }> {
  const result = builtResults(deps.logger, () => deps.resultPages(row, payload, outcome, results));
  const told = builtResults(deps.logger, () => deps.told(payload, results));
  const kept = await finishKeeping(deps, row.id, outcome, { ...result, end, steps: payload.steps.length, ...(told === null ? {} : { results: told }) });
  return { kept, shown: result === null ? null : { result, kept } };
}

type IssuesOutcome = 'done' | 'failed' | 'interrupted' | 'cancelled' | 'dropped' | 'again';

/**
 * Runs a confirmed linear_batch card step by step, in order. Each step runs
 * as its own single-change payload (create_issue, update_issue or
 * add_comment) behind the write gate (`writeGate`), asked before the step
 * starts and as the last step before every write. A step refused before its write (LinearRejection) does not
 * stop the others; the card shows one line per step and only the succeeded
 * steps get an Open button. Each step's audit row is written right after it
 * is applied or fails. The asker's role must equal the one the run started
 * with. When it does not before any step is sent the
 * card ends silently as cancelled. When it does not later, an officer's audit
 * row cannot be written, or a write fails with an unknown outcome (any other
 * error: it may have reached Linear; one that was sent and unanswered is
 * recorded as unconfirmed and never sent again by this card), the remaining steps are not
 * run, each gets an interrupted audit row, and the card ends as interrupted
 * with the results already obtained. Officer cards of one person run one at a time.
 * A step the asker left out is not run and gets no audit row; the others keep
 * their numbers. Returns what the card answers.
 *
 * A card of one task for several people (`hasMainTask`) makes the main task first and each step as a part of it, all
 * refused before anything is written when one of them is. A main task or a part that could not be made leaves the card
 * waiting again ('told', since the card says so itself), holding what was made: the next press makes the rest only.
 */
export async function runIssues(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: BatchPayload,
  role: AskerRole,
): Promise<CardEnd | 'told'> {
  deps.dispatched.add(row.id);
  let outcome: StepsOutcome = { state: 'done', end: 'done', done: 0, failed: 0, unconfirmed: 0 };
  try {
    const work = async (): Promise<StepsOutcome> => applySteps(deps, row, payload, role);
    outcome = role === 'officer' ? await withOfficerLock(row.telegramUserId, work) : await work();
  } finally {
    deps.dispatched.delete(row.id);
  }
  if (outcome.state !== 'cancelled' && outcome.state !== 'dropped') {
    deps.logger.info(
      { event: `action_${outcome.state}`, id: row.id, kind: payload.kind, steps: stepsToRun(payload).length, done: outcome.done, failed: outcome.failed, unconfirmed: outcome.unconfirmed },
      `action ${outcome.state}`,
    );
  }
  return outcome.state === 'again' ? 'told' : outcome.end;
}

/** How a card run ended, with the counts its log line carries. */
interface StepsOutcome {
  state: IssuesOutcome;
  end: CardEnd;
  done: number;
  failed: number;
  unconfirmed: number;
}

async function applySteps(deps: UpdateIssuesDeps, row: PendingAction, payload: BatchPayload, role: AskerRole): Promise<StepsOutcome> {
  const state = await applyStepsInOrder(deps, row, payload, role);
  const count = (wanted: IssuesItemResult['state']): number => state.results.filter((result) => result.state === wanted).length;
  return { state: state.outcome, end: state.end, done: count('done'), failed: count('failed'), unconfirmed: count('unknown') };
}

/** What one write of a card came to. `lapsed`: the asker lost the role of the run, and nothing of it was sent. */
type Write =
  | { lapsed: true }
  | { lapsed: false; result: IssuesItemResult; ids: WriteIds; issueId?: string | undefined };

/** Runs one change of a card behind the write gate. A create's result names what it made. */
async function writeChange(deps: UpdateIssuesDeps, row: PendingAction, own: ActionPayload, role: AskerRole): Promise<Write> {
  // The role the run started with: a run never goes on under another one, so an exec run is never continued as an officer's.
  const authorize = writeGate(deps, row, own, role);
  let ids: WriteIds = {};
  try {
    if (!(await authorize())) return { lapsed: true };
    ids = await writeIdsFor(deps, row, own);
    const change = ids.writeId === undefined ? own : { ...own, writeId: ids.writeId };
    // The client asks the gate again as the last step before every write, so no read sits between that check and the send.
    const executed = await deps.execute(deps.linear, change, authorize);
    const found = foundNote(own, ids, executed);
    const result: IssuesItemResult = {
      state: 'done',
      ...(found === undefined ? {} : { found }),
      ...(own.kind === 'create_issue' && executed.identifier !== null ? { identifier: executed.identifier, ...(executed.url === undefined ? {} : { url: executed.url }) } : {}),
    };
    return { lapsed: false, result, ids, issueId: executed.issueId };
  } catch (error) {
    if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') return { lapsed: true };
    let result: IssuesItemResult;
    if (error instanceof LinearRejection) {
      result = { state: 'failed', note: error.note };
    } else {
      logError(deps.logger, error, 'action_failed');
      // A sent write whose answer was lost may have landed: it is reported as unknown and never sent again.
      result = { state: error instanceof LinearError && error.mayHaveWritten ? 'unknown' : 'failed' };
    }
    return { lapsed: false, result, ids: result.state === 'failed' ? failedIds(ids, error) : ids };
  }
}

/** A failure that another press may get past: a refusal is not one, a check that could not be made is. */
const retryable = (result: IssuesItemResult): boolean => result.state === 'unknown' || (result.state === 'failed' && (result.note === undefined || result.note === 'unchecked'));

/**
 * Why an officer may not make the main task or one of its parts, asked for all of them before the first write; null when
 * they may, and 'lapsed' when the asker lost the role of the run.
 */
async function refusedBefore(deps: UpdateIssuesDeps, row: PendingAction, changes: readonly ActionPayload[], role: AskerRole): Promise<LinearRejection | 'lapsed' | null> {
  for (const change of changes) {
    try {
      if (!(await writeGate(deps, row, change, role)())) return 'lapsed';
    } catch (error) {
      if (error instanceof LinearRejection) return error;
      throw error;
    }
  }
  return null;
}

async function applyStepsInOrder(
  deps: UpdateIssuesDeps,
  row: PendingAction,
  payload: BatchPayload,
  role: AskerRole,
): Promise<{ outcome: IssuesOutcome; end: CardEnd; results: IssuesItemResult[] }> {
  const { clock, logger } = deps;
  if (role === 'officer' && (await deps.currentRun(row.id)) === null) {
    logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
    return { outcome: 'dropped', end: cardEnd({ state: 'interrupted' }), results: [] };
  }
  const withParts = hasMainTask(payload);
  let main = withParts ? payload.main?.made : undefined;
  const made = (index: number) => {
    const step = payload.steps[index]!;
    return step.action === 'create' ? step.made : undefined;
  };
  const results: IssuesItemResult[] = [];
  let stopped = false;
  /** Whether the run ended on something another press can make good. */
  let again = false;
  let reportedAt: number | null = null;
  const toRun = payload.steps.filter((_, index) => !isLeftOut(payload, index) && made(index) === undefined).length;
  let finished = 0;
  let refused: LinearRejection | null = null;
  if (withParts) {
    const parts = payload.steps.flatMap((step, index) => (step.action !== 'create' || isLeftOut(payload, index) || made(index) !== undefined ? [] : [partPayload(payload.askerName, step, main?.id)]));
    const refusal = await refusedBefore(deps, row, main === undefined ? [mainTaskPayload(payload), ...parts] : parts, role);
    if (refusal === 'lapsed') return { outcome: 'cancelled', end: await dropCancelled(deps, row, null, deps.lookups), results };
    refused = refusal;
  }
  // What the row holds of this run, so that one cut off is taken up where it stands: the main task and each part made.
  let held: BatchPayload = main === undefined ? payload : { ...payload, main: { ...payload.main, made: main } };
  const hold = async (next: BatchPayload): Promise<void> => {
    held = next;
    await deps.store.keepPayload(row.id, held);
  };
  let unstored = false;
  // Stored as soon as the main task exists, before its audit row and before the first part: no part is ever taken for a
  // task of its own. The card first: a run that dies before the task's row is written waits again, and the next press
  // writes it.
  const storeMain = async (made: NonNullable<typeof main>): Promise<void> => {
    const { title, dueDate, labelIds = [] } = mainTaskPayload(payload);
    try {
      await hold({ ...payload, main: { ...payload.main, made } });
      await deps.store.addSharedTask({ issueId: made.id, askerId: row.telegramUserId, identifier: made.identifier, title: truncate(singleLine(title), 512), url: made.url, passed: { title, dueDate, labelIds }, createdAt: clock() });
    } catch (error) {
      logError(logger, error, 'shared_task_store_failed');
      unstored = true;
      again = true;
    }
  };
  if (withParts && main !== undefined && refused === null) await storeMain(main);
  if (withParts && main === undefined && refused === null) {
    const write = await writeChange(deps, row, mainTaskPayload(payload), role);
    if (write.lapsed) return { outcome: 'cancelled', end: await dropCancelled(deps, row, null, deps.lookups), results };
    const { result, ids, issueId } = write;
    if (result.state === 'done' && issueId !== undefined && result.identifier !== undefined) {
      main = { id: issueId, identifier: result.identifier, url: result.url ?? '' };
      await storeMain(main);
    }
    const logged = await logStep(deps, row, {
      step: 0,
      linearIdentifier: result.identifier ?? null,
      outcome: result.state === 'done' ? 'done' : result.state === 'unknown' ? 'unconfirmed' : 'failed',
      ...ids,
    });
    if (!logged && role === 'officer') {
      if (result.state !== 'failed') recordUnloggedOfficerChange(deps.store, deps.clock, row.telegramUserId);
      stopped = true;
    } else if (main === undefined) {
      again = retryable(result);
    }
  }
  for (let index = 0; index < payload.steps.length; index += 1) {
    if (isLeftOut(payload, index)) {
      results.push({ state: 'left_out' });
      continue;
    }
    const step = payload.steps[index]!;
    const before = made(index);
    if (before !== undefined) {
      results.push({ state: 'done', identifier: before.identifier, url: before.url });
      continue;
    }
    // Without its main task no part is made.
    if (stopped || unstored || (withParts && main === undefined && refused === null)) break;
    const own = withParts && step.action === 'create' ? partPayload(payload.askerName, step, main?.id) : stepPayload(payload.askerName, step);
    const write: Write = refused === null ? await writeChange(deps, row, own, role) : { lapsed: false, result: { state: 'failed', note: refused.note }, ids: {} };
    if (write.lapsed) {
      // Nothing of this step was sent: the run ends here, and this step is reported as not run with the rest.
      if (finished === 0 && main === undefined) {
        return { outcome: 'cancelled', end: await dropCancelled(deps, row, null, deps.lookups), results };
      }
      stopped = true;
      break;
    }
    const { result, ids } = write;
    results.push(result);
    finished += 1;
    if (withParts && retryable(result)) again = true;
    const { identifier, url } = result.state === 'done' ? result : {};
    if (withParts && main !== undefined && identifier !== undefined) {
      const steps = held.steps.map((each, at): BatchStep => (at === index && each.action === 'create' ? { ...each, made: { identifier, url: url ?? '' } } : each));
      // Should it not be stored, a run cut off sends this part again under its id, which makes nothing twice.
      await hold({ ...held, steps }).catch((error: unknown) => logError(logger, error, 'shared_part_store_failed'));
    }
    const logged = await logStep(deps, row, {
      step: index + 1,
      linearIdentifier: step.action === 'create' ? (result.identifier ?? null) : step.identifier,
      outcome: result.state === 'done' ? 'done' : result.state === 'unknown' ? 'unconfirmed' : 'failed',
      ...ids,
    });
    if (!logged && role === 'officer') {
      if (result.state !== 'failed') recordUnloggedOfficerChange(deps.store, deps.clock, row.telegramUserId);
      // With every step made there is nothing left to stop, and the card says so.
      stopped = finished < toRun || result.state !== 'done';
      again = false;
      break;
    }
    // A change Linear did not take ends the run of a list; a definite failure of one part leaves the others to be made.
    if (result.state === 'unknown' || (!withParts && result.state === 'failed' && result.note === undefined)) {
      stopped = true;
      break;
    }
    if (deps.progress !== undefined && finished % PROGRESS_EVERY_STEPS === 0 && finished < toRun) {
      const at = clock().getTime();
      if (reportedAt === null || at - reportedAt >= PROGRESS_MIN_GAP_MS) {
        reportedAt = at;
        await deps.progress(row, payload, finished);
      }
    }
  }
  const handled = results.length;
  while (results.length < payload.steps.length) results.push({ state: isLeftOut(payload, results.length) ? 'left_out' : 'not_run' });
  const ran: BatchPayload = main === undefined ? payload : { ...payload, main: { ...payload.main, made: main } };
  if (again && payload.main !== undefined) {
    const waiting: BatchPayload = {
      ...ran,
      main: { ...ran.main, tried: true },
      steps: payload.steps.map((step, index): BatchStep => {
        const { identifier, url } = results[index]!.state === 'done' ? results[index]! : {};
        return step.action === 'create' && identifier !== undefined ? { ...step, made: { identifier, url: url ?? '' } } : step;
      }),
    };
    // False when recovery ended the row meanwhile; it has then said so on the card.
    if (!(await deps.store.releasePending(row.id, waiting))) return { outcome: 'dropped', end: cardEnd({ state: 'interrupted' }), results };
    await deps.waitAgain(row, waiting);
    return { outcome: 'again', end: cardEnd({ state: 'failed' }), results };
  }
  if (stopped) {
    const end = cardEnd({ state: 'interrupted', parts: results.map((result) => result.state) });
    const { kept, shown } = await finishRow(deps, row, ran, 'interrupted', results, end);
    for (const [index, step] of payload.steps.entries()) {
      if (index < handled || isLeftOut(payload, index)) continue;
      await logStep(deps, row, { step: index + 1, linearIdentifier: step.action === 'create' ? null : step.identifier, outcome: 'interrupted' });
    }
    await deps.editCard(row, ran, 'interrupted', results, shown);
    if (!kept) await clearPayload(deps, row, end);
    return { outcome: 'interrupted', end, results };
  }
  const outcome: 'done' | 'failed' = results.every((result) => result.state === 'done' || result.state === 'left_out') ? 'done' : 'failed';
  const end = cardEnd({ state: outcome, parts: results.map((result) => result.state) });
  const { kept, shown } = await finishRow(deps, row, ran, outcome, results, end);
  await deps.editCard(row, ran, outcome, results, shown);
  if (!kept) await clearPayload(deps, row, end);
  return { outcome, end, results };
}
