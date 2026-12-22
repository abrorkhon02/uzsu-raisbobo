import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { checkDatabase, cleanEnvironment, LabRefused } from './settings';

const ROOT = path.resolve(__dirname, '..');
const MARK = 'rais lab';

const UNPREPARED = 'the database could not be prepared; PostgreSQL has to run at databaseUrl';

const client = (databaseUrl: string): PrismaClient => new PrismaClient({ datasourceUrl: databaseUrl, log: [], errorFormat: 'minimal' });

/** The lab's own advisory lock; PostgreSQL keeps these per database, and Prisma's migrations use another number. */
const LOCK = 7_261_915;

export interface LabDatabase {
  /** Makes the tables and empties them. Only once nothing else can refuse the start. */
  empty: () => Promise<PrismaClient>;
  /** Closes the connections and gives the database up. */
  release: () => Promise<void>;
}

/**
 * Takes the lab's database for this run without touching what is in it: it is made when it is missing, locked against a
 * second lab and marked. A database is taken only when it was empty at the first start or carries the mark the lab wrote
 * then.
 */
export async function claimDatabase(databaseUrl: string, migrateTo: (databaseUrl: string) => Promise<void> = migrate): Promise<LabDatabase> {
  checkDatabase(databaseUrl);
  // One connection that is never retired: the lock lasts as long as the session that took it.
  const url = new URL(databaseUrl);
  url.searchParams.set('connection_limit', '1');
  url.searchParams.set('max_idle_connection_lifetime', '0');
  const held = client(url.toString());
  // The generated client may read a .env file by itself.
  cleanEnvironment(process.env);
  let prisma: PrismaClient | null = null;
  const release = async (): Promise<void> => {
    await prisma?.$disconnect();
    await held.$disconnect();
  };
  try {
    await connect(held, databaseUrl);
    const [lock] = await held.$queryRaw<{ taken: boolean }[]>`SELECT pg_try_advisory_lock(${LOCK}::bigint) AS taken`;
    if (!lock!.taken) throw new LabRefused('another lab is running on this database');
    const [found] = await held.$queryRaw<{ mark: string | null; relations: number }[]>`
      SELECT shobj_description(oid, 'pg_database') AS mark,
        (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema') AS relations
      FROM pg_database WHERE datname = current_database()`;
    if (found!.mark !== MARK) {
      if (found!.relations !== 0) throw new LabRefused('the database is not empty and not marked as a lab database; drop it or name an empty one');
      // Marked before the tables are made, so a start that stops halfway can be repeated.
      await mark(held);
    }
  } catch (error) {
    await release();
    throw error instanceof LabRefused ? error : new LabRefused(UNPREPARED);
  }
  return {
    release,
    empty: async () => {
      await migrateTo(databaseUrl);
      prisma = client(databaseUrl);
      cleanEnvironment(process.env);
      await prisma.$connect();
      const tables = await prisma.$queryRaw<{ name: string }[]>`
        SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = current_schema() AND tablename <> '_prisma_migrations'`;
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map(({ name }) => name).join(', ')} RESTART IDENTITY CASCADE`);
      return prisma;
    },
  };
}

/** Connects, and first makes the database, empty, when the server has none of this name. */
async function connect(prisma: PrismaClient, databaseUrl: string): Promise<void> {
  try {
    await prisma.$connect();
  } catch (error) {
    // P1003: the server answers and has no database of this name.
    if ((error as { errorCode?: unknown }).errorCode !== 'P1003') throw error;
    await create(databaseUrl);
    await prisma.$connect();
  }
}

async function create(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.slice(1)).replaceAll('"', '""');
  url.pathname = '/postgres';
  const server = client(url.toString());
  try {
    await server.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } catch (error) {
    // 42P04: another start made it in the same moment.
    if ((error as { meta?: { code?: unknown } }).meta?.code !== '42P04') throw error;
  } finally {
    await server.$disconnect();
  }
}

async function mark(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(`DO $$ BEGIN EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), '${MARK}'); END $$`);
}

export async function migrate(databaseUrl: string): Promise<void> {
  const { PATH, HOME } = process.env;
  const command = ['--require', path.join(ROOT, 'lab/preload.cjs'), path.join(ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'];
  try {
    // CHECKPOINT_DISABLE stops the Prisma command line's update check from calling out; the preload would refuse it anyway.
    await promisify(execFile)(process.execPath, command, { cwd: ROOT, env: { PATH, HOME, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1' } });
  } catch {
    throw new LabRefused(UNPREPARED);
  }
}
