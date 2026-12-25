import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { ConfigError } from '../config';
import { codeOf } from '../feedback/errorCode';
import { isClosed } from '../feedback/steps';
import { ToasterExportError, toasterRows, type ToasterRows } from '../import/toaster';

// One-time move of the cases of the Feedback Toaster (DEPLOY "Move from the Feedback Toaster"):
//
//   npm run import:toaster -- <file>
//
// Dry run by default; `--apply` writes, in one transaction. Prints counts only.

export interface ToasterImportOptions {
  file: string;
  apply: boolean;
  env: Record<string, string | undefined>;
}

export interface ToasterImportResult {
  applied: boolean;
  /** Cases of the file that are here already. They are left as they are, with their sender and events. */
  present: number;
  cases: number;
  open: number;
  closed: number;
  team: number;
  confidential: number;
  global: number;
  anonymous: number;
  senders: number;
  events: number;
}

export function formatToasterResult(result: ToasterImportResult): string {
  const lines = [
    result.applied ? 'applied' : 'dry run (nothing written; pass --apply to write)',
    `feedback already here, left unchanged: ${result.present}`,
    `new feedback: ${result.cases} (open: ${result.open}, closed: ${result.closed}, anonymous: ${result.anonymous})`,
    `routes of the new feedback: team ${result.team}, confidential ${result.confidential}, global ${result.global}`,
    `new senders: ${result.senders}`,
    `new events: ${result.events}`,
  ];
  return `${lines.join('\n')}\n`;
}

export async function runToasterImport({ file, apply, env }: ToasterImportOptions): Promise<ToasterImportResult> {
  const rows = toasterRows(JSON.parse(readFileSync(file, 'utf8')));
  const url = env.DATABASE_URL?.trim();
  if (url === undefined || url === '') throw new ConfigError('DATABASE_URL: is required');
  const prisma = new PrismaClient({ datasources: { db: { url } }, log: [], errorFormat: 'minimal' });
  try {
    return await write(prisma, rows, apply);
  } finally {
    await prisma.$disconnect();
  }
}

function write(prisma: PrismaClient, rows: ToasterRows, apply: boolean): Promise<ToasterImportResult> {
  return prisma.$transaction(async (tx) => {
    const found = await tx.feedbackCase.findMany({ where: { id: { in: rows.cases.map(({ id }) => id) } }, select: { id: true } });
    const present = new Set(found.map(({ id }) => id));
    const cases = rows.cases.filter(({ id }) => !present.has(id));
    const senders = rows.senders.filter(({ id }) => cases.some(({ senderId }) => senderId === id));
    const events = rows.events.filter(({ caseId }) => !present.has(caseId));
    const taken = await tx.feedbackCase.count({
      where: { OR: [{ reference: { in: cases.map(({ reference }) => reference) } }, { accessKeyHash: { in: cases.flatMap(({ accessKeyHash }) => accessKeyHash ?? []) } }] },
    });
    if (taken > 0) throw new ToasterExportError([{ path: ['cases'], code: 'custom', message: 'have a reference or key that other feedback has here' }]);
    const written = { senders: senders.length, cases: cases.length, events: events.length };
    if (apply) {
      written.senders = (await tx.feedbackSender.createMany({ data: senders })).count;
      written.cases = (await tx.feedbackCase.createMany({ data: cases })).count;
      written.events = (await tx.feedbackEvent.createMany({ data: events })).count;
    }
    const on = (route: string): number => cases.filter((row) => row.route === route).length;
    const closed = cases.filter(({ status }) => isClosed(status)).length;
    return {
      applied: apply,
      present: present.size,
      ...written,
      open: cases.length - closed,
      closed,
      team: on('team'),
      confidential: on('confidential'),
      global: on('global'),
      anonymous: cases.filter(({ anonymous }) => anonymous).length,
    };
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => arg !== '--apply');
  if (files.length !== 1 || files[0]!.startsWith('-')) {
    process.stderr.write('usage: npm run import:toaster -- <file> [--apply]\n');
    process.exit(1);
  }
  process.stdout.write(formatToasterResult(await runToasterImport({ file: files[0]!, apply: args.includes('--apply'), env: process.env })));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    // An error of the database or of the JSON parser can quote the file.
    const known = error instanceof ConfigError || error instanceof ToasterExportError;
    process.stderr.write(`import failed: ${known ? error.message : codeOf(error)}\n`);
    process.exit(1);
  });
}
