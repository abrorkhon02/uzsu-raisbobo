import { createHash, randomUUID } from 'node:crypto';
import type { LookupLog } from '../access';
import type { Clock } from '../clock';
import { OFFICER_CHANGE_KINDS, OFFICER_DAILY_CHANGES, officerChangesToday, type OfficerScopes } from '../linear/officerScope';
import { LinearError, type Authorize, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { ActionLogEntry, PendingAction, Store } from '../store/types';
import type { ActionPayload, BatchPayload, BatchStep, ExecutionResult, FoundNote, LinearNote } from '../tools/actions';
import { isPeopleAction } from '../tools/peopleSchemas';

// The one owner of two rules about a confirmed Linear change: whether it may be
// written now, and under which id a new issue or comment is sent. Single cards,
// every step of a batch card, invites and every retry go through it.

/** Who may run a card: an exec, an officer for a Linear change only, or a member for the cards open to members. */
export type AskerRole = 'exec' | 'officer' | 'member';

/** An officer's Linear change refused before it is written, with the reason its card shows. */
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
 * - an officer is still linked, under the daily cap and a member of the change's current team, and a new assignee is in
 *   that team; otherwise it throws LinearRejection with the reason, also when a check cannot be made;
 * - an invite, a grant or another change of somebody's access is written only for an exec, from a private chat;
 * - the asker still holds the role the run started with. This is read last and wins over an officer's refusal: false,
 *   which the client turns into ACCESS_LAPSED.
 */
export function writeGate(deps: WriteGateDeps, row: WriteRow, change: ActionPayload, runRole: AskerRole): Authorize {
  return async () => {
    if ((change.kind === 'linear_invite' || isPeopleAction(change)) && (runRole !== 'exec' || row.chatId <= 0)) return false;
    const refusal = runRole === 'officer' ? await officerRefusal(deps, row, change) : null;
    if ((await deps.role()) !== runRole) return false;
    if (refusal !== null) {
      deps.logger.info({ event: 'officer_action_refused', kind: change.kind, note: refusal }, 'officer action refused');
      throw new LinearRejection(refusal);
    }
    return true;
  };
}

/** Why an officer's change may not be written now, read past every cache; null when it may. A check that fails refuses. */
async function officerRefusal(deps: WriteGateDeps, row: WriteRow, change: ActionPayload): Promise<LinearNote | null> {
  const { officers, linear, store, clock, logger } = deps;
  try {
    if (officers === undefined || !OFFICER_CHANGE_KINDS.includes(change.kind)) return 'team';
    const scope = await officers.forTelegram(row.telegramUserId, { fresh: true });
    if (scope === null) return 'unlinked';
    if ((await officerChangesToday(store, clock, row.telegramUserId, { excludeId: row.id, countRunning: false })) >= OFFICER_DAILY_CHANGES) return 'limit';
    let teamId: string;
    let assigneeId: string | null | undefined;
    if (change.kind === 'create_issue') {
      teamId = change.teamId;
      assigneeId = change.assigneeId;
    } else if ('issueId' in change) {
      const issue = await linear.getIssue(change.issueId);
      if (issue === null) return 'team';
      teamId = issue.team.id;
      assigneeId = change.kind === 'assign' || change.kind === 'update_issue' ? change.assigneeId : undefined;
    } else {
      return 'team';
    }
    if (!scope.teamIds.has(teamId)) return 'team';
    if (typeof assigneeId === 'string' && !(await linear.teamMembers(teamId)).some((member) => member.id === assigneeId)) return 'assignee';
    return null;
  } catch (error) {
    logError(logger, error, 'officer_check_failed');
    return 'unchecked';
  }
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
 * The ids the audit row of a failed change carries. A failed row with an id closes that id (`Store.openWriteId`), so it
 * is named only when Linear refused the create and holds nothing under it. Any other failure (a check that refused, a
 * rate limit, a store error) says nothing about an earlier send under the id, which stays open.
 */
export function failedIds(ids: WriteIds, error: unknown): WriteIds {
  return error instanceof LinearError && error.notLanded ? ids : {};
}
