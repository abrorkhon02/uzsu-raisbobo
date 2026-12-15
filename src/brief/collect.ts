import { berlinDate, type IsoDate } from '../clock';
import type { GitHubClient } from '../github/types';
import type { HealthChecker, HealthLine } from '../health/checks';
import type { LinearClient, LinearIssue } from '../linear/types';
import { singleLine, truncate } from '../text';
import type { BriefGitHubSection, BriefIssueLine, BriefLinearSection, BriefRepo, BriefTeamGroup } from './types';

/** The most issues one brief reads. */
export const BRIEF_ISSUE_LIMIT = 250;
/** Lines shown per team, per section. */
export const MAX_LINES_PER_TEAM = 8;
/** Longest issue title on a line. */
export const MAX_TITLE_LENGTH = 60;
/** An issue in progress with no change for this many days is stuck. */
export const STUCK_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export async function readLinear(linear: LinearClient, now: Date): Promise<BriefLinearSection | null> {
  try {
    const issues = await linear.listIssues({ openOnly: true, limit: BRIEF_ISSUE_LIMIT });
    return collectLinear(issues, berlinDate(now), now);
  } catch {
    return null;
  }
}

/** Classifies the open issues by the Berlin date of `now`. */
export function collectLinear(issues: readonly LinearIssue[], today: IsoDate, now: Date): BriefLinearSection {
  const overdue: LinearIssue[] = [];
  const dueToday: LinearIssue[] = [];
  const stuck: LinearIssue[] = [];
  const stuckBefore = now.getTime() - STUCK_DAYS * DAY_MS;
  for (const issue of issues) {
    if (issue.dueDate !== null && issue.dueDate < today) overdue.push(issue);
    if (issue.dueDate === today) dueToday.push(issue);
    if (issue.state.type === 'started') {
      const updated = Date.parse(issue.updatedAt);
      if (Number.isFinite(updated) && updated < stuckBefore) stuck.push(issue);
    }
  }
  overdue.sort((a, b) => compareText(a.dueDate ?? '', b.dueDate ?? '') || compareText(a.identifier, b.identifier));
  dueToday.sort((a, b) => compareText(a.identifier, b.identifier));
  stuck.sort((a, b) => compareText(a.updatedAt, b.updatedAt) || compareText(a.identifier, b.identifier));
  return {
    overdue: groupByTeam(overdue, (issue) => issueLine(issue, daysBetween(issue.dueDate ?? today, today))),
    overdueCount: overdue.length,
    dueToday: groupByTeam(dueToday, (issue) => issueLine(issue)),
    dueTodayCount: dueToday.length,
    stuck: groupByTeam(stuck, (issue) => issueLine(issue)),
    stuckCount: stuck.length,
    url: workspaceUrl((overdue[0] ?? dueToday[0] ?? stuck[0] ?? issues[0])?.url),
  };
}

/** The workspace page of an issue's link (https://linear.app/<workspace>); null when it is not an https link. */
function workspaceUrl(issueUrl: string | undefined): string | null {
  if (issueUrl === undefined) return null;
  try {
    const url = new URL(issueUrl);
    const workspace = url.pathname.split('/')[1];
    return url.protocol === 'https:' && workspace ? `${url.origin}/${workspace}` : null;
  } catch {
    return null;
  }
}

export async function readGitHub(
  github: GitHubClient | null,
  repos: readonly string[],
  now: Date,
): Promise<BriefGitHubSection> {
  if (!github || repos.length === 0) return { configured: false, repos: [] };
  const results = await Promise.all(repos.map((repo) => readRepo(github, repo, now)));
  return { configured: true, repos: results };
}

async function readRepo(github: GitHubClient, repo: string, now: Date): Promise<BriefRepo> {
  try {
    const pulls = await github.pullRequests(repo);
    const branch = await github.defaultBranch(repo);
    const conclusion = await github.latestRunConclusion(repo, branch);
    const oldest = pulls.reduce<string | null>(
      (min, pull) => (min === null || pull.createdAt < min ? pull.createdAt : min),
      null,
    );
    const oldestMs = oldest === null ? Number.NaN : Date.parse(oldest);
    const oldestDays = Number.isFinite(oldestMs) ? Math.max(0, Math.floor((now.getTime() - oldestMs) / DAY_MS)) : null;
    return {
      repo,
      ok: true,
      open: pulls.length,
      drafts: pulls.filter((pull) => pull.draft).length,
      oldestDays,
      branch,
      ciFailing: conclusion === 'failure' || conclusion === 'timed_out',
    };
  } catch {
    return { repo, ok: false, open: 0, drafts: 0, oldestDays: null, branch: null, ciFailing: false };
  }
}

export async function readHealth(checker: HealthChecker, now: Date): Promise<HealthLine[] | null> {
  try {
    return await checker.run(now);
  } catch {
    return null;
  }
}

/** Sorts the issues by team name and caps each team at 8 lines. */
function groupByTeam(issues: readonly LinearIssue[], toLine: (issue: LinearIssue) => BriefIssueLine): BriefTeamGroup[] {
  const byTeam = new Map<string, LinearIssue[]>();
  for (const issue of issues) {
    const list = byTeam.get(issue.team.name);
    if (list) list.push(issue);
    else byTeam.set(issue.team.name, [issue]);
  }
  return [...byTeam.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([team, list]) => {
      const shown = list.slice(0, MAX_LINES_PER_TEAM);
      return { team, lines: shown.map(toLine), more: Math.max(0, list.length - shown.length) };
    });
}

function issueLine(issue: LinearIssue, daysLate?: number): BriefIssueLine {
  return {
    identifier: issue.identifier,
    title: truncate(singleLine(issue.title), MAX_TITLE_LENGTH),
    assignee: firstName(issue.assigneeName),
    url: issue.url,
    ...(daysLate === undefined ? {} : { daysLate }),
  };
}

function firstName(name: string | null): string {
  const trimmed = name?.trim();
  if (!trimmed) return 'nobody';
  return trimmed.split(/\s+/)[0] ?? 'nobody';
}

/** Whole days from one date to a later one. */
function daysBetween(from: IsoDate, to: IsoDate): number {
  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number) as [number, number, number];
  const [toYear, toMonth, toDay] = to.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / DAY_MS);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
