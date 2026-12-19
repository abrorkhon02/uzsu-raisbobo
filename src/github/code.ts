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

/** Whether a repository path is held back: secrets, keys, credentials, databases, backups, and the bot's own config files. */
export function isDeniedPath(repo: CodeRepo, path: string): boolean {
  const normal = path.replace(/^\/+/, '').toLowerCase();
  const segments = normal.split('/');
  const base = segments[segments.length - 1] ?? '';
  const folders = segments.slice(0, -1);
  if (base.startsWith('.env')) return true;
  if (/\.(pem|key|p12)$/.test(base)) return true;
  if (base.startsWith('id_rsa') || base.startsWith('id_ed25519')) return true;
  if (['.npmrc', '.netrc', '.pgpass', '.htpasswd', '.git-credentials'].includes(base)) return true;
  if (segments.includes('.kube') || base.startsWith('kubeconfig')) return true;
  if (folders.includes('.aws')) return true;
  if (base === 'config.json' && folders.at(-1) === '.docker') return true;
  if (/\.(ovpn|kdbx)$/.test(base)) return true;
  if (/\.(tfvars|keystore|jks|pfx)$/.test(base) || base.startsWith('service-account') || base.startsWith('serviceaccount')) return true;
  if (base.includes('secret') || base.includes('credential')) return true;
  if (/\.sqlite/.test(base) || base.endsWith('.db')) return true;
  if (folders.includes('backups')) return true;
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
  // Telegram bot tokens and JSON web tokens.
  /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
];
/** A run of 40 or more base64 or hex characters that holds a digit. */
const LONG_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g;
/** The password of the user info in a URL: scheme://user:PASSWORD@host. */
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:)([^\s@/]+)@/gi;
/**
 * A value assigned to a name holding password, passwd, pwd, secret, token or api_key, the name quoted, escaped-quoted
 * or bare: an escaped-quoted value (`\\"...\\"` in serialized JSON), a double- or single-quoted value with its escapes,
 * a template literal (over several lines too), a bare single token holding a backslash, or a bare value up to the next
 * space, separator or backslash. The backslash token ends at a space, a separator, or an escaped record boundary
 * (a run of `\\n` and `\\r`) only when the text right after the boundary opens a new assignment (an identifier, an
 * optional quote, then `=` or `:`), so that assignment in serialized text is matched, and screened, on its own. Any
 * other `\\n` or `\\r`, and an escaped backslash `\\\\`, is part of the token and masked with it. The escaped-quoted
 * branch comes first, so only a value that does not open with an escaped quote is bare.
 */
const SECRET_ASSIGNMENT =
  /\b(\w*(?:password|passwd|pwd|secret|token|api_key|apikey)\w*(?:\\?["'])?\s*[:=]\s*)(?:(\\["'])((?:(?!\2).)*?)\2|"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|`((?:\\[\s\S]|[^`\\])*)`|((?:[^\s"'`,;)}\]\\]|\\\\|\\(?!\\|[nr](?:\\[nr])*[A-Za-z_$][\w$]*(?:\\?["'])?\s*[:=]))*(?:\\\\|\\(?!\\|[nr](?:\\[nr])*[A-Za-z_$][\w$]*(?:\\?["'])?\s*[:=]))(?:[^\s"'`,;)}\]\\]|\\\\|\\(?!\\|[nr](?:\\[nr])*[A-Za-z_$][\w$]*(?:\\?["'])?\s*[:=]))*)|([^\s"'`,;)}\]\\]+))/gi;
/** Values after such a name that are type names or literals in code, not secrets. */
const NOT_A_SECRET = new Set(['string', 'number', 'boolean', 'null', 'undefined', 'true', 'false', 'any', 'unknown', 'never', 'optional', 'await', 'new', 'this', 'typeof']);
/** The shortest unquoted value that is masked; shorter ones are type names and keywords in code. */
const MIN_BARE_SECRET = 8;
/**
 * A whole bare value that is a pointer to a value in code, not the value: an identifier followed by a member path
 * (`process.env.X`), a type (`Readonly<...>`), or the opening of a call or index (`load(`, `map[key`). Matched against
 * the complete value only, so a value that merely starts like a reference is screened as a secret.
 */
const CODE_REFERENCE = /^[A-Za-z_$][\w$]*(?=[<(.[])(?:\.[A-Za-z_$][\w$]*)*(?:<[\w$.<>| ]*|\([\w$.]*|\[[\w$.]*)?$/;

/** The text with every token-like string, URL password and assigned secret value replaced by [masked]. */
export function maskSecrets(text: string): string {
  let out = text;
  for (const pattern of MASK_PATTERNS) out = out.replace(pattern, MASK);
  out = out.replace(URL_PASSWORD, (_match, head: string) => `${head}${MASK}@`);
  out = out.replace(
    SECRET_ASSIGNMENT,
    (match, head: string, escapedQuote?: string, escaped?: string, doubleQuoted?: string, singleQuoted?: string, template?: string, backslashed?: string, plainBare?: string) => {
      if (escapedQuote !== undefined) return escaped === undefined || escaped.length === 0 ? match : `${head}${escapedQuote}${MASK}${escapedQuote}`;
      if (doubleQuoted !== undefined) return doubleQuoted.length === 0 ? match : `${head}"${MASK}"`;
      if (singleQuoted !== undefined) return singleQuoted.length === 0 ? match : `${head}'${MASK}'`;
      if (template !== undefined) return template.length === 0 ? match : `${head}\`${MASK}\``;
      const bare = backslashed ?? plainBare;
      if (bare === undefined || bare.length < MIN_BARE_SECRET || bare.startsWith('[') || NOT_A_SECRET.has(bare.toLowerCase().replace(/[?!]$/, '')) || CODE_REFERENCE.test(bare)) return match;
      return `${head}${MASK}`;
    },
  );
  return out.replace(LONG_RUN, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) && (!run.includes('/') || (/[A-Z]/.test(run) && /[a-z]/.test(run))) ? MASK : run));
}

/**
 * Whether a search fragment can be screened on its own. GitHub cuts a fragment out of its file, so a value may stand
 * without the name it is assigned to (`password:` on a line outside the fragment, then `"value"`): the mask cannot
 * judge it. A fragment with a line that starts with a quoted value that is not itself a quoted key, or that is one
 * bare token of MIN_BARE_SECRET or more characters, holds no assignment context, and the hit is sent as its path only.
 */
export function screenableFragment(fragment: string): boolean {
  for (const raw of fragment.split('\n')) {
    const line = raw.trim();
    if (/^["'`]/.test(line) && !/^(["'`])[^"'`\n]*\1\s*:/.test(line)) return false;
    if (/^[^\s=:(){}[\]<>]+,?;?$/.test(line) && line.replace(/[,;]$/, '').length >= MIN_BARE_SECRET) return false;
  }
  return true;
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

/**
 * What the sub-agent's tools need from GitHub. Every method refuses a path that is not normalized (`validPath`) or is
 * denied, and masks file text. With a budget, each GitHub request takes one from it, and a spent budget throws
 * CodeBudgetSpent before the request.
 */
export interface CodeSource {
  tree(repo: CodeRepo, prefix?: string, budget?: RequestBudget): Promise<CodeTreeResult>;
  /** null when the path is invalid, denied or missing. */
  read(repo: CodeRepo, path: string, fromLine?: number, toLine?: number, budget?: RequestBudget): Promise<CodeReadResult | null>;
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

  async read(repo: CodeRepo, path: string, fromLine = 1, toLine?: number, budget?: RequestBudget): Promise<CodeReadResult | null> {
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

  /** Only the literal words of the query are sent; the repository qualifier is added here, and every hit must come from that repository. */
  async search(repo: CodeRepo, query: string, budget?: RequestBudget): Promise<CodeSearchResult> {
    const words = searchWords(query);
    if (words.length === 0) return { hits: [], fallback: false };
    const q = `${words.join(' ')} repo:${repo.full}`;
    try {
      const body = asObject(
        await this.get(`/search/code?q=${encodeURIComponent(q)}&per_page=${MAX_SEARCH_HITS}`, repo, 'application/vnd.github.text-match+json', budget),
      );
      const items = Array.isArray(body?.items) ? body.items : [];
      const hits: CodeSearchHit[] = [];
      for (const item of items) {
        const entry = asObject(item);
        const fullName = asObject(entry?.repository)?.full_name;
        if (typeof fullName !== 'string' || fullName.toLowerCase() !== repo.full.toLowerCase()) continue;
        const path = typeof entry?.path === 'string' ? validPath(entry.path) : null;
        if (path === null || isDeniedPath(repo, path)) continue;
        const matches = Array.isArray(entry?.text_matches) ? entry.text_matches : [];
        const fragment = asObject(matches[0])?.fragment;
        hits.push({ path, fragment: typeof fragment === 'string' && screenableFragment(fragment) ? maskSecrets(fragment).slice(0, 400) : '' });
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
      .map((path) => ({ path, fragment: '' }));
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
      return [{ sha: sha.slice(0, 7), date, message: maskSecrets(message.split('\n')[0] ?? '').slice(0, 200) }];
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
