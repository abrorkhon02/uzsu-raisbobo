import { berlinDate, type IsoDate } from '../clock';
import type { GitHubClient } from '../github/types';
import type { HealthChecker, HealthLine } from '../health/checks';
import { workspaceCountry } from '../linear/country';
import type { LinearClient, LinearIssue } from '../linear/types';
import { addDays, DAYS_BEFORE } from '../reminders/dates';
import type { Recipient } from '../reminders/directory';
import { listAssigned } from '../reminders/issues';
import { singleLine, truncate } from '../text';
import type { BriefCountry, BriefCountrySummary, BriefGitHubSection, BriefIssueLine, BriefLinearSection, BriefRepo, BriefTeamGroup, BriefWorkspace } from './types';

/** Lines shown per team, per section. */
export const MAX_LINES_PER_TEAM = 8;
/** Longest issue title on a line. */
export const MAX_TITLE_LENGTH = 60;
/** An issue in progress with no change for this many days is stuck. */
export const STUCK_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The recipient's own open issues, matched as the reminder run matches them.
 * Without a match nothing is read, never everybody's issues. A failure
 * in any workspace drops the whole section.
 */
export async function readLinear(
  linear: LinearClient,
  find: () => Promise<Recipient | null>,
  now: Date,
  snoozedFor?: (reader: Recipient, now: Date) => Promise<LinearIssue[]>,
  listed?: (issues: readonly LinearIssue[]) => Promise<LinearIssue[]>,
): Promise<BriefLinearSection | null> {
  try {
    const reader = await find();
    const email = reader?.assigneeEmail ?? null;
    const workspaces = await matchWorkspaces(linear, email);
    const assigned = email === null ? [] : await listAssigned(linear, email);
    const issues = listed === undefined ? assigned : await listed(assigned);
    const snoozed = reader === null || snoozedFor === undefined ? [] : await snoozedFor(reader, now);
    return collectLinear(issues, berlinDate(now), now, workspaces, new Set(snoozed.map((issue) => issue.id)));
  } catch {
    return null;
  }
}

/**
 * Whether the recipient has a user in each workspace. The issue list alone
 * cannot tell: an unmatched workspace answers it with nothing. A workspace is
 * reached through one of its teams.
 */
async function matchWorkspaces(linear: LinearClient, email: string | null): Promise<BriefWorkspace[]> {
  const teamByWorkspace = new Map<string, string>();
  for (const team of await linear.listTeams()) teamByWorkspace.set(team.id.slice(0, Math.max(0, team.id.indexOf(':'))), team.id);
  return Promise.all(
    [...teamByWorkspace.values()].map(async (teamId) => ({
      country: idCountry(teamId),
      matched: email !== null && (await linear.findUserInWorkspace(email, teamId)) !== null,
    })),
  );
}

/** Classifies the open issues by the Berlin date of `now`. */
export function collectLinear(
  issues: readonly LinearIssue[],
  today: IsoDate,
  now: Date,
  workspaces: readonly BriefWorkspace[] = [],
  snoozedIds: ReadonlySet<string> = new Set(),
): BriefLinearSection {
  const overdue: LinearIssue[] = [];
  const dueToday: LinearIssue[] = [];
  const dueSoon: LinearIssue[] = [];
  const snoozed: LinearIssue[] = [];
  const soon = addDays(today, DAYS_BEFORE);
  const stuck: LinearIssue[] = [];
  const stuckBefore = now.getTime() - STUCK_DAYS * DAY_MS;
  for (const issue of issues) {
    if (issue.dueDate !== null && issue.dueDate < today) overdue.push(issue);
    else if (issue.dueDate === today) dueToday.push(issue);
    else if (issue.dueDate === soon) dueSoon.push(issue);
    else if (snoozedIds.has(issue.id)) snoozed.push(issue);
    if (issue.state.type === 'started') {
      const updated = Date.parse(issue.updatedAt);
      if (Number.isFinite(updated) && updated < stuckBefore) stuck.push(issue);
    }
  }
  overdue.sort((a, b) => compareText(a.dueDate ?? '', b.dueDate ?? '') || compareText(a.identifier, b.identifier));
  dueToday.sort((a, b) => compareText(a.identifier, b.identifier));
  dueSoon.sort((a, b) => compareText(a.identifier, b.identifier));
  snoozed.sort((a, b) => compareText(a.identifier, b.identifier));
  stuck.sort((a, b) => compareText(a.updatedAt, b.updatedAt) || compareText(a.identifier, b.identifier));
  const countries = summarizeCountries(issues, { overdue, dueToday, dueSoon, snoozed, stuck });
  return {
    overdue: groupByTeam(overdue, (issue) => issueLine(issue, daysBetween(issue.dueDate ?? today, today))),
    overdueCount: overdue.length,
    dueToday: groupByTeam(dueToday, (issue) => issueLine(issue)),
    dueTodayCount: dueToday.length,
    dueSoon: groupByTeam(dueSoon, (issue) => issueLine(issue)),
    dueSoonCount: dueSoon.length,
    snoozed: groupByTeam(snoozed, (issue) => issueLine(issue)),
    snoozedCount: snoozed.length,
    stuck: groupByTeam(stuck, (issue) => issueLine(issue, undefined, stuckDays(issue, now))),
    stuckCount: stuck.length,
    url: firstWorkspaceUrl([...overdue, ...dueToday, ...dueSoon, ...snoozed, ...stuck, ...issues]),
    countries,
    workspaces,
  };
}

/** The country of an issue from its workspace label, the prefix of the merged id (DE_IT:..., UK_EXEC:...). */
export function issueCountry(issue: LinearIssue): BriefCountry | null {
  return idCountry(issue.id);
}

function idCountry(id: string): BriefCountry | null {
  const at = id.indexOf(':');
  return at <= 0 ? null : workspaceCountry(id.slice(0, at));
}

/** Counts per country that has open issues, or an empty list when any issue has no known country. */
function summarizeCountries(
  open: readonly LinearIssue[],
  lists: Record<'overdue' | 'dueToday' | 'dueSoon' | 'snoozed' | 'stuck', readonly LinearIssue[]>,
): BriefCountrySummary[] {
  const countries: BriefCountry[] = ['DE', 'UK'];
  if (open.some((issue) => issueCountry(issue) === null)) return [];
  return countries.filter((country) => open.some((issue) => issueCountry(issue) === country)).map((country) => {
    const mine = (list: readonly LinearIssue[]): LinearIssue[] => list.filter((issue) => issueCountry(issue) === country);
    const [late, today, soon, back, idle] = [mine(lists.overdue), mine(lists.dueToday), mine(lists.dueSoon), mine(lists.snoozed), mine(lists.stuck)];
    return {
      country,
      overdueCount: late.length,
      dueTodayCount: today.length,
      dueSoonCount: soon.length,
      snoozedCount: back.length,
      stuckCount: idle.length,
      url: firstWorkspaceUrl([...late, ...today, ...soon, ...back, ...idle, ...mine(open)]),
    };
  });
}

/** The first valid https workspace page among the issues' links, in the given order. */
function firstWorkspaceUrl(issues: readonly LinearIssue[]): string | null {
  for (const issue of issues) {
    const url = workspaceUrl(issue.url);
    if (url !== null) return url;
  }
  return null;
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
      reviews: pulls.filter((pull) => !pull.draft).map(({ number, title, author }) => ({ title, url: `https://github.com/${repo}/pull/${number}`, ...(author === undefined ? {} : { author }) })),
    };
  } catch {
    return { repo, ok: false, open: 0, drafts: 0, oldestDays: null, branch: null, ciFailing: false, reviews: [] };
  }
}

export async function readHealth(checker: HealthChecker, now: Date): Promise<HealthLine[] | null> {
  try {
    return await checker.run(now);
  } catch {
    return null;
  }
}

/** Groups the issues by team (the workspace-prefixed team id), sorts the teams by name and caps each at 8 lines. */
function groupByTeam(issues: readonly LinearIssue[], toLine: (issue: LinearIssue) => BriefIssueLine): BriefTeamGroup[] {
  const byTeam = new Map<string, LinearIssue[]>();
  for (const issue of issues) {
    const list = byTeam.get(issue.team.id);
    if (list) list.push(issue);
    else byTeam.set(issue.team.id, [issue]);
  }
  return [...byTeam.entries()]
    .sort(([idA, a], [idB, b]) => compareText(a[0]!.team.name, b[0]!.team.name) || compareText(idA, idB))
    .map(([, list]) => {
      const shown = list.slice(0, MAX_LINES_PER_TEAM);
      return {
        teamId: list[0]!.team.id,
        team: list[0]!.team.name,
        country: issueCountry(list[0]!),
        lines: shown.map(toLine),
        more: Math.max(0, list.length - shown.length),
      };
    });
}

function issueLine(issue: LinearIssue, daysLate?: number, daysStuck?: number): BriefIssueLine {
  return {
    identifier: issue.identifier,
    title: truncate(singleLine(issue.title), MAX_TITLE_LENGTH),
    url: issue.url,
    ...(daysLate === undefined ? {} : { daysLate }),
    ...(daysStuck === undefined ? {} : { daysStuck }),
  };
}

function stuckDays(issue: LinearIssue, now: Date): number | undefined {
  const updated = Date.parse(issue.updatedAt);
  return Number.isFinite(updated) ? Math.max(0, Math.floor((now.getTime() - updated) / DAY_MS)) : undefined;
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
