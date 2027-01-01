import { createHash, randomUUID } from 'node:crypto';
import type { LookupLog } from '../access';
import type { Clock } from '../clock';
import { OFFICER_CHANGE_KINDS, type OfficerScopes } from '../linear/officerScope';
import type { ChangeTarget, TeamAccess } from '../linear/teamAccess';
import { LinearError, type Authorize, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { ActionLogEntry, PendingAction, Store } from '../store/types';
import { stepPayload, type ActionPayload, type BatchPayload, type BatchStep, type ExecutionResult, type FoundNote, type LinearNote } from '../tools/actions';
import { isPeopleAction } from '../tools/peopleSchemas';

// The one owner of two rules about a confirmed Linear change: whether it may be
// written now, and under which id a new issue or comment is sent. Single cards,
// every step of a batch card, invites and every retry go through it.

/** Who may run a card: an exec, an officer for a Linear change only, or a member for the cards open to members, a Linear change in their own teams among them. */
export type AskerRole = 'exec' | 'officer' | 'member';

/** A Linear change refused before it is written, with the reason its card shows. */
export class LinearRejection extends Error {
  constructor(readonly note: LinearNote) {
    super(`linear card rejected: ${note}`);
  }
}

/** Whose change is written, and where it was asked for: the fields of a card's row the checks read. A write without a card gives them itself. */
export type WriteRow = Pick<PendingAction, 'id' | 'telegramUserId' | 'chatId'>;

/** What the checks before a write read. */
export interface WriteGateDeps {
  officers?: OfficerScopes | undefined;
  teamAccess: TeamAccess;
  linear: LinearClient;
  store: Store;
  clock: Clock;
  logger: Logger;
  /** The role the asker holds for this card right now, asked of Telegram past every cache. */
  role: () => Promise<AskerRole | null>;
  /** Whether a lookup of the last `role` failed, so that a refusal by it is not proven. */
  lookups: LookupLog;
}

/**
 * Whether this change of this card may be written now. The Linear client asks it as the last step before every send of
 * a mutation, each retry included, and a run asks it before a change starts. All of it is read fresh each time:
 *
 * - the change's current team is one of the asker's, or the task is assigned to them (`TeamAccess`), and an officer or
 *   a member is still linked and gives a task only to a member of its team; who has a task is changed by
 *   somebody in its team alone, and a member's change asked for in a group touches only teams that the group may be
 *   shown, by the team the task lies in then (`TeamAccess.mayChange`); otherwise it throws
 *   LinearRejection with the reason, also when a check cannot be made;
 * - an invite, a grant or another change of somebody's access is written only for an exec, from a private chat;
 * - the asker still holds the role the run started with. This is read last and wins over such a refusal: false,
 *   which the client turns into ACCESS_LAPSED.
 */
export function writeGate(deps: WriteGateDeps, row: WriteRow, change: ActionPayload, runRole: AskerRole): Authorize {
  return async () => {
    if ((change.kind === 'linear_invite' || isPeopleAction(change)) && (runRole !== 'exec' || row.chatId <= 0)) return false;
    const refusal = await changeRefusal(deps, row, change, runRole);
    if ((await deps.role()) !== runRole) return false;
    if (refusal !== null) {
      deps.logger.info({ event: 'linear_change_refused', kind: change.kind, role: runRole, note: refusal }, 'linear change refused');
      throw new LinearRejection(refusal);
    }
    return true;
  };
}

/** The tasks and teams a card is about; none for one that touches no task. Every kind by name, so that a new one is decided here before it compiles. */
function targetsOf(change: ActionPayload): readonly ChangeTarget[] {
  switch (change.kind) {
    case 'create_issue':
      return [{ teamId: change.teamId, parentId: change.parentId }];
    case 'assign':
    case 'update_issue':
      return [{ issueId: change.issueId, reassigns: change.assigneeId !== undefined }];
    case 'set_due_date':
    case 'set_state':
    case 'add_comment':
    case 'remind_task':
      return [{ issueId: change.issueId }];
    case 'delete_tasks':
      return change.tasks.map(({ issueId }) => ({ issueId }));
    case 'linear_batch':
      return change.steps.flatMap((step) => targetsOf(stepPayload(change.askerName, step)));
    // The press reads them again as the asker sees Linear then, and leaves out what is not there.
    case 'status_round':
      return change.issues.map(({ identifier }) => ({ key: identifier }));
    case 'linear_invite':
    case 'linear_remove':
    case 'linear_suspend':
    case 'linear_reactivate':
    case 'linear_cancel_invite':
    case 'save_fact':
    case 'forget_message':
    case 'update_person':
    case 'notion_create_page':
    case 'notion_append':
    case 'notion_remove_text':
    case 'notion_change_text':
    case 'notion_update_property':
    case 'create_poll':
    case 'close_poll':
    case 'pin_message':
    case 'unpin_message':
    case 'chat_reminder':
    case 'save_routine':
    case 'ask_people':
    case 'withdraw_question':
    case 'person_left':
    case 'invite_person':
    case 'change_invite':
    case 'send_idea':
    case 'meeting_create':
    case 'meeting_update':
    case 'meeting_cancel':
      return [];
  }
}

/** The teams a card about a person names, itself or by its tasks. The right to its change is another one (`peopleRight`). */
const teamsNamed = (change: ActionPayload): string[] =>
  isPeopleAction(change) ? change.places.flatMap((place) => ('tasks' in place ? (place.tasks.teamIds ?? []) : 'teamNames' in place ? (place.teamIds ?? []) : [])) : [];

/** Whether every task and team this card is about is still open to whoever asked for it, so that what it says may be shown to them again. A task Linear does not hold shuts nothing. */
export async function cardInTeams({ linear, teamAccess }: Pick<WriteGateDeps, 'linear' | 'teamAccess'>, row: Pick<WriteRow, 'telegramUserId' | 'chatId'>, change: ActionPayload, options: { fresh?: boolean } = {}): Promise<boolean> {
  const targets = targetsOf(change);
  const named = teamsNamed(change);
  if (targets.length === 0 && named.length === 0) return true;
  const teamIds = await teamAccess.teamsOf(row.telegramUserId, options);
  if (teamIds === null) return true;
  if (named.some((id) => !teamIds.has(id)) || targets.some((target) => 'teamId' in target && !teamIds.has(target.teamId))) return false;
  const ids = [...new Set(targets.flatMap((target) => ('teamId' in target ? (target.parentId ?? []) : 'issueId' in target ? target.issueId : [])))];
  const byKey = await Promise.all(targets.flatMap((target) => ('key' in target ? [linear.getIssue(target.key)] : [])));
  const issues = [...(ids.length === 0 ? [] : await linear.listIssuesOrRemoved(ids)), ...byKey.filter((issue) => issue !== null)];
  return (await Promise.all(issues.map((issue) => teamAccess.maySee(row.telegramUserId, row.chatId, issue)))).every((open) => open);
}

/** Why a change may not be written now, read past every cache; null when it may. A check that fails refuses. */
async function changeRefusal(deps: WriteGateDeps, row: WriteRow, change: ActionPayload, role: AskerRole): Promise<LinearNote | null> {
  const { officers, teamAccess, logger } = deps;
  const targets = targetsOf(change);
  try {
    if (role !== 'exec') {
      if (officers === undefined || !OFFICER_CHANGE_KINDS.includes(change.kind) || targets.length === 0) return 'team';
      const linked = role === 'officer' ? (await officers.forTelegram(row.telegramUserId, { fresh: true })) !== null : await teamAccess.hasAccount(row.telegramUserId, { fresh: true });
      if (!linked) return await noAccount(deps, row);
    }
    // Before the team of the task, which is read last: a task moved meanwhile is not written to.
    const given = role === 'exec' ? null : await newPerson(deps, change);
    for (const each of targets) {
      const target = given === null || !('issueId' in each) ? each : { ...each, inTeam: given.teamId };
      // What a member's tools show and propose in a group is held to its teams, so their press is too.
      if (await teamAccess.mayChange(row.telegramUserId, row.chatId, target, { asShown: role === 'member' })) continue;
      if (!(await teamAccess.hasAccount(row.telegramUserId))) return await noAccount(deps, row);
      return role === 'member' && row.chatId < 0 ? 'group' : 'team';
    }
    return given === null || given.member ? null : 'assignee';
  } catch (error) {
    logError(logger, error, 'linear_check_failed');
    return 'unchecked';
  }
}

/** What is said to somebody without a Linear account: whether theirs is gone, or none is linked to them. */
const noAccount = async ({ teamAccess }: WriteGateDeps, row: WriteRow): Promise<LinearNote> => ((await teamAccess.accountGone(row.telegramUserId)) ? 'account_gone' : 'unlinked');

/** Whom a change gives the task to: the team it lies in, and whether they are a member there, which an officer and a member need; null when it gives it to nobody. */
async function newPerson({ linear }: WriteGateDeps, change: ActionPayload): Promise<{ teamId: string | undefined; member: boolean } | null> {
  const assigneeId = change.kind === 'create_issue' || change.kind === 'assign' || change.kind === 'update_issue' ? change.assigneeId : undefined;
  if (typeof assigneeId !== 'string') return null;
  const teamId = change.kind === 'create_issue' ? change.teamId : 'issueId' in change ? (await linear.getIssue(change.issueId))?.team.id : undefined;
  return { teamId, member: teamId !== undefined && (await linear.teamMembers(teamId)).some((member) => member.id === assigneeId) };
}

/** How long a new issue or comment whose outcome is open keeps its id for the same request made again. */
export const OPEN_WRITE_MS = 24 * 60 * 60 * 1000;

/** The payload with an id for every new issue and comment in it, made when the card is proposed and so before any attempt. */
export function withWriteIds(payload: ActionPayload): ActionPayload {
  switch (payload.kind) {
    case 'create_issue':
    case 'add_comment':
      return { ...payload, writeId: randomUUID() };
    case 'linear_batch':
      return {
        ...payload,
        ...(payload.main === undefined ? {} : { main: { ...payload.main, writeId: randomUUID() } }),
        steps: payload.steps.map((step): BatchStep => (step.action === 'update' ? step : { ...step, writeId: randomUUID() })),
      } satisfies BatchPayload;
    default:
      return payload;
  }
}

/** The hash of what a new issue or comment holds; null for any other change. Equal content gives an equal key, on a single card or in a batch. */
function writeKeyOf(change: ActionPayload): string | null {
  const content =
    change.kind === 'create_issue'
      ? ['issue', change.teamId, change.title, change.description, change.sourceUrl ?? null, change.assigneeId, change.dueDate, change.priority ?? 0, change.labelIds ?? [], ...(change.parentId === undefined ? [] : [change.parentId])]
      : change.kind === 'add_comment'
        ? ['comment', change.issueId, change.body]
        : null;
  return content === null ? null : createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** The ids an audit row carries for a new issue or comment. */
export type WriteIds = Pick<ActionLogEntry, 'writeId' | 'writeKey'>;

/**
 * The id a new issue or comment is sent with: the one of the asker's same request whose outcome is still open, so a
 * repeat cannot create a second one, else the card's own. Empty for a change that creates nothing. Rejects when the
 * store cannot tell.
 */
export async function writeIdsFor(deps: { store: Store; clock: Clock }, row: PendingAction, change: ActionPayload): Promise<WriteIds> {
  const writeKey = writeKeyOf(change);
  if (writeKey === null) return {};
  const since = new Date(deps.clock().getTime() - OPEN_WRITE_MS);
  const open = await deps.store.openWriteId({ telegramUserId: row.telegramUserId, writeKey, since });
  const own = change.kind === 'create_issue' || change.kind === 'add_comment' ? change.writeId : undefined;
  return { writeId: open ?? own ?? randomUUID(), writeKey };
}

/**
 * What a card says of a new issue or comment that was sent under the open id of an earlier request with the same
 * content and found in Linear; undefined when it was made now, or found under the card's own id. An earlier request is
 * credited only when Linear refused this send: when its answer was lost, this send may have made it.
 */
export function foundNote(change: ActionPayload, ids: WriteIds, result: Pick<ExecutionResult, 'found'>): FoundNote | undefined {
  if (result.found === undefined || (change.kind !== 'create_issue' && change.kind !== 'add_comment')) return undefined;
  if (change.writeId === undefined || ids.writeId === change.writeId) return undefined;
  return result.found === 'refused' ? 'already' : 'in_linear';
}

/**
 * What a card may tell of a new issue that was found in Linear: its key and page only when the team it lies in now is one
 * the asker may see, in a group one that the group may be shown too, else that it is there and no more. The card's own
 * issue, still in the team the card names, is told like a new one. A failed read tells no key.
 */
export async function toldOfFound({ linear, teamAccess, logger }: Pick<WriteGateDeps, 'linear' | 'teamAccess' | 'logger'>, row: WriteRow, change: ActionPayload, ids: WriteIds, result: ExecutionResult): Promise<ExecutionResult> {
  if (change.kind !== 'create_issue' || result.found === undefined) return result;
  try {
    const issue = result.issueId === undefined ? null : await linear.getIssue(result.issueId);
    const own = ids.writeId === change.writeId && issue?.team.id === change.teamId;
    if (issue !== null && (own || (await teamAccess.maySee(row.telegramUserId, row.chatId, issue, { asShown: true })))) return result;
  } catch (error) {
    logError(logger, error, 'found_issue_check_failed');
  }
  return { identifier: null, found: result.found };
}

/**
 * The ids the audit row of a failed change carries. A failed row with an id closes that id (`Store.openWriteId`), so it
 * is named only when Linear refused the create and holds nothing under it. Any other failure (a check that refused, a
 * rate limit, a store error) says nothing about an earlier send under the id, which stays open.
 */
export function failedIds(ids: WriteIds, error: unknown): WriteIds {
  return error instanceof LinearError && error.notLanded ? ids : {};
}
