// What the forms of the Mini App share: the places a position may be given in, as their lists offer them, and what a
// typed value must be. The card that adjusts a claim, the sheet that invites and the details form read the same rules.

export const TITLE_MAX = 64;
export const MAX_CHARS = 64;
export const LEADERSHIP = 'leadership';
export const OTHER = 'other';
const COUNTRIES = { DE: 'Germany', UK: 'UK', Global: 'Global' };
const TEAMS = { operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy', [LEADERSHIP]: 'Leadership' };
export const LEADERSHIP_TITLES = ['Secretary General', 'Deputy', 'Head of Strategy'];
const RANKS = { executive: 'Executive', officer: 'Officer', member: 'Member' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const countryWord = (value) => COUNTRIES[value] ?? value;
export const teamWord = (value) => TEAMS[value] ?? value;
export const positionWord = (value) => (value === OTHER ? 'Something else' : (RANKS[value] ?? value));

export const emailFits = (value) => value.length <= 254 && EMAIL.test(value);
/** A name as the server takes it, already trimmed. */
export const nameFits = (value) => [...value].length >= 2 && [...value].length <= MAX_CHARS && !value.includes('@') && !/\p{Cc}/u.test(value);

const unique = (values) => [...new Set(values)];

/** What the lists offer for `choice`, from the places the server sent and nothing else. */
export function offered(places, { country, team }) {
  const countries = unique(places.map((place) => place.country));
  const at = countries.includes(country) ? country : countries[0];
  const found = unique(places.filter((place) => place.country === at).map((place) => place.team));
  const teams = [...found.filter((one) => one !== LEADERSHIP), ...found.filter((one) => one === LEADERSHIP)];
  const within = teams.includes(team) ? team : teams[0];
  const ranks = places.filter((place) => place.country === at && place.team === within).map((place) => place.rank);
  const positions =
    within === LEADERSHIP
      ? [...LEADERSHIP_TITLES, OTHER]
      : [...Object.keys(RANKS).filter((rank) => ranks.includes(rank)), ...(ranks.includes('member') ? [OTHER] : [])];
  return { countries, teams, positions, country: at, team: within };
}

/** The choice brought into what is offered for it. */
export function fitted(places, choice) {
  const lists = offered(places, choice);
  const position = lists.positions.includes(choice.position) ? choice.position : lists.positions[0];
  return { lists, choice: { ...choice, country: lists.country, team: lists.team, position } };
}

export const titleProblem = (value) => {
  const text = value.trim();
  if (text === '') return 'Enter a title';
  if ([...text].length > TITLE_MAX) return `At most ${TITLE_MAX} characters`;
  return [...text].length < 2 || text.includes('@') || /\p{Cc}/u.test(text) ? 'Check the title' : '';
};
