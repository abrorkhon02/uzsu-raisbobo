import { describe, expect, it } from 'vitest';
import { matchByName, namesMatch, parseInvitee } from '../../src/calendar/invitees';
import type { RegisterCountry } from '../../src/store/types';

const entry = (name: string, country: RegisterCountry | null = null) => ({ name, country });
const names = (people: readonly { name: string }[]): string[] => people.map((person) => person.name);

describe('namesMatch', () => {
  it('matches a register first name inside a given full name', () => {
    expect(namesMatch('Samira Sabirova', 'Samira')).toBe(true);
  });

  it('does not match a register full name that differs in a word', () => {
    expect(namesMatch('Samira Sabirova', 'Samira Kadyrova')).toBe(false);
  });

  it('matches a given first name inside a register full name', () => {
    expect(namesMatch('Samira', 'Samira Kadyrova')).toBe(true);
  });

  it('ignores case and diacritics', () => {
    expect(namesMatch('ŞIRIN', 'Şirin')).toBe(true);
    expect(namesMatch('Şirin', 'sirin')).toBe(true);
  });

  it('matches whole words only, not a prefix', () => {
    expect(namesMatch('Sam', 'Samira')).toBe(false);
  });
});

describe('matchByName', () => {
  const register = [entry('Samira', 'UK'), entry('Samira Kadyrova', 'UK'), entry('Oyat', 'UK')];

  it('leaves one person for a full name whose first name is an entry', () => {
    expect(names(matchByName('Samira Sabirova', register, null))).toEqual(['Samira']);
  });

  it('leaves both candidates for a bare first name', () => {
    expect(names(matchByName('Samira', register, 'UK'))).toEqual(['Samira', 'Samira Kadyrova']);
  });

  it('prefers the exact entry when the other match is only part of the given name', () => {
    expect(names(matchByName('Samira Kadyrova', register, null))).toEqual(['Samira Kadyrova']);
  });

  it('narrows several matches to the branch of the chat', () => {
    const people = [entry('Marjona', 'UK'), entry('Marjona Ergasheva', null)];
    expect(names(matchByName('Marjona', people, 'UK'))).toEqual(['Marjona']);
  });

  it('keeps every match when none is of the branch', () => {
    const people = [entry('Marjona', 'UK'), entry('Marjona Ergasheva', null)];
    expect(names(matchByName('Marjona', people, 'DE'))).toEqual(['Marjona', 'Marjona Ergasheva']);
  });
});

describe('parseInvitee', () => {
  it('reads each kind of entry', () => {
    expect(parseInvitee(' anna@example.com ')).toEqual({ ok: true, entry: { kind: 'email', email: 'anna@example.com' } });
    expect(parseInvitee('Me')).toEqual({ ok: true, entry: { kind: 'me' } });
    expect(parseInvitee('@some_user')).toEqual({ ok: true, entry: { kind: 'username', username: 'some_user' } });
    expect(parseInvitee('group: uk Leadership')).toEqual({ ok: true, entry: { kind: 'group', branch: 'UK' } });
    expect(parseInvitee('chat:Star Room')).toEqual({ ok: true, entry: { kind: 'chat', chat: 'Star Room' } });
    expect(parseInvitee('Lola Nazarova')).toEqual({ ok: true, entry: { kind: 'name', name: 'Lola Nazarova' } });
  });

  it('refuses an unknown group and an entry with no letters', () => {
    expect(parseInvitee('group:Finance')).toEqual({ ok: false, problem: '"group:Finance" is not a known group. Groups are "group:UK leadership" and "group:DE leadership".' });
    expect(parseInvitee('--')).toEqual({ ok: false, problem: '"--" is not a name, an email address or a @username.' });
  });
});
