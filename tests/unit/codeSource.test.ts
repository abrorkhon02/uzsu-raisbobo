import { describe, expect, it, vi } from 'vitest';
import { CodeAgent, MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import { ConfigError, parseEnv } from '../../src/config';
import { CodeRepos, hasCredentialSignal, HttpCodeSource, isDeniedPath, SKIPPED_FILE, SKIPPED_MESSAGE, validPath, type CodeReadResult, type CodeRepo } from '../../src/github/code';
import { createLogger } from '../../src/logger';

const REPOS = new CodeRepos(['example-org/verifier-app', 'example-owner/botrepo-x', 'example-owner/uzsu-raisbobo']);
const VERIFIER = REPOS.resolve('verifier-app') as CodeRepo;
const RAIS = REPOS.resolve('rais') as CodeRepo;

const IN_REPO = { full_name: 'example-org/verifier-app' };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const file = (text: string, path: string): Response => json({ type: 'file', path, encoding: 'base64', content: Buffer.from(text).toString('base64') });
/** The repository path a Contents request asked for. */
const askedPath = (url: string): string => url.split('/contents/')[1]!.split('/').map(decodeURIComponent).join('/');

describe('CodeRepos', () => {
  it('resolves a short name, the rais alias and owner/name, and refuses anything else', () => {
    expect(REPOS.resolve('verifier-app')?.full).toBe('example-org/verifier-app');
    expect(REPOS.resolve('Rais')?.full).toBe('example-owner/uzsu-raisbobo');
    expect(REPOS.resolve('example-owner/botrepo-x')?.short).toBe('botrepo-x');
    expect(REPOS.resolve('uzsu-infra')).toBeNull();
    expect(REPOS.resolve('')).toBeNull();
    expect(REPOS.resolve(undefined)).toBeNull();
  });
});

describe('isDeniedPath', () => {
  it('holds back secrets, keys, databases, backups and the bot config files', () => {
    for (const path of ['.env', 'apps/api/.env.production', 'certs/site.pem', 'deploy/server.key', 'a/b.p12', 'ssh/id_rsa', 'ssh/id_rsa.pub', 'lib/clientSecret.ts', 'lib/Credentials.json', 'data/app.sqlite', 'data/app.sqlite3', 'data/app.db', 'ops/backups/dump.sql', '.npmrc', 'home/.netrc', 'infra/prod.tfvars', 'keys/release.keystore', 'gcp/service-account.json']) {
      expect(isDeniedPath(VERIFIER, path), path).toBe(true);
    }
  });

  it('holds back config/*.json in every repository and lets other files in config/ through', () => {
    expect(isDeniedPath(RAIS, 'config/access.json')).toBe(true);
    expect(isDeniedPath(RAIS, 'config/knowledge.md')).toBe(false);
    expect(isDeniedPath(VERIFIER, 'config/app.json')).toBe(true);
  });

  it('lets ordinary code through', () => {
    expect(isDeniedPath(VERIFIER, 'src/pass/scan.ts')).toBe(false);
  });
});

describe('isDeniedPath, credential files (I7)', () => {
  it('holds back kube, docker, git, aws, vpn and keepass credential files', () => {
    for (const path of ['.kube/config', 'ops/.kube/dev.yaml', 'ops/kubeconfig', 'ops/kubeconfig-prod.yaml', '.docker/config.json', 'home/.docker/config.json', '.git-credentials', 'home/.git-credentials', '.aws/config', 'home/.aws/profile', 'vpn/office.ovpn', 'vault/team.kdbx', 'ops/credentials']) {
      expect(isDeniedPath(VERIFIER, path), path).toBe(true);
    }
  });

  it('lets look-alike ordinary paths through', () => {
    for (const path of ['src/kube/pods.ts', 'src/docker/config.json.md', 'src/aws-notes.md', 'docs/vpn.md']) {
      expect(isDeniedPath(VERIFIER, path), path).toBe(false);
    }
  });
});

describe('isDeniedPath, config-format files (I2)', () => {
  const CONFIG_KINDS = [
    '.env',
    'apps/api/.env.local',
    'deploy/app.yml',
    'deploy/app.yaml',
    'src/settings.json',
    'setup.ini',
    'pyproject.toml',
    'nginx/site.conf',
    'setup.cfg',
    'src/main/resources/application.properties',
    'certs/site.pem',
    'deploy/server.key',
    'certs/client.p12',
    'certs/client.pfx',
    'certs/ca.crt',
    'infra/prod.tfvars',
    'web/.npmrc',
    'home/.netrc',
    'ops/credentials.txt',
    'ops/secrets.md',
    'Deploy/App.YML',
  ];

  it('holds back every listed config kind, by extension or name', () => {
    for (const path of CONFIG_KINDS) expect(isDeniedPath(VERIFIER, path), path).toBe(true);
  });

  it('keeps the package manifest, TypeScript configs and lockfiles readable', () => {
    for (const path of ['package.json', 'web/package.json', 'tsconfig.json', 'web/tsconfig.app.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml']) {
      expect(isDeniedPath(VERIFIER, path), path).toBe(false);
    }
  });

  it('reads no config file at all, whatever its content, and reads package.json', async () => {
    const harmless = 'name: scan\nport: 5432';
    const stub = vi.fn((url: string) => Promise.resolve(file(harmless, askedPath(url))));
    const source = new HttpCodeSource({ tokens: { 'example-org': 'test-token-for-org-00000000' }, fetch: stub as unknown as typeof fetch });
    for (const path of CONFIG_KINDS) expect(await source.read(VERIFIER, path), path).toBeNull();
    expect(stub).not.toHaveBeenCalled();
    const read = await source.read(VERIFIER, 'package.json');
    expect(stub).toHaveBeenCalledTimes(1);
    expect(read).toMatchObject({ text: harmless });
  });
});

describe('hasCredentialSignal (P3)', () => {
  it('finds every token shape, built from parts', () => {
    const fake = [
      ['ghp_', 'FAKEFAKEFAKEFAKEFAKE0123456789'].join(''),
      ['github_pat_', 'FAKEFAKEFAKE0123456789'].join(''),
      ['sk-', 'FAKEFAKEFAKEFAKE'].join(''),
      ['sk_live_', 'FAKEFAKE0123'].join(''),
      ['rk_live_', 'FAKEFAKE0123'].join(''),
      ['xoxb-', 'FAKEFAKE-0123456789'].join(''),
      ['AKIA', 'FAKEFAKEFAKEFAKE'].join(''),
      ['123456789', 'AAFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12'].join(':'),
      ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiJmYWtlIn0', 'FAKESIGNATUREFAKE'].join('.'),
      'aGVsbG8gd29ybGQgdGhpcyBpcyBhIGZha2UgYmFzZTY0IHJ1biAxMjM0',
    ];
    for (const secret of fake) expect(hasCredentialSignal(`const value = ${secret};`), secret).toBe(true);
  });

  it('finds a PEM block and a URL password', () => {
    expect(hasCredentialSignal(`${'-----BEGIN'} PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----`)).toBe(true);
    expect(hasCredentialSignal(`url = ${'postgres'}://appuser:${'pw-fake-1234'}@db.example.com:5432/app`)).toBe(true);
  });

  it('finds a quoted literal of 8 or more characters assigned to a credential-like name, in code or JSON', () => {
    for (const line of ['password = "fake-pass-1"', "const dbPassword = 'fakepass3value';", '  "client_secret": "fake-secret-77"', 'x\nconst apiToken = `fake-token-0042`;\ny']) {
      expect(hasCredentialSignal(line), line).toBe(true);
    }
  });

  it('finds an env, YAML or ini line that gives a credential-like name an unquoted value of 8 or more characters', () => {
    for (const line of ['DB_PWD=fakepass3value', 'export API_TOKEN=fake-value-1234', '  client_secret: fakesecretvalue4', 'smtp.password = fakepass5value']) {
      expect(hasCredentialSignal(line), line).toBe(true);
    }
  });

  it('lets a name alone, a type, a call, a lookup, an interpolation and a short value through', () => {
    for (const code of [
      'export function scan(pass) { return pass.valid; }\nconst path = "src/features/verification/components/scan/index.ts";',
      'if (token) return refresh(token);',
      'password:',
      'items: [token]',
      'token: string;',
      '  password: Readonly<Credentials>;',
      'const secret = process.env.APP_VALUE;',
      '  token: process.env.API_TOKEN,',
      'const apiKey = config.get("linear.apiKey");',
      '  password: z.string().min(8),',
      'token = getToken(user)',
      'DB_PASSWORD=${DB_PASSWORD}',
      'headers: { Authorization: `Bearer ${token}` }',
      'password = "short"',
      'password=x',
      'password: short # set by the deploy script',
      "password: 'short' ; ini comment after it",
      'password: # set by the deploy script',
      'token: string; // the session token of the member',
      '  auth: AuthService, // injected by the module',
      'token = token.trim() # strip spaces',
      'password === confirmation',
    ]) {
      expect(hasCredentialSignal(code), code).toBe(false);
    }
  });

  it('F3: cuts a trailing inline comment before measuring an env, YAML or ini value', () => {
    for (const line of ['password: hunter2hunter2 # prod', 'DB_PASSWORD=fakepass3value #staging', 'smtp.password = fakepass5value ; old', '  api_key: fake-key-value-9 # rotated']) {
      expect(hasCredentialSignal(line), line).toBe(true);
    }
  });

  it('F3: finds a double-quoted value with an apostrophe and a single-quoted value with double quotes', () => {
    for (const line of ['password: "it\'s-a-long-secret"', 'const dbPassword = "it\'s-a-long-secret";', 'api_key: \'say "hi" twice\'', '  "client_secret": "it\'s-fake-77"']) {
      expect(hasCredentialSignal(line), line).toBe(true);
    }
  });

  it('F3: takes an ambiguous value of 8 or more characters after a credential name for a literal', () => {
    for (const line of ['password: correct horse battery', 'secret = fake value 12 # note', 'token: "abc" + suffixvalue']) {
      expect(hasCredentialSignal(line), line).toBe(true);
    }
  });

  it('F3: skips the whole file when a credential line carries an inline comment or an apostrophe', async () => {
    for (const body of ['service: scan\npassword: hunter2hunter2 # prod\nport: 5432', 'export const db = {\n  password: "it\'s-a-long-secret",\n};']) {
      const source = new HttpCodeSource({ tokens: { 'example-org': 'test-token-for-org-00000000' }, fetch: ((url: string) => Promise.resolve(file(body, askedPath(url)))) as unknown as typeof fetch });
      expect(await source.read(VERIFIER, 'deploy/notes.txt'), body).toEqual({ skipped: SKIPPED_FILE });
    }
  });

  it('judges 200k characters in linear time', () => {
    const escapes = '\\n'.repeat(100_000);
    const started = performance.now();
    expect(hasCredentialSignal(`${escapes}password="fake-value-99"`)).toBe(true);
    expect(hasCredentialSignal(escapes)).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('HttpCodeSource', () => {
  const tokens = { 'example-org': 'test-token-for-org-00000000', 'example-owner': 'test-token-for-owner-0000000' };

  it('refuses a denied path without any request', async () => {
    const stub = vi.fn();
    const source = new HttpCodeSource({ tokens, fetch: stub });
    expect(await source.read(VERIFIER, '.env')).toBeNull();
    expect(await source.read(RAIS, 'config/access.json')).toBeNull();
    expect(stub).not.toHaveBeenCalled();
  });

  it('skips a whole file with a token in it, even when the page asked for is clean', async () => {
    const body = `const ok = 1;\n${'x\n'.repeat(500)}const t = "${['ghp_', 'FAKEFAKEFAKEFAKEFAKE0123456789'].join('')}";`;
    const stub = vi.fn((url: string, _init?: RequestInit) => Promise.resolve(file(body, askedPath(url))));
    const source = new HttpCodeSource({ tokens, fetch: stub as unknown as typeof fetch });
    expect(await source.read(VERIFIER, 'src/token.ts', 1, 10)).toEqual({ skipped: SKIPPED_FILE });
    const headers = stub.mock.calls[0]![1]!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token-for-org-00000000');
  });

  it('pages a long file at 400 lines', async () => {
    const lines = Array.from({ length: 900 }, (_, index) => `line ${index + 1}`).join('\n');
    const source = new HttpCodeSource({ tokens, fetch: ((url: string) => Promise.resolve(file(lines, askedPath(url)))) as unknown as typeof fetch });
    const first = await source.read(VERIFIER, 'src/long.ts');
    expect(first).toMatchObject({ fromLine: 1, toLine: 400, totalLines: 900, truncated: true });
    const next = (await source.read(VERIFIER, 'src/long.ts', 401, 500)) as CodeReadResult;
    expect(next.text.split('\n')).toHaveLength(100);
  });

  it('leaves denied paths out of the tree and the search hits', async () => {
    const fetchStub = (url: string): Promise<Response> => {
      if (url.includes('/git/trees/')) return Promise.resolve(json({ tree: [{ type: 'blob', path: 'src/a.ts' }, { type: 'blob', path: '.env' }, { type: 'blob', path: 'ops/backups/x.sql' }] }));
      if (url.includes('/search/code')) return Promise.resolve(json({ items: [{ path: 'src/a.ts', repository: IN_REPO, text_matches: [{ fragment: 'x' }] }, { path: 'lib/secrets.ts', repository: IN_REPO, text_matches: [{ fragment: 'y' }] }] }));
      return Promise.resolve(json({ default_branch: 'main' }));
    };
    const source = new HttpCodeSource({ tokens, fetch: fetchStub as unknown as typeof fetch });
    expect((await source.tree(VERIFIER)).paths).toEqual(['src/a.ts']);
    expect((await source.search(VERIFIER, 'pass')).hits.map((hit) => hit.path)).toEqual(['src/a.ts']);
  });

  it('falls back to path names when code search is refused', async () => {
    const fetchStub = (url: string): Promise<Response> => {
      if (url.includes('/search/code')) return Promise.resolve(json({}, 422));
      if (url.includes('/git/trees/')) return Promise.resolve(json({ tree: [{ type: 'blob', path: 'src/pass/scan.ts' }, { type: 'blob', path: 'src/other.ts' }] }));
      return Promise.resolve(json({ default_branch: 'main' }));
    };
    const source = new HttpCodeSource({ tokens, fetch: fetchStub as unknown as typeof fetch });
    const result = await source.search(VERIFIER, 'scan');
    expect(result).toEqual({ hits: [{ path: 'src/pass/scan.ts' }], fallback: true });
  });
});

describe('paths (I5)', () => {
  const tokens = { 'example-org': 'test-token-for-org-00000000', 'example-owner': 'test-token-for-owner-0000000' };

  it('refuses every path that is not normalized, without a request', async () => {
    const stub = vi.fn();
    const source = new HttpCodeSource({ tokens, fetch: stub });
    const bad = ['src/../.env', 'a/./b', '%2e%2e/x', 'a\\b', '/abs/file.ts', 'a//b', 'a/b/', '', '..', '.', 'src/a\u0000b.ts', `${'a/'.repeat(150)}b.ts`, 'a'.repeat(301)];
    for (const path of bad) {
      expect(await source.read(VERIFIER, path), JSON.stringify(path)).toBeNull();
      expect(await source.recent(VERIFIER, path === '' ? 'x/../y' : path), JSON.stringify(path)).toEqual([]);
    }
    expect(stub).not.toHaveBeenCalled();
  });

  it('refuses a tree prefix that is not normalized and accepts one with a trailing slash', async () => {
    const calls: string[] = [];
    const fetchStub = (url: string): Promise<Response> => {
      calls.push(url);
      if (url.includes('/git/trees/')) return Promise.resolve(json({ tree: [{ type: 'blob', path: 'src/a.ts' }, { type: 'blob', path: 'lib/b.ts' }] }));
      return Promise.resolve(json({ default_branch: 'main' }));
    };
    const source = new HttpCodeSource({ tokens, fetch: fetchStub as unknown as typeof fetch });
    for (const prefix of ['src/../.env', 'a/./b', '%2e%2e/', 'a\\b', '/src', 'a//b']) {
      expect(await source.tree(VERIFIER, prefix), prefix).toEqual({ paths: [], truncated: false });
    }
    expect(calls).toEqual([]);
    expect((await source.tree(VERIFIER, 'src/')).paths).toEqual(['src/a.ts']);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('accepts a path of exactly 300 characters and encodes each segment', async () => {
    const urls: string[] = [];
    const fetchStub = (url: string): Promise<Response> => {
      urls.push(url);
      return Promise.resolve(file('one', askedPath(url)));
    };
    const source = new HttpCodeSource({ tokens, fetch: fetchStub as unknown as typeof fetch });
    expect(((await source.read(VERIFIER, 'src/my dir/a#b.ts')) as CodeReadResult).text).toBe('one');
    expect(urls[0]).toBe('https://api.github.com/repos/example-org/verifier-app/contents/src/my%20dir/a%23b.ts');
    expect(await source.read(VERIFIER, 'a'.repeat(300))).not.toBeNull();
  });

  it('keeps an owner or repository of another shape out of the configuration', () => {
    for (const bad of ['a/b/c', 'owner/re po', 'owner/..', '../repo', 'owner/re%2fpo', 'solo']) expect(() => new CodeRepos([bad]), bad).toThrow();
  });
});

describe('search scope (I6)', () => {
  const tokens = { 'example-org': 'test-token-for-org-00000000' };

  it('sends only literal words and the configured repository qualifier', async () => {
    const urls: string[] = [];
    const fetchStub = (url: string): Promise<Response> => {
      urls.push(url);
      return Promise.resolve(json({ items: [] }));
    };
    const source = new HttpCodeSource({ tokens, fetch: fetchStub as unknown as typeof fetch });
    await source.search(VERIFIER, 'x repo:other/repo -y "z" AND w OR NOT v org:evil path:src user:me');
    const q = new URL(urls[0]!).searchParams.get('q');
    expect(q).toBe('x w v repo:example-org/verifier-app');
  });

  it('sends no request when no literal word is left', async () => {
    const stub = vi.fn();
    const source = new HttpCodeSource({ tokens, fetch: stub });
    expect(await source.search(VERIFIER, 'repo:other/repo -y AND "z"')).toEqual({ hits: [], fallback: false });
    expect(stub).not.toHaveBeenCalled();
  });

  it('keeps at most 8 words', async () => {
    const urls: string[] = [];
    const source = new HttpCodeSource({ tokens, fetch: ((url: string) => { urls.push(url); return Promise.resolve(json({ items: [] })); }) as unknown as typeof fetch });
    await source.search(VERIFIER, 'a1 b2 c3 d4 e5 f6 g7 h8 i9 j10');
    expect(new URL(urls[0]!).searchParams.get('q')).toBe('a1 b2 c3 d4 e5 f6 g7 h8 repo:example-org/verifier-app');
  });

  it('drops a hit of another repository, or one without a repository, and a hit with a bad path', async () => {
    const items = [
      { path: 'src/ok.ts', repository: { full_name: 'Example-Org/Verifier-App' }, text_matches: [{ fragment: 'ok' }] },
      { path: 'src/foreign.ts', repository: { full_name: 'other/repo' }, text_matches: [{ fragment: 'no' }] },
      { path: 'src/none.ts', text_matches: [{ fragment: 'no' }] },
      { path: 'src/../.env', repository: IN_REPO, text_matches: [{ fragment: 'no' }] },
    ];
    const source = new HttpCodeSource({ tokens, fetch: () => Promise.resolve(json({ items })) });
    expect((await source.search(VERIFIER, 'scan')).hits).toEqual([{ path: 'src/ok.ts' }]);
  });
});

describe('CodeAgent', () => {
  it('stops after 20 calls per person and Berlin day', () => {
    let now = new Date('2026-12-17T10:00:00.000Z');
    const agent = new CodeAgent({
      repos: REPOS,
      source: {} as never,
      call: () => Promise.reject(new Error('unused')),
      model: 'test-model',
      clock: () => now,
      logger: createLogger('silent'),
    });
    for (let index = 0; index < MAX_CODE_CALLS_PER_DAY; index += 1) expect(agent.take(1)).toBe(true);
    expect(agent.take(1)).toBe(false);
    expect(agent.take(2)).toBe(true);
    now = new Date('2026-12-18T10:00:00.000Z');
    expect(agent.take(1)).toBe(true);
  });
});

describe('code config', () => {
  const VALID = {
    BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
    ANTHROPIC_API_KEY: 'test-anthropic-key-0000000000',
    LINEAR_API_KEY: 'test-linear-key-00000000000000',
    DATABASE_URL: 'postgresql://raisbobo:pw@127.0.0.1:5432/raisbobo?schema=public',
    GROUP_CHAT_ID: '-1001234567890',
  };

  it('is off without CODE_REPOS', () => {
    expect(parseEnv(VALID).code).toBeNull();
  });

  it('reads the repos, one token per owner', () => {
    const env = parseEnv({ ...VALID, CODE_REPOS: 'example-org/verifier-app, example-org/other, example-owner/botrepo-x', CODE_TOKEN_EXAMPLE_ORG: 'test-token-org-0000000000000', CODE_TOKEN_EXAMPLE_OWNER: 'test-token-owner-00000000000' });
    expect(env.code?.repos).toHaveLength(3);
    expect(env.code?.tokens).toEqual({ 'example-org': 'test-token-org-0000000000000', 'example-owner': 'test-token-owner-00000000000' });
  });

  it('fails at startup, naming the variable and never a value, when an owner has no token', () => {
    const run = (): unknown => parseEnv({ ...VALID, CODE_REPOS: 'example-org/verifier-app,example-owner/botrepo-x', CODE_TOKEN_EXAMPLE_ORG: 'test-token-org-0000000000000' });
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/CODE_TOKEN_EXAMPLE_OWNER/);
    expect(run).not.toThrow(/test-token-org/);
  });

  it('refuses the infrastructure repository', () => {
    expect(() => parseEnv({ ...VALID, CODE_REPOS: 'example-org/uzsu-infra', CODE_TOKEN_EXAMPLE_ORG: 'test-token-org-0000000000000' })).toThrow(ConfigError);
  });
});

describe('commit messages (P3)', () => {
  it('replaces a first line with a credential signal and keeps an ordinary one', async () => {
    const commits = [
      { sha: 'a'.repeat(40), commit: { message: `Rotate ${['ghp_', 'FAKEFAKEFAKEFAKEFAKE0123456789'].join('')}`, author: { date: '2026-12-01T00:00:00Z' } } },
      { sha: 'b'.repeat(40), commit: { message: 'Fix the scan\nbody', author: { date: '2026-12-02T00:00:00Z' } } },
    ];
    const source = new HttpCodeSource({ tokens: { 'example-org': 'test-token-for-org-00000000' }, fetch: () => Promise.resolve(json(commits)) });
    expect((await source.recent(VERIFIER)).map((commit) => commit.message)).toEqual([SKIPPED_MESSAGE, 'Fix the scan']);
  });
});

describe('round 4 source guards', () => {
  const tokens = { 'example-org': 'test-token-for-org-00000000' };

  it('I5/I7 symlinks: refuses a Contents answer for another path or of another type, and checks the returned path against the denylist', async () => {
    const secret = ['DB_PASS=', 'sym', 'link-value-42'].join('');
    const answers: Record<string, Response> = {
      'src/alias.ts': file(secret, 'deploy/server.key'),
      'src/other.ts': file(secret, 'src/elsewhere.ts'),
      'src/link.ts': json({ type: 'symlink', path: 'src/link.ts', target: '../.env', encoding: 'base64', content: Buffer.from(secret).toString('base64') }),
      'src/plain.ts': file('export const a = 1;', 'src/plain.ts'),
    };
    const source = new HttpCodeSource({ tokens, fetch: ((url: string) => Promise.resolve(answers[askedPath(url)]!.clone())) as unknown as typeof fetch });
    expect(await source.read(VERIFIER, 'src/alias.ts')).toBeNull();
    expect(await source.read(VERIFIER, 'src/other.ts')).toBeNull();
    expect(await source.read(VERIFIER, 'src/link.ts')).toBeNull();
    expect(((await source.read(VERIFIER, 'src/plain.ts')) as CodeReadResult).text).toBe('export const a = 1;');
  });

  it('F2: returns every search hit as its path only and never asks GitHub for fragments', async () => {
    const value = ['frag-', 'value-', '0001'].join('');
    const items = [
      { path: 'src/config.ts', repository: IN_REPO, text_matches: [{ fragment: `    "${value}",\n    port: 5432` }] },
      { path: 'src/keyed.ts', repository: IN_REPO, text_matches: [{ fragment: `  "password": "${value}"` }] },
      { path: 'src/ok.ts', repository: IN_REPO, text_matches: [{ fragment: 'const FRAGMENT_MARK = scan(pass);' }] },
    ];
    const accepts: string[] = [];
    const fetchStub = (_url: string, init?: RequestInit): Promise<Response> => {
      accepts.push(new Headers(init?.headers).get('accept') ?? '');
      return Promise.resolve(json({ items }));
    };
    const source = new HttpCodeSource({ tokens, fetch: fetchStub as unknown as typeof fetch });
    const result = await source.search(VERIFIER, 'scan');
    expect(result).toEqual({ hits: [{ path: 'src/config.ts' }, { path: 'src/keyed.ts' }, { path: 'src/ok.ts' }], fallback: false });
    expect(JSON.stringify(result)).not.toContain('FRAGMENT_MARK');
    expect(JSON.stringify(result)).not.toContain(value);
    expect(accepts).toEqual(['application/vnd.github+json']);
  });

  it('I8 redirects: fetches with redirect manual and turns a 3xx into an error without following it', async () => {
    const stub = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response(null, { status: 301, headers: { location: 'https://api.github.com/repositories/1/contents/src/a.ts' } })));
    const source = new HttpCodeSource({ tokens, fetch: stub as unknown as typeof fetch });
    await expect(source.read(VERIFIER, 'src/a.ts')).rejects.toThrow('GitHub answered with a redirect (HTTP 301)');
    expect(stub).toHaveBeenCalledTimes(1);
    expect(stub.mock.calls[0]![1]!.redirect).toBe('manual');
  });

  it('I5 controls: refuses a path with any Unicode control character, C1 included, without a request', async () => {
    const stub = vi.fn();
    const source = new HttpCodeSource({ tokens, fetch: stub });
    for (const path of ['src/a\u0085b.ts', 'src/a\u009bb.ts', 'src/a\u0080.ts', 'src/a\u001fb.ts', 'src/a\u007fb.ts']) {
      expect(validPath(path), JSON.stringify(path)).toBeNull();
      expect(await source.read(VERIFIER, path), JSON.stringify(path)).toBeNull();
    }
    expect(validPath('src/caf\u00e9.ts')).toBe('src/caf\u00e9.ts');
    expect(stub).not.toHaveBeenCalled();
  });
});
