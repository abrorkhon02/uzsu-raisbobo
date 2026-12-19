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
/** The longest repository path a tool accepts. */
export const MAX_PATH_CHARS = 300;
/** The most literal words a code search sends. */
export const MAX_SEARCH_WORDS = 8;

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

/** The only shape an owner or repository name may have; `.` and `..` are refused too. */
const REPO_PART = /^[A-Za-z0-9._-]+$/;

function validRepoPart(part: string): boolean {
  return REPO_PART.test(part) && part !== '.' && part !== '..';
}

/** The configured repositories and the one rule that turns a short name into one of them. */
export class CodeRepos {
  readonly list: readonly CodeRepo[];

  /** Owner and name come only from configuration; an entry of any other shape is a programming error. */
  constructor(repos: readonly string[]) {
    this.list = repos.map((full) => {
      const parts = full.split('/');
      const [owner = '', name = ''] = parts;
      if (parts.length !== 2 || !validRepoPart(owner) || !validRepoPart(name)) throw new Error('a code repository must be owner/name of letters, digits, dot, dash or underscore');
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

/**
 * The path when it is a normalized repository path, otherwise null: not empty, at most MAX_PATH_CHARS characters, no
 * leading `/`, no empty, `.` or `..` segment, no backslash, no `%` and no Unicode control character (`\p{Cc}`: C0, DEL
 * and C1). Every read, tree prefix, commit path, search hit and path GitHub returns for a read passes here before the
 * denylist, so URL normalization can never turn an allowed path into another one.
 */
export function validPath(path: string): string | null {
  if (path.length === 0 || path.length > MAX_PATH_CHARS) return null;
  if (/[\\%]|\p{Cc}/u.test(path)) return null;
  if (path.startsWith('/')) return null;
  for (const segment of path.split('/')) if (segment === '' || segment === '.' || segment === '..') return null;
  return path;
}

/**
 * Config-format files, never read whatever their content (I2): env files, YAML, JSON, ini, TOML, conf, cfg,
 * properties, keys and certificates, Terraform variables and npm settings. `CONFIG_READABLE` names the exceptions.
 */
const CONFIG_FILE = /^\.env|\.(?:ya?ml|json|ini|toml|conf|cfg|properties|pem|key|p12|pfx|crt|tfvars)$|\.npmrc$|^\.netrc$|^credentials|^secrets/;
/** The config-format files that stay readable: the package manifest, TypeScript configs and lockfiles. */
const CONFIG_READABLE = /^(?:package\.json|tsconfig[^/]*\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml)$/;

/** Whether a repository path is held back: config-format files (`CONFIG_FILE`), secrets, keys, credentials, databases and backups. */
export function isDeniedPath(repo: CodeRepo, path: string): boolean {
  const normal = path.replace(/^\/+/, '').toLowerCase();
  const segments = normal.split('/');
  const base = segments[segments.length - 1] ?? '';
  const folders = segments.slice(0, -1);
  if (CONFIG_FILE.test(base) && !CONFIG_READABLE.test(base)) return true;
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true;
  if (['.npmrc', '.netrc', '.pgpass', '.htpasswd', '.git-credentials'].includes(base)) return true;
  if (segments.includes('.kube') || base.startsWith('kubeconfig')) return true;
  if (folders.includes('.aws')) return true;
  if (/\.(ovpn|kdbx)$/.test(base)) return true;
  if (/\.(tfvars|keystore|jks|pfx)$/.test(base) || base.startsWith('service-account') || base.startsWith('serviceaccount')) return true;
  if (base.includes('secret') || base.includes('credential')) return true;
  if (/\.sqlite/.test(base) || base.endsWith('.db')) return true;
  if (folders.includes('backups')) return true;
  if (repo.name.toLowerCase() === RAIS_REPO && /^config\/[^/]+\.json$/.test(normal)) return true;
  return false;
}

/** Token shapes: named key prefixes, Telegram bot tokens, JSON web tokens. Not global, so `test` holds no state. */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bgithub_pat_[A-Za-z0-9_]+/,
  /\bghp_[A-Za-z0-9_]+/,
  /\bsk_live_[A-Za-z0-9_]+/,
  /\brk_live_[A-Za-z0-9_]+/,
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /\bxox[A-Za-z]?-?[A-Za-z0-9-]{8,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
];
/** The start of a PEM block. */
const PEM_MARKER = /-----BEGIN/;
/** A run of 40 or more base64 or hex characters. */
const LONG_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;
/** A URL that carries a password in its user info: scheme://user:PASSWORD@host. */
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:[^\s@/]+@/i;
/** A credential-like name, inside a longer identifier too (`DB_PWD`, `client_secret`, `privateKey`). */
const CREDENTIAL_NAME = String.raw`[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api_?key|auth|credential|private_?key|access_?key)[A-Za-z0-9_.-]*`;
const BACKTICK = '`';
/**
 * A credential-like name assigned a quoted string of 8 or more characters, anywhere in a line (code, JSON, YAML). A
 * value ends only at its own quote kind, so a double-quoted value may hold apostrophes and a single-quoted one double
 * quotes. Group 3 is a template string.
 */
const QUOTED_LITERAL = new RegExp(
  String.raw`${CREDENTIAL_NAME}["']?\s*[:=]\s*(?:"([^"\r\n]{8,})"|'([^'\r\n]{8,})'|${BACKTICK}([^${BACKTICK}\r\n]{8,})${BACKTICK})`,
  'gi',
);
/** A `KEY=value` or `key: value` line (env, YAML, ini) whose name is credential-like, with everything after the separator. */
const ENV_LINE = new RegExp(String.raw`^\s*(?:export\s+)?${CREDENTIAL_NAME}\s*[:=]\s*(.*)$`, 'i');
/** A trailing inline comment of an env, YAML or ini value: `#` or `;` at the start of the value or after whitespace. */
const INLINE_COMMENT = /(?:^|\s)[#;].*$/;
/** Whether a long base64 or hex run reads as a key: letters and digits, and mixed case when it holds a slash. */
function keyLikeRun(run: string): boolean {
  return /\d/.test(run) && /[A-Za-z]/.test(run) && (!run.includes('/') || (/[A-Z]/.test(run) && /[a-z]/.test(run)));
}

/** Whether the text holds a secret by its shape alone: a token shape, a key-like long run, a PEM marker or a URL password. */
export function hasSecretShape(text: string): boolean {
  if (PEM_MARKER.test(text) || URL_PASSWORD.test(text)) return true;
  if (TOKEN_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return (text.match(LONG_RUN) ?? []).some(keyLikeRun);
}

/**
 * Whether a value is code, not a literal: a reference (`$VAR`, `${...}`), a call, a list, an object, a type
 * argument, an operator (`==`, `=>`), a property access, or a value whose first word ends a code statement (`,`, `;`),
 * with or without a code comment after it.
 */
function codeValue(value: string): boolean {
  if (/^[$({[<=>]/.test(value) || value.includes('(')) return true;
  if (/[,;(){}]$/.test(value) || /^\S*[,;]\s/.test(value)) return true;
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value);
}

/**
 * Whether the value after the separator of a credential-named env, YAML or ini line is taken for a literal. A trailing
 * inline comment is cut first. A value wholly in one kind of quotes counts when it holds 8 or more characters (a
 * template string with an interpolation is built at run time and does not). Any other value is ambiguous and counts
 * when it is 8 or more characters and not code (`codeValue`), spaces included.
 */
function literalValue(raw: string): boolean {
  const value = raw.replace(INLINE_COMMENT, '').trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'" || quote === BACKTICK) && value.length > 1 && value.indexOf(quote, 1) === value.length - 1) {
    const inner = value.slice(1, -1);
    return inner.length >= 8 && !(quote === BACKTICK && inner.includes('${'));
  }
  return value.length >= 8 && !codeValue(value);
}

/** Whether a line assigns a literal value to a credential-like name; a name, a type, a call or a lookup alone does not count. */
function credentialLine(line: string): boolean {
  // A template string with an interpolation is built at run time, not a literal.
  for (const match of line.matchAll(QUOTED_LITERAL)) if (match[3] === undefined || !match[3].includes('${')) return true;
  const env = ENV_LINE.exec(line);
  return env !== null && literalValue(env[1]!);
}

/**
 * Whether a text shows any credential signal: a secret shape (`hasSecretShape`) or a line that assigns a literal value
 * to a credential-like name (`credentialLine`). Such text is never given to the sub-agent.
 */
export function hasCredentialSignal(text: string): boolean {
  return hasSecretShape(text) || text.split(/\r\n|\r|\n/).some(credentialLine);
}

/** Thrown when an ask has used its GitHub requests; the sub-agent then gets a fixed limit result. */
export class CodeBudgetSpent extends Error {
  override readonly name = 'CodeBudgetSpent';
}

/** The GitHub requests one ask may still make, shared by every tool call of that ask. */
export class RequestBudget {
  constructor(private left: number) {}

  /** Counts one request; false once none is left. */
  take(): boolean {
    if (this.left <= 0) return false;
    this.left -= 1;
    return true;
  }

  get spent(): boolean {
    return this.left <= 0;
  }
}

export interface CodeTreeResult {
  paths: string[];
  /** More paths matched than were returned. */
  truncated: boolean;
}

/** What the sub-agent is told in place of a file that shows a credential signal. */
export const SKIPPED_FILE = 'skipped: this file may hold credentials, so it was not read';
/** What the sub-agent is told in place of a commit message that shows a credential signal. */
export const SKIPPED_MESSAGE = 'skipped: this message may hold credentials';

/** A file left out whole because its text shows a credential signal. */
export interface CodeReadSkipped {
  skipped: typeof SKIPPED_FILE;
}

export interface CodeReadResult {
  text: string;
  /** First and last line returned, 1-based. */
  fromLine: number;
  toLine: number;
  totalLines: number;
  truncated: boolean;
}

/** A search hit is its path only: file text reaches the sub-agent through the screened read alone. */
export interface CodeSearchHit {
  path: string;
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

/**
 * What the sub-agent's tools need from GitHub. Every method refuses a path that is not normalized (`validPath`) or is
 * denied, and never returns text that shows a credential signal (`hasCredentialSignal`); file text comes only from
 * `read`, which judges the whole file, and `search` returns paths only. With a budget, each GitHub request takes one
 * from it, and a spent budget throws CodeBudgetSpent before the request.
 */
export interface CodeSource {
  tree(repo: CodeRepo, prefix?: string, budget?: RequestBudget): Promise<CodeTreeResult>;
  /** null when the path is invalid, denied or missing; SKIPPED_FILE when any of the file shows a credential signal. */
  read(repo: CodeRepo, path: string, fromLine?: number, toLine?: number, budget?: RequestBudget): Promise<CodeReadResult | CodeReadSkipped | null>;
  search(repo: CodeRepo, query: string, budget?: RequestBudget): Promise<CodeSearchResult>;
  recent(repo: CodeRepo, path?: string, budget?: RequestBudget): Promise<CodeCommit[]>;
}

/**
 * The literal words of a model's search text: a token holding `:`, a quote or a backtick, a token starting with `-`,
 * the operators AND, OR and NOT, and anything with a character other than letters, digits, `_`, `.`, `-` or `/` are
 * dropped, so no search qualifier or operator of the model reaches GitHub. At most MAX_SEARCH_WORDS words.
 */
export function searchWords(query: string): string[] {
  return query
    .split(/\s+/)
    .filter((word) => word.length > 0 && word.length <= 100)
    .filter((word) => !/[:"'`]/.test(word) && !word.startsWith('-') && !['and', 'or', 'not'].includes(word.toLowerCase()))
    .filter((word) => /^[\p{L}\p{N}_][\p{L}\p{N}_.\-/]*$/u.test(word))
    .slice(0, MAX_SEARCH_WORDS);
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

  async tree(repo: CodeRepo, prefix = '', budget?: RequestBudget): Promise<CodeTreeResult> {
    // A directory prefix may end in one `/`; the rest of it must be a normalized path.
    const folder = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    if (prefix !== '' && (validPath(folder) === null || isDeniedPath(repo, folder))) return { paths: [], truncated: false };
    const all = await this.allPaths(repo, budget);
    const matching = all.filter((path) => path.startsWith(prefix));
    return { paths: matching.slice(0, MAX_TREE_PATHS), truncated: matching.length > MAX_TREE_PATHS };
  }

  async read(repo: CodeRepo, path: string, fromLine = 1, toLine?: number, budget?: RequestBudget): Promise<CodeReadResult | CodeReadSkipped | null> {
    const valid = validPath(path);
    if (valid === null || isDeniedPath(repo, valid)) return null;
    let body: unknown;
    try {
      body = await this.get(`${repoPath(repo)}/contents/${encodePath(valid)}`, repo, undefined, budget);
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 403)) return null;
      throw error;
    }
    const file = asObject(body);
    if (!file || file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') return null;
    // A symlink the Contents endpoint followed comes back as its target: only the requested regular file is read.
    const returned = typeof file.path === 'string' ? validPath(file.path) : null;
    if (returned === null || returned !== valid || isDeniedPath(repo, returned)) return null;
    const text = Buffer.from(file.content, 'base64').toString('utf8');
    // The whole file is judged, not the page asked for: a file with any credential signal is never read.
    if (hasCredentialSignal(text)) return { skipped: SKIPPED_FILE };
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

  /**
   * Only the literal words of the query are sent; the repository qualifier is added here, and every hit must come from
   * that repository. A hit is its path only, never a fragment: a fragment could show a credential that the whole-file
   * screen of `read` would hold back.
   */
  async search(repo: CodeRepo, query: string, budget?: RequestBudget): Promise<CodeSearchResult> {
    const words = searchWords(query);
    if (words.length === 0) return { hits: [], fallback: false };
    const q = `${words.join(' ')} repo:${repo.full}`;
    try {
      const body = asObject(await this.get(`/search/code?q=${encodeURIComponent(q)}&per_page=${MAX_SEARCH_HITS}`, repo, undefined, budget));
      const items = Array.isArray(body?.items) ? body.items : [];
      const hits: CodeSearchHit[] = [];
      for (const item of items) {
        const entry = asObject(item);
        const fullName = asObject(entry?.repository)?.full_name;
        if (typeof fullName !== 'string' || fullName.toLowerCase() !== repo.full.toLowerCase()) continue;
        const path = typeof entry?.path === 'string' ? validPath(entry.path) : null;
        if (path === null || isDeniedPath(repo, path)) continue;
        hits.push({ path });
        if (hits.length >= MAX_SEARCH_HITS) break;
      }
      return { hits, fallback: false };
    } catch (error) {
      if (!(error instanceof GitHubError) || (error.status !== 403 && error.status !== 422)) throw error;
    }
    const lower = words.map((word) => word.toLowerCase());
    const all = await this.allPaths(repo, budget);
    const hits = all
      .filter((path) => lower.some((word) => path.toLowerCase().includes(word)))
      .slice(0, MAX_SEARCH_HITS)
      .map((path) => ({ path }));
    return { hits, fallback: true };
  }

  async recent(repo: CodeRepo, path?: string, budget?: RequestBudget): Promise<CodeCommit[]> {
    let filter = '';
    if (path !== undefined && path !== '') {
      const valid = validPath(path);
      if (valid === null || isDeniedPath(repo, valid)) return [];
      filter = `&path=${encodeURIComponent(valid)}`;
    }
    const body = await this.get(`${repoPath(repo)}/commits?per_page=${MAX_RECENT_COMMITS}${filter}`, repo, undefined, budget);
    if (!Array.isArray(body)) return [];
    return body.slice(0, MAX_RECENT_COMMITS).flatMap((entry): CodeCommit[] => {
      const item = asObject(entry);
      const commit = asObject(item?.commit);
      const message = typeof commit?.message === 'string' ? commit.message : null;
      const sha = typeof item?.sha === 'string' ? item.sha : null;
      if (message === null || sha === null) return [];
      const date = typeof asObject(commit?.author)?.date === 'string' ? (asObject(commit?.author)!.date as string).slice(0, 10) : '';
      const first = message.split('\n')[0] ?? '';
      return [{ sha: sha.slice(0, 7), date, message: hasCredentialSignal(first) ? SKIPPED_MESSAGE : first.slice(0, 200) }];
    });
  }

  /** Every allowed file path of the default branch, cached for a few minutes. */
  private async allPaths(repo: CodeRepo, budget?: RequestBudget): Promise<string[]> {
    const now = (this.options.now ?? Date.now)();
    const cached = this.trees.get(repo.full);
    if (cached && cached.until > now) return cached.paths;
    const info = asObject(await this.get(repoPath(repo), repo, undefined, budget));
    const branch = typeof info?.default_branch === 'string' ? info.default_branch : null;
    if (branch === null) throw new GitHubError('GitHub sent no default branch', 200);
    const tree = asObject(await this.get(`${repoPath(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`, repo, undefined, budget));
    const entries = Array.isArray(tree?.tree) ? tree.tree : [];
    const paths = entries.flatMap((entry): string[] => {
      const item = asObject(entry);
      const path = item?.type === 'blob' && typeof item.path === 'string' ? validPath(item.path) : null;
      return path !== null && !isDeniedPath(repo, path) ? [path] : [];
    });
    this.trees.set(repo.full, { paths, until: now + TREE_TTL_MS });
    return paths;
  }

  private async get(path: string, repo: CodeRepo, accept = 'application/vnd.github+json', budget?: RequestBudget): Promise<unknown> {
    const token = this.options.tokens[repo.owner.toLowerCase()];
    if (token === undefined) throw new GitHubError('no token for this owner', 0);
    if (budget !== undefined && !budget.take()) throw new CodeBudgetSpent('the GitHub requests of this ask are used up');
    const doFetch = this.options.fetch ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${GITHUB_API}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        // A redirect would be a second request under one budget debit: it is an error, never followed.
        redirect: 'manual',
      });
    } catch {
      throw new GitHubError('GitHub could not be reached', 0);
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) throw new GitHubError(`GitHub answered with a redirect (HTTP ${response.status})`, response.status);
    if (!response.ok) throw new GitHubError(`GitHub answered HTTP ${response.status}`, response.status);
    try {
      return await response.json();
    } catch {
      throw new GitHubError('GitHub sent no JSON', response.status);
    }
  }
}

function repoPath(repo: CodeRepo): string {
  return `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
}

/** A path already checked by `validPath`, each segment encoded on its own. */
function encodePath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
