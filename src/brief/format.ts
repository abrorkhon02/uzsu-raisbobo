import { TIME_ZONE } from '../clock';
import { briefText, line } from '../copy';
import type { HealthLine } from '../health/checks';
import { safeUrl } from '../reminders/html';
import { escapeHtml, type Pick } from '../text';
import type { BriefData, BriefGitHubSection, BriefIssueLine, BriefLinearSection, BriefMailSection, BriefMessage, BriefTeamGroup } from './types';

const dateParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

const bold = (html: string): string => `<b>${html}</b>`;

/**
 * The brief as Telegram HTML: counts and the top item per service, with the
 * team lists held back as details. A section or count with nothing to show
 * is left out; a service with nothing to report says it is quiet. Every
 * value from outside goes through escapeHtml.
 */
export function formatBrief(data: BriefData, now: Date, pick: Pick): BriefMessage {
  const head = `${bold(`Morning, ${escapeHtml(dateLabel(now))}.`)} ${escapeHtml(line('briefGreeting', pick))}`;
  const linear = linearBlock(data.linear);
  const mail = data.mail ? mailBlock(data.mail) : null;
  const github = githubBlock(data.github);
  const health = healthBlock(data.health);
  const blocks = [linear.lines, ...(mail ? [mail] : []), ...(github ? [github.lines] : []), health];
  // Days with something to read get a gap between sections; quiet days stay compact.
  const busy = linear.busy || (github?.busy ?? false);
  const body = blocks.map((block) => block.join('\n')).join(busy ? '\n\n' : '\n');
  return {
    summary: `${head}\n\n${body}`,
    details: data.linear === null ? null : detailsText(data.linear),
    linearUrl: data.linear?.url ?? null,
  };
}

function heading(name: string): string {
  return bold(name);
}

function quiet(name: string): string {
  return `${heading(name)} · ${briefText.quiet}`;
}

function link(item: BriefIssueLine): string {
  const url = safeUrl(item.url);
  const id = escapeHtml(item.identifier);
  return url === null ? id : `<a href="${escapeHtml(url)}">${id}</a>`;
}

function lateLabel(item: BriefIssueLine): string {
  return item.daysLate === undefined ? '' : ` · ${item.daysLate} d`;
}

function itemText(item: BriefIssueLine): string {
  return `${link(item)} ${escapeHtml(item.title)} · ${escapeHtml(item.assignee)}${lateLabel(item)}`;
}

/** The most urgent single item: the longest overdue, else the first due today, else the first stuck. */
function topItem(section: BriefLinearSection): BriefIssueLine | null {
  const first = (groups: readonly BriefTeamGroup[]): BriefIssueLine[] => groups.flatMap((group) => group.lines);
  const overdue = first(section.overdue);
  if (overdue.length > 0) return overdue.reduce((best, item) => ((item.daysLate ?? 0) > (best.daysLate ?? 0) ? item : best));
  return first(section.dueToday)[0] ?? first(section.stuck)[0] ?? null;
}

function linearBlock(section: BriefLinearSection | null): { lines: string[]; busy: boolean } {
  if (section === null) return { lines: [`${heading(briefText.headings.linear)} · ${briefText.unreadable}`], busy: false };
  const counts = [
    section.overdueCount > 0 ? bold(`${briefText.headings.overdue} · ${section.overdueCount}`) : null,
    section.stuckCount > 0 ? bold(`${briefText.headings.stuck} · ${section.stuckCount}`) : null,
    section.dueTodayCount > 0 ? `${briefText.headings.dueToday} · ${section.dueTodayCount}` : null,
  ].filter((part): part is string => part !== null);
  if (counts.length === 0) return { lines: [quiet(briefText.headings.linear)], busy: false };
  const top = topItem(section);
  return {
    lines: [heading(briefText.headings.linear), counts.join(' · '), ...(top === null ? [] : [`Top: ${itemText(top)}`])],
    busy: true,
  };
}

/** One line per mailbox; the label shows only when there is more than one mailbox. */
function mailBlock(section: BriefMailSection): string[] {
  if (section.mailboxes.length === 0) return [quiet(briefText.headings.mail)];
  const labelled = section.mailboxes.length > 1;
  const rows = section.mailboxes.map((mailbox) => {
    const prefix = labelled ? `${escapeHtml(mailbox.label)}: ` : '';
    if (mailbox.unread === null) return `${prefix}${briefText.unreadable}`;
    const parts = [
      mailbox.unread.unread > 0 ? `${mailbox.unread.unread} unread` : null,
      mailbox.unread.waiting > 0 ? `${mailbox.unread.waiting} waiting over 2 days` : null,
    ].filter((part): part is string => part !== null);
    return `${prefix}${parts.length === 0 ? 'nothing unread' : parts.join(' · ')}`;
  });
  return [heading(briefText.headings.mail), ...rows];
}

/** Null when GitHub is not configured: there is nothing to say about it. */
function githubBlock(section: BriefGitHubSection): { lines: string[]; busy: boolean } | null {
  if (!section.configured) return null;
  const rows = section.repos.flatMap((repo) => {
    const name = `<code>${escapeHtml(repo.repo)}</code>`;
    if (!repo.ok) return [`${name} ${briefText.unreadable}`];
    const parts = [
      repo.open > 0 ? `${repo.open} open` : null,
      repo.drafts > 0 ? `${repo.drafts} ${repo.drafts === 1 ? 'draft' : 'drafts'}` : null,
      repo.open > 0 && repo.oldestDays !== null ? `oldest ${repo.oldestDays} d` : null,
      repo.ciFailing && repo.branch !== null ? `⚠️ CI failing on ${escapeHtml(repo.branch)}` : null,
    ].filter((part): part is string => part !== null);
    return parts.length === 0 ? [] : [`${name} ${parts.join(' · ')}`];
  });
  if (rows.length === 0) return { lines: [quiet(briefText.headings.github)], busy: false };
  return { lines: [heading(briefText.headings.github), ...rows], busy: true };
}

function healthBlock(health: readonly HealthLine[] | null): string[] {
  if (health === null) return [`${heading(briefText.headings.health)} · ${briefText.unreadable}`];
  const down = health.filter((entry) => !entry.ok);
  if (down.length === 0) return [quiet(briefText.headings.health)];
  return [heading(briefText.headings.health), ...down.map((entry) => `⚠️ ${escapeHtml(entry.label)} ${escapeHtml(entry.detail)}`)];
}

/** The full team lists of every Linear group that has items; null when there are none. */
function detailsText(section: BriefLinearSection): string | null {
  const parts = [
    detailsGroup(briefText.headings.overdue, section.overdueCount, section.overdue),
    detailsGroup(briefText.headings.dueToday, section.dueTodayCount, section.dueToday),
    detailsGroup(briefText.headings.stuck, section.stuckCount, section.stuck),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join('\n\n');
}

function detailsGroup(name: string, count: number, groups: readonly BriefTeamGroup[]): string | null {
  if (count === 0 || groups.length === 0) return null;
  const rows = groups.flatMap((group) => [
    bold(escapeHtml(group.team)),
    ...group.lines.map((item) => `• ${itemText(item)}`),
    ...(group.more > 0 ? [`+${group.more} more`] : []),
  ]);
  return [bold(`${name} · ${count}`), ...rows].join('\n');
}

/** "Sun 8 Nov" in the Berlin calendar. */
function dateLabel(now: Date): string {
  const parts = dateParts.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}`;
}
