import { randomUUID } from 'node:crypto';
import { isIsoDate } from '../clock';
import { shownName } from '../linear/comments';
import { workspaceName } from '../linear/country';
import { LinearError, type Authorize, type IssueUpdate, type LinearClient, type LinearIssue, type LinearLabel, type LinearState, type LinearUser } from '../linear/types';
import { logError } from '../logger';
import type { People } from '../people';
import { addressName, isAssignedTo, isRemoved } from '../reminders/issues';
import { ownTask, stillOwnTask, taskOwner } from '../reminders/ownTask';
import { UNDO_MS } from '../reminders/sharedTasks';
import { singleLine, truncate } from '../text';
import { logChange, newIssueDescription, type ChangePayload } from '../tools/actions';
import { MAX_LABELS, MAX_TITLE_CHARS } from '../tools/definitions';
import { NewTaskColumns, resolveState } from '../tools/newTask';
import type { ChatOutcome } from './chat';
import { admitted, isId } from './noteCalls';
import { deletesTask, failure, isTaskId, REFUSED, statesForChoice, taskLabels, TASK_TEXT_MAX, textVersion, type TaskAction, type TaskCall, type TaskCallDeps } from './taskCalls';
import { DELETE_PARTS_HIDDEN, taskDeletion, type HeldDeletion } from './taskDelete';

// The changes of one task and a new task. Everything a change names is checked against what Linear says at that moment,
// never against what the page was shown before.

/** Most changes held for taking back, all people together; the oldest goes first. */
const UNDO_MAX = 500;
/** Most labels one change adds, and most it removes. */
const LABELS_CHANGE_MAX = 20;
const BAD: ChatOutcome = { kind: 'bad_request' };

type EditAction = Exclude<TaskAction, 'tasks' | 'task' | 'task_state' | 'task_comment' | 'task_remind' | 'task_unremind'>;
type ChangeKind = 'state' | 'priority' | 'due' | 'assignee' | 'labels' | 'text';
/** The body keys that ask for each kind of change. */
const CHANGE_KEYS: Readonly<Record<ChangeKind, readonly string[]>> = {
  state: ['stateId'],
  priority: ['priority'],
  due: ['due'],
  assignee: ['assignee'],
  labels: ['labels'],
  text: ['title', 'text'],
};

/** What a change that may be taken back gave the task, and what it had before. */
type Given = { kind: 'state'; given: string; former: string } | { kind: 'assignee'; givenEmail: string; former: string };
type Undo = (Given & { userId: number; issueId: string; teamId: string; at: number }) | HeldDeletion;

type Own = NonNullable<Awaited<ReturnType<typeof ownTask>>>;

/** A change worked out against the task as it is now; `same` writes nothing. */
interface Planned {
  update: IssueUpdate;
  /** Judges the task as the last read before the write finds it. */
  holds?: (issue: LinearIssue) => boolean;
  /** The log comment of the change; only a new assignee or deadline has one. */
  log?: ChangePayload;
  /** What taking it back needs. */
  given?: Given;
  counts?: { added: number; removed: number };
}
type Plan = Planned | 'same' | { outcome: ChatOutcome };

export interface Member {
  id: string;
  email: string;
  name: string;
}

const ok = (body: Record<string, unknown> = {}): ChatOutcome => ({ kind: 'ok', body: { state: 'ok', ...body } });

/** The people of a team who can be given a task: active ones, no applications, never named by an address. */
export async function teamPeople(linear: Pick<LinearClient, 'teamMembers'>, people: Pick<People, 'byEmail'>, teamId: string): Promise<Member[]> {
  return (await linear.teamMembers(teamId))
    .filter((member) => member.app !== true)
    .map(({ id, name, email }) => ({ id, email: email.toLowerCase(), name: people.byEmail(email)?.name ?? shownName(name) ?? addressName(email) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The states that may be chosen: those of the board, then the team's canceled one. */
function choosableStates(states: readonly LinearState[], doneStateName: string): { id: string; name: string; key: string }[] {
  const canceled = resolveState(states, 'canceled');
  return [...statesForChoice(states, doneStateName), ...(canceled === null ? [] : [{ id: canceled.id, name: canceled.name, key: 'canceled' }])];
}

const liveLabels = (labels: readonly LinearLabel[]): LinearLabel[] => labels.filter((label) => label.retired !== true);

const shownLabel = ({ id, name, group }: LinearLabel): { id: string; name: string; group?: LinearLabel['group'] } => ({ id, name, ...(group === undefined ? {} : { group }) });

/** Whether none of the `added` labels shares a group that takes one label with another of `after`. */
function oneOfEachGroup(available: readonly LinearLabel[], added: readonly string[], after: readonly string[]): boolean {
  const singleGroup = new Map(available.flatMap((label) => (label.group?.single === true ? [[label.id, label.group.id] as const] : [])));
  return added.every((id) => {
    const group = singleGroup.get(id);
    return group === undefined || after.filter((other) => singleGroup.get(other) === group).length === 1;
  });
}

/** A list of label ids out of a body; null when it is none. */
function idList(value: unknown, max: number): string[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) && value.length <= max && value.every(isTaskId) ? [...new Set(value)] : null;
}

const isPriority = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4;
const isDue = (value: unknown): value is string | null => value === null || (typeof value === 'string' && isIsoDate(value));

/**
 * The calls that change a person's own task or make a new one. `stateMoved` drops the held undos of a status moved
 * elsewhere (`task_state`).
 */
export function taskEdits({ answer, mayCall }: TaskCallDeps): { calls: Record<EditAction, TaskCall>; stateMoved: (userId: number, issueId: string) => void } {
  const { access, logger, clock, teamAccess } = answer;
  const { linear, doneStateName, people } = answer.tasks;
  const columns = new NewTaskColumns(linear, clock, logger);
  const undos = new Map<string, Undo>();
  /** One deletion, or one taking back of a deletion, of a person at a time, a card of the chat included. */
  const deleting = <T>(userId: number, run: () => Promise<T>): Promise<T> => answer.lock.run(`delete:${userId}`, run);

  const membersOf = (teamId: string): Promise<Member[]> => teamPeople(linear, people, teamId);

  /** Whether the person is in this team now: an own task elsewhere stays with them, and the people there are not shown. */
  const inTeam = (userId: number, teamId: string): Promise<boolean> => teamAccess.inTeam(userId, teamId, { fresh: true });

  /** The same for what only shows its people: a membership that cannot be read shows none, and the rest of the task stays. */
  const showsPeople = (userId: number, teamId: string): Promise<boolean> =>
    inTeam(userId, teamId).catch((error: unknown) => {
      logError(logger, error, 'task_members_failed');
      return false;
    });

  /** Asked before the log comment: the change is made, so only the person's access is left to hold. */
  const stillAdmitted =
    (userId: number): Authorize =>
    async () => {
      const tier = await access.provenTier(userId, { fresh: true });
      return tier !== null && tier.kind !== 'none';
    };

  /** A newer change of the same kind: what an older one could give back is no longer what stood before. */
  const forget = (userId: number, issueId: string, kind: ChangeKind): void => {
    for (const [id, held] of undos) if (held.userId === userId && held.issueId === issueId && held.kind === kind) undos.delete(id);
  };

  const newerThan = ({ userId, issueId, kind }: Undo): boolean => [...undos.values()].some((held) => held.userId === userId && held.issueId === issueId && held.kind === kind);

  const keep = (undo: Undo): string => {
    for (const [id, held] of undos) if (undo.at - held.at > UNDO_MS) undos.delete(id);
    while (undos.size >= UNDO_MAX) undos.delete(undos.keys().next().value!);
    const id = randomUUID();
    undos.set(id, undo);
    return id;
  };

  const deletion = taskDeletion(answer, {
    find: (userId, issueId) => {
      for (const [undo, held] of undos) if (held.kind === 'deleted' && held.userId === userId && held.issueId === issueId) return { undo, held, over: clock().getTime() - held.at > UNDO_MS };
      return null;
    },
    keep: (deleted) => {
      for (const [id, held] of undos) if (held.kind === 'deleted' && held.issueId === deleted.issueId) undos.delete(id);
      return keep(deleted);
    },
    drop: (undo) => void undos.delete(undo),
  });

  const planState = async ({ issue }: Own, stateId: unknown): Promise<Plan> => {
    if (!isTaskId(stateId)) return { outcome: BAD };
    const chosen = choosableStates(await linear.listTeamStates(issue.team.id), doneStateName).find((state) => state.id === stateId);
    if (chosen === undefined) return { outcome: REFUSED };
    if (issue.state.id === stateId) return 'same';
    const canceled = chosen.key === 'canceled' && issue.state.type !== 'canceled';
    return { update: { stateId }, ...(canceled ? { given: { kind: 'state' as const, given: stateId, former: issue.state.id } } : {}) };
  };

  const planAssignee = async ({ issue, owner }: Own, assignee: unknown): Promise<Plan> => {
    if (!isTaskId(assignee)) return { outcome: BAD };
    const target = (await membersOf(issue.team.id)).find((member) => member.id === assignee);
    if (target === undefined) return { outcome: REFUSED };
    if (isAssignedTo(issue, target.email)) return 'same';
    return {
      update: { assigneeId: target.id },
      log: { kind: 'assign', askerName: owner.entry.name, issueId: issue.id, identifier: issue.identifier, title: issue.title, assigneeId: target.id, assigneeName: target.name },
      // The former assignee is the person themself: only their own task is changed.
      given: { kind: 'assignee', givenEmail: target.email, former: issue.assigneeId! },
    };
  };

  const planLabels = async ({ issue }: Own, value: unknown): Promise<Plan> => {
    if (typeof value !== 'object' || value === null) return { outcome: BAD };
    const added = idList((value as { added?: unknown }).added, LABELS_CHANGE_MAX);
    const removed = idList((value as { removed?: unknown }).removed, LABELS_CHANGE_MAX);
    if (added === null || removed === null || added.some((id) => removed.includes(id))) return { outcome: BAD };
    const available = await linear.listTeamLabels(issue.team.id);
    const usable = new Set(liveLabels(available).map((label) => label.id));
    if (!added.every((id) => usable.has(id))) return { outcome: REFUSED };
    const delta = (current: readonly string[]) => ({
      adding: added.filter((id) => !current.includes(id)),
      removing: removed.filter((id) => current.includes(id)),
    });
    const fits = (current: readonly string[]): boolean => {
      const { adding, removing } = delta(current);
      return oneOfEachGroup(available, adding, [...current.filter((id) => !removing.includes(id)), ...adding]);
    };
    const current = issue.labelIds ?? [];
    const { adding, removing } = delta(current);
    if (adding.length === 0 && removing.length === 0) return 'same';
    return {
      update: { ...(adding.length === 0 ? {} : { addedLabelIds: adding }), ...(removing.length === 0 ? {} : { removedLabelIds: removing }) },
      // One label of a group that takes one, judged by the labels the task has right before the write.
      holds: (fresh) => fits(fresh.labelIds ?? []),
      counts: { added: adding.length, removed: removing.length },
    };
  };

  /** Title and text together, written on the version the page read; a title or text changed since is not overwritten. */
  const planText = ({ issue }: Own, title: unknown, text: unknown, version: unknown): Plan => {
    if (typeof title !== 'string' || typeof text !== 'string' || typeof version !== 'string') return { outcome: BAD };
    const before = issue.description ?? '';
    const written = text.replace(/\r\n/g, '\n');
    // A text longer than the page is given comes back cut; written back, it would lose the rest.
    const newText = written !== before && written !== truncate(before, TASK_TEXT_MAX);
    const named = singleLine(title);
    const newTitle = named !== issue.title && title !== issue.title;
    if (newTitle && (named.length === 0 || named.length > MAX_TITLE_CHARS)) return { outcome: BAD };
    if (newText && written.length > TASK_TEXT_MAX) return { outcome: BAD };
    if (!newTitle && !newText) return 'same';
    if (textVersion(issue) !== version) return { outcome: { kind: 'ok', body: { state: 'changed' } } };
    if (newText && before.length > TASK_TEXT_MAX) return { outcome: { kind: 'ok', body: { state: 'long' } } };
    return { update: { ...(newTitle ? { title: named } : {}), ...(newText ? { description: written } : {}) }, holds: (fresh) => textVersion(fresh) === version };
  };

  const plan = (found: Own, kind: ChangeKind, body: Record<string, unknown>): Plan | Promise<Plan> => {
    const { issue, owner } = found;
    switch (kind) {
      case 'state':
        return planState(found, body.stateId);
      case 'assignee':
        return planAssignee(found, body.assignee);
      case 'labels':
        return planLabels(found, body.labels);
      case 'text':
        return planText(found, body.title, body.text, body.version);
      case 'priority': {
        const { priority } = body;
        if (!isPriority(priority)) return { outcome: BAD };
        return (issue.priority ?? 0) === priority ? 'same' : { update: { priority } };
      }
      case 'due': {
        const { due } = body;
        if (!isDue(due)) return { outcome: BAD };
        if (issue.dueDate === due) return 'same';
        return { update: { dueDate: due }, log: { kind: 'set_due_date', askerName: owner.entry.name, issueId: issue.id, identifier: issue.identifier, title: issue.title, dueDate: due } };
      }
    }
  };

  /** Puts back the state a canceled task had, while it is still the person's and still canceled by that change. */
  const restoreState = async (userId: number, { issueId, teamId, given, former }: Undo & { kind: 'state' }): Promise<ChatOutcome> => {
    const unchanged = (issue: LinearIssue): boolean => issue.team.id === teamId && issue.state.id === given;
    const found = await ownTask(answer, userId, issueId);
    if (found === null || !unchanged(found.issue)) return REFUSED;
    if (!(await linear.listTeamStates(teamId)).some((state) => state.id === former)) return REFUSED;
    await linear.updateIssue(issueId, { stateId: former }, stillOwnTask(answer, userId, issueId, unchanged));
    await answer.taskChanged?.(found.issue.parentId ?? issueId);
    return ok();
  };

  /** Takes a task back from the person it was given to, while it is still theirs. */
  const restoreAssignee = async (userId: number, { issueId, teamId, givenEmail, former }: Undo & { kind: 'assignee' }): Promise<ChatOutcome> => {
    const owner = await taskOwner(answer, userId);
    if (owner === null) return REFUSED;
    const unchanged = (issue: LinearIssue | null): issue is LinearIssue => issue !== null && !isRemoved(issue) && issue.team.id === teamId && isAssignedTo(issue, givenEmail);
    const issue = await linear.getIssue(issueId);
    if (!unchanged(issue)) return REFUSED;
    const admittedNow = stillAdmitted(userId);
    await linear.updateIssue(issueId, { assigneeId: former }, async () => (await admittedNow()) && (await inTeam(userId, teamId)) && unchanged(await linear.getIssue(issueId)));
    await logChange(linear, { kind: 'assign', askerName: owner.entry.name, issueId, identifier: issue.identifier, title: issue.title, assigneeId: former, assigneeName: owner.entry.name }, issue, admittedNow, people);
    await answer.taskChanged?.(issue.parentId ?? issueId);
    return ok();
  };

  const takeBack = async (userId: number, undo: string): Promise<ChatOutcome> => {
    const held = undos.get(undo);
    if (held === undefined || held.userId !== userId || clock().getTime() - held.at > UNDO_MS) return REFUSED;
    // Taken before the first read, so a second press finds nothing.
    undos.delete(undo);
    try {
      const outcome = held.kind === 'state' ? await restoreState(userId, held) : held.kind === 'assignee' ? await restoreAssignee(userId, held) : await deletion.restore(userId, held);
      // A part that did not come back: the same undo asks for the rest, for a minute from this press.
      if (held.kind === 'deleted' && outcome.kind === 'ok' && (outcome.body as { state?: unknown }).state === 'parts' && !newerThan(held)) {
        held.at = clock().getTime();
        undos.set(undo, held);
        return outcome;
      }
      if (outcome.kind === 'ok') logger.info({ event: 'task_change_undone', change: held.kind }, 'task change undone');
      return outcome;
    } catch (error) {
      // Asked again while its minute lasts, unless a newer change went through meanwhile: nothing was written, or it was a
      // restore, which changes nothing when repeated.
      const repeatable = error instanceof LinearError && error.code !== 'ACCESS_LAPSED' && (held.kind === 'deleted' || !error.mayHaveWritten);
      if (repeatable && !newerThan(held)) undos.set(undo, held);
      return failure(logger, error);
    }
  };

  /** What may be chosen in a team, as the page is given it: no address leaves the server. */
  const choicesOf = async (teamId: string) => {
    const [states, labels, members] = await Promise.all([linear.listTeamStates(teamId), linear.listTeamLabels(teamId), membersOf(teamId)]);
    return { states: choosableStates(states, doneStateName), labels: liveLabels(labels), members };
  };
  /**
   * How many sub-tasks a delete would take along, and for a task of several people whose parts; the refusal alone when one
   * of them is not open to the person, and nothing when that cannot be read, which holds up no other choice.
   */
  const countedSubTasks = async (userId: number, issueId: string): Promise<{ subTasks: number; parts?: string[] } | { refusal: string } | undefined> => {
    try {
      if (!(await deletion.reachesParts(userId, issueId))) return { refusal: DELETE_PARTS_HIDDEN };
      const [{ count }, parts] = await Promise.all([linear.subIssues(issueId), deletion.partNames(issueId)]);
      return { subTasks: count, ...(parts === null ? {} : { parts }) };
    } catch (error) {
      logError(logger, error, 'sub_tasks_failed');
      return undefined;
    }
  };
  const shownMembers = (members: readonly Member[]): { id: string; name: string }[] => members.map(({ id, name }) => ({ id, name }));

  /** The teams a create card of this person could name today, with the name the task carries; null for no such right. */
  const createTeams = async (userId: number) => {
    const rights = await answer.createRights(userId);
    if (rights === null) return null;
    const teams = (await linear.listTeams()).filter((team) => rights.teamIds === null || rights.teamIds.has(team.id));
    return { askerName: rights.askerName, teams };
  };

  /** The signed-in person as an assignee in this team's workspace; null for somebody who has no account there. */
  const selfIn = async (userId: number, teamId: string): Promise<{ user: LinearUser; email: string } | null> => {
    const owner = await taskOwner(answer, userId);
    const user = owner === null ? null : await linear.findUserInWorkspace(owner.assigneeEmail, teamId);
    return owner === null || user === null ? null : { user, email: owner.assigneeEmail.toLowerCase() };
  };

  /** A new task's assignee may be anyone of the team, and the person themself. */
  const newAssignees = async (userId: number, teamId: string, members: readonly Member[], name: string): Promise<{ members: Member[]; me: Member | null }> => {
    const self = await selfIn(userId, teamId);
    if (self === null) return { members: [...members], me: null };
    const listed = members.find((member) => member.email === self.email);
    const me = listed ?? { id: self.user.id, email: self.email, name };
    return { members: listed === undefined ? [me, ...members] : [...members], me };
  };

  /** Whether the task an earlier send made holds everything this send asks for. */
  const holdsAll = (
    earlier: LinearIssue,
    sent: { teamId: string; title: string; description: string | null; askerName: string; priority: number; dueDate: string | null; labelIds?: string[] },
    assigneeEmail: string | null,
    stateId: string | undefined,
  ): boolean => {
    const lines = (text: string): string => text.replace(/\r\n/g, '\n').trim();
    const labels = (ids: readonly string[] = []): string => [...ids].sort().join();
    return (
      earlier.team.id === sent.teamId &&
      earlier.title === sent.title &&
      lines(earlier.description ?? '') === lines(newIssueDescription(sent)) &&
      (earlier.priority ?? 0) === sent.priority &&
      earlier.dueDate === sent.dueDate &&
      (assigneeEmail === null ? earlier.assigneeId === null : isAssignedTo(earlier, assigneeEmail)) &&
      labels(earlier.labelIds) === labels(sent.labelIds) &&
      (stateId === undefined || earlier.state.id === stateId)
    );
  };

  /** The id a task sent under `id` has in the workspace of this team. */
  const issueIn = (teamId: string, id: string): string => (teamId.includes(':') ? `${teamId.slice(0, teamId.indexOf(':'))}:${id}` : id);

  const calls: Record<EditAction, TaskCall> = {
    /** What may be chosen for one own task, or with `team` for a new task there, and the values it has now. */
    task_choices: (userId, { id, team }) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall('task_choices', userId)) return { kind: 'limited' };
        try {
          if (team !== undefined) {
            if (!isTaskId(team)) return REFUSED;
            const allowed = await createTeams(userId);
            if (!allowed?.teams.some(({ id: teamId }) => teamId === team)) return REFUSED;
            const { states, labels, members } = await choicesOf(team);
            const assignees = await newAssignees(userId, team, members, allowed.askerName);
            const column = await columns.for(team);
            return ok({
              states: states.filter((state) => state.key !== 'canceled'),
              labels: labels.map(shownLabel),
              members: shownMembers(assignees.members),
              present: { stateId: column?.id ?? null, priority: 0, due: null, assigneeId: assignees.me?.id ?? null, labels: [] },
            });
          }
          if (!isTaskId(id)) return REFUSED;
          const found = await ownTask(answer, userId, id);
          if (found === null) {
            // The main task of a task for several people is nobody's: whoever asked for it may delete it, and nothing else.
            const asked = (await deletesTask(access, userId, rank, id)) ? await deletion.question(userId, id) : null;
            return asked === null ? REFUSED : ok(asked);
          }
          const { issue } = found;
          const deletes = await deletesTask(access, userId, rank, issue.id);
          const [{ states, labels, members: all }, below, open] = await Promise.all([choicesOf(issue.team.id), deletes ? countedSubTasks(userId, issue.id) : undefined, showsPeople(userId, issue.team.id)]);
          const members = open ? all : [];
          return ok({
            ...below,
            states,
            labels: labels.map(shownLabel),
            members: shownMembers(members),
            present: {
              stateId: issue.state.id,
              priority: issue.priority ?? 0,
              due: issue.dueDate,
              assigneeId: members.find((member) => isAssignedTo(issue, member.email))?.id ?? null,
              labels: taskLabels(issue),
            },
          });
        } catch (error) {
          return failure(logger, error);
        }
      }),

    task_change: (userId, body) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_change', userId)) return { kind: 'limited' };
        const { id } = body;
        if (!isTaskId(id)) return REFUSED;
        const kinds = (Object.keys(CHANGE_KEYS) as ChangeKind[]).filter((kind) => CHANGE_KEYS[kind].some((key) => body[key] !== undefined));
        const [kind, ...more] = kinds;
        if (kind === undefined || more.length > 0) return BAD;
        let stale = false;
        try {
          const found = await ownTask(answer, userId, id);
          if (found === null) return REFUSED;
          const planned = await plan(found, kind, body);
          if (planned === 'same') return ok();
          if ('outcome' in planned) return planned.outcome;
          const { issue } = found;
          const holds = (fresh: LinearIssue): boolean => {
            const held = fresh.team.id === issue.team.id && (planned.holds?.(fresh) ?? true);
            stale = kind === 'text' && !held;
            return held;
          };
          const stillOwn = stillOwnTask(answer, userId, issue.id, holds);
          await linear.updateIssue(issue.id, planned.update, async () => (kind !== 'assignee' || (await inTeam(userId, issue.team.id))) && (await stillOwn()));
          logger.info({ event: 'task_changed', change: kind, ...planned.counts }, 'task changed');
          await answer.taskChanged?.(issue.parentId ?? issue.id);
          if (kind === 'state' || kind === 'assignee') forget(userId, issue.id, kind);
          const undo = planned.given === undefined ? undefined : keep({ ...planned.given, userId, issueId: issue.id, teamId: issue.team.id, at: clock().getTime() });
          if (planned.log !== undefined) await logChange(linear, planned.log, issue, stillAdmitted(userId), people);
          return ok(undo === undefined ? {} : { undo });
        } catch (error) {
          if (stale && error instanceof LinearError && error.code === 'ACCESS_LAPSED') return { kind: 'ok', body: { state: 'changed' } };
          return failure(logger, error);
        }
      }),

    task_undo: (userId, { undo }) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_undo', userId)) return { kind: 'limited' };
        if (!isId(undo)) return BAD;
        return undos.get(undo)?.kind === 'deleted' ? deleting(userId, () => takeBack(userId, undo)) : takeBack(userId, undo);
      }),

    /** Moves an own task with its `subTasks` sub-tasks to Linear's trash; another number of them deletes nothing. */
    task_delete: (userId, { id, subTasks }) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall('task_delete', userId)) return { kind: 'limited' };
        if (!isTaskId(id) || !(await deletesTask(access, userId, rank, id))) return REFUSED;
        if (typeof subTasks !== 'number' || !Number.isInteger(subTasks) || subTasks < 0) return BAD;
        return deleting(userId, async () => {
          try {
            return await deletion.remove(userId, id, subTasks);
          } catch (error) {
            return failure(logger, error);
          }
        });
      }),

    task_teams: (userId) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_teams', userId)) return { kind: 'limited' };
        try {
          const allowed = await createTeams(userId);
          const teams = (allowed?.teams ?? []).map(({ id, name }) => ({ id, name, workspace: workspaceName(id.slice(0, Math.max(0, id.indexOf(':')))) }));
          return ok({ teams });
        } catch (error) {
          return failure(logger, error);
        }
      }),

    task_create: (userId, body) =>
      admitted(access, userId, async () => {
        if (!mayCall('task_create', userId)) return { kind: 'limited' };
        const { id, team, title, stateId, priority = 0, assignee, due = null, text = '' } = body;
        const labelIds = idList(body.labels, MAX_LABELS);
        if (!isId(id) || !isTaskId(team) || typeof title !== 'string' || typeof text !== 'string' || labelIds === null) return BAD;
        if (!isPriority(priority) || !isDue(due) || (stateId !== undefined && !isTaskId(stateId)) || (assignee !== undefined && assignee !== null && !isTaskId(assignee))) return BAD;
        const named = singleLine(title);
        if (named.length === 0 || named.length > MAX_TITLE_CHARS || text.length > TASK_TEXT_MAX) return BAD;
        try {
          const allowed = await createTeams(userId);
          const chosenTeam = allowed?.teams.find((candidate) => candidate.id === team);
          if (allowed === null || chosenTeam === undefined) return REFUSED;
          const { states, labels, members } = await choicesOf(team);
          const state = stateId === undefined ? await columns.for(team) : (states.find((candidate) => candidate.id === stateId && candidate.key !== 'canceled') ?? null);
          if (stateId !== undefined && state === null) return REFUSED;
          const chosen = labelIds.flatMap((labelId) => labels.filter((label) => label.id === labelId));
          if (chosen.length !== labelIds.length || !oneOfEachGroup(labels, labelIds, labelIds)) return REFUSED;
          const assignees = await newAssignees(userId, team, members, allowed.askerName);
          const owner = assignee === undefined ? assignees.me : assignee === null ? null : assignees.members.find((member) => member.id === assignee);
          if (owner === undefined) return REFUSED;
          // An earlier send may have named another team of these, in another workspace.
          const ids = [...new Set(allowed.teams.map((each) => issueIn(each.id, id)))];
          const sent = {
            kind: 'create_issue' as const,
            writeId: id,
            askerName: allowed.askerName,
            teamId: team,
            teamName: chosenTeam.name,
            title: named,
            description: text.trim() === '' ? null : text,
            assigneeId: owner?.id ?? null,
            assigneeName: owner?.name ?? null,
            dueDate: due,
            priority,
            ...(chosen.length === 0 ? {} : { labelIds, labelNames: chosen.map((label) => label.name) }),
            ...(state === null ? {} : { stateId: state.id, stateName: state.name }),
          };
          // The column a task gets by itself may have changed since, so only a state that was asked for is compared.
          const made = await answer.createByPerson(userId, sent, ids, (earlier) => holdsAll(earlier, sent, owner?.email ?? null, stateId));
          if (made === 'refused') return REFUSED;
          if (made === 'day_limit') return { kind: 'ok', body: { state: 'day_limit' } };
          if (made === 'unchecked') return { kind: 'ok', body: { state: 'down' } };
          // Never `ok`: what was sent this time is not what the task holds.
          if (made !== 'done') return { kind: 'ok', body: { state: 'exists', id: made.otherwise } };
          logger.info({ event: 'task_created', labels: chosen.length }, 'task created');
          // The page's id is the task's: only its workspace is named before it, as every task id is.
          return ok({ id: issueIn(team, id) });
        } catch (error) {
          return failure(logger, error);
        }
      }),
  };

  return { calls, stateMoved: (userId, issueId) => forget(userId, issueId, 'state') };
}
