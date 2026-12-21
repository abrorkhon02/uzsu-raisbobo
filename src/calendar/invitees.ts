import { formOfEntry, formsOf, shownAccount, shownPerson, type Forms, type ShownPerson } from '../details/people';
import type { RegisterCountry, RegisterPerson, Store } from '../store/types';
import { chatRoster, NAMED_CHAT_PROBLEMS, resolveNamedChat, type NamedChatContext } from '../membership/namedChat';
import { nameWords } from '../text';
import { checkEmails } from './meetings';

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
function holdsAll(given: string, registered: string): boolean {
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
 * The register entries a name given by the asker leaves, matched by the register name or by the name typed into the
 * details form. Anyone can type any name, so a form only ever adds a candidate: it never outranks a register name, by
 * a fuller match or by the branch, and never settles a name that a person without an email also carries.
 */
function matchByNameOrForm(given: string, people: readonly RegisterPerson[], forms: Forms, branch: RegisterCountry | null): RegisterPerson[] {
  const registered = matchByName(given, people.filter(nameable), branch);
  const whole = registered.some((person) => holdsAll(given, person.name));
  const inBranch = branch !== null && registered.some((person) => person.country === branch);
  const claimed = people.filter((person) => {
    const form = formOfEntry(person, forms);
    if (form === undefined || registered.includes(person) || (inBranch && person.country !== branch)) return false;
    // A self-named profile is matched by its own name only through the email its owner typed, so that name is a claim too.
    const names = nameable(person) ? [form.fullName] : [form.fullName, person.name];
    return names.some((name) => namesMatch(given, name) && (!whole || holdsAll(given, name)));
  });
  if (registered.length > 0 || claimed.length !== 1) return [...registered, ...claimed];
  return [...claimed, ...people.filter((person) => person !== claimed[0] && !nameable(person) && holdsAll(given, person.name))];
}

/** The register entries `chat:` reaches and how the asker relates to the chat they are in. */
export interface InviteeContext extends NamedChatContext {
  /** The branch of a group chat, from the access register; null for a private chat or a group without one. */
  chatBranch: 'DE' | 'UK' | null;
  /** Whether a resolved person shows as "Name (email)"; otherwise by name only. */
  showEmails: boolean;
  /**
   * For a removal, the lowercased addresses invited now: a person is then found under the typed and the register's
   * address, whichever the invitation went to.
   */
  removeFrom?: ReadonlySet<string>;
}

export type InviteeStore = Pick<Store, 'getMemberDetails' | 'listMemberDetails' | 'findRegisterPeople' | 'findRegisterPersonByContact' | 'listStructureRoles' | 'listGroupMemberships' | 'chatTitles'>;

/** The emails to invite with the label each shows on the card, or every problem in plain words, never an email. */
export type InviteeResolution = { ok: true; emails: string[]; labels: string[] } | { ok: false; problems: string[]; addressesOnly: boolean };

/** Register entries read at most per resolution; reaching it refuses instead of matching a cut-off register. */
export const INVITEE_REGISTER_SCAN = 5000;

/**
 * Resolves every entry, or none: one unresolvable entry refuses the whole list. Duplicates collapse by lowercased
 * email; the first label stays, joined by the name of anyone else found under it.
 */
export async function resolveInvitees(raw: readonly string[], context: InviteeContext, store: InviteeStore): Promise<InviteeResolution> {
  const problems: string[] = [];
  let addressesOnly = true;
  const emails: string[] = [];
  const labels: string[] = [];
  /** By lowercased email: its place in the lists and the people it was added for. */
  const seen = new Map<string, { index: number; names: string[] }>();
  const add = (email: string, label: string, name?: string): void => {
    const earlier = seen.get(email.toLowerCase());
    if (earlier === undefined) {
      seen.set(email.toLowerCase(), { index: emails.length, names: name === undefined ? [] : [name] });
      emails.push(email);
      labels.push(label);
    } else if (name !== undefined && earlier.names.length > 0 && !earlier.names.includes(name)) {
      // Two people may have typed one address: the card names both.
      earlier.names.push(name);
      labels[earlier.index] = `${labels[earlier.index]}, ${label}`;
    }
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
  let allForms: Forms | null = null;
  const forms = async (): Promise<Forms> => (allForms ??= await formsOf(store));
  // undefined until looked up; null is a looked-up answer and stays cached.
  let branch: RegisterCountry | null | undefined;
  const preferred = async (): Promise<RegisterCountry | null> => {
    if (branch === undefined) branch = context.privateChat ? ((await store.findRegisterPersonByContact({ telegramId: context.askerTelegramId }))?.country ?? null) : context.chatBranch;
    return branch;
  };
  /** Adds a person found for `asked`, or refuses when no email is known for them. */
  const invite = (asked: string, person: ShownPerson): void => {
    if (person.email === null) {
      refuse(`${asked === person.name ? `"${asked}"` : `"${asked}" (${person.name})`} has no email in the register.`);
      return;
    }
    const invited = [person.email, person.registerEmail].filter((email): email is string => email !== null && context.removeFrom?.has(email.toLowerCase()) === true);
    for (const email of invited.length > 0 ? invited : [person.email]) add(email, context.showEmails ? `${person.name} (${email})` : person.name, person.name);
  };
  const tooLarge = 'The people register is too large to search by name.';
  /** The only one of the people a name leaves, or a refusal naming the candidates. */
  const single = (asked: string, matches: readonly ShownPerson[]): ShownPerson | null => {
    if (matches.length === 0) refuse(`"${asked}" is not in the people register.`);
    else if (matches.length > 1) refuse(`"${asked}" matches several people: ${matches.map((person) => person.name).join(', ')}.`);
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
      if (checked.ok) add(checked.emails[0]!, checked.emails[0]!);
      else problems.push(`Invitee ${index + 1} is not a valid email address.`);
    } else if (entry.kind === 'me') {
      const me = shownAccount(await store.findRegisterPersonByContact({ telegramId: context.askerTelegramId }), await store.getMemberDetails(context.askerTelegramId));
      if (me === null) refuse('"me": the person asking is not in the people register.');
      else invite('me', me);
    } else if (entry.kind === 'username') {
      const person = entry.username === '' ? null : await store.findRegisterPersonByContact({ telegramUsername: entry.username.toLowerCase() });
      if (person === null) refuse(`"@${entry.username}" is not in the people register.`);
      else invite(`@${entry.username}`, shownPerson(person, formOfEntry(person, await forms())));
    } else if (entry.kind === 'name') {
      const people = await everyone();
      if (people === null) {
        refuse(tooLarge);
        continue;
      }
      const typed = await forms();
      const matches = matchByNameOrForm(entry.name, people, typed, await preferred());
      const person = single(entry.name, matches.map((match) => shownPerson(match, formOfEntry(match, typed))));
      if (person !== null) invite(entry.name, person);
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
      const people = await everyone();
      if (people === null) {
        refuse(tooLarge);
        continue;
      }
      for (const role of roles) {
        const asked = `${group}: ${role.name}`;
        const linked = role.registerPersonId === null ? undefined : people.find((person) => person.id === role.registerPersonId);
        // A role holder found by name alone is taken from the register only: a form must not hand anyone a role's invitation.
        const person =
          linked === undefined
            ? single(asked, matchByName(role.name, people.filter(nameable), role.branch).map((match) => shownPerson(match, undefined)))
            : shownPerson(linked, formOfEntry(linked, await forms()));
        if (person !== null) invite(asked, person);
      }
    } else {
      await chatMembers(entry.chat);
    }
  }
  return problems.length > 0 ? { ok: false, problems, addressesOnly } : { ok: true, emails, labels };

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
    for (const person of roster.people) invite(`${asked}: ${person.name}`, person);
    if (roster.notInRegister > 0) refuse(`"${asked}": ${roster.notInRegister} ${roster.notInRegister === 1 ? 'member is' : 'members are'} not in the people register.`);
  }
}

/** Self-named Telegram profiles without an email are left out of register name matching: they cannot be invited, and their names must not make a real name ambiguous. */
function nameable(person: RegisterPerson): boolean {
  return !(person.source === 'telegram' && person.email === null);
}

/**
 * What a card shows for each attendee of an existing meeting, in order: the name of the person whose address the
 * register holds ("Name (email)" when `showEmails`), else of everyone who typed it into the details form, else the
 * address itself.
 */
export async function attendeeLabels(emails: readonly string[], showEmails: boolean, store: Pick<Store, 'findRegisterPersonByContact' | 'listMemberDetails'>): Promise<string[]> {
  const labels: string[] = [];
  for (const email of emails) {
    const entry = await store.findRegisterPersonByContact({ email });
    const name =
      entry === null
        ? (await store.listMemberDetails({ email })).map((form) => form.fullName).join(', ')
        : shownPerson(entry, entry.telegramId === null ? undefined : formOfEntry(entry, await formsOf(store, [entry.telegramId]))).name;
    labels.push(name.trim() === '' ? email : showEmails ? `${name} (${email})` : name);
  }
  return labels;
}
