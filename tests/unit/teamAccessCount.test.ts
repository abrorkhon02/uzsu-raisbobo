import { expect, it } from 'vitest';
import { teamAccessCounts } from '../../scripts/team-access-count';

const EXECS = -1001000000900;
const MEMBERS = -1001000000901;

it('counts everybody once at their highest rank, by whether Linear teams are open to them', async () => {
  const teams: Record<number, string[]> = { 2: ['a'], 3: [], 5: ['a', 'b'] };
  const access = {
    teamsOf: (id: number) => (id === 6 ? Promise.reject(new Error('offline')) : Promise.resolve(id === 1 ? null : new Set(teams[id] ?? []))),
    hasAccount: (id: number) => Promise.resolve(id in teams),
  };
  const place = { state: 'confirmed', country: 'DE' } as const;

  const lines = await teamAccessCounts(
    {
      register: {
        owner: 1,
        exec: [1, 2, 3, 4],
        globalRoles: [{ telegramId: 2, level: 'executive', team: 'operations' }],
        groups: [{ key: 'execs', chatId: EXECS, country: 'DE', kind: 'exec' }, { key: 'members', chatId: MEMBERS, country: 'DE', kind: 'members' }],
      },
      positions: [{ ...place, userId: 5, rank: 'leadership' }, { ...place, userId: 8, rank: 'member' }, { ...place, userId: 9, rank: 'executive', state: 'ended' }],
      memberships: [
        { chatId: EXECS, telegramId: 3, status: 'member' },
        { chatId: EXECS, telegramId: 6, status: 'member' },
        { chatId: EXECS, telegramId: 7, status: 'left' },
        { chatId: MEMBERS, telegramId: 8, status: 'member' },
      ],
    },
    access,
  );

  expect(lines.split('\n')).toEqual([
    'owner: every team 1, member of teams 0, member of none 0, no linked account 0, not read 0',
    'global role: every team 0, member of teams 1, member of none 0, no linked account 0, not read 0',
    'leadership: every team 0, member of teams 1, member of none 0, no linked account 0, not read 0',
    'executive: every team 0, member of teams 0, member of none 1, no linked account 1, not read 0',
    'officer: every team 0, member of teams 0, member of none 0, no linked account 0, not read 1',
  ]);
});
