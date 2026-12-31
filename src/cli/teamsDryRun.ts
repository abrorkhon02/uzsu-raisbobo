import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { systemClock, type Clock } from '../clock';
import { ConfigError, parseEnv } from '../config';
import { codeOf } from '../feedback/errorCode';
import { HttpLinearClient } from '../linear/http';
import { WorkspaceLinearClient } from '../linear/workspaces';
import { createLogger } from '../logger';
import { readFileNames, type FileSources } from '../positions/files';
import { planFill } from '../positions/fill';
import { namedRoles, type LivePositionsOptions } from '../positions/live';
import { addressesOf, countryOfGroup, placedDepartments, withAddresses, type AddressSources } from '../positions/placement';
import { heldPositions } from '../positions/rules';
import type { Position } from '../positions/types';
import { loadDepartments, type DepartmentsConfig } from '../reminders/departments';
import { LinearUsers } from '../reminders/dueReads';
import { loadRuntimeConfig } from '../runtimeConfig';
import { PrismaStore } from '../store/prismaStore';

// Where the positions would put everybody, beside where departments.json alone has them (DEPLOY, before the start):
//
//   npm run teams:dry-run
//
// Reads the database and the users of Linear and writes nothing. Prints counts only, no names, addresses or ids. A person
// counts once a country.

export interface PlaceCounts {
  same: number;
  moved: number;
  anew: number;
  without: number;
}

export function formatPlaceCounts({ same, moved, anew, without }: PlaceCounts): string {
  return ['dry run (nothing written)', `same place: ${same}`, `moved: ${moved}`, `placed anew: ${anew}`, `without a place: ${without}`, ''].join('\n');
}

/** The positions as the next start leaves them: those stored, with the filling from the files done. */
async function filled(sources: FileSources, store: LivePositionsOptions['store'], clock: Clock) {
  const names = readFileNames(sources, await namedRoles(store));
  const stored = await store.positions.all();
  const { add, end } = planFill(stored, names);
  const ended = new Set(end.map(({ id }) => id));
  const undecided = { claimedBy: null, claimedAt: null, decidedBy: null, since: null, endedBy: null, endedAt: null, endedWhy: null, adjusts: null };
  const rows: Position[] = [
    ...stored.map((position): Position => (ended.has(position.id) ? { ...position, state: 'ended', endedWhy: 'unlisted' } : position)),
    ...add.map(({ userId, place }): Position => ({ ...undecided, ...place, id: randomUUID(), userId, title: null, state: 'confirmed', source: 'files', decidedAt: clock() })),
  ];
  const userIds = [...new Set(rows.map(({ userId }) => userId))];
  return userIds.map((userId) => heldPositions({ userId, files: names.ranks(userId), positions: rows.filter((position) => position.userId === userId) }));
}

/** The places of each person in each country, a person being their account where one is known and their address otherwise. */
function placesByPerson({ groups }: DepartmentsConfig, personOf: (email: string) => string): Map<string, Set<string>> {
  const places = new Map<string, Set<string>>();
  groups.forEach((group, index) => {
    const country = countryOfGroup(group) ?? `group ${index}`;
    const spots = [...group.departments.map(({ key, members }) => ({ key, members })), { key: 'leadership', members: group.leadershipFor }];
    for (const { key, members } of spots) {
      for (const email of members) {
        const person = `${personOf(email.toLowerCase())} ${country}`;
        places.set(person, (places.get(person) ?? new Set()).add(`${index}:${key}`));
      }
    }
  });
  return places;
}

export async function dryPlaces(sources: FileSources & { departments: DepartmentsConfig }, store: LivePositionsOptions['store'] & AddressSources['store'], { users, linear }: Pick<AddressSources, 'users' | 'linear'>, clock: Clock = systemClock): Promise<PlaceCounts> {
  const { departments, people } = sources;
  const held = await filled(sources, store, clock);
  const addresses = await addressesOf(held.map(({ userId }) => userId), { store, people, users, linear });
  const holders = withAddresses(held, people, addresses);
  const accounts = new Map(holders.flatMap(({ userId, emails }) => emails.map((email) => [email, String(userId)] as const)));
  const personOf = (email: string): string => accounts.get(email) ?? email;
  const before = placesByPerson(departments, personOf);
  const after = placesByPerson(placedDepartments(departments, holders), personOf);

  // Everybody the lists name, and everybody whose position is one that places or takes a place in a branch.
  const everybody = new Set([...before.keys(), ...after.keys()]);
  for (const { userId, standing, removed } of holders) {
    for (const country of [...standing.filter(({ rank }) => rank !== 'member').map((position) => position.country), ...removed]) {
      if (country !== 'Global') everybody.add(`${userId} ${country}`);
    }
  }
  const counts = { same: 0, moved: 0, anew: 0, without: 0 };
  for (const person of everybody) {
    const was = [...(before.get(person) ?? [])].sort().join();
    const is = [...(after.get(person) ?? [])].sort().join();
    if (is === '') counts.without += 1;
    else if (was === '') counts.anew += 1;
    else counts[was === is ? 'same' : 'moved'] += 1;
  }
  return counts;
}

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const { people, register } = loadRuntimeConfig(env, process.env);
  const departments = loadDepartments(env.GROUP_CHAT_ID, register.groups.filter(({ kind }) => kind === 'exec').map(({ chatId }) => chatId));
  if (departments === null) throw new ConfigError('config/departments.json: is missing, so nothing is shown in any group');
  const logger = createLogger('silent');
  const workspaces = env.linearWorkspaces.map(({ label, apiKey }) => ({ label, client: new HttpLinearClient({ apiKey, logger }) }));
  const users = new LinearUsers(workspaces.map((workspace) => new WorkspaceLinearClient([workspace])), systemClock);
  const prisma = new PrismaClient({ log: [], errorFormat: 'minimal' });
  try {
    process.stdout.write(formatPlaceCounts(await dryPlaces({ register, people, departments }, new PrismaStore(prisma), { users, linear: new WorkspaceLinearClient(workspaces) })));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    // An error of the database can quote a row.
    process.stderr.write(`dry run failed: ${error instanceof ConfigError ? error.message : codeOf(error)}\n`);
    process.exit(1);
  });
}
