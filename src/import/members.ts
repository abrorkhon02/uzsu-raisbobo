import { z } from 'zod';
import { describeIssues } from '../config';
import { profileName, profileUsername } from '../membership/profile';
import { planRegisterSync, type RegisterSyncPerson } from '../register/sync';
import type { RegisterPerson, Store } from '../store/types';

// One-time import of the current members of each known group from a JSON file
// `[{id, name, username, groups: [chat title, ...]}]`. Titles are mapped to
// known groups by the latest chat title stored with ChatMessage rows; a title
// that matches more than one chat is ambiguous and stays unmapped. Dry run by
// default: nothing is written and only counts are reported; never a person's
// name, username or group title. The file itself never enters the repository.

const importEntrySchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  username: z.string().nullable().optional(),
  groups: z.array(z.string()),
});

const importFileSchema = z.array(importEntrySchema);

export interface ImportMemberEntry {
  id: number;
  name: string;
  username?: string | null;
  groups: readonly string[];
}

export interface ImportMembersOptions {
  store: Store;
  entries: readonly ImportMemberEntry[];
  /** Known group chat ids: the access register's groups and the door chat. */
  knownChats: readonly number[];
  /** The configured groups of kind `exec`; only they may add a new register person. */
  execChats?: readonly number[];
  /** Chats never stored, from memory.exclude. */
  excluded?: readonly number[];
  now: Date;
  /** True writes nothing and counts what would change. */
  dryRun: boolean;
}

export interface ImportMembersResult {
  dryRun: boolean;
  entries: number;
  people: number;
  newPeople: number;
  updatedPeople: number;
  attachedPeople: number;
  mappedEntries: number;
  memberships: number;
  newMemberships: number;
  updatedMemberships: number;
  unmappedTitles: string[];
}

/** Validates the parsed JSON of an import file; errors name paths only, never values. */
export function parseImportEntries(raw: unknown): ImportMemberEntry[] {
  const result = importFileSchema.safeParse(raw);
  if (!result.success) throw new Error(`import file: ${describeIssues(result.error)}`);
  return result.data;
}

/**
 * Imports memberships into known groups, matching group titles against the
 * latest title stored in ChatMessage. Dry run computes the same counts without
 * writing. An apply is idempotent: rows are upserted by chat and Telegram id.
 */
export async function importMembers(options: ImportMembersOptions): Promise<ImportMembersResult> {
  const { store, entries, now, dryRun } = options;
  const excluded = new Set(options.excluded ?? []);
  const execChats = new Set(options.execChats ?? []);
  const knownChats = [...new Set(options.knownChats)].filter((id) => !excluded.has(id));
  const titlesByChat = await store.chatTitles(knownChats);
  const exactTitles = new Map<string, number[]>();
  const lowerTitles = new Map<string, number[]>();
  for (const [chatId, title] of titlesByChat) {
    const trimmed = title.trim();
    if (trimmed.length === 0) continue;
    const exact = exactTitles.get(trimmed);
    if (exact) {
      if (!exact.includes(chatId)) exact.push(chatId);
    } else {
      exactTitles.set(trimmed, [chatId]);
    }
    const lower = trimmed.toLowerCase();
    const ids = lowerTitles.get(lower);
    if (ids) {
      if (!ids.includes(chatId)) ids.push(chatId);
    } else {
      lowerTitles.set(lower, [chatId]);
    }
  }
  const chatForTitle = (title: string): number | undefined => {
    const trimmed = title.trim();
    const exact = exactTitles.get(trimmed);
    if (exact !== undefined) return exact.length === 1 ? exact[0] : undefined;
    const lower = lowerTitles.get(trimmed.toLowerCase());
    return lower !== undefined && lower.length === 1 ? lower[0] : undefined;
  };

  const existingStatus = new Map((await store.listGroupMemberships()).map((row) => [`${row.chatId}:${row.telegramId}`, row.status]));

  const unmapped = new Set<string>();
  const planned = new Map<string, { chatId: number; entry: ImportMemberEntry }>();
  let mappedEntries = 0;
  for (const entry of entries) {
    const chats = new Set<number>();
    for (const title of entry.groups) {
      const chatId = chatForTitle(title);
      if (chatId === undefined) {
        if (title.trim().length > 0) unmapped.add(title.trim());
        continue;
      }
      chats.add(chatId);
    }
    if (chats.size > 0) mappedEntries += 1;
    for (const chatId of chats) {
      const key = `${chatId}:${entry.id}`;
      if (!planned.has(key)) planned.set(key, { chatId, entry });
    }
  }

  const uniquePeople = new Map<number, ImportMemberEntry>();
  for (const entry of entries) if (!uniquePeople.has(entry.id)) uniquePeople.set(entry.id, entry);
  const syncPerson = (row: RegisterPerson): RegisterSyncPerson => ({
    id: row.id,
    name: row.name,
    telegramId: row.telegramId,
    telegramUsername: row.telegramUsername,
    linearId: row.linearId,
    email: row.email,
    role: row.role,
    source: row.source,
  });
  // A private snapshot of the register entries the preview touches, so later rows see what earlier ones did.
  const simulated = new Map<string, RegisterSyncPerson>();
  const track = (person: RegisterSyncPerson): RegisterSyncPerson => {
    const current = simulated.get(person.id);
    if (current !== undefined) return current;
    const copy = { ...person };
    simulated.set(copy.id, copy);
    return copy;
  };
  const existingOf = async (telegramId: number): Promise<RegisterSyncPerson | null> => {
    for (const person of simulated.values()) if (person.telegramId === telegramId) return person;
    const row = await store.findRegisterPersonByContact({ telegramId });
    return row === null ? null : track(syncPerson(row));
  };
  const usernameHolderOf = async (username: string | null): Promise<RegisterSyncPerson | null> => {
    if (username === null) return null;
    for (const person of simulated.values()) if (person.telegramUsername === username) return person;
    const row = await store.findRegisterPersonByContact({ telegramUsername: username });
    if (row === null) return null;
    if (simulated.has(row.id)) {
      const person = simulated.get(row.id)!;
      return person.telegramUsername === username ? person : null;
    }
    return track(syncPerson(row));
  };
  const nameHolderIdsOf = async (name: string | null): Promise<string[]> => {
    if (name === null) return [];
    const key = name.trim().toLowerCase();
    const ids = new Set<string>();
    for (const person of simulated.values()) if (person.name.trim().toLowerCase() === key) ids.add(person.id);
    for (const row of await store.findRegisterPeopleByName(name)) {
      const person = simulated.get(row.id);
      if (person === undefined || person.name.trim().toLowerCase() === key) ids.add(row.id);
    }
    return [...ids];
  };
  let newPeople = 0;
  let updatedPeople = 0;
  let attachedPeople = 0;
  for (const { chatId, entry } of planned.values()) {
    const profile = { name: entry.name, username: entry.username ?? null };
    const name = profileName(profile);
    const username = profileUsername(profile);
    const existing = await existingOf(entry.id);
    const usernameHolder = await usernameHolderOf(username);
    const nameHolderIds = await nameHolderIdsOf(name);
    const action = planRegisterSync({
      telegramId: entry.id,
      profile,
      allowNewPerson: execChats.has(chatId),
      existing,
      usernameHolder,
      nameHolderIds,
    });
    if (action.action === 'none') continue;
    if (action.action === 'create') {
      newPeople += 1;
      if (action.clearUsernameId !== null) {
        const holder = simulated.get(action.clearUsernameId);
        if (holder !== undefined) holder.telegramUsername = null;
      }
      const id = `preview-${entry.id}-${newPeople}`;
      simulated.set(id, {
        id,
        name: action.name,
        telegramId: entry.id,
        telegramUsername: action.username,
        linearId: null,
        email: null,
        role: null,
        source: 'telegram',
      });
    } else if (action.action === 'attach') {
      const target = simulated.get(action.targetId);
      if (target === undefined) continue;
      target.telegramId = entry.id;
      attachedPeople += 1;
    } else {
      updatedPeople += 1;
      if (action.clearUsernameId !== null) {
        const holder = simulated.get(action.clearUsernameId);
        if (holder !== undefined) holder.telegramUsername = null;
      }
      const target = simulated.get(action.targetId);
      if (target === undefined) continue;
      if (action.name !== null) target.name = action.name;
      if (action.username !== null) target.telegramUsername = action.username;
      if (action.clearOwnUsername) target.telegramUsername = null;
    }
  }

  let newMemberships = 0;
  let updatedMemberships = 0;
  for (const key of planned.keys()) {
    const status = existingStatus.get(key);
    if (status === undefined) newMemberships += 1;
    else if (status === 'member') updatedMemberships += 1;
  }

  if (!dryRun) {
    for (const { chatId, entry } of planned.values()) {
      await store.recordGroupMembership({
        chatId,
        telegramId: entry.id,
        status: 'member',
        source: 'import',
        at: now,
        profile: { name: entry.name, username: entry.username ?? null },
        allowNewPerson: execChats.has(chatId),
      });
    }
  }

  return {
    dryRun,
    entries: entries.length,
    people: uniquePeople.size,
    newPeople,
    updatedPeople,
    attachedPeople,
    mappedEntries,
    memberships: planned.size,
    newMemberships,
    updatedMemberships,
    unmappedTitles: [...unmapped].sort(),
  };
}
