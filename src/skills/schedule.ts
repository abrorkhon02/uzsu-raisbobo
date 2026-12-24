import type { Access } from '../access';
import { answerTurn, type AnswerTurnDeps } from '../bot/answerTurn';
import type { AnswerDelivery, DeliveryResult } from '../bot/answerDelivery';
import { wentOut } from '../bot/scheduledAnswer';
import { chatUnreachable } from '../chatReminders';
import { logError } from '../logger';
import { dayAndTime, nextRun } from './due';
import { SCHEDULE_CLAIM_LEASE_MS, type SkillSchedule } from './types';

// The skills that run by themselves: what is due is asked as its person would ask it in the private chat, and the answer
// goes there. Logs carry the event, the outcome and counts, never whose skill it is, its name or a word of it.

export const SCHEDULE_TICK_MS = 60 * 1000;
/** A date this long past (the bot was down) is skipped without a word. */
export const SCHEDULE_OVERDUE_MS = 6 * 60 * 60 * 1000;
/** Runs begun for one date before it counts as failed: a restart or a failed lookup ends a run without an outcome. */
export const SCHEDULE_MAX_ATTEMPTS = 3;
/** Dates in a row without an answer after which the schedule is paused. */
export const SCHEDULE_MAX_FAILURES = 3;
/** Runs at one time, so that a full Monday morning neither waits for one person nor takes the model from everyone else. */
const AT_ONCE = 3;

export interface ScheduleTickDeps {
  answer: AnswerTurnDeps & { access: Pick<Access, 'provenTier'> };
  delivery: Pick<AnswerDelivery, 'deliver'>;
}

type Outcome = 'sent' | 'skipped_overdue' | 'skipped_access_unknown' | 'retry' | 'failed' | 'paused' | 'paused_chat_unreachable' | 'off_no_access' | 'dropped';

/** One tick: runs what is due, a few at once. A run put off waits for the next tick, and with it whatever is still due. */
export async function runScheduleTick(deps: ScheduleTickDeps): Promise<Outcome[]> {
  const { store, clock } = deps.answer;
  const outcomes: Outcome[] = [];
  while (!outcomes.includes('retry')) {
    const due = await store.schedules.claimDue(clock(), AT_ONCE);
    if (due.length === 0) break;
    outcomes.push(...(await Promise.all(due.map((schedule) => run(deps, schedule)))));
  }
  return outcomes;
}

async function run(deps: ScheduleTickDeps, schedule: SkillSchedule): Promise<Outcome> {
  const { logger } = deps.answer;
  let outcome: Outcome;
  try {
    outcome = await runOne(deps, schedule, schedule.claimedAt!);
  } catch (error) {
    // The claim stays and runs out: whatever failed here is a store that could not be reached.
    logError(logger, error, 'skill_schedule_failed');
    outcome = 'retry';
  }
  logger.info({ event: 'skill_schedule', outcome, attempts: schedule.attempts, failures: schedule.failures }, 'scheduled skill');
  return outcome;
}

async function runOne(deps: ScheduleTickDeps, schedule: SkillSchedule, claimedAt: Date): Promise<Outcome> {
  const { answer, delivery } = deps;
  const { access, store, clock } = answer;
  const { skillId, userId, name, days, minuteOfDay, failures } = schedule;
  const now = clock();
  const next = nextRun(days, minuteOfDay, now);
  const settle = (outcome: { failures: number; off?: 'failed' | 'silent' }): Promise<boolean> => store.schedules.settle(skillId, claimedAt, { dueAt: next, ...outcome });
  const say = (text: string): Promise<DeliveryResult> => delivery.deliver({ audience: { kind: 'private', userId, rank: 'exec' }, payload: { kind: 'text', text } });

  const failed = async (): Promise<Outcome> => {
    const paused = failures + 1 >= SCHEDULE_MAX_FAILURES;
    if (!(await settle({ failures: failures + 1, ...(paused ? { off: 'failed' as const } : {}) }))) return 'dropped';
    await say(paused ? `/${name} did not run ${SCHEDULE_MAX_FAILURES} times in a row, so it is paused. Tell me when it should run again.` : `/${name} did not run today. Next try ${dayAndTime(next, minuteOfDay)}.`);
    return paused ? 'paused' : 'failed';
  };
  const again = async (): Promise<Outcome> => {
    if (schedule.attempts >= SCHEDULE_MAX_ATTEMPTS) return failed();
    await store.schedules.release(skillId, claimedAt);
    return 'retry';
  };
  /** The person's access, read from Telegram now: null when the lookup failed. */
  const tierNow = () => access.provenTier(userId, { fresh: true });
  /** A failed lookup proves nothing: it neither counts against the skill nor switches it off, and nobody unproven is written to. */
  const accessUnknown = async (): Promise<Outcome> => ((await settle({ failures })) ? 'skipped_access_unknown' : 'dropped');
  const offWithoutAccess = async (): Promise<Outcome> => ((await settle({ failures, off: 'silent' })) ? 'off_no_access' : 'dropped');

  if (now.getTime() - schedule.dueAt.getTime() > SCHEDULE_OVERDUE_MS) return (await settle({ failures })) ? 'skipped_overdue' : 'dropped';
  // More claims than attempts: the runs before this one ended with the process.
  if (schedule.attempts > SCHEDULE_MAX_ATTEMPTS) return failed();
  const tier = await tierNow();
  if (tier === null) return schedule.attempts >= SCHEDULE_MAX_ATTEMPTS ? accessUnknown() : again();
  if (tier.kind !== 'exec') return offWithoutAccess();

  let sent: DeliveryResult | undefined;
  let dropped = false;
  const result = await answerTurn(answer, {
    userId,
    conversationId: null,
    senderName: tier.person.name,
    text: `/${name}`,
    scheduled: {
      skillId,
      deliver: async (request) => {
        // From here the date is over, whatever becomes of the process: an answer never comes twice.
        dropped = clock().getTime() - claimedAt.getTime() >= SCHEDULE_CLAIM_LEASE_MS || !(await store.schedules.advance(skillId, claimedAt, next));
        return dropped ? null : (sent = await delivery.deliver(request));
      },
    },
  });
  if (dropped) return 'dropped';
  if (sent !== undefined && wentOut(sent)) {
    await settle({ failures: 0 });
    return 'sent';
  }
  if (sent?.state === 'failed' && chatUnreachable(sent.error)) return (await settle({ failures, off: 'failed' })) ? 'paused_chat_unreachable' : 'dropped';
  if (sent?.state === 'refused' || result.kind === 'refused' || result.kind === 'busy') {
    const left = await tierNow();
    if (left === null && (sent !== undefined || schedule.attempts >= SCHEDULE_MAX_ATTEMPTS)) return accessUnknown();
    if (left !== null && left.kind !== 'exec') return offWithoutAccess();
  }
  if (result.kind === 'failed') logError(answer.logger, result.error, 'skill_schedule_failed');
  // Nothing was handed over (the model is down, a limit, a skill renamed meanwhile), so the date is not over yet.
  return sent === undefined ? again() : failed();
}
