import { randomUUID } from 'node:crypto';
import { isIsoDate } from '../clock';
import { workspaceName } from '../linear/country';
import { LinearError, type Authorize, type IssueUpdate, type LinearClient, type LinearIssue, type LinearLabel, type LinearState, type LinearUser } from '../linear/types';
import { logError } from '../logger';
import type { People } from '../people';
import { isAssignedTo } from '../reminders/issues';
import { memberOf } from '../reminders/members';
import { taskOwner } from '../reminders/ownTask';
import { UNDO_MS } from '../reminders/sharedTasks';
import { singleLine, truncate } from '../text';
import { logChange, newIssueDescription, type ChangePayload } from '../tools/actions';
import { MAX_LABELS, MAX_TITLE_CHARS } from '../tools/definitions';
import { NewTaskColumns, resolveState } from '../tools/newTask';
import { boardColumns } from './boards';
import type { ChatOutcome } from './chat';
import { admitted, isId } from './noteCalls';
import { inTeamNow, openTask, stillOpenTask, type OpenTask } from './openTask';
import { deletesTask, failure, isTaskId, mayDeleteTask, personName, REFUSED, statesForChoice, taskLabels, TASK_TEXT_MAX, textVersion, type TaskAction, type TaskCall, type TaskCallDeps } from './taskCalls';
import { DELETE_PARTS_HIDDEN, taskDeletion, type HeldDeletion } from './taskDelete';

// The changes of one task and a new task. Everything a change names is checked against what Linear says at that moment,
// never against what the page was shown before.

/** Most changes held for taking back, all people together; the oldest goes first. */
const UNDO_MAX = 500;
/** Most labels one change adds, and most it removes. */
const LABELS_CHANGE_MAX = 20;
const BAD: ChatOutcome = { kind: 'bad_request' };

type EditAction = Exclude<TaskAction, 'tasks' | 'task' | 'task_state' | 'task_comment' | 'task_remind' | 'task_unremind' | 'board_teams' | 'board'>;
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

/** What takes a change back. */
interface Back {
  update: IssueUpdate;
  /** Whether the task still has what the change gave it; one that somebody changed since is left alone. */
  unchanged: (issue: LinearIssue) => boolean;
  /** The log comment of taking it back, for the changes that have one. */
  log?: (askerName: string) => ChangePayload;
  /** The lower-case address of whoever has the task then, for a change of that. */
  gives?: string | null;
}
interface HeldChange extends Back {
  kind: ChangeKind;
  userId: number;
  issueId: string;
  teamId: string;
  at: number;
}
type Undo = HeldChange | HeldDeletion;

/** A change worked out against the task as it is now; `same` writes nothing. */
interface Planned {
  update: IssueUpdate;
  /** Judges the task as the last read before the write finds it. */
  holds?: (issue: LinearIssue) => boolean;
  /** The log comment of the change; only a new assignee or deadline has one. */
  log?: ChangePayload;
  /** The lower-case address of whoever a change of the person gives the task to. */
  gives?: string | null;
  /** From the task as the last read before the write found it, so that what somebody else changed since the first one is kept; null when the write changed nothing any more. */
  back: (before: LinearIssue) => Back | null;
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
    .map(({ id, name, email }) => ({ id, email: email.toLowerCase(), name: personName(people, { name, email }) }))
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

/** Whether two texts are the same but for what Linear does to the ends of the text and of its lines. */
const sameText = (a: string | null, b: string | null): boolean => (a ?? '').replace(/\r\n/g, '\n').trim() === (b ?? '').replace(/\r\n/g, '\n').trim();

/** A list of label ids out of a body; null when it is none. */
function idList(value: unknown, max: number): string[] | null {
  if (value === undefined) return [];
  return Array.isArray(value) && value.length <= max && value.every(isTaskId) ? [...new Set(value)] : null;
}

const isPriority = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4;
const isDue = (value: unknown): value is string | null => value === null || (typeof value === 'string' && isIsoDate(value));

/**
 * The calls that change a task `openTask` finds, or make a new one. `stateMoved` holds the undo of a status moved
 * elsewhere (`task_state`).
 */
export function taskEdits({ answer, mayCall, boards }: TaskCallDeps): { calls: Record<EditAction, TaskCall>; stateMoved: NonNullable<TaskCallDeps['stateMoved']> } {
  const { access, logger, clock } = answer;
  const { linear, doneStateName, people } = answer.tasks;
  const columns = new NewTaskColumns(linear, clock, logger);
  const undos = new Map<string, Undo>();
  /** One deletion, or one taking back of a deletion, of a person at a time, a card of the chat included. */
  const deleting = <T>(userId: number, run: () => Promise<T>): Promise<T> => answer.lock.run(`delete:${userId}`, run);

  const membersOf = (teamId: string): Promise<Member[]> => teamPeople(linear, people, teamId);

  /** Asked before the log comment: the change is made, so only the person's access is left to hold. */
  const stillAdmitted =
    (userId: number): Authorize =>
    async () => {
      const tier = await access.provenTier(userId, { fresh: true });
      return tier !== null && tier.kind !== 'none';
    };

  /** A task somebody gave themself is no news to them: the new-task notices know it as seen. Never rejects, since the change is made. */
  const tookThemself = async (userId: number, issueId: string): Promise<void> => {
    const entry = people.byTelegramId(userId);
    if (entry === undefined) return;
    try {
      await answer.store.markSeen((await memberOf(answer.store, entry)).person.id, issueId);
    } catch (error) {
      logError(logger, error, 'own_task_seen_failed');
    }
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

  /** Holds a change that went through, in the place of the person's older one of that kind; nothing for one that changed nothing. */
  const keepChange = (userId: number, issue: LinearIssue, kind: ChangeKind, back: Back | null): string | undefined => {
    forget(userId, issue.id, kind);
    return back === null ? undefined : keep({ ...back, kind, userId, issueId: issue.id, teamId: issue.team.id, at: clock().getTime() });
  };

  const stateBack = (issue: LinearIssue, stateId: string): Back | null => (issue.state.id === stateId ? null : { update: { stateId: issue.state.id }, unchanged: ({ state }) => state.id === stateId });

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

  const planState = async (found: OpenTask, stateId: unknown): Promise<Plan> => {
    if (!isTaskId(stateId)) return { outcome: BAD };
    const { issue } = found;
    const states = await linear.listTeamStates(issue.team.id);
    const allowed: { id: string }[] = [...choosableStates(states, doneStateName), ...((await inTeamNow(found, logger)) ? boardColumns(states) : [])];
    if (!allowed.some((state) => state.id === stateId)) return { outcome: REFUSED };
    return issue.state.id === stateId ? 'same' : { update: { stateId }, back: (before) => stateBack(before, stateId) };
  };

  /** `null` takes the person off the task. */
  const planAssignee = async ({ issue, name }: OpenTask, assignee: unknown): Promise<Plan> => {
    if (assignee !== null && !isTaskId(assignee)) return { outcome: BAD };
    const target = assignee === null ? null : (await membersOf(issue.team.id)).find((member) => member.id === assignee);
    if (target === undefined) return { outcome: REFUSED };
    const given = (fresh: LinearIssue): boolean => (target === null ? fresh.assigneeId === null : isAssignedTo(fresh, target.email));
    if (given(issue)) return 'same';
    const { id: issueId, identifier, title } = issue;
    return {
      update: { assigneeId: target?.id ?? null },
      log: { kind: 'assign', askerName: name, issueId, identifier, title, assigneeId: target?.id ?? null, assigneeName: target?.name ?? null },
      gives: target?.email ?? null,
      back: (before) => {
        if (given(before)) return null;
        const { assigneeName, assigneeEmail } = before;
        // The very account, since an address may stand for another one by then.
        const former = before.assigneeAccountId ?? before.assigneeId;
        const formerName = former === null ? null : personName(people, { name: assigneeName ?? '', email: assigneeEmail ?? '' });
        return {
          update: { assigneeId: former },
          unchanged: given,
          gives: assigneeEmail?.toLowerCase() ?? null,
          log: (askerName) => ({ kind: 'assign', askerName, issueId, identifier, title, assigneeId: former, assigneeName: formerName }),
        };
      },
    };
  };

  const planLabels = async ({ issue }: OpenTask, value: unknown): Promise<Plan> => {
    if (typeof value !== 'object' || value === null) return { outcome: BAD };
    const added = idList((value as { added?: unknown }).added, LABELS_CHANGE_MAX);
    const removed = idList((value as { removed?: unknown }).removed, LABELS_CHANGE_MAX);
    if (added === null || removed === null || added.some((id) => removed.includes(id))) return { outcome: BAD };
    const available = await linear.listTeamLabels(issue.team.id);
    const usable = new Set(liveLabels(available).map((label) => label.id));
    if (!added.every((id) => usable.has(id))) return { outcome: REFUSED };
    const fits = (current: readonly string[], adding: readonly string[], removing: readonly string[]): boolean =>
      oneOfEachGroup(available, adding, [...current.filter((id) => !removing.includes(id) && !adding.includes(id)), ...adding]);
    const current = issue.labelIds ?? [];
    const adding = added.filter((id) => !current.includes(id));
    const removing = removed.filter((id) => current.includes(id));
    if (adding.length === 0 && removing.length === 0) return 'same';
    /** What the change as it is sent does to a task with these labels. */
    const delta = (before: readonly string[]) => ({ put: adding.filter((id) => !before.includes(id)), taken: removing.filter((id) => before.includes(id)) });
    const updateOf = (added: string[], removed: string[]): IssueUpdate => ({ ...(added.length === 0 ? {} : { addedLabelIds: added }), ...(removed.length === 0 ? {} : { removedLabelIds: removed }) });
    return {
      update: updateOf(adding, removing),
      // One label of a group that takes one, judged by the labels the task has right before the write.
      holds: ({ labelIds = [] }) => {
        const { put, taken } = delta(labelIds);
        return fits(labelIds, put, taken);
      },
      back: ({ labelIds: before = [] }) => {
        const { put, taken } = delta(before);
        if (put.length === 0 && taken.length === 0) return null;
        return {
          update: updateOf(taken, put),
          unchanged: ({ labelIds = [] }) => put.every((id) => labelIds.includes(id)) && !taken.some((id) => labelIds.includes(id)) && fits(labelIds, taken, put),
        };
      },
      counts: { added: adding.length, removed: removing.length },
    };
  };

  /** Title and text together, written on the version the page read; a title or text changed since is not overwritten. */
  const planText = ({ issue }: OpenTask, title: unknown, text: unknown, version: unknown): Plan => {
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
    return {
      update: { ...(newTitle ? { title: named } : {}), ...(newText ? { description: written } : {}) },
      holds: (fresh) => textVersion(fresh) === version,
      // `holds`: the title and text of the last read are the ones of this one.
      back: () => ({
        update: { ...(newTitle ? { title: issue.title } : {}), ...(newText ? { description: before } : {}) },
        unchanged: (fresh) => (!newTitle || sameText(fresh.title, named)) && (!newText || sameText(fresh.description, written)),
      }),
    };
  };

  const plan = (found: OpenTask, kind: ChangeKind, body: Record<string, unknown>): Plan | Promise<Plan> => {
    const { issue, name: askerName } = found;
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
        const has = (fresh: LinearIssue): boolean => (fresh.priority ?? 0) === priority;
        return has(issue) ? 'same' : { update: { priority }, back: (before) => (has(before) ? null : { update: { priority: before.priority ?? 0 }, unchanged: has }) };
      }
      case 'due': {
        const { due } = body;
        if (!isDue(due)) return { outcome: BAD };
        const has = (fresh: LinearIssue): boolean => fresh.dueDate === due;
        if (has(issue)) return 'same';
        const { id: issueId, identifier, title } = issue;
        const log = (name: string, dueDate: string | null): ChangePayload => ({ kind: 'set_due_date', askerName: name, issueId, identifier, title, dueDate });
        return { update: { dueDate: due }, log: log(askerName, due), back: ({ dueDate: former }) => (former === due ? null : { update: { dueDate: former }, unchanged: has, log: (name) => log(name, former) }) };
      }
    }
  };

  /** Whether who has the task may be changed by this person: in a team of theirs alone, an own task elsewhere stays with them. */
  const mayAssign = async (kind: ChangeKind, { inTeam }: OpenTask): Promise<boolean> => kind !== 'assignee' || (await inTeam());

  /** Gives the task what it had before the change, while it is still open to the person and still has what the change gave it. */
  const restore = async (userId: number, { kind, issueId, teamId, update, unchanged, log, gives }: HeldChange): Promise<ChatOutcome> => {
    const holds = async (found: OpenTask): Promise<boolean> => found.issue.team.id === teamId && unchanged(found.issue) && (await mayAssign(kind, found));
    const found = await openTask(answer, userId, issueId);
    if (found === null || !(await holds(found))) return REFUSED;
    try {
      await linear.updateIssue(issueId, update, stillOpenTask(answer, userId, found, holds));
      if (gives != null && gives === found.email) await tookThemself(userId, issueId);
      if (log !== undefined) await logChange(linear, log(found.name), found.issue, stillAdmitted(userId), people);
      await answer.taskChanged?.(found.issue.parentId ?? issueId);
      return ok();
    } finally {
      boards?.changed(teamId);
    }
  };

  const takeBack = async (userId: number, undo: string): Promise<ChatOutcome> => {
    const held = undos.get(undo);
    if (held === undefined || held.userId !== userId || clock().getTime() - held.at > UNDO_MS) return REFUSED;
    // Taken before the first read, so a second press finds nothing.
    undos.delete(undo);
    try {
      const outcome = held.kind === 'deleted' ? await deletion.restore(userId, held).finally(() => boards?.changed()) : await restore(userId, held);
      // A part that did not come back: the same undo asks for the rest, for a minute from this press.
      if (held.kind === 'deleted' && outcome.kind === 'ok' && (outcome.body as { state?: unknown }).state === 'parts' && !newerThan(held)) {
        held.at = clock().getTime();
        undos.set(undo, held);
        return outcome;
      }
      if (outcome.kind === 'ok') logger.info({ event: 'task_change_undone', change: held.kind }, 'task change undone');
      return outcome;
    } catch (error) {
      // Asked again while its minute lasts, unless a newer change went through meanwhile: nothing was written, or it brought
      // back a deletion, which changes nothing when repeated.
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
      const below = await deletion.partsBelow(userId, issueId);
      if (below === null) return { refusal: DELETE_PARTS_HIDDEN };
      const parts = await deletion.partNames(issueId);
      return { subTasks: below.count, ...(parts === null ? {} : { parts }) };
    } catch (error) {
      logError(logger, error, 'sub_tasks_failed');
      return undefined;
    }
  };
  const shownMembers = (members: readonly Member[]): { id: string; name: string }[] => members.map(({ id, name }) => ({ id, name }));

  /** The teams this person may make a task in today, with the name the task carries; null for no such right. */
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
    /** What may be chosen for one task, or with `team` for a new task there, and the values it has now. */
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
          const found = await openTask(answer, userId, id);
          if (found === null) {
            // The main task of a task for several people that went to the trash without a part of it.
            const asked = (await deletesTask(access, userId, rank, id)) ? await deletion.question(userId, id) : null;
            return asked === null ? REFUSED : ok(asked);
          }
          const { issue } = found;
          const deletes = await mayDeleteTask(answer, userId, rank, found);
          const [{ states, labels, members: all }, below, open] = await Promise.all([choicesOf(issue.team.id), deletes ? countedSubTasks(userId, issue.id) : undefined, inTeamNow(found, logger)]);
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
          const found = await openTask(answer, userId, id);
          if (found === null) return REFUSED;
          const planned = await plan(found, kind, body);
          if (planned === 'same') return ok();
          if ('outcome' in planned) return planned.outcome;
          const { issue } = found;
          let before = issue;
          const holds = async (fresh: OpenTask): Promise<boolean> => {
            before = fresh.issue;
            const held = fresh.issue.team.id === issue.team.id && (planned.holds?.(fresh.issue) ?? true);
            stale = kind === 'text' && !held;
            return held && (await mayAssign(kind, fresh));
          };
          try {
            await linear.updateIssue(issue.id, planned.update, stillOpenTask(answer, userId, found, holds));
            if (planned.gives != null && planned.gives === found.email) await tookThemself(userId, issue.id);
            logger.info({ event: 'task_changed', change: kind, ...planned.counts }, 'task changed');
            await answer.taskChanged?.(issue.parentId ?? issue.id);
            const undo = keepChange(userId, before, kind, planned.back(before));
            if (planned.log !== undefined && undo !== undefined) await logChange(linear, planned.log, before, stillAdmitted(userId), people);
            return ok(undo === undefined ? {} : { undo });
          } finally {
            boards?.changed(issue.team.id);
          }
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
          } finally {
            // Its parts may lie in other teams.
            boards?.changed();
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
          const made = await answer.createByPerson(userId, sent, ids, (earlier) => holdsAll(earlier, sent, owner?.email ?? null, stateId)).finally(() => boards?.changed(team));
          if (made === 'refused') return REFUSED;
          if (made === 'unchecked') return { kind: 'ok', body: { state: 'down' } };
          // Never `ok`: what was sent this time is not what the task holds.
          if (made !== 'done') return { kind: 'ok', body: { state: 'exists', id: made.otherwise } };
          if (owner !== null && owner === assignees.me) await tookThemself(userId, issueIn(team, id));
          logger.info({ event: 'task_created', labels: chosen.length }, 'task created');
          // The page's id is the task's: only its workspace is named before it, as every task id is.
          return ok({ id: issueIn(team, id) });
        } catch (error) {
          return failure(logger, error);
        }
      }),
  };

  return { calls, stateMoved: (userId, issue, stateId) => keepChange(userId, issue, 'state', stateBack(issue, stateId)) };
}
