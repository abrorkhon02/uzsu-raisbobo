import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { ConfigError } from '../config';
import { importMembers, parseImportEntries, type ImportMembersResult } from '../import/members';
import { loadRuntimeConfig } from '../runtimeConfig';
import { PrismaStore } from '../store/prismaStore';

// One-time import of the current members of each known group:
//
//   npm run import:members -- <file>
//
// Dry run by default; `--apply` writes. Prints counts only, including the count
// of group titles that could not be mapped, never a title, a person's name or
// username.

export interface ImportCliOptions {
  file: string;
  apply: boolean;
  env: Record<string, string | undefined>;
  now?: Date;
}

/** Known group chat ids (the access register's groups plus the door chat), the exec-kind groups and the excluded chats. */
export function knownChatsFromEnv(env: Record<string, string | undefined>): { knownChats: number[]; execChats: number[]; excluded: number[] } {
  const rawGroup = env.GROUP_CHAT_ID?.trim() ?? '';
  const groupChatId = Number(rawGroup);
  if (!/^-\d{5,}$/.test(rawGroup) || !Number.isInteger(groupChatId)) {
    throw new ConfigError('GROUP_CHAT_ID: is required and must be a group chat id');
  }
  const runtime = loadRuntimeConfig({ GROUP_CHAT_ID: groupChatId }, env);
  const rawDoor = env.MEMBER_GROUP_CHAT_ID?.trim() ?? '';
  const doorChatId = /^-\d{5,}$/.test(rawDoor) ? Number(rawDoor) : undefined;
  const knownChats = [...runtime.register.groups.map((group) => group.chatId), ...(doorChatId === undefined ? [] : [doorChatId])];
  const execChats = runtime.register.groups.filter((group) => group.kind === 'exec').map((group) => group.chatId);
  return { knownChats, execChats, excluded: [...(runtime.register.memory?.exclude ?? [])] };
}

export function formatResult(result: ImportMembersResult): string {
  const lines = [
    result.dryRun ? 'dry run (nothing written; pass --apply to write)' : 'applied',
    `entries: ${result.entries}`,
    `people: ${result.people} (new: ${result.newPeople}, updated: ${result.updatedPeople}, attached: ${result.attachedPeople})`,
    `memberships: ${result.memberships} (new: ${result.newMemberships}, existing: ${result.updatedMemberships})`,
    `entries with a mapped group: ${result.mappedEntries}`,
    `unmapped titles: ${result.unmappedTitles.length}`,
  ];
  return `${lines.join('\n')}\n`;
}

export async function runImportCli(options: ImportCliOptions): Promise<ImportMembersResult> {
  const raw: unknown = JSON.parse(readFileSync(options.file, 'utf8'));
  const entries = parseImportEntries(raw);
  const databaseUrl = options.env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl === '') throw new ConfigError('DATABASE_URL: is required');
  const { knownChats, execChats, excluded } = knownChatsFromEnv(options.env);
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: [], errorFormat: 'minimal' });
  try {
    await prisma.$connect();
    const store = new PrismaStore(prisma);
    return await importMembers({ store, entries, knownChats, execChats, excluded, now: options.now ?? new Date(), dryRun: !options.apply });
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const files = args.filter((arg) => arg !== '--apply');
  if (files.length !== 1) {
    process.stderr.write('usage: npm run import:members -- <file> [--apply]\n');
    process.exit(1);
  }
  const result = await runImportCli({ file: files[0]!, apply, env: process.env });
  process.stdout.write(formatResult(result));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    if (error instanceof ConfigError) process.stderr.write(`${error.message}\n`);
    else {
      const name = error instanceof Error ? error.name : typeof error;
      process.stderr.write(`import failed: ${name}${error instanceof SyntaxError ? ' (invalid JSON)' : ''}\n`);
    }
    process.exit(1);
  });
}
