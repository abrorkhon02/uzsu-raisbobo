import { z } from 'zod';
import { parseTokenKey } from './calendar/crypto';
import { PRICED_MODELS } from './model/cost';

// Environment configuration, validated at boot. A failed validation stops
// the process before the bot connects to anything.

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export const DEFAULT_MODEL = 'claude-haiku-5-5';
export const STRONG_MODEL = 'claude-sonnet-5-6';
/** The most a member or officer answer may be set to, and its default. */
export const MEMBER_MAX_TOKENS = 4096;
/**
 * The answer ceiling of an exec turn on either model: room for a linear_batch
 * call of 100 steps, about 9,000 to 12,000 tokens of tool input. A cap, not
 * spend: an answer costs what it writes, and only the budget hold taken while
 * the call runs grows with it.
 */
export const EXEC_MAX_TOKENS = 16_384;
/** The exec pool: exec answers, the morning brief, mail summaries and every other model call. */
export const DEFAULT_MONTHLY_BUDGET_USD = 70;
/** The member pool: answers to the member tier only. */
export const DEFAULT_MEMBER_MONTHLY_BUDGET_USD = 50;
/** The approved ceilings: a pool may be set lower, never higher. */
export const MAX_MONTHLY_BUDGET_USD = 150;
export const MAX_MEMBER_MONTHLY_BUDGET_USD = 50;
/** Web searches one Telegram user may make a Berlin day; 0 turns web search off. */
export const DEFAULT_WEB_SEARCH_DAILY_PER_USER = 50;
export const MAX_WEB_SEARCH_DAILY_PER_USER = 1000;

/** The single-workspace key of older deployments; it counts as label MAIN. */
export const LEGACY_LINEAR_API_KEY = 'LINEAR_API_KEY';
/** Prefix of the per-workspace keys: LINEAR_API_KEY_<LABEL>. */
export const LINEAR_API_KEY_PREFIX = 'LINEAR_API_KEY_';
const LINEAR_LABEL_RULE = 'label must be 1 to 20 characters of A-Z, 0-9 and _';
const LINEAR_KEY_RULE = 'must be a Linear API key without spaces';
const LINEAR_LABEL_PATTERN = /^[A-Z0-9_]{1,20}$/;
const LINEAR_KEY_PATTERN = /^\S{20,}$/;

const BRIEF_ID_RULE = 'must be a positive whole number';
const REMINDER_HOUR_RULE = 'must be a whole number from 0 to 19, because no reminder goes out from 20:00 on';
const BRIEF_HOUR_RULE = 'must be a whole number from 0 to 23';
const NOTION_TOKEN_RULE = 'must be a Notion token without spaces';
const MAIL_HOUR_RULE = 'must be a whole number from 0 to 23';
const MAIL_HOUR_LIST_RULE = 'must list at most 4 whole hours from 0 to 23';
const VERIFY_DATABASE_URL_RULE = 'must be a postgresql:// URL without spaces';
const BASELINE_LIMIT_RULE = 'must be a whole number from 1 to 100000';
const VERIFY_ADMIN_URL_RULE = 'must be an https:// URL without credentials, query or fragment';
/** An https URL with no userinfo, query or fragment. Parsed, so look-alike forms are judged as the URL parser reads them. */
function isPlainHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '' && url.search === '' && url.hash === '' && !/[\s?#@]/.test(value);
  } catch {
    return false;
  }
}

const GITHUB_TOKEN_RULE = 'must be a GitHub token without spaces';
const REPO_RULE = 'must be an owner/repo entry';
const REPO_LIST_RULE = 'must list at most 20 owner/repo entries';
const GITHUB_PAIR_RULE = 'GITHUB_TOKEN and GITHUB_REPOS must be set together or both left unset';
const HEALTH_URL_RULE = 'must be an https:// URL without spaces';
const HEALTH_URL_LIST_RULE = 'must list at most 10 https:// URLs';
const HEALTH_FILE_RULE = 'must be an absolute path, then @, then the max age in whole hours';
const HEALTH_FILE_LIST_RULE = 'must list at most 10 entries';
const HTTP_PORT_RULE = 'must be a whole number from 0 to 65535 (0 turns the calendar off)';
const PAGES_ORIGIN_RULE = 'must be a host name such as rais.example.org, with or without https://';
const PAGES_HOST = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+(:\d{1,5})?$/;
const CALENDAR_KEY_RULE = 'must be exactly 32 bytes in standard base64, as printed by openssl rand -base64 32';
const OAUTH_FILE_RULE = 'must be a file path without spaces';
const CALENDAR_EMAIL_RULE = 'must be one email address, at most 320 characters';

/** The port of the local web server; 0 turns the calendar feature off. */
export const DEFAULT_HTTP_PORT = 3390;
/** Where the Google OAuth web client JSON lives, relative to the app folder. */
export const DEFAULT_GOOGLE_OAUTH_CLIENT_FILE = 'config/google-oauth.json';

/** The door reminder text says 48 hours, so no other delay is accepted. */
export const REMINDER_HOURS_VALUE = 48;
const MEMBER_GROUP_RULE = 'must be a group chat id (a negative number such as -1001234567890)';
const MEMBER_GROUP_SAME_RULE = 'must not be the same chat as GROUP_CHAT_ID';
const LINK_RULE = 'must be an https:// URL without spaces, quotes or angle brackets';
const LINK_REQUIRED_RULE = 'is required when MEMBER_GROUP_CHAT_ID is set';
const DOOR_LINKS = [
  'LINK_FORM',
  'LINK_NOTION',
  'LINK_INFOCOM_TEAM',
  'LINK_OPERATIONS_TEAM',
  'LINK_INFOCOM_CONTENT',
  'LINK_IT_TEAM',
] as const;

/** An https:// URL that is safe inside an HTML attribute value. */
const httpsLink = z.string().regex(/^https:\/\/[^\s"<>]+$/, LINK_RULE).optional();

/** A comma-separated variable as a trimmed, non-empty list. */
function csvList(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** One configured Linear workspace: its label and the API key that reaches it. */
export interface LinearWorkspace {
  label: string;
  apiKey: string;
}

function declared(source: Record<string, string | undefined>, name: string): string | undefined {
  const value = source[name];
  return value === undefined || value.trim() === '' ? undefined : value;
}

/**
 * Labels of every workspace key in the environment, valid or not, sorted.
 * The smoke check uses it to name a skipped workspace check; it never reads a
 * value.
 */
export function linearWorkspaceLabels(source: Record<string, string | undefined>): string[] {
  const labels = new Set<string>();
  if (declared(source, LEGACY_LINEAR_API_KEY) !== undefined) labels.add('MAIN');
  for (const name of Object.keys(source)) {
    if (!name.startsWith(LINEAR_API_KEY_PREFIX)) continue;
    const label = name.slice(LINEAR_API_KEY_PREFIX.length);
    if (declared(source, name) !== undefined && LINEAR_LABEL_PATTERN.test(label)) labels.add(label);
  }
  return [...labels].sort();
}

/**
 * Reads the Linear keys and reports every problem as `<variable>: <rule>`,
 * never the value. The legacy key and LINEAR_API_KEY_MAIN are the same
 * workspace and cannot both be set.
 */
export function readLinearWorkspaces(source: Record<string, string | undefined>): {
  workspaces: LinearWorkspace[];
  issues: string[];
} {
  const issues: string[] = [];
  const workspaces: LinearWorkspace[] = [];
  const legacy = declared(source, LEGACY_LINEAR_API_KEY);
  const mainName = `${LINEAR_API_KEY_PREFIX}MAIN`;
  const namedMain = declared(source, mainName);
  if (legacy !== undefined && namedMain !== undefined) {
    issues.push(`${LEGACY_LINEAR_API_KEY}: cannot be set together with ${mainName}`);
  }
  if (legacy !== undefined) {
    if (!LINEAR_KEY_PATTERN.test(legacy)) issues.push(`${LEGACY_LINEAR_API_KEY}: ${LINEAR_KEY_RULE}`);
    workspaces.push({ label: 'MAIN', apiKey: legacy });
  }
  for (const name of Object.keys(source).sort()) {
    if (!name.startsWith(LINEAR_API_KEY_PREFIX)) continue;
    const value = declared(source, name);
    if (value === undefined) continue;
    const label = name.slice(LINEAR_API_KEY_PREFIX.length);
    if (!LINEAR_LABEL_PATTERN.test(label)) {
      issues.push(`${name}: ${LINEAR_LABEL_RULE}`);
      continue;
    }
    if (!LINEAR_KEY_PATTERN.test(value)) issues.push(`${name}: ${LINEAR_KEY_RULE}`);
    // The conflict above already covers this duplicate of the legacy key.
    if (legacy !== undefined && label === 'MAIN') continue;
    workspaces.push({ label, apiKey: value });
  }
  if (workspaces.length === 0 && issues.length === 0) {
    issues.push(
      `${LEGACY_LINEAR_API_KEY}: at least one Linear API key is required (${LEGACY_LINEAR_API_KEY} or ${LINEAR_API_KEY_PREFIX}<LABEL>)`,
    );
  }
  workspaces.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return { workspaces, issues };
}

/** A model id must have a price, or the budget guard could not count its cost. */
const modelId = z.enum(PRICED_MODELS, { error: `must be a model id from the price table (${PRICED_MODELS.join(', ')})` });

export const envSchema = z.object({
  BOT_TOKEN: z
    .string({ error: 'is required' })
    .regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, 'must look like a Telegram bot token'),
  ANTHROPIC_API_KEY: z
    .string({ error: 'is required' })
    .regex(/^\S{20,}$/, 'must be an Anthropic API key without spaces'),
  DATABASE_URL: z
    .string({ error: 'is required' })
    .regex(/^postgres(ql)?:\/\//, 'must be a postgresql:// URL'),
  GROUP_CHAT_ID: z
    .string({ error: 'is required' })
    .regex(/^-\d{5,}$/, 'must be a group chat id (a negative number such as -1001234567890)')
    .transform(Number),
  MONTHLY_BUDGET_USD: z.coerce
    .number({ error: 'must be a number' })
    .positive('must be greater than 0')
    .max(MAX_MONTHLY_BUDGET_USD, `must be at most ${MAX_MONTHLY_BUDGET_USD}`)
    .default(DEFAULT_MONTHLY_BUDGET_USD),
  MEMBER_MONTHLY_BUDGET_USD: z.coerce
    .number({ error: 'must be a number' })
    .positive('must be greater than 0')
    .max(MAX_MEMBER_MONTHLY_BUDGET_USD, `must be at most ${MAX_MEMBER_MONTHLY_BUDGET_USD}`)
    .default(DEFAULT_MEMBER_MONTHLY_BUDGET_USD),
  WEB_SEARCH_DAILY_PER_USER: z.coerce
    .number({ error: 'must be a number' })
    .int('must be a whole number')
    .min(0, 'must be at least 0')
    .max(MAX_WEB_SEARCH_DAILY_PER_USER, `must be at most ${MAX_WEB_SEARCH_DAILY_PER_USER}`)
    .default(DEFAULT_WEB_SEARCH_DAILY_PER_USER),
  MODEL_DEFAULT: modelId.default(DEFAULT_MODEL),
  MODEL_STRONG: modelId.default(STRONG_MODEL),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DEBUG: z
    .string()
    .optional()
    .refine((value) => value === undefined || value.trim() === '', {
      message: 'must be unset; the debug output of Prisma and grammY prints message content outside the logger',
    }),
  /** The person who gets the morning brief; unset turns the brief off. */
  BRIEF_TELEGRAM_ID: z
    .string()
    .regex(/^[1-9]\d*$/, BRIEF_ID_RULE)
    .transform(Number)
    .optional(),
  /** Berlin hour at or after which the daily brief is sent. */
  BRIEF_HOUR: z
    .string()
    .regex(/^([01]?\d|2[0-3])$/, BRIEF_HOUR_RULE)
    .transform(Number)
    .optional()
    .default(8),
  /** Read-only Notion integration token; unset turns the sync and the knowledge tools off. */
  /** ElevenLabs key for voice messages; unset means RaisBobo does not listen to voice. */
  ELEVENLABS_API_KEY: z.string().regex(/^\S{20,}$/, 'must be an ElevenLabs API key without spaces').optional(),
  /** Who reads voice messages: ElevenLabs, or TinyASR on this server (files from `scripts/fetch-speech.ts`). */
  SPEECH_ENGINE: z.enum(['elevenlabs', 'tinyasr'], { error: 'must be elevenlabs or tinyasr' }).optional().default('elevenlabs'),
  /** The folder of TinyASR's files; default ~/.raisbobo/speech. */
  SPEECH_DIR: z.string().min(1).optional(),
  NOTION_TOKEN: z.string().regex(/^\S{20,}$/, NOTION_TOKEN_RULE).optional(),
  /** Read-only Notion token of the UzSU Germany workspace; the legacy NOTION_TOKEN means the same workspace. */
  NOTION_TOKEN_DE: z.string().regex(/^\S{20,}$/, NOTION_TOKEN_RULE).optional(),
  /** Read-only Notion token of the UzSU UK workspace. */
  NOTION_TOKEN_UK: z.string().regex(/^\S{20,}$/, NOTION_TOKEN_RULE).optional(),
  /** Berlin hours at which the mail watch runs, each slot once a day. Default 7 and 18. */
  MAIL_WATCH_HOURS: z
    .preprocess(
      csvList,
      z
        .array(z.string().regex(/^([01]?\d|2[0-3])$/, MAIL_HOUR_RULE))
        .min(1, MAIL_HOUR_RULE)
        .max(4, MAIL_HOUR_LIST_RULE)
        .transform((hours) => hours.map(Number)),
    )
    .optional()
    .default([7, 18]),
  /** The Linear state the Done button moves a task to (and the board's "In review"), matched by name ignoring case. */
  DONE_STATE_NAME: z.string().trim().min(1, 'must not be empty').max(64, 'must be at most 64 characters').default('In Review'),
  /** Who gets deadline reminders: nobody, only the register's owner, or everyone. */
  REMINDERS_MODE: z.enum(['off', 'owner', 'all'], { error: 'must be off, owner or all' }).default('off'),
  /** Berlin hour at or after which the daily reminder run goes out. */
  REMINDER_HOUR: z
    .string()
    .regex(/^[01]?\d$/, REMINDER_HOUR_RULE)
    .transform(Number)
    .optional()
    .default(9),
  /** The UzSU Germany member chat the door work happens in; unset turns the door features off. */
  MEMBER_GROUP_CHAT_ID: z.string().regex(/^-\d{5,}$/, MEMBER_GROUP_RULE).transform(Number).optional(),
  /** Hours until the door reminder. The reminder text says 48 hours, so only 48 is accepted; unset means 48. */
  REMINDER_HOURS: z.coerce
    .number({ error: 'must be 48 (the reminder text is written for 48 hours); leave it unset to use 48' })
    .refine((hours) => hours === REMINDER_HOURS_VALUE, {
      message: 'must be 48 (the reminder text is written for 48 hours); leave it unset to use 48',
    })
    .default(REMINDER_HOURS_VALUE),
  /** The old Wachter bot; its departure from the member chat gets a farewell line. */
  WACHTER_USER_ID: z
    .string()
    .regex(/^\d{1,15}$/, 'must be a numeric Telegram user id')
    .transform(Number)
    .optional(),
  /** Accounts the door ignores completely. */
  OBSERVER_USER_IDS: z
    .string()
    .transform((value, ctx): readonly number[] => {
      const items = value.split(',').map((item) => item.trim());
      if (!items.every((item) => /^\d{1,15}$/.test(item))) {
        ctx.issues.push({ code: 'custom', message: 'must be comma-separated numeric Telegram user ids', input: value });
        return z.NEVER;
      }
      return items.map(Number);
    })
    .optional(),
  LINK_FORM: httpsLink,
  LINK_NOTION: httpsLink,
  LINK_INFOCOM_TEAM: httpsLink,
  LINK_OPERATIONS_TEAM: httpsLink,
  LINK_INFOCOM_CONTENT: httpsLink,
  LINK_IT_TEAM: httpsLink,
  /** Read-only connection to the Verify database; unset turns application alerts off. */
  VERIFY_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/\S+$/, VERIFY_DATABASE_URL_RULE).optional(),
  /** Base URL of the Verify web app, for the link in an application alert. */
  VERIFY_ADMIN_BASE_URL: z.string().refine(isPlainHttpsUrl, VERIFY_ADMIN_URL_RULE).optional(),
  /** The most applications the alert start may suppress; a larger read is refused until this is raised. */
  APPLICATION_BASELINE_LIMIT: z
    .string()
    .regex(/^[1-9]\d{0,5}$/, BASELINE_LIMIT_RULE)
    .transform(Number)
    .refine((value) => value <= 100_000, BASELINE_LIMIT_RULE)
    .optional()
    .default(1000),
  GITHUB_TOKEN: z.string().regex(/^\S{20,}$/, GITHUB_TOKEN_RULE).optional(),
  /** Repositories read by the brief, each as owner/repo. */
  GITHUB_REPOS: z
    .preprocess(
      csvList,
      z.array(z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, REPO_RULE)).min(1, REPO_RULE).max(20, REPO_LIST_RULE),
    )
    .optional(),
  /** Endpoints checked by the brief's health section. */
  HEALTH_URLS: z
    .preprocess(csvList, z.array(z.string().regex(/^https:\/\/\S+$/, HEALTH_URL_RULE)).max(10, HEALTH_URL_LIST_RULE))
    .optional()
    .default([]),
  /** Backup files or directories checked by the brief, each as `<absolute path>@<max age in hours>`. */
  HEALTH_FILES: z
    .preprocess(
      csvList,
      z
        .array(z.string().regex(/^\/[^\s@]+@[1-9]\d*$/, HEALTH_FILE_RULE))
        .max(10, HEALTH_FILE_LIST_RULE)
        .transform((entries) =>
          entries.map((entry) => {
            const at = entry.lastIndexOf('@');
            return { path: entry.slice(0, at), maxHours: Number(entry.slice(at + 1)) };
          }),
        ),
    )
    .optional()
    .default([]),
  /** Port of the web server on 127.0.0.1 (home page, privacy page, Google sign-in); 0 turns the calendar off. */
  RAIS_HTTP_PORT: z
    .string()
    .regex(/^\d{1,5}$/, HTTP_PORT_RULE)
    .transform(Number)
    .refine((port) => port <= 65535, HTTP_PORT_RULE)
    .optional()
    .default(DEFAULT_HTTP_PORT),
  /** The public host of the answer pages (a bare host or an https:// address, stored as the host); unset turns the pages off. */
  RAIS_PAGES_ORIGIN: z
    .string()
    .transform((value) => value.trim().replace(/^https:\/\//i, '').replace(/\/+$/, ''))
    .refine((value) => PAGES_HOST.test(value), PAGES_ORIGIN_RULE)
    .optional(),
  /** The short name of the Telegram Mini App that opens a page from a group link and from "Open in Rais App" under a group task; unset turns the group links off, and that button leads to the private chat. */
  RAIS_WEBAPP_SHORTNAME: z.string().regex(/^[A-Za-z0-9_]{3,30}$/, 'must be 3 to 30 letters, digits or underscores').optional(),
  /** `off` switches the details form's rule, note, greeting and tools off without touching the pages; unset means on. */
  RAIS_DETAILS: z.enum(['on', 'off'], { error: 'must be on or off' }).optional(),
  /** `on` asks whoever is above whether somebody with a position who left a group has left UzSU; unset means off. */
  ASK_LEFT: z.enum(['on', 'off'], { error: 'must be on or off' }).optional(),
  /** Key that encrypts the stored Google refresh tokens; unset turns the calendar off. Never log or print it. */
  CALENDAR_TOKEN_KEY: z
    .string()
    .refine((value) => parseTokenKey(value) !== null, CALENDAR_KEY_RULE)
    .optional(),
  /** The Google OAuth web client JSON; a missing file turns the calendar off. */
  GOOGLE_OAUTH_CLIENT_FILE: z.string().regex(/^\S+$/, OAUTH_FILE_RULE).optional().default(DEFAULT_GOOGLE_OAUTH_CLIENT_FILE),
  /** The one person who may connect, check and disconnect the Rais Google account; unset turns the calendar off. */
  CALENDAR_ADMIN_TELEGRAM_ID: z
    .string()
    .regex(/^[1-9]\d*$/, BRIEF_ID_RULE)
    .transform(Number)
    .optional(),
  /** The only Google account the calendar may connect, lower-cased; unset turns the calendar off. */
  CALENDAR_ACCOUNT_EMAIL: z
    .string()
    .max(320, CALENDAR_EMAIL_RULE)
    .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, CALENDAR_EMAIL_RULE)
    .transform((email) => email.toLowerCase())
    .optional(),
});

/** One file or directory the brief checks for freshness. */
export interface HealthFile {
  path: string;
  maxHours: number;
}

/** The links the member-chat welcome points to. */
export interface DoorLinks {
  form: string;
  notion: string;
  infocomTeam: string;
  operationsTeam: string;
  infocomContent: string;
  itTeam: string;
}

/** The door settings; present only when MEMBER_GROUP_CHAT_ID is set. */
export interface DoorEnv {
  memberGroupChatId: number;
  reminderHours: number;
  links: DoorLinks;
  wachterUserId?: number;
  observerUserIds: readonly number[];
}

/** The Notion workspaces the bot reads. */
export type NotionWorkspaceLabel = 'DE' | 'UK';

/** One configured Notion workspace with its token. Never log or print the token. */
export interface NotionWorkspaceConfig {
  workspace: NotionWorkspaceLabel;
  token: string;
}

/** The GitHub code access of the code questions; present only when CODE_REPOS is set. Tokens are secrets: never log or print them. */
export interface CodeEnv {
  /** owner/repo entries the code questions may read. */
  repos: string[];
  /** One fine-grained token per repo owner, keyed by the lowercase owner login. */
  tokens: Record<string, string>;
}

/** The environment variable that holds the token of a repo owner: CODE_TOKEN_ plus the upper snake case login. */
export function codeTokenVariable(owner: string): string {
  return `CODE_TOKEN_${owner.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

const CODE_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const CODE_TOKEN_PATTERN = /^\S{20,}$/;
/** The infrastructure repository is never offered to the code questions. */
const CODE_FORBIDDEN_REPOS: readonly string[] = ['uzsu-infra'];

/** The code access settings, or null when CODE_REPOS is unset. Names rules and variables only, never values. */
function readCode(source: Record<string, string | undefined>): CodeEnv | null {
  const raw = source.CODE_REPOS;
  if (raw === undefined) return null;
  const repos = (csvList(raw) as string[]).filter((repo, index, all) => all.indexOf(repo) === index);
  const problems: string[] = [];
  if (repos.length === 0 || repos.length > 20) problems.push('CODE_REPOS: must list 1 to 20 owner/repo entries');
  const tokens: Record<string, string> = {};
  for (const repo of repos) {
    if (!CODE_REPO_PATTERN.test(repo)) {
      problems.push(`CODE_REPOS: ${REPO_RULE}`);
      continue;
    }
    const [owner = '', name = ''] = repo.split('/');
    if (CODE_FORBIDDEN_REPOS.includes(name.toLowerCase())) {
      problems.push('CODE_REPOS: a listed repository is not allowed for code questions');
      continue;
    }
    const variable = codeTokenVariable(owner);
    const token = source[variable];
    if (token === undefined) problems.push(`${variable}: required because CODE_REPOS lists a repository of this owner`);
    else if (!CODE_TOKEN_PATTERN.test(token)) problems.push(`${variable}: ${GITHUB_TOKEN_RULE}`);
    else tokens[owner.toLowerCase()] = token;
  }
  if (problems.length > 0) throw new ConfigError(`invalid environment: ${[...new Set(problems)].join('; ')}`);
  return { repos, tokens };
}

export type Env = z.infer<typeof envSchema> & {
  /** The code question access, or null when CODE_REPOS is unset. */
  code: CodeEnv | null;
  /** Every configured Notion workspace, DE first. Empty turns the Notion features off. */
  notionWorkspaces: NotionWorkspaceConfig[];
  /** Every configured Linear workspace, sorted by label. At least one. */
  linearWorkspaces: LinearWorkspace[];
  /** The door settings, or null when the door features are off. */
  door: DoorEnv | null;
};

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** Lists each invalid path and message, without echoing any value. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

/** The door settings, or null when no member group is set. Names rules only, never values. */
function readDoor(data: z.infer<typeof envSchema>): DoorEnv | null {
  const chat = data.MEMBER_GROUP_CHAT_ID;
  if (chat === undefined) return null;
  const problems: string[] = [];
  if (chat === data.GROUP_CHAT_ID) problems.push(`MEMBER_GROUP_CHAT_ID: ${MEMBER_GROUP_SAME_RULE}`);
  for (const name of DOOR_LINKS) if (data[name] === undefined) problems.push(`${name}: ${LINK_REQUIRED_RULE}`);
  if (problems.length > 0) throw new ConfigError(`invalid environment: ${problems.join('; ')}`);
  return {
    memberGroupChatId: chat,
    reminderHours: data.REMINDER_HOURS,
    links: {
      form: data.LINK_FORM!,
      notion: data.LINK_NOTION!,
      infocomTeam: data.LINK_INFOCOM_TEAM!,
      operationsTeam: data.LINK_OPERATIONS_TEAM!,
      infocomContent: data.LINK_INFOCOM_CONTENT!,
      itTeam: data.LINK_IT_TEAM!,
    },
    ...(data.WACHTER_USER_ID === undefined ? {} : { wachterUserId: data.WACHTER_USER_ID }),
    observerUserIds: data.OBSERVER_USER_IDS ?? [],
  };
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  // A variable left empty (as in .env.example) counts as not set.
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    cleaned[key] = value === undefined || value.trim() === '' ? undefined : value;
  }
  const { workspaces, issues } = readLinearWorkspaces(cleaned);
  if (cleaned.NOTION_TOKEN !== undefined && cleaned.NOTION_TOKEN_DE !== undefined) {
    issues.push('NOTION_TOKEN: cannot be set together with NOTION_TOKEN_DE (the legacy NOTION_TOKEN means the Germany workspace)');
  }
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigError(`invalid environment: ${[...issues, describeIssues(result.error)].join('; ')}`);
  }
  if (issues.length > 0) throw new ConfigError(`invalid environment: ${issues.join('; ')}`);
  // GitHub is either fully configured or absent; one variable alone would
  // leave a section that could never answer.
  if ((result.data.GITHUB_TOKEN === undefined) !== (result.data.GITHUB_REPOS === undefined)) {
    throw new ConfigError(`invalid environment: ${GITHUB_PAIR_RULE}`);
  }
  const notionWorkspaces: NotionWorkspaceConfig[] = [];
  const germany = result.data.NOTION_TOKEN_DE ?? result.data.NOTION_TOKEN;
  if (germany !== undefined) notionWorkspaces.push({ workspace: 'DE', token: germany });
  if (result.data.NOTION_TOKEN_UK !== undefined) notionWorkspaces.push({ workspace: 'UK', token: result.data.NOTION_TOKEN_UK });
  return { ...result.data, linearWorkspaces: workspaces, notionWorkspaces, door: readDoor(result.data), code: readCode(cleaned) };
}
