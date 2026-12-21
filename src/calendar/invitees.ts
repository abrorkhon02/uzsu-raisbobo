import type { RegisterCountry, RegisterPerson, Store } from '../store/types';
import { checkEmails } from './meetings';

/**
 * Meeting invitees given by name. An entry is an email address, "me", a Telegram @username, a structure group
 * ("group:UK leadership"), the members of a chat ("chat:this" or "chat:<title>"), or a person's name. Names are
 * matched against the people register by whole words, ignoring case and diacritics.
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

/** Apostrophe variants, removed from a name so O'tkir, Oʻtkir and Otkir are one word. */
const APOSTROPHES = /['\u2018\u2019\u02BB\u02BC`]/gu;

/** The words of a name: diacritics and apostrophes removed, lowercased, split on anything that is not a letter or digit. */
export function nameWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(APOSTROPHES, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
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

/** The register entries `chat:` reaches and how the asker relates to the chat they are in. */
export interface InviteeContext {
  askerTelegramId: number;
  /** The chat the request came from; a private chat has the asker's id. */
  chatId: number;
  privateChat: boolean;
  /** The branch of a group chat, from the access register; null for a private chat or a group without one. */
  chatBranch: 'DE' | 'UK' | null;
  /** Whether a resolved person shows as "Name (email)"; otherwise by name only. */
  showEmails: boolean;
  /**
   * Whether the asker is in another chat right now, by a fresh Telegram check; `unknown` is a failed lookup. Absent,
   * no chat but the current one can be named.
   */
  memberNow?: (chatId: number) => Promise<'allowed' | 'denied' | 'unknown'>;
}

export type InviteeStore = Pick<Store, 'findRegisterPeople' | 'findRegisterPersonByContact' | 'listStructureRoles' | 'listGroupMemberships' | 'chatTitles'>;

/** The emails to invite with the label each shows on the card, or every problem in plain words, never an email. */
export type InviteeResolution = { ok: true; emails: string[]; labels: string[] } | { ok: false; problems: string[]; addressesOnly: boolean };

/** Register entries read at most per resolution; reaching it refuses instead of matching a cut-off register. */
export const INVITEE_REGISTER_SCAN = 5000;

/** Resolves every entry, or none: one unresolvable entry refuses the whole list. Duplicates collapse by lowercased email; the first label stays. */
export async function resolveInvitees(raw: readonly string[], context: InviteeContext, store: InviteeStore): Promise<InviteeResolution> {
  const problems: string[] = [];
  let addressesOnly = true;
  const emails: string[] = [];
  const labels: string[] = [];
  const seen = new Set<string>();
  const add = (email: string, label: string): void => {
    const key = email.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    emails.push(email);
    labels.push(label);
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
  // undefined until looked up; null is a looked-up answer and stays cached.
  let branch: RegisterCountry | null | undefined;
  const preferred = async (): Promise<RegisterCountry | null> => {
    if (branch === undefined) branch = context.privateChat ? ((await store.findRegisterPersonByContact({ telegramId: context.askerTelegramId }))?.country ?? null) : context.chatBranch;
    return branch;
  };
  /** Adds a person found for `asked`, or refuses when the register holds no email for them. */
  const invite = (asked: string, person: RegisterPerson): void => {
    if (person.email === null) {
      refuse(`${asked === person.name ? `"${asked}"` : `"${asked}" (${person.name})`} has no email in the register.`);
      return;
    }
    add(person.email, context.showEmails ? `${person.name} (${person.email})` : person.name);
  };
  const tooLarge = 'The people register is too large to search by name.';
  /** The person a name leaves, or a refusal naming the candidates. */
  const byName = async (asked: string, name: string, roleBranch?: RegisterCountry): Promise<RegisterPerson | null> => {
    const people = await everyone();
    if (people === null) {
      refuse(tooLarge);
      return null;
    }
    const matches = matchByName(name, people.filter(nameable), roleBranch ?? (await preferred()));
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
      const me = await store.findRegisterPersonByContact({ telegramId: context.askerTelegramId });
      if (me === null) refuse('"me": the person asking is not in the people register.');
      else invite('me', me);
    } else if (entry.kind === 'username') {
      const person = entry.username === '' ? null : await store.findRegisterPersonByContact({ telegramUsername: entry.username.toLowerCase() });
      if (person === null) refuse(`"@${entry.username}" is not in the people register.`);
      else invite(`@${entry.username}`, person);
    } else if (entry.kind === 'name') {
      const person = await byName(entry.name, entry.name);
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
        const linked = role.registerPersonId === null ? undefined : people.find((person) => person.id === role.registerPersonId);
        const person = linked ?? (await byName(`${group}: ${role.name}`, role.name, role.branch));
        if (person !== null) invite(`${group}: ${role.name}`, person);
      }
    } else {
      await chatMembers(entry.chat);
    }
  }
  return problems.length > 0 ? { ok: false, problems, addressesOnly } : { ok: true, emails, labels };

  /** Invites the current members of the chat named, when it is this chat or one the asker is a member of. */
  async function chatMembers(chat: string): Promise<void> {
    const asked = `chat:${chat}`;
    let chatId: number;
    if (chat.toLowerCase() === 'this') {
      if (context.privateChat) {
        refuse(`"${asked}" works only in a group chat.`);
        return;
      }
      chatId = context.chatId;
    } else {
      const own = (await store.listGroupMemberships()).filter((row) => row.telegramId === context.askerTelegramId && row.status === 'member').map((row) => row.chatId);
      const reachable = [...new Set([...(context.privateChat ? [] : [context.chatId]), ...own])];
      const titles = await store.chatTitles(reachable);
      const wanted = nameWords(chat).join(' ');
      const found = reachable.filter((id) => wanted !== '' && nameWords(titles.get(id) ?? '').join(' ') === wanted);
      if (found.length !== 1) {
        refuse(found.length === 0 ? `"${asked}" is not a chat this person is in.` : `"${asked}" names several chats.`);
        return;
      }
      chatId = found[0]!;
      // A stored row can be stale; another chat is named only while Telegram says the asker is in it now.
      if (context.privateChat || chatId !== context.chatId) {
        const status = context.memberNow === undefined ? 'unknown' : await context.memberNow(chatId);
        if (status !== 'allowed') {
          refuse(status === 'denied' ? `"${asked}" is not a chat this person is in.` : `"${asked}": whether this person is in that chat could not be checked just now.`);
          return;
        }
      }
    }
    const people = await everyone();
    if (people === null) {
      refuse('The people register is too large to search.');
      return;
    }
    const byTelegram = new Map(people.flatMap((person) => (person.telegramId === null ? [] : [[person.telegramId, person] as const])));
    const members = (await store.listGroupMemberships(chatId)).filter((row) => row.status === 'member');
    if (members.length === 0) {
      refuse(`"${asked}" has no stored members.`);
      return;
    }
    let unknown = 0;
    for (const row of members) {
      const person = byTelegram.get(row.telegramId);
      if (person === undefined) unknown += 1;
      else invite(`${asked}: ${person.name}`, person);
    }
    if (unknown > 0) refuse(`"${asked}": ${unknown} ${unknown === 1 ? 'member is' : 'members are'} not in the people register.`);
  }
}

/** Self-named Telegram profiles without an email are left out of name matching: they cannot be invited, and their names must not make a real name ambiguous. */
function nameable(person: RegisterPerson): boolean {
  return !(person.source === 'telegram' && person.email === null);
}

/**
 * What a card shows for each attendee of an existing meeting, in order: the register name of an address the register
 * holds ("Name (email)" when `showEmails`), else the address itself.
 */
export async function attendeeLabels(emails: readonly string[], showEmails: boolean, store: Pick<Store, 'findRegisterPersonByContact'>): Promise<string[]> {
  const labels: string[] = [];
  for (const email of emails) {
    const person = await store.findRegisterPersonByContact({ email });
    labels.push(person === null || person.name.trim() === '' ? email : showEmails ? `${person.name} (${email})` : person.name);
  }
  return labels;
}
