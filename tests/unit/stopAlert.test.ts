import { describe, expect, it } from 'vitest';
import { decide, heartbeatPath, parsePm2Online, runStopCheck, stopReason, type StopCheckDeps, type StopState } from '../../src/health/stopAlert';

const MIN = 60 * 1000;

describe('stop alert decision', () => {
  it('stays quiet while the bot runs', () => {
    expect(decide({ online: true, heartbeatAgeMs: 30_000, last: 'ok' })).toBe('nothing');
  });
  it('alerts when PM2 does not list the bot as online', () => {
    expect(decide({ online: false, heartbeatAgeMs: 30_000, last: 'ok' })).toBe('alert');
  });
  it('alerts when PM2 cannot be read', () => {
    expect(decide({ online: null, heartbeatAgeMs: 30_000, last: 'ok' })).toBe('alert');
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
  function rig(over: { online: boolean | null; mtime: number | null; last: StopState; sendFails?: boolean }) {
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
  it('takes the heartbeat path from the environment, defaulting to the app folder', () => {
    expect(heartbeatPath({ HEARTBEAT_FILE: '/run/beat' })).toBe('/run/beat');
    expect(heartbeatPath({})).toMatch(/\/app\/\.heartbeat$/);
  });
});
