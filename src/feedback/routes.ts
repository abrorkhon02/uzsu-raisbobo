// Who reads a case. Fixed rules in code: a model may propose the kind and the persons, never the readers.
// The one rule above all others is that nobody reads feedback about themselves.

export const CASE_KINDS = ['IDEA', 'FEEDBACK', 'PERSON', 'COMPLIANCE'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

/** The countries that have a leadership group of their own. */
export type TeamCountry = 'DE' | 'UK';
export const CASE_COUNTRIES = ['DE', 'UK', 'Global'] as const satisfies readonly (TeamCountry | 'Global')[];
export type CaseCountry = (typeof CASE_COUNTRIES)[number];

/**
 * `team`: the open leadership topic of a country. `confidential`: the confidential readers of a country, and the Star
 * Chamber when the case is about a person. `star`: the Star Chamber. `global`: UzSU Global only. `about_global`: the
 * people who read feedback about UzSU Global itself.
 */
export type Route = 'team' | 'confidential' | 'star' | 'global' | 'about_global';

/** A person the case is about. Without a Telegram id nobody can tell which groups the person is in: not resolved. */
export interface Subject {
  telegramId: number | null;
  /** Null when it is not known; in a stored case also when its persons are of several countries. */
  country: CaseCountry | null;
}

/** What the route depends on. */
export interface CaseFacts {
  kind: CaseKind;
  country: CaseCountry;
  subjects: readonly Subject[];
  /** The sender chose "UzSU Global only". */
  globalOnly: boolean;
}

export type GroupKind = 'TEAM' | 'CONFIDENTIAL' | 'STAR';

export interface GroupPlace {
  kind: GroupKind;
  chatId: number;
  topicId: number | null;
}

/** A group, or a list of people, as it is right now. */
export interface Circle {
  /** Where it is written to; null for a list of people. */
  place: GroupPlace | null;
  /** Null when the members could not be read. */
  members: ReadonlySet<number> | null;
}

export interface Circles {
  global: readonly number[];
  /** By the country of the case. */
  aboutGlobal: Record<CaseCountry, readonly number[]>;
  globalOnlyAbout: readonly number[];
  starChamber: Circle;
  countries: Record<TeamCountry, { team: Circle; confidential: Circle | null }>;
}

/** The readers of a case, and how each is reached: in one of the groups, or else by private message. */
export interface Readers {
  state: 'ok';
  route: Route;
  readers: readonly number[];
  groups: readonly GroupPlace[];
  people: readonly number[];
  /** The members of a group could not be read, so these are not the usual readers. */
  unread: boolean;
}

export type Routing = Readers | { state: 'no_reader' };

/** From the widest audience to the narrowest; `about_global` stands apart. */
const NARROWER: readonly Route[] = ['team', 'confidential', 'star', 'global'];

/** The route of a new case and its readers. */
export function routeOf(facts: CaseFacts, circles: Circles): Routing {
  const route = routeFor(facts, circles);
  return route === 'unread' ? privately('global', circles.global, facts.subjects, true) : readersOn(route, facts, circles);
}

/**
 * The readers of a stored case now. A change of the settings or of a person's groups can narrow the audience of the
 * stored route, never bring in a reader whom that route would not give.
 */
export function routingNow(stored: Route, facts: CaseFacts, circles: Circles): Routing {
  const { subjects } = facts;
  if (stored === 'about_global') return readersOn(stored, facts, circles);
  const now = routeFor(facts, circles);
  if (now === 'about_global') {
    const before = readersOn(stored, facts, circles);
    if (before.state === 'no_reader') return before;
    const still = circles.aboutGlobal[facts.country].filter((person) => before.readers.includes(person));
    return readersOn(now, facts, { ...circles, aboutGlobal: { ...circles.aboutGlobal, [facts.country]: still } });
  }
  if (stored !== 'global' && now === 'unread') return privately('global', circles.global, subjects, true);
  // The Star Chamber reads a confidential case only when it is about somebody.
  if (stored === 'confidential' && now === 'star' && subjects.length === 0) return readersOn('global', facts, circles);
  return readersOn(now === 'unread' || NARROWER.indexOf(stored) > NARROWER.indexOf(now) ? stored : now, facts, circles);
}

/** First match wins. `unread`: whether the case is about the leadership cannot be told now. */
function routeFor({ kind, country, subjects, globalOnly }: CaseFacts, circles: Circles): Route | 'unread' {
  const { starChamber, countries } = circles;
  if (subjects.some(isIn(circles.global))) return 'about_global';
  if (globalOnly || subjects.some(isIn(circles.globalOnlyAbout)) || subjects.some(isUnresolved)) return 'global';
  if (subjects.length > 0) {
    const leadership = [starChamber, countries.DE.team, countries.UK.team];
    if (leadership.some((circle) => circle.members === null)) return 'unread';
    if (leadership.some((circle) => subjects.some(isIn([...circle.members!])))) return 'star';
    return confidentialOf(commonCountry(subjects), circles) === null ? 'star' : 'confidential';
  }
  if (kind === 'PERSON' || kind === 'COMPLIANCE') return confidentialOf(country, circles) === null ? 'star' : 'confidential';
  return country === 'Global' ? 'star' : 'team';
}

function readersOn(route: Route, facts: CaseFacts, circles: Circles): Routing {
  const { country, subjects } = facts;
  // An unresolved person may be one of the people of aboutGlobal.
  if (route === 'about_global') return subjects.some(isUnresolved) ? { state: 'no_reader' } : privately(route, circles.aboutGlobal[country], subjects);
  if (route === 'global') return privately(route, circles.global, subjects);
  const used = circlesOf(route, subjects.length > 0 ? commonCountry(subjects) : country, subjects.length > 0, circles);
  if (used.some((circle) => circle.members === null)) return privately('global', circles.global, subjects, true);
  const readers = without([...new Set(used.flatMap((circle) => [...circle.members!]))], subjects);
  if (readers.length === 0) return privately('global', circles.global, subjects);
  const open = used.filter((circle) => circle.place !== null && !subjects.some(isIn([...circle.members!])));
  return {
    state: 'ok',
    route,
    readers,
    groups: open.map((circle) => circle.place!),
    people: readers.filter((reader) => !open.some((circle) => circle.members!.has(reader))),
    unread: false,
  };
}

function circlesOf(route: 'team' | 'confidential' | 'star', country: CaseCountry | null, aboutPerson: boolean, circles: Circles): Circle[] {
  if (route === 'team' && country !== null && country !== 'Global') return [circles.countries[country].team];
  const confidential = route === 'confidential' ? confidentialOf(country, circles) : null;
  if (confidential === null) return [circles.starChamber];
  return aboutPerson ? [confidential, circles.starChamber] : [confidential];
}

function privately(route: Route, people: readonly number[], subjects: readonly Subject[], unread = false): Routing {
  const readers = without(people, subjects);
  return readers.length === 0 ? { state: 'no_reader' } : { state: 'ok', route, readers, groups: [], people: readers, unread };
}

const isIn =
  (people: readonly number[]) =>
  ({ telegramId }: Subject): boolean =>
    telegramId !== null && people.includes(telegramId);

const isUnresolved = ({ telegramId }: Subject): boolean => telegramId === null;

const without = (people: readonly number[], subjects: readonly Subject[]): number[] => people.filter((person) => !subjects.some(isIn([person])));

const confidentialOf = (country: CaseCountry | null, circles: Circles): Circle | null => (country === null || country === 'Global' ? null : circles.countries[country].confidential);

/** The one country all these people belong to; null when they are of several or it is not known. */
export function commonCountry(subjects: readonly Subject[]): CaseCountry | null {
  const [first, ...others] = new Set(subjects.map((subject) => subject.country));
  return others.length > 0 ? null : (first ?? null);
}
