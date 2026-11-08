import { z } from 'zod';
import { PRICED_MODELS } from './model/cost';

// Environment configuration, validated at boot. A failed validation stops
// the process before the bot connects to anything.

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export const DEFAULT_MODEL = 'claude-haiku-5-5';
export const STRONG_MODEL = 'claude-sonnet-5-5';
/** About 30 EUR. */
export const DEFAULT_MONTHLY_BUDGET_USD = 32;

/** A model id must have a price, or the budget guard could not count its cost. */
const modelId = z.enum(PRICED_MODELS, { error: `must be a model id from the price table (${PRICED_MODELS.join(', ')})` });

export const envSchema = z.object({
  BOT_TOKEN: z
    .string({ error: 'is required' })
    .regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, 'must look like a Telegram bot token'),
  ANTHROPIC_API_KEY: z
    .string({ error: 'is required' })
    .regex(/^\S{20,}$/, 'must be an Anthropic API key without spaces'),
  LINEAR_API_KEY: z
    .string({ error: 'is required' })
    .regex(/^\S{20,}$/, 'must be a Linear API key without spaces'),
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

export type Env = z.infer<typeof envSchema>;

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
  const result = envSchema.safeParse(cleaned);
  if (!result.success) throw new ConfigError(`invalid environment: ${describeIssues(result.error)}`);
  return result.data;
}
