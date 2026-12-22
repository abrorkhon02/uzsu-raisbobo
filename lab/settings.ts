import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

// The lab's settings come from its own file. The environment gives two keys and nothing else, and a start with any
// setting of the real bot around is refused.

export class LabRefused extends Error {
  override readonly name = 'LabRefused';
}

const REAL_SETTING = /^(BOT_TOKEN$|ALERT_TELEGRAM_ID$|DATABASE_URL$|(MEMBER_)?GROUP_CHAT_ID$|VERIFY_|CALENDAR_|CODE_|(LINEAR|NOTION|GOOGLE|GITHUB|MAIL)_)/i;

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** What the process itself needs; everything else is dropped from the environment before the app is loaded. */
const KEPT = new Set(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'NODE_ENV']);

const port = z.number().int().min(0).max(65535);
const fileSchema = z.strictObject({
  databaseUrl: z.string(),
  labPort: port,
  appPort: port,
  telegramPort: port,
  limitUsd: z.number().positive().max(20),
});

export interface LabSettings extends z.infer<typeof fileSchema> {
  scripted: boolean;
  /** Where the day's spend of this settings file is kept: next to the file. */
  spendFile: string;
  /** Starts the day's spend at zero. */
  freshBudget: boolean;
  anthropicKey: string | null;
  speechKey: string | null;
}

type Environment = Record<string, string | undefined>;

/** Names of settings of the real bot; names only, never values. */
export function realSettings(names: Iterable<string>): string[] {
  return [...names].filter((name) => REAL_SETTING.test(name)).sort();
}

/** The names set in a .env file: Prisma loads that file by itself, so it counts as present. */
function dotenvNames(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\S/.exec(line)?.[1] ?? []);
}

/** "lab" as a word of its own: rais_lab and lab-2 count, collab does not. */
const LAB_NAME = /(^|[^a-z])lab([^a-z]|$)/i;

/** A database on this machine with "lab" in its own name, or a refusal. The address is never part of the message. */
export function checkDatabase(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new LabRefused('databaseUrl is not a postgresql:// address');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol)) throw new LabRefused('databaseUrl is not a postgresql:// address');
  if (!LAB_NAME.test(decodeURIComponent(url.pathname.slice(1)))) throw new LabRefused('the database name must contain "lab"');
  if (!LOCAL_HOSTS.has(url.hostname) || url.searchParams.has('host') || url.searchParams.has('hostaddr')) {
    throw new LabRefused('the database must be on this machine');
  }
  return address;
}

export interface SettingsSource {
  argv: readonly string[];
  env: Environment;
  /** The repository; its .env is looked at, and lab/lab.config.json is the default file. */
  root: string;
}

/** Reads and checks everything before anything is connected; throws LabRefused with names of settings, never values. */
export function loadSettings({ argv, env, root }: SettingsSource): LabSettings {
  let file = path.join(root, 'lab/lab.config.json');
  let scripted = false;
  let freshBudget = false;
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] === '--scripted') scripted = true;
    else if (argv[at] === '--fresh-budget') freshBudget = true;
    else if (argv[at] === '--settings' && argv[at + 1] !== undefined) file = path.resolve(argv[(at += 1)]!);
    else throw new LabRefused('usage: npm run lab -- [--scripted] [--fresh-budget] [--settings <file>]');
  }
  const found = realSettings([...Object.keys(env).filter((name) => (env[name] ?? '') !== ''), ...['.env', 'prisma/.env'].flatMap((file) => dotenvNames(path.join(root, file)))]);
  if (found.length > 0) throw new LabRefused(`settings of the real bot are present: ${[...new Set(found)].join(', ')}`);

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new LabRefused('the settings file is missing or not JSON');
  }
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) throw new LabRefused(`the settings file is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || 'file'}`).join(', ')}`);
  checkDatabase(parsed.data.databaseUrl);

  const anthropicKey = scripted ? null : (env.ANTHROPIC_API_KEY?.trim() ?? '');
  if (anthropicKey === '') throw new LabRefused('ANTHROPIC_API_KEY is not set; use --scripted for a run without the model');
  const speechKey = scripted ? null : env.ELEVENLABS_API_KEY?.trim() || null;
  const spendFile = `${file.replace(/\.json$/i, '')}.spend.json`;
  return { ...parsed.data, scripted, spendFile, freshBudget, anthropicKey, speechKey };
}

/** Leaves only what a process needs, so no later code finds a key or a setting in the environment. */
export function cleanEnvironment(env: Environment): void {
  for (const name of Object.keys(env)) if (!KEPT.has(name)) delete env[name];
}
