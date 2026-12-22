import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from '../../src/config';

const VALID = {
  BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
  ANTHROPIC_API_KEY: 'test-anthropic-key-0000000000',
  LINEAR_API_KEY: 'test-linear-key-00000000000000',
  DATABASE_URL: 'postgresql://raisbobo:pw@127.0.0.1:5432/raisbobo?schema=public',
  GROUP_CHAT_ID: '-1001234567890',
};

describe('parseEnv', () => {
  it('fills the defaults', () => {
    const env = parseEnv(VALID);
    expect(env).toMatchObject({
      GROUP_CHAT_ID: -1001234567890,
      MONTHLY_BUDGET_USD: 70,
      MEMBER_MONTHLY_BUDGET_USD: 50,
      MODEL_DEFAULT: 'claude-haiku-5-5',
      MODEL_STRONG: 'claude-sonnet-5-6',
      LOG_LEVEL: 'info',
    });
  });

  it('treats empty variables as unset', () => {
    expect(parseEnv({ ...VALID, MONTHLY_BUDGET_USD: '', MODEL_DEFAULT: ' ' }).MONTHLY_BUDGET_USD).toBe(70);
  });

  it('reads the member pool, defaulting to 50 and rejecting a non-positive value', () => {
    expect(parseEnv({ ...VALID, MEMBER_MONTHLY_BUDGET_USD: '' }).MEMBER_MONTHLY_BUDGET_USD).toBe(50);
    expect(parseEnv({ ...VALID, MEMBER_MONTHLY_BUDGET_USD: '12.5' }).MEMBER_MONTHLY_BUDGET_USD).toBe(12.5);
    expect(() => parseEnv({ ...VALID, MEMBER_MONTHLY_BUDGET_USD: '0' })).toThrow(/MEMBER_MONTHLY_BUDGET_USD/);
  });

  it('reads the daily web search cap: default 50, 0 turns it off, a negative, fractional or too large value is rejected', () => {
    expect(parseEnv({ ...VALID }).WEB_SEARCH_DAILY_PER_USER).toBe(50);
    expect(parseEnv({ ...VALID, WEB_SEARCH_DAILY_PER_USER: '' }).WEB_SEARCH_DAILY_PER_USER).toBe(50);
    expect(parseEnv({ ...VALID, WEB_SEARCH_DAILY_PER_USER: '0' }).WEB_SEARCH_DAILY_PER_USER).toBe(0);
    expect(parseEnv({ ...VALID, WEB_SEARCH_DAILY_PER_USER: '1000' }).WEB_SEARCH_DAILY_PER_USER).toBe(1000);
    expect(() => parseEnv({ ...VALID, WEB_SEARCH_DAILY_PER_USER: '-1' })).toThrow(/WEB_SEARCH_DAILY_PER_USER: must be at least 0/);
    expect(() => parseEnv({ ...VALID, WEB_SEARCH_DAILY_PER_USER: '1001' })).toThrow(/WEB_SEARCH_DAILY_PER_USER: must be at most 1000/);
    expect(() => parseEnv({ ...VALID, WEB_SEARCH_DAILY_PER_USER: '2.5' })).toThrow(/WEB_SEARCH_DAILY_PER_USER: must be a whole number/);
  });

  it('caps the exec pool at 150 USD and the member pool at 50 USD', () => {
    expect(parseEnv({ ...VALID, MONTHLY_BUDGET_USD: '150' }).MONTHLY_BUDGET_USD).toBe(150);
    expect(parseEnv({ ...VALID, MEMBER_MONTHLY_BUDGET_USD: '50' }).MEMBER_MONTHLY_BUDGET_USD).toBe(50);
    expect(() => parseEnv({ ...VALID, MONTHLY_BUDGET_USD: '151' })).toThrow(/MONTHLY_BUDGET_USD: must be at most 150/);
    expect(() => parseEnv({ ...VALID, MEMBER_MONTHLY_BUDGET_USD: '51' })).toThrow(/MEMBER_MONTHLY_BUDGET_USD: must be at most 50/);
  });

  it('reads RAIS_DETAILS as on or off, leaves it unset when empty and refuses anything else', () => {
    expect(parseEnv({ ...VALID, RAIS_DETAILS: 'off' }).RAIS_DETAILS).toBe('off');
    expect(parseEnv({ ...VALID, RAIS_DETAILS: 'on' }).RAIS_DETAILS).toBe('on');
    expect(parseEnv(VALID).RAIS_DETAILS).toBeUndefined();
    expect(parseEnv({ ...VALID, RAIS_DETAILS: '' }).RAIS_DETAILS).toBeUndefined();
    expect(() => parseEnv({ ...VALID, RAIS_DETAILS: 'false' })).toThrow(/RAIS_DETAILS: must be on or off/);
  });

  it('reads the optional values', () => {
    const env = parseEnv({ ...VALID, MONTHLY_BUDGET_USD: '12.5', MODEL_DEFAULT: 'claude-sonnet-5-5', MODEL_STRONG: 'claude-sonnet-5-5', LOG_LEVEL: 'debug' });
    expect(env).toMatchObject({ MONTHLY_BUDGET_USD: 12.5, MODEL_DEFAULT: 'claude-sonnet-5-5', MODEL_STRONG: 'claude-sonnet-5-5', LOG_LEVEL: 'debug' });
  });

  it('accepts only model ids of the price table, naming the rule and not the value', () => {
    for (const variable of ['MODEL_DEFAULT', 'MODEL_STRONG']) {
      let message = '';
      try {
        parseEnv({ ...VALID, [variable]: 'claude-opus-unpriced-9' });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toBe(`invalid environment: ${variable}: must be a model id from the price table (claude-haiku-5-5, claude-sonnet-5-5, claude-sonnet-5-6)`);
      expect(message).not.toContain('claude-opus-unpriced-9');
    }
  });

  it('names the rule and never the value', () => {
    const secret = 'sk-not-valid with spaces inside it';
    let message = '';
    try {
      parseEnv({ ...VALID, ANTHROPIC_API_KEY: secret, GROUP_CHAT_ID: '777777', MONTHLY_BUDGET_USD: '-3' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('ANTHROPIC_API_KEY');
    expect(message).toContain('GROUP_CHAT_ID');
    expect(message).toContain('MONTHLY_BUDGET_USD');
    expect(message).not.toContain(secret);
    expect(message).not.toContain('777777');
  });

  it('requires every key', () => {
    expect(() => parseEnv({})).toThrow(
      /LINEAR_API_KEY: at least one Linear API key is required.*BOT_TOKEN: is required.*ANTHROPIC_API_KEY: is required/,
    );
  });
});

describe('linear workspaces', () => {
  it('reads the legacy key as label MAIN', () => {
    expect(parseEnv(VALID).linearWorkspaces).toEqual([{ label: 'MAIN', apiKey: VALID.LINEAR_API_KEY }]);
  });

  it('reads labelled keys and sorts them by label', () => {
    const env = parseEnv({
      ...VALID,
      LINEAR_API_KEY: '',
      LINEAR_API_KEY_OPS: 'ops-linear-key-000000000000',
      LINEAR_API_KEY_IT: 'it-linear-key-0000000000000',
    });
    expect(env.linearWorkspaces).toEqual([
      { label: 'IT', apiKey: 'it-linear-key-0000000000000' },
      { label: 'OPS', apiKey: 'ops-linear-key-000000000000' },
    ]);
  });

  it('rejects the legacy key and LINEAR_API_KEY_MAIN together, never echoing a value', () => {
    const mainKey = 'main-linear-key-000000000000';
    let message = '';
    try {
      parseEnv({ ...VALID, LINEAR_API_KEY_MAIN: mainKey });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('LINEAR_API_KEY: cannot be set together with LINEAR_API_KEY_MAIN');
    expect(message).not.toContain(mainKey);
  });

  it('requires at least one Linear key', () => {
    expect(() => parseEnv({ ...VALID, LINEAR_API_KEY: '' })).toThrow(
      /invalid environment: LINEAR_API_KEY: at least one Linear API key is required/,
    );
  });

  it('rejects a label outside 1 to 20 characters of A-Z, 0-9 and _, never echoing a value', () => {
    const key = 'lin_api_secret_value_123456789';
    let message = '';
    try {
      parseEnv({ ...VALID, LINEAR_API_KEY: '', LINEAR_API_KEY_bad_label_: key });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain(
      'LINEAR_API_KEY_bad_label_: label must be 1 to 20 characters of A-Z, 0-9 and _',
    );
    expect(message).not.toContain(key);
  });

  it('names the variable and rule for a malformed key, never the value', () => {
    const key = 'has spaces and is long enough 1234567890';
    let message = '';
    try {
      parseEnv({ ...VALID, LINEAR_API_KEY: '', LINEAR_API_KEY_IT: key });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('LINEAR_API_KEY_IT: must be a Linear API key without spaces');
    expect(message).not.toContain(key);
  });
});

describe('morning brief configuration', () => {
  it('fills the defaults when nothing is set', () => {
    const env = parseEnv(VALID);
    expect(env.BRIEF_TELEGRAM_ID).toBeUndefined();
    expect(env.BRIEF_HOUR).toBe(8);
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GITHUB_REPOS).toBeUndefined();
    expect(env.HEALTH_URLS).toEqual([]);
    expect(env.HEALTH_FILES).toEqual([]);
  });

  it('reads the brief id and hour', () => {
    const env = parseEnv({ ...VALID, BRIEF_TELEGRAM_ID: '7001', BRIEF_HOUR: '0' });
    expect(env.BRIEF_TELEGRAM_ID).toBe(7001);
    expect(env.BRIEF_HOUR).toBe(0);
    expect(parseEnv({ ...VALID, BRIEF_HOUR: '23' }).BRIEF_HOUR).toBe(23);
  });

  it('rejects a malformed brief id, naming the rule and not the value', () => {
    for (const value of ['0', '-5', 'abc']) {
      let message = '';
      try {
        parseEnv({ ...VALID, BRIEF_TELEGRAM_ID: value });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toBe('invalid environment: BRIEF_TELEGRAM_ID: must be a positive whole number');
      expect(message).not.toContain(value);
    }
  });

  it('rejects a malformed hour, naming the rule and not the value', () => {
    for (const value of ['24', '-1', 'abc']) {
      let message = '';
      try {
        parseEnv({ ...VALID, BRIEF_HOUR: value });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message).toBe('invalid environment: BRIEF_HOUR: must be a whole number from 0 to 23');
      expect(message).not.toContain(value);
    }
  });

  it('accepts a plain https admin URL and rejects every other form, never echoing the value', () => {
    expect(parseEnv({ ...VALID, VERIFY_ADMIN_BASE_URL: 'https://verify.example.org/admin' }).VERIFY_ADMIN_BASE_URL).toBe('https://verify.example.org/admin');
    for (const bad of [
      'http://verify.example.org',
      'https://user:secret@verify.example.org',
      'https://verify.example.org/?token=secret',
      'https://verify.example.org/#secret',
      'https://verify.example.org?',
      'https://verify.example.org/a b',
      'ftp://verify.example.org',
      'not a url',
    ]) {
      let message = '';
      try {
        parseEnv({ ...VALID, VERIFY_ADMIN_BASE_URL: bad });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('invalid environment: VERIFY_ADMIN_BASE_URL: must be an https:// URL without credentials, query or fragment');
    }
  });

  it('defaults APPLICATION_BASELINE_LIMIT to 1000 and accepts whole numbers from 1 to 100000', () => {
    expect(parseEnv(VALID).APPLICATION_BASELINE_LIMIT).toBe(1000);
    expect(parseEnv({ ...VALID, APPLICATION_BASELINE_LIMIT: '' }).APPLICATION_BASELINE_LIMIT).toBe(1000);
    expect(parseEnv({ ...VALID, APPLICATION_BASELINE_LIMIT: '1' }).APPLICATION_BASELINE_LIMIT).toBe(1);
    expect(parseEnv({ ...VALID, APPLICATION_BASELINE_LIMIT: '2500' }).APPLICATION_BASELINE_LIMIT).toBe(2500);
    expect(parseEnv({ ...VALID, APPLICATION_BASELINE_LIMIT: '100000' }).APPLICATION_BASELINE_LIMIT).toBe(100000);
  });

  it('rejects an invalid APPLICATION_BASELINE_LIMIT naming the variable, not the value', () => {
    for (const bad of ['0', '-5', '100001', '1.5', '1e3', 'many', '1000000']) {
      let message = '';
      try {
        parseEnv({ ...VALID, APPLICATION_BASELINE_LIMIT: bad });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('invalid environment: APPLICATION_BASELINE_LIMIT: must be a whole number from 1 to 100000');
    }
  });

  it('reads GitHub repositories only when both variables are set', () => {
    const env = parseEnv({
      ...VALID,
      GITHUB_TOKEN: 'ghp_not_a_real_token_000000',
      GITHUB_REPOS: 'owner/one, owner/two',
    });
    expect(env.GITHUB_TOKEN).toBe('ghp_not_a_real_token_000000');
    expect(env.GITHUB_REPOS).toEqual(['owner/one', 'owner/two']);
  });

  it('rejects a GitHub token without repositories and repositories without a token', () => {
    expect(() => parseEnv({ ...VALID, GITHUB_TOKEN: 'a'.repeat(30) })).toThrow(
      'invalid environment: GITHUB_TOKEN and GITHUB_REPOS must be set together or both left unset',
    );
    expect(() => parseEnv({ ...VALID, GITHUB_REPOS: 'owner/repo' })).toThrow(
      'invalid environment: GITHUB_TOKEN and GITHUB_REPOS must be set together or both left unset',
    );
  });

  it('rejects a malformed repository and more than 20, never echoing a value', () => {
    let message = '';
    try {
      parseEnv({ ...VALID, GITHUB_TOKEN: 'a'.repeat(30), GITHUB_REPOS: 'not a repo' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('GITHUB_REPOS');
    expect(message).toContain('must be an owner/repo entry');
    expect(message).not.toContain('not a repo');

    const many = Array.from({ length: 21 }, (_, index) => `owner/repo-${index}`).join(',');
    expect(() => parseEnv({ ...VALID, GITHUB_TOKEN: 'a'.repeat(30), GITHUB_REPOS: many })).toThrow(
      'must list at most 20 owner/repo entries',
    );
  });

  it('rejects a GitHub token with spaces, never echoing it', () => {
    const token = 'ghp has spaces inside it';
    let message = '';
    try {
      parseEnv({ ...VALID, GITHUB_TOKEN: token, GITHUB_REPOS: 'owner/repo' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('GITHUB_TOKEN');
    expect(message).toContain('must be a GitHub token without spaces');
    expect(message).not.toContain(token);
  });

  it('reads health URLs and files', () => {
    const env = parseEnv({
      ...VALID,
      HEALTH_URLS: 'https://verify.example/health, https://db.example',
      HEALTH_FILES: '/var/backups/uzsu-postgres@26, /srv/db@2',
    });
    expect(env.HEALTH_URLS).toEqual(['https://verify.example/health', 'https://db.example']);
    expect(env.HEALTH_FILES).toEqual([
      { path: '/var/backups/uzsu-postgres', maxHours: 26 },
      { path: '/srv/db', maxHours: 2 },
    ]);
  });

  it('rejects non-https URLs, relative files and over-long lists, never echoing a value', () => {
    const badUrl = 'http://plain.example';
    let message = '';
    try {
      parseEnv({ ...VALID, HEALTH_URLS: badUrl });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('HEALTH_URLS');
    expect(message).toContain('must be an https:// URL without spaces');
    expect(message).not.toContain(badUrl);

    const badFile = 'backups@26';
    expect(() => parseEnv({ ...VALID, HEALTH_FILES: badFile })).toThrow('must be an absolute path, then @, then the max age in whole hours');

    const manyUrls = Array.from({ length: 11 }, (_, index) => `https://host-${index}.example`).join(',');
    expect(() => parseEnv({ ...VALID, HEALTH_URLS: manyUrls })).toThrow('must list at most 10 https:// URLs');

    const manyFiles = Array.from({ length: 11 }, (_, index) => `/srv/file-${index}@2`).join(',');
    expect(() => parseEnv({ ...VALID, HEALTH_FILES: manyFiles })).toThrow('must list at most 10 entries');
  });
});

describe('DEBUG', () => {
  it('refuses to start whenever it is set, naming the rule and not the value', () => {
    for (const value of ['prisma:client', '*', 'client', ':client', 'grammy*', 'express:*', 'vite', '*,-prisma*,-grammy*']) {
      let message = '';
      try {
        parseEnv({ ...VALID, DEBUG: value });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message, value).toBe('invalid environment: DEBUG: must be unset; the debug output of Prisma and grammY prints message content outside the logger');
    }
  });

  it('starts with DEBUG unset or blank', () => {
    expect(() => parseEnv(VALID)).not.toThrow();
    expect(() => parseEnv({ ...VALID, DEBUG: '' })).not.toThrow();
    expect(() => parseEnv({ ...VALID, DEBUG: ' ' })).not.toThrow();
  });
});

describe('Notion knowledge', () => {
  it('is optional', () => {
    expect(parseEnv(VALID).NOTION_TOKEN).toBeUndefined();
  });

  it('reads a token', () => {
    const token = 'ntn_not_a_real_notion_token_0000';
    expect(parseEnv({ ...VALID, NOTION_TOKEN: token })).toMatchObject({ NOTION_TOKEN: token });
  });

  it('has no sync hour setting any more', () => {
    expect(parseEnv({ ...VALID, NOTION_SYNC_HOUR: '24' })).not.toHaveProperty('NOTION_SYNC_HOUR');
  });

  it('names the rule and never the value', () => {
    const badToken = 'not a token with spaces';
    let message = '';
    try {
      parseEnv({ ...VALID, NOTION_TOKEN: badToken });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('NOTION_TOKEN');
    expect(message).toContain('must be a Notion token without spaces');
    expect(message).not.toContain(badToken);
  });

  it('treats an empty variable as unset', () => {
    expect(parseEnv({ ...VALID, NOTION_TOKEN: '' }).NOTION_TOKEN).toBeUndefined();
  });
});

describe('Notion workspaces', () => {
  const de = 'ntn_not_a_real_germany_token_00';
  const uk = 'ntn_not_a_real_uk_token_0000000';

  it('has none without a token, so every Notion feature stays off', () => {
    expect(parseEnv(VALID).notionWorkspaces).toEqual([]);
  });

  it('reads the Germany token alone', () => {
    expect(parseEnv({ ...VALID, NOTION_TOKEN_DE: de }).notionWorkspaces).toEqual([{ workspace: 'DE', token: de }]);
  });

  it('reads the UK token alone', () => {
    expect(parseEnv({ ...VALID, NOTION_TOKEN_UK: uk }).notionWorkspaces).toEqual([{ workspace: 'UK', token: uk }]);
  });

  it('reads both, Germany first', () => {
    expect(parseEnv({ ...VALID, NOTION_TOKEN_UK: uk, NOTION_TOKEN_DE: de }).notionWorkspaces).toEqual([
      { workspace: 'DE', token: de },
      { workspace: 'UK', token: uk },
    ]);
  });

  it('reads the legacy NOTION_TOKEN as Germany, and keeps UK next to it', () => {
    expect(parseEnv({ ...VALID, NOTION_TOKEN: de }).notionWorkspaces).toEqual([{ workspace: 'DE', token: de }]);
    expect(parseEnv({ ...VALID, NOTION_TOKEN: de, NOTION_TOKEN_UK: uk }).notionWorkspaces.map((entry) => entry.workspace)).toEqual(['DE', 'UK']);
  });

  it('refuses the legacy token together with NOTION_TOKEN_DE, naming both variables and no value', () => {
    let message = '';
    try {
      parseEnv({ ...VALID, NOTION_TOKEN: de, NOTION_TOKEN_DE: uk });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      message = (error as Error).message;
    }
    expect(message).toContain('NOTION_TOKEN');
    expect(message).toContain('NOTION_TOKEN_DE');
    expect(message).not.toContain(de);
    expect(message).not.toContain(uk);
  });

  it('names the rule and never the value of a bad UK token', () => {
    const bad = 'not a token with spaces';
    expect(() => parseEnv({ ...VALID, NOTION_TOKEN_UK: bad })).toThrow(/NOTION_TOKEN_UK: must be a Notion token without spaces/);
    expect(() => parseEnv({ ...VALID, NOTION_TOKEN_UK: bad })).not.toThrow(bad);
  });

  it('reads the answer page host as a bare host from a bare host or an https address, and leaves both unset by default', () => {
    expect(parseEnv({ ...VALID }).RAIS_PAGES_ORIGIN).toBeUndefined();
    expect(parseEnv({ ...VALID }).RAIS_WEBAPP_SHORTNAME).toBeUndefined();
    expect(parseEnv({ ...VALID, RAIS_PAGES_ORIGIN: 'rais.example.org' }).RAIS_PAGES_ORIGIN).toBe('rais.example.org');
    expect(parseEnv({ ...VALID, RAIS_PAGES_ORIGIN: ' https://rais.example.org/ ' }).RAIS_PAGES_ORIGIN).toBe('rais.example.org');
    expect(parseEnv({ ...VALID, RAIS_PAGES_ORIGIN: '' }).RAIS_PAGES_ORIGIN).toBeUndefined();
  });

  it('refuses an answer page host with a path, a scheme other than https or spaces, and a bad Mini App short name', () => {
    for (const bad of ['http://rais.example.org', 'rais.example.org/pages', 'rais', 'rais example.org']) {
      expect(() => parseEnv({ ...VALID, RAIS_PAGES_ORIGIN: bad }), bad).toThrow(/RAIS_PAGES_ORIGIN/);
    }
    expect(parseEnv({ ...VALID, RAIS_WEBAPP_SHORTNAME: 'rais_App1' }).RAIS_WEBAPP_SHORTNAME).toBe('rais_App1');
    for (const bad of ['ab', 'has-dash', 'x'.repeat(31)]) {
      expect(() => parseEnv({ ...VALID, RAIS_WEBAPP_SHORTNAME: bad }), bad).toThrow(/RAIS_WEBAPP_SHORTNAME/);
    }
  });
});
