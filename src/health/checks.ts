import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { HealthFile } from '../config';

/** One line of the health section. */
export interface HealthLine {
  /** Host name for a URL, last path segment for a file. */
  label: string;
  ok: boolean;
  /** "ok", "down (status or class)", "ok, X h old", "stale, X h old" or "missing". */
  detail: string;
}

/** Runs every health check. A check never throws: its failure is its line. */
export interface HealthChecker {
  run(now: Date): Promise<HealthLine[]>;
}

export interface HealthCheckerOptions {
  urls: readonly string[];
  files: readonly HealthFile[];
  /** Defaults to the global fetch; tests pass a stub. */
  fetch?: typeof fetch;
}

const HOUR_MS = 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export function createHealthChecker(options: HealthCheckerOptions): HealthChecker {
  const doFetch = options.fetch ?? fetch;
  return {
    async run(now: Date): Promise<HealthLine[]> {
      return Promise.all([
        ...options.urls.map((url) => checkUrl(url, doFetch)),
        ...options.files.map((file) => checkFile(file, now)),
      ]);
    },
  };
}

/** Healthy when the endpoint answers 200 to 299. */
async function checkUrl(url: string, doFetch: typeof fetch): Promise<HealthLine> {
  const label = hostLabel(url);
  try {
    const response = await doFetch(url, { method: 'GET', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (response.status >= 200 && response.status <= 299) return { label, ok: true, detail: 'ok' };
    return { label, ok: false, detail: `down (${response.status})` };
  } catch (error) {
    const name = error instanceof Error ? error.name : 'network';
    return { label, ok: false, detail: `down (${name})` };
  }
}

/** Healthy when younger than its maximum age; a missing path is reported as such. */
async function checkFile(file: HealthFile, now: Date): Promise<HealthLine> {
  const label = fileLabel(file.path);
  let newest: number;
  try {
    newest = await newestMtime(file.path);
  } catch {
    return { label, ok: false, detail: 'missing' };
  }
  const ageMs = Math.max(0, now.getTime() - newest);
  const ageHours = Math.floor(ageMs / HOUR_MS);
  const ok = ageMs < file.maxHours * HOUR_MS;
  return { label, ok, detail: `${ok ? 'ok' : 'stale'}, ${ageHours} h old` };
}

/** The mtime of a file, or of the newest direct entry of a directory. */
async function newestMtime(path: string): Promise<number> {
  const stat = await fs.stat(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest: number | null = null;
  for (const entry of await fs.readdir(path)) {
    try {
      const child = await fs.stat(join(path, entry));
      if (newest === null || child.mtimeMs > newest) newest = child.mtimeMs;
    } catch {
      // An entry that vanished between listing and stat is simply skipped.
    }
  }
  // An empty directory has no entry to measure, so its own mtime stands in.
  return newest ?? stat.mtimeMs;
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function fileLabel(path: string): string {
  return path.split('/').filter((part) => part.length > 0).at(-1) ?? path;
}
