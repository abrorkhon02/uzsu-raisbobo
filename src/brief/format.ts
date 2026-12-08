import { TIME_ZONE } from '../clock';
import { briefText, line } from '../copy';
import type { HealthLine } from '../health/checks';
import type { Pick } from '../text';
import type { BriefData, BriefLinearSection, BriefMailSection, BriefTeamGroup } from './types';

const dateParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

/** The whole brief as plain text, in the fixed shape from docs/SPEC.md. */
export function formatBrief(data: BriefData, now: Date, pick: Pick): string {
  const out: string[] = [];
  out.push(`${line('briefGreeting', pick)}  ·  ${dateLabel(now)}`);
  out.push('');
  out.push(briefText.headings.linear);
  if (data.linear === null) {
    out.push(briefText.linearFailed);
  } else {
    pushLinear(out, data.linear);
  }
  if (data.mail) {
    out.push('');
    out.push(briefText.headings.mail);
    pushMail(out, data.mail);
  }
  out.push('');
  out.push(briefText.headings.github);
  pushGitHub(out, data.github.configured, data.github.repos);
  out.push('');
  out.push(briefText.headings.health);
  pushHealth(out, data.health);
  return out.join('\n');
}

function pushLinear(out: string[], section: BriefLinearSection): void {
  out.push(`${briefText.headings.overdue} (${section.overdueCount})`);
  pushGroups(out, section.overdue);
  out.push(`${briefText.headings.dueToday} (${section.dueTodayCount})`);
  pushGroups(out, section.dueToday);
  out.push(`${briefText.headings.stuck} (${section.stuckCount})`);
  pushGroups(out, section.stuck);
}

/** Counts only: a mailbox that cannot be read says so without stopping the rest. */
function pushMail(out: string[], section: BriefMailSection): void {
  if (section.mailboxes.length === 0) {
    out.push(briefText.empty);
    return;
  }
  for (const line of section.mailboxes) {
    if (line.unread === null) {
      out.push(briefText.mailFailed(line.label));
      continue;
    }
    out.push(`${line.label}: ${line.unread.unread} unread, ${line.unread.waiting} waiting over 2 days`);
  }
}

function pushGroups(out: string[], groups: readonly BriefTeamGroup[]): void {
  if (groups.length === 0) {
    out.push(briefText.empty);
    return;
  }
  for (const group of groups) {
    out.push(group.team);
    for (const item of group.lines) {
      const late = item.daysLate === undefined ? '' : ` · ${item.daysLate} d late`;
      out.push(`  ${item.identifier} ${item.title} · ${item.assignee}${late}`);
    }
    if (group.more > 0) out.push(`  +${group.more} more`);
  }
}

function pushGitHub(out: string[], configured: boolean, repos: BriefData['github']['repos']): void {
  if (!configured) {
    out.push(briefText.githubNotConfigured);
    return;
  }
  if (repos.length === 0) {
    out.push(briefText.empty);
    return;
  }
  for (const repo of repos) {
    if (!repo.ok) {
      out.push(briefText.githubFailed(repo.repo));
      continue;
    }
    const drafts = `${repo.drafts} ${repo.drafts === 1 ? 'draft' : 'drafts'}`;
    let text = `${repo.repo}: ${repo.open} open (${drafts})`;
    if (repo.oldestDays !== null) {
      text += `, oldest ${repo.oldestDays} ${repo.oldestDays === 1 ? 'day' : 'days'}`;
    }
    if (repo.ciFailing && repo.branch !== null) text += ` · CI on ${repo.branch} failing`;
    out.push(text);
  }
}

function pushHealth(out: string[], health: readonly HealthLine[] | null): void {
  if (health === null) {
    out.push(briefText.healthFailed);
    return;
  }
  if (health.length === 0) {
    out.push(briefText.empty);
    return;
  }
  out.push(health.map((entry) => `${entry.label} ${entry.detail}`).join(' · '));
}

/** "Sun, 8 Nov" in the Berlin calendar. */
function dateLabel(now: Date): string {
  const parts = dateParts.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')}, ${part('day')} ${part('month')}`;
}
