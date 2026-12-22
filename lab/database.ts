import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { checkDatabase, cleanEnvironment, LabRefused } from './settings';

const ROOT = path.resolve(__dirname, '..');

/** Creates the tables in the lab's database (and the database itself when it is missing), and empties them. */
export async function openEmptyDatabase(databaseUrl: string): Promise<PrismaClient> {
  checkDatabase(databaseUrl);
  await migrate(databaseUrl);
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl, log: [], errorFormat: 'minimal' });
  // The generated client may read a .env file by itself.
  cleanEnvironment(process.env);
  await prisma.$connect();
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map(({ name }) => name).join(', ')} RESTART IDENTITY CASCADE`);
  return prisma;
}

async function migrate(databaseUrl: string): Promise<void> {
  const { PATH, HOME } = process.env;
  const command = ['--require', path.join(ROOT, 'lab/preload.cjs'), path.join(ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'];
  try {
    // CHECKPOINT_DISABLE stops the Prisma command line's update check from calling out; the preload would refuse it anyway.
    await promisify(execFile)(process.execPath, command, { cwd: ROOT, env: { PATH, HOME, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1' } });
  } catch {
    throw new LabRefused('the database could not be prepared; PostgreSQL has to run at databaseUrl');
  }
}
