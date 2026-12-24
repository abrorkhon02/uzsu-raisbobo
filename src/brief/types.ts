import type { HealthLine } from '../health/checks';

/** One issue line inside a team group. */
export interface BriefIssueLine {
  identifier: string;
  /** Cut to 60 characters. */
  title: string;
  /** Days past the due date; only overdue lines carry it. */
  daysLate?: number;
  /** Whole days since the issue last changed; only stuck lines carry it. */
  daysStuck?: number;
  /** The issue page in Linear. */
  url: string;
}

/** The country of a Linear workspace, read from its label (DE_IT, DE_OPS, UK_OPS, UK_EXEC). */
export type BriefCountry = 'DE' | 'UK';

/** The lines of one team in one section, plus the overflow count. */
export interface BriefTeamGroup {
  /** The workspace-prefixed Linear team id. */
  teamId: string;
  /** The Linear team's name. */
  team: string;
  /** The country of the team's workspace, or null when the issue names none. */
  country: BriefCountry | null;
  lines: BriefIssueLine[];
  /** Lines past the 8-line cap. */
  more: number;
}

/** One Linear workspace as seen for the recipient of a brief. */
export interface BriefWorkspace {
  /** Null when the workspace label names no country. */
  country: BriefCountry | null;
  /** False when the recipient has no Linear user there. */
  matched: boolean;
}

/** The counts of one country, over the recipient's open issues. */
export interface BriefCountrySummary {
  country: BriefCountry;
  overdueCount: number;
  dueTodayCount: number;
  dueSoonCount: number;
  snoozedCount: number;
  stuckCount: number;
  /** The workspace page in Linear; null when no issue link is https. */
  url: string | null;
}

export interface BriefLinearSection {
  overdue: BriefTeamGroup[];
  overdueCount: number;
  dueToday: BriefTeamGroup[];
  dueTodayCount: number;
  dueSoon: BriefTeamGroup[];
  dueSoonCount: number;
  /** Put off until today with the Tomorrow button, and not listed as overdue or due. */
  snoozed: BriefTeamGroup[];
  snoozedCount: number;
  stuck: BriefTeamGroup[];
  stuckCount: number;
  /** The workspace page in Linear; null when no issue was read. */
  url: string | null;
  /** One entry per country with issues of the recipient; empty when any issue has no known country. */
  countries: BriefCountrySummary[];
  /** The workspaces the recipient was looked up in. */
  workspaces: readonly BriefWorkspace[];
}

/** One repository of the GitHub section. */
export interface BriefRepo {
  repo: string;
  /** False when a GitHub call failed; the line then says so. */
  ok: boolean;
  open: number;
  drafts: number;
  /** Age of the oldest open pull request, in whole days; null when there is none. */
  oldestDays: number | null;
  branch: string | null;
  ciFailing: boolean;
  /** The open pull requests that are no drafts, newest first. */
  reviews: { title: string; url: string; author?: string }[];
}

export interface BriefGitHubSection {
  configured: boolean;
  repos: BriefRepo[];
}

/** One mailbox of the MAIL section: counts only, never a subject or sender. */
export interface BriefMailboxLine {
  label: string;
  /** Null when the mailbox could not be read. */
  unread: { unread: number; waiting: number } | null;
}

export interface BriefMailSection {
  mailboxes: BriefMailboxLine[];
}

/** One meeting of the recipient's day. */
export interface BriefMeeting {
  title: string;
  startAt: Date;
  meetLink: string | null;
}

export interface BriefToday {
  meetings: BriefMeeting[];
  /** False when a guest list could not be read, so a meeting may be missing. */
  complete: boolean;
  /** The recipient reads times of the UK. */
  uk: boolean;
}

export interface BriefData {
  /** Absent when the calendar is off. */
  today?: BriefToday;
  /** Null when the whole Linear read failed. */
  linear: BriefLinearSection | null;
  github: BriefGitHubSection;
  /** Null when the whole health read failed. */
  health: HealthLine[] | null;
  /** Absent or null when mail is off, or when no mailbox names the recipient. */
  mail?: BriefMailSection | null;
  /** For the owner only: the people the last reminder run could not reach at all. */
  unreached?: readonly string[];
}

/** Numbers only: these go into the log line, never names or ids. */
export interface BriefCounts {
  overdue: number;
  dueToday: number;
  dueSoon: number;
  stuck: number;
  pulls: number;
  failingCi: number;
  healthDown: number;
}

/** The brief as Telegram HTML: the summary, the folded detail blocks, and the button that opens Linear. */
export interface BriefMessage {
  summary: string;
  /** One formatted block per Linear team; a block is never cut when packing the messages. */
  details: readonly string[];
  linearUrl: string | null;
  /** One link per country (label and https URL); the keyboard uses it instead of linearUrl when it holds two or more. */
  linearLinks?: readonly BriefLink[];
}

export interface BriefLink {
  label: string;
  url: string;
}

/** The brief as the app shows it, with the addresses it links. */
export interface BriefCard {
  markdown: string;
  urls: ReadonlySet<string>;
}

export interface BriefResult {
  message: BriefMessage;
  card: BriefCard;
  counts: BriefCounts;
  /** Whether the recipient's own tasks were read; when not, the reminder brings them. */
  tasksRead: boolean;
}

/** Builds the brief text on demand. */
export interface BriefProvider {
  /** The brief of one recipient: the Linear and MAIL sections are theirs, the rest is shared. */
  build(recipientId: number): Promise<BriefResult>;
}
