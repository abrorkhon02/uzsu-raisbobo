import type { RightsRegister } from '../accessRegister';
import { INVITEE_REGISTER_SCAN } from '../calendar/invitees';
import { peopleStatus, topLeadership } from '../copy';
import { redactAddresses } from '../format/cardAddresses';
import { workspaceCountry } from '../linear/country';
import { matchWorkspaceLabel, storedLabel } from '../linear/identifier';
import { accountRight, inviteCancelRight, workspaceRight, type PeopleFactsDeps } from '../linear/peopleFacts';
import type { AccountAction, PeopleRight } from '../linear/peopleRights';
import type { TeamAccess } from '../linear/teamAccess';
import type { LinearAccount, LinearClient, LinearTeam } from '../linear/types';
import { redactEmails } from '../notion/write';
import type { People } from '../people';
import { sentence } from '../services/updateIssues';
import type { RegisterPerson, Store } from '../store/types';
import { singleLine, truncate } from '../text';
import { reasonShown, workspaceShown } from './peopleCards';
import { MAX_COUNTED_TASKS, MAX_PEOPLE_PLACES, MAX_TASK_TITLES, SAME_PERSON, type CardPerson, type OpenTasks, type PeopleCardKind, type PeoplePayload, type PeoplePlaceStep } from './peopleSchemas';
import type { TurnFacts } from './runner';

// Builds the card for a change of somebody's Linear access: who is meant, where they have an account, and what the asker
// may do there. Nothing is written here; the press checks all of it again.

export const PEOPLE_PRIVATE_ONLY = 'Changes to who is in Linear work in a private chat with me.';
export const PEOPLE_NOT_OWN_WORDS =
  "Nobody's Linear access is changed on words that are not the person's own: it takes a plain message or voice message in Telegram, or a typed message in the app, with no file, photo, forward, quote, edit or search in the turn. Ask them to write it as a message of its own, with the name or address. Nothing was proposed.";
export const PEOPLE_NOT_NAMED = 'This message does not name that person. Ask whom they mean, by full name or email address. Nothing was proposed.';

/** What was asked for, after the input is read. */
export type PeopleCall =
  | { name: 'linear_remove'; person: string; teams: readonly string[] }
  | { name: 'linear_suspend' | 'linear_reactivate' | 'linear_cancel_invite'; person: string; workspaces?: readonly string[] };

export interface PeopleToolDeps {
  linear: LinearClient;
  access: RightsRegister;
  people: People;
  store: Store;
  /** Whose tasks the asker reaches: the card names and counts no others. */
  teamAccess: Pick<TeamAccess, 'linearFor'>;
  /** The one team a key or name means; throws when there is none or more than one. */
  team: (name: string) => Promise<LinearTeam>;
}

/** The card to post, or why there is none, in words for the model. */
export type PeopleCardDraft = { card: PeoplePayload } | { refused: string; reason: string } | { nothing: string };

const refused = (reason: string, message: string): { refused: string; reason: string } => ({ reason, refused: message.endsWith('Nothing was proposed.') ? message : `${message} Nothing was proposed.` });

/**
 * Whether the words of the turn are the asker's own and nothing else is in it. In Telegram that is `inviteEligible`; in the
 * app, which is signed in and private, a typed message without a file or a quote, or one that changes the asker's own card
 * about a person (`typedInApp`).
 */
export function onlyOwnWords(turn: TurnFacts | undefined, fileTurn: boolean): turn is TurnFacts {
  if (turn === undefined || fileTurn) return false;
  if (turn.inviteEligible !== true && turn.typedInApp !== true) return false;
  return turn.othersText !== true && turn.scheduled !== true && turn.taggedOthers !== true && turn.untrusted !== true;
}

const EMAIL = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;
/** The case endings an Uzbek sentence puts on a name: "Bekni", "Bekdan". */
const NAME_ENDINGS = '(?:ni|ning|ga|ka|dan|da)?';
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function nameWritten(typed: string, part: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${literal(part)}${NAME_ENDINGS}(?![\\p{L}\\p{N}])`, 'iu').test(typed);
}
function addressWritten(typed: string, address: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}._%+-])${literal(address)}(?![\\p{L}\\p{N}_@-]|\\.[\\p{L}\\p{N}])`, 'iu').test(typed);
}
const nameParts = (name: string): string[] => name.split(/[^\p{L}\p{N}'‘’ʻʼ`-]+/u).filter((part) => part.length > 1);

/**
 * Whether the words that named somebody in the register also fit the name Linear has for the account: a word is in both,
 * and one of the two holds nothing the other lacks. A single letter stands for a word that starts with it.
 */
function fitsLinearName(words: readonly string[], linearName: string): boolean {
  const plain = (text: string): string => text.toLowerCase().replace(/[‘’ʻʼ`]/g, "'");
  const named = words.map(plain);
  const held = plain(linearName).split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
  const same = (a: string, b: string): boolean => a === b || (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));
  const within = (some: readonly string[], all: readonly string[]): boolean => some.every((a) => all.some((b) => same(a, b)));
  return named.some((word) => held.includes(word)) && (within(named, held) || within(held, named));
}

interface Meant {
  /** The name the people register or people.json has, else the address. */
  name: string;
  /** Whether what the asker wrote also names an account with this name in Linear; an address written out names it whatever the name. */
  fits: (linearName: string) => boolean;
  /** Every address the person may have an account under. */
  emails: string[];
}

/** Whether the call means the person of the card under change: by the word for it, or as the card shows them to the asker or to the model. */
export function isCardPerson(person: string, { email, name }: CardPerson): boolean {
  const given = person.trim().toLowerCase();
  return [SAME_PERSON, email, name, `${name} (${email})`, redactAddresses(email), `${name} (${redactAddresses(email)})`].some((known) => known.toLowerCase() === given);
}

/**
 * Why the card under change may not stay for its person `kept`, null when it may. The model says that it stays, so the
 * words are read too: they must not name somebody else, by an address or by a name in the register or people.json, not
 * even beside `kept`, since "replace A with B" names both. A name the two share names nobody else.
 */
export async function namesAnother({ people, store }: Pick<PeopleToolDeps, 'people' | 'store'>, typed: string, kept: CardPerson): Promise<{ refused: string; reason: string } | null> {
  const email = kept.email.toLowerCase();
  // A name within an address names nobody by itself.
  const parts = typed.split(/[\s<>()]+/);
  const words = parts.filter((part) => !EMAIL.test(part)).join(' ');
  const written = (name: string, username?: string | null): string[] => [...new Set([...nameParts(name), ...(username == null ? [] : [username.replace(/^@/, '')])].map((part) => part.toLowerCase()))].filter((part) => nameWritten(words, part));
  const known = [
    ...(await store.findRegisterPeople({ limit: INVITEE_REGISTER_SCAN })).map((entry) => ({ name: entry.name, email: entry.email, words: written(entry.name, entry.telegramUsername) })),
    ...people.all.map((person) => ({ name: person.name, email: person.linearEmail, words: written(person.name, person.telegramUsername) })),
  ];
  const own = new Set([...(EMAIL.test(kept.name) ? [] : written(kept.name)), ...known.flatMap((other) => (other.email?.toLowerCase() === email ? other.words : []))]);
  const others = [...new Set(known.filter((other) => other.email?.toLowerCase() !== email && other.words.some((word) => !own.has(word))).map(({ name }) => name))];
  if (others.length > 0) return refused('other_person', `The message names somebody other than the person of the card: ${others.slice(0, 8).join(', ')}. Give the person it names, or ask which one they mean, by full name or email address.`);
  if (parts.some((part) => EMAIL.test(part) && !addressWritten(part, email))) return refused('other_person', 'The message holds the address of somebody other than the person of the card. Give that address as the person, or ask whom they mean.');
  return null;
}

/**
 * Whom the call and the words of this turn name, together; a name that fits several people is asked back. The person of
 * the card under change, `keeps`, needs no naming and is taken as the card holds them, unless the words name another.
 */
export async function meantPerson({ people, store }: Pick<PeopleToolDeps, 'people' | 'store'>, person: string, typed: string, keeps?: CardPerson): Promise<Meant | { refused: string; reason: string }> {
  if (keeps !== undefined && isCardPerson(person, keeps)) return (await namesAnother({ people, store }, typed, keeps)) ?? { name: keeps.name, emails: [keeps.email.toLowerCase()], fits: () => true };
  const listedFor = (entry: RegisterPerson): string[] => {
    const listed = entry.telegramId === null || entry.telegramIdByUsername ? undefined : people.byTelegramId(entry.telegramId);
    return listed === undefined ? [] : [listed.linearEmail];
  };
  const addresses = (entry: RegisterPerson | null, ...more: string[]): string[] => [...new Set([...more, ...(entry?.email == null ? [] : [entry.email]), ...(entry === null ? [] : listedFor(entry))].map((email) => email.toLowerCase()))];

  let entry: RegisterPerson | null;
  let name: string;
  let given: string[] = [];
  if (EMAIL.test(person)) {
    const email = person.toLowerCase();
    entry = await store.findRegisterPersonByContact({ email });
    name = entry?.name ?? people.all.find(({ linearEmail }) => linearEmail.toLowerCase() === email)?.name ?? email;
    given = [email];
    if (addressWritten(typed, email)) return { name, emails: given, fits: () => true };
    // An address nobody knows a name for counts only when it is written out.
    if (name === email) return refused('not_named', PEOPLE_NOT_NAMED);
  } else {
    const matches = await store.matchRegisterPeople(person, { email: false });
    if (matches.length === 0) return refused('unknown_person', `No one in the register matches "${truncate(person, 64)}". Ask for their email address.`);
    if (matches.length > 1) return refused('ambiguous_person', `More than one register entry matches "${truncate(person, 64)}". Ask for the email address of the one they mean.`);
    entry = matches[0]!;
    name = entry.name;
    if (entry.telegramUsername !== null && nameWritten(typed, entry.telegramUsername)) return withAddresses(name, addresses(entry), nameParts(name));
  }
  const written = nameParts(name).filter((part) => nameWritten(typed, part));
  if (written.length === 0) return refused('not_named', PEOPLE_NOT_NAMED);
  const emails = addresses(entry, ...given);
  const others = await othersNamed({ people, store }, written, { emails, entry });
  if (others.length > 0) return refused('ambiguous_person', `The words of the message fit more than one person: ${[name, ...others].slice(0, 8).join(', ')}. Ask which one they mean, by full name or email address.`);
  return withAddresses(name, emails, written);
}

function withAddresses(name: string, emails: string[], words: readonly string[]): Meant | { refused: string; reason: string } {
  return emails.length === 0 ? refused('no_email', `${name} has no email in the register. Ask for the email address.`) : { name, emails, fits: (linearName) => fitsLinearName(words, linearName) };
}

/** The names of everybody else known who holds each of these name parts. */
async function othersNamed({ people, store }: Pick<PeopleToolDeps, 'people' | 'store'>, parts: readonly string[], meant: { emails: readonly string[]; entry: RegisterPerson | null }): Promise<string[]> {
  const holds = (name: string): boolean => {
    const own = nameParts(name).map((part) => part.toLowerCase());
    return parts.every((part) => own.includes(part.toLowerCase()));
  };
  const entries = await store.findRegisterPeople({ text: parts[0]!, limit: 200 });
  const same = (telegramId: number | null, email: string | null): boolean => (email !== null && meant.emails.includes(email.toLowerCase())) || (telegramId !== null && telegramId === meant.entry?.telegramId);
  return [
    ...new Set([
      ...entries.filter((other) => other.id !== meant.entry?.id && !same(null, other.email)).map(({ name }) => name),
      ...people.all.filter((other) => !same(other.telegramId, other.linearEmail)).map(({ name }) => name),
    ]),
  ].filter(holds);
}

/** The labels asked for, all configured ones when none is named. */
function workspacesMeant(asked: readonly string[] | undefined, labels: readonly string[]): string[] | { refused: string; reason: string } {
  if (asked === undefined || asked.length === 0) return [...labels];
  const found = asked.map((name) => matchWorkspaceLabel(storedLabel(name.trim()), labels));
  const missing = asked.filter((_name, index) => found[index] === null);
  if (missing.length > 0) return refused('unknown_workspace', `No Linear workspace "${truncate(missing[0]!, 64)}". The workspaces: ${labels.map(workspaceShown).join(', ')}.`);
  return [...new Set(found.filter((label) => label !== null))];
}

/** A line about somebody, worded with their name, or without it for a card whose title has it. */
interface Note {
  person: string;
  say: (person: string | null) => string;
}

/** The line with the name, as the model reads it. */
const inFull = ({ person, say }: Note): string => say(person);

interface Found {
  places: PeoplePlaceStep[];
  /** What is not on the card and why, each a whole line. */
  left: Note[];
  /** What is so already. */
  already: Note[];
}

export async function draftPeopleCard(deps: PeopleToolDeps, call: PeopleCall, asker: { telegramId: number; name: string }, typed: string, keeps?: CardPerson): Promise<PeopleCardDraft> {
  const labels = deps.linear.workspaceLabels?.() ?? [];
  if (labels.length === 0) return refused('no_workspaces', 'Linear has no named workspaces here.');
  const meant = await meantPerson(deps, call.person, typed, keeps);
  if ('refused' in meant) return meant;
  const found = call.name === 'linear_cancel_invite' ? await openInvitePlaces(deps, call.workspaces, meant, asker.telegramId, labels) : await accountPlaces(deps, call, meant, asker.telegramId, labels);
  if ('refused' in found) return found;
  const { places, left, already, email } = found;
  if (places.length === 0) return left.length === 0 ? { nothing: `${already.map(inFull).join(' ')} Nothing was proposed.` } : refused('no_right', [...already, ...left].map(inFull).join(' '));
  if (places.length > MAX_PEOPLE_PLACES) return refused('too_many_places', `One card takes at most ${MAX_PEOPLE_PLACES} places. Ask for fewer teams at a time.`);
  // Leaving the last team closes the workspace: a card of nothing else is a suspension and says so in its title.
  const kind: PeopleCardKind = call.name === 'linear_remove' && places.every((place) => place.do === 'suspend') ? 'linear_suspend' : call.name;
  const inLinear = [...new Set(places.flatMap((place) => (place.do === 'cancel_invite' ? [] : [place.person])))];
  const heading = inLinear.length === 0 ? meant.name : inLinear.join(', ');
  // A note names the person only where the title does not: under several names, or for an account Linear calls otherwise.
  const titled = (name: string): boolean => name.toLowerCase() === heading.toLowerCase() || (inLinear.length <= 1 && name === meant.name);
  const notes = [...already, ...left].slice(0, MAX_PEOPLE_PLACES).map(({ person, say }) => say(titled(person) ? null : person));
  const calledOtherwise = meant.name.toLowerCase() !== email && inLinear.some((name) => name.toLowerCase() !== meant.name.toLowerCase());
  return {
    card: {
      kind,
      askerName: asker.name,
      email,
      personName: meant.name,
      ...(calledOtherwise ? { registerName: meant.name } : {}),
      personLabel: heading.toLowerCase() === email ? email : `${truncate(heading, 60)} (${email})`,
      places,
      ...(notes.length === 0 ? {} : { notes }),
    },
  };
}

type FoundAt = (Found & { email: string }) | { refused: string; reason: string };

/**
 * The workspaces of `asked` where the asker has a say, and those outside their country with the reason. Nobody is looked
 * up in the latter: what the person is called there, and under which address, is not for this asker.
 */
async function inReach(deps: PeopleToolDeps, askerId: number, asked: readonly string[]): Promise<{ within: string[]; outside: { workspace: string; right: PeopleRight }[] }> {
  const rights = await Promise.all(asked.map(async (workspace) => ({ workspace, right: await workspaceRight(factsOf(deps), askerId, workspace) })));
  return { within: rights.filter(({ right }) => right.allowed).map(({ workspace }) => workspace), outside: rights.filter(({ right }) => !right.allowed) };
}

/** Where the person has nothing; the workspaces are named when others were left out before. */
const nowhere = (asked: readonly string[] | undefined, within: readonly string[], left: readonly Note[]): string => (left.length > 0 ? ` in ${within.map(workspaceShown).join(', ')}. ${left.map(inFull).join(' ')}` : asked === undefined ? '.' : ' there.');

async function openInvitePlaces(deps: PeopleToolDeps, asked: readonly string[] | undefined, meant: Meant, askerId: number, labels: readonly string[]): Promise<FoundAt> {
  const workspaces = workspacesMeant(asked, labels);
  if ('refused' in workspaces) return workspaces;
  const { within, outside } = await inReach(deps, askerId, workspaces);
  const left = outside.map(({ workspace, right }) => notIncluded(right, meant.name, workspace));
  if (within.length === 0) return { places: [], left, already: [], email: '' };
  const invites = (await Promise.all(within.flatMap((workspace) => meant.emails.map(async (email) => (await deps.linear.openInvites(email, workspace)).map((invite) => ({ ...invite, workspace })))))).flat();
  const email = oneAddress(invites.map((invite) => invite.email));
  if (email === null) return refused('several_addresses', severalAddresses(meant.name, invites.map((invite) => invite.email)));
  if (invites.length === 0) return refused('no_invite', `${meant.name} has no open Linear invite${nowhere(asked, within, left)}`);
  const found: Found = { places: [], left: [], already: [] };
  for (const { id, workspace } of invites) {
    const right = await inviteCancelRight(factsOf(deps), askerId, { id, email });
    if (right.allowed) found.places.push({ do: 'cancel_invite', workspace, inviteId: id });
    else found.left.push(notIncluded(right, meant.name, workspace));
  }
  found.left.push(...left);
  return { ...found, email };
}

async function accountPlaces(deps: PeopleToolDeps, call: Exclude<PeopleCall, { name: 'linear_cancel_invite' }>, meant: Meant, askerId: number, labels: readonly string[]): Promise<FoundAt> {
  const teams = call.name === 'linear_remove' ? await Promise.all(call.teams.map((team) => deps.team(team))) : [];
  const workspaces = call.name === 'linear_remove' ? [...new Set(teams.map(({ id }) => id.slice(0, id.indexOf(':'))))] : workspacesMeant(call.workspaces, labels);
  if ('refused' in workspaces) return workspaces;
  const { within, outside } = await inReach(deps, askerId, workspaces);
  const left = outside.flatMap(({ workspace, right }) => (call.name === 'linear_remove' ? teams.filter(({ id }) => id.startsWith(`${workspace}:`)).map(({ name }) => notIncluded(right, meant.name, workspace, name)) : [notIncluded(right, meant.name, workspace)]));
  if (within.length === 0) return { places: [], left, already: [], email: '' };
  const accounts = (await Promise.all(within.flatMap((workspace) => meant.emails.map(async (email) => ({ workspace, account: await deps.linear.accountByEmail(email, workspace) }))))).filter((entry): entry is { workspace: string; account: LinearAccount } => entry.account !== null);
  if (accounts.length === 0) return refused('no_account', `${meant.name} has no Linear account${nowhere(call.name === 'linear_remove' ? call.teams : call.workspaces, within, left)}`);
  const email = oneAddress(accounts.map(({ account }) => account.email));
  if (email === null) return refused('several_addresses', severalAddresses(meant.name, accounts.map(({ account }) => account.email)));
  const others = [...new Set(accounts.map(({ account }) => linearName(account)).filter((name) => !meant.fits(name)))];
  if (others.length > 0) return refused('other_name', `Linear calls the person with the address ${email} ${others.join(' and ')}, the register calls them ${meant.name}. Ask which person they mean, with the email address written in their own message.`);
  const found: Found = { places: [], left: [], already: [] };
  for (const { workspace, account } of accounts) {
    if (call.name === 'linear_remove') await removalsAt(deps, found, askerId, workspace, account, teams.filter(({ id }) => id.startsWith(`${workspace}:`)));
    else if (call.name === 'linear_suspend') await suspensionAt(deps, found, askerId, workspace, account);
    else await returnAt(deps, found, askerId, workspace, account);
  }
  for (const workspace of within.filter((label) => !accounts.some((entry) => entry.workspace === label))) {
    if (call.name === 'linear_remove' || call.workspaces !== undefined) {
      found.left.push({ person: meant.name, say: (who) => `Not included: ${workspaceShown(workspace)}, ${who === null ? 'no' : `${who} has no`} account there.` });
    }
  }
  found.left.push(...left);
  return { ...found, email };
}

/** The person as Linear names them: the name of the account, else its address. */
const linearName = ({ name, email }: LinearAccount): string => singleLine(name) || email;

async function removalsAt(deps: PeopleToolDeps, found: Found, askerId: number, workspace: string, account: LinearAccount, teams: readonly LinearTeam[]): Promise<void> {
  const person = linearName(account);
  const asked = new Set(teams.map(({ id }) => id));
  const memberships = account.memberships.filter(({ team }) => asked.has(team.id));
  for (const team of teams.filter(({ id }) => !memberships.some((membership) => membership.team.id === id))) {
    found.already.push({ person, say: (who) => `${who === null ? 'Not' : `${who} is not`} in team ${team.name} (${workspaceShown(workspace)}).` });
  }
  if (memberships.length === 0) return;
  if (memberships.length === account.memberships.length) return suspensionAt(deps, found, askerId, workspace, account, memberships.map(({ team }) => ({ id: team.id, name: team.name })));
  let allowed = false;
  for (const { id, team } of memberships) {
    const right = await rightTo(deps, askerId, { kind: 'remove', membershipId: id }, account);
    if (!right.allowed) found.left.push(notIncluded(right, person, workspace, team.name));
    else {
      allowed = true;
      found.places.push({ do: 'remove', workspace, accountId: account.id, person, membershipId: id, teamId: team.id, teamName: team.name, tasks: await openTasks(deps, askerId, account.id, team.id) });
    }
  }
  if (!allowed || account.invited) return;
  const whole = await rightTo(deps, askerId, { kind: 'suspend' }, account);
  if (!whole.allowed && (whole.reason === 'not_all_own_teams' || whole.reason === 'hidden_teams')) {
    found.left.push({ person, say: (who) => `${who === null ? 'Stays' : `${who} stays`} in ${workspaceShown(workspace)}. Only ${topLeadership(workspaceCountry(workspace))} can suspend there.` });
  }
}

async function suspensionAt(deps: PeopleToolDeps, found: Found, askerId: number, workspace: string, account: LinearAccount, lastTeams?: { id: string; name: string }[]): Promise<void> {
  const person = linearName(account);
  const right = await rightTo(deps, askerId, { kind: 'suspend' }, account);
  if (right.allowed) found.places.push({ do: 'suspend', workspace, accountId: account.id, person, tasks: await openTasks(deps, askerId, account.id), ...(lastTeams === undefined ? {} : { lastTeams }) });
  else if (right.reason === 'already_suspended') found.already.push({ person, say: (who) => `${who === null ? 'Already' : `${who} is already`} suspended in ${workspaceShown(workspace)}.` });
  else {
    const left = notIncluded(right, person, workspace);
    const last = lastTeams === undefined || account.invited ? null : lastTeams.map(({ name }) => name).join(', ');
    found.left.push(last === null ? left : { person, say: (who) => `${left.say(who)} Nobody can leave their last team (${last}), so this would suspend ${who ?? 'them'}.` });
  }
}

async function returnAt(deps: PeopleToolDeps, found: Found, askerId: number, workspace: string, account: LinearAccount): Promise<void> {
  const person = linearName(account);
  const right = await rightTo(deps, askerId, { kind: 'reactivate' }, account);
  if (right.allowed) {
    const { teamIds } = await deps.teamAccess.linearFor(askerId, askerId);
    const teams = account.memberships.map(({ team }) => team).filter(({ id }) => teamIds === null || teamIds.has(id));
    found.places.push({ do: 'reactivate', workspace, accountId: account.id, person, teamIds: teams.map(({ id }) => id), teamNames: teams.map(({ name }) => name), ...(teamIds === null ? { all: true as const } : {}) });
  }
  else if (account.active) found.already.push({ person, say: (who) => `${who === null ? 'Already has' : `${who} already has`} access to ${workspaceShown(workspace)}.` });
  else found.left.push(notIncluded(right, person, workspace));
}

const factsOf = ({ linear, access, people, store }: PeopleToolDeps): PeopleFactsDeps => ({ linear, access, people, store });

async function rightTo(deps: PeopleToolDeps, askerId: number, action: AccountAction, account: LinearAccount): Promise<PeopleRight> {
  return (await accountRight(factsOf(deps), askerId, action, account.id)).right;
}

function notIncluded(right: PeopleRight, person: string, workspace: string, team?: string): Note {
  const why = (who: string | null): string => (right.allowed ? peopleStatus.failed : reasonShown(right.reason, who, workspace));
  return { person, say: (who) => sentence(`Not included: ${workspaceShown(workspace)}${team === undefined ? '' : ` ${team}`}, ${why(who)}`) };
}

/** The one address in the list, in lower case; an empty text for an empty list, null when there are several. */
function oneAddress(emails: readonly string[]): string | null {
  const distinct = new Set(emails.map((email) => email.toLowerCase()));
  return distinct.size > 1 ? null : ([...distinct][0] ?? '');
}

const severalAddresses = (person: string, emails: readonly string[]): string => `${person} is in Linear under more than one address: ${[...new Set(emails.map((email) => email.toLowerCase()))].join(', ')}. Ask which one they mean, written in their own message.`;

/** The open tasks of the account that the asker may see; the card stands in their private chat. */
async function openTasks({ teamAccess }: PeopleToolDeps, askerId: number, accountId: string, teamId?: string): Promise<OpenTasks> {
  const { linear, teamIds } = await teamAccess.linearFor(askerId, askerId);
  const issues = await linear.listIssues({ assigneeId: accountId, openOnly: true, limit: MAX_COUNTED_TASKS + 1, ...(teamId === undefined ? {} : { teamId }) });
  const named = issues.slice(0, MAX_TASK_TITLES);
  return { count: issues.length, titles: named.map(({ title }) => redactEmails(singleLine(title))), teamIds: [...new Set(named.map(({ team }) => team.id))], ...(teamIds === null ? { all: true as const } : {}) };
}
