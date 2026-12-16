import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config';
import { loadKnowledge, loadMemberKnowledge, loadPeople, parsePeople } from '../../src/people';

const AMINA = { name: 'Amina', telegramId: 7001, telegramUsername: 'aminak', linearEmail: 'amina@uzsu.example' };

describe('people.json', () => {
  it('looks people up by Telegram id, name in any case and email', () => {
    const people = parsePeople(JSON.stringify([AMINA, { name: 'Bek  Nazarov', telegramId: 7002, linearEmail: 'bek@uzsu.example' }]));
    expect(people.byTelegramId(7001)?.name).toBe('Amina');
    expect(people.byPersonName(' bek nazarov ')?.telegramId).toBe(7002);
    expect(people.byEmail('AMINA@uzsu.example')?.name).toBe('Amina');
    expect(people.byTelegramId(9999)).toBeUndefined();
  });

  it('rejects duplicates, bad fields and bad JSON without echoing values', () => {
    expect(() => parsePeople('not json')).toThrow(ConfigError);
    expect(() => parsePeople(JSON.stringify([AMINA, { ...AMINA, name: 'Other' }]))).toThrow(/1\.telegramId: is listed twice/);
    for (const name of ['RaisBobo (bot)', 'Amina, Telegram name "x"', 'unregistered "x"', 'Raisbobo', 'Amina（Р）']) {
      expect(() => parsePeople(JSON.stringify([{ ...AMINA, name }]))).toThrow(/0\.name: name must/);
    }
    expect(parsePeople(JSON.stringify([{ ...AMINA, name: 'Amina Karimova' }])).byPersonName('amina karimova')?.telegramId).toBe(AMINA.telegramId);
    expect(() => parsePeople(JSON.stringify([AMINA, { ...AMINA, telegramId: 1, name: 'AMINA' }]))).toThrow(/1\.name: is listed twice/);
    let message = '';
    try {
      parsePeople(JSON.stringify([{ ...AMINA, linearEmail: 'secret-not-an-email' }]));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/linearEmail must be an email address/);
    expect(message).not.toContain('secret-not-an-email');
    expect(() => parsePeople('[]')).toThrow(/at least one person/);
  });

  it('is required, while knowledge.md is optional', () => {
    const dir = mkdtempSync(join(tmpdir(), 'raisbobo-'));
    expect(() => loadPeople(join(dir, 'people.json'))).toThrow(/is missing/);
    expect(loadKnowledge(join(dir, 'knowledge.md'))).toBeNull();
    writeFileSync(join(dir, 'knowledge.md'), '  \n');
    expect(loadKnowledge(join(dir, 'knowledge.md'))).toBeNull();
    writeFileSync(join(dir, 'knowledge.md'), '# UzSU\nFounded in Berlin.\n');
    expect(loadKnowledge(join(dir, 'knowledge.md'))).toBe('# UzSU\nFounded in Berlin.');
  });

  it('reads the member fact sheet from its own file, optional and separate from the exec one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'raisbobo-'));
    expect(loadMemberKnowledge(join(dir, 'knowledge.members.md'))).toBeNull();
    writeFileSync(join(dir, 'knowledge.md'), 'Exec only.');
    expect(loadMemberKnowledge(join(dir, 'knowledge.members.md'))).toBeNull();
    writeFileSync(join(dir, 'knowledge.members.md'), '  Public facts.\n');
    expect(loadMemberKnowledge(join(dir, 'knowledge.members.md'))).toBe('Public facts.');
    expect(loadKnowledge(join(dir, 'knowledge.md'))).toBe('Exec only.');
  });

  it('accepts the committed example', () => {
    expect(loadPeople('config/people.example.json').all.length).toBeGreaterThan(0);
  });
});
