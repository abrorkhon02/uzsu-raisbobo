import type { Clock } from '../clock';
import { berlinDateTime } from '../clock';
import { inOwnPrivateChat } from '../notes/noteTools';
import type { Store } from '../store/types';
import { ROUTINE_DAYS, ROUTINE_TOOL_NAMES, SCHEDULED_TOOLS, FOLLOW_UP_TOOLS, type ToolInput } from '../tools/definitions';
import { singleLine } from '../text';
import type { ToolContext } from '../tools/runner';
import { clockTime, dayAndTime, everyDays, minuteOf, nextRun } from './due';
import { BUILT_IN_NAMES, skillName } from './names';
import { ROUTINES_KEPT_MAX, ROUTINES_MAX, SKILLS_MAX, type Routine, type ScheduleSet } from './types';

// The tools for skills that run by themselves. They reach the asker's own skills only.

/** Whether this turn may see or change what runs by itself: an exec, in their own private chat or a chat of the app. */
export function mayPlanRoutines(context: ToolContext): boolean {
  const { turn } = context;
  return context.tier === 'exec' && inOwnPrivateChat(context) && turn?.thread !== true && turn?.followUpContext === undefined && turn?.scheduled !== true;
}

/** The tools of a turn, narrowed to what its kind allows; the runner refuses the rest by the same rules. */
export function toolsOfTurn<T extends { name: string }>(context: ToolContext, tools: readonly T[]): T[] {
  const { turn } = context;
  if (turn?.followUpContext !== undefined) return tools.filter(({ name }) => (FOLLOW_UP_TOOLS as ReadonlySet<string>).has(name));
  if (turn?.scheduled === true) return tools.filter(({ name }) => SCHEDULED_TOOLS.has(name));
  return mayPlanRoutines(context) ? [...tools] : tools.filter(({ name }) => !ROUTINE_TOOL_NAMES.has(name));
}

export type RoutineCall =
  | { name: 'schedule_skill'; input: ToolInput<'schedule_skill'> }
  | { name: 'list_routines'; input: ToolInput<'list_routines'> }
  | { name: 'stop_routine'; input: ToolInput<'stop_routine'> };

/** `kept`: the line the answer shows of a skill the call saved, so that its person sees what was kept. */
export type RoutineOutcome = { refused: string } | { result: object; changed?: string; kept?: string };

const refused = (why: string): RoutineOutcome => ({ refused: `${why} Nothing was changed.` });

const NOT_SET: Record<Exclude<ScheduleSet['state'], 'set'>, string> = {
  unknown: 'This person has no skill of that name. Give text to save a new one, or call list_routines and ask which one they mean.',
  exists: 'This person has a skill of that name already, and its sentence is changed only under Skills in the app. Call again without text to schedule it as it is, or choose another name for a new one.',
  skills_full: `This person has ${SKILLS_MAX} skills, the most there can be. One must be deleted under Skills in the app first.`,
  full: `${ROUTINES_MAX} routines of this person run by themselves already, the most there can be. One must be stopped first; list_routines names them.`,
  kept_full: `This person keeps ${ROUTINES_KEPT_MAX} routines, on and off, the most there can be. One must be deleted in the app first.`,
};

export async function runRoutineTool({ store, clock }: { store: Pick<Store, 'routines'>; clock: Clock }, { name: tool, input }: RoutineCall, userId: number): Promise<RoutineOutcome> {
  if (tool === 'list_routines') return { result: { routines: (await store.routines.list(userId)).map(shown), times: 'Berlin' } };
  const named = skillName(input.name.replace(/^\//, ''));
  if (named === null) return refused('A name is one word of letters, digits, "-" or "_", at most 24 characters.');
  if (named === 'taken') {
    const builtIn = (BUILT_IN_NAMES as readonly string[]).includes(input.name.replace(/^\//, '').toLowerCase());
    return refused(builtIn ? 'That is a built-in skill, which cannot run by itself. The morning brief comes by itself to those who get it.' : 'That name belongs to a command of the bot. Choose another one.');
  }
  const { name } = named;
  const now = clock();
  if (tool === 'stop_routine') {
    const routine = (await store.routines.list(userId)).find(({ skill }) => skill?.name === name);
    if (routine === undefined) return refused('No skill of this person runs by itself under that name. Call list_routines to see them.');
    if (!routine.enabled && !routine.paused) return refused('That skill does not run by itself any more.');
    if ((await store.routines.switch(userId, routine.id, null, now)) !== 'ok') return refused('That skill is gone.');
    return { result: { status: 'stopped', name, skill: 'stays, and still answers when it is sent' }, changed: `/${name} no longer runs by itself` };
  }
  const days = ROUTINE_DAYS.flatMap((day, index) => (input.days.includes(day) ? [index + 1] : []));
  const minuteOfDay = minuteOf(input.time)!;
  const set = await store.routines.setSkill(userId, { name, days, minuteOfDay, dueAt: nextRun(days, minuteOfDay, now), ...(input.text === undefined ? {} : { text: input.text }) }, now);
  if (set.state !== 'set') return refused(NOT_SET[set.state]);
  const { routine, saved } = set;
  return {
    result: { status: 'set', ...shown(routine), saved_as_new_skill: saved, arrives: 'in their private chat with you on Telegram, and in the main chat of the app' },
    changed: `${saved ? `the skill /${name} is saved and` : `/${name}`} runs ${everyDays(days)} at ${clockTime(minuteOfDay)}, next on ${dayAndTime(routine.dueAt, minuteOfDay)}`,
    ...(saved ? { kept: `New skill /${name}: "${singleLine(input.text!)}"` } : {}),
  };
}

function shown({ skill, title, days, minuteOfDay, dueAt, enabled, paused }: Routine): object {
  return { name: skill?.name ?? title, days: everyDays(days), time: clockTime(minuteOfDay), next: enabled ? `${dayAndTime(dueAt, minuteOfDay)} (${berlinDateTime(dueAt)})` : null, state: enabled ? 'on' : paused ? 'paused after it failed three times' : 'off' };
}
