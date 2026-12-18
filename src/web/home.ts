// The built home page: written by `npm run build` into dist/site, read once when the web server starts.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { HomePage } from './siteBuild';

export const HTML_FILE = 'index.html';
export const HASHES_FILE = 'script-hashes.json';

/** dist/site next to dist/web, where the built page lives. */
export const BUILT_SITE_DIR = path.resolve(__dirname, '../site');

/** The home page is missing or unreadable; the message names the path. */
export class HomePageError extends Error {
  constructor(
    readonly file: string,
    cause: unknown,
  ) {
    super(`home page not found or unreadable at ${file}: run "npm run build"`, { cause });
    this.name = 'HomePageError';
  }
}

function readBuilt(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw new HomePageError(file, error);
  }
}

/** Reads the built page and its script hashes; a missing or broken file throws a HomePageError naming it. */
export function loadHomePage(dir: string = BUILT_SITE_DIR): HomePage {
  const html = readBuilt(path.join(dir, HTML_FILE));
  const hashesFile = path.join(dir, HASHES_FILE);
  let hashes: unknown;
  try {
    hashes = JSON.parse(readBuilt(hashesFile));
  } catch (error) {
    throw error instanceof HomePageError ? error : new HomePageError(hashesFile, error);
  }
  if (!Array.isArray(hashes) || hashes.length === 0 || !hashes.every((hash) => typeof hash === 'string' && /^'sha256-[A-Za-z0-9+/=]+'$/.test(hash))) {
    throw new HomePageError(hashesFile, new Error('not a list of sha256 hashes'));
  }
  return { html, scriptHashes: hashes as string[] };
}

/**
 * The CSP of the home page: its own inline scripts by hash and nothing else,
 * fonts and the favicon from data: URIs, no network, no framing.
 */
export function homeCsp(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${scriptHashes.join(' ')}`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}
