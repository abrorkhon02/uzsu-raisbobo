import type { Clock } from '../clock';
import { statusToolVerbs, statusVerbs, workNotes, workStep } from '../copy';
import type { ConversationId } from '../store/types';
import type { Pick } from '../text';
import { STATUS_ROTATE_MS, type LiveStatusHandle, type StepEnd } from './liveStatus';

/** The fewest steps shown as a list; under it only the verb is shown. */
export const STEPS_SHOWN_FROM = 3;

export interface WorkStep {
  id: string;
  /** What the step does, by its tool alone: never a word of the question or of what was found. */
  text: string;
  state: 'waiting' | 'running' | 'done' | 'failed' | 'waiting_for_you';
  /** On a failed step: what happened, in a fixed sentence. */
  note?: string;
}

type PlannedStep = WorkStep & { tool: string; /** The calls planned together are of one round. */ round: number };

/** A running answer as its asker sees it. */
export interface ShownWork {
  verb: string;
  startedAt: string;
  steps?: WorkStep[];
  /** There while a tool runs. */
  tool?: true;
}

interface Work {
  startedAt: number;
  verbs: readonly string[];
  /** The place in `verbs` the rotation started at, and when. */
  first: number;
  since: number;
  /** By the id of the tool call. */
  steps: Map<string, PlannedStep>;
  /** How many steps were planned so far: the number of a step stays its own when another one leaves. */
  planned: number;
  /** How many rounds of calls were planned so far. */
  rounds: number;
  /** The ids of the tool calls that run now. */
  running: Set<string>;
}

const keyOf = (userId: number, conversationId: ConversationId): string => `${userId}:${conversationId ?? ''}`;

/** The live status of a turn shown in the Mini App. */
export interface WorkStatusHandle extends LiveStatusHandle {
  /** The steps as they stand, also after `stop`; undefined when there are too few to be shown as a list. */
  steps(): WorkStep[] | undefined;
}

const listed = (steps: Map<string, PlannedStep>): WorkStep[] | undefined => (steps.size < STEPS_SHOWN_FROM ? undefined : [...steps.values()].map(({ tool: _tool, round: _round, ...step }) => step));

/**
 * The answers being made now, by person and conversation, for the Mini App. Fed by the calls that feed the status
 * message in Telegram, with the same verbs. Held in memory only and never logged; an entry is shown for as long as its
 * turn runs, and leaves with the `stop` that ends every call to the model.
 */
export class LiveWork {
  private readonly running = new Map<string, Work>();

  constructor(
    private readonly clock: Clock,
    private readonly pick: Pick,
  ) {}

  /** The running answer of this person in this conversation, null when there is none to show. */
  of(userId: number, conversationId: ConversationId): ShownWork | null {
    const work = this.running.get(keyOf(userId, conversationId));
    if (work === undefined) return null;
    const now = this.clock().getTime();
    const turns = Math.floor((now - work.since) / STATUS_ROTATE_MS);
    const steps = listed(work.steps);
    return {
      verb: work.verbs[(work.first + turns) % work.verbs.length]!,
      startedAt: new Date(work.startedAt).toISOString(),
      ...(steps === undefined ? {} : { steps }),
      ...(work.running.size === 0 ? {} : { tool: true }),
    };
  }

  /** The live status of one turn; the turn's `stop` ends what it showed. */
  open(userId: number, conversationId: ConversationId): WorkStatusHandle {
    const key = keyOf(userId, conversationId);
    let work: Work | undefined;
    const say = (verbs: readonly string[]): void => {
      if (work === undefined) return;
      work.verbs = verbs;
      work.first = Math.max(0, verbs.indexOf(this.pick(verbs)));
      work.since = this.clock().getTime();
    };
    const finish = (step: WorkStep, end: StepEnd): void => {
      step.state = end === 'not_run' ? 'failed' : end;
      if (end === 'failed' || end === 'not_run') step.note = workNotes[end];
    };
    return {
      steps: () => (work === undefined ? undefined : listed(work.steps)),
      begin: () => {
        if (work === undefined) {
          work = { startedAt: this.clock().getTime(), verbs: statusVerbs, first: 0, since: 0, steps: new Map(), planned: 0, rounds: 0, running: new Set() };
          this.running.set(key, work);
        }
        say(statusVerbs);
      },
      plan: (calls) => {
        if (work === undefined) return;
        const round = (work.rounds += 1);
        for (const { id, tool } of calls) work.steps.set(id, { id: String((work.planned += 1)), text: workStep(tool), state: 'waiting', tool, round });
      },
      step: (tool, id) => {
        say(statusToolVerbs(tool));
        work?.running.add(id);
        const step = work?.steps.get(id);
        if (step !== undefined) step.state = 'running';
      },
      end: (id, end) => {
        work?.running.delete(id);
        const step = work?.steps.get(id);
        if (work === undefined || step === undefined) return;
        finish(step, end);
        if (step.state === 'failed') return;
        // A call that ends well makes up for one call of its tool that failed in an earlier round: two calls of one round are two things.
        const madeUp = [...work.steps].find(([, other]) => other.tool === step.tool && other.state === 'failed' && other.round < step.round);
        if (madeUp !== undefined) work.steps.delete(madeUp[0]);
      },
      stop: () => {
        // A turn may end with steps under way or not begun, as when access is lost or a call throws.
        for (const step of work?.steps.values() ?? []) {
          if (step.state === 'running') finish(step, 'failed');
          else if (step.state === 'waiting') finish(step, 'not_run');
        }
        if (work !== undefined && this.running.get(key) === work) this.running.delete(key);
        return Promise.resolve();
      },
    };
  }
}

/** One live status that reports to both. */
export function bothStatuses(one: LiveStatusHandle, two: LiveStatusHandle): LiveStatusHandle {
  const all = [one, two];
  return {
    begin: () => all.forEach((live) => live.begin()),
    plan: (calls) => all.forEach((live) => live.plan(calls)),
    step: (tool, id) => all.forEach((live) => live.step(tool, id)),
    end: (id, end) => all.forEach((live) => live.end(id, end)),
    stop: async () => void (await Promise.all(all.map((live) => live.stop()))),
  };
}
