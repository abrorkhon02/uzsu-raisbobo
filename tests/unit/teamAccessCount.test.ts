import { expect, it } from 'vitest';
import { teamAccessCounts } from '../../scripts/team-access-count';
import { linkOf } from '../../src/linear/officerScope';
import { parsePeople } from '../../src/people';
import { isAddressProven } from '../../src/register/ownWord';
import type { RegisterPerson } from '../../src/store/types';

const EXECS = -1001000000900;
const MEMBERS = -1001000000901;

const entry = (telegramId: number | null, fields: Partial<RegisterPerson>): RegisterPerson => ({ telegramId, email: 'someone@example.org', linearId: null, emailBy: null, telegramIdByUsername: false, ...fields }) as RegisterPerson;

it('counts everybody who holds a rank once at their highest, by whether Linear teams are open to them, and the register entries without a link', async () => {
  const teams: Record<number, string[]> = { 2: ['a'], 3: [], 5: ['a', 'b'] };
  const access = {
    teamsOf: (id: number) => (id === 6 ? Promise.reject(new Error('offline')) : Promise.resolve(id === 1 ? null : new Set(teams[id] ?? []))),
    hasAccount: (id: number) => Promise.resolve(id in teams),
  };
  // Three linked accounts that are suspended, one of them under another address; the others are missing.
  const held: Record<string, string> = { 'lu-eight': 'someone@example.org', 'lu-thirteen': 'Someone@example.org', 'lu-moved': 'other@example.org' };
  const account = (id: string) => Promise.resolve(held[id] === undefined ? null : { id, name: 'Someone', email: held[id], active: false, invited: false, inviteOpen: false, app: false, memberships: [] });
  const place = { state: 'confirmed', country: 'DE' } as const;

  const lines = await teamAccessCounts(
    {
      register: {
        owner: 1,
        exec: [1, 2, 3, 4, 9],
        globalRoles: [{ telegramId: 2, level: 'executive', team: 'operations' }],
        groups: [{ key: 'execs', chatId: EXECS, country: 'DE', kind: 'exec' }, { key: 'members', chatId: MEMBERS, country: 'DE', kind: 'members' }],
      },
      positions: [{ ...place, userId: 5, rank: 'leadership' }, { ...place, userId: 8, rank: 'member' }, { ...place, userId: 9, rank: 'executive', state: 'ended' }, { ...place, userId: 5, rank: 'officer', state: 'ended' }, { ...place, userId: 1, rank: 'executive', state: 'ended' }],
      memberships: [
        { chatId: EXECS, telegramId: 3, status: 'member' },
        { chatId: EXECS, telegramId: 6, status: 'member' },
        { chatId: EXECS, telegramId: 7, status: 'left' },
        { chatId: MEMBERS, telegramId: 8, status: 'member' },
        { chatId: EXECS, telegramId: 9, status: 'member' },
      ],
      entries: [
        entry(2, { linearId: 'lu-two' }),
        entry(3, {}),
        entry(8, { linearId: 'lu-eight', telegramIdByUsername: true }),
        entry(10, { email: null }),
        entry(null, {}),
        entry(11, { emailBy: 11 }),
        entry(12, { emailBy: 12 }),
        entry(13, { emailBy: 13, linearId: 'lu-thirteen' }),
        entry(14, { emailBy: 11 }),
        entry(15, { emailBy: 15, linearId: 'lu-gone' }),
        entry(16, { emailBy: 11, linearId: 'lu-gone-too' }),
        entry(17, { emailBy: 17, linearId: 'lu-moved' }),
        entry(8, { emailBy: 8, linearId: 'lu-eight' }),
      ],
      people: parsePeople(JSON.stringify([{ name: 'Listed Person', telegramId: 12, linearEmail: 'listed@example.org' }])),
      linkOf,
      proven: (person) => isAddressProven(person, { account }),
    },
    access,
  );

  expect(lines.split('\n')).toEqual([
    'owner: every team 1, member of teams 0, member of none 0, no linked account 0, not read 0',
    'global role: every team 0, member of teams 1, member of none 0, no linked account 0, not read 0',
    'leadership: every team 0, member of teams 1, member of none 0, no linked account 0, not read 0',
    'executive: every team 0, member of teams 0, member of none 1, no linked account 1, not read 0',
    'officer: every team 0, member of teams 0, member of none 0, no linked account 0, not read 1',
    'register entries with a Telegram id and an address but no usable link, members included: 5',
    'register entries whose address nothing but their own word proves, members included: 1',
    'linked register entries whose address the person wrote, without a confirmed position: 3',
    'the same with a confirmed position: 1',
    'linked register entries whose address only the person wrote and whose Linear account is missing or has another one: 2',
  ]);
});
