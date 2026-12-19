import { describe, expect, it, vi } from 'vitest';
import { CodeAgent, MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import { ConfigError, parseEnv } from '../../src/config';
import { CodeRepos, HttpCodeSource, isDeniedPath, maskSecrets, validPath, type CodeRepo } from '../../src/github/code';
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

  it('holds back config/*.json only in the bot repository', () => {
    expect(isDeniedPath(RAIS, 'config/access.json')).toBe(true);
    expect(isDeniedPath(RAIS, 'config/knowledge.md')).toBe(false);
    expect(isDeniedPath(VERIFIER, 'config/app.json')).toBe(false);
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
    for (const path of ['docs/config.json', 'src/kube/pods.ts', 'src/docker/config.json.md', 'src/aws-notes.md', 'docs/vpn.md']) {
      expect(isDeniedPath(VERIFIER, path), path).toBe(false);
    }
  });
});

describe('maskSecrets, new patterns (I7)', () => {
  it('masks a Telegram bot token, built from parts', () => {
    const token = ['123456789', 'AAFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE12'].join(':');
    const out = maskSecrets(`bot = "${token}"; other`);
    expect(out).not.toContain('AAFAKE');
    expect(out).toContain('[masked]');
  });

  it('masks a JSON web token, built from parts', () => {
    const jwt = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiJmYWtlIn0', 'FAKESIGNATUREFAKE'].join('.');
    expect(maskSecrets(`Bearer ${jwt}`)).toBe('Bearer [masked]');
  });

  it('masks the password of a URL and keeps the rest', () => {
    expect(maskSecrets('url = postgres://appuser:pw-fake-1234@db.example.com:5432/app')).toBe('url = postgres://appuser:[masked]@db.example.com:5432/app');
  });

  it('M1: masks everything after the separator on a line with a credential-like name, to the end of the line', () => {
    expect(maskSecrets('password = "fake-pass-1"')).toBe('password = [masked]');
    expect(maskSecrets("passwd: 'fake-pass-2'")).toBe('passwd: [masked]');
    expect(maskSecrets('DB_PWD=fakepass3value')).toBe('DB_PWD=[masked]');
    expect(maskSecrets('client_secret: fakesecretvalue4')).toBe('client_secret: [masked]');
    expect(maskSecrets('const token = "fake-token-5"; const port = 1;')).toBe('const token = [masked]');
    expect(maskSecrets('api_key=fakekeyvalue6')).toBe('api_key=[masked]');
    expect(maskSecrets('apikey: x1')).toBe('apikey: [masked]');
    expect(maskSecrets('AUTH_HEADER=Basic abc')).toBe('AUTH_HEADER=[masked]');
    expect(maskSecrets('"credentials": {"user": "a", "pass": "b"}')).toBe('"credentials": [masked]');
    expect(maskSecrets('private_key: abc')).toBe('private_key: [masked]');
    expect(maskSecrets('const privateKey = load()')).toBe('const privateKey = [masked]');
    expect(maskSecrets('ACCESS_KEY=k')).toBe('ACCESS_KEY=[masked]');
  });

  it('M1: masks type annotations and code references on a credential line, with no exemption', () => {
    const cases: [string, string][] = [
      ['token: string', 'token: [masked]'],
      ['password: Readonly<Credentials>', 'password: [masked]'],
      ['const secret = process.env.APP_VALUE', 'const secret = [masked]'],
      ['password: string | null', 'password: [masked]'],
      ['token = getToken(user)', 'token = [masked]'],
      ['items: [token]', 'items: [token]'],
    ];
    for (const [code, masked] of cases) expect(maskSecrets(code), code).toBe(masked);
  });

  it('M1: a real line break ends the mask, and a line without a separator after the name stays', () => {
    const value = ['line', 'value', '7777'].join('');
    expect(maskSecrets(`password=${value}\nport=5432\r\nhost: db`)).toBe('password=[masked]\nport=5432\r\nhost: db');
    expect(maskSecrets(`password=${value}\rport=5432`)).toBe('password=[masked]\rport=5432');
    expect(maskSecrets('if (token) return refresh(token);')).toBe('if (token) return refresh(token);');
    expect(maskSecrets('password:')).toBe('password:');
  });

  it('M1: a template literal left open on a credential line masks every following line until it closes', () => {
    const value = ['tpl', 'line', '8888'].join('');
    expect(maskSecrets(`const secret = \`first\n  ${value}\n\n  last\`;\nconst port = 1;`)).toBe('const secret = [masked]\n[masked]\n\n[masked]\nconst port = 1;');
    expect(maskSecrets(`const secret = \`one ${value}\`;\nconst port = 1;`)).toBe('const secret = [masked]\nconst port = 1;');
  });

  it('M2: masks 200k characters of escaped line breaks in linear time', () => {
    const escapes = '\\n'.repeat(100_000);
    expect(escapes.length).toBe(200_000);
    for (const text of [`token=${escapes}`, escapes, `${escapes}password=x`, `x${escapes.replace(/\\n/g, '\\nTOKEN')}`]) {
      const started = performance.now();
      maskSecrets(text);
      expect(performance.now() - started, text.slice(0, 20)).toBeLessThan(200);
    }
    expect(maskSecrets(`token=${escapes}`)).toBe('token=[masked]');
    expect(maskSecrets(`${escapes}password=x`)).toBe(`${escapes}password=[masked]`);
  });

  it('masks inside a search fragment as well', async () => {
    const secret = ['ghp_', 'FAKEFAKEFAKEFAKEFAKE0123456789'].join('');
    const fetchStub = (): Promise<Response> => Promise.resolve(json({ items: [{ path: 'src/a.ts', repository: IN_REPO, text_matches: [{ fragment: `const t = "${secret}"; password = "fake-pass-1"` }] }] }));
    const source = new HttpCodeSource({ tokens: { 'example-org': 'test-token-for-org-00000000' }, fetch: fetchStub });
    const hit = (await source.search(VERIFIER, 'scan')).hits[0]!;
    expect(hit.fragment).not.toContain('FAKEFAKE');
    expect(hit.fragment).not.toContain('fake-pass-1');
    expect(hit.fragment).toContain('[masked]');
  });
});

describe('maskSecrets', () => {
  it('masks every token shape', () => {
    const fake = [
      'ghp_FAKEFAKEFAKEFAKEFAKE0123456789',
      'github_pat_FAKEFAKEFAKE0123456789',
      'sk-FAKEFAKEFAKEFAKE',
      'sk_live_FAKEFAKE0123',
      'rk_live_FAKEFAKE0123',
      'xoxb-FAKEFAKE-0123456789',
      'AKIAFAKEFAKEFAKEFAKE',
      '-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----',
      'aGVsbG8gd29ybGQgdGhpcyBpcyBhIGZha2UgYmFzZTY0IHJ1biAxMjM0',
    ];
    for (const secret of fake) {
      const out = maskSecrets(`const value = "${secret}";`);
      expect(out, secret).toContain('[masked]');
      expect(out, secret).not.toContain('FAKEFAKE');
      expect(out, secret).not.toContain('aGVsbG8');
    }
  });

  it('leaves normal code and long paths alone', () => {
    const code = 'export function scan(pass) { return pass.valid; }\nconst path = "src/features/verification/components/scan/index.ts";';
    expect(maskSecrets(code)).toBe(code);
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

  it('masks a token inside a file', async () => {
    const stub = vi.fn((url: string, _init?: RequestInit) => Promise.resolve(file('const t = "ghp_FAKEFAKEFAKEFAKEFAKE0123456789";\nconst ok = 1;', askedPath(url))));
    const source = new HttpCodeSource({ tokens, fetch: stub as unknown as typeof fetch });
    const result = await source.read(VERIFIER, 'src/token.ts');
    expect(result?.text).toContain('[masked]');
    expect(result?.text).not.toContain('FAKEFAKE');
    expect(result?.text).toContain('const ok = 1;');
    const headers = stub.mock.calls[0]![1]!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer test-token-for-org-00000000');
  });

  it('pages a long file at 400 lines', async () => {
    const lines = Array.from({ length: 900 }, (_, index) => `line ${index + 1}`).join('\n');
    const source = new HttpCodeSource({ tokens, fetch: ((url: string) => Promise.resolve(file(lines, askedPath(url)))) as unknown as typeof fetch });
    const first = await source.read(VERIFIER, 'src/long.ts');
    expect(first).toMatchObject({ fromLine: 1, toLine: 400, totalLines: 900, truncated: true });
    const next = await source.read(VERIFIER, 'src/long.ts', 401, 500);
    expect(next?.text.split('\n')).toHaveLength(100);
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
    expect(result).toEqual({ hits: [{ path: 'src/pass/scan.ts', fragment: '' }], fallback: true });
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
    expect((await source.read(VERIFIER, 'src/my dir/a#b.ts'))?.text).toBe('one');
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
    expect((await source.search(VERIFIER, 'scan')).hits).toEqual([{ path: 'src/ok.ts', fragment: 'ok' }]);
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
    expect((await source.read(VERIFIER, 'src/plain.ts'))?.text).toBe('export const a = 1;');
  });

  it('I7 masks: masks template-literal and escaped-string values assigned to sensitive names', () => {
    const tplValue = ['tpl-', 'value-', '123'].join('');
    const escValue = ['esc-', 'value-', '456'].join('');
    const tail = ['cd-', 'secret-', '789'].join('');
    expect(maskSecrets(`const dbPassword = \`${tplValue}\`;`)).toBe('const dbPassword = [masked]');
    expect(maskSecrets(`const secret = \`line-one\n${tplValue}\`;`)).toBe('const secret = [masked]\n[masked]');
    expect(maskSecrets(`{\\"apiToken\\":\\"${escValue}\\"}`)).toBe('{\\"apiToken\\":[masked]');
    expect(maskSecrets(`password = "ab\\"${tail}"`)).toBe('password = [masked]');
  });

  it('I7 masks: masks a bare value with a backslash inside it whole', () => {
    const value = ['bare-', 'part\\', 'rest-', '4242'].join('');
    const tail = ['cdef', 'ghij', '99'].join('');
    expect(maskSecrets(`password=${value} next`)).toBe('password=[masked]');
    expect(maskSecrets(`token: ab\\${tail}`)).toBe('token: [masked]');
  });

  it('O3 masks: an escaped record boundary never ends the mask, so a later assignment on the line is inside it', () => {
    const value = ['hunter', '2hunter', '2x'].join('');
    expect(maskSecrets(`TOKEN=process.env.API_TOKEN\\nPASSWORD=${value}`)).toBe('TOKEN=[masked]');
    expect(maskSecrets(`{"env":"api_key=config.get(\\r\\nsecret=${value}"}`)).toBe('{"env":"api_key=[masked]');
    expect(maskSecrets(`{"a":"[x]\\ndb.password=${value}"}`)).toBe('{"a":"[x]\\ndb.password=[masked]');
    expect(maskSecrets(`password=C:\\\\Users\\\\${value}`)).toBe('password=[masked]');
  });

  it('Sol 5 masks: masks a short prefix, an escaped newline and the rest of the line', () => {
    const tail = ['cdef', 'ghij', '99'].join('');
    expect(maskSecrets(`password=ab\\n${tail} next`)).toBe('password=[masked]');
    expect(maskSecrets(`token: x\\r\\n${tail}`)).toBe('token: [masked]');
  });

  it('O3 masks: masks a code reference, a type and a call on a credential line like any value', () => {
    const value = ['leak', 'abcd', '1234'].join('');
    expect(maskSecrets('token=process.env.API_TOKEN')).toBe('token=[masked]');
    expect(maskSecrets('token: Readonly<string>')).toBe('token: [masked]');
    expect(maskSecrets(`token=process.env.X\\t${value}`)).toBe('token=[masked]');
    expect(maskSecrets('password = getSecret(name)')).toBe('password = [masked]');
  });

  it('I7 masks: sends a search hit as its path only when the fragment holds a value without its assignment', async () => {
    const value = ['frag-', 'value-', '0001'].join('');
    const items = [
      { path: 'src/config.ts', repository: IN_REPO, text_matches: [{ fragment: `    "${value}",\n    port: 5432` }] },
      { path: 'src/list.ts', repository: IN_REPO, text_matches: [{ fragment: `  ${value}\n` }] },
      { path: 'src/keyed.json', repository: IN_REPO, text_matches: [{ fragment: `  "password": "${value}"` }] },
      { path: 'src/ok.ts', repository: IN_REPO, text_matches: [{ fragment: 'const ok = scan(pass);' }] },
    ];
    const source = new HttpCodeSource({ tokens, fetch: () => Promise.resolve(json({ items })) });
    expect((await source.search(VERIFIER, 'scan')).hits).toEqual([
      { path: 'src/config.ts', fragment: '' },
      { path: 'src/list.ts', fragment: '' },
      { path: 'src/keyed.json', fragment: '  "password": [masked]' },
      { path: 'src/ok.ts', fragment: 'const ok = scan(pass);' },
    ]);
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
