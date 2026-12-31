import { createHmac } from 'node:crypto';
import type { Access } from '../access';
import { berlinDate, type Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { workspaceCountry } from '../linear/country';
import type { TeamAccess } from '../linear/teamAccess';
import { CLOSED_STATE_TYPES, LinearError, type LinearClient, type LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { PERSON_ISSUE_LIMIT, isAssignedTo, isRemoved, orderTasks } from '../reminders/issues';
import type { ActionService } from '../services/actions';
import { shownTask, statusOfState } from '../web/taskCalls';
import { teamPeople } from '../web/taskEdits';
import type { Departure } from './departures';
import type { LeavingLinear } from './leavingLinear';
import type { LeavingRights } from './leavingRights';
import { standing } from './rules';
import type { PositionCountry, PositionStore } from './types';
import { firstName } from './words';

// The open tasks of somebody who left, and the hand-over of them. A suspended account is found by no listing by address,
// so each account is looked up by itself. Nothing is reassigned unless somebody chose whom for.

/** How long what a card says of the open tasks is trusted before it is asked again. */
const TASK_COUNT_TTL_MS = 60 * 1000;

export interface LeavingTasksDeps {
  linear: LinearClient;
  /** Whose boards the person who hands over reaches: only tasks of these are listed and given away. */
  teamAccess: Pick<TeamAccess, 'teamsOf'>;
  accounts: Pick<LeavingLinear, 'addresses' | 'theirs'>;
  rights: LeavingRights;
  positions: PositionStore;
  access: Pick<Access, 'freshTier'>;
  /** The change of assignee, with the rights and the line in Linear of the press on a card. */
  actions: Pick<ActionService, 'assignByPerson' | 'createRights'>;
  people: People;
  doneStateName: string;
  /** Told of a task that was handed over, so that what a group reads of it follows. */
  taskChanged: (issueId: string) => Promise<void>;
  /** Told after a hand-over how many open tasks lie outside the teams of whoever did it. Never rejects. */
  tellOwner: (departure: Departure, count: number) => Promise<void>;
  botToken: string;
  clock: Clock;
  logger: Logger;
}

/** One account of somebody, in one workspace of the country. */
export interface LeftAccount {
  id: string;
  email: string;
  active: boolean;
}

/** A person the task form offers; `key` names them to the page, which never gets an address. */
export interface Offered {
  key: string;
  name: string;
}

export interface LeftTask {
  id: string;
  title: string;
  due: string | null;
  late: number;
  status: string;
  /** The keys of those this task can go to. */
  can: string[];
}

/** The open tasks as the reader of a card stands to them: how many they can hand over, and how many lie outside their teams, which is for the owner alone to hear; null for the owner, who reaches every team. */
export interface OpenTasks {
  count: number;
  outside: number | null;
}

export interface HandOverList {
  tasks: LeftTask[];
  people: Offered[];
}

/** `gone`: done, removed or no longer theirs. `unsure`: Linear may have done it. */
export type Handed = 'done' | 'gone' | 'refused' | 'not_member' | 'failed' | 'unsure';
export interface HandedTask {
  id: string;
  state: Handed;
  words: string;
}

const HANDED_WORDS: Record<Exclude<Handed, 'done'>, string> = {
  gone: 'Changed meanwhile',
  refused: 'Not allowed',
  not_member: 'Not in this team',
  failed: 'Not done',
  unsure: 'Not confirmed',
};

/** One in review still waits for somebody; only a closed or removed one does not. */
const stillOpen = (issue: LinearIssue): boolean => !isRemoved(issue) && !CLOSED_STATE_TYPES.includes(issue.state.type);

/** Whether the task is with this very account, under the address it was proven by: either may have moved since the account was read. */
const isWith = ({ id, email }: LeftAccount, issue: LinearIssue): boolean => issue.assigneeAccountId === id && isAssignedTo(issue, email);

/** Whether the tasks of this departure can be handed over: the person is out, and nothing runs by itself any more. */
export const handable = ({ state, stopped }: Pick<Departure, 'state' | 'stopped'>): boolean => state === 'left' || (state === 'leaving' && stopped !== null);

export class LeavingTasks {
  private readonly runs = new KeyedLock();
  /** By departure and reader. */
  private readonly counts = new Map<string, { at: number; count: OpenTasks | undefined }>();
  /** By departure: the tasks a press here has given, or may have given, to somebody, as the key of whom. */
  private readonly given = new Map<string, Map<string, string>>();

  constructor(private readonly deps: LeavingTasksDeps) {}

  /** The accounts of the person in the workspaces of the country, suspended ones too, as far as they are proven to be theirs for this reader. Fails when Linear does not answer. */
  async accountsOf(reader: number, userId: number, country: PositionCountry): Promise<LeftAccount[]> {
    const { linear, accounts } = this.deps;
    const { emails } = await accounts.addresses(userId);
    const found = new Map<string, LeftAccount>();
    for (const workspace of (linear.workspaceLabels?.() ?? []).filter((label) => workspaceCountry(label) === country)) {
      for (const email of emails) {
        const account = await linear.accountByEmail(email, workspace);
        if (account !== null && !account.app && (await accounts.theirs(reader, userId, account))) found.set(account.id, { id: account.id, email: account.email.toLowerCase(), active: account.active });
      }
    }
    return [...found.values()];
  }

  /** The accounts of somebody who left that Linear lists under no address, in every country they left. */
  async suspendedOf(reader: number, userId: number, left: readonly PositionCountry[]): Promise<string[]> {
    const ids: string[] = [];
    for (const country of left) ids.push(...(await this.accountsOf(reader, userId, country)).filter(({ active }) => !active).map(({ id }) => id));
    return ids;
  }

  /**
   * What the card of this person says of the open tasks, null when Linear did not say, and nothing for somebody
   * who may not hand them over. The card is read every few seconds, so both are asked at most once a minute; the list and
   * the hand-over ask the right again each time.
   */
  async onCard(actor: number, departure: Departure): Promise<OpenTasks | null | undefined> {
    if (!handable(departure)) return undefined;
    const now = this.deps.clock().getTime();
    const key = `${departure.id}:${actor}`;
    const known = this.counts.get(key);
    if (known !== undefined && now - known.at < TASK_COUNT_TTL_MS) return known.count;
    try {
      const open = (await this.may(actor, departure)) ? await this.open(actor, departure) : undefined;
      const count = open === undefined ? undefined : { count: open.issues.length, outside: open.outside };
      this.counts.set(key, { at: now, count });
      return count;
    } catch (error) {
      logError(this.deps.logger, error, 'departure_tasks_failed');
      return null;
    }
  }

  /** Has the tasks counted anew at the next look. */
  forget(departureId: string): void {
    for (const key of this.counts.keys()) if (key.startsWith(`${departureId}:`)) this.counts.delete(key);
  }

  /** Whether this person may still see and hand over what the departed had: above them as when it ended, and an exec now. */
  async may(actor: number, departure: Departure): Promise<boolean> {
    const { access, rights, positions } = this.deps;
    if ((await access.freshTier(actor)).kind !== 'exec') return false;
    if ((await rights.stillMay(await rights.ask(actor), departure, positions)) !== 'allowed') return false;
    // Back in the country, their tasks are theirs again.
    return !standing(await rights.read(departure.userId, positions)).some((position) => position.country === departure.country);
  }

  /** The open tasks and who the task form offers for each; null for somebody who may not. Fails when Linear does not answer. */
  async list(actor: number, departure: Departure): Promise<HandOverList | null> {
    if (!handable(departure) || !(await this.may(actor, departure))) return null;
    const { issues } = await this.open(actor, departure);
    this.forget(departure.id);
    const teams = await this.teamsOf(departure, issues);
    const offered = new Map<string, string>();
    const today = berlinDate(this.deps.clock());
    const tasks = issues.map((issue) => {
      const members = teams.get(issue.team.id)!;
      for (const { key, name } of members) offered.set(key, name);
      const { id, title, due, late, status } = shownTask(issue, today, statusOfState(issue.state, this.deps.doneStateName) ?? 'todo');
      return { id, title, due, late, status, can: members.map(({ key }) => key) };
    });
    return { tasks, people: [...offered].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /**
   * Gives each named task to its new person, one after the other. The right and the task are read again right before each
   * write: one that was done, removed or moved meanwhile is left alone. Any task that is not on the list of this departure
   * gets one and the same answer, unread, so that nobody learns of a task by its id. Null for somebody who may not.
   */
  async hand(actor: number, departure: Departure, picks: readonly { task: string; to: string }[]): Promise<HandedTask[] | null> {
    return this.runs.run(departure.id, async () => {
      if (!handable(departure) || !(await this.may(actor, departure))) return null;
      const { issues } = await this.open(actor, departure, { fresh: true });
      const open = new Map(issues.map((issue) => [issue.id, issue]));
      const left = await this.accountsOf(actor, departure.userId, departure.country);
      const rights = await this.deps.actions.createRights(actor);
      const results: HandedTask[] = [];
      for (const { task, to } of picks) results.push(await this.handOne(actor, departure, rights?.askerName ?? '', left, open.get(task), task, to));
      this.forget(departure.id);
      this.deps.logger.info({ event: 'departure_tasks_handed', tasks: results.length, done: results.filter(({ state }) => state === 'done').length }, 'tasks of a departure handed over');
      if (results.some(({ state }) => state === 'done')) await this.tellOutside(actor, departure);
      return results;
    });
  }

  /** Tells the owner what lies outside the teams of `actor`, counted once the work is done. Never rejects: what was handed over stands. */
  private async tellOutside(actor: number, departure: Departure): Promise<void> {
    try {
      const { outside } = await this.open(actor, departure, { fresh: true });
      if (outside !== null) await this.deps.tellOwner(departure, outside);
    } catch (error) {
      logError(this.deps.logger, error, 'departure_owner_failed');
    }
  }

  private async handOne(actor: number, departure: Departure, askerName: string, left: readonly LeftAccount[], listed: LinearIssue | undefined, task: string, to: string): Promise<HandedTask> {
    const { linear, people, actions, accounts, logger } = this.deps;
    const not = (state: Exclude<Handed, 'done'>): HandedTask => ({ id: task, state, words: HANDED_WORDS[state] });
    try {
      // Handed over by an earlier press whose answer was lost.
      const again = listed === undefined && this.given.get(departure.id)?.get(task) === to;
      const issue = again ? await linear.getIssue(task) : listed;
      if (issue === undefined || issue === null) return not('gone');
      const target = (await teamPeople(linear, people, issue.team.id)).find((member) => this.keyOf(member.email) === to && !left.some(({ email }) => email === member.email));
      if (target === undefined) return not(listed === undefined ? 'gone' : 'not_member');
      const done = (): HandedTask => ({ id: task, state: 'done', words: `Handed to ${firstName(target.name)}` });
      if (listed === undefined) return isAssignedTo(issue, target.email) ? done() : not('gone');
      const outcome = await actions.assignByPerson(
        actor,
        { kind: 'assign', askerName, issueId: issue.id, identifier: issue.identifier, title: issue.title, assigneeId: target.id, assigneeName: target.name },
        async () => {
          if (!(await this.may(actor, departure))) return false;
          const proven: LeftAccount[] = [];
          for (const account of left) if (await accounts.theirs(actor, departure.userId, account)) proven.push(account);
          // The last read before the send. The gate judged the team the task was in when it was listed.
          const fresh = await linear.getIssue(issue.id);
          return fresh !== null && fresh.team.id === issue.team.id && stillOpen(fresh) && proven.some((account) => isWith(account, fresh));
        },
      );
      if (outcome === 'refused') return not('refused');
      if (outcome === 'changed') return not((await this.may(actor, departure)) ? 'gone' : 'refused');
      this.gave(departure.id, task, to);
      await this.deps.taskChanged(issue.parentId ?? issue.id);
      return done();
    } catch (error) {
      logError(logger, error, 'departure_hand_failed');
      const unsure = error instanceof LinearError && error.mayHaveWritten;
      if (unsure && listed !== undefined) this.gave(departure.id, task, to);
      return not(unsure ? 'unsure' : 'failed');
    }
  }

  private gave(departureId: string, task: string, to: string): void {
    this.given.set(departureId, (this.given.get(departureId) ?? new Map<string, string>()).set(task, to));
  }

  /** The open tasks of every account of theirs in the country, the longest waiting first: those of the teams of `actor`, and how many lie `outside` them, null for whoever reaches all. */
  private async open(actor: number, { userId, country }: Pick<Departure, 'userId' | 'country'>, options: { fresh?: boolean } = {}): Promise<{ issues: LinearIssue[]; outside: number | null }> {
    const { linear, teamAccess } = this.deps;
    const teamIds = await teamAccess.teamsOf(actor, options);
    const found = new Map<string, LinearIssue>();
    for (const account of await this.accountsOf(actor, userId, country)) {
      for (const issue of await linear.listIssues({ assigneeId: account.id, openOnly: true, limit: PERSON_ISSUE_LIMIT })) {
        if (!isRemoved(issue) && isWith(account, issue)) found.set(issue.id, issue);
      }
    }
    const issues = [...found.values()].filter((issue) => teamIds === null || teamIds.has(issue.team.id));
    return { issues: orderTasks(issues), outside: teamIds === null ? null : found.size - issues.length };
  }

  /** The people of each of these teams, without the one who left. */
  private async teamsOf({ userId }: Departure, issues: readonly LinearIssue[]): Promise<Map<string, (Offered & { id: string })[]>> {
    const { linear, people, accounts } = this.deps;
    const own = new Set((await accounts.addresses(userId)).emails);
    const teams = new Map<string, (Offered & { id: string })[]>();
    for (const teamId of new Set(issues.map((issue) => issue.team.id))) {
      teams.set(teamId, (await teamPeople(linear, people, teamId)).filter(({ email }) => !own.has(email)).map(({ id, email, name }) => ({ id, name, key: this.keyOf(email) })));
    }
    return teams;
  }

  /** One key for a person in every workspace. */
  private keyOf(email: string): string {
    return createHmac('sha256', this.deps.botToken).update(`assignee:${email}`).digest('base64url').slice(0, 22);
  }
}
