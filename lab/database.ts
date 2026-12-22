import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { checkDatabase, cleanEnvironment, LabRefused } from './settings';

const ROOT = path.resolve(__dirname, '..');
const MARK = 'rais lab';

const UNPREPARED = 'the database could not be prepared; PostgreSQL has to run at databaseUrl';

const client = (databaseUrl: string): PrismaClient => new PrismaClient({ datasourceUrl: databaseUrl, log: [], errorFormat: 'minimal' });

/**
 * Creates the tables in the lab's database (and the database itself when it is missing), and empties them. A database
 * is emptied only when it was empty at the first start or carries the mark the lab wrote then.
 */
export async function openEmptyDatabase(databaseUrl: string): Promise<PrismaClient> {
  checkDatabase(databaseUrl);
  const found = await stateOf(databaseUrl);
  if (found === 'foreign') throw new LabRefused('the database is not empty and not marked as a lab database; drop it or name an empty one');
  // Marked before the tables are made, so a start that stops halfway can be repeated.
  if (found === 'empty') await mark(databaseUrl);
  await migrate(databaseUrl);
  if (found === 'missing') await mark(databaseUrl);
  const prisma = client(databaseUrl);
  // The generated client may read a .env file by itself.
  cleanEnvironment(process.env);
  await prisma.$connect();
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map(({ name }) => name).join(', ')} RESTART IDENTITY CASCADE`);
  return prisma;
}

async function stateOf(databaseUrl: string): Promise<'missing' | 'empty' | 'marked' | 'foreign'> {
  const prisma = client(databaseUrl);
  try {
    await prisma.$connect();
    const [found] = await prisma.$queryRaw<{ mark: string | null; relations: number }[]>`
      SELECT shobj_description(oid, 'pg_database') AS mark,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema') AS relations
      FROM pg_database WHERE datname = current_database()`;
    if (found!.mark === MARK) return 'marked';
    return found!.relations === 0 ? 'empty' : 'foreign';
  } catch (error) {
    // P1003: the server answers and has no database of this name.
    if ((error as { errorCode?: unknown }).errorCode === 'P1003') return 'missing';
    throw new LabRefused(UNPREPARED);
  } finally {
    await prisma.$disconnect();
  }
}

async function mark(databaseUrl: string): Promise<void> {
  const prisma = client(databaseUrl);
  try {
    await prisma.$executeRawUnsafe(`DO $$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), '${MARK}'); END $$`);
  } finally {
    await prisma.$disconnect();
  }
}

async function migrate(databaseUrl: string): Promise<void> {
  const { PATH, HOME } = process.env;
  const command = ['--require', path.join(ROOT, 'lab/preload.cjs'), path.join(ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'];
  try {
    // CHECKPOINT_DISABLE stops the Prisma command line's update check from calling out; the preload would refuse it anyway.
    await promisify(execFile)(process.execPath, command, { cwd: ROOT, env: { PATH, HOME, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1' } });
  } catch {
    throw new LabRefused(UNPREPARED);
  }
}
