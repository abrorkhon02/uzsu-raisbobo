import { formsOf, holdersOf, knownPeople, teamMembersOf, tellApart, type KnownPerson } from '../details/people';
import { registeredCountry } from '../register/country';
import type { RegisterCountry, RegisterPerson, Store } from '../store/types';
import { chatRoster, NAMED_CHAT_PROBLEMS, resolveNamedChat, type NamedChatContext } from '../membership/namedChat';
import { nameWords } from '../text';
import { checkEmails, OUTSIDE_GUEST } from './meetings';

/**
 * Meeting invitees given by name. An entry is an email address, "me", a Telegram @username, a structure group
 * ("group:UK leadership"), the members of a chat ("chat:this" or "chat:<title>"), or a person's name. Names are
 * matched against the people register, and against what its people typed into the details form, by whole words,
 * ignoring case and diacritics.
 */
export type InviteeEntry =
  | { kind: 'email'; email: string }
  | { kind: 'me' }
  | { kind: 'username'; username: string }
  | { kind: 'group'; branch: 'DE' | 'UK' }
  | { kind: 'chat'; chat: string }
  | { kind: 'name'; name: string };

/** Why an entry cannot be read at all, before the register is consulted. */
export type InviteeParse = { ok: true; entry: InviteeEntry } | { ok: false; problem: string };

const GROUP_PREFIX = /^group\s*:\s*/i;
const CHAT_PREFIX = /^chat\s*:\s*/i;
const LEADERSHIP_GROUP = /^(de|uk)\s+leadership$/i;

/** Reads one invitee entry; an entry holding an @ past its first character is an email address. */
export function parseInvitee(raw: string): InviteeParse {
  const text = raw.trim();
  if (GROUP_PREFIX.test(text)) {
    const group = LEADERSHIP_GROUP.exec(text.replace(GROUP_PREFIX, '').trim());
    if (group === null) return { ok: false, problem: `"${text}" is not a known group. Groups are "group:UK leadership" and "group:DE leadership".` };
    return { ok: true, entry: { kind: 'group', branch: group[1]!.toUpperCase() as 'DE' | 'UK' } };
  }
  if (CHAT_PREFIX.test(text)) {
    const chat = text.replace(CHAT_PREFIX, '').trim();
    if (chat === '') return { ok: false, problem: '"chat:" must name a chat, or "chat:this" for this chat.' };
    return { ok: true, entry: { kind: 'chat', chat } };
  }
  if (text.toLowerCase() === 'me') return { ok: true, entry: { kind: 'me' } };
  if (text.startsWith('@')) return { ok: true, entry: { kind: 'username', username: text.slice(1) } };
  if (text.includes('@')) return { ok: true, entry: { kind: 'email', email: text } };
  if (nameWords(text).length === 0) return { ok: false, problem: `"${text}" is not a name, an email address or a @username.` };
  return { ok: true, entry: { kind: 'name', name: text } };
}

/**
 * Whether a given name names a register entry: every word of the register name is in the given name, or every word
 * of the given name is in the register name. "Samira Sabirova" names "Samira" but not "Samira Kadyrova".
 */
export function namesMatch(given: string, registered: string): boolean {
  const givenWords = new Set(nameWords(given));
  const registeredWords = new Set(nameWords(registered));
  if (givenWords.size === 0 || registeredWords.size === 0) return false;
  const within = (inner: Set<string>, outer: Set<string>): boolean => [...inner].every((word) => outer.has(word));
  return within(registeredWords, givenWords) || within(givenWords, registeredWords);
}

/** Whether every word of the given name is in the registered name. */
export function holdsAll(given: string, registered: string): boolean {
  const words = new Set(nameWords(registered));
  return nameWords(given).every((word) => words.has(word));
}

/**
 * The register entries a name leaves after the branch preference. When any match holds every word of the given name,
 * matches holding only part of it drop out, whatever their branch: "Samira Kadyrova" names that entry even when "Samira"
 * exists, and stays ambiguous when "Samira Kadyrova Alieva" exists too, while "Samira" stays ambiguous between all of
 * them. What is left is narrowed to `branch` when at least one entry is of it. One result is the person; none or
 * several are for the asker to settle.
 */
export function matchByName<T extends { name: string; country: RegisterCountry | null }>(given: string, people: readonly T[], branch: RegisterCountry | null): T[] {
  const named = people.filter((person) => namesMatch(given, person.name));
  const whole = named.filter((person) => holdsAll(given, person.name));
  const matches = whole.length > 0 ? whole : named;
  if (matches.length < 2 || branch === null) return matches;
  const preferred = matches.filter((person) => person.country === branch);
  return preferred.length > 0 ? preferred : matches;
}

/**
 * The people a name given by the asker leaves, matched by the register name or by the name typed into the details form.
 * Anyone can type any name, so a form only ever adds a candidate: it never outranks a register name, by a fuller match
 * or by the branch. A form with no register entry, or beside an entry that is only a self-named Telegram profile, counts
 * only for a member of a team group and never beside a register name. Without a register match a claim must hold every
 * given word, or a person who typed only "Sardor" would take the invitation of a misspelled "Sardor Aliyev"; and the
 * name stays ambiguous as long as anyone else known could carry it, whether or not that person can be invited by name.
 */
function matchByNameOrForm(given: string, people: readonly KnownPerson[], branch: RegisterCountry | null, teamMembers: ReadonlySet<number>): KnownPerson[] {
  const entries = people.flatMap((person) => (person.entry !== null && nameable(person.entry) ? [{ name: person.entry.name, country: person.country, person }] : []));
  const registered = matchByName(given, entries, branch);
  const whole = registered.some(({ name }) => holdsAll(given, name));
  const inBranch = branch !== null && registered.some(({ country }) => country === branch);
  const named = people.filter((person) => carries(given, person, whole));
  const claimed = named.filter((person) => {
    if (person.form === null) return false;
    if (person.entry === null || !nameable(person.entry)) return registered.length === 0 && teamMembers.has(person.form.telegramId);
    return !registered.some((match) => match.person === person) && (!inBranch || person.country === branch);
  });
  if (registered.length > 0) return [...registered.map((match) => match.person), ...claimed];
  return claimed.some((person) => carries(given, person, true)) ? named : [];
}

/**
 * Whether the name may mean this person, by their form when they submitted one, else by the register; with `whole`, only
 * by a name holding every given word. A self-named profile with a form still counts under a profile name that holds
 * them all: the profile is as much a claim as the form.
 */
function carries(given: string, person: KnownPerson, whole: boolean): boolean {
  if (namesMatch(given, person.name) && (!whole || holdsAll(given, person.name))) return true;
  return person.form !== null && person.entry !== null && !nameable(person.entry) && holdsAll(given, person.entry.name);
}

/** The register entries `chat:` reaches and how the asker relates to the chat they are in. */
export interface InviteeContext extends NamedChatContext {
  /** The branch of a group chat, from the access register; null for a private chat or a group without one. */
  chatBranch: 'DE' | 'UK' | null;
  /** The team groups of the access register: a member without a register entry is found by the name in their form. */
  teamChats: readonly number[];
  /** Whether a resolved person shows as "Name (email)"; otherwise by name only. */
  showEmails: boolean;
  /**
   * For a removal, the lowercased addresses invited now: a person is then found under the typed and the register's
   * address, whichever the invitation went to.
   */
  removeFrom?: ReadonlySet<string>;
}

export type InviteeStore = Pick<Store, 'listMemberDetails' | 'findRegisterPeople' | 'findRegisterPersonByContact' | 'listStructureRoles' | 'listGroupMemberships' | 'chatTitles'>;

/** The emails to invite with the label each shows on the card, or every problem in plain words, never an email. */
export type InviteeResolution = { ok: true; emails: string[]; labels: string[]; groups?: string[] } | { ok: false; problems: string[]; addressesOnly: boolean };

/** Register entries read at most per resolution; reaching it refuses instead of matching a cut-off register. */
export const INVITEE_REGISTER_SCAN = 5000;

/**
 * Resolves every entry, or none: one unresolvable entry refuses the whole list. Duplicates collapse by lowercased
 * email; the first label stays, joined by the name of anyone else found under it. An address to remove is labelled with
 * everyone it belongs to, since all of them lose the invitation.
 */
export async function resolveInvitees(raw: readonly string[], context: InviteeContext, store: InviteeStore): Promise<InviteeResolution> {
  const tooLarge = 'The people register is too large to search by name.';
  const problems: string[] = [];
  let addressesOnly = true;
  const emails: string[] = [];
  const labels: string[] = [];
  /** Who each leadership group named stands for, one sentence per group. */
  const groups: string[] = [];
  /** By lowercased email: its place in the lists and the people it was added for, none when it was given as an address. */
  const seen = new Map<string, { index: number; people: KnownPerson[] }>();
  const add = (email: string, people: readonly KnownPerson[]): void => {
    const earlier = seen.get(email.toLowerCase());
    if (earlier?.people.length === 0) return;
    const before = earlier?.people ?? [];
    const index = earlier?.index ?? emails.push(email) - 1;
    // Two people may have typed one address: the card names both.
    const all = [...before, ...people.filter((person) => !before.some((other) => samePerson(person, other)))];
    seen.set(email.toLowerCase(), { index, people: all });
    const told = tellApart(all).map((name, at) => {
      const person = all[at]!;
      return name === person.name && person.account !== context.askerTelegramId ? cardName(person) : name;
    });
    const shown = [...new Set(told)].map((name) => (context.showEmails ? `${name} (${email})` : name));
    labels[index] = all.length === 0 ? email : shown.join(', ');
  };
  const refuse = (problem: string): void => {
    problems.push(problem);
    addressesOnly = false;
  };
  let register: RegisterPerson[] | null = null;
  const everyone = async (): Promise<RegisterPerson[] | null> => {
    register ??= await store.findRegisterPeople({ limit: INVITEE_REGISTER_SCAN });
    return register.length >= INVITEE_REGISTER_SCAN ? null : register;
  };
  let known: KnownPerson[] | null = null;
  /** Everyone in the register or with a form; null when the register is too large. */
  const knownNow = async (): Promise<KnownPerson[] | null> => {
    const entries = await everyone();
    return entries === null ? null : (known ??= knownPeople(entries, await formsOf(store)));
  };
  let teamMembers: ReadonlySet<number> | null = null;
  const inTeam = async (): Promise<ReadonlySet<number>> => (teamMembers ??= await teamMembersOf(store, context.teamChats));
  // undefined until looked up; null is a looked-up answer and stays cached.
  let branch: RegisterCountry | null | undefined;
  const preferred = async (): Promise<RegisterCountry | null> => {
    if (branch === undefined) branch = context.privateChat ? ((await store.findRegisterPersonByContact({ telegramId: context.askerTelegramId }))?.country ?? null) : context.chatBranch;
    return branch;
  };
  /** Adds a person found for `asked`, or refuses when no email is known for them. */
  const invite = async (asked: string, person: KnownPerson): Promise<void> => {
    if (person.email === null) {
      refuse(`${asked === person.name ? `"${asked}"` : `"${asked}" (${person.name})`} has no email in the register.`);
      return;
    }
    const invited = [person.email, person.registerEmail].filter((email): email is string => email !== null && context.removeFrom?.has(email.toLowerCase()) === true);
    if (invited.length === 0) {
      add(person.email, [person]);
      return;
    }
    const people = await knownNow();
    if (people === null) refuse(tooLarge);
    else for (const email of invited) add(email, [person, ...holdersOf(email, people).filter((holder) => !samePerson(holder, person))]);
  };
  /** Whether a name nobody can be invited under is the name of a Telegram profile stored without an email. */
  const profileOnly = (asked: string): boolean => (register ?? []).some((person) => !nameable(person) && holdsAll(asked, person.name));
  /** The only one of the people a name leaves, or a refusal naming the candidates. */
  const single = (asked: string, matches: readonly KnownPerson[]): KnownPerson | null => {
    if (matches.length === 0) refuse(profileOnly(asked) ? `"${asked}" is known only by their Telegram profile, which has no email address, so they cannot be invited by name.` : `"${asked}" is not in the people register.`);
    else if (matches.length > 1) refuse(`"${asked}" matches several people: ${tellApart(matches).join(', ')}.`);
    return matches.length === 1 ? matches[0]! : null;
  };

  for (const [index, text] of raw.entries()) {
    const parsed = parseInvitee(text);
    if (!parsed.ok) {
      refuse(parsed.problem);
      continue;
    }
    const entry = parsed.entry;
    if (entry.kind === 'email') {
      const checked = checkEmails([entry.email]);
      if (checked.ok) add(checked.emails[0]!, []);
      else problems.push(`Invitee ${index + 1} is not a valid email address.`);
    } else if (entry.kind === 'me') {
      const mine = await store.findRegisterPersonByContact({ telegramId: context.askerTelegramId });
      const me = knownPeople(mine === null ? [] : [mine], await formsOf(store, [context.askerTelegramId])).find(({ account }) => account === context.askerTelegramId);
      if (me === undefined) refuse('"me": the person asking is not in the people register.');
      else await invite('me', me);
    } else if (entry.kind === 'username') {
      const holder = entry.username === '' ? null : await store.findRegisterPersonByContact({ telegramUsername: entry.username.toLowerCase() });
      if (holder === null) refuse(`"@${entry.username}" is not in the people register.`);
      else await invite(`@${entry.username}`, await personOfEntry(holder, store));
    } else if (entry.kind === 'name') {
      const people = await knownNow();
      if (people === null) {
        refuse(tooLarge);
        continue;
      }
      const person = single(entry.name, matchByNameOrForm(entry.name, people, await preferred(), await inTeam()));
      if (person !== null) await invite(entry.name, person);
    } else if (entry.kind === 'group') {
      const group = `group:${entry.branch} leadership`;
      // Every workspace: the Global chair may be stored under either branch's structure page.
      const roles = (await store.listStructureRoles()).filter(
        (role) => (role.branch === entry.branch && role.level === 'branch-leadership') || (role.branch === 'Global' && role.level === 'chairperson'),
      );
      if (roles.length === 0) {
        refuse(`"${group}" has no roles in the stored structure.`);
        continue;
      }
      const entries = await everyone();
      const people = await knownNow();
      if (entries === null || people === null) {
        refuse(tooLarge);
        continue;
      }
      const registerOnly = knownPeople(entries.filter(nameable), new Map());
      const members: KnownPerson[] = [];
      for (const role of roles) {
        const asked = `${group}: ${role.name}`;
        const linked = role.registerPersonId === null ? undefined : people.find((person) => person.entry?.id === role.registerPersonId);
        // A role holder found by name alone is taken from the register only: a form must not hand anyone a role's invitation.
        const person = linked ?? single(asked, matchByName(role.name, registerOnly, role.branch));
        if (person === null) continue;
        if (!members.some((other) => samePerson(person, other))) members.push(person);
        await invite(asked, person);
      }
      if (members.length > 0) groups.push(groupSentence(entry.branch, members, context.askerTelegramId));
    } else {
      await chatMembers(entry.chat);
    }
  }
  return problems.length > 0 ? { ok: false, problems, addressesOnly } : { ok: true, emails, labels, ...(groups.length === 0 ? {} : { groups }) };

  /** Invites the current members of the chat named, when it is this chat or one the asker is a member of. */
  async function chatMembers(chat: string): Promise<void> {
    const asked = `chat:${chat}`;
    const named = await resolveNamedChat(chat, context, store);
    if (!named.ok) {
      refuse(`"${asked}"${NAMED_CHAT_PROBLEMS[named.reason]}`);
      return;
    }
    const people = await everyone();
    if (people === null) {
      refuse('The people register is too large to search.');
      return;
    }
    const roster = await chatRoster(named.chatId, people, store);
    if (roster.known === 0) {
      refuse(`"${asked}" has no stored members.`);
      return;
    }
    for (const person of roster.people) await invite(`${asked}: ${person.name}`, person);
    if (roster.notInRegister > 0) refuse(`"${asked}": ${roster.notInRegister} ${roster.notInRegister === 1 ? 'member is' : 'members are'} not in the people register.`);
  }
}

/** Who a leadership group stands for, with the person asking as "you", so nobody takes the group for more people. */
function groupSentence(branch: 'DE' | 'UK', members: readonly KnownPerson[], askerTelegramId: number): string {
  const names = members.filter((person) => person.account !== askerTelegramId).map(cardName);
  if (names.length < members.length) names.push('you');
  const last = names.pop()!;
  return `${branch} leadership here means ${names.length === 0 ? last : `${names.join(', ')} and ${last}`}.`;
}

/** The name a card shows, with what the asker cannot know from it: that nobody confirmed it, or whom the register holds. */
function cardName({ name, registerName, entry }: KnownPerson): string {
  if (registerName === null || (entry !== null && !nameable(entry))) return `${name} (name not confirmed)`;
  return entry !== null && namesMatch(name, registerName) ? name : `${name} (registered as ${registerName})`;
}

/** Self-named Telegram profiles without an email are left out of register name matching: they cannot be invited, and their names must not make a real name ambiguous. */
export function nameable(person: RegisterPerson): boolean {
  return !(person.source === 'telegram' && person.email === null);
}

/** The person of one register entry, with their own form. */
async function personOfEntry(entry: RegisterPerson, store: Pick<Store, 'listMemberDetails'>): Promise<KnownPerson> {
  const forms = entry.telegramId === null ? new Map() : await formsOf(store, [entry.telegramId]);
  return knownPeople([entry], forms).find((person) => person.entry !== null)!;
}

/** Whether two lookups found one person. */
function samePerson(a: KnownPerson, b: KnownPerson): boolean {
  return a.entry === null || b.entry === null ? a.entry === b.entry && a.account === b.account : a.entry.id === b.entry.id;
}

/** Whether one of the addresses belongs to someone the register places in the UK, by the register's address or the one they typed into the details form. */
export async function anyoneInUk(emails: readonly string[], store: Pick<Store, 'findRegisterPersonByContact' | 'listMemberDetails' | 'listStructureRoles'>): Promise<boolean> {
  const inUk = async (contact: Parameters<Store['findRegisterPersonByContact']>[0]): Promise<boolean> =>
    (await registeredCountry(await store.findRegisterPersonByContact(contact), store)) === 'UK';
  for (const email of emails) {
    if (await inUk({ email })) return true;
    for (const form of await store.listMemberDetails({ email })) {
      if (await inUk({ telegramId: form.telegramId })) return true;
    }
  }
  return false;
}

/**
 * What a card shows for each attendee of an existing meeting, in order: the name of the person whose address the
 * register holds ("Name (email)" when `showEmails`), else of everyone who typed it into the details form. An address
 * nobody known has is shown itself when `showEmails`, else as `OUTSIDE_GUEST`.
 */
export async function attendeeLabels(emails: readonly string[], showEmails: boolean, store: Pick<Store, 'findRegisterPersonByContact' | 'listMemberDetails'>): Promise<string[]> {
  const labels: string[] = [];
  for (const email of emails) {
    const entry = await store.findRegisterPersonByContact({ email });
    const name = entry === null ? (await store.listMemberDetails({ email })).map((form) => form.fullName).join(', ') : (await personOfEntry(entry, store)).name;
    if (name.trim() === '') labels.push(showEmails ? email : OUTSIDE_GUEST);
    else labels.push(showEmails ? `${name} (${email})` : name);
  }
  return labels;
}
