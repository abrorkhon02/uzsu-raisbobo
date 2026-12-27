import { describe, expect, it } from 'vitest';
import { matchByName, namesMatch, parseInvitee, resolveInvitees, INVITEE_REGISTER_SCAN, type InviteeContext } from '../../src/calendar/invitees';
import type { RegisterCountry, RegisterPerson } from '../../src/store/types';
import { MemoryStore } from '../helpers/memoryStore';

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

  it('treats a name with any apostrophe variant and without one as the same word', () => {
    expect(namesMatch("O'tkir", 'Oʻtkir')).toBe(true);
    expect(namesMatch('Otkir', 'O’tkir')).toBe(true);
    expect(namesMatch('Oʼtkir Valiyev', 'O`tkir')).toBe(true);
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

  it('drops a part-name match of the chat branch when entries hold the whole given name', () => {
    const people = [entry('Samira', 'UK'), entry('Samira Kadyrova', 'DE'), entry('Samira Kadyrova Alieva', 'DE')];
    expect(names(matchByName('Samira Kadyrova', people, 'UK'))).toEqual(['Samira Kadyrova', 'Samira Kadyrova Alieva']);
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

describe('resolveInvitees', () => {
  const NOW = new Date('2026-12-01T10:00:00.000Z');
  const ASKER = 5_100_000_001;
  const privateAsk: InviteeContext = { askerTelegramId: ASKER, chatId: ASKER, privateChat: true, chatBranch: null, teamChats: [], showEmails: false };

  it('looks up the branch of an asker who is not in the register once for several names', async () => {
    const store = new MemoryStore();
    await store.insertRegisterPerson({ name: 'Timur', email: 'timur@example.org', source: 'people', now: NOW });
    await store.insertRegisterPerson({ name: 'Lola', email: 'lola@example.org', source: 'people', now: NOW });
    const branchLookups: number[] = [];
    const counted = Object.assign(Object.create(store) as MemoryStore, {
      findRegisterPersonByContact: (contact: { telegramId?: number }) => {
        if (contact.telegramId !== undefined) branchLookups.push(contact.telegramId);
        return store.findRegisterPersonByContact(contact);
      },
    });

    const resolved = await resolveInvitees(['Timur', 'Lola'], privateAsk, counted);

    expect(resolved).toEqual({ ok: true, emails: ['timur@example.org', 'lola@example.org'], labels: ['Timur', 'Lola'] });
    expect(branchLookups).toEqual([ASKER]);
  });

  it('reads the group memberships once for several people found by their form alone', async () => {
    const store = new MemoryStore();
    const TEAM = -1001000000500;
    for (const [telegramId, fullName] of [[7101, 'Zarina Usmonova'], [7102, 'Mirza Aliev']] as const) {
      await store.saveMemberDetails({ telegramId, fullName, email: `p${telegramId}@example.org`, position: 'Volunteer', now: NOW });
      await store.recordGroupMembership({ chatId: TEAM, telegramId, status: 'member', source: 'import', at: NOW, allowNewPerson: false });
    }
    let reads = 0;
    const counted = Object.assign(Object.create(store) as MemoryStore, {
      listGroupMemberships: (chatId?: number) => {
        reads += 1;
        return store.listGroupMemberships(chatId);
      },
    });

    const resolved = await resolveInvitees(['Zarina', 'Mirza'], { ...privateAsk, teamChats: [TEAM] }, counted);

    expect(resolved).toEqual({ ok: true, emails: ['p7101@example.org', 'p7102@example.org'], labels: ['Zarina Usmonova (name not confirmed)', 'Mirza Aliev (name not confirmed)'] });
    expect(reads).toBe(1);
  });

  it('refuses the members of this chat when no member rows are stored for it', async () => {
    const store = new MemoryStore();
    const group: InviteeContext = { ...privateAsk, privateChat: false, chatId: -1001000000500, chatBranch: 'UK' };

    const resolved = await resolveInvitees(['chat:this'], group, store);

    expect(resolved).toEqual({ ok: false, problems: ['"chat:this" has no stored members.'], addressesOnly: false });
  });

  it('refuses a leadership group once, not once per role, when the register is too large to search', async () => {
    const store = new MemoryStore();
    await store.replaceStructureRoles(
      'UK',
      ['Lola Nazarova', 'Timur Aliev', 'Zarina Usmonova'].map((name) => ({ name, branch: 'UK' as const, team: 'leadership', role: 'Deputy', level: 'branch-leadership' as const, toConfirm: false })),
      NOW,
      NOW,
    );
    for (let n = 0; n < INVITEE_REGISTER_SCAN; n += 1) {
      const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const filler: RegisterPerson = { id, name: `Filler ${n}`, telegramId: null, telegramIdByUsername: false, telegramUsername: null, email: null, linearId: null, country: null, team: null, role: null, source: 'people', updatedBy: null, emailBy: null, createdAt: NOW, updatedAt: NOW };
      store.register.set(id, filler);
    }

    const resolved = await resolveInvitees(['group:UK leadership'], { ...privateAsk, privateChat: false, chatId: -1001000000500, chatBranch: 'UK' }, store);

    expect(resolved).toEqual({ ok: false, problems: ['The people register is too large to search by name.'], addressesOnly: false });
  });
});
