import type { Access } from '../access';
import { answerTurn, type AnswerTurnDeps } from '../bot/answerTurn';
import type { AnswerDelivery, DeliveryResult } from '../bot/answerDelivery';
import { wentOut } from '../bot/scheduledAnswer';
import { chatUnreachable } from '../chatReminders';
import { logError } from '../logger';
import { dayAndTime, nextRun } from './due';
import { ROUTINE_CLAIM_LEASE_MS, type Routine } from './types';

// The routines: what is due is asked as its person would ask it in the private chat, and the answer goes there. Logs carry
// the event, the outcome and counts, never whose routine it is, its title or a word of it.

export const SCHEDULE_TICK_MS = 60 * 1000;
/** A date this long past (the bot was down) is skipped without a word. */
export const SCHEDULE_OVERDUE_MS = 6 * 60 * 60 * 1000;
/** Runs begun for one date, a claim's lease apart, before it counts as failed: a restart or a failed lookup ends a run without an outcome. */
export const SCHEDULE_MAX_ATTEMPTS = 3;
/** Dates in a row without an answer after which the routine is paused. */
export const SCHEDULE_MAX_FAILURES = 3;
/** Runs at one time, so that a full Monday morning neither waits for one person nor takes the model from everyone else. */
const AT_ONCE = 3;
/** How long a stop waits for what is under way, and then again for the answers already on their way out. PM2 kills the process after 30 seconds. */
export const ROUTINES_STOP_MS = 5000;

export interface RoutineRunnerDeps {
  answer: AnswerTurnDeps & { access: Pick<Access, 'provenTier'> };
  delivery: Pick<AnswerDelivery, 'deliver'>;
}

type Outcome = 'sent' | 'silent' | 'skipped_overdue' | 'skipped_access_unknown' | 'retry' | 'failed' | 'paused' | 'paused_chat_unreachable' | 'off_no_access' | 'dropped' | 'stopped';

export interface RoutineRunner {
  /** Runs what is due, a few at once. A run put off keeps its claim, so its next attempt comes when the lease is over. */
  tick(): Promise<Outcome[]>;
  /**
   * Claims nothing more and waits up to `waitMs` for the runs under way. After that no answer starts going out: its date
   * stays due and the next process takes it when the claim runs out. An answer on its way out gets `waitMs` more.
   */
  stop(waitMs?: number): Promise<void>;
}

/** Whether the process is ending: `asked` claims nothing more, `closed` lets nothing out any more. */
interface Ending {
  asked: boolean;
  closed: boolean;
}

/** One run. `sending`: its date is over, and what follows from it is under way. */
interface Run {
  sending: boolean;
}

export function routineRunner(deps: RoutineRunnerDeps): RoutineRunner {
  const { store, clock } = deps.answer;
  const ending: Ending = { asked: false, closed: false };
  const running = new Map<Run, Promise<Outcome>>();

  function begin(routine: Routine): Promise<Outcome> {
    const state: Run = { sending: false };
    const outcome = run(deps, ending, state, routine).finally(() => running.delete(state));
    running.set(state, outcome);
    return outcome;
  }

  return {
    async tick() {
      const outcomes: Outcome[] = [];
      while (!ending.asked) {
        const due = await store.routines.claimDue(clock(), AT_ONCE);
        // Claimed while the process was asked to end: the claims run out like those of a run cut short.
        if (due.length === 0 || ending.asked) break;
        outcomes.push(...(await Promise.all(due.map(begin))));
      }
      return outcomes;
    },

    async stop(waitMs = ROUTINES_STOP_MS) {
      ending.asked = true;
      await within(waitMs, [...running.values()]);
      ending.closed = true;
      await within(waitMs, [...running].flatMap(([state, outcome]) => (state.sending ? [outcome] : [])));
    },
  };
}

async function within(ms: number, runs: readonly Promise<unknown>[]): Promise<void> {
  if (runs.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled(runs), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

async function run(deps: RoutineRunnerDeps, ending: Ending, state: Run, routine: Routine): Promise<Outcome> {
  const { logger } = deps.answer;
  let outcome: Outcome;
  try {
    outcome = await runOne(deps, ending, state, routine, routine.claimedAt!);
  } catch (error) {
    // The claim stays and runs out: whatever failed here is a store that could not be reached.
    logError(logger, error, 'skill_schedule_failed');
    outcome = 'retry';
  }
  logger.info({ event: 'skill_schedule', outcome, attempts: routine.attempts, failures: routine.failures }, 'routine');
  return outcome;
}

async function runOne(deps: RoutineRunnerDeps, ending: Ending, state: Run, routine: Routine, claimedAt: Date): Promise<Outcome> {
  const { answer, delivery } = deps;
  const { access, store, clock } = answer;
  const { id, userId, skill, title, days, minuteOfDay, failures } = routine;
  const named = skill === null ? `"${title}"` : `/${skill.name}`;
  const now = clock();
  const next = nextRun(days, minuteOfDay, now);
  const settle = (outcome: { failures: number; off?: 'failed' | 'silent' }): Promise<boolean> => store.routines.settle(id, claimedAt, { dueAt: next, ...outcome });
  const say = (text: string): Promise<DeliveryResult> => delivery.deliver({ audience: { kind: 'private', userId, rank: 'exec' }, payload: { kind: 'text', text } });

  const failed = async (): Promise<Outcome> => {
    // An ending process breaks a run off, which is no failure of it; the next one says what is to say.
    if (ending.asked && !state.sending) return 'stopped';
    state.sending = true;
    const paused = failures + 1 >= SCHEDULE_MAX_FAILURES;
    if (!(await settle({ failures: failures + 1, ...(paused ? { off: 'failed' as const } : {}) }))) return 'dropped';
    await say(paused ? `${named} did not run ${SCHEDULE_MAX_FAILURES} times in a row, so it is paused. Tell me when it should run again.` : `${named} did not run today. Next try ${dayAndTime(next, minuteOfDay)}.`);
    return paused ? 'paused' : 'failed';
  };
  /** The claim stays, and its lease keeps the next attempt away for as long. */
  const again = async (): Promise<Outcome> => (routine.attempts >= SCHEDULE_MAX_ATTEMPTS ? failed() : 'retry');
  /** The person's access, read from Telegram now: null when the lookup failed. */
  const tierNow = () => access.provenTier(userId, { fresh: true });
  /** A failed lookup proves nothing: it neither counts against the routine nor switches it off, and nobody unproven is written to. */
  const accessUnknown = async (): Promise<Outcome> => ((await settle({ failures })) ? 'skipped_access_unknown' : 'dropped');
  const offWithoutAccess = async (): Promise<Outcome> => ((await settle({ failures, off: 'silent' })) ? 'off_no_access' : 'dropped');

  if (now.getTime() - routine.dueAt.getTime() > SCHEDULE_OVERDUE_MS) return (await settle({ failures })) ? 'skipped_overdue' : 'dropped';
  // More claims than attempts: the runs before this one ended with the process.
  if (routine.attempts > SCHEDULE_MAX_ATTEMPTS) return failed();
  const tier = await tierNow();
  if (tier === null) return routine.attempts >= SCHEDULE_MAX_ATTEMPTS ? accessUnknown() : again();
  if (tier.kind !== 'exec') return offWithoutAccess();

  let sent: DeliveryResult | undefined;
  let dropped = false;
  let stopped = false;
  const result = await answerTurn(answer, {
    userId,
    conversationId: null,
    senderName: tier.person.name,
    text: skill === null ? routine.text : `/${skill.name}`,
    scheduled: {
      skillId: skill?.id ?? null,
      dueAt: routine.dueAt,
      quiet: routine.quiet,
      deliver: async (request) => {
        if (ending.closed) {
          stopped = true;
          return null;
        }
        state.sending = true;
        // From here the date is over, whatever becomes of the process: an answer never comes twice.
        dropped = clock().getTime() - claimedAt.getTime() >= ROUTINE_CLAIM_LEASE_MS || !(await store.routines.advance(id, claimedAt, next));
        return dropped ? null : (sent = await delivery.deliver(request));
      },
    },
  });
  if (stopped) return 'stopped';
  if (dropped) return 'dropped';
  // Nothing to tell is a good run: its date is over.
  if (result.kind === 'answered' && result.silent === true) {
    state.sending = true;
    return (await settle({ failures: 0 })) ? 'silent' : 'dropped';
  }
  if (sent !== undefined && wentOut(sent)) {
    await settle({ failures: 0 });
    return 'sent';
  }
  if (sent?.state === 'failed' && chatUnreachable(sent.error)) return (await settle({ failures, off: 'failed' })) ? 'paused_chat_unreachable' : 'dropped';
  if (sent?.state === 'refused' || result.kind === 'refused' || result.kind === 'busy') {
    const left = await tierNow();
    if (left === null && (sent !== undefined || routine.attempts >= SCHEDULE_MAX_ATTEMPTS)) return accessUnknown();
    if (left !== null && left.kind !== 'exec') return offWithoutAccess();
  }
  if (result.kind === 'failed') logError(answer.logger, result.error, 'skill_schedule_failed');
  // Nothing was handed over (the model is down, a limit, a skill renamed meanwhile), so the date is not over yet.
  return sent === undefined ? again() : failed();
}
