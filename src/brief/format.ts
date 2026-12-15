import { TIME_ZONE } from '../clock';
import { briefText, line } from '../copy';
import type { HealthLine } from '../health/checks';
import { safeUrl } from '../reminders/html';
import { escapeHtml, type Pick } from '../text';
import type { BriefCountry, BriefData, BriefGitHubSection, BriefIssueLine, BriefLink, BriefLinearSection, BriefMailSection, BriefMessage } from './types';

const dateParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

const bold = (html: string): string => `<b>${html}</b>`;
const italic = (html: string): string => `<i>${html}</i>`;

/** One service of the brief: its lines, or null when it has nothing to say. */
type Block = string[] | null;

/**
 * The brief as Telegram HTML: one line per service with data, label and
 * counts together, and the services with nothing to say folded into one
 * closing line. The team lists go in an expandable quote under the summary. Every value from
 * outside goes through escapeHtml.
 */
export function formatBrief(data: BriefData, now: Date, pick: Pick): BriefMessage {
  const head = `${bold(`Morning, ${escapeHtml(dateLabel(now))}.`)} ${escapeHtml(line('briefGreeting', pick))}`;
  const linear = linearBlock(data.linear);
  const mail = data.mail ? mailBlock(data.mail) : null;
  const github = githubBlock(data.github);
  const health = healthBlock(data.health);
  const rows = [linear.lines, mail?.lines ?? null, github?.lines ?? null, health.lines].flatMap((block) => block ?? []);
  const quietNames = [...linear.quiet, ...(mail?.quiet ? [briefText.headings.mail] : []), ...(github?.quiet ? [briefText.headings.github] : []), ...(health.quiet ? [briefText.headings.health] : [])];
  const sections = [head, rows.join('\n'), quietNames.length === 0 ? '' : `${quietNames.join(', ')}: ${briefText.quiet}`].filter((part) => part !== '');
  return {
    summary: sections.join('\n\n'),
    details: data.linear === null ? null : detailsText(data.linear),
    linearUrl: data.linear?.url ?? null,
    ...(data.linear !== null && data.linear.countries.length > 1 ? { linearLinks: countryLinks(data.linear) } : {}),
  };
}

function countryLinks(section: BriefLinearSection): BriefLink[] {
  return section.countries.flatMap((summary) => (summary.url === null ? [] : [{ label: countryLabel(summary.country), url: summary.url }]));
}

function countryLabel(country: BriefCountry): string {
  return `${briefText.headings.linear} ${country}`;
}

function serviceLine(label: string, text: string): string {
  return `${bold(label)} ${text}`;
}

function unreadable(label: string): string {
  return serviceLine(label, briefText.unreadable);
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

/** "⚠️ 3 overdue · 4 stuck"; the warning only when something is overdue. Null when every count is zero. */
function linearCounts(overdue: number, dueToday: number, stuck: number): string | null {
  const parts = [
    overdue > 0 ? `${overdue} overdue` : null,
    dueToday > 0 ? `${dueToday} due today` : null,
    stuck > 0 ? `${stuck} stuck` : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  return `${overdue > 0 ? '⚠️ ' : ''}${parts.join(' · ')}`;
}

function linearBlock(section: BriefLinearSection | null): { lines: Block; quiet: string[] } {
  const name = briefText.headings.linear;
  if (section === null) return { lines: [unreadable(name)], quiet: [] };
  if (section.countries.length < 2) {
    const counts = linearCounts(section.overdueCount, section.dueTodayCount, section.stuckCount);
    return counts === null ? { lines: null, quiet: [name] } : { lines: [serviceLine(name, counts)], quiet: [] };
  }
  const entries = section.countries.map((summary) => ({
    label: countryLabel(summary.country),
    counts: linearCounts(summary.overdueCount, summary.dueTodayCount, summary.stuckCount),
  }));
  const lines = entries.flatMap((entry) => (entry.counts === null ? [] : [serviceLine(entry.label, entry.counts)]));
  const quietEntries = entries.filter((entry) => entry.counts === null);
  const quiet = quietEntries.length === entries.length ? [name] : quietEntries.map((entry) => entry.label);
  return { lines: lines.length === 0 ? null : lines, quiet };
}

/** One line per mailbox that has something to say; the label joins the heading when there is more than one mailbox. */
function mailBlock(section: BriefMailSection): { lines: Block; quiet: boolean } {
  const name = briefText.headings.mail;
  const labelled = section.mailboxes.length > 1;
  const lines = section.mailboxes.flatMap((mailbox) => {
    const label = labelled ? `${name} ${escapeHtml(mailbox.label)}` : name;
    if (mailbox.unread === null) return [unreadable(label)];
    const parts = [
      mailbox.unread.unread > 0 ? `${mailbox.unread.unread} unread` : null,
      mailbox.unread.waiting > 0 ? `${mailbox.unread.waiting} waiting 2 d+` : null,
    ].filter((part): part is string => part !== null);
    return parts.length === 0 ? [] : [serviceLine(label, parts.join(' · '))];
  });
  return lines.length === 0 ? { lines: null, quiet: true } : { lines, quiet: false };
}

/** Null when GitHub is not configured: there is nothing to say about it. */
function githubBlock(section: BriefGitHubSection): { lines: Block; quiet: boolean } | null {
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
  if (rows.length === 0) return { lines: null, quiet: true };
  const [first, ...rest] = rows;
  return { lines: [serviceLine(briefText.headings.github, first!), ...rest], quiet: false };
}

function healthBlock(health: readonly HealthLine[] | null): { lines: Block; quiet: boolean } {
  const name = briefText.headings.health;
  if (health === null) return { lines: [unreadable(name)], quiet: false };
  const down = health.filter((entry) => !entry.ok);
  if (down.length === 0) return { lines: null, quiet: true };
  return { lines: [serviceLine(name, down.map((entry) => `⚠️ ${escapeHtml(entry.label)} ${escapeHtml(entry.detail)}`).join(' · '))], quiet: false };
}

/**
 * The full team lists of every Linear state that has items, grouped by
 * country when both countries have items; null when there are none.
 */
function detailsText(section: BriefLinearSection): string | null {
  const states = [
    { name: briefText.headings.overdue, count: section.overdueCount, groups: section.overdue },
    { name: briefText.headings.dueToday, count: section.dueTodayCount, groups: section.dueToday },
    { name: briefText.headings.stuck, count: section.stuckCount, groups: section.stuck },
  ].filter((state) => state.count > 0 && state.groups.length > 0);
  if (states.length === 0) return null;
  const buckets: (BriefCountry | null)[] = ['DE', 'UK', null];
  const present = buckets.filter((country) => states.some((state) => state.groups.some((group) => group.country === country)));
  const headed = present.includes('DE') && present.includes('UK');
  const blocks = present.map((country) => {
    const rows = states.flatMap((state) => {
      const groups = state.groups.filter((group) => group.country === country);
      if (groups.length === 0) return [];
      const more = groups.reduce((sum, group) => sum + group.more, 0);
      return [italic(state.name), ...groups.flatMap((group) => group.lines.map((item) => `• ${itemText(item)}`)), ...(more > 0 ? [`+${more} more`] : [])];
    });
    return [...(headed && country !== null ? [bold(briefText.countries[country])] : []), ...rows].join('\n');
  });
  return blocks.join('\n\n');
}

/** "Sun 8 Nov" in the Berlin calendar. */
function dateLabel(now: Date): string {
  const parts = dateParts.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}`;
}
