import { z } from 'zod';
import { describeIssues } from '../config';
import { profileName } from '../membership/profile';
import type { Store } from '../store/types';

// One-time import of the current members of each known group from a JSON file
// `[{id, name, username, groups: [chat title, ...]}]`. Titles are mapped to
// known groups by the latest chat title stored with ChatMessage rows. Dry run
// by default: nothing is written and only counts, plus any unmapped group
// titles, are reported; never a person's name or username. The file itself
// never enters the repository.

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
  const knownChats = [...new Set(options.knownChats)].filter((id) => !excluded.has(id));
  const titlesByChat = await store.chatTitles(knownChats);
  const exactTitles = new Map<string, number>();
  const lowerTitles = new Map<string, number[]>();
  for (const [chatId, title] of titlesByChat) {
    const trimmed = title.trim();
    if (trimmed.length === 0) continue;
    if (!exactTitles.has(trimmed)) exactTitles.set(trimmed, chatId);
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
    if (exact !== undefined) return exact;
    const lower = lowerTitles.get(trimmed.toLowerCase());
    return lower !== undefined && lower.length === 1 ? lower[0] : undefined;
  };

  const existingMemberships = new Set((await store.listGroupMemberships()).map((row) => `${row.chatId}:${row.telegramId}`));
  const uniquePeople = new Map<number, ImportMemberEntry>();
  for (const entry of entries) if (!uniquePeople.has(entry.id)) uniquePeople.set(entry.id, entry);
  let newPeople = 0;
  for (const entry of uniquePeople.values()) {
    if (profileName({ name: entry.name }) === null) continue;
    const existing = await store.findRegisterPersonByContact({ telegramId: entry.id });
    if (existing === null) newPeople += 1;
  }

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

  let newMemberships = 0;
  let updatedMemberships = 0;
  for (const [key] of planned) {
    if (existingMemberships.has(key)) updatedMemberships += 1;
    else newMemberships += 1;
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
        allowNewPerson: true,
      });
    }
  }

  return {
    dryRun,
    entries: entries.length,
    people: uniquePeople.size,
    newPeople,
    mappedEntries,
    memberships: planned.size,
    newMemberships,
    updatedMemberships,
    unmappedTitles: [...unmapped].sort(),
  };
}
