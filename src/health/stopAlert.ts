import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** The PM2 process name of the bot. */
export const PM2_APP_NAME = 'uzsu-raisbobo';
/** The bot touches its heartbeat file this often. */
export const HEARTBEAT_INTERVAL_MS = 60 * 1000;
/** A heartbeat older than this means the main loop is stuck. */
export const HEARTBEAT_STALE_MS = 5 * 60 * 1000;

export type StopState = 'ok' | 'stopped';
/** The recorded incident state; 'unknown' when the file could not be read or holds something else. */
export type RecordedStateName = StopState | 'unknown';
export interface RecordedState {
  state: RecordedStateName;
  /** ISO time the state was recorded. */
  since: string;
}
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
  /** Heartbeat modification time in ms since the epoch; null when the file is missing. */
  heartbeatMtimeMs: number | null;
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
 * Invariants: one alert and one recovery per incident; a recovery only when
 * the bot is confirmed running after the recorded stop (PM2 online and a
 * heartbeat newer than the stop); an unreadable record never yields a recovery.
 */
export function decide(observation: StopObservation): StopAction {
  const down = stopReason(observation) !== null;
  const { state, since } = observation.last;
  if (down) return state === 'stopped' ? 'nothing' : 'alert';
  if (state !== 'stopped') return 'nothing';
  const stoppedAt = Date.parse(since);
  const confirmed =
    observation.online === true && observation.heartbeatMtimeMs !== null && Number.isFinite(stoppedAt) && Math.floor(observation.heartbeatMtimeMs) > stoppedAt;
  return confirmed ? 'recover' : 'nothing';
}

export function heartbeatPath(env: Record<string, string | undefined>): string {
  const set = env.HEARTBEAT_FILE?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), '.raisbobo', 'heartbeat');
}

/**
 * The Telegram user id that receives the alerts: ALERT_TELEGRAM_ID when set,
 * else the owner of config/access.json. A set value that is not a positive
 * decimal id yields null; it never falls back to the owner.
 */
export function alertRecipient(env: Record<string, string | undefined>, owner: number | undefined): number | null {
  const configured = env.ALERT_TELEGRAM_ID?.trim();
  if (configured === undefined || configured === '') return owner ?? null;
  if (!/^[1-9]\d*$/.test(configured)) return null;
  const id = Number(configured);
  return Number.isSafeInteger(id) ? id : null;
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
  /** Atomic; throws when the record cannot be stored. */
  writeState: (record: RecordedState) => void;
  /** Sends one message to the owner; rejects when Telegram did not take it. */
  send: (text: string) => Promise<void>;
  /** Reports a problem to the log; never receives secrets. */
  log: (message: string) => void;
}

/** 'unrecorded' means the new state could not be stored, so nothing was sent. */
export type StopRunResult = StopAction | 'unrecorded';

/**
 * One cron run. The new state is stored before the message goes out: when it
 * cannot be stored nothing is sent (an unwritable state folder must not cause
 * a message every run); when the send fails the previous state is restored so
 * the next run tries again.
 */
export async function runStopCheck(deps: StopCheckDeps): Promise<StopRunResult> {
  const previous = deps.readState();
  const online = await deps.pm2Online();
  // Read after the probe, so a heartbeat written during a slow probe is never newer than a recorded stop.
  const mtime = deps.heartbeatMtime();
  const now = deps.now();
  const observation: StopObservation = {
    online,
    heartbeatAgeMs: mtime === null ? null : Math.max(0, now - mtime),
    heartbeatMtimeMs: mtime,
    last: previous,
  };
  const action = decide(observation);
  if (action === 'nothing') return action;
  const next: RecordedState = { state: action === 'alert' ? 'stopped' : 'ok', since: new Date(now).toISOString() };
  try {
    deps.writeState(next);
  } catch (error) {
    deps.log(`state not stored (${(error as NodeJS.ErrnoException).code ?? 'error'}), nothing sent`);
    return 'unrecorded';
  }
  try {
    await deps.send(action === 'alert' ? `Rais has stopped: ${stopReason(observation)}.` : 'Rais is back.');
  } catch (error) {
    // An unreadable record is restored as "ok" so the next run can alert again.
    const restore: RecordedState = previous.state === 'unknown' ? { state: 'ok', since: previous.since } : previous;
    try {
      deps.writeState(restore);
    } catch {
      deps.log('previous state not restored after a failed send');
    }
    throw error;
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

const EPOCH = new Date(0).toISOString();

/** The state file: a missing file is the first run (ok); any other failure or content is 'unknown' and reported through `onError`. */
export function readStateFile(file: string, onError: (reason: string) => void = () => {}): RecordedState {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'ok', since: EPOCH };
    onError(`state file unreadable (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
    return { state: 'unknown', since: EPOCH };
  }
  try {
    const parsed = JSON.parse(text) as { state?: unknown; since?: unknown };
    if ((parsed.state === 'ok' || parsed.state === 'stopped') && typeof parsed.since === 'string' && Number.isFinite(Date.parse(parsed.since))) {
      return { state: parsed.state, since: parsed.since };
    }
  } catch {
    // falls through to the unexpected-value report
  }
  onError('state file holds an unexpected value');
  return { state: 'unknown', since: EPOCH };
}

/** Writes the record through a temporary file and a rename, so a reader never sees half a write. Throws on failure. */
export function writeStateFile(file: string, record: RecordedState): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ state: record.state, since: record.since })}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // nothing to clean up
    }
    throw error;
  }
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
