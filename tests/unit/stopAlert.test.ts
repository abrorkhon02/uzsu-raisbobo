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
  type RecordedStateName,
  type StopCheckDeps,
} from '../../src/health/stopAlert';

const MIN = 60 * 1000;
const NOW = 1_000_000_000;
const STOP_AT = NOW - 10 * MIN;
const rec = (state: RecordedStateName, since = new Date(STOP_AT).toISOString()): RecordedState => ({ state, since });
const obs = (online: boolean | null, ageMs: number | null, last: RecordedState, mtime?: number | null) => ({
  online,
  heartbeatAgeMs: ageMs,
  heartbeatMtimeMs: mtime === undefined ? (ageMs === null ? null : NOW - ageMs) : mtime,
  last,
});

describe('stop alert decision', () => {
  it('stays quiet while the bot runs', () => {
    expect(decide(obs(true, 30_000, rec('ok')))).toBe('nothing');
  });
  it('alerts when PM2 does not list the bot as online', () => {
    expect(decide(obs(false, 30_000, rec('ok')))).toBe('alert');
  });
  it('treats a failed PM2 probe with a fresh heartbeat as healthy', () => {
    expect(decide(obs(null, 30_000, rec('ok')))).toBe('nothing');
  });
  it('does not announce a recovery without a recorded stop', () => {
    expect(decide(obs(true, 30_000, rec('unknown')))).toBe('nothing');
  });
  it('alerts on a failed PM2 probe with a stale heartbeat', () => {
    expect(decide(obs(null, 6 * MIN, rec('ok')))).toBe('alert');
    expect(stopReason({ online: null, heartbeatAgeMs: 6 * MIN })).toBe('it has not responded for 6 minutes');
  });
  it('alerts on a failed PM2 probe with no heartbeat', () => {
    expect(decide(obs(null, null, rec('ok')))).toBe('alert');
    expect(stopReason({ online: null, heartbeatAgeMs: null })).toBe('it has written no heartbeat');
  });
  it('refuses a recovery when the probe failed, even with a fresh heartbeat written before the stop', () => {
    expect(decide(obs(null, 10_000, rec('stopped'), STOP_AT - 1000))).toBe('nothing');
    expect(decide(obs(null, 10_000, rec('stopped')))).toBe('nothing');
  });
  it('refuses a recovery when PM2 is online but the heartbeat predates the stop', () => {
    expect(decide(obs(true, 10_000, rec('stopped'), STOP_AT - 1000))).toBe('nothing');
    expect(decide(obs(true, 10_000, rec('stopped'), STOP_AT))).toBe('nothing');
  });
  it('recovers once PM2 is online and the heartbeat is newer than the stop', () => {
    expect(decide(obs(true, 10_000, rec('stopped'), STOP_AT + 1))).toBe('recover');
  });
  it('alerts for a stop even when the record is unreadable', () => {
    expect(decide(obs(false, 10_000, rec('unknown')))).toBe('alert');
  });
  it('alerts when the process is up but the heartbeat is stale', () => {
    expect(decide(obs(true, 5 * MIN + 1, rec('ok')))).toBe('alert');
  });
  it('treats a heartbeat of exactly 5 minutes as alive', () => {
    expect(decide(obs(true, 5 * MIN, rec('ok')))).toBe('nothing');
  });
  it('alerts when the heartbeat file is missing', () => {
    expect(decide(obs(true, null, rec('ok')))).toBe('alert');
  });
  it('alerts once per incident', () => {
    expect(decide(obs(false, null, rec('stopped')))).toBe('nothing');
  });
  it('names the reason in plain words', () => {
    expect(stopReason({ online: true, heartbeatAgeMs: 7 * MIN })).toBe('it has not responded for 7 minutes');
    expect(stopReason({ online: false, heartbeatAgeMs: 0 })).toBe('its process is not online');
  });
});

describe('stop alert run', () => {
  function rig(over: { online: boolean | null; mtime: number | null; last: RecordedState; sendFails?: boolean; writeFails?: boolean }) {
    const sent: string[] = [];
    const writes: RecordedState[] = [];
    const logs: string[] = [];
    let current = over.last;
    const deps: StopCheckDeps = {
      now: () => NOW,
      pm2Online: () => Promise.resolve(over.online),
      heartbeatMtime: () => over.mtime,
      readState: () => current,
      writeState: (r) => {
        if (over.writeFails === true) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
        writes.push(r);
        current = r;
      },
      send: (text) => (over.sendFails === true ? Promise.reject(new Error('down')) : (sent.push(text), Promise.resolve())),
      log: (m) => logs.push(m),
    };
    return { deps, sent, writes, logs, current: () => current };
  }

  it('records the incident, then sends one message', async () => {
    const r = rig({ online: false, mtime: NOW - MIN, last: rec('ok') });
    expect(await runStopCheck(r.deps)).toBe('alert');
    expect(r.sent).toEqual(['Rais has stopped: its process is not online.']);
    expect(r.writes).toEqual([{ state: 'stopped', since: new Date(NOW).toISOString() }]);
  });
  it('stamps a stop after the probe, so a heartbeat written during a slow probe never counts as a recovery', async () => {
    let clock = NOW;
    let beat = NOW - 10 * MIN;
    const r = rig({ online: false, mtime: null, last: rec('ok') });
    r.deps.now = () => clock;
    r.deps.heartbeatMtime = () => beat;
    r.deps.pm2Online = () => {
      // The final heartbeat lands while pm2 is still answering.
      clock = NOW + 2000;
      beat = NOW + 1000;
      return Promise.resolve(false);
    };
    expect(await runStopCheck(r.deps)).toBe('alert');
    expect(Date.parse(r.current().since)).toBeGreaterThanOrEqual(beat);
    r.deps.pm2Online = () => Promise.resolve(true);
    expect(await runStopCheck(r.deps)).toBe('nothing');
    expect(r.sent).toEqual(['Rais has stopped: its process is not online.']);
  });
  it('never counts a heartbeat from earlier in the same millisecond as newer than the stop', async () => {
    const r = rig({ online: true, mtime: NOW + 0.4, last: { state: 'stopped', since: new Date(NOW).toISOString() } });
    expect(await runStopCheck(r.deps)).toBe('nothing');
    expect(r.sent).toEqual([]);
  });
  it('sends nothing for a known incident', async () => {
    const r = rig({ online: false, mtime: null, last: rec('stopped') });
    expect(await runStopCheck(r.deps)).toBe('nothing');
    expect(r.sent).toEqual([]);
    expect(r.writes).toEqual([]);
  });
  it('sends the recovery and clears the incident', async () => {
    const r = rig({ online: true, mtime: NOW - MIN, last: rec('stopped') });
    expect(await runStopCheck(r.deps)).toBe('recover');
    expect(r.sent).toEqual(['Rais is back.']);
    expect(r.current().state).toBe('ok');
  });
  it('sends nothing and logs when the state cannot be stored, on every run', async () => {
    const r = rig({ online: false, mtime: null, last: rec('ok'), writeFails: true });
    for (let i = 0; i < 3; i += 1) expect(await runStopCheck(r.deps)).toBe('unrecorded');
    expect(r.sent).toEqual([]);
    expect(r.logs).toEqual(Array(3).fill('state not stored (EROFS), nothing sent'));
  });
  it('restores the previous state after a failed send, and the next run sends once', async () => {
    const r = rig({ online: false, mtime: null, last: rec('ok'), sendFails: true });
    await expect(runStopCheck(r.deps)).rejects.toThrow('down');
    expect(r.current()).toEqual(rec('ok'));
    const retry = rig({ online: false, mtime: null, last: r.current() });
    expect(await runStopCheck(retry.deps)).toBe('alert');
    expect(await runStopCheck(retry.deps)).toBe('nothing');
    expect(retry.sent).toEqual(['Rais has stopped: its process is not online.']);
  });
  it('restores an unreadable record as ok after a failed send, so the alert is retried', async () => {
    const r = rig({ online: false, mtime: null, last: rec('unknown'), sendFails: true });
    await expect(runStopCheck(r.deps)).rejects.toThrow('down');
    expect(r.current().state).toBe('ok');
  });
  it('keeps the stop on record after a failed recovery send', async () => {
    const r = rig({ online: true, mtime: NOW - MIN, last: rec('stopped'), sendFails: true });
    await expect(runStopCheck(r.deps)).rejects.toThrow('down');
    expect(r.current()).toEqual(rec('stopped'));
  });
  it('sends no recovery for a failed probe with a heartbeat from before the stop', async () => {
    const r = rig({ online: null, mtime: STOP_AT - MIN, last: rec('stopped') });
    expect(await runStopCheck(r.deps)).toBe('nothing');
    expect(r.sent).toEqual([]);
  });
  it('sends one recovery when PM2 is online and the heartbeat is after the stop', async () => {
    const r = rig({ online: true, mtime: NOW - MIN, last: rec('stopped') });
    expect(await runStopCheck(r.deps)).toBe('recover');
    expect(await runStopCheck(r.deps)).toBe('nothing');
    expect(r.sent).toEqual(['Rais is back.']);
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
    withDir((dir) => expect(readStateFile(join(dir, 'none')).state).toBe('ok'));
  });
  it('reports an unreadable file as unknown and says why', () => {
    withDir((dir) => {
      const reasons: string[] = [];
      mkdirSync(join(dir, 'a-directory'));
      expect(readStateFile(join(dir, 'a-directory'), (r) => reasons.push(r)).state).toBe('unknown');
      expect(reasons).toEqual(['state file unreadable (EISDIR)']);
    });
  });
  it('reports a malformed value as unknown', () => {
    withDir((dir) => {
      const file = join(dir, 'state');
      writeFileSync(file, 'garbage\n');
      expect(readStateFile(file).state).toBe('unknown');
      writeFileSync(file, JSON.stringify({ state: 'stopped', since: 'not a date' }));
      expect(readStateFile(file).state).toBe('unknown');
    });
  });
  it('writes atomically and leaves no temporary file', () => {
    withDir((dir) => {
      const file = join(dir, 'sub', 'state');
      writeStateFile(file, rec('stopped'));
      expect(readStateFile(file)).toEqual(rec('stopped'));
      writeStateFile(file, rec('ok'));
      expect(readStateFile(file)).toEqual(rec('ok'));
      expect(readdirSync(join(dir, 'sub'))).toEqual(['state']);
    });
  });
  it('announces a stop once and the recovery once across consecutive runs on the persisted state', async () => {
    await withDirAsync(async (dir) => {
      const file = join(dir, 'state');
      const sent: string[] = [];
      let clock = NOW;
      const run = (online: boolean | null, mtime: number | null) =>
        runStopCheck({
          now: () => clock,
          pm2Online: () => Promise.resolve(online),
          heartbeatMtime: () => mtime,
          readState: () => readStateFile(file),
          writeState: (r) => writeStateFile(file, r),
          send: (text) => (sent.push(text), Promise.resolve()),
          log: () => {},
        });
      expect(await run(false, null)).toBe('alert');
      clock += 5 * MIN;
      expect(await run(false, null)).toBe('nothing');
      clock += 5 * MIN;
      expect(await run(true, clock - MIN)).toBe('recover');
      expect(await run(true, clock - MIN)).toBe('nothing');
      expect(sent).toEqual(['Rais has stopped: its process is not online.', 'Rais is back.']);
    });
  });
  it('does not send a recovery when the state cannot be read', async () => {
    await withDirAsync(async (dir) => {
      const file = join(dir, 'state');
      writeFileSync(file, 'garbage');
      const sent: string[] = [];
      const action = await runStopCheck({
        now: () => NOW,
        pm2Online: () => Promise.resolve(true),
        heartbeatMtime: () => NOW - MIN,
        readState: () => readStateFile(file),
        writeState: (r) => writeStateFile(file, r),
        send: (text) => (sent.push(text), Promise.resolve()),
        log: () => {},
      });
      expect(action).toBe('nothing');
      expect(sent).toEqual([]);
    });
  });
  it('sends nothing across three runs when the state folder is unwritable, and logs each', async () => {
    await withDirAsync(async (dir) => {
      writeFileSync(join(dir, 'blocker'), 'a file where a folder is needed');
      const file = join(dir, 'blocker', 'state');
      const sent: string[] = [];
      const logs: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const result = await runStopCheck({
          now: () => NOW,
          pm2Online: () => Promise.resolve(false),
          heartbeatMtime: () => null,
          readState: () => readStateFile(file),
          writeState: (r) => writeStateFile(file, r),
          send: (text) => (sent.push(text), Promise.resolve()),
          log: (m) => logs.push(m),
        });
        expect(result).toBe('unrecorded');
      }
      expect(sent).toEqual([]);
      expect(logs).toHaveLength(3);
      expect(logs[0]).toMatch(/^state not stored \(/);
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
