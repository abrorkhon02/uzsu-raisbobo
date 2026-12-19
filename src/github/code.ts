import { GitHubError } from './types';
import { GITHUB_API } from './http';

// Read-only access to the configured code repositories for the code questions.
// The token of each repo owner travels only in the Authorization header: never
// logged, never in an error. Every failure names an HTTP status, nothing else.

const REQUEST_TIMEOUT_MS = 10_000;
const TREE_TTL_MS = 5 * 60 * 1000;

export const MAX_TREE_PATHS = 300;
export const MAX_READ_LINES = 400;
export const MAX_READ_BYTES = 40 * 1024;
export const MAX_SEARCH_HITS = 20;
export const MAX_RECENT_COMMITS = 15;

/** The answer for a path the guards keep back; the model cannot tell it from a missing file. */
export const NOT_AVAILABLE = 'not available';

/** One configured repository. */
export interface CodeRepo {
  owner: string;
  name: string;
  /** owner/name. */
  full: string;
  /** The short name the model and people use. */
  short: string;
}

/** The short name `rais` stands for the bot's own repository. */
const ALIASES: Readonly<Record<string, string>> = { rais: 'uzsu-raisbobo' };
/** The bot's own repository, where config/*.json is held back. */
const RAIS_REPO = 'uzsu-raisbobo';

/** The configured repositories and the one rule that turns a short name into one of them. */
export class CodeRepos {
  readonly list: readonly CodeRepo[];

  constructor(repos: readonly string[]) {
    this.list = repos.map((full) => {
      const [owner = '', name = ''] = full.split('/');
      return { owner, name, full, short: name };
    });
  }

  /** The repository a name stands for (short name, alias or owner/name), or null when none is configured. Case-insensitive. */
  resolve(wanted: string | undefined): CodeRepo | null {
    const text = wanted?.trim().toLowerCase() ?? '';
    if (text === '') return null;
    const target = ALIASES[text] ?? text;
    return this.list.find((repo) => repo.short.toLowerCase() === target || repo.full.toLowerCase() === target) ?? null;
  }

  /** The short names, for the tool descriptions and prompts. */
  get shortNames(): string[] {
    return this.list.map((repo) => repo.short);
  }
}

/** Whether a repository path is held back: secrets, keys, credentials, databases, backups, and the bot's own config files. */
export function isDeniedPath(repo: CodeRepo, path: string): boolean {
  const normal = path.replace(/^\/+/, '').toLowerCase();
  const segments = normal.split('/');
  const base = segments[segments.length - 1] ?? '';
  if (base.startsWith('.env')) return true;
  if (/\.(pem|key|p12)$/.test(base)) return true;
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true;
  if (['.npmrc', '.netrc', '.pgpass', '.htpasswd'].includes(base)) return true;
  if (/\.(tfvars|keystore|jks|pfx)$/.test(base) || base.startsWith('service-account') || base.startsWith('serviceaccount')) return true;
  if (base.includes('secret') || base.includes('credential')) return true;
  if (/\.sqlite/.test(base) || base.endsWith('.db')) return true;
  if (segments.slice(0, -1).includes('backups')) return true;
  if (repo.name.toLowerCase() === RAIS_REPO && /^config\/[^/]+\.json$/.test(normal)) return true;
  return false;
}

const MASK = '[masked]';

/** Token shapes replaced in every file text before any model sees it. */
const MASK_PATTERNS: readonly RegExp[] = [
  /-----BEGIN[\s\S]*?(?:-----END[^\n]*|$)/g,
  /\bgithub_pat_[A-Za-z0-9_]+/g,
  /\bghp_[A-Za-z0-9_]+/g,
  /\bsk_live_[A-Za-z0-9_]+/g,
  /\brk_live_[A-Za-z0-9_]+/g,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bxox[A-Za-z]?-?[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
/** A run of 40 or more base64 or hex characters that holds a digit. */
const LONG_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;

/** The text with every token-like string replaced by [masked]. */
export function maskSecrets(text: string): string {
  let out = text;
  for (const pattern of MASK_PATTERNS) out = out.replace(pattern, MASK);
  return out.replace(LONG_RUN, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) && (!run.includes('/') || (/[A-Z]/.test(run) && /[a-z]/.test(run))) ? MASK : run));
}

export interface CodeTreeResult {
  paths: string[];
  /** More paths matched than were returned. */
  truncated: boolean;
}

export interface CodeReadResult {
  text: string;
  /** First and last line returned, 1-based. */
  fromLine: number;
  toLine: number;
  totalLines: number;
  truncated: boolean;
}

export interface CodeSearchHit {
  path: string;
  fragment: string;
}

export interface CodeSearchResult {
  hits: CodeSearchHit[];
  /** The API refused the search and the hits are path-name matches. */
  fallback: boolean;
}

export interface CodeCommit {
  sha: string;
  date: string;
  message: string;
}

/** What the sub-agent's tools need from GitHub. Every method refuses a denied path and masks file text. */
export interface CodeSource {
  tree(repo: CodeRepo, prefix?: string): Promise<CodeTreeResult>;
  /** null when the path is denied or missing. */
  read(repo: CodeRepo, path: string, fromLine?: number, toLine?: number): Promise<CodeReadResult | null>;
  search(repo: CodeRepo, query: string): Promise<CodeSearchResult>;
  recent(repo: CodeRepo, path?: string): Promise<CodeCommit[]>;
}

export interface HttpCodeSourceOptions {
  /** Fine-grained token per lowercase owner login. */
  tokens: Readonly<Record<string, string>>;
  /** Defaults to the global fetch; tests pass a stub. */
  fetch?: typeof fetch;
  /** Defaults to Date.now. */
  now?: () => number;
}

interface CachedTree {
  paths: string[];
  until: number;
}

export class HttpCodeSource implements CodeSource {
  private readonly trees = new Map<string, CachedTree>();

  constructor(private readonly options: HttpCodeSourceOptions) {}

  async tree(repo: CodeRepo, prefix = ''): Promise<CodeTreeResult> {
    const all = await this.allPaths(repo);
    const wanted = prefix.replace(/^\/+/, '');
    const matching = all.filter((path) => path.startsWith(wanted));
    return { paths: matching.slice(0, MAX_TREE_PATHS), truncated: matching.length > MAX_TREE_PATHS };
  }

  async read(repo: CodeRepo, path: string, fromLine = 1, toLine?: number): Promise<CodeReadResult | null> {
    if (isDeniedPath(repo, path)) return null;
    let body: unknown;
    try {
      body = await this.get(`${repoPath(repo)}/contents/${encodePath(path)}`);
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 403)) return null;
      throw error;
    }
    const file = asObject(body);
    if (!file || file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') return null;
    const text = maskSecrets(Buffer.from(file.content, 'base64').toString('utf8'));
    const lines = text.split('\n');
    const start = Math.max(1, Math.floor(fromLine));
    const end = Math.min(lines.length, Math.max(start, Math.floor(toLine ?? start + MAX_READ_LINES - 1)), start + MAX_READ_LINES - 1);
    let slice = lines.slice(start - 1, end).join('\n');
    let truncated = end < lines.length;
    let lastLine = end;
    if (Buffer.byteLength(slice) > MAX_READ_BYTES) {
      slice = Buffer.from(slice).subarray(0, MAX_READ_BYTES).toString('utf8');
      lastLine = start + slice.split('\n').length - 1;
      truncated = true;
    }
    return { text: slice, fromLine: start, toLine: lastLine, totalLines: lines.length, truncated };
  }

  async search(repo: CodeRepo, query: string): Promise<CodeSearchResult> {
    const q = `${query.trim()} repo:${repo.full}`;
    try {
      const body = asObject(
        await this.get(`/search/code?q=${encodeURIComponent(q)}&per_page=${MAX_SEARCH_HITS}`, repo, 'application/vnd.github.text-match+json'),
      );
      const items = Array.isArray(body?.items) ? body.items : [];
      const hits: CodeSearchHit[] = [];
      for (const item of items) {
        const entry = asObject(item);
        const path = typeof entry?.path === 'string' ? entry.path : null;
        if (path === null || isDeniedPath(repo, path)) continue;
        const matches = Array.isArray(entry?.text_matches) ? entry.text_matches : [];
        const fragment = asObject(matches[0])?.fragment;
        hits.push({ path, fragment: typeof fragment === 'string' ? maskSecrets(fragment).slice(0, 400) : '' });
        if (hits.length >= MAX_SEARCH_HITS) break;
      }
      return { hits, fallback: false };
    } catch (error) {
      if (!(error instanceof GitHubError) || (error.status !== 403 && error.status !== 422)) throw error;
    }
    const words = query.toLowerCase().split(/\s+/).filter((word) => word.length > 0);
    const all = await this.allPaths(repo);
    const hits = all
      .filter((path) => words.some((word) => path.toLowerCase().includes(word)))
      .slice(0, MAX_SEARCH_HITS)
      .map((path) => ({ path, fragment: '' }));
    return { hits, fallback: true };
  }

  async recent(repo: CodeRepo, path?: string): Promise<CodeCommit[]> {
    const filter = path === undefined || path === '' ? '' : `&path=${encodeURIComponent(path.replace(/^\/+/, ''))}`;
    if (path !== undefined && path !== '' && isDeniedPath(repo, path)) return [];
    const body = await this.get(`${repoPath(repo)}/commits?per_page=${MAX_RECENT_COMMITS}${filter}`, repo);
    if (!Array.isArray(body)) return [];
    return body.slice(0, MAX_RECENT_COMMITS).flatMap((entry): CodeCommit[] => {
      const item = asObject(entry);
      const commit = asObject(item?.commit);
      const message = typeof commit?.message === 'string' ? commit.message : null;
      const sha = typeof item?.sha === 'string' ? item.sha : null;
      if (message === null || sha === null) return [];
      const date = typeof asObject(commit?.author)?.date === 'string' ? (asObject(commit?.author)!.date as string).slice(0, 10) : '';
      return [{ sha: sha.slice(0, 7), date, message: maskSecrets(message.split('\n')[0] ?? '').slice(0, 200) }];
    });
  }

  /** Every allowed file path of the default branch, cached for a few minutes. */
  private async allPaths(repo: CodeRepo): Promise<string[]> {
    const now = (this.options.now ?? Date.now)();
    const cached = this.trees.get(repo.full);
    if (cached && cached.until > now) return cached.paths;
    const info = asObject(await this.get(repoPath(repo), repo));
    const branch = typeof info?.default_branch === 'string' ? info.default_branch : null;
    if (branch === null) throw new GitHubError('GitHub sent no default branch', 200);
    const tree = asObject(await this.get(`${repoPath(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`, repo));
    const entries = Array.isArray(tree?.tree) ? tree.tree : [];
    const paths = entries.flatMap((entry): string[] => {
      const item = asObject(entry);
      return item?.type === 'blob' && typeof item.path === 'string' && !isDeniedPath(repo, item.path) ? [item.path] : [];
    });
    this.trees.set(repo.full, { paths, until: now + TREE_TTL_MS });
    return paths;
  }

  private async get(path: string, repo?: CodeRepo, accept = 'application/vnd.github+json'): Promise<unknown> {
    const owner = (repo ?? ownerOf(path)).owner.toLowerCase();
    const token = this.options.tokens[owner];
    if (token === undefined) throw new GitHubError('no token for this owner', 0);
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${GITHUB_API}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new GitHubError('GitHub could not be reached', 0);
    }
    if (!response.ok) throw new GitHubError(`GitHub answered HTTP ${response.status}`, response.status);
    try {
      return await response.json();
    } catch {
      throw new GitHubError('GitHub sent no JSON', response.status);
    }
  }
}

/** The owner of a `/repos/<owner>/<name>/...` path. */
function ownerOf(path: string): { owner: string } {
  const match = /^\/repos\/([^/]+)\//.exec(path);
  return { owner: match?.[1] ? decodeURIComponent(match[1]) : '' };
}

function repoPath(repo: CodeRepo): string {
  return `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
}

function encodePath(path: string): string {
  return path
    .replace(/^\/+/, '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
