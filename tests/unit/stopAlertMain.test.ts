import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DIAGNOSTICS_EXIT_CODE, DIAGNOSTICS_MESSAGE, runMain, type MainIo } from '../../src/health/stopAlertMain';

const TOKEN = 'secret-token-123';

function io(env: Record<string, string>, argv: string[], makeSender?: MainIo['makeSender']) {
  const out: string[] = [];
  const err: string[] = [];
  const main: MainIo = { env, argv: ['node', 'stopAlertMain.js', ...argv], stdout: (t) => out.push(t), stderr: (t) => err.push(t), makeSender };
  return { main, out, err };
}

describe('stop alert command', () => {
  it('refuses NODE_DEBUG before any send, including in test mode, without echoing env values', async () => {
    const makeSender = vi.fn();
    const r = io({ BOT_TOKEN: TOKEN, ALERT_TELEGRAM_ID: '1', NODE_DEBUG: 'fetch' }, ['--test'], makeSender);
    expect(await runMain(r.main)).toBe(DIAGNOSTICS_EXIT_CODE);
    expect(makeSender).not.toHaveBeenCalled();
    expect(r.err).toEqual([DIAGNOSTICS_MESSAGE]);
    expect(r.out).toEqual([]);
    expect(r.err.join('')).not.toContain(TOKEN);
    expect(r.err.join('')).not.toContain('fetch');
  });
  it('refuses --trace options in NODE_OPTIONS', async () => {
    const makeSender = vi.fn();
    const r = io({ BOT_TOKEN: TOKEN, ALERT_TELEGRAM_ID: '1', NODE_OPTIONS: '--trace-warnings' }, [], makeSender);
    expect(await runMain(r.main)).toBe(2);
    expect(makeSender).not.toHaveBeenCalled();
  });
  it('allows other NODE_OPTIONS', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const r = io({ BOT_TOKEN: TOKEN, ALERT_TELEGRAM_ID: '1', NODE_OPTIONS: '--max-old-space-size=256' }, ['--test'], () => send);
    expect(await runMain(r.main)).toBe(0);
    expect(send).toHaveBeenCalledWith('Rais stop alert test: delivery works.');
  });
  it('exits non-zero in test mode when the send fails, without printing the token', async () => {
    const r = io({ BOT_TOKEN: TOKEN, ALERT_TELEGRAM_ID: '1' }, ['--test'], () => () => Promise.reject(new Error('telegram answered 401')));
    expect(await runMain(r.main)).toBe(1);
    expect(r.err.join('')).toContain('telegram answered 401');
    expect(r.err.join('') + r.out.join('')).not.toContain(TOKEN);
  });
  it('exits non-zero when the state cannot be stored, and sends nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rb-main-'));
    try {
      writeFileSync(join(dir, 'blocker'), 'x');
      const send = vi.fn().mockResolvedValue(undefined);
      const r = io(
        {
          BOT_TOKEN: TOKEN,
          ALERT_TELEGRAM_ID: '1',
          PM2_BIN: '/nonexistent/pm2',
          HEARTBEAT_FILE: join(dir, 'none'),
          HEALTH_ALERT_STATE_FILE: join(dir, 'blocker', 'state'),
        },
        [],
        () => send,
      );
      expect(await runMain(r.main)).toBe(1);
      expect(send).not.toHaveBeenCalled();
      expect(r.err.join('')).toContain('state not stored');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
