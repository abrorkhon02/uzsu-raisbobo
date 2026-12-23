import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError, describeIssues } from '../config';

// config/departments.json: the topics of the Superheroes group and the
// people whose tasks each department's board shows. Server-only.

export const DEPARTMENTS_PATH = 'config/departments.json';

/** One department: a topic of the group, and the people whose tasks its board shows. */
export const departmentSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/, 'must be 2 to 32 lower-case letters, digits, - or _'),
    name: z.string().trim().min(1).max(60),
    emoji: z.string().trim().min(1).max(16),
    topicId: z.number().int().positive(),
    members: z.array(z.email().max(254)).min(1, 'must list at least one member').max(100),
  })
  .strict();

/** The group that holds one topic per department. */
export const departmentsSchema = z
  .object({
    chatId: z.number().int().refine((n) => n < 0, 'must be a group chat id (a negative number)'),
    /** The label of the Linear workspace the group belongs to; without it nothing is posted in the group. */
    workspace: z.string().trim().min(1).max(20).optional(),
    departments: z.array(departmentSchema).min(1).max(30),
  })
  .strict()
  .superRefine((config, ctx) => {
    const keys = new Set<string>();
    const topics = new Set<number>();
    const members = new Set<string>();
    config.departments.forEach((department, index) => {
      if (keys.has(department.key)) {
        ctx.addIssue({ code: 'custom', path: ['departments', index, 'key'], message: 'listed twice' });
      }
      keys.add(department.key);
      if (topics.has(department.topicId)) {
        ctx.addIssue({ code: 'custom', path: ['departments', index, 'topicId'], message: 'used by two departments' });
      }
      topics.add(department.topicId);
      department.members.forEach((email, memberIndex) => {
        const lower = email.toLowerCase();
        if (members.has(lower)) {
          ctx.addIssue({
            code: 'custom',
            path: ['departments', index, 'members', memberIndex],
            message: 'a member may be in only one department',
          });
        }
        members.add(lower);
      });
    });
  });

export type DepartmentEntry = z.infer<typeof departmentSchema>;
export type DepartmentsConfig = z.infer<typeof departmentsSchema>;

/** The department whose members include a Linear email, ignoring case. */
export function departmentOf(config: DepartmentsConfig, email: string): DepartmentEntry | undefined {
  const lower = email.toLowerCase();
  return config.departments.find((department) => department.members.some((member) => member.toLowerCase() === lower));
}

/** The workspace label of a composite issue id (`LABEL:id`); empty for an id without one. */
export function workspaceOf(issueId: string): string {
  const at = issueId.indexOf(':');
  return at > 0 ? issueId.slice(0, at) : '';
}

/** Whether a task may be shown in the group: only one of the group's own workspace. */
export function isGroupTask(config: DepartmentsConfig, issueId: string): boolean {
  return config.workspace !== undefined && workspaceOf(issueId) === config.workspace;
}

/**
 * Parses the file. `chatId` must equal the Superheroes group (GROUP_CHAT_ID):
 * RaisBobo stays in that one group, and the department topics are in it.
 */
export function parseDepartments(raw: unknown, groupChatId?: number): DepartmentsConfig {
  const result = departmentsSchema.safeParse(raw);
  if (!result.success) throw new ConfigError(`${DEPARTMENTS_PATH}: ${describeIssues(result.error)}`);
  if (groupChatId !== undefined && result.data.chatId !== groupChatId) {
    throw new ConfigError(`${DEPARTMENTS_PATH}: chatId must equal GROUP_CHAT_ID`);
  }
  return result.data;
}

/**
 * The file's contents, or null when it does not exist, which turns the
 * reminders, notices and boards off. A file that is present but invalid
 * stops the start.
 */
export function loadDepartments(groupChatId: number, path = DEPARTMENTS_PATH): DepartmentsConfig | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ConfigError(`${DEPARTMENTS_PATH}: is not valid JSON`);
  }
  return parseDepartments(raw, groupChatId);
}
