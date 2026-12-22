import type { LinearClient, LinearIssue, LinearUser } from '../linear/types';
import { logError, type Logger } from '../logger';
import { addDays, DAYS_BEFORE } from './dates';
import { BOARD_ISSUE_LIMIT } from './issues';
import type { IsoDate } from './types';

export interface DueRead {
  /** The active users of every workspace; those of a workspace that did not answer are the last ones known. */
  users: LinearUser[];
  /** The tasks due by the early-reminder day or overdue, by lower-case assignee email. */
  tasks: Map<string, LinearIssue[]>;
  /** The workspaces that did not answer; `emails` is null when their users were never read. */
  failed: { label: string; emails: Set<string> | null }[];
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
    const result: DueRead = { users: [], tasks: new Map(), failed: [] };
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
        for (const issue of issues.value) {
          const email = issue.assigneeEmail?.toLowerCase();
          if (email !== undefined) result.tasks.set(email, [...(result.tasks.get(email) ?? []), issue]);
        }
      }),
    );
    return result;
  }
}
