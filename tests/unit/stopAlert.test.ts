import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  decide,
  heartbeatPath,
  parsePm2Online,
  pm2ChildEnv,
  probePm2Online,
  readStateFile,
  runStopCheck,
  statePath,
  stopReason,
  writeHeartbeat,
  writeStateFile,
  type ExecFileFn,
  type RecordedState,
  type StopCheckDeps,
  type StopState,
} from '../../src/health/stopAlert';

const MIN = 60 * 1000;

describe('stop alert decision', () => {
  it('stays quiet while the bot runs', () => {
    expect(decide({ online: true, heartbeatAgeMs: 30_000, last: 'ok' })).toBe('nothing');
  });
  it('alerts when PM2 does not list the bot as online', () => {
    expect(decide({ online: false, heartbeatAgeMs: 30_000, last: 'ok' })).toBe('alert');
  });
  it('treats a failed PM2 probe with a fresh heartbeat as healthy', () => {
    expect(decide({ online: null, heartbeatAgeMs: 30_000, last: 'ok' })).toBe('nothing');
  });
  it('does not announce a recovery from a failed probe alone while no incident is recorded', () => {
    expect(decide({ online: null, heartbeatAgeMs: 30_000, last: 'unknown' })).toBe('nothing');
  });
  it('alerts on a failed PM2 probe with a stale heartbeat', () => {
    expect(decide({ online: null, heartbeatAgeMs: 6 * MIN, last: 'ok' })).toBe('alert');
    expect(stopReason({ online: null, heartbeatAgeMs: 6 * MIN })).toBe('it has not responded for 6 minutes');
  });
  it('alerts on a failed PM2 probe with no heartbeat', () => {
    expect(decide({ online: null, heartbeatAgeMs: null, last: 'ok' })).toBe('alert');
    expect(stopReason({ online: null, heartbeatAgeMs: null })).toBe('it has written no heartbeat');
  });
  it('announces recovery when the probe fails but the heartbeat is fresh after a recorded stop', () => {
    expect(decide({ online: null, heartbeatAgeMs: 10_000, last: 'down' })).toBe('recover');
  });
  it('alerts for a stop even when the record is unreadable', () => {
    expect(decide({ online: false, heartbeatAgeMs: 10_000, last: 'unknown' })).toBe('alert');
  });
  it('alerts when the process is up but the heartbeat is stale', () => {
    expect(decide({ online: true, heartbeatAgeMs: 5 * MIN + 1, last: 'ok' })).toBe('alert');
  });
  it('treats a heartbeat of exactly 5 minutes as alive', () => {
    expect(decide({ online: true, heartbeatAgeMs: 5 * MIN, last: 'ok' })).toBe('nothing');
  });
  it('alerts when the heartbeat file is missing', () => {
    expect(decide({ online: true, heartbeatAgeMs: null, last: 'ok' })).toBe('alert');
  });
  it('alerts once per incident', () => {
    expect(decide({ online: false, heartbeatAgeMs: null, last: 'down' })).toBe('nothing');
  });
  it('reports the recovery once', () => {
    expect(decide({ online: true, heartbeatAgeMs: 10_000, last: 'down' })).toBe('recover');
  });
  it('names the reason in plain words', () => {
    expect(stopReason({ online: true, heartbeatAgeMs: 7 * MIN })).toBe('it has not responded for 7 minutes');
    expect(stopReason({ online: false, heartbeatAgeMs: 0 })).toBe('its process is not online');
  });
});

describe('stop alert run', () => {
  function rig(over: { online: boolean | null; mtime: number | null; last: RecordedState; sendFails?: boolean }) {
    const sent: string[] = [];
    const states: StopState[] = [];
    const deps: StopCheckDeps = {
      now: () => 1_000_000_000,
      pm2Online: () => Promise.resolve(over.online),
      heartbeatMtime: () => over.mtime,
      readState: () => over.last,
      writeState: (s) => states.push(s),
      send: (text) => (over.sendFails === true ? Promise.reject(new Error('down')) : (sent.push(text), Promise.resolve())),
    };
    return { deps, sent, states };
  }

  it('sends one message and records the incident', async () => {
    const r = rig({ online: false, mtime: 1_000_000_000 - MIN, last: 'ok' });
    expect(await runStopCheck(r.deps)).toBe('alert');
    expect(r.sent).toEqual(['Rais has stopped: its process is not online.']);
    expect(r.states).toEqual(['down']);
  });
  it('sends nothing for a known incident', async () => {
    const r = rig({ online: false, mtime: null, last: 'down' });
    expect(await runStopCheck(r.deps)).toBe('nothing');
    expect(r.sent).toEqual([]);
    expect(r.states).toEqual([]);
  });
  it('sends the recovery and clears the incident', async () => {
    const r = rig({ online: true, mtime: 1_000_000_000 - MIN, last: 'down' });
    expect(await runStopCheck(r.deps)).toBe('recover');
    expect(r.sent).toEqual(['Rais is back.']);
    expect(r.states).toEqual(['ok']);
  });
  it('keeps the old state when the message was not accepted, so the next run retries', async () => {
    const r = rig({ online: false, mtime: null, last: 'ok', sendFails: true });
    await expect(runStopCheck(r.deps)).rejects.toThrow();
    expect(r.states).toEqual([]);
  });
});

describe('PM2 list and paths', () => {
  const entry = (status: string) => JSON.stringify([{ name: 'other', pm2_env: { status: 'online' } }, { name: 'uzsu-raisbobo', pm2_env: { status } }]);
  it('finds the bot online after notices before the JSON', () => {
    expect(parsePm2Online(`[PM2] Spawning daemon\n${entry('online')}`)).toBe(true);
  });
  it('reports a stopped, errored or missing bot as not online', () => {
    expect(parsePm2Online(entry('stopped'))).toBe(false);
    expect(parsePm2Online(entry('errored'))).toBe(false);
    expect(parsePm2Online('[]')).toBe(false);
  });
  it('reports unreadable output as unknown', () => {
    expect(parsePm2Online('garbage')).toBeNull();
    expect(parsePm2Online('[oops')).toBeNull();
  });
  it('takes the heartbeat and state paths from the environment, defaulting outside the app folder', () => {
    expect(heartbeatPath({ HEARTBEAT_FILE: '/run/beat' })).toBe('/run/beat');
    expect(statePath({ HEALTH_ALERT_STATE_FILE: '/run/state' })).toBe('/run/state');
    expect(heartbeatPath({})).toMatch(/\/\.raisbobo\/heartbeat$/);
    expect(statePath({})).toMatch(/\/\.raisbobo\/health-alert-state$/);
    expect(heartbeatPath({})).not.toContain('/app/');
    expect(statePath({})).not.toContain('/app/');
  });
});

describe('heartbeat write', () => {
  it('creates the folder and writes the time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rb-beat-'));
    try {
      const file = join(dir, 'nested', 'heartbeat');
      await writeHeartbeat(file, () => 1234);
      expect(readFileSync(file, 'utf8')).toBe('1234\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('rejects when the write fails, for the scheduler to log', async () => {
    const io = { mkdir: vi.fn().mockResolvedValue(undefined), writeFile: vi.fn().mockRejectedValue(new Error('ENOSPC')) };
    await expect(writeHeartbeat('/x/beat', () => 1, io)).rejects.toThrow('ENOSPC');
  });
});

describe('PM2 probe', () => {
  const secrets = { PATH: '/usr/bin', HOME: '/home/rais', PM2_HOME: '/home/rais/.pm2', BOT_TOKEN: 'secret-token', ANTHROPIC_API_KEY: 'k', PM2_BIN: '/opt/pm2' };
  it('gives the child only PATH, HOME and PM2_HOME', async () => {
    const exec = vi.fn<ExecFileFn>().mockResolvedValue({ stdout: '[]' });
    expect(await probePm2Online(exec, secrets)).toBe(false);
    const [file, args, options] = exec.mock.calls[0] ?? [];
    expect(file).toBe('/opt/pm2');
    expect(args).toEqual(['jlist']);
    expect(options?.env).toEqual({ PATH: '/usr/bin', HOME: '/home/rais', PM2_HOME: '/home/rais/.pm2' });
    expect(JSON.stringify(options?.env)).not.toContain('secret-token');
    expect(options?.env).not.toHaveProperty('BOT_TOKEN');
  });
  it('omits variables that are not set', () => {
    expect(pm2ChildEnv({ PATH: '/bin', BOT_TOKEN: 't' })).toEqual({ PATH: '/bin' });
  });
  it('reports a failed probe as unknown, not as a stop', async () => {
    expect(await probePm2Online(() => Promise.reject(new Error('ENOENT')), {})).toBeNull();
    expect(await probePm2Online(() => Promise.resolve({ stdout: 'garbage' }), {})).toBeNull();
  });
});

describe('state file', () => {
  function withDir<T>(fn: (dir: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), 'rb-state-'));
    try {
      return fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  it('treats a missing file as the first run', () => {
    withDir((dir) => expect(readStateFile(join(dir, 'none'))).toBe('ok'));
  });
  it('reports an unreadable file as unknown and says why', () => {
    withDir((dir) => {
      const reasons: string[] = [];
      mkdirSync(join(dir, 'a-directory'));
      expect(readStateFile(join(dir, 'a-directory'), (r) => reasons.push(r))).toBe('unknown');
      expect(reasons).toEqual(['state file unreadable (EISDIR)']);
    });
  });
  it('reports a malformed value as unknown', () => {
    withDir((dir) => {
      const file = join(dir, 'state');
      writeFileSync(file, 'garbage\n');
      expect(readStateFile(file)).toBe('unknown');
    });
  });
  it('writes atomically and leaves no temporary file', () => {
    withDir((dir) => {
      const file = join(dir, 'sub', 'state');
      writeStateFile(file, 'down');
      expect(readFileSync(file, 'utf8')).toBe('down\n');
      writeStateFile(file, 'ok');
      expect(readStateFile(file)).toBe('ok');
      expect(readdirSync(join(dir, 'sub'))).toEqual(['state']);
    });
  });
  it('announces a stop once and the recovery once across consecutive runs on the persisted state', async () => {
    await withDirAsync(async (dir) => {
      const file = join(dir, 'state');
      const sent: string[] = [];
      const run = (online: boolean | null, mtime: number | null) =>
        runStopCheck({
          now: () => 1_000_000_000,
          pm2Online: () => Promise.resolve(online),
          heartbeatMtime: () => mtime,
          readState: () => readStateFile(file),
          writeState: (s) => writeStateFile(file, s),
          send: (text) => (sent.push(text), Promise.resolve()),
        });
      expect(await run(false, null)).toBe('alert');
      expect(await run(false, null)).toBe('nothing');
      expect(await run(true, 1_000_000_000 - MIN)).toBe('recover');
      expect(await run(true, 1_000_000_000 - MIN)).toBe('nothing');
      expect(sent).toEqual(['Rais has stopped: its process is not online.', 'Rais is back.']);
    });
  });
  it('does not send a recovery when the state cannot be read', async () => {
    await withDirAsync(async (dir) => {
      const file = join(dir, 'state');
      writeFileSync(file, 'garbage');
      const sent: string[] = [];
      const action = await runStopCheck({
        now: () => 1_000_000_000,
        pm2Online: () => Promise.resolve(true),
        heartbeatMtime: () => 1_000_000_000 - MIN,
        readState: () => readStateFile(file),
        writeState: (s) => writeStateFile(file, s),
        send: (text) => (sent.push(text), Promise.resolve()),
      });
      expect(action).toBe('nothing');
      expect(sent).toEqual([]);
    });
  });
});

async function withDirAsync(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rb-state-'));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
