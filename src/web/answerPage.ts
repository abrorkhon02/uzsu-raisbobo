// The files of the answer page, read from the site directory on first use and cached: the shell with its
// asset URLs versioned by a content hash, the stylesheet, the page script and the avatar.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The repository's site/ directory, two levels above src/web or dist/web. */
const DEFAULT_SITE_DIR = path.resolve(__dirname, '../../site');
const ASSET_DIR = 'answer-page';

/** One served asset: its type and text. */
export interface PageAsset {
  type: string;
  body: string;
}

export interface AnswerPageFiles {
  shell: string;
  assets: ReadonlyMap<string, PageAsset>;
}

const ASSET_TYPES: ReadonlyArray<readonly [string, string]> = [
  ['page.css', 'text/css; charset=utf-8'],
  ['page.js', 'text/javascript; charset=utf-8'],
  ['markdown.js', 'text/javascript; charset=utf-8'],
  ['rais.svg', 'image/svg+xml'],
];

const cache = new Map<string, AnswerPageFiles>();

function version(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 12);
}

function build(siteDir: string): AnswerPageFiles {
  const read = (file: string): string => readFileSync(path.join(siteDir, ASSET_DIR, file), 'utf8');
  const assets = new Map<string, PageAsset>(ASSET_TYPES.map(([file, type]) => [file, { type, body: read(file) }]));
  const values: Record<string, string> = {
    CSS_V: version(assets.get('page.css')!.body),
    JS_V: version(assets.get('page.js')!.body),
  };
  const shell = read('page.html').replace(/\{\{([A-Z_]+)\}\}/g, (_whole, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`site: unknown placeholder {{${key}}} in the answer page`);
    return value;
  });
  return { shell, assets };
}

/** The answer page files of a site directory, cached per directory. */
export function answerPageFiles(siteDir: string = DEFAULT_SITE_DIR): AnswerPageFiles {
  let files = cache.get(siteDir);
  if (files === undefined) {
    files = build(siteDir);
    cache.set(siteDir, files);
  }
  return files;
}
