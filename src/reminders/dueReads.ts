import type { LinearClient, LinearIssue, LinearUser } from '../linear/types';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { addDays, DAYS_BEFORE } from './dates';
import { BOARD_ISSUE_LIMIT } from './issues';
import type { IsoDate } from './types';

export interface DueRead {
  /** The active users of every workspace; those of a workspace that did not answer are the last ones known. */
  users: LinearUser[];
  /** The tasks due by the early-reminder day or overdue, by lower-case assignee email. */
  tasks: Map<string, LinearIssue[]>;
  /** The workspaces that answered, with the lower-case emails of their users. */
  answered: { client: LinearClient; emails: Set<string> }[];
  /** The workspaces that did not answer; `emails` is null when their users were never read. */
  failed: { label: string; emails: Set<string> | null }[];
}

/** Adds the issues to `into` by lower-case assignee email. */
export function groupByAssignee(issues: readonly LinearIssue[], into: Map<string, LinearIssue[]>): void {
  for (const issue of issues) {
    const email = issue.assigneeEmail?.toLowerCase();
    if (email !== undefined) into.set(email, [...(into.get(email) ?? []), issue]);
  }
}

/** One read of the due tasks per workspace, so one that does not answer leaves the others usable. */
export class DueReader {
  private readonly known = new Map<LinearClient, LinearUser[]>();

  /** `workspaces`: one client per workspace, whose ids carry the workspace label. */
  constructor(
    private readonly workspaces: readonly LinearClient[],
    private readonly logger: Logger,
  ) {}

  async read(today: IsoDate): Promise<DueRead> {
    const result: DueRead = { users: [], tasks: new Map(), answered: [], failed: [] };
    await Promise.all(
      this.workspaces.map(async (client) => {
        const [users, issues] = await Promise.allSettled([
          client.listUsers(),
          client.listIssues({ openOnly: true, dueOnOrBefore: addDays(today, DAYS_BEFORE), limit: BOARD_ISSUE_LIMIT }),
        ]);
        if (users.status === 'fulfilled') this.known.set(client, users.value);
        const known = this.known.get(client);
        result.users.push(...(known ?? []));
        if (users.status === 'rejected' || issues.status === 'rejected') {
          for (const read of [users, issues]) if (read.status === 'rejected') logError(this.logger, read.reason, 'reminder_issue_fetch_failed');
          result.failed.push({
            label: client.workspaceLabels?.()[0] ?? '',
            emails: known === undefined ? null : new Set(known.map((user) => user.email.toLowerCase())),
          });
          return;
        }
        result.answered.push({ client, emails: new Set(users.value.map((user) => user.email.toLowerCase())) });
        groupByAssignee(issues.value, result.tasks);
      }),
    );
    return result;
  }
}

/** How long the list of Linear users is used before it is read again. */
const USERS_TTL_MS = 10 * 60 * 1000;
/** From this age on a list that cannot be read again is not used either: addresses may have changed hands since. */
const USERS_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * The Linear users of every workspace for button presses, notices and the brief. A workspace that
 * does not answer keeps the users last read for an hour; after that, and when
 * it was never read, the call fails, because a person could be matched wrongly.
 */
export class LinearUsers {
  private readonly known = new Map<LinearClient, { users: LinearUser[]; at: number }>();
  private reading: Promise<LinearUser[]> | undefined;

  constructor(
    private readonly workspaces: readonly LinearClient[],
    private readonly clock: Clock,
  ) {}

  /** A call made while the lists are being read shares that read. */
  read(): Promise<LinearUser[]> {
    this.reading ??= this.readLists().finally(() => (this.reading = undefined));
    return this.reading;
  }

  private async readLists(): Promise<LinearUser[]> {
    const now = this.clock().getTime();
    const lists = await Promise.all(
      this.workspaces.map(async (client) => {
        const known = this.known.get(client);
        if (known !== undefined && now - known.at < USERS_TTL_MS) return known.users;
        try {
          const users = await client.listUsers();
          this.known.set(client, { users, at: now });
          return users;
        } catch (error) {
          if (known === undefined || now - known.at >= USERS_MAX_AGE_MS) throw error;
          return known.users;
        }
      }),
    );
    return lists.flat();
  }
}
