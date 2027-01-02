import { normalizeName } from '../people';
import type { Store, StructureRole, StructureRoleLevel } from '../store/types';
import type { DirectoryPerson, DirectoryPlace, PeopleDirectory, Vacancy } from './directory';
import { POSITION_COUNTRIES, POSITION_TEAMS, type PositionCountry, type PositionRank, type PositionTeam } from './types';
import { TEAM_NAMES } from './words';

// Where the People page shows somebody according to the Structure pages. It is for display alone: no right is read from
// these rows, and who was matched to which row by a name is neither stored nor used anywhere else.

export type PlaceLevel = StructureRoleLevel | 'member';
/** Null for the leadership; `other` for a role the Structure page puts in none of the teams. */
export type ShownTeam = PositionTeam | 'other' | null;

export interface OtherPlace {
  country: PositionCountry;
  team: ShownTeam;
  level: PlaceLevel;
  /** The role line. */
  title: string;
  region: string | null;
}

export interface ShownPlace extends OtherPlace {
  rank: PositionRank;
  since: DirectoryPlace['since'];
}

export interface ShownPerson extends Omit<DirectoryPerson, 'places'> {
  /** The highest level first. */
  places: ShownPlace[];
}

/** Somebody a Structure page names who holds no position that is listed. */
export interface OtherPerson {
  name: string;
  /** Whether the register ties their row to a Telegram account. */
  known: boolean;
  places: OtherPlace[];
}

export interface PeoplePageAnswer extends Omit<PeopleDirectory, 'people'> {
  people: ShownPerson[];
  others: OtherPerson[];
  /** False while no row of a Structure page is stored. */
  structure: boolean;
}

/** The highest first. */
const LEVELS: readonly PlaceLevel[] = ['chairperson', 'branch-leadership', 'executive', 'head-of-office', 'officer', 'member'];
const RANK_OF_LEVEL: Readonly<Record<StructureRoleLevel, PositionRank>> = { chairperson: 'leadership', 'branch-leadership': 'leadership', executive: 'executive', 'head-of-office': 'officer', officer: 'officer' };

/** Secretary General or chairperson, then the deputy, then the Head of Strategy, then any other leader. */
export function leaderWord(title: string): number {
  const words = title.toLowerCase();
  if (words.includes('deputy')) return 1;
  if (/secretary|chair/.test(words)) return 0;
  return words.includes('strategy') ? 2 : 3;
}

/** Who was seen in groups and is in none of them now. */
export function leftEveryGroup(memberships: readonly { telegramId: number; status: string }[]): Set<number> {
  const inSome = new Set(memberships.filter(({ status }) => status === 'member').map(({ telegramId }) => telegramId));
  return new Set(memberships.map(({ telegramId }) => telegramId).filter((userId) => !inSome.has(userId)));
}

const nameWords = (name: string): string[] => normalizeName(name.replace(/['`´ʻʼ‘’]/g, '')).split(' ');

/** Two first names of which one only adds an ending to the other, as Javlon and Javlonbek do. */
function endingApart(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.length - short.length <= 4 && long.startsWith(short);
}

function fullNamesFit(a: readonly string[], b: readonly string[]): boolean {
  return a.length > 1 && a.length === b.length && a.slice(1).join(' ') === b.slice(1).join(' ') && (a[0] === b[0] || endingApart(a[0]!, b[0]!));
}

/** A listed person as the matching sees them. */
export interface ListedPerson {
  userId: number;
  name: string;
  places: readonly Pick<DirectoryPlace, 'country' | 'team' | 'rank'>[];
}

/** The rows of one person who is not listed, with the account the register ties them to. */
export interface UnlistedRows {
  account: number | null;
  rows: StructureRole[];
}

const leading = (rank: PositionRank): boolean => rank === 'leadership' || rank === 'executive';

function levelsAgree({ rank, team }: ListedPerson['places'][number], row: StructureRole): boolean {
  if (leading(rank)) return leading(RANK_OF_LEVEL[row.level]);
  return rank === 'officer' && RANK_OF_LEVEL[row.level] === 'officer' && team === row.team;
}

/** Whether a person and the rows of one name on the page of a country can be the same. */
function fits(person: ListedPerson, country: PositionCountry, rows: readonly StructureRole[]): boolean {
  const own = nameWords(person.name);
  const theirs = nameWords(rows[0]!.name);
  if (own.length > 1) return fullNamesFit(own, theirs);
  return own[0] === theirs[0] && rows.some((row) => person.places.some((place) => place.country === country && levelsAgree(place, row)));
}

function grouped<K, V>(values: readonly V[], keyOf: (value: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const value of values) {
    const key = keyOf(value);
    groups.set(key, [...(groups.get(key) ?? []), value]);
  }
  return groups;
}

/** Rows of one full name are one person's. A single first name does not say that, so each such row is its own. */
function samePersonKey(row: StructureRole): string | StructureRole {
  const words = nameWords(row.name);
  return words.length > 1 ? words.join(' ') : row;
}

/**
 * Whose each row is. The register's tie comes first. Without one, a listed person and a name on the page of a country are
 * the same only where each fits nobody else there. A full name matched anywhere is the same person in every country,
 * unless a namesake holds a position there.
 */
export function matchRows(listed: readonly ListedPerson[], rows: readonly StructureRole[], accounts: ReadonlyMap<string, number>): { theirs: Map<number, StructureRole[]>; rest: UnlistedRows[] } {
  const owners = new Map<StructureRole, number>();
  for (const row of rows) {
    const account = row.registerPersonId === null ? undefined : accounts.get(row.registerPersonId);
    if (account !== undefined) owners.set(row, account);
  }
  const inCountry = (person: ListedPerson, country: PositionCountry): boolean => person.places.some((place) => place.country === country);

  for (const country of POSITION_COUNTRIES) {
    const here = rows.filter((row) => row.branch === country);
    const matched = new Set(here.map((row) => owners.get(row)));
    const candidates = listed.filter((person) => !matched.has(person.userId) && inCountry(person, country));
    const names = [...grouped(here.filter((row) => !owners.has(row)), samePersonKey).values()];
    const pairs = names.flatMap((named) => candidates.filter((person) => fits(person, country, named)).map((person) => ({ person, named })));
    for (const { person, named } of pairs) {
      if (pairs.filter((pair) => pair.person === person).length > 1 || pairs.filter((pair) => pair.named === named).length > 1) continue;
      for (const row of named) owners.set(row, person.userId);
    }
  }

  const matched = [...owners];
  for (const row of rows) {
    const words = nameWords(row.name);
    if (owners.has(row) || words.length < 2) continue;
    const same = new Set(matched.filter(([other]) => nameWords(other.name).join(' ') === words.join(' ')).map(([, userId]) => userId));
    const [only] = same;
    if (same.size !== 1 || listed.some((person) => person.userId !== only && inCountry(person, row.branch) && fullNamesFit(nameWords(person.name), words))) continue;
    owners.set(row, only!);
  }

  const onPage = new Set(listed.map(({ userId }) => userId));
  const theirs = grouped(
    rows.filter((row) => onPage.has(owners.get(row)!)),
    (row) => owners.get(row)!,
  );
  const unlisted = rows.filter((row) => !onPage.has(owners.get(row)!));
  const rest = [...grouped(unlisted, (row) => owners.get(row) ?? samePersonKey(row)).values()].map(
    (own): UnlistedRows => ({ account: owners.get(own[0]!) ?? null, rows: own }),
  );
  return { theirs, rest };
}

/** A doubt somebody noted beside a role. */
const DOUBT = /\s*[([][^()[\]]*\bconfirm(?:ed|ation)?\b[^()[\]]*[)\]]|[\s,;:\u2013\u2014-]*\bto (?:be )?confirm(?:ed)?\b/gi;
/** A username, an address or a link written into a cell of the page. */
const CONTACT = /\S*(?:@|\b(?:t\.me|telegram\.me|telegram\.dog)\b|\btg:\/\/)\S*/gi;
/** A run of digits, however it is spaced and bracketed. */
const DIGITS = /[+([]*\d(?:[\d\s+().[\]\u2010-\u2013-]*\d)?[)\]]*/g;

/** The end of a span of years written short, as in 2026-27. */
const SHORT_SPAN = /\b((?:19|20)\d\d)\s*[\u2010-\u2013-]\s*\d\d\b/g;

const YEAR = /^(?:19|20)\d\d$/;

/** Five digits or more are a phone number or an id, unless they are years with at most one other number, of two digits at the most. */
function withoutNumber(run: string): string {
  const groups = run.replace(SHORT_SPAN, '$1').match(/\d+/g)!;
  const others = groups.filter((group) => !YEAR.test(group));
  const dated = !run.includes('+') && others.length < groups.length && others.length <= 1 && others.every((group) => group.length <= 2);
  if (groups.join('').length < 5 || dated) return run;
  // A bracket that closes or opens something outside the run stays.
  return run.replace(/[^()[\]]/g, '').replace(/\(\)|\[\]/g, '');
}

const REGIONAL = /^[Rr]egional [Cc]oordinators?(?:\s*\(([^()]+)\)|\s*[,:\u2013\u2014-]\s*([^()]+)|\s+(\p{Lu}[^()]*))$/u;

const cleaned = (text: string): string =>
  text
    .replace(DOUBT, '')
    .replace(CONTACT, '')
    .replace(DIGITS, withoutNumber)
    .replace(/[([]\s*[)\]]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:\u2013\u2014-]+|[\s,;:\u2013\u2014-]+$/g, '');

/** A part of a role that says its post is vacant, which says nothing of whoever holds the row. */
const VACANT = /\bvacant\b|(?:^|[:;,\u2013\u2014-])\s*vacancy\s*(?:\(.*\))?\s*$/i;
const withoutVacant = (role: string): string =>
  role
    .split('/')
    .filter((part) => !VACANT.test(part))
    .join('/');

/** Whether the row of somebody below the leadership says no team. */
const namesNoTeam = ({ level, team }: StructureRole): boolean => RANK_OF_LEVEL[level] !== 'leadership' && (team === 'leadership' || team === 'other');

/** The role of whoever heads Strategy, and of their deputy, who stands there too. */
const STRATEGY_HEAD = /\b(?:head|director) of strategy\b/i;

function teamOfRow({ level, team, role }: StructureRole): ShownTeam {
  if (level === 'chairperson') return null;
  if (level === 'branch-leadership') return team === 'strategy' || STRATEGY_HEAD.test(role) ? 'strategy' : null;
  return team === 'leadership' ? null : team;
}

function placeOfRow(row: StructureRole, team: ShownTeam): OtherPlace {
  const rank = RANK_OF_LEVEL[row.level];
  const role = cleaned(withoutVacant(row.role)) || (team === null || team === 'other' ? 'Leadership' : `${TEAM_NAMES[team]} ${rank}`);
  const regional = REGIONAL.exec(role);
  const region = regional ? (regional[1] ?? regional[2] ?? regional[3])!.trim() : null;
  return { country: row.branch, team, level: row.level, title: regional ? 'Regional Coordinator' : role, region };
}

const heightOf = ({ level, title }: OtherPlace): number => LEVELS.indexOf(level) * 10 + (level === 'branch-leadership' ? leaderWord(title) : 0);
const teamAt = (team: ShownTeam): number => [null, ...POSITION_TEAMS, 'other'].indexOf(team);
const byHeight = (a: OtherPlace, b: OtherPlace): number => heightOf(a) - heightOf(b) || POSITION_COUNTRIES.indexOf(a.country) - POSITION_COUNTRIES.indexOf(b.country) || teamAt(a.team) - teamAt(b.team);

/** In each team of a country the highest place, the highest first. */
function onePerTeam<P extends OtherPlace>(places: readonly P[]): P[] {
  const sorted = [...places].sort(byHeight);
  return sorted.filter((place, at) => sorted.findIndex((other) => other.country === place.country && other.team === place.team) === at);
}

const asShown = ({ country, team, rank, title, since }: DirectoryPlace): ShownPlace => ({
  country,
  team,
  rank,
  level: rank !== 'leadership' ? rank : country === 'Global' ? 'chairperson' : 'branch-leadership',
  title,
  region: null,
  since,
});

/** The places of positions as the page shows them: the Head of Strategy stands in Strategy, as the rows have it. */
function inStrategy(places: ShownPlace[]): ShownPlace[] {
  const heads = (place: ShownPlace): boolean => place.rank === 'leadership' && place.team === null && STRATEGY_HEAD.test(place.title);
  if (!places.some(heads)) return places;
  return onePerTeam(places.map((place) => (heads(place) ? { ...place, team: 'strategy', level: 'branch-leadership' } : place)));
}

/**
 * In a country with a row the rows say where somebody stands; elsewhere their positions do. A position in a team no row
 * of its country names stays beside them.
 */
function placesWith(held: readonly ShownPlace[], rows: readonly StructureRole[]): ShownPlace[] {
  const countries = new Set<PositionCountry>(rows.map(({ branch }) => branch));
  const named = rows.map((row): ShownPlace => {
    const there = held.filter(({ country }) => country === row.branch);
    const team = (namesNoTeam(row) ? there.find((place) => place.team !== null)?.team : undefined) ?? teamOfRow(row);
    // A position of the leadership may stand for any team: the lists it comes from know none.
    const since = (there.find((place) => place.team === team) ?? there.find((place) => place.team === null))?.since ?? null;
    return { ...placeOfRow(row, team), rank: RANK_OF_LEVEL[row.level], since };
  });
  const kept = held.filter(({ country, team }) => !countries.has(country) || (team !== null && !named.some((place) => place.country === country && place.team === team)));
  return onePerTeam([...inStrategy(kept), ...named]);
}

/** The places of somebody whose rows are already known, as the page shows them. */
export const placesByRows = (held: readonly DirectoryPlace[], rows: readonly StructureRole[]): ShownPlace[] => placesWith(held.map(asShown), rows);

/** The rows that name somebody, with nothing but the name left in it. */
export const namedRows = (stored: readonly StructureRole[]): StructureRole[] =>
  stored.flatMap((row) => {
    const name = cleaned(row.name);
    return name === '' ? [] : [{ ...row, name }];
  });

/**
 * The teams and vacancies of a page that shows these places. A place stays vacant only when neither a position, which the
 * directory counted, nor a place shown holds it. A team is led by its executive, and Strategy by a Head of Strategy too,
 * who is of the branch leadership. A deputy fills neither a team's place nor a country's leadership. The leadership of a
 * country whose leader is shown in Strategy is vacant unless another is shown in it.
 */
function teamsAndVacancies(directory: PeopleDirectory, places: readonly OtherPlace[]): Pick<PeopleDirectory, 'teams' | 'vacancies'> {
  const teams = POSITION_COUNTRIES.flatMap((country) =>
    POSITION_TEAMS.filter((team) => [...directory.teams, ...places].some((at) => at.country === country && at.team === team)).map((team) => ({ country, team })),
  );
  const fills = ({ level, title }: OtherPlace, team: Vacancy['team']): boolean =>
    level === (team === null ? 'chairperson' : 'executive') || (level === 'branch-leadership' && leaderWord(title) !== 1);
  const taken = ({ country, team }: Vacancy): boolean => places.some((place) => place.country === country && place.team === team && fills(place, team));
  const moved = POSITION_COUNTRIES.filter(
    (country) =>
      places.some((place) => place.country === country && place.team === 'strategy' && place.level === 'branch-leadership') &&
      !directory.vacancies.some((vacancy) => vacancy.country === country && vacancy.team === null),
  ).map((country): Vacancy => ({ country, team: null, rank: 'leadership' }));
  const added = teams.filter((at) => !directory.teams.some((other) => other.country === at.country && other.team === at.team)).map(({ country, team }): Vacancy => ({ country, team, rank: 'executive' }));
  const vacancies = [...directory.vacancies, ...moved, ...added]
    .filter((vacancy) => !taken(vacancy))
    .sort((a, b) => POSITION_COUNTRIES.indexOf(a.country) - POSITION_COUNTRIES.indexOf(b.country) || teamAt(a.team) - teamAt(b.team));
  return { teams, vacancies };
}

export const rankOfPlace = ({ level }: OtherPlace): PositionRank => (level === 'member' ? 'member' : RANK_OF_LEVEL[level]);

export type StructureStore = Pick<Store, 'listStructureRoles' | 'getRegisterPerson' | 'listGroupMemberships'>;

/** The Telegram account of each register entry a row names, where that is proven. */
async function tiedAccounts(store: StructureStore, rows: readonly StructureRole[]): Promise<Map<string, number>> {
  const ids = [...new Set(rows.flatMap(({ registerPersonId }) => (registerPersonId === null ? [] : [registerPersonId])))];
  const entries = await Promise.all(ids.map((id) => store.getRegisterPerson(id)));
  return new Map(entries.flatMap((entry) => (entry === null || entry.telegramId === null || entry.telegramIdByUsername ? [] : [[entry.id, entry.telegramId] as const])));
}

/**
 * The rows of somebody who was removed from the country of the row. They are theirs by the register's tie or by the
 * names, as for listed people.
 */
function rowsOfRemoved(listed: readonly ListedPerson[], removed: readonly ListedPerson[], rows: readonly StructureRole[], accounts: ReadonlyMap<string, number>): Set<StructureRole> {
  if (removed.length === 0) return new Set();
  const everybody = new Map(listed.map((person) => [person.userId, person]));
  // Somebody removed from one country and listed in another is one person, with both.
  for (const person of removed) everybody.set(person.userId, { ...person, places: [...(everybody.get(person.userId)?.places ?? []), ...person.places] });
  const { theirs } = matchRows([...everybody.values()], rows, accounts);
  return new Set(removed.flatMap(({ userId, places }) => (theirs.get(userId) ?? []).filter((row) => places.some(({ country }) => country === row.branch))));
}

const firstHeight = ({ places }: { places: readonly OtherPlace[] }): number => Math.min(...places.map(heightOf));
const byStanding = (a: { name: string; places: OtherPlace[] }, b: { name: string; places: OtherPlace[] }): number => firstHeight(a) - firstHeight(b) || a.name.localeCompare(b.name, 'en');

/**
 * The page with the places of the Structure pages laid over the directory. `keys` says which account each listed key is;
 * `removed` reads who was removed from a country, with the places they had there, whose rows of it are not shown.
 * Without a stored row the positions alone say where somebody stands.
 */
export async function withStructure(store: StructureStore, directory: PeopleDirectory, keys: ReadonlyMap<string, number>, removed: () => Promise<readonly ListedPerson[]>): Promise<PeoplePageAnswer> {
  const stored = await store.listStructureRoles();
  const people = directory.people.map((person): ShownPerson => ({ ...person, places: person.places.map(asShown) }));
  if (stored.length === 0) {
    const held = people.map((person): ShownPerson => ({ ...person, places: inStrategy(person.places) }));
    return { ...directory, ...teamsAndVacancies(directory, held.flatMap(({ places }) => places)), people: held, others: [], structure: false };
  }

  const rows = namedRows(stored);
  const listed = directory.people.flatMap(({ key, name, places }) => (keys.has(key) ? [{ userId: keys.get(key)!, name, places }] : []));
  const accounts = await tiedAccounts(store, rows);
  const hidden = rowsOfRemoved(listed, await removed(), rows, accounts);
  const matched = matchRows(listed, rows, accounts);
  const visible = (own: readonly StructureRole[]): StructureRole[] => own.filter((row) => !hidden.has(row));
  const theirs = new Map([...matched.theirs].map(([userId, own]) => [userId, visible(own)]));
  const rest = matched.rest.flatMap(({ account, rows: own }): UnlistedRows[] => (visible(own).length === 0 ? [] : [{ account, rows: visible(own) }]));
  const gone = rest.some(({ account }) => account !== null) ? leftEveryGroup(await store.listGroupMemberships()) : new Set<number>();

  const shown = people.map((person) => {
    const own = theirs.get(keys.get(person.key)!);
    return { ...person, places: own === undefined ? inStrategy(person.places) : placesWith(person.places, own) };
  });
  shown.sort((a, b) => byStanding(a, b) || a.key.localeCompare(b.key, 'en'));
  const others = rest
    .filter(({ account }) => account === null || !gone.has(account))
    .map(({ account, rows: own }): OtherPerson => ({ name: own[0]!.name, known: account !== null, places: onePerTeam(own.map((row) => placeOfRow(row, teamOfRow(row)))) }));
  others.sort(byStanding);

  const places = [...shown, ...others].flatMap((person): OtherPlace[] => person.places);
  return { ...directory, ...teamsAndVacancies(directory, places), people: shown, others, structure: true };
}
