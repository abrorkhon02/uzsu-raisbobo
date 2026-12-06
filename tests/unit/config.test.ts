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
      MONTHLY_BUDGET_USD: 32,
      MODEL_DEFAULT: 'claude-haiku-5-5',
      MODEL_STRONG: 'claude-sonnet-5-5',
      LOG_LEVEL: 'info',
    });
  });

  it('treats empty variables as unset', () => {
    expect(parseEnv({ ...VALID, MONTHLY_BUDGET_USD: '', MODEL_DEFAULT: ' ' }).MONTHLY_BUDGET_USD).toBe(32);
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
      expect(message).toBe(`invalid environment: ${variable}: must be a model id from the price table (claude-haiku-5-5, claude-sonnet-5-5)`);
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
