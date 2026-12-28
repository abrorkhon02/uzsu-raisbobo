import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues } from '../config';
import { COUNTRIES, workspaceCountry, type WorkspaceCountry } from '../linear/country';
import type { LinearIssue } from '../linear/types';

// config/departments.json: the Telegram groups that show Linear tasks, their
// topics and people, and the leadership group of each country. Server-only.

export const DEPARTMENTS_PATH = 'config/departments.json';

const emailSchema = z.email().max(254);

/** One department: a topic of the group, and the people whose tasks its board shows. */
export const departmentSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/, 'must be 2 to 32 lower-case letters, digits, - or _'),
    name: z.string().trim().min(1).max(60),
    emoji: z.string().trim().min(1).max(16),
    topicId: z.number().int().positive(),
    members: z.array(emailSchema).min(1, 'must list at least one member').max(100),
  })
  .strict();

const chatIdSchema = z.number().int().refine((n) => n < 0, 'must be a group chat id (a negative number)');
const workspaceSchema = z.string().trim().min(1).max(20);
const departmentList = z.array(departmentSchema).min(1).max(30);

type Report = (path: (string | number)[], message: string) => void;

/** Within one group: no topic of two departments and nobody in two places. Keys are unique in the whole file, because boards are stored by key. */
function checkPeople(group: { departments: DepartmentEntry[]; leadershipFor?: string[] | undefined }, keys: Set<string>, report: Report): void {
  const topics = new Set<number>();
  const members = new Set<string>();
  const place = (email: string, path: (string | number)[]): void => {
    const lower = email.toLowerCase();
    if (members.has(lower)) report(path, 'a member may be in only one department');
    members.add(lower);
  };
  group.departments.forEach((department, index) => {
    if (keys.has(department.key)) report(['departments', index, 'key'], 'listed twice');
    keys.add(department.key);
    if (topics.has(department.topicId)) report(['departments', index, 'topicId'], 'used by two departments');
    topics.add(department.topicId);
    department.members.forEach((email, memberIndex) => place(email, ['departments', index, 'members', memberIndex]));
  });
  group.leadershipFor?.forEach((email, index) => place(email, ['leadershipFor', index]));
}

/** The form for the Superheroes group alone, which shows a whole workspace. */
const oneGroupSchema = z
  .object({
    chatId: chatIdSchema,
    /** The label of the Linear workspace the group belongs to; without it nothing is posted in the group. */
    workspace: workspaceSchema.optional(),
    departments: departmentList,
  })
  .strict()
  .superRefine((config, ctx) => checkPeople(config, new Set(), (path, message) => ctx.addIssue({ code: 'custom', path, message })));

/** One Linear board: a team, by its key, in a workspace, by its label. */
const linearBoardSchema = z
  .object({ workspace: workspaceSchema, team: z.string().trim().min(1).max(20).transform((key) => key.toUpperCase()) })
  .strict();

const groupSchema = z
  .object({
    chatId: chatIdSchema,
    boards: z.array(linearBoardSchema).min(1).max(20),
    departments: departmentList.optional(),
    topic: departmentSchema.pick({ key: true, name: true, topicId: true }).strict().optional(),
    leadershipFor: z.array(emailSchema).max(100).optional(),
  })
  .strict();

const leadershipSchema = z.object({ chatId: chatIdSchema, topicId: z.number().int().positive().optional() }).strict();

/** The key of a leadership group's board. */
const leadershipKey = (country: WorkspaceCountry): string => `leadership-${country.toLowerCase()}`;

/** The form for several groups. */
const severalGroupsSchema = z
  .object({
    groups: z.array(groupSchema).min(1).max(30),
    leadership: z.object({ UK: leadershipSchema.optional(), DE: leadershipSchema.optional() }).strict().default({}),
  })
  .strict()
  .superRefine((config, ctx) => {
    const report: Report = (path, message) => ctx.addIssue({ code: 'custom', path, message });
    const chats = new Set<number>();
    const boards = new Set<string>();
    const keys = new Set<string>(COUNTRIES.map(leadershipKey));
    config.groups.forEach((group, index) => {
      const at: Report = (path, message) => report(['groups', index, ...path], message);
      if (chats.has(group.chatId)) at(['chatId'], 'listed twice');
      chats.add(group.chatId);
      group.boards.forEach(({ workspace, team }, boardIndex) => {
        const board = `${workspace}:${team}`;
        if (boards.has(board)) at(['boards', boardIndex], 'listed twice');
        boards.add(board);
      });
      if ((group.departments === undefined) === (group.topic === undefined)) at([], 'needs either departments or one topic');
      if (group.topic !== undefined) {
        if (group.leadershipFor !== undefined) at(['leadershipFor'], 'only for a group with departments');
        if (keys.has(group.topic.key)) at(['topic', 'key'], 'listed twice');
        keys.add(group.topic.key);
      }
      checkPeople({ departments: group.departments ?? [], leadershipFor: group.leadershipFor }, keys, at);
    });
    // A leadership task must never land in front of a wider group.
    for (const country of COUNTRIES) {
      const chat = config.leadership[country]?.chatId;
      if (chat !== undefined && chats.has(chat)) report(['leadership', country, 'chatId'], 'must not be one of the groups');
    }
  });

export type DepartmentEntry = z.infer<typeof departmentSchema>;

/** A group that shows the tasks of its Linear boards. */
export interface TaskGroup {
  chatId: number;
  /** The Linear boards; without `team` every board of the workspace. */
  boards: { workspace: string; team?: string }[];
  /** An exec group: one topic per department, chosen by the person. */
  departments: DepartmentEntry[];
  /** A department's own group: one topic for all its tasks. */
  topic?: { key: string; name: string; topicId: number } | undefined;
  /** The people whose tasks from these boards go to the leadership group of the country. */
  leadershipFor: string[];
}

export interface DepartmentsConfig {
  groups: TaskGroup[];
  leadership: Partial<Record<WorkspaceCountry, { chatId: number; topicId?: number | undefined }>>;
}

/** Nothing is shown in any group. */
export const NO_GROUPS: DepartmentsConfig = { groups: [], leadership: {} };

/** A topic that shows tasks, with one pinned board. */
export interface Place {
  /** The key its board is stored under. */
  key: string;
  /** The heading of its board. */
  name: string;
  chatId: number;
  /** Absent in a leadership group without topics. */
  topicId?: number | undefined;
}

type PlacedTask = Pick<LinearIssue, 'id' | 'labels' | 'team' | 'assigneeEmail'>;

const LEADERSHIP_LABEL = 'leadership';

const sameEmail = (email: string) => (other: string): boolean => other.toLowerCase() === email.toLowerCase();

/** The workspace label of a composite issue id (`LABEL:id`); empty for an id without one. */
export function workspaceOf(issueId: string): string {
  const at = issueId.indexOf(':');
  return at > 0 ? issueId.slice(0, at) : '';
}

function leadershipPlace({ leadership }: DepartmentsConfig, country: WorkspaceCountry | null): Place | null {
  const found = country === null ? undefined : leadership[country];
  return found === undefined ? null : { key: leadershipKey(country!), name: 'Leadership', chatId: found.chatId, topicId: found.topicId };
}

/** The leadership group of the country of a task's workspace; null when there is none. */
export const leadershipPlaceOf = (config: DepartmentsConfig, { id }: Pick<PlacedTask, 'id'>): Place | null => leadershipPlace(config, workspaceCountry(workspaceOf(id)));

const departmentPlace = ({ chatId }: TaskGroup, { key, name, topicId }: DepartmentEntry): Place => ({ key, name, chatId, topicId });
const topicPlace = ({ chatId, topic }: TaskGroup): Place | null => (topic === undefined ? null : { ...topic, chatId });

/** The place of a person's tasks from one workspace in a group with departments. */
function homeIn(config: DepartmentsConfig, group: TaskGroup, workspace: string, email: string): Place | null {
  if (group.leadershipFor.some(sameEmail(email))) return leadershipPlace(config, workspaceCountry(workspace));
  const department = group.departments.find(({ members }) => members.some(sameEmail(email)));
  return department === undefined ? null : departmentPlace(group, department);
}

/** The group whose boards hold the task. */
export function groupOf(config: DepartmentsConfig, { id, team }: Pick<PlacedTask, 'id' | 'team'>): TaskGroup | undefined {
  const workspace = workspaceOf(id);
  return config.groups.find(({ boards }) =>
    boards.some((board) => board.workspace === workspace && (board.team === undefined || board.team === team.key.toUpperCase())),
  );
}

export const isForLeadership = (labels: readonly string[]): boolean => labels.some((label) => label.trim().toLowerCase() === LEADERSHIP_LABEL);

/**
 * The one rule for where a task may be shown; null means in no group. A task
 * whose labels are not known in full is shown nowhere, because one of them may
 * be "leadership". The task's Linear board names the group. A department's own
 * group has one topic for everything. In an exec group the label "leadership"
 * goes first: such a task is shown in the leadership group of its country or
 * nowhere. Any other task goes by its assignee in Linear: to the leadership
 * group, or to the topic of their department.
 */
export function placeOf(config: DepartmentsConfig, task: PlacedTask): Place | null {
  const { id, labels, assigneeEmail } = task;
  const group = groupOf(config, task);
  if (group === undefined || labels === undefined) return null;
  if (group.topic !== undefined) return topicPlace(group);
  const workspace = workspaceOf(id);
  if (isForLeadership(labels)) return leadershipPlace(config, workspaceCountry(workspace));
  return assigneeEmail === null ? null : homeIn(config, group, workspace, assigneeEmail);
}

/** Whether a task of a configured board has no place because its group knows no department for the assignee. */
export function lacksDepartment(config: DepartmentsConfig, task: PlacedTask): boolean {
  const { id, labels, assigneeEmail } = task;
  const group = groupOf(config, task);
  if (group === undefined || group.topic !== undefined || assigneeEmail === null || labels === undefined || isForLeadership(labels)) return false;
  return !group.leadershipFor.some(sameEmail(assigneeEmail)) && homeIn(config, group, workspaceOf(id), assigneeEmail) === null;
}

const uniquePlaces = (places: readonly (Place | null)[]): Place[] => [...new Map(places.flatMap((place) => (place === null ? [] : [[place.key, place] as const]))).values()];

/** The places of the person with this Linear email in the exec groups, for lines about the person and not about a task. */
export function homesOf(config: DepartmentsConfig, email: string): Place[] {
  return uniquePlaces(config.groups.flatMap((group) => group.boards.map(({ workspace }) => homeIn(config, group, workspace, email))));
}

/**
 * The Linear team, as WORKSPACE:KEY, that takes a new task set in this chat: in a leadership group the board of its
 * country's exec group. Null in every other chat.
 */
export function homeTeam(config: DepartmentsConfig, chatId: number): string | null {
  const country = COUNTRIES.find((code) => config.leadership[code]?.chatId === chatId);
  if (country === undefined) return null;
  const board = config.groups
    .filter(({ departments }) => departments.length > 0)
    .flatMap(({ boards }) => boards)
    .find(({ workspace }) => workspaceCountry(workspace) === country);
  return board?.team === undefined ? null : `${board.workspace}:${board.team}`;
}

/** Every place of the settings. */
export function allPlaces(config: DepartmentsConfig): Place[] {
  return uniquePlaces([
    ...config.groups.flatMap((group) => [...group.departments.map((department) => departmentPlace(group, department)), topicPlace(group)]),
    ...COUNTRIES.map((country) => leadershipPlace(config, country)),
  ]);
}

/** Every chat that may show tasks. */
export function taskChats(config: DepartmentsConfig): number[] {
  return [...new Set(allPlaces(config).map(({ chatId }) => chatId))];
}

/**
 * Parses the file, in the form for one group, which must be the Superheroes
 * group (GROUP_CHAT_ID), or in the form for several. Every chat must be one of
 * `execChats`, the groups of kind `exec` in the access register: titles of
 * tasks and names of assignees are for execs only.
 */
export function parseDepartments(raw: unknown, groupChatId?: number, execChats?: readonly number[]): DepartmentsConfig {
  const config = typeof raw === 'object' && raw !== null && ('groups' in raw || 'leadership' in raw) ? parseGroups(raw) : parseOneGroup(raw, groupChatId);
  if (execChats !== undefined && taskChats(config).some((chatId) => !execChats.includes(chatId))) {
    throw new ConfigError(`${DEPARTMENTS_PATH}: every chatId must be a group of kind exec in the access register`);
  }
  return config;
}

function parseGroups(raw: unknown): DepartmentsConfig {
  const { groups, leadership } = checked(severalGroupsSchema, raw);
  return {
    groups: groups.map(({ departments = [], leadershipFor = [], ...group }) => ({ ...group, departments, leadershipFor })),
    leadership,
  };
}

function parseOneGroup(raw: unknown, groupChatId: number | undefined): DepartmentsConfig {
  const { chatId, workspace, departments } = checked(oneGroupSchema, raw);
  if (groupChatId !== undefined && chatId !== groupChatId) throw new ConfigError(`${DEPARTMENTS_PATH}: chatId must equal GROUP_CHAT_ID`);
  return { groups: [{ chatId, boards: workspace === undefined ? [] : [{ workspace }], departments, leadershipFor: [] }], leadership: {} };
}

function checked<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const result = schema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${DEPARTMENTS_PATH}: ${describeIssues(result.error)}`);
  return result.data;
}

/**
 * The file's contents, or null when it does not exist, which turns the
 * posts, boards and commands in groups off. A file that is present but invalid
 * stops the start.
 */
export function loadDepartments(groupChatId: number, execChats: readonly number[], path = DEPARTMENTS_PATH): DepartmentsConfig | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ConfigError(`${DEPARTMENTS_PATH}: is not valid JSON`);
  }
  const config = parseDepartments(raw, groupChatId, execChats);
  // The people of a department's own group need not be execs, and the posts, commands and notices still ask for one.
  if (config.groups.some(({ topic }) => topic !== undefined)) {
    throw new ConfigError(`${DEPARTMENTS_PATH}: a group with one topic for all its tasks is not supported yet`);
  }
  return config;
}
