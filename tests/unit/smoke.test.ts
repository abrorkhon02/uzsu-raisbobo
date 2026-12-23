import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config';
import { systemBlocks } from '../../src/model/prompt';
import { toolList } from '../../src/tools/definitions';
import {
  checkGroupMember,
  formatResult,
  missingVariables,
  redact,
  runSmoke,
  secretsFrom,
  smokeRequest,
  type SmokeDeps,
  type SmokeServices,
} from '../../src/smoke';

const ENV = {
  BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
  ANTHROPIC_API_KEY: 'sk-ant-test-key-not-real-000000',
  LINEAR_API_KEY: 'lin_api_test_key_not_real_00000',
  DATABASE_URL: 'postgresql://raisbobo:s3cretpw@127.0.0.1:5432/raisbobo?schema=public',
  GROUP_CHAT_ID: '-1001234567890',
};

const finished = { finishedAt: new Date(), rolledBackAt: null };

function deps(over: Partial<SmokeDeps> & { services?: Partial<SmokeServices> } = {}): SmokeDeps {
  const services: SmokeServices = {
    telegram: {
      getMe: () => Promise.resolve({ id: 4242, username: 'raisbobo_test_bot' }),
      getChatMember: () => Promise.resolve({ status: 'administrator' }),
    },
    ping: () => Promise.resolve(),
    readApplied: () => Promise.resolve([{ name: '20261108120000_init', ...finished }]),
    linearViewers: [{ label: 'MAIN', viewer: () => Promise.resolve({ name: 'RaisBobo' }) }],
    anthropicPing: () => Promise.resolve({ model: 'claude-haiku-5-5', cacheWriteTokens: 1800, cacheReadTokens: 0 }),
    ...over.services,
  };
  return {
    env: over.env ?? ENV,
    build: () => services,
    migrationsOnDisk: over.migrationsOnDisk ?? (() => ['20261108120000_init']),
    loadConfigFiles: over.loadConfigFiles ?? (() => ({ people: 3, knowledge: false })),
  };
}

const lines = (results: Awaited<ReturnType<typeof runSmoke>>) => results.map(formatResult);

describe('runSmoke', () => {
  it('passes every check on a healthy setup', async () => {
    expect(lines(await runSmoke(deps()))).toEqual([
      'PASS environment: all required variables are set and well-formed',
      'PASS config files: 3 people listed, knowledge file absent',
      'PASS telegram getMe: @raisbobo_test_bot',
      'PASS group membership: the bot is "administrator" in the group',
      'PASS database reachable: answered',
      'PASS database migrations: 1 applied, none pending',
      'PASS linear viewer MAIN: the API key works',
      'PASS anthropic call: answered by claude-haiku-5-5',
      'INFO anthropic prompt cache: cache write 1800 tokens, cache read 0 tokens',
    ]);
  });

  it('checks every configured workspace and names it by label', async () => {
    const env = {
      ...ENV,
      LINEAR_API_KEY: '',
      LINEAR_API_KEY_IT: 'lin_api_it_workspace_000000',
      LINEAR_API_KEY_OPS: 'lin_api_ops_workspace_00000',
    };
    const results = await runSmoke(
      deps({
        env,
        services: {
          linearViewers: [
            { label: 'IT', viewer: () => Promise.resolve({ name: 'IT Bot' }) },
            { label: 'OPS', viewer: () => Promise.resolve({ name: 'Ops Bot' }) },
          ],
        },
      }),
    );

    expect(lines(results)).toEqual(
      expect.arrayContaining([
        'PASS linear viewer IT: the API key works',
        'PASS linear viewer OPS: the API key works',
      ]),
    );
  });

  it('pings each Notion workspace separately and reports each count by label', async () => {
    const results = lines(
      await runSmoke(
        deps({
          services: {
            notionPings: [
              { label: 'DE', ping: () => Promise.resolve({ pages: 12, workspaceName: 'UzSU Germany' }) },
              { label: 'UK', ping: () => Promise.reject(new Error('Notion answered HTTP 401')) },
            ],
          },
        }),
      ),
    );
    expect(results).toContain('PASS notion access DE: 12 pages, workspace "UzSU Germany"');
    expect(results.some((line) => line.startsWith('FAIL notion access UK'))).toBe(true);
  });

  it('fails the UK line when both tokens read the same Notion workspace', async () => {
    const results = lines(
      await runSmoke(
        deps({
          services: {
            notionPings: [
              { label: 'DE', ping: () => Promise.resolve({ pages: 12, workspaceName: 'UzSU Germany' }) },
              { label: 'UK', ping: () => Promise.resolve({ pages: 5, workspaceName: 'UzSU Germany' }) },
            ],
          },
        }),
      ),
    );
    expect(results).toContain('PASS notion access DE: 12 pages, workspace "UzSU Germany"');
    expect(results).toContain('FAIL notion access UK: UK token reads the same workspace as DE');
  });

  it('passes both lines when the tokens read different workspaces', async () => {
    const results = lines(
      await runSmoke(
        deps({
          services: {
            notionPings: [
              { label: 'DE', ping: () => Promise.resolve({ pages: 12, workspaceName: 'UzSU Germany' }) },
              { label: 'UK', ping: () => Promise.resolve({ pages: 5, workspaceName: 'UzSU UK' }) },
            ],
          },
        }),
      ),
    );
    expect(results).toContain('PASS notion access UK: 5 pages, workspace "UzSU UK"');
  });

  it('treats both Notion tokens as secrets', async () => {
    const env = { ...ENV, NOTION_TOKEN_DE: 'ntn_de_secret_value_000000', NOTION_TOKEN_UK: 'ntn_uk_secret_value_000000' };
    const out = lines(
      await runSmoke(
        deps({
          env,
          services: {
            notionPings: [
              { label: 'DE', ping: () => Promise.reject(new Error(`bad ${env.NOTION_TOKEN_DE}`)) },
              { label: 'UK', ping: () => Promise.reject(new Error(`bad ${env.NOTION_TOKEN_UK}`)) },
            ],
          },
        }),
      ),
    ).join('\n');
    expect(out).not.toContain('ntn_de_secret_value_000000');
    expect(out).not.toContain('ntn_uk_secret_value_000000');
  });

  it('fails the environment check when DEBUG turns on the Prisma or grammY namespaces', async () => {
    const results = await runSmoke(deps({ env: { ...ENV, DEBUG: 'prisma:client' } }));

    expect(results[0]).toEqual({
      name: 'environment',
      ok: false,
      detail: 'ConfigError: invalid environment: DEBUG: must be unset; the debug output of Prisma and grammY prints message content outside the logger',
    });
    expect(results.slice(1).every((r) => !r.ok && r.detail.startsWith('skipped'))).toBe(true);
  });

  it('names the missing variables and skips the checks that need them', async () => {
    const results = await runSmoke(deps({ env: { BOT_TOKEN: ENV.BOT_TOKEN } }));

    expect(results[0]).toEqual({
      name: 'environment',
      ok: false,
      detail: 'missing: ANTHROPIC_API_KEY, DATABASE_URL, GROUP_CHAT_ID',
    });
    expect(results.slice(1).every((r) => !r.ok && r.detail.startsWith('skipped'))).toBe(true);
  });

  it('fails when the bot is not in the group, people.json is broken, or Linear and Anthropic refuse', async () => {
    const results = await runSmoke(
      deps({
        services: {
          telegram: { getMe: () => Promise.resolve({ id: 1 }), getChatMember: () => Promise.resolve({ status: 'left' }) },
          linearViewers: [{ label: 'MAIN', viewer: () => Promise.reject(new Error('Linear answered HTTP 401')) }],
          anthropicPing: () => Promise.reject(new Error('401 invalid x-api-key')),
        },
        loadConfigFiles: () => {
          throw new ConfigError('config/people.json: is missing');
        },
      }),
    );

    expect(lines(results)).toEqual(
      expect.arrayContaining([
        'FAIL config files: ConfigError: config/people.json: is missing',
        'FAIL group membership: the bot is "left" in the group',
        'FAIL linear viewer MAIN: Error: Linear answered HTTP 401',
        'FAIL anthropic call: Error: 401 invalid x-api-key',
      ]),
    );
  });

  it('never prints a token, an API key, the database URL or its password, even in an error', async () => {
    const results = await runSmoke(
      deps({
        services: {
          telegram: {
            getMe: () => Promise.reject(new Error(`request to https://api.telegram.org/bot${ENV.BOT_TOKEN}/getMe failed`)),
            getChatMember: () => Promise.resolve({ status: 'administrator' }),
          },
          ping: () => Promise.reject(new Error(`cannot reach ${ENV.DATABASE_URL}`)),
          linearViewers: [{ label: 'MAIN', viewer: () => Promise.reject(new Error(`bad key ${ENV.LINEAR_API_KEY}`)) }],
          anthropicPing: () => Promise.reject(new Error(`bad key ${ENV.ANTHROPIC_API_KEY}`)),
        },
      }),
    );

    const output = lines(results).join('\n');
    for (const secret of [ENV.BOT_TOKEN, 'TEST-TOKEN-NOT-A-REAL', 's3cretpw', 'postgresql://', ENV.ANTHROPIC_API_KEY, ENV.LINEAR_API_KEY]) {
      expect(output).not.toContain(secret);
    }
  });
});

describe('helpers', () => {
  it('missingVariables treats blank values as missing', () => {
    expect(missingVariables({ ...ENV, ANTHROPIC_API_KEY: ' ' })).toEqual(['ANTHROPIC_API_KEY']);
  });

  it('redact removes key-shaped text', () => {
    expect(redact('x sk-ant-abc123 lin_api_def456 y', [])).toBe('x [redacted] [redacted] y');
  });

  it('treats every workspace key as a secret', () => {
    const env = {
      ...ENV,
      LINEAR_API_KEY: '',
      LINEAR_API_KEY_IT: 'lin_api_it_secret_000000000',
      LINEAR_API_KEY_OPS: 'lin_api_ops_secret_00000000',
    };
    const output = redact(`${env.LINEAR_API_KEY_IT} and ${env.LINEAR_API_KEY_OPS}`, secretsFrom(env));
    expect(output).not.toContain('lin_api_it_secret');
    expect(output).not.toContain('lin_api_ops_secret');
  });

  it('names the missing administrator right when the bot is a plain member', () => {
    expect(checkGroupMember({ status: 'member' })).toMatchObject({ ok: false });
    expect(checkGroupMember({ status: 'member' }).detail).toContain('must be an administrator');
  });

  it('checkGroupMember accepts administrators and the owner, and fails a plain member', () => {
    expect(['member', 'administrator', 'creator', 'kicked'].map((status) => checkGroupMember({ status }).ok)).toEqual([false, true, true, false]);
  });
});

describe('the anthropic check', () => {
  it('prints no cache line when the call failed, and the cache line never counts as a failure', async () => {
    const failed = await runSmoke(deps({ services: { anthropicPing: () => Promise.reject(new Error('overloaded')) } }));
    expect(lines(failed).some((l) => l.includes('prompt cache'))).toBe(false);

    const healthy = await runSmoke(deps());
    const cacheLine = healthy.find((r) => r.name === 'anthropic prompt cache')!;
    expect(cacheLine).toMatchObject({ ok: true, info: true });
  });

  it('sends the bot\'s own system blocks and tools with 256 tokens at low effort', () => {
    const request = smokeRequest('claude-haiku-5-5', null);
    expect(request).toMatchObject({ model: 'claude-haiku-5-5', max_tokens: 256, output_config: { effort: 'low' } });
    expect(request.system).toEqual(systemBlocks(null));
    expect((request.tools as { name: string }[]).map((entry) => entry.name).filter((name) => name !== 'load_tools').sort()).toEqual(toolList().map((entry) => entry.name).sort());
    expect(request).not.toHaveProperty('thinking');
  });

  it('offers no propose_idea tool, as the system blocks carry no idea prompt', () => {
    const request = smokeRequest('claude-haiku-5-5', null);
    expect(((request.tools ?? []) as { name: string }[]).map((entry) => entry.name)).not.toContain('propose_idea');
  });
});
