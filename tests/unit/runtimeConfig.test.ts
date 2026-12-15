import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config';
import { parseMailboxes } from '../../src/mail/config';
import { parsePeople } from '../../src/people';
import { loadRuntimeConfig } from '../../src/runtimeConfig';
import { formatResult, runSmoke, type SmokeDeps } from '../../src/smoke';

const GROUP = -1001234567890;
const PASSWORD_ENV = { MAIL_PASSWORD_IT: 'pw-it', MAIL_PASSWORD_HR: 'pw-hr' };
const PEOPLE = [
  { name: 'First Person', telegramId: 100000001, linearEmail: 'first@example.org' },
  { name: 'Second Person', telegramId: 100000002, linearEmail: 'second@example.org' },
];
const IMAP = (label: string) => ({ host: 'mail.example.org', port: 993, user: `${label}@example.org`, passwordEnv: `MAIL_PASSWORD_${label}` });
const REGISTER = {
  groups: [{ key: 'superheroes', chatId: GROUP, country: 'DE', kind: 'exec' }],
  exec: [100000001, 100000002],
  mail: { IT: [100000001], HR: [100000002] },
};
const FALLBACK_MAILBOXES = [
  { label: 'IT', address: 'it@example.org', imap: IMAP('IT'), readers: [100000001] },
  { label: 'HR', address: 'hr@example.org', imap: IMAP('HR'), readers: [100000002] },
];
const REGISTER_MAILBOXES = FALLBACK_MAILBOXES.map(({ readers: _readers, ...mailbox }) => mailbox);

const ENV = {
  BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
  ANTHROPIC_API_KEY: 'sk-ant-test-key-not-real-000000',
  LINEAR_API_KEY: 'lin_api_test_key_not_real_00000',
  DATABASE_URL: 'postgresql://raisbobo:s3cretpw@127.0.0.1:5432/raisbobo?schema=public',
  GROUP_CHAT_ID: String(GROUP),
};

let cwd: string;
let dir: string;

function write(name: string, value: unknown): void {
  writeFileSync(join(dir, 'config', name), JSON.stringify(value));
}

beforeEach(() => {
  cwd = process.cwd();
  dir = mkdtempSync(join(tmpdir(), 'rb-config-'));
  mkdirSync(join(dir, 'config'));
  write('people.json', PEOPLE);
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

const runtimeEnv = { GROUP_CHAT_ID: GROUP };

describe('loadRuntimeConfig', () => {
  it('takes the fallback register and the readers of mailboxes.json without access.json', () => {
    write('mailboxes.json', FALLBACK_MAILBOXES);
    const config = loadRuntimeConfig(runtimeEnv, PASSWORD_ENV);
    expect(config.accessRegister).toBeNull();
    expect(config.register.on).toBe(false);
    expect(config.mailboxes?.map((m) => [m.label, m.readers])).toEqual([['IT', [100000001]], ['HR', [100000002]]]);
    expect([...config.register.mail.keys()]).toEqual(['IT', 'HR']);
  });

  it('takes the readers from access.json for a mailboxes file without readers', () => {
    write('access.json', REGISTER);
    write('mailboxes.json', REGISTER_MAILBOXES);
    const config = loadRuntimeConfig(runtimeEnv, PASSWORD_ENV);
    expect(config.register.on).toBe(true);
    expect(config.mailboxes?.map((m) => [m.label, m.readers])).toEqual([['IT', [100000001]], ['HR', [100000002]]]);
  });

  it('refuses a mailboxes file with readers while access.json exists', () => {
    write('access.json', REGISTER);
    write('mailboxes.json', FALLBACK_MAILBOXES);
    expect(() => loadRuntimeConfig(runtimeEnv, PASSWORD_ENV)).toThrow(ConfigError);
  });
});

describe('loadRuntimeConfig, application routes', () => {
  const route = (telegramId: number) => [{ branch: 'germany', team: 'it', telegramIds: [telegramId] }];

  it('loads the routes file, or null when it is missing', () => {
    expect(loadRuntimeConfig(runtimeEnv, PASSWORD_ENV).applicationRoutes).toBeNull();
    write('application-routes.json', route(100000001));
    expect(loadRuntimeConfig(runtimeEnv, PASSWORD_ENV).applicationRoutes).toEqual(route(100000001));
  });

  it('refuses a team lead who is not an exec of the register, as startup does', () => {
    write('access.json', { ...REGISTER, exec: [100000001], mail: {} });
    write('application-routes.json', route(100000002));
    expect(() => loadRuntimeConfig(runtimeEnv, PASSWORD_ENV)).toThrow(/telegramIds: every telegramId must be an exec/);
  });

  it('accepts the same team lead without the register', () => {
    write('application-routes.json', route(100000002));
    expect(loadRuntimeConfig(runtimeEnv, PASSWORD_ENV).applicationRoutes).toEqual(route(100000002));
  });
});

describe('loadRuntimeConfig, member fact sheet', () => {
  const sheet = (text: string) => writeFileSync(join(dir, 'config', 'knowledge.members.md'), text);

  it('reads the sheet with the register', () => {
    write('access.json', { ...REGISTER, mail: {} });
    sheet('Members meet on Tuesdays.');
    expect(loadRuntimeConfig(runtimeEnv, PASSWORD_ENV).memberKnowledge).toBe('Members meet on Tuesdays.');
  });

  it('does not read the sheet in fallback: an oversized one does not stop the start', () => {
    sheet('x'.repeat(200_000));
    const config = loadRuntimeConfig(runtimeEnv, PASSWORD_ENV);
    expect(config.accessRegister).toBeNull();
    expect(config.memberKnowledge).toBeNull();
  });

  it('refuses an oversized sheet with the register', () => {
    write('access.json', { ...REGISTER, mail: {} });
    sheet('x'.repeat(200_000));
    expect(() => loadRuntimeConfig(runtimeEnv, PASSWORD_ENV)).toThrow(ConfigError);
  });
});

describe('the smoke config check with both mailbox formats', () => {
  async function configLine(): Promise<string> {
    const deps: SmokeDeps = {
      env: ENV,
      build: () => ({
        telegram: { getMe: () => Promise.resolve({ id: 1 }), getChatMember: () => Promise.resolve({ status: 'member' }) },
        ping: () => Promise.resolve(),
        readApplied: () => Promise.resolve([]),
        linearViewers: [],
        anthropicPing: () => Promise.resolve({ model: 'claude-haiku-5-5', cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 321 }),
      }),
      migrationsOnDisk: () => [],
      loadConfigFiles: (env) => {
        const config = loadRuntimeConfig(env, PASSWORD_ENV);
        return {
          people: config.people.all.length,
          knowledge: config.knowledge !== null,
          mailboxes: config.mailboxes?.length ?? null,
          register: config.accessRegister === null ? 'fallback' : 'on',
        };
      },
    };
    const results = await runSmoke(deps);
    return formatResult(results.find((r) => r.name === 'config files')!);
  }

  it('passes the fallback format and reports the register as off', async () => {
    write('mailboxes.json', FALLBACK_MAILBOXES);
    expect(await configLine()).toBe('PASS config files: 2 people listed, knowledge file absent, access register off (fallback), mailboxes 2 configured');
  });

  it('passes the register format and reports the register as on', async () => {
    write('access.json', REGISTER);
    write('mailboxes.json', REGISTER_MAILBOXES);
    expect(await configLine()).toBe('PASS config files: 2 people listed, knowledge file absent, access register on, mailboxes 2 configured');
  });

  it('fails the register format when the register is missing its readers', async () => {
    write('mailboxes.json', REGISTER_MAILBOXES);
    expect(await configLine()).toMatch(/^FAIL config files: ConfigError: config\/mailboxes\.json: mailbox IT\.readers/);
  });

  it('fails the config check for a team lead who is not an exec of the register', async () => {
    write('access.json', { ...REGISTER, exec: [100000001], mail: {} });
    write('application-routes.json', [{ branch: 'germany', team: 'it', telegramIds: [100000002] }]);
    expect(await configLine()).toMatch(/^FAIL config files: ConfigError: config\/application-routes\.json: 0\.telegramIds: every telegramId must be an exec/);
  });

  it('prints the cost of the smoke call as an info line outside the spend pools', async () => {
    const results = await runSmoke({
      env: ENV,
      build: () => ({
        telegram: { getMe: () => Promise.resolve({ id: 1 }), getChatMember: () => Promise.resolve({ status: 'member' }) },
        ping: () => Promise.resolve(),
        readApplied: () => Promise.resolve([]),
        linearViewers: [],
        anthropicPing: () => Promise.resolve({ model: 'claude-haiku-5-5', cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 321 }),
      }),
      migrationsOnDisk: () => [],
      loadConfigFiles: () => ({ people: 1, knowledge: false }),
    });
    expect(results.filter((r) => r.name === 'anthropic smoke cost').map(formatResult)).toEqual([
      'INFO anthropic smoke cost: 321 micro-USD, not recorded in the spend pools; it counts against the Anthropic workspace limit',
    ]);
  });
});

describe('the committed mailbox examples', () => {
  const people = parsePeople(JSON.stringify(PEOPLE));
  const read = (name: string): string => readFileSync(join(cwd, 'config', name), 'utf8');

  it('config/mailboxes.fallback.example.json parses without the access register', () => {
    expect(parseMailboxes(read('mailboxes.fallback.example.json'), { people, env: PASSWORD_ENV }).map((m) => m.readers)).toEqual([[100000001], [100000002]]);
  });

  it('config/mailboxes.example.json parses with the readers of the access register', () => {
    const registerReaders = new Map([['IT', [100000001]], ['HR', [100000002]]]);
    expect(parseMailboxes(read('mailboxes.example.json'), { people, env: PASSWORD_ENV, registerReaders }).map((m) => m.label)).toEqual(['IT', 'HR']);
  });
});
