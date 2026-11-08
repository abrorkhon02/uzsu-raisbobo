import { describe, expect, it } from 'vitest';
import { ConfigError, debugEnablesLeakingNamespaces, parseEnv } from '../../src/config';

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
    expect(() => parseEnv({})).toThrow(/BOT_TOKEN: is required.*ANTHROPIC_API_KEY: is required.*LINEAR_API_KEY: is required/);
  });
});

describe('DEBUG', () => {
  it('refuses to start when it turns on Prisma, grammY or every namespace, naming the rule and not the value', () => {
    for (const value of ['prisma:client', '*', 'grammy*', 'prisma*', 'grammy:bot', 'express,prisma:engine', 'other *', 'p*', '*:client', '*,-prisma*,-grammy*', 'PRISMA:CLIENT']) {
      let message = '';
      try {
        parseEnv({ ...VALID, DEBUG: value });
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        message = (error as Error).message;
      }
      expect(message, value).toBe('invalid environment: DEBUG: must not enable the prisma, grammy or * debug namespaces; they print message content outside the logger');
    }
  });

  it('allows other namespaces, exclusions only, and no DEBUG at all', () => {
    for (const value of ['express:*', 'vite', '-prisma*', 'myapp:worker,-grammy*']) {
      expect(debugEnablesLeakingNamespaces(value), value).toBe(false);
      expect(() => parseEnv({ ...VALID, DEBUG: value })).not.toThrow();
    }
    expect(() => parseEnv(VALID)).not.toThrow();
    expect(() => parseEnv({ ...VALID, DEBUG: ' ' })).not.toThrow();
  });
});
