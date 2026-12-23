import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import { PrismaClient } from '@prisma/client';
import { Api } from 'grammy';
import {
  ConfigError,
  LEGACY_LINEAR_API_KEY,
  LINEAR_API_KEY_PREFIX,
  linearWorkspaceLabels,
  parseEnv,
  type Env,
} from './config';
import { HttpGitHubClient } from './github/http';
import { HttpLinearClient } from './linear/http';
import { createLogger } from './logger';
import { ImapMailClient } from './mail/client';
import { mailboxPassword, type Mailbox } from './mail/config';
import { usageCost } from './model/cost';
import { anthropicModelClient } from './model/client';
import { groupRules, systemBlocks } from './model/prompt';
import { HttpNotionClient } from './notion/http';
import { toolList } from './tools/definitions';
import { groupedTools } from './tools/groups';
import { loadRuntimeConfig } from './runtimeConfig';

// Check to run on the server after a deploy and restart:
//
//   npm run smoke
//
// It reads from Telegram (getMe, getChatMember), from the database (SELECT
// only) and from Linear (viewer), and makes one small Anthropic call with
// the bot's own system prompt and tools (max_tokens 256, low effort, a
// fraction of a cent). It prints one PASS or FAIL line per check, plus INFO
// lines that never fail, and exits non-zero when any check fails. It never sends, edits or
// deletes a Telegram message, writes nothing to the database or Linear, and
// never prints a token, key or the database URL, errors included.

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
  /** A line for information only; it never counts as a check. */
  info?: boolean;
}

export interface AppliedMigration {
  name: string;
  /** Set when the migration ran to the end. */
  finishedAt: Date | null;
  /** Set when an operator marked a failed migration as rolled back. */
  rolledBackAt: Date | null;
}

export interface BotMember {
  status: string;
}

/** The connections the checks use, built from a valid environment. */
export interface SmokeServices {
  telegram: {
    getMe(): Promise<{ id: number; username?: string }>;
    getChatMember(chatId: number, userId: number): Promise<BotMember>;
  };
  /** Runs `SELECT 1`; throws when the database is unreachable. */
  ping: () => Promise<void>;
  /** Reads the rows of `_prisma_migrations`; throws when the table is missing. */
  readApplied: () => Promise<AppliedMigration[]>;
  /** The Linear user behind each workspace key, named by workspace label. */
  linearViewers: { label: string; viewer: () => Promise<{ name: string }> }[];
  /** One minimal Messages API call; resolves with the model that answered. */
  anthropicPing: () => Promise<AnthropicPing>;
  /** Reads the first configured repository; present only when GitHub is configured. */
  githubPing?: () => Promise<void>;
  /** Counts the pages shared with the integration of each configured Notion workspace, by label (DE, UK); absent when Notion is off. */
  notionPings?: { label: string; ping: () => Promise<{ pages: number; workspaceName: string }> }[];
  /** One read-only login per configured mailbox; present only when mail is configured. */
  mailLogins?: { label: string; verify: () => Promise<void> }[];
}

export interface AnthropicPing {
  model: string;
  /** Prompt-cache tokens written and read by the call. */
  cacheWriteTokens: number;
  cacheReadTokens: number;
  /** What the call cost, in micro-USD; the smoke check records it nowhere. */
  costMicroUsd?: number;
}

export interface SmokeDeps {
  /** The raw environment (process.env). */
  env: Record<string, string | undefined>;
  build: (env: Env) => SmokeServices;
  /** Names of the migration directories of this release. */
  migrationsOnDisk: () => string[];
  /** Loads the config files through the loader the bot starts with; throws a ConfigError on a problem. */
  loadConfigFiles: (env: Env) => { people: number; knowledge: boolean; mailboxes?: number | null; register?: 'on' | 'fallback' };
}

const REDACTED = '[redacted]';
/** Prefix of every mailbox password variable; the values are secrets. */
const MAIL_PASSWORD_PREFIX = 'MAIL_PASSWORD_';
const SMOKE_MAX_TOKENS = 256;
const MAX_DETAIL = 200;
const REQUIRED_VARIABLES = ['BOT_TOKEN', 'ANTHROPIC_API_KEY', 'DATABASE_URL', 'GROUP_CHAT_ID'] as const;
/** The fixed variables whose values are secrets and never printed; every Linear key is added in secretsFrom. */
const SECRET_VARIABLES = ['BOT_TOKEN', 'ANTHROPIC_API_KEY', 'ELEVENLABS_API_KEY', 'DATABASE_URL', 'GITHUB_TOKEN', 'NOTION_TOKEN', 'NOTION_TOKEN_DE', 'NOTION_TOKEN_UK'] as const;

/**
 * Removes the given secrets, and anything shaped like a bot API URL, a bot
 * token, an API key or a database URL, from a text. Used on every error before it is printed.
 */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.split(secret).join(REDACTED);
  }
  return out
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, `bot${REDACTED}`)
    .replace(/\d{5,}:[A-Za-z0-9_-]{30,}/g, REDACTED)
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, REDACTED)
    .replace(/lin_api_[A-Za-z0-9_-]+/g, REDACTED)
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, REDACTED);
}

/** An error as one short, redacted line: its name and message, never a stack. */
export function describeError(error: unknown, secrets: readonly string[]): string {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : '';
  const text = redact(message ? `${name}: ${message}` : name, secrets).replace(/\s+/g, ' ').trim();
  return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}...` : text;
}

/** Everything in the environment that must stay out of the output: the token, the keys, the URL, and the URL's password. */
export function secretsFrom(env: Record<string, string | undefined>): string[] {
  const secrets: string[] = [];
  for (const name of SECRET_VARIABLES) {
    const value = env[name];
    if (value) secrets.push(value);
  }
  // Every workspace key and every mailbox password is a secret, whatever its label looks like.
  for (const [name, value] of Object.entries(env)) {
    if (value && (name === LEGACY_LINEAR_API_KEY || name.startsWith(LINEAR_API_KEY_PREFIX))) secrets.push(value);
    if (value && name.startsWith(MAIL_PASSWORD_PREFIX)) secrets.push(value);
  }
  if (env.DATABASE_URL) {
    try {
      const url = new URL(env.DATABASE_URL);
      for (const part of new Set([url.password, safeDecode(url.password)])) {
        if (part.length > 0) secrets.push(part);
      }
    } catch {
      // An unparsable URL is still covered whole, and by the URL pattern in redact().
    }
  }
  return secrets;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function formatResult(result: CheckResult): string {
  const label = result.info ? 'INFO' : result.ok ? 'PASS' : 'FAIL';
  return `${label} ${result.name}: ${result.detail}`;
}

/** Names of the required variables that are missing or empty. */
export function missingVariables(env: Record<string, string | undefined>): string[] {
  return REQUIRED_VARIABLES.filter((name) => !env[name] || env[name].trim() === '');
}

/**
 * Compares the migrations the database has finished with the directories of
 * this release. A migration that is only on disk is pending; one that failed
 * midway, or that the database has and this release lacks, fails the check.
 */
export function checkMigrations(applied: readonly AppliedMigration[], onDisk: readonly string[]): CheckResult {
  const name = 'database migrations';
  const finished = new Set(applied.filter((m) => m.finishedAt !== null && m.rolledBackAt === null).map((m) => m.name));
  const failed = [
    ...new Set(applied.filter((m) => m.finishedAt === null && m.rolledBackAt === null).map((m) => m.name)),
  ].filter((n) => !finished.has(n));
  const disk = new Set(onDisk);
  const pending = onDisk.filter((n) => !finished.has(n) && !failed.includes(n));
  const unknown = [...finished].filter((n) => !disk.has(n));
  const problems: string[] = [];
  if (pending.length > 0) problems.push(`pending: ${pending.join(', ')}`);
  if (failed.length > 0) problems.push(`failed: ${failed.join(', ')}`);
  if (unknown.length > 0) problems.push(`applied but not in this release: ${unknown.join(', ')}`);
  if (problems.length > 0) return { name, ok: false, detail: problems.join('; ') };
  return { name, ok: true, detail: `${onDisk.length} applied, none pending` };
}

/** The migration directories under `prisma/migrations`, sorted; the lock file is not one. */
export function listMigrationDirs(path: string): string[] {
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** The bot must be an administrator of the Superheroes group: Telegram answers `getChatMember` about other people only to administrators, and the access check depends on it. */
export function checkGroupMember(member: BotMember): CheckResult {
  const name = 'group membership';
  if (['creator', 'administrator'].includes(member.status)) return { name, ok: true, detail: `the bot is "${member.status}" in the group` };
  return { name, ok: false, detail: `the bot is "${member.status}" in the group${member.status === 'member' ? ', and it must be an administrator' : ''}` };
}

/**
 * The smoke call: the bot's own system blocks and tools, so the cache line
 * shows whether the production prefix is cached, and room for adaptive
 * thinking at low effort, so the call cannot fail on a cut-off.
 */
export function smokeRequest(
  model: string,
  knowledge: string | null,
  notion = false,
  mail: readonly string[] = [],
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: SMOKE_MAX_TOKENS,
    output_config: { effort: 'low' },
    system: systemBlocks(knowledge, { notion }),
    tools: groupedTools(toolList({ knowledge: notion, mail }), groupRules('exec', { notion, mail: mail.length > 0 })),
    messages: [{ role: 'user', content: 'Reply with OK.' }],
  };
}

/** Runs one check; any thrown error becomes a FAIL line with a redacted message. */
async function guard(name: string, secrets: readonly string[], run: () => Promise<CheckResult>): Promise<CheckResult> {
  try {
    return await run();
  } catch (error) {
    return { name, ok: false, detail: describeError(error, secrets) };
  }
}

/** Every check, in the order they print. Never throws. */
export async function runSmoke(deps: SmokeDeps): Promise<CheckResult[]> {
  const secrets = secretsFrom(deps.env);
  const results: CheckResult[] = [];

  let env: Env | null = null;
  const missing = missingVariables(deps.env);
  if (missing.length > 0) {
    results.push({ name: 'environment', ok: false, detail: `missing: ${missing.join(', ')}` });
  } else {
    try {
      env = parseEnv(deps.env);
      results.push({ name: 'environment', ok: true, detail: 'all required variables are set and well-formed' });
    } catch (error) {
      results.push({ name: 'environment', ok: false, detail: describeError(error, secrets) });
    }
  }

  if (env) {
    try {
      const files = deps.loadConfigFiles(env);
      const mail = 'mailboxes' in files ? `, mailboxes ${files.mailboxes === null ? 'off' : `${files.mailboxes ?? 0} configured`}` : '';
      const register = files.register === undefined ? '' : `, access register ${files.register === 'on' ? 'on' : 'off (fallback)'}`;
      results.push({
        name: 'config files',
        ok: true,
        detail: `${files.people} people listed, knowledge file ${files.knowledge ? 'present' : 'absent'}${register}${mail}`,
      });
    } catch (error) {
      results.push({ name: 'config files', ok: false, detail: describeError(error, secrets) });
    }
  }

  const services: SmokeServices | null = env ? deps.build(env) : null;
  const skipped = (name: string): CheckResult => ({ name, ok: false, detail: 'skipped, the environment is not valid' });

  let botId: number | null = null;
  results.push(
    services
      ? await guard('telegram getMe', secrets, async () => {
          const me = await services.telegram.getMe();
          botId = me.id;
          return { name: 'telegram getMe', ok: true, detail: me.username ? `@${me.username}` : 'bot answered' };
        })
      : skipped('telegram getMe'),
  );

  const chatId = env?.GROUP_CHAT_ID;
  results.push(
    services && chatId !== undefined
      ? await guard('group membership', secrets, async () => {
          if (botId === null) return { name: 'group membership', ok: false, detail: 'skipped, getMe failed' };
          return checkGroupMember(await services.telegram.getChatMember(chatId, botId));
        })
      : skipped('group membership'),
  );

  let reachable = false;
  results.push(
    services
      ? await guard('database reachable', secrets, async () => {
          await services.ping();
          reachable = true;
          return { name: 'database reachable', ok: true, detail: 'answered' };
        })
      : skipped('database reachable'),
  );
  results.push(
    services
      ? await guard('database migrations', secrets, async () => {
          if (!reachable) return { name: 'database migrations', ok: false, detail: 'skipped, database not reachable' };
          return checkMigrations(await services.readApplied(), deps.migrationsOnDisk());
        })
      : skipped('database migrations'),
  );
  if (services) {
    for (const entry of services.linearViewers) {
      const name = `linear viewer ${entry.label}`;
      results.push(
        await guard(name, secrets, async () => {
          await entry.viewer();
          return { name, ok: true, detail: 'the API key works' };
        }),
      );
    }
  } else {
    // The environment did not validate, so the labels come from the raw
    // names alone; the check still names each workspace it would have tried.
    const labels = linearWorkspaceLabels(deps.env);
    if (labels.length === 0) results.push(skipped('linear viewer'));
    for (const label of labels) results.push(skipped(`linear viewer ${label}`));
  }
  const githubRepos = env?.GITHUB_REPOS ?? [];
  const githubPing = services?.githubPing;
  if (githubPing && githubRepos.length > 0) {
    const name = 'github access';
    results.push(
      await guard(name, secrets, async () => {
        await githubPing();
        return { name, ok: true, detail: `${githubRepos.length} repositories configured` };
      }),
    );
  }
  // Workspace name to the first label that reads it: two tokens must read two workspaces.
  const workspaceNames = new Map<string, string>();
  for (const entry of services?.notionPings ?? []) {
    const name = `notion access ${entry.label}`;
    results.push(
      await guard(name, secrets, async () => {
        const { pages, workspaceName } = await entry.ping();
        const sameAs = workspaceName === '' ? undefined : workspaceNames.get(workspaceName);
        if (sameAs !== undefined) return { name, ok: false, detail: `${entry.label} token reads the same workspace as ${sameAs}` };
        if (workspaceName !== '') workspaceNames.set(workspaceName, entry.label);
        return { name, ok: true, detail: `${pages} pages, workspace "${workspaceName}"` };
      }),
    );
  }
  for (const entry of services?.mailLogins ?? []) {
    const name = `mail login ${entry.label}`;
    results.push(
      await guard(name, secrets, async () => {
        await entry.verify();
        return { name, ok: true, detail: 'read-only login works' };
      }),
    );
  }
  const answered: { ping?: AnthropicPing } = {};
  results.push(
    services
      ? await guard('anthropic call', secrets, async () => {
          const ping = await services.anthropicPing();
          answered.ping = ping;
          return { name: 'anthropic call', ok: true, detail: `answered by ${ping.model}` };
        })
      : skipped('anthropic call'),
  );
  if (answered.ping) {
    const { cacheWriteTokens, cacheReadTokens } = answered.ping;
    results.push({
      name: 'anthropic prompt cache',
      ok: true,
      info: true,
      detail: `cache write ${cacheWriteTokens} tokens, cache read ${cacheReadTokens} tokens`,
    });
    if (answered.ping.costMicroUsd !== undefined) {
      results.push({
        name: 'anthropic smoke cost',
        ok: true,
        info: true,
        detail: `${answered.ping.costMicroUsd} micro-USD, not recorded in the spend pools; it counts against the Anthropic workspace limit`,
      });
    }
  }
  return results;
}

interface MigrationRow {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

async function main(): Promise<void> {
  const prisma = new PrismaClient({ log: [], errorFormat: 'minimal' });
  let results: CheckResult[];
  try {
    results = await runSmoke({
      env: process.env,
      build: (env) => {
        const githubToken = env.GITHUB_TOKEN;
        const githubRepo = env.GITHUB_REPOS?.[0];
        const notionWorkspaces = env.notionWorkspaces;
        // An invalid config is reported by the config files check; the
        // knowledge and login checks are simply absent here.
        let mailboxMap: Mailbox[] = [];
        let knowledge: string | null = null;
        try {
          const config = loadRuntimeConfig(env, process.env);
          mailboxMap = config.mailboxes ?? [];
          knowledge = config.knowledge;
        } catch {
          mailboxMap = [];
          knowledge = null;
        }
        return {
          telegram: new Api(env.BOT_TOKEN),
          ping: async () => {
            await prisma.$queryRaw`SELECT 1`;
          },
          readApplied: async () => {
            const rows = await prisma.$queryRaw<MigrationRow[]>`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations`;
            return rows.map((row) => ({ name: row.migration_name, finishedAt: row.finished_at, rolledBackAt: row.rolled_back_at }));
          },
          linearViewers: env.linearWorkspaces.map(({ label, apiKey }) => {
            const client = new HttpLinearClient({ apiKey, logger: createLogger('silent') });
            return { label, viewer: () => client.viewer() };
          }),
          anthropicPing: async () => {
            const message = await anthropicModelClient(env.ANTHROPIC_API_KEY).createMessage(
              smokeRequest(
                env.MODEL_DEFAULT,
                knowledge,
                notionWorkspaces.length > 0,
                mailboxMap.map((mailbox) => mailbox.label),
              ),
            );
            const { counts, costMicroUsd } = usageCost(env.MODEL_DEFAULT, message.usage);
            return {
              model: message.model,
              cacheWriteTokens: counts.cacheWriteTokens,
              cacheReadTokens: counts.cacheReadTokens,
              // Priced with the configured model, as the bot's own calls are; message.model is for display.
              costMicroUsd,
            };
          },
          ...(githubToken !== undefined && githubRepo !== undefined
            ? {
                githubPing: async () => {
                  await new HttpGitHubClient({ token: githubToken }).defaultBranch(githubRepo);
                },
              }
            : {}),
          ...(notionWorkspaces.length > 0
            ? {
                notionPings: notionWorkspaces.map(({ workspace, token }) => ({
                  label: workspace,
                  ping: async () => {
                    const client = new HttpNotionClient({ token });
                    return { pages: (await client.listPages()).length, workspaceName: await client.workspaceName() };
                  },
                })),
              }
            : {}),
          ...(mailboxMap.length > 0
            ? {
                mailLogins: mailboxMap.map((mailbox) => ({
                  label: mailbox.label,
                  verify: () =>
                    new ImapMailClient({
                      label: mailbox.label,
                      host: mailbox.imap.host,
                      port: mailbox.imap.port,
                      user: mailbox.imap.user,
                      pass: mailboxPassword(mailbox, process.env),
                    }).verify(),
                })),
              }
            : {}),
        };
      },
      migrationsOnDisk: () => listMigrationDirs(resolve(process.cwd(), 'prisma/migrations')),
      loadConfigFiles: (env) => {
        const config = loadRuntimeConfig(env, process.env);
        return {
          people: config.people.all.length,
          knowledge: config.knowledge !== null,
          mailboxes: config.mailboxes?.length ?? null,
          register: config.accessRegister === null ? 'fallback' : 'on',
        };
      },
    });
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
  for (const result of results) process.stdout.write(`${formatResult(result)}\n`);
  const checks = results.filter((r) => !r.info);
  const failed = checks.filter((r) => !r.ok).length;
  process.stdout.write(failed === 0 ? `All ${checks.length} checks passed.\n` : `${failed} of ${checks.length} checks failed.\n`);
  if (failed > 0) process.exitCode = 1;
}

// Runs only as the entry point, never when a test imports this module.
if (typeof module !== 'undefined' && typeof require !== 'undefined' && require.main === module) {
  main().catch((error: unknown) => {
    // Config errors name rules only, never values.
    const text = error instanceof ConfigError ? error.message : `smoke check failed: ${error instanceof Error ? error.name : typeof error}`;
    process.stderr.write(`${text}\n`);
    process.exit(1);
  });
}
