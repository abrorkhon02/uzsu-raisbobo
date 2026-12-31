import { KeyedLock } from '../keyedLock';
import { accountRight, inviteCancelRight, type PeopleFactsDeps } from '../linear/peopleFacts';
import type { TeamAccess } from '../linear/teamAccess';
import { LinearError, refusedByLinear, type Authorize, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { ExecutionResult } from '../tools/actions';
import { InviteTargetsFailed } from '../tools/actions';
import type { PeoplePlaceResult, PlaceReason } from '../tools/peopleCards';
import { MAX_COUNTED_TASKS, type PeoplePayload, type PeoplePlaceStep } from '../tools/peopleSchemas';

// The press of a card that takes somebody's Linear access away or gives it back. Places run one after another, each
// checked anew right before its send; one that is refused or fails does not stop the others.

/** One press at a time in the whole process: two at once could each find the other's person active and suspend both. */
const peopleLock = new KeyedLock();

export interface PeoplePressDeps {
  linear: LinearClient;
  facts: PeopleFactsDeps;
  /** Whose tasks the asker reaches: the result counts no others. */
  teamAccess: Pick<TeamAccess, 'linearFor'>;
  logger: Logger;
  askerId: number;
  /** Whether the asker still has the access the run started with, read last before every send. */
  gate: Authorize;
  /** Writes the audit row of one place. */
  record: (place: PeoplePlaceStep, result: PeoplePlaceResult) => Promise<unknown>;
}

/** A place the fresh check refused, with nothing sent. */
export class PlaceRefused extends Error {
  constructor(readonly reason: PlaceReason) {
    super(`refused: ${reason}`);
  }
}

export function runPeopleCard(deps: PeoplePressDeps, payload: PeoplePayload): Promise<ExecutionResult> {
  return peopleLock.run('people', () => runPlaces(deps, payload));
}

async function runPlaces(deps: PeoplePressDeps, payload: PeoplePayload): Promise<ExecutionResult> {
  const results: PeoplePlaceResult[] = [];
  let first: unknown = null;
  let lapsed = false;
  for (const place of payload.places) {
    let result: PeoplePlaceResult;
    if (lapsed) result = { target: 'place', name: place.workspace, outcome: 'failed', reason: 'lapsed' };
    else {
      try {
        result = { target: 'place', name: place.workspace, outcome: 'done', ...(await runPlace(deps, payload, place)) };
      } catch (error) {
        if (error instanceof LinearError && error.code === 'ACCESS_LAPSED') {
          // Before the first place nothing is written or recorded: the card ends like any other lapsed press.
          if (results.length === 0) throw error;
          lapsed = true;
        } else if (!(error instanceof PlaceRefused)) logError(deps.logger, error, 'linear_people_failed');
        first ??= error;
        result = { target: 'place', name: place.workspace, ...ended(error) };
      }
    }
    results.push(result);
    await deps.record(place, result);
    deps.logger.info({ event: 'linear_people_place', kind: payload.kind, action: place.do, workspace: place.workspace, outcome: result.outcome, ...(result.reason === undefined ? {} : { reason: result.reason }) }, 'linear access change');
  }
  if (results.every(({ outcome }) => outcome === 'failed' || outcome === 'unconfirmed')) throw new InviteTargetsFailed(results, first);
  return { identifier: null, targets: results };
}

function ended(error: unknown): Pick<PeoplePlaceResult, 'outcome' | 'reason'> {
  if (error instanceof PlaceRefused) return { outcome: error.reason === 'already_suspended' || error.reason === 'already_active' ? 'already' : 'failed', reason: error.reason };
  if (!(error instanceof LinearError)) return { outcome: 'failed', reason: 'unchecked' };
  if (error.mayHaveWritten) return { outcome: 'unconfirmed' };
  if (error.code === 'ACCESS_LAPSED') return { outcome: 'failed', reason: 'lapsed' };
  if (error.code === 'NOT_FOUND') return { outcome: 'failed', reason: 'gone' };
  return { outcome: 'failed', reason: refusedByLinear(error) ? 'by_linear' : 'unchecked' };
}

async function runPlace(deps: PeoplePressDeps, { email }: PeoplePayload, place: PeoplePlaceStep): Promise<Pick<PeoplePlaceResult, 'tasksLeft'>> {
  // The last thing before every send, a repeated one included: the account as it is now, the right to touch it, and then the asker's access.
  const authorize: Authorize = async () => {
    const reason = await refusalNow(deps, email, place);
    if (!(await deps.gate())) return false;
    if (reason !== null) throw new PlaceRefused(reason);
    return true;
  };
  switch (place.do) {
    case 'remove':
      await deps.linear.removeTeamMembership(place.membershipId, authorize);
      return tasksLeft(deps, place.accountId, place.teamId);
    case 'suspend':
      await deps.linear.suspendAccount(place.accountId, authorize);
      return tasksLeft(deps, place.accountId);
    case 'reactivate':
      await deps.linear.reactivateAccount(place.accountId, authorize);
      return {};
    case 'cancel_invite':
      await deps.linear.cancelInvite(place.inviteId, authorize);
      return {};
  }
}

async function refusalNow({ facts, askerId }: PeoplePressDeps, email: string, place: PeoplePlaceStep): Promise<PlaceReason | null> {
  if (place.do === 'cancel_invite') {
    const right = await inviteCancelRight(facts, askerId, { id: place.inviteId, email });
    return right.allowed ? null : right.reason;
  }
  const { right, account } = await accountRight(facts, askerId, place.do === 'remove' ? { kind: 'remove', membershipId: place.membershipId } : { kind: place.do }, place.accountId);
  if (account !== null) {
    if (account.email.toLowerCase() !== email.toLowerCase()) return 'changed';
    if (place.do === 'remove' && account.memberships.some(({ id, team }) => id === place.membershipId && team.id !== place.teamId)) return 'changed';
    if (place.do === 'suspend' && place.lastTeams !== undefined && account.memberships.some(({ team }) => !place.lastTeams!.some(({ id }) => id === team.id))) return 'other_team';
  }
  return right.allowed ? null : right.reason;
}

/** The open tasks the person still has there, of those the asker may see; nothing when they cannot be read, since the change itself is made. */
async function tasksLeft({ teamAccess, askerId, logger }: PeoplePressDeps, accountId: string, teamId?: string): Promise<Pick<PeoplePlaceResult, 'tasksLeft'>> {
  try {
    const { linear } = await teamAccess.linearFor(askerId, askerId);
    return { tasksLeft: (await linear.listIssues({ assigneeId: accountId, openOnly: true, limit: MAX_COUNTED_TASKS + 1, ...(teamId === undefined ? {} : { teamId }) })).length };
  } catch (error) {
    logError(logger, error, 'linear_people_tasks_failed');
    return {};
  }
}
