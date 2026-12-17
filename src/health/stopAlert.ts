import { homedir } from 'node:os';
import { join } from 'node:path';

/** The PM2 process name of the bot. */
export const PM2_APP_NAME = 'uzsu-raisbobo';
/** The bot touches its heartbeat file this often. */
export const HEARTBEAT_INTERVAL_MS = 60 * 1000;
/** A heartbeat older than this means the main loop is stuck. */
export const HEARTBEAT_STALE_MS = 5 * 60 * 1000;

export type StopState = 'ok' | 'down';
export type StopAction = 'alert' | 'recover' | 'nothing';

export interface StopObservation {
  /** True when PM2 lists the bot as online; false when it is listed with another status or not listed; null when PM2 could not be read. */
  online: boolean | null;
  /** Milliseconds since the heartbeat file was last written; null when the file is missing. */
  heartbeatAgeMs: number | null;
  /** The state recorded by the previous run. */
  last: StopState;
}

/** Why the bot counts as stopped, or null when it is running. */
export function stopReason(observation: Pick<StopObservation, 'online' | 'heartbeatAgeMs'>): string | null {
  if (observation.online === null) return 'its process status cannot be read';
  if (!observation.online) return 'its process is not online';
  if (observation.heartbeatAgeMs === null) return 'it has written no heartbeat';
  if (observation.heartbeatAgeMs > HEARTBEAT_STALE_MS) return `it has not responded for ${Math.floor(observation.heartbeatAgeMs / 60000)} minutes`;
  return null;
}

/** One alert per incident and one message on recovery; nothing while the state is unchanged. */
export function decide(observation: StopObservation): StopAction {
  const down = stopReason(observation) !== null;
  if (down && observation.last === 'ok') return 'alert';
  if (!down && observation.last === 'down') return 'recover';
  return 'nothing';
}

export function heartbeatPath(env: Record<string, string | undefined>): string {
  const set = env.HEARTBEAT_FILE?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), 'app', '.heartbeat');
}

export function statePath(env: Record<string, string | undefined>): string {
  const set = env.HEALTH_ALERT_STATE_FILE?.trim();
  return set !== undefined && set !== '' ? set : join(homedir(), 'app', '.health-alert-state');
}

export interface StopCheckDeps {
  now: () => number;
  /** See StopObservation.online. */
  pm2Online: () => Promise<boolean | null>;
  /** Modification time of the heartbeat file in ms, or null when it does not exist. */
  heartbeatMtime: () => number | null;
  readState: () => StopState;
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
