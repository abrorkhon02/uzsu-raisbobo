// What the People page shows, read out of the answer: who stands in a branch and in a team of it, in which order, under
// which line, and what the reader may invite to there. No node is made here.
//
// A "slot" is a team of a branch as the page has it: a team's own name, `leadership`, or `other` for somebody the
// Structure page puts in no team. An "entry" is one person, listed (`person`, with a key) or only named on a Structure
// page (`other`).

import { LEADERSHIP, LEADERSHIP_TITLES, OTHER } from './formRules.js?v=e3201741fad0';

export const COUNTRIES = [['Global', 'Global'], ['DE', 'Germany'], ['UK', 'UK']];
export const COUNTRY_NAMES = Object.fromEntries(COUNTRIES);
const NAMES = { [LEADERSHIP]: 'Leadership', operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy', other: 'Other' };
export const slotName = (slot) => NAMES[slot];
const SLOTS = Object.keys(NAMES).slice(1);

/** The painted emblem of each branch. */
export const EMBLEMS = {
  Global: '/app/assets/emblem-global.webp?v=44a71716865d',
  DE: '/app/assets/emblem-germany.webp?v=afac17f47aca',
  UK: '/app/assets/emblem-uk.webp?v=cdc324c278fc',
};

/** The grounds of the painted pictures: a branch and a team each have their own. */
export const COUNTRY_GROUNDS = { Global: 'blue', DE: 'walnut', UK: 'plum' };
const GROUNDS = { [LEADERSHIP]: 'lead', operations: 'green', infocom: 'brick', 'finance-coop': 'ochre', it: 'navy', strategy: 'sage', other: 'slate' };
export const slotGround = (slot) => GROUNDS[slot];

/** The object of the leadership and of each team, a picture with a clear ground; `other` has none. */
export const SLOT_OBJECTS = {
  [LEADERSHIP]: '/app/assets/team-leadership.webp?v=d403ea51cc13',
  operations: '/app/assets/team-operations.webp?v=55955b9fc93c',
  infocom: '/app/assets/team-infocom.webp?v=0f426a5de1f2',
  'finance-coop': '/app/assets/team-finance-coop.webp?v=7542372766c1',
  it: '/app/assets/team-it.webp?v=9965ebac35da',
  strategy: '/app/assets/team-strategy.webp?v=a13f6318a6d1',
};

/** The highest first. */
const LEVELS = ['chairperson', 'branch-leadership', 'executive', 'head-of-office', 'officer', 'member'];
const rankOf = ({ rank, level }) => rank ?? { chairperson: 'leadership', 'branch-leadership': 'leadership', executive: 'executive', 'head-of-office': 'officer', officer: 'officer', member: 'member' }[level];
export const levelOf = ({ rank, level }) => level ?? (rank === 'leadership' ? 'branch-leadership' : rank);

/** The team of a place. Only the leadership itself stands in Leadership: a role of no team below it is `other`. */
export const slotOf = (place) => (place.team !== null ? place.team : rankOf(place) === 'leadership' ? LEADERSHIP : 'other');

/** Secretary General or chairperson, then the deputy, then the Head of Strategy, then any other leader; as the server orders them. */
function word(title) {
  const words = title.toLowerCase();
  if (words.includes('deputy')) return 1;
  if (/secretary|chair/.test(words)) return 0;
  return words.includes('strategy') ? 2 : 3;
}

const heightOf = (place) => LEVELS.indexOf(levelOf(place)) * 10 + (rankOf(place) === 'leadership' ? word(place.title) : 0);

/** Everybody the page knows, each once: the listed people, then those only a Structure page names. */
export const everybody = (data) => [
  ...data.people.map((person) => ({ key: person.key, name: person.name, places: person.places, person })),
  ...(data.others ?? []).map((other) => ({ key: null, name: other.name, places: other.places, other })),
];

/** A person without an account on Rais. */
export const notOnRais = (entry) => entry.other !== undefined && entry.other.known !== true;

const byName = (a, b) => a.name.localeCompare(b.name, 'en');

/** The people of one team of a branch with their place there, the highest first. */
function members(data, country, slot) {
  return everybody(data)
    .flatMap((entry) => {
      const place = entry.places.find((each) => each.country === country && slotOf(each) === slot);
      return place === undefined ? [] : [{ ...entry, place }];
    })
    .sort((a, b) => heightOf(a.place) - heightOf(b.place) || byName(a, b));
}

export const invitesIn = (data, country, slot) => (data.invites ?? []).filter((invite) => invite.place.country === country && invite.place.team === slot);

const offered = (data) => data.may?.invite ?? [];
export const mayInviteAnywhere = (data) => offered(data).length > 0;
const offers = (data, country, slot, rank) => offered(data).some((place) => place.country === country && (place.team ?? LEADERSHIP) === slot && place.rank === rank);

/** The rank a role of the Structure page is invited as. */
const invitedRank = (place) => (levelOf(place) === 'member' ? 'member' : rankOf(place));

/** The slot of the place somebody named there is invited to: a leader's is the leadership's, whatever team they head. */
export const invitedSlot = (slot, place) => (invitedRank(place) === LEADERSHIP ? LEADERSHIP : slot);

/** Whether the reader may invite somebody who is named there and is not on Rais. */
export const mayInviteTo = (data, country, slot, place) => offers(data, country, invitedSlot(slot, place), invitedRank(place));

/** Which of `titles`, those of the leadership in their order, a leader's role is; -1 for none of them. */
export function leadershipTitle(titles, { title, level }) {
  const listed = titles.indexOf(title);
  const at = word(title);
  // A chairperson is none of the titles, though the order of the leaders puts them where the Secretary General stands.
  const chair = level === 'chairperson' || (at === 0 && !/secretary/i.test(title));
  return listed >= 0 || chair || at >= titles.length ? listed : at;
}

/** What an invite to somebody named there asks for: the team, the position and, for a role that is none of the titles, its words. */
export function invitedPlace(slot, place) {
  const team = invitedSlot(slot, place);
  if (team !== LEADERSHIP) return { team, position: levelOf(place) === 'head-of-office' ? 'officer' : levelOf(place) };
  const position = LEADERSHIP_TITLES[leadershipTitle(LEADERSHIP_TITLES, place)];
  return position === undefined ? { team, position: OTHER, title: place.title } : { team, position };
}

/** The first word of a name, which is what an invite asks for. */
export const firstNameOf = (name) => name.trim().split(/\s+/)[0];

/**
 * The open invite for the place somebody without an account is named in, under their first name. A leader's role in their
 * own words is a place of its own, so the title counts too.
 */
export function inviteFor(data, country, slot, entry) {
  if (!notOnRais(entry)) return undefined;
  const asked = invitedPlace(slot, entry.place);
  const first = folded(firstNameOf(entry.name));
  const titled = (title) => asked.title === undefined || folded(title ?? '') === folded(asked.title);
  return (data.invites ?? []).find(({ firstName, place }) => place.country === country && place.team === asked.team && place.position === asked.position && titled(place.title) && folded(firstNameOf(firstName)) === first);
}

/**
 * One team of a branch, or its leadership. `vacant` is what the answer says of the lead's place, and `invite` says that the
 * reader may fill it. `top` is whoever leads it: the executive or a leader, else null. Nobody stands in a vacant place, so a
 * deputy there is one of the others.
 */
export function slotView(data, country, slot) {
  const all = members(data, country, slot);
  const rank = slot === LEADERSHIP ? LEADERSHIP : 'executive';
  const team = slot === LEADERSHIP ? null : slot;
  const vacant = slot !== 'other' && data.vacancies.some((each) => each.country === country && each.team === team);
  const leads = !vacant && (slot === LEADERSHIP || (slot !== 'other' && all.length > 0 && LEVELS.indexOf(levelOf(all[0].place)) <= LEVELS.indexOf('executive')));
  const top = leads ? (all[0] ?? null) : null;
  const invite = vacant && offers(data, country, slot, rank);
  return { country, slot, all, top, rest: all.filter((entry) => entry !== top), count: all.length, vacant, invite };
}

/** The teams a branch shows: those it has or has an open invite for, and `other` only where somebody stands in it. */
export const teamsOf = (data, country) =>
  SLOTS.filter((slot) => members(data, country, slot).length > 0 || (slot !== 'other' && (data.teams.some((each) => each.country === country && each.team === slot) || invitesIn(data, country, slot).length > 0))).map((slot) => slotView(data, country, slot));

export const countryCount = (data, country) => everybody(data).filter((entry) => entry.places.some((place) => place.country === country)).length;
export const totalCount = (data) => everybody(data).length;

/** The faces of a branch on its tile, up to three with an account and its leaders first, and the number of everybody else. */
export function countryFaces(data, country) {
  const listed = [LEADERSHIP, ...SLOTS].flatMap((slot) => members(data, country, slot)).filter((entry) => entry.person !== undefined);
  const shown = listed.filter((entry, at) => listed.findIndex((other) => other.key === entry.key) === at).slice(0, 3);
  return { shown, more: countryCount(data, country) - shown.length };
}

/**
 * The faces beside a team's executive: all of up to three, from four on two of them and the number not shown. Those
 * with an account come first, with a picture and without one in turn.
 */
export function moreFaces({ rest }) {
  const listed = rest.filter((entry) => entry.person !== undefined);
  const pictured = listed.filter((entry) => entry.person.face !== null);
  const plain = listed.filter((entry) => entry.person.face === null);
  const inTurn = Array.from({ length: listed.length }, (_, at) => [pictured[at], plain[at]])
    .flat()
    .filter((entry) => entry !== undefined);
  const shown = [...inTurn, ...rest.filter((entry) => entry.person === undefined)].slice(0, rest.length > 3 ? 2 : 3);
  return { shown, more: rest.length - shown.length };
}

/** What a department is called in the roles of its own people. */
const OWN_NAMES = {
  operations: ['Operations'],
  infocom: ['InfoCom'],
  'finance-coop': ['Finance & Cooperation', 'Finance and Cooperation', 'Finance'],
  it: ['IT Department', 'IT'],
  strategy: ['Strategy'],
};

/** A role without the name of the department whose heading it stands under: "IT Department Officer" is "Officer" there. */
export function withoutOwnName(title, slot) {
  const lower = title.toLowerCase();
  for (const name of OWN_NAMES[slot] ?? []) {
    const own = name.toLowerCase();
    let rest = '';
    if (lower.startsWith(`${own} `)) rest = title.slice(own.length + 1);
    else if (lower.endsWith(`, ${own}`)) rest = title.slice(0, -(own.length + 2));
    // In "Strategy & Development Officer" the word belongs to a longer name.
    if (/^(?!and\b)\p{L}/iu.test(rest)) return `${rest[0].toUpperCase()}${rest.slice(1)}`;
  }
  return title;
}

/**
 * A role as it stands under its team's name, which says the team already; `region: false` under a region's heading and
 * `headed` under a department's heading, which says the department's name.
 */
export function roleLine(place, { short = true, region = true, headed = false } = {}) {
  const slot = slotOf(place);
  const rank = rankOf(place);
  const own = headed ? withoutOwnName(place.title, slot) : place.title;
  const title = short && place.title === `${NAMES[slot]} ${rank}` ? `${rank[0].toUpperCase()}${rank.slice(1)}` : own;
  return !region || place.region === null || place.region === undefined ? title : `${title}, ${place.region}`;
}

/**
 * The people of a team under its executive: the Head of Office, then the officers, who are whoever has no region, then
 * each region by name.
 */
export function branchesOf({ rest }) {
  const office = rest.filter((entry) => levelOf(entry.place) === 'head-of-office');
  const others = rest.filter((entry) => !office.includes(entry));
  const named = [...new Set(others.flatMap((entry) => (entry.place.region ? [entry.place.region] : [])))].sort((a, b) => a.localeCompare(b, 'en'));
  return {
    office,
    officers: others.filter((entry) => !entry.place.region),
    regions: named.map((region) => ({ region, people: others.filter((entry) => entry.place.region === region) })),
  };
}

/** A name as the search compares it: without case, accents and any kind of apostrophe. */
export const folded = (text) =>
  text
    .normalize('NFD')
    .replace(/[\p{M}'`\u00b4\u2018\u2019\u02b9\u02bb\u02bc\u2032]/gu, '')
    .toLowerCase();

/** Everybody of all countries, with an account or not, and every open invite, whose names hold all the words. */
export function search(data, words) {
  const fits = (name) => words.every((each) => folded(name).includes(each));
  return {
    people: everybody(data).filter((entry) => fits(entry.name)),
    invites: (data.invites ?? []).filter((invite) => fits(invite.firstName)),
  };
}
