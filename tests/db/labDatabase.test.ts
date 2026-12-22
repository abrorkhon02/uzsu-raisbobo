import { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openEmptyDatabase } from '../../lab/database';

// A database of its own on the test server, dropped afterwards: the lab empties what it opens.

const server = new URL(process.env.TEST_DATABASE_URL!);
const name = `rais_lab_mark_${process.pid}`;
const address = Object.assign(new URL(server), { pathname: `/${name}` }).toString();
const environment = { ...process.env };

async function on<T>(url: string, work: (prisma: PrismaClient) => Promise<T>): Promise<T> {
  const prisma = new PrismaClient({ datasourceUrl: url, log: [] });
  try {
    return await work(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/** Starts the lab's database as a start of the lab does, which also empties the environment. */
async function opened(): Promise<void> {
  try {
    await (await openEmptyDatabase(address)).$disconnect();
  } finally {
    Object.assign(process.env, environment);
  }
}

const admin = (statement: string) => on(server.toString(), (prisma) => prisma.$executeRawUnsafe(statement));
const own = (statement: string) => on(address, (prisma) => prisma.$executeRawUnsafe(statement));
const rows = (table: string) => on(address, async (prisma) => (await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n);
const ADD_USAGE = `INSERT INTO usage_records (at, pool, telegram_user_id, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, cost_micro_usd) VALUES (now(), 'exec', 1, 'm', 1, 1, 0, 0, 1)`;

beforeEach(() => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
afterEach(() => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));

describe('the database a start of the lab empties', () => {
  it('is one it made itself when the database was missing', async () => {
    await opened();
    await own(ADD_USAGE);
    await opened();
    expect(await rows('usage_records')).toBe(0);
  });

  it('is one that was empty at the first start', async () => {
    await admin(`CREATE DATABASE ${name}`);
    await opened();
    await own(ADD_USAGE);
    await opened();
    expect(await rows('usage_records')).toBe(0);
  });

  it('is never one that held something before the lab saw it', async () => {
    await admin(`CREATE DATABASE ${name}`);
    await own('CREATE TABLE kept (n int)');
    await own('INSERT INTO kept VALUES (1)');
    await expect(opened()).rejects.toThrow(/^the database is not empty and not marked as a lab database; drop it or name an empty one$/);
    expect(await rows('kept')).toBe(1);
    expect(await rows("pg_tables WHERE schemaname = 'public'")).toBe(1);
  });
});
