import { describe, expect, it, vi } from 'vitest';
import { CodeAgent, MAX_CODE_CALLS_PER_DAY } from '../../src/code/agent';
import { ConfigError, parseEnv } from '../../src/config';
import { CodeRepos, HttpCodeSource, isDeniedPath, maskSecrets, type CodeRepo } from '../../src/github/code';
import { createLogger } from '../../src/logger';

const REPOS = new CodeRepos(['example-org/verifier-app', 'example-owner/botrepo-x', 'example-owner/uzsu-raisbobo']);
const VERIFIER = REPOS.resolve('verifier-app') as CodeRepo;
const RAIS = REPOS.resolve('rais') as CodeRepo;

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const file = (text: string): Response => json({ type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') });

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
    const stub = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(file('const t = "ghp_FAKEFAKEFAKEFAKEFAKE0123456789";\nconst ok = 1;')));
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
    const source = new HttpCodeSource({ tokens, fetch: () => Promise.resolve(file(lines)) });
    const first = await source.read(VERIFIER, 'src/long.ts');
    expect(first).toMatchObject({ fromLine: 1, toLine: 400, totalLines: 900, truncated: true });
    const next = await source.read(VERIFIER, 'src/long.ts', 401, 500);
    expect(next?.text.split('\n')).toHaveLength(100);
  });

  it('leaves denied paths out of the tree and the search hits', async () => {
    const fetchStub = (url: string): Promise<Response> => {
      if (url.includes('/git/trees/')) return Promise.resolve(json({ tree: [{ type: 'blob', path: 'src/a.ts' }, { type: 'blob', path: '.env' }, { type: 'blob', path: 'ops/backups/x.sql' }] }));
      if (url.includes('/search/code')) return Promise.resolve(json({ items: [{ path: 'src/a.ts', text_matches: [{ fragment: 'x' }] }, { path: 'lib/secrets.ts', text_matches: [{ fragment: 'y' }] }] }));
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

  it('reads the repos, one token per owner and the default IT team', () => {
    const env = parseEnv({ ...VALID, CODE_REPOS: 'example-org/verifier-app, example-org/other, example-owner/botrepo-x', CODE_TOKEN_EXAMPLE_ORG: 'test-token-org-0000000000000', CODE_TOKEN_EXAMPLE_OWNER: 'test-token-owner-00000000000' });
    expect(env.code?.repos).toHaveLength(3);
    expect(env.code?.tokens).toEqual({ 'example-org': 'test-token-org-0000000000000', 'example-owner': 'test-token-owner-00000000000' });
    expect(env.code?.techTeams).toEqual(['it']);
  });

  it('reads CODE_TECH_TEAMS', () => {
    const env = parseEnv({ ...VALID, CODE_REPOS: 'example-org/verifier-app', CODE_TOKEN_EXAMPLE_ORG: 'test-token-org-0000000000000', CODE_TECH_TEAMS: 'IT, Platform ' });
    expect(env.code?.techTeams).toEqual(['it', 'platform']);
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
