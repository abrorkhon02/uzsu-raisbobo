import { createHmac } from 'node:crypto';
import type { AccessGroup } from '../accessRegister';
import type { Clock, IsoDate } from '../clock';
import { formsOf } from '../details/people';
import { workspaceCountry } from '../linear/country';
import type { People } from '../people';
import type { Face } from '../pictures/types';
import type { DepartmentsConfig } from '../reminders/departments';
import type { RegisterPerson, Store, StructureRole } from '../store/types';
import { teamOf } from './files';
import type { LivePositions } from './live';
import { wasRemoved } from './rules';
import { leaderWord, leftEveryGroup, namedRows, placesByRows, withStructure, type ListedPerson, type PeoplePageAnswer } from './structurePlaces';
import { POSITION_COUNTRIES, POSITION_TEAMS, type Place, type Position, type PositionCountry, type PositionRank, type PositionTeam } from './types';

// Who the People page shows. The payload holds no Telegram id, address, number or username: a person is a key that
// only the bot token can make.

/** The name of somebody no source names. */
export const UNNAMED_PERSON = 'UzSU member';
/** For how long a name Telegram gave is kept. */
export const TELEGRAM_NAME_MS = 60 * 60 * 1000;

export interface DirectoryPlace {
  country: PositionCountry;
  team: PositionTeam | null;
  rank: PositionRank;
  /** The role line. */
  title: string;
  since: IsoDate | null;
}

export interface DirectoryPerson {
  key: string;
  name: string;
  /** The highest rank first. */
  places: DirectoryPlace[];
  face: Face | null;
  mayRemove: boolean;
}

export interface DirectoryTeam {
  country: PositionCountry;
  team: PositionTeam;
}

/** A team without an executive, or a branch without any leadership. */
export type Vacancy = (DirectoryTeam & { rank: 'executive' }) | { country: PositionCountry; team: null; rank: 'leadership' };

export interface PeopleDirectory {
  /** The key of the person who reads, null when they are not listed. */
  me: string | null;
  /** Leaders first, in the order the page shows them; everybody else by name. */
  people: DirectoryPerson[];
  teams: DirectoryTeam[];
  vacancies: Vacancy[];
  /** The places the reader may offer by invite; the call that answers the page fills it. */
  may: { invite: Place[] };
}

export interface DirectorySources {
  positions: Pick<LivePositions, 'confirmed'>;
  store: Pick<Store, 'listMemberDetails' | 'findRegisterPeople' | 'getRegisterPerson' | 'listGroupMemberships' | 'listStructureRoles' | 'positions'>;
  people: People;
  groups: readonly Pick<AccessGroup, 'kind' | 'branch' | 'team'>[];
  departments: DepartmentsConfig | null;
  /** The first and last name Telegram shows; null when there is none. */
  telegramName: (userId: number) => Promise<string | null>;
  botToken: string;
}

export interface DirectoryRequest {
  viewer: number;
  faces?: ReadonlyMap<number, Face>;
  /** Whether the reader may remove this person's picture. */
  mayRemove?: (userId: number) => boolean;
}

export const personKey = (botToken: string, userId: number): string => createHmac('sha256', botToken).update(`people:${userId}`).digest('base64url').slice(0, 22);

/** Keeps what Telegram answered for an hour; a failed lookup is asked again. */
export function cachedNames(ask: DirectorySources['telegramName'], clock: Clock): DirectorySources['telegramName'] {
  const held = new Map<number, { name: string | null; until: number }>();
  return async (userId) => {
    const known = held.get(userId);
    if (known !== undefined && clock().getTime() < known.until) return known.name;
    const name = await ask(userId);
    held.set(userId, { name, until: clock().getTime() + TELEGRAM_NAME_MS });
    return name;
  };
}

const TEAM_NAMES: Readonly<Record<PositionTeam, string>> = { operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy' };
const LEVEL: Readonly<Record<PositionRank, number>> = { leadership: 0, executive: 1, officer: 2, member: 3 };

/** The leaders first, in the order of their titles; 4 for no leader. */
const leaderOrder = ({ rank, title }: DirectoryPlace): number => (rank === 'leadership' ? leaderWord(title) : 4);

const clean = (name: string | null | undefined): string | null => name?.replace(/\s+/g, ' ').trim() || null;

/** The teams the files and the Structure pages name in a branch. */
function namedTeams({ groups, departments }: DirectorySources, roles: readonly StructureRole[]): { country: PositionCountry; team: string | null | undefined }[] {
  return [
    ...groups.flatMap(({ kind, branch, team }) => (kind === 'exec' && branch !== undefined ? [{ country: branch, team }] : [])),
    ...(departments?.groups ?? []).flatMap(({ boards, departments: listed }) => {
      const countries = [...new Set(boards.map(({ workspace }) => workspaceCountry(workspace)))];
      const country = countries.length === 1 ? countries[0] : null;
      return country ? listed.map((department) => ({ country, team: teamOf(department) })) : [];
    }),
    ...roles.map(({ branch, team }) => ({ country: branch, team })),
  ];
}

/** The places of one person: in each team the highest one. */
function placesOf(positions: readonly Position[], entry: RegisterPerson | undefined, roles: readonly StructureRole[]): DirectoryPlace[] {
  const sorted = [...positions].sort(
    (a, b) => LEVEL[a.rank] - LEVEL[b.rank] || POSITION_COUNTRIES.indexOf(a.country) - POSITION_COUNTRIES.indexOf(b.country) || POSITION_TEAMS.indexOf(a.team!) - POSITION_TEAMS.indexOf(b.team!),
  );
  const highest = sorted.filter((position, at) => sorted.findIndex((other) => other.country === position.country && other.team === position.team) === at);
  return highest.map(({ country, team, rank, title, since }) => {
    const linked = (): string | undefined =>
      roles.find((role) => entry !== undefined && role.registerPersonId === entry.id && role.branch === country && !role.toConfirm && (role.level === 'chairperson' || role.level === 'branch-leadership'))?.role;
    const line = title ?? (team === null ? (linked() ?? 'Leadership') : `${TEAM_NAMES[team]} ${rank}`);
    return { country, team, rank, title: line, since };
  });
}

/**
 * Everybody with a confirmed position that counts, but for those who left every group they were seen in. It fails when
 * the database does not answer, rather than list somebody who left.
 */
export async function listedPositions({ store, positions }: { store: Pick<Store, 'listGroupMemberships'>; positions: DirectorySources['positions'] }): Promise<Map<number, Position[]>> {
  const gone = leftEveryGroup(await store.listGroupMemberships());
  const held = new Map<number, Position[]>();
  for (const position of positions.confirmed()) {
    if (!gone.has(position.userId)) held.set(position.userId, [...(held.get(position.userId) ?? []), position]);
  }
  return held;
}

export type NameSources = Pick<DirectorySources, 'people' | 'telegramName'> & { store: Pick<Store, 'listMemberDetails' | 'findRegisterPeople'> };

/** What each of these people is called wherever positions are shown: their form first, then the register, the files and Telegram. */
export async function namesOf({ store, people, telegramName }: NameSources, ids: readonly number[]): Promise<{ proven: ReadonlyMap<number, RegisterPerson>; nameOf: (userId: number) => Promise<string> }> {
  const forms = await formsOf(store, ids);
  const entries = ids.length === 0 ? [] : await store.findRegisterPeople({ telegramIds: [...ids], limit: ids.length });
  // An entry tied to the account by a username alone may be somebody else's: it names nobody.
  const proven = new Map(entries.flatMap((entry) => (entry.telegramId === null || entry.telegramIdByUsername ? [] : [[entry.telegramId, entry] as const])));
  const nameOf = async (userId: number): Promise<string> =>
    clean(forms.get(userId)?.fullName) ??
    clean(proven.get(userId)?.name) ??
    clean(people.byTelegramId(userId)?.name) ??
    clean(await telegramName(userId).catch(() => null)) ??
    UNNAMED_PERSON;
  return { proven, nameOf };
}

/** The positions somebody was removed from in a country where no position of theirs is confirmed or listed now. */
function removedFrom(own: readonly Position[], listed: readonly Pick<Position, 'country'>[]): Position[] {
  const holds = new Set([...own.filter(({ state }) => state === 'confirmed'), ...listed].map(({ country }) => country));
  return own.filter((position) => wasRemoved(position) && !holds.has(position.country));
}

/**
 * Everybody who was removed from such a country, named by the form, the register or the files and never by Telegram.
 * Without such a name only the register's tie makes a row theirs. It is for the matching of rows alone.
 */
async function removedPeople(sources: DirectorySources, directory: PeopleDirectory, keys: ReadonlyMap<string, number>): Promise<ListedPerson[]> {
  const listed = new Map(directory.people.flatMap(({ key, places }) => (keys.has(key) ? [[keys.get(key)!, places] as const] : [])));
  const own = new Map<number, Position[]>();
  for (const position of await sources.store.positions.all()) own.set(position.userId, [...(own.get(position.userId) ?? []), position]);
  const removed = [...own].flatMap(([userId, positions]) => {
    const places = removedFrom(positions, listed.get(userId) ?? []);
    return places.length === 0 ? [] : [{ userId, places }];
  });
  const { nameOf } = await namesOf(
    { ...sources, telegramName: () => Promise.resolve(null) },
    removed.map(({ userId }) => userId),
  );
  return Promise.all(
    removed.map(async ({ userId, places }) => {
      const name = await nameOf(userId);
      return { userId, places, name: name === UNNAMED_PERSON ? '' : name };
    }),
  );
}

/** The page as it is read: the directory with the rows of the Structure pages over it. */
export const structurePage = (sources: DirectorySources, directory: PeopleDirectory, keys: ReadonlyMap<string, number>): Promise<PeoplePageAnswer> =>
  withStructure(sources.store, directory, keys, () => removedPeople(sources, directory, keys));

/**
 * The place the People page names first for somebody with these positions. Where the register ties a row to them, their
 * rows answer. Otherwise, with rows of the Structure pages stored, the whole page is read: a row may be theirs by a name
 * that fits nobody else.
 */
export async function firstPlace(sources: DirectorySources, userId: number, positions: readonly Position[]): Promise<Pick<DirectoryPlace, 'country' | 'title'> | undefined> {
  const [{ proven }, roles] = await Promise.all([namesOf(sources, [userId]), sources.store.listStructureRoles()]);
  const entry = proven.get(userId);
  const places = placesOf(positions, entry, roles);
  const plain = places[0];
  if (roles.length === 0) return plain;
  const tied = entry === undefined ? [] : namedRows(roles).filter((role) => role.registerPersonId === entry.id);
  if (tied.length > 0) {
    const removed = removedFrom(await sources.store.positions.of(userId), positions);
    const theirs = tied.filter(({ branch }) => !removed.some(({ country }) => country === branch));
    return placesByRows(places, theirs)[0];
  }
  const [directory, held] = await Promise.all([peopleDirectory(sources, { viewer: userId }), listedPositions(sources)]);
  const keys = new Map([...held.keys()].map((id) => [personKey(sources.botToken, id), id] as const));
  const page = await structurePage(sources, directory, keys);
  return page.people.find(({ key }) => key === directory.me)?.places[0] ?? plain;
}

/** The page of everybody who is listed. */
export async function peopleDirectory(sources: DirectorySources, { viewer, faces, mayRemove }: DirectoryRequest): Promise<PeopleDirectory> {
  const { store, botToken } = sources;
  const held = await listedPositions(sources);
  const ids = [...held.keys()];
  const { proven, nameOf } = await namesOf(sources, ids);
  const roles = await store.listStructureRoles();

  const listed = await Promise.all(
    [...held].map(async ([userId, positions]): Promise<DirectoryPerson> => {
      const key = personKey(botToken, userId);
      const places = placesOf(positions, proven.get(userId), roles);
      return { key, name: await nameOf(userId), places, face: faces?.get(userId) ?? null, mayRemove: mayRemove?.(userId) ?? false };
    }),
  );
  const order = (person: DirectoryPerson): number => Math.min(...person.places.map(leaderOrder));
  listed.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, 'en') || a.key.localeCompare(b.key, 'en'));

  const places = listed.flatMap((person) => person.places);
  const named = [...places, ...namedTeams(sources, roles)];
  const teams = POSITION_COUNTRIES.flatMap((country) =>
    POSITION_TEAMS.filter((team) => named.some((at) => at.country === country && at.team === team)).map((team) => ({ country, team })),
  );
  const holds = (country: PositionCountry, team: PositionTeam | null, rank: PositionRank): boolean => places.some((at) => at.country === country && at.team === team && at.rank === rank);
  const vacancies = POSITION_COUNTRIES.flatMap((country): Vacancy[] => [
    ...(holds(country, null, 'leadership') ? [] : [{ country, team: null, rank: 'leadership' } as const]),
    ...teams.filter((at) => at.country === country && !holds(country, at.team, 'executive')).map(({ team }) => ({ country, team, rank: 'executive' }) as const),
  ]);

  const me = held.has(viewer) ? personKey(botToken, viewer) : null;
  return { me, people: listed, teams, vacancies, may: { invite: [] } };
}
