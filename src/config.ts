import { z } from 'zod';
import { PRICED_MODELS } from './model/cost';

// Environment configuration, validated at boot. A failed validation stops
// the process before the bot connects to anything.

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export const DEFAULT_MODEL = 'claude-haiku-5-5';
export const STRONG_MODEL = 'claude-sonnet-5-5';
/** About 30 EUR. */
export const DEFAULT_MONTHLY_BUDGET_USD = 32;

/** The single-workspace key of older deployments; it counts as label MAIN. */
export const LEGACY_LINEAR_API_KEY = 'LINEAR_API_KEY';
/** Prefix of the per-workspace keys: LINEAR_API_KEY_<LABEL>. */
export const LINEAR_API_KEY_PREFIX = 'LINEAR_API_KEY_';
const LINEAR_LABEL_RULE = 'label must be 1 to 20 characters of A-Z, 0-9 and _';
const LINEAR_KEY_RULE = 'must be a Linear API key without spaces';
const LINEAR_LABEL_PATTERN = /^[A-Z0-9_]{1,20}$/;
const LINEAR_KEY_PATTERN = /^\S{20,}$/;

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
    .max(10_000, 'must be at most 10000')
    .default(DEFAULT_MONTHLY_BUDGET_USD),
  MODEL_DEFAULT: modelId.default(DEFAULT_MODEL),
  MODEL_STRONG: modelId.default(STRONG_MODEL),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DEBUG: z
    .string()
    .optional()
    .refine((value) => value === undefined || value.trim() === '', {
      message: 'must be unset; the debug output of Prisma and grammY prints message content outside the logger',
    }),
});

export type Env = z.infer<typeof envSchema> & {
  /** Every configured Linear workspace, sorted by label. At least one. */
  linearWorkspaces: LinearWorkspace[];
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

export function parseEnv(source: Record<string, string | undefined>): Env {
  // A variable left empty (as in .env.example) counts as not set.
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(source)) {
    cleaned[key] = value === undefined || value.trim() === '' ? undefined : value;
  }
  const { workspaces, issues } = readLinearWorkspaces(cleaned);
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    throw new ConfigError(`invalid environment: ${[...issues, describeIssues(result.error)].join('; ')}`);
  }
  if (issues.length > 0) throw new ConfigError(`invalid environment: ${issues.join('; ')}`);
  return { ...result.data, linearWorkspaces: workspaces };
}
