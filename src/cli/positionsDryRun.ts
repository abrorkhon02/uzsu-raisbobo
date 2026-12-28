import { PrismaClient } from '@prisma/client';
import { ConfigError } from '../config';
import { codeOf } from '../feedback/errorCode';
import type { FillCounts } from '../positions/fill';
import { dryFill } from '../positions/live';
import { loadDepartments } from '../reminders/departments';
import { loadRuntimeConfig } from '../runtimeConfig';
import { PrismaStore } from '../store/prismaStore';

// What the first start would write into the positions table (DEPLOY, after the migration and before the start):
//
//   npm run positions:dry-run
//
// Writes nothing. Prints counts only, no names and no ids.

export function formatFillCounts({ added, ended, unplaced }: FillCounts): string {
  return [
    'dry run (nothing written; the start writes these)',
    `positions to add: leadership ${added.leadership}, executive ${added.executive}, officer ${added.officer}, member ${added.member}`,
    `positions to end, no longer in the files: ${ended}`,
    `without a clear country or team, rights unchanged: ${unplaced}`,
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL?.trim();
  if (url === undefined || url === '') throw new ConfigError('DATABASE_URL: is required');
  const groupChatId = Number(process.env.GROUP_CHAT_ID);
  // A variable left empty (as in .env.example) counts as not set.
  const briefId = process.env.BRIEF_TELEGRAM_ID?.trim();
  const { people, register } = loadRuntimeConfig({ GROUP_CHAT_ID: groupChatId, BRIEF_TELEGRAM_ID: briefId ? Number(briefId) : undefined }, process.env);
  const departments = loadDepartments(groupChatId, register.groups.filter(({ kind }) => kind === 'exec').map(({ chatId }) => chatId));
  const prisma = new PrismaClient({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  try {
    process.stdout.write(formatFillCounts(await dryFill({ register, people, departments }, new PrismaStore(prisma))));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    // An error of the database can quote a row.
    process.stderr.write(`dry run failed: ${error instanceof ConfigError ? error.message : codeOf(error)}\n`);
    process.exit(1);
  });
}
