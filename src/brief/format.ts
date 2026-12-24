import { TIME_ZONE } from '../clock';
import { briefText, line } from '../copy';
import type { HealthLine } from '../health/checks';
import { expandableQuote } from '../format/html';
import { safeUrl } from '../reminders/html';
import { DAYS_BEFORE } from '../reminders/dates';
import { escapeHtml, singleLine, type Pick } from '../text';
import { meetingTime } from './card';
import type { BriefCountry, BriefData, BriefGitHubSection, BriefIssueLine, BriefLink, BriefLinearSection, BriefMailSection, BriefMessage } from './types';

const dateParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

const DUE_SOON = `Due in ${DAYS_BEFORE} days`;
const SNOOZED = 'Back from yesterday';
const UNMATCHED = 'could not match you in Linear';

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
  const meetings = (data.today?.meetings ?? []).map((meeting) => `${bold(meetingTime(meeting, data.today?.uk === true))} ${escapeHtml(singleLine(meeting.title))}`);
  const sections = [head, meetings.join('\n'), rows.join('\n'), quietNames.length === 0 ? '' : `${quietNames.join(', ')}: ${briefText.quiet}`, unreachedLine(data.unreached ?? [])].filter((part) => part !== '');
  return {
    summary: sections.join('\n\n'),
    details: teamDetails(data),
    linearUrl: data.linear?.url ?? null,
    ...(data.linear !== null && data.linear.countries.length > 1 ? { linearLinks: countryLinks(data.linear) } : {}),
  };
}

function unreachedLine(names: readonly string[]): string {
  return names.length === 0 ? '' : `Could not reach: ${names.map(escapeHtml).join(', ')}`;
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

function ageLabel(item: BriefIssueLine): string {
  if (item.daysLate !== undefined) return ` · ${item.daysLate} d late`;
  if (item.daysStuck !== undefined) return ` · ${item.daysStuck} d stuck`;
  return '';
}

function itemText(item: BriefIssueLine): string {
  return `${link(item)} ${escapeHtml(item.title)}${ageLabel(item)}`;
}

type LinearCounts = globalThis.Pick<BriefLinearSection, 'overdueCount' | 'dueTodayCount' | 'dueSoonCount' | 'snoozedCount' | 'stuckCount'>;

/** "⚠️ 3 overdue · 4 stuck"; the warning only when something is overdue. Null when every count is zero. */
function linearCounts(counts: LinearCounts): string | null {
  const { overdueCount: overdue, dueTodayCount: dueToday, dueSoonCount: dueSoon, snoozedCount: snoozed, stuckCount: stuck } = counts;
  const parts = [
    overdue > 0 ? `${overdue} overdue` : null,
    dueToday > 0 ? `${dueToday} due today` : null,
    dueSoon > 0 ? `${dueSoon} due in ${DAYS_BEFORE} days` : null,
    snoozed > 0 ? `${snoozed} back from yesterday` : null,
    stuck > 0 ? `${stuck} stuck` : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  return `${overdue > 0 ? '⚠️ ' : ''}${parts.join(' · ')}`;
}

function linearBlock(section: BriefLinearSection | null): { lines: Block; quiet: string[] } {
  const name = briefText.headings.linear;
  if (section === null) return { lines: [unreadable(name)], quiet: [] };
  if (section.workspaces.some((workspace) => !workspace.matched)) return unmatchedLinearBlock(section);
  if (section.countries.length < 2) {
    const counts = linearCounts(section);
    return counts === null ? { lines: null, quiet: [name] } : { lines: [serviceLine(name, counts)], quiet: [] };
  }
  const entries = section.countries.map((summary) => ({
    label: countryLabel(summary.country),
    counts: linearCounts(summary),
  }));
  const lines = entries.flatMap((entry) => (entry.counts === null ? [] : [serviceLine(entry.label, entry.counts)]));
  const quietEntries = entries.filter((entry) => entry.counts === null);
  const quiet = quietEntries.length === entries.length ? [name] : quietEntries.map((entry) => entry.label);
  return { lines: lines.length === 0 ? null : lines, quiet };
}

/**
 * The Linear lines when the recipient is missing from a workspace: one per
 * country, the missing one saying so; a single line when a workspace names no
 * country.
 */
function unmatchedLinearBlock(section: BriefLinearSection): { lines: Block; quiet: string[] } {
  const name = briefText.headings.linear;
  const text = (counts: string | null): string => [counts, UNMATCHED].filter((part) => part !== null).join(' · ');
  if (section.workspaces.some((workspace) => workspace.country === null)) {
    const counts = linearCounts(section);
    return { lines: [serviceLine(name, text(counts))], quiet: [] };
  }
  const lines: string[] = [];
  const quiet: string[] = [];
  for (const country of ['DE', 'UK'] as const) {
    const workspaces = section.workspaces.filter((workspace) => workspace.country === country);
    if (workspaces.length === 0) continue;
    const summary = section.countries.find((entry) => entry.country === country);
    const counts = summary ? linearCounts(summary) : null;
    if (workspaces.some((workspace) => !workspace.matched)) lines.push(serviceLine(countryLabel(country), text(counts)));
    else if (counts !== null) lines.push(serviceLine(countryLabel(country), counts));
    else quiet.push(countryLabel(country));
  }
  return { lines, quiet };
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

/** One team across the Linear states, with its lines and overflow counts. */
interface TeamDetails {
  id: string;
  name: string;
  country: BriefCountry | null;
  overdue: BriefIssueLine[];
  overdueMore: number;
  dueToday: BriefIssueLine[];
  dueTodayMore: number;
  dueSoon: BriefIssueLine[];
  dueSoonMore: number;
  snoozed: BriefIssueLine[];
  snoozedMore: number;
  stuck: BriefIssueLine[];
  stuckMore: number;
}

function teamTotal(lines: readonly BriefIssueLine[], more: number): number {
  return lines.length + more;
}

function compareId(a: BriefIssueLine, b: BriefIssueLine): number {
  return a.identifier < b.identifier ? -1 : a.identifier > b.identifier ? 1 : 0;
}

/** One team as a folded block: heading with the country, then overdue, due today, due in three days, put off and stuck lines. */
function teamBlock(team: TeamDetails): string {
  const heading = team.country === null ? escapeHtml(team.name) : `${escapeHtml(team.name)} · ${escapeHtml(briefText.countries[team.country])}`;
  const rows: string[] = [bold(heading)];
  const section = (name: string, lines: readonly BriefIssueLine[], more: number): void => {
    if (lines.length === 0) return;
    rows.push(italic(name), ...lines.map((item) => `• ${itemText(item)}`), ...(more > 0 ? [`+${more} more`] : []));
  };
  const overdue = [...team.overdue].sort((a, b) => (b.daysLate ?? 0) - (a.daysLate ?? 0) || compareId(a, b));
  const dueToday = [...team.dueToday].sort(compareId);
  const stuck = [...team.stuck].sort((a, b) => (b.daysStuck ?? 0) - (a.daysStuck ?? 0) || compareId(a, b));
  section(briefText.headings.overdue, overdue, team.overdueMore);
  section(briefText.headings.dueToday, dueToday, team.dueTodayMore);
  section(DUE_SOON, [...team.dueSoon].sort(compareId), team.dueSoonMore);
  section(SNOOZED, [...team.snoozed].sort(compareId), team.snoozedMore);
  section(briefText.headings.stuck, stuck, team.stuckMore);
  return expandableQuote(rows.join('\n'));
}

/**
 * The folded detail blocks: one per Linear team (most urgent first: overdue
 * count, due today, due in three days, stuck, then name). Empty when there are no team blocks.
 */
function teamDetails(data: BriefData): string[] {
  const blocks: string[] = [];
  const section = data.linear;
  if (section !== null) {
    const teams = new Map<string, TeamDetails>();
    const add = (groups: readonly { teamId: string; team: string; country: BriefCountry | null; lines: BriefIssueLine[]; more: number }[], key: 'overdue' | 'dueToday' | 'dueSoon' | 'snoozed' | 'stuck'): void => {
      for (const group of groups) {
        let team = teams.get(group.teamId);
        if (!team) {
          team = { id: group.teamId, name: group.team, country: group.country, overdue: [], overdueMore: 0, dueToday: [], dueTodayMore: 0, dueSoon: [], dueSoonMore: 0, snoozed: [], snoozedMore: 0, stuck: [], stuckMore: 0 };
          teams.set(group.teamId, team);
        }
        team[key].push(...group.lines);
        team[`${key}More`] += group.more;
      }
    };
    add(section.overdue, 'overdue');
    add(section.dueToday, 'dueToday');
    add(section.dueSoon, 'dueSoon');
    add(section.snoozed, 'snoozed');
    add(section.stuck, 'stuck');
    const ordered = [...teams.values()].sort(
      (a, b) =>
        teamTotal(b.overdue, b.overdueMore) - teamTotal(a.overdue, a.overdueMore) ||
        teamTotal(b.dueToday, b.dueTodayMore) - teamTotal(a.dueToday, a.dueTodayMore) ||
        teamTotal(b.dueSoon, b.dueSoonMore) - teamTotal(a.dueSoon, a.dueSoonMore) ||
        teamTotal(b.stuck, b.stuckMore) - teamTotal(a.stuck, a.stuckMore) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    for (const team of ordered) blocks.push(teamBlock(team));
  }
  return blocks;
}

/** "Sun 8 Nov" in the Berlin calendar. */
function dateLabel(now: Date): string {
  const parts = dateParts.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')}`;
}
