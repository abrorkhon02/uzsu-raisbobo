/**
 * How many people of each rank reach boards by the Linear teams they are a member of (`TeamAccess`), before a release:
 *
 *   npm run build && node --env-file=.env scripts/team-access-count.ts
 *
 * Reads the config files, the database and Linear, and writes nothing. Prints counts only, no names, addresses or ids.
 * Everybody is counted once, at the highest rank they hold. Members are left out: their rank opens no board.
 */
import type { PrismaClient as Prisma } from '@prisma/client';
import type { AccessRegister } from '../src/accessRegister';
import type * as ConfigModule from '../src/config';
import type * as ClockModule from '../src/clock';
import type * as LoggerModule from '../src/logger';
import type * as RuntimeConfigModule from '../src/runtimeConfig';
import type * as HttpModule from '../src/linear/http';
import type * as WorkspacesModule from '../src/linear/workspaces';
import type * as OfficerScopeModule from '../src/linear/officerScope';
import type * as TeamAccessModule from '../src/linear/teamAccess';
import type * as DueReadsModule from '../src/reminders/dueReads';
import type * as PrismaStoreModule from '../src/store/prismaStore';
import type { TeamAccess as Access } from '../src/linear/teamAccess';
import type { Position } from '../src/positions/types';
import type { GroupMembership } from '../src/store/types';

const RANKS = ['owner', 'global role', 'leadership', 'executive', 'officer'] as const;
type Rank = (typeof RANKS)[number];

interface Sources {
  register: Pick<AccessRegister, 'owner' | 'exec' | 'globalRoles' | 'leaders' | 'groups'>;
  positions: readonly Pick<Position, 'userId' | 'country' | 'rank' | 'state'>[];
  memberships: readonly Pick<GroupMembership, 'chatId' | 'telegramId' | 'status'>[];
}

function ranksOf({ register, positions, memberships }: Sources): Map<number, Rank> {
  const execChats = new Set(register.groups.filter(({ kind }) => kind === 'exec').map(({ chatId }) => chatId));
  const confirmed = positions.filter(({ state, rank }) => state === 'confirmed' && rank !== 'member');
  const held: [number, Rank][] = [
    ...(register.owner === undefined ? [] : [[register.owner, 'owner'] as [number, Rank]]),
    ...(register.globalRoles ?? []).map(({ telegramId }): [number, Rank] => [telegramId, 'global role']),
    ...(register.leaders ?? []).map(({ telegramId }): [number, Rank] => [telegramId, 'leadership']),
    ...register.exec.map((telegramId): [number, Rank] => [telegramId, 'executive']),
    ...confirmed.map(({ userId, country, rank }): [number, Rank] => [userId, country === 'Global' ? 'global role' : (rank as Rank)]),
    ...memberships.filter(({ chatId, status }) => status === 'member' && execChats.has(chatId)).map(({ telegramId }): [number, Rank] => [telegramId, 'officer']),
  ];
  const highest = new Map<number, Rank>();
  for (const [userId, rank] of held) {
    const known = highest.get(userId);
    if (known === undefined || RANKS.indexOf(rank) < RANKS.indexOf(known)) highest.set(userId, rank);
  }
  return highest;
}

/** The lines to print: one for each rank somebody holds. Asked one by one, so that Linear is not flooded. */
export async function teamAccessCounts(sources: Sources, access: Pick<Access, 'teamsOf' | 'hasAccount'>): Promise<string> {
  const rows = new Map<Rank, { every: number; some: number; none: number; unlinked: number; unread: number }>();
  for (const [userId, rank] of ranksOf(sources)) {
    const row = rows.get(rank) ?? { every: 0, some: 0, none: 0, unlinked: 0, unread: 0 };
    rows.set(rank, row);
    try {
      const teamIds = await access.teamsOf(userId);
      if (teamIds === null) row.every += 1;
      else if (teamIds.size > 0) row.some += 1;
      else if (await access.hasAccount(userId)) row.none += 1;
      else row.unlinked += 1;
    } catch {
      row.unread += 1;
    }
  }
  return RANKS.flatMap((rank) => {
    const row = rows.get(rank);
    if (row === undefined) return [];
    const { every, some, none, unlinked, unread } = row;
    return [`${rank}: every team ${every}, member of teams ${some}, member of none ${none}, no linked account ${unlinked}, not read ${unread}`];
  }).join('\n');
}

/** A module of the build: node reads this file as it is, but not the sources, whose imports name no file ending. */
const built = <T>(file: string): Promise<T> => import(`../dist/${file}.js`) as Promise<T>;

async function main(print: (line: string) => void): Promise<void> {
  const { PrismaClient } = (await import('@prisma/client')) as { PrismaClient: typeof Prisma };
  const { parseEnv } = await built<typeof ConfigModule>('config');
  const { systemClock } = await built<typeof ClockModule>('clock');
  const { createLogger } = await built<typeof LoggerModule>('logger');
  const { loadRuntimeConfig } = await built<typeof RuntimeConfigModule>('runtimeConfig');
  const { HttpLinearClient } = await built<typeof HttpModule>('linear/http');
  const { WorkspaceLinearClient } = await built<typeof WorkspacesModule>('linear/workspaces');
  const { OfficerScopes } = await built<typeof OfficerScopeModule>('linear/officerScope');
  const { TeamAccess } = await built<typeof TeamAccessModule>('linear/teamAccess');
  const { LinearUsers } = await built<typeof DueReadsModule>('reminders/dueReads');
  const { PrismaStore } = await built<typeof PrismaStoreModule>('store/prismaStore');

  const env = parseEnv(process.env);
  const { people, register } = loadRuntimeConfig(env, process.env);
  const logger = createLogger('silent');
  const workspaces = env.linearWorkspaces.map(({ label, apiKey }) => ({ label, client: new HttpLinearClient({ apiKey, logger }) }));
  const linear = new WorkspaceLinearClient(workspaces);
  const users = new LinearUsers(workspaces.map((workspace) => new WorkspaceLinearClient([workspace])), systemClock);
  const prisma = new PrismaClient({ log: [], errorFormat: 'minimal' });
  try {
    const store = new PrismaStore(prisma);
    const officers = new OfficerScopes({ store, linear, clock: systemClock });
    const access = new TeamAccess({ owner: register.owner, officers, store, people, linear, users });
    print(await teamAccessCounts({ register, positions: await store.positions.all(), memberships: await store.listGroupMemberships() }, access));
  } finally {
    await prisma.$disconnect();
  }
}

/* eslint-disable no-console -- a script run by hand prints its result */
if (process.argv[1]?.endsWith('team-access-count.ts')) {
  main((line) => console.log(line)).catch((error: unknown) => {
    // The name alone: an error of the database or of Linear can quote a row.
    console.error(`count failed: ${error instanceof Error ? error.name : 'unknown'}`);
    process.exitCode = 1;
  });
}
