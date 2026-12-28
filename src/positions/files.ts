import type { AccessRegister } from '../accessRegister';
import { workspaceCountry } from '../linear/country';
import type { People } from '../people';
import type { DepartmentsConfig } from '../reminders/departments';
import type { RegisterPerson, StructureRole } from '../store/types';
import { NO_FILE_RANKS, samePlace, type FileRanks } from './rules';
import { POSITION_TEAMS, type Place, type PositionTeam } from './types';

export interface FileSources {
  register: Pick<AccessRegister, 'owner' | 'exec' | 'leaders' | 'globalRoles'>;
  people: People;
  departments: DepartmentsConfig | null;
}

/** A Structure role with the entry of the people register it names. */
export interface NamedRole {
  role: Pick<StructureRole, 'branch' | 'team' | 'level' | 'toConfirm'>;
  person: Pick<RegisterPerson, 'telegramId' | 'telegramIdByUsername'>;
}

export interface FilePlace {
  userId: number;
  place: Place;
}

/** What the files name, read once. */
export interface FileNames {
  ranks(userId: number): FileRanks;
  /** Every place the files name in full, each once. */
  places: readonly FilePlace[];
  /** The execs whose country or team the files do not say, and the officers with two teams in one country. */
  unplaced: readonly number[];
}

/** The words a department is known by, in its name or its key. */
const TEAM_WORDS: Readonly<Record<PositionTeam, readonly string[]>> = {
  operations: ['operations', 'ops'],
  infocom: ['infocom'],
  'finance-coop': ['finance', 'fincoop'],
  it: ['it'],
  strategy: ['strategy'],
};

/** The one team the words of a department name, null for none or two. */
export function teamOf({ key, name }: { key: string; name: string }): PositionTeam | null {
  const words = `${key} ${name}`.toLowerCase().split(/[^a-z]+/);
  const teams = POSITION_TEAMS.filter((team) => TEAM_WORDS[team].some((word) => words.includes(word)));
  return teams.length === 1 ? teams[0]! : null;
}

/** Where departments.json puts each address of people.json, by Telegram id; null for a department without a clear country and team. */
function departmentsOf({ people, departments }: FileSources): Map<number, (Omit<Place, 'rank'> | null)[]> {
  const found = new Map<number, (Omit<Place, 'rank'> | null)[]>();
  for (const { boards, departments: listed } of departments?.groups ?? []) {
    const countries = [...new Set(boards.map(({ workspace }) => workspaceCountry(workspace)))];
    const country = countries.length === 1 ? countries[0]! : null;
    for (const department of listed) {
      const team = teamOf(department);
      for (const email of department.members) {
        const person = people.byEmail(email);
        if (person === undefined) continue;
        const at = country === null || team === null ? null : { country, team };
        const own = found.get(person.telegramId) ?? [];
        // Two departments of one team are one place.
        if (at === null || !own.some((other) => other?.country === country && other.team === team)) found.set(person.telegramId, [...own, at]);
      }
    }
  }
  return found;
}

const isTeam = (team: string): team is PositionTeam => (POSITION_TEAMS as readonly string[]).includes(team);

/**
 * Reads who has which position in the files. An exec is one by the exec list alone: their department only says where, and
 * where it does not say so clearly, nothing is guessed. Notion names officers at most, by a Telegram id that is proven.
 */
export function readFileNames(sources: FileSources, roles: readonly NamedRole[]): FileNames {
  const { register } = sources;
  const departments = departmentsOf(sources);
  const execs = new Set(register.exec);
  const places: FilePlace[] = [];
  const unplaced = new Set<number>();
  const isNamed = (list: readonly FilePlace[], userId: number, place: Place): boolean => list.some((other) => other.userId === userId && samePlace(other.place, place));
  const add = (userId: number, place: Place): void => {
    if (!isNamed(places, userId, place)) places.push({ userId, place });
  };

  for (const { telegramId, country } of register.leaders ?? []) add(telegramId, { country, team: null, rank: 'leadership' });
  const leaders = new Set(places.map(({ userId }) => userId));
  const global = new Set<number>();
  for (const { telegramId, level, team } of register.globalRoles ?? []) {
    if (level === 'chairperson') add(telegramId, { country: 'Global', team: null, rank: 'leadership' });
    else if (isTeam(team)) add(telegramId, { country: 'Global', team, rank: 'executive' });
    else unplaced.add(telegramId);
    global.add(telegramId);
  }
  for (const userId of execs) {
    if (leaders.has(userId)) continue;
    const [only, ...others] = departments.get(userId) ?? [];
    if (only && others.length === 0) add(userId, { ...only, rank: 'executive' });
    else if (!global.has(userId)) unplaced.add(userId);
  }

  const officers: FilePlace[] = [];
  const isOfficer = (userId: number): boolean => !execs.has(userId) && !leaders.has(userId) && !global.has(userId) && userId !== register.owner;
  const officer = (userId: number, at: Omit<Place, 'rank'>): void => {
    const place: Place = { ...at, rank: 'officer' };
    if (isOfficer(userId) && !isNamed(officers, userId, place)) officers.push({ userId, place });
  };
  for (const [userId, found] of departments) for (const at of found) if (at !== null) officer(userId, at);
  for (const { role, person } of roles) {
    if (role.toConfirm || person.telegramId === null || person.telegramIdByUsername || !isTeam(role.team)) continue;
    if (role.level === 'officer' || role.level === 'head-of-office') officer(person.telegramId, { country: role.branch, team: role.team });
  }
  // One place a country: two teams of one country leave open which it is.
  const open = ({ userId, place }: FilePlace): boolean => officers.filter((other) => other.userId === userId && other.place.country === place.country).length > 1;
  places.push(...officers.filter((named) => !open(named)));
  for (const { userId } of officers.filter(open)) unplaced.add(userId);

  return {
    places,
    unplaced: [...unplaced],
    ranks: (userId) => {
      const own = places.filter((named) => named.userId === userId).map(({ place }) => place);
      const globalTeams = (register.globalRoles ?? []).filter(({ telegramId, level }) => telegramId === userId && level === 'executive').map(({ team }) => team);
      if (own.length === 0 && globalTeams.length === 0 && !execs.has(userId) && userId !== register.owner) return NO_FILE_RANKS;
      return {
        owner: userId === register.owner,
        exec: execs.has(userId),
        leads: own.filter(({ rank }) => rank === 'leadership').map(({ country }) => country),
        holds: [...own.filter(({ rank }) => rank === 'officer'), ...globalTeams.map((team) => ({ country: 'Global', rank: 'executive', team }) as const)],
      };
    },
  };
}
