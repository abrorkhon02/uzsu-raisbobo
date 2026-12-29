import type { LinearIssue } from '../linear/types';
import { addDays } from '../reminders/dates';
import { isOpen, PERSON_ISSUE_LIMIT } from '../reminders/issues';
import type { IsoDate } from '../reminders/types';

/** A list older than this says nothing: polls run every five minutes, so three of them have failed. */
const STALE_AFTER_MS = 15 * 60 * 1000;

/** The Sunday that ends the week of a Berlin date. */
export function endOfWeek(day: IsoDate): IsoDate {
  return addDays(day, (7 - new Date(`${day}T00:00:00Z`).getUTCDay()) % 7);
}

/**
 * The open tasks of each person as the last new-task poll listed them, kept in memory, so that a press of Done asks
 * Linear nothing more. A task assigned since that poll is not known yet. Without a list, nobody has finished a week.
 */
export class WeekTasks {
  private readonly byEmail = new Map<string, { at: number; open: Map<string, IsoDate | null> }>();

  constructor(private readonly clock: () => Date) {}

  seen(email: string, listed: readonly LinearIssue[], doneStateName: string): void {
    // A list cut at the limit says nothing about what is beyond it.
    if (listed.length >= PERSON_ISSUE_LIMIT) return void this.byEmail.delete(email.toLowerCase());
    const open = new Map(listed.filter((issue) => isOpen(issue, doneStateName)).map((issue) => [issue.id, issue.dueDate]));
    this.byEmail.set(email.toLowerCase(), { at: this.clock().getTime(), open });
  }

  /** Takes a finished task off the list; true when it was due this week and nothing else due by Sunday is left. */
  finish(email: string, issueId: string, today: IsoDate): boolean {
    const known = this.byEmail.get(email.toLowerCase());
    if (known === undefined) return false;
    const due = known.open.get(issueId);
    const listed = known.open.delete(issueId);
    if (!listed || due == null || this.clock().getTime() - known.at > STALE_AFTER_MS) return false;
    const end = endOfWeek(today);
    return due >= today && due <= end && ![...known.open.values()].some((other) => other !== null && other <= end);
  }
}
