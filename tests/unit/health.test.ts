import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHealthChecker } from '../../src/health/checks';

const NOW = new Date('2026-11-08T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

function stubFetch(answers: (Response | Error)[]): { impl: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const impl: typeof fetch = (input) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const next = answers.shift();
    if (!next) return Promise.reject(new Error('no answer'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { impl, urls };
}

const ok = (): Response => new Response('ok', { status: 200 });
const status = (code: number): Response => new Response('no', { status: code });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'raisbobo-health-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('URL checks', () => {
  it('reports a host as ok on a 2xx answer', async () => {
    const { impl, urls } = stubFetch([ok()]);
    const checker = createHealthChecker({ urls: ['https://verify.example/health'], files: [], fetch: impl });

    expect(await checker.run(NOW)).toEqual([{ label: 'verify.example', ok: true, detail: 'ok' }]);
    expect(urls).toEqual(['https://verify.example/health']);
  });

  it('reports the status of a refused answer and the class of a network failure', async () => {
    const timeout = new Error('timed out');
    timeout.name = 'TimeoutError';
    const { impl } = stubFetch([status(503), timeout]);
    const checker = createHealthChecker({ urls: ['https://db.example', 'https://slow.example'], files: [], fetch: impl });

    expect(await checker.run(NOW)).toEqual([
      { label: 'db.example', ok: false, detail: 'down (503)' },
      { label: 'slow.example', ok: false, detail: 'down (TimeoutError)' },
    ]);
  });
});

describe('file checks', () => {
  it('reports a fresh file as ok with its age', async () => {
    const path = join(dir, 'fresh.log');
    await writeFile(path, 'x');
    await utimes(path, new Date(NOW.getTime() - 5 * HOUR), new Date(NOW.getTime() - 5 * HOUR));
    const checker = createHealthChecker({ urls: [], files: [{ path, maxHours: 26 }] });

    expect(await checker.run(NOW)).toEqual([{ label: 'fresh.log', ok: true, detail: 'ok, 5 h old' }]);
  });

  it('reports an old file as stale with its age', async () => {
    const path = join(dir, 'old.log');
    await writeFile(path, 'x');
    await utimes(path, new Date(NOW.getTime() - 30 * HOUR), new Date(NOW.getTime() - 30 * HOUR));
    const checker = createHealthChecker({ urls: [], files: [{ path, maxHours: 26 }] });

    expect(await checker.run(NOW)).toEqual([{ label: 'old.log', ok: false, detail: 'stale, 30 h old' }]);
  });

  it('reports a missing path as missing', async () => {
    const checker = createHealthChecker({ urls: [], files: [{ path: join(dir, 'gone.log'), maxHours: 26 }] });

    expect(await checker.run(NOW)).toEqual([{ label: 'gone.log', ok: false, detail: 'missing' }]);
  });

  it('measures a directory by its newest direct entry', async () => {
    const backups = join(dir, 'backups');
    await mkdir(backups);
    const dump = join(backups, 'uzsu-postgres.sql');
    await writeFile(dump, 'x');
    await utimes(dump, new Date(NOW.getTime() - 3 * HOUR), new Date(NOW.getTime() - 3 * HOUR));
    const checker = createHealthChecker({ urls: [], files: [{ path: backups, maxHours: 26 }] });

    expect(await checker.run(NOW)).toEqual([{ label: 'backups', ok: true, detail: 'ok, 3 h old' }]);
  });
});
