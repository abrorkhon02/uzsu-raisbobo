import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv } from '../../../src/config';
import { loadDepartments, parseDepartments } from '../../../src/reminders/departments';

const GOOD_ENV = {
  BOT_TOKEN: '123456:TEST-TOKEN-NOT-A-REAL-TELEGRAM-TOKEN',
  ANTHROPIC_API_KEY: 'sk-ant-test-not-a-real-key-0000',
  DATABASE_URL: 'postgresql://raisbobo:secret@127.0.0.1:5432/raisbobo?schema=public',
  GROUP_CHAT_ID: '-1001000000300',
  LINEAR_API_KEY: 'lin_api_test_not_a_real_key',
};

describe('the reminder variables of the environment', () => {
  it('applies the defaults: done state In Review, reminder hour 9', () => {
    const env = parseEnv(GOOD_ENV);
    expect(env.DONE_STATE_NAME).toBe('In Review');
    expect(env.REMINDER_HOUR).toBe(9);
  });

  it('treats variables left empty, as in .env.example, as not set', () => {
    const env = parseEnv({ ...GOOD_ENV, DONE_STATE_NAME: '', REMINDER_HOUR: '' });
    expect(env.DONE_STATE_NAME).toBe('In Review');
    expect(env.REMINDER_HOUR).toBe(9);
  });

  it('reads the variables', () => {
    const env = parseEnv({ ...GOOD_ENV, DONE_STATE_NAME: 'Ready for QA', REMINDER_HOUR: '7' });
    expect(env).toMatchObject({ DONE_STATE_NAME: 'Ready for QA', REMINDER_HOUR: 7 });
    expect(parseEnv({ ...GOOD_ENV, REMINDER_HOUR: '19' }).REMINDER_HOUR).toBe(19);
  });

  it('rejects a reminder hour outside the day', () => {
    expect(() => parseEnv({ ...GOOD_ENV, REMINDER_HOUR: '20' })).toThrow(/REMINDER_HOUR/);
    expect(() => parseEnv({ ...GOOD_ENV, REMINDER_HOUR: '-1' })).toThrow(/REMINDER_HOUR/);
    expect(() => parseEnv({ ...GOOD_ENV, REMINDER_HOUR: '9.5' })).toThrow(/REMINDER_HOUR/);
    expect(() => parseEnv({ ...GOOD_ENV, REMINDER_HOUR: 'nine' })).toThrow(/REMINDER_HOUR/);
  });

  it('rejects a done state name longer than 64 characters, without echoing it', () => {
    const name = 'x'.repeat(65);
    expect(() => parseEnv({ ...GOOD_ENV, DONE_STATE_NAME: name })).toThrow(/DONE_STATE_NAME/);
    try {
      parseEnv({ ...GOOD_ENV, DONE_STATE_NAME: name });
    } catch (error) {
      expect((error as Error).message).not.toContain(name);
    }
  });
});

describe('parseDepartments', () => {
  const ops = { key: 'ops', name: 'Operations', emoji: '🛠', topicId: 11, members: ['amina@example.org'] };
  const finance = { key: 'finance', name: 'Finance', emoji: '💶', topicId: 12, members: ['dilnoza@example.org'] };
  const valid = { chatId: -1001000000300, departments: [ops, finance] };
  /** What the form for one group stands for: no label rule and no leadership group; without a workspace it shows no task. */
  const oneGroup = { groups: [{ chatId: -1001000000300, boards: [], departments: [ops, finance], leadershipFor: [], byLabel: false }], leadership: {} };

  it('accepts a valid file', () => {
    expect(parseDepartments(valid)).toEqual(oneGroup);
    expect(parseDepartments({ ...valid, workspace: 'DE_IT' })).toEqual({ ...oneGroup, groups: [{ ...oneGroup.groups[0], boards: [{ workspace: 'DE_IT' }] }] });
  });

  it('requires the chat id to equal GROUP_CHAT_ID when it is given', () => {
    expect(parseDepartments(valid, -1001000000300)).toEqual(oneGroup);
    expect(() => parseDepartments(valid, -1001000000999)).toThrow(/chatId must equal GROUP_CHAT_ID/);
  });

  it.each([
    ['a chat id that is not a group', { ...valid, chatId: 5 }],
    ['no departments', { ...valid, departments: [] }],
    ['an unknown field', { ...valid, extra: true }],
    ['a department without members', { ...valid, departments: [{ ...ops, members: [] }] }],
    ['a member that is not an email', { ...valid, departments: [{ ...ops, members: ['amina'] }] }],
    ['a topic id of zero', { ...valid, departments: [{ ...ops, topicId: 0 }] }],
    ['a topic id as text', { ...valid, departments: [{ ...ops, topicId: '11' }] }],
    ['a key with capitals', { ...valid, departments: [{ ...ops, key: 'Ops' }] }],
    ['an empty name', { ...valid, departments: [{ ...ops, name: ' ' }] }],
    ['a key used twice', { ...valid, departments: [ops, { ...finance, key: 'ops' }] }],
    ['a topic used twice', { ...valid, departments: [ops, { ...finance, topicId: 11 }] }],
    ['a member in two departments, in another case', { ...valid, departments: [ops, { ...finance, members: ['AMINA@example.org'] }] }],
    ['a member twice in one department', { ...valid, departments: [{ ...ops, members: ['amina@example.org', 'Amina@example.org'] }] }],
  ])('rejects %s', (_label, raw) => {
    expect(() => parseDepartments(raw)).toThrow(ConfigError);
  });

  it('does not echo a value', () => {
    try {
      parseDepartments({ ...valid, departments: [{ ...ops, members: ['secret-not-an-email'] }] });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain('secret-not-an-email');
    }
  });
});

describe('loadDepartments', () => {
  const dir = mkdtempSync(join(tmpdir(), 'departments-'));

  it('returns null when the file does not exist: the reminder features are off', () => {
    expect(loadDepartments(-1001, [-1001], join(dir, 'absent.json'))).toBeNull();
  });

  it('reads a valid file for the same group', () => {
    const path = join(dir, 'ok.json');
    writeFileSync(
      path,
      JSON.stringify({ chatId: -1001, departments: [{ key: 'ops', name: 'Ops', emoji: 'x', topicId: 2, members: ['a@example.org'] }] }),
    );
    expect(loadDepartments(-1001, [-1001], path)?.groups.map(({ chatId }) => chatId)).toEqual([-1001]);
  });

  it('refuses a file for another group, a broken file and an invalid one', () => {
    const path = join(dir, 'broken.json');
    writeFileSync(path, JSON.stringify({ chatId: -1002, departments: [{ key: 'ops', name: 'Ops', emoji: 'x', topicId: 2, members: ['a@example.org'] }] }));
    expect(() => loadDepartments(-1001, [-1001], path)).toThrow(/chatId must equal GROUP_CHAT_ID/);
    writeFileSync(path, '{ not json');
    expect(() => loadDepartments(-1001, [-1001], path)).toThrow(/not valid JSON/);
    writeFileSync(path, '{"chatId": -1001, "departments": []}');
    expect(() => loadDepartments(-1001, [-1001], path)).toThrow(ConfigError);
  });

  it('refuses settings that could show a task to the wrong people', () => {
    const path = join(dir, 'audience.json');
    const load = (settings: unknown, register: number[]) => {
      writeFileSync(path, JSON.stringify(settings));
      return () => loadDepartments(-1001, register, path);
    };
    const exec = {
      chatId: -1001,
      boards: [{ workspace: 'DE_IT', team: 'UZSP' }],
      departments: [{ key: 'ops', name: 'Ops', emoji: 'x', topicId: 2, members: ['a@example.org'] }],
    };
    const single = { chatId: -1002, boards: [{ workspace: 'DE_OPS', team: 'DEOP' }], topic: { key: 'field', name: 'Task Mgmt', topicId: 3 } };

    expect(load({ groups: [exec, single] }, [-1001, -1002])).toThrow(
      new ConfigError('config/departments.json: a group with one topic for all its tasks is not supported yet'),
    );
    expect(load({ groups: [exec], leadership: { DE: { chatId: -1001 } } }, [-1001])).toThrow(
      new ConfigError('config/departments.json: leadership.DE.chatId: must not be one of the groups'),
    );
    expect(load({ groups: [exec], leadership: { DE: { chatId: -1003 } } }, [-1001])).toThrow(
      new ConfigError('config/departments.json: every chatId must be a group of the access register'),
    );
  });
});
