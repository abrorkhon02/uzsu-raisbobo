import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** The PM2 process name of the bot. */
export const PM2_APP_NAME = 'uzsu-raisbobo';
/** The bot touches its heartbeat file this often. */
export const HEARTBEAT_INTERVAL_MS = 60 * 1000;
/** A heartbeat older than this means the main loop is stuck. */
export const HEARTBEAT_STALE_MS = 5 * 60 * 1000;

export type StopState = 'ok' | 'down';
/** The state read from disk; 'unknown' when the file could not be read or holds something else. */
export type RecordedState = StopState | 'unknown';
export type StopAction = 'alert' | 'recover' | 'nothing';

export interface StopObservation {
  /**
   * True when PM2 lists the bot as online; false when it is listed with
   * another status or not listed; null when the probe failed (PM2 missing,
   * timed out or unreadable), which is not a confirmed stop.
   */
  online: boolean | null;
  /** Milliseconds since the heartbeat file was last written; null when the file is missing. */
  heartbeatAgeMs: number | null;
  /** The state recorded by the previous run. */
  last: RecordedState;
}

/**
 * Why the bot counts as stopped, or null when it is running. A failed PM2
 * probe decides nothing by itself: the heartbeat then settles it.
 */
export function stopReason(observation: Pick<StopObservation, 'online' | 'heartbeatAgeMs'>): string | null {
  if (observation.online === false) return 'its process is not online';
  if (observation.heartbeatAgeMs === null) return 'it has written no heartbeat';
  if (observation.heartbeatAgeMs > HEARTBEAT_STALE_MS) return `it has not responded for ${Math.floor(observation.heartbeatAgeMs / 60000)} minutes`;
  return null;
}

/**
 * One alert per incident and one message on recovery; nothing while the state
 * is unchanged. With an unreadable record no recovery is announced, since the
 * earlier incident is not known to have been reported.
 */
export function decide(observation: StopObservation): StopAction {
  const down = stopReason(observation) !== null;
  if (down && observation.last !== 'down') return 'alert';
  if (!down && observation.last === 'down') return 'recover';
  return 'nothing';
}

export function heartbeatPath(env: Record<string, string | undefined>): string {
  const set = env.HEARTBEAT_FILE?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), '.raisbobo', 'heartbeat');
}

export function statePath(env: Record<string, string | undefined>): string {
  const set = env.HEALTH_ALERT_STATE_FILE?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), '.raisbobo', 'health-alert-state');
}

export interface StopCheckDeps {
  now: () => number;
  /** See StopObservation.online. */
  pm2Online: () => Promise<boolean | null>;
  /** Modification time of the heartbeat file in ms, or null when it does not exist. */
  heartbeatMtime: () => number | null;
  readState: () => RecordedState;
  writeState: (state: StopState) => void;
  /** Sends one message to the owner; rejects when Telegram did not take it. */
  send: (text: string) => Promise<void>;
}

/**
 * One cron run. The state is written only after the message was accepted, so
 * a failed send is tried again by the next run.
 */
export async function runStopCheck(deps: StopCheckDeps): Promise<StopAction> {
  const mtime = deps.heartbeatMtime();
  const observation: StopObservation = {
    online: await deps.pm2Online(),
    heartbeatAgeMs: mtime === null ? null : Math.max(0, deps.now() - mtime),
    last: deps.readState(),
  };
  const action = decide(observation);
  if (action === 'alert') {
    await deps.send(`Rais has stopped: ${stopReason(observation)}.`);
    deps.writeState('down');
  } else if (action === 'recover') {
    await deps.send('Rais is back.');
    deps.writeState('ok');
  }
  return action;
}

/** Reads the PM2 process list (`pm2 jlist`, which may print notices before the JSON) and tells whether the bot is online. */
export function parsePm2Online(output: string): boolean | null {
  // Notices such as "[PM2] Spawning daemon" may come first; the list starts at a bracket followed by an object or the end.
  const start = output.search(/\[\s*[\]{]/);
  if (start < 0) return null;
  let list: unknown;
  try {
    list = JSON.parse(output.slice(start));
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  return list.some((entry) => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { name, pm2_env: env } = entry as { name?: unknown; pm2_env?: { status?: unknown } };
    return name === PM2_APP_NAME && env?.status === 'online';
  });
}

interface HeartbeatIo {
  mkdir: (dir: string, options: { recursive: true; mode: number }) => Promise<unknown>;
  writeFile: (file: string, data: string) => Promise<void>;
}

/** Writes the current time to the heartbeat file, creating its folder. Rejects on failure; the scheduler logs it. */
export async function writeHeartbeat(file: string, now: () => number = Date.now, io: HeartbeatIo = { mkdir, writeFile }): Promise<void> {
  await io.mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await io.writeFile(file, `${now()}\n`);
}

/** The state file: a missing file is the first run (ok); any other failure or content is 'unknown' and reported through `onError`. */
export function readStateFile(file: string, onError: (reason: string) => void = () => {}): RecordedState {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'ok';
    onError(`state file unreadable (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    return 'unknown';
  }
  const value = text.trim();
  if (value === 'ok' || value === 'down') return value;
  onError('state file holds an unexpected value');
  return 'unknown';
}

/** Writes the state through a temporary file and a rename, so a reader never sees half a write. */
export function writeStateFile(file: string, state: StopState): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${state}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

/** The environment given to the `pm2` child: no secrets from `.env`, only what PM2 needs to find its daemon. */
export function pm2ChildEnv(env: Record<string, string | undefined>): Record<string, string> {
  const child: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'PM2_HOME']) {
    const value = env[key];
    if (value !== undefined && value !== '') child[key] = value;
  }
  return child;
}

export type ExecFileFn = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number; env: Record<string, string> },
) => Promise<{ stdout: string }>;

/** Asks PM2 for its process list; null when the probe itself failed. */
export async function probePm2Online(exec: ExecFileFn, env: Record<string, string | undefined>): Promise<boolean | null> {
  const bin = env.PM2_BIN?.trim();
  try {
    const { stdout } = await exec(bin !== undefined && bin !== '' ? bin : 'pm2', ['jlist'], {
      timeout: 20000,
      maxBuffer: 8 * 1024 * 1024,
      env: pm2ChildEnv(env),
    });
    return parsePm2Online(stdout);
  } catch {
    return null;
  }
}
