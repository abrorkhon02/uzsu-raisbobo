import { systemClock, type Clock } from '../clock';
import type { GitHubClient } from '../github/types';
import type { HealthChecker } from '../health/checks';
import type { LinearClient, LinearIssue } from '../linear/types';
import type { Recipient } from '../reminders/directory';
import type { Pick } from '../text';
import { readGitHub, readHealth, readLinear } from './collect';
import { briefCard } from './card';
import { formatBrief } from './format';
import { readMail, type BriefMailOptions } from './mail';
import type { BriefCounts, BriefData, BriefProvider, BriefResult, BriefToday } from './types';

export interface BriefBuilderOptions {
  linear: LinearClient;
  /** The recipient as the reminder run knows them, by Telegram id; null when no Linear user belongs to them. */
  reader: (telegramId: number) => Promise<Recipient | null>;
  /** Null when GitHub is not configured. */
  github: GitHubClient | null;
  repos: readonly string[];
  health: HealthChecker;
  clock?: Clock;
  pick: Pick;
  /** The MAIL section; absent when mail is off. */
  mail?: BriefMailOptions;
  /** The recipient's meetings of today; undefined while the calendar is off. */
  today?: (recipientId: number, now: Date) => Promise<BriefToday | undefined>;
  /** The tasks the reader put off until today. */
  snoozed?: (reader: Recipient, now: Date) => Promise<LinearIssue[]>;
  /** Of the reader's tasks those a list shows: a task for several people by their own part only. */
  listed?: (issues: readonly LinearIssue[]) => Promise<LinearIssue[]>;
  /** The people the last reminder run could not reach, for the owner's brief only. */
  unreached?: { owner: number; names: (now: Date) => Promise<string[]> };
}

/**
 * Builds the brief from live data: Linear through the workspace client,
 * GitHub and health. Every section fails on its own, so one unreachable
 * service never stops the message.
 */
export function createBriefBuilder(options: BriefBuilderOptions): BriefProvider {
  const clock = options.clock ?? systemClock;
  return {
    async build(recipientId: number): Promise<BriefResult> {
      const now = clock();
      const [linear, github, health, mail, unreached, today] = await Promise.all([
        readLinear(options.linear, () => options.reader(recipientId), now, options.snoozed, options.listed),
        readGitHub(options.github, options.repos, now),
        readHealth(options.health, now),
        options.mail ? readMail(options.mail, recipientId) : Promise.resolve(null),
        // The line is an extra: a failed read of it leaves the brief as it is.
        options.unreached?.owner === recipientId ? options.unreached.names(now).catch(() => []) : Promise.resolve([]),
        options.today?.(recipientId, now).catch((): BriefToday => ({ meetings: [], complete: false, uk: false })),
      ]);
      const data: BriefData = { linear, github, health, mail, unreached, ...(today === undefined ? {} : { today }) };
      return { message: formatBrief(data, now, options.pick), card: briefCard(data, now), counts: countBrief(data), tasksRead: linear !== null && linear.workspaces.some((workspace) => workspace.matched) };
    },
  };
}

/** The numbers the log line carries; no names, ids or titles. */
function countBrief(data: BriefData): BriefCounts {
  const repos = data.github.repos.filter((repo) => repo.ok);
  return {
    overdue: data.linear?.overdueCount ?? 0,
    dueToday: data.linear?.dueTodayCount ?? 0,
    dueSoon: data.linear?.dueSoonCount ?? 0,
    stuck: data.linear?.stuckCount ?? 0,
    pulls: repos.reduce((sum, repo) => sum + repo.open, 0),
    failingCi: repos.filter((repo) => repo.ciFailing).length,
    healthDown: (data.health ?? []).filter((entry) => !entry.ok).length,
  };
}
