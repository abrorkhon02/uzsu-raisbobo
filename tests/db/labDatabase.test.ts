import { PrismaClient } from '@prisma/client';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimDatabase, migrate } from '../../lab/database';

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
async function opened(migrateTo?: (databaseUrl: string) => Promise<void>): Promise<void> {
  try {
    const database = await claimDatabase(address, migrateTo);
    try {
      await database.empty();
    } finally {
      await database.release();
    }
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

  it('is one a first start was cut off on before it finished', async () => {
    const cutOff = async (databaseUrl: string) => {
      await migrate(databaseUrl);
      throw new Error('cut off');
    };
    await expect(opened(cutOff)).rejects.toThrow('cut off');
    await own(ADD_USAGE);
    await opened();
    expect(await rows('usage_records')).toBe(0);
  });
});

const ROOT = path.resolve(__dirname, '../..');

interface Start {
  child: ChildProcess;
  /** Whether the lab came up; false when it ended first. */
  ready: boolean;
  err: () => string;
}

describe('a start of the lab that is refused', () => {
  let folder: string;
  let children: ChildProcess[];
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'rais-lab-db-test-'));
    children = [];
  });
  afterEach(async () => {
    await Promise.all(children.map((child) => stop(child)));
    rmSync(folder, { recursive: true, force: true });
  });

  async function stop(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const ended = once(child, 'exit');
    child.kill('SIGKILL');
    await ended;
  }

  /** Starts the lab as a tester does, on the database of this file, and waits until it is up or gone. */
  async function start(name: string, ports: { labPort?: number } = {}): Promise<Start> {
    const file = path.join(folder, `${name}.json`);
    writeFileSync(file, JSON.stringify({ databaseUrl: address, labPort: 0, appPort: 0, telegramPort: 0, limitUsd: 1, ...ports }));
    const child = spawn(process.execPath, ['--require', path.join(ROOT, 'lab/preload.cjs'), path.join(ROOT, 'lab/start.cjs'), '--scripted', '--settings', file], {
      cwd: folder,
      env: { PATH: process.env.PATH, HOME: folder },
    });
    children.push(child);
    let out = '';
    let err = '';
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
    const ready = await new Promise<boolean>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
        if (/^lab ready: /m.test(out)) resolve(true);
      });
      child.once('close', () => resolve(false));
    });
    return { child, ready, err: () => err };
  }

  const marker = () => rows("usage_records WHERE model = 'm'");

  it('leaves the data of the lab that is running on the same database', { timeout: 90_000 }, async () => {
    const first = await start('first');
    expect(first.ready, first.err()).toBe(true);
    await own(ADD_USAGE);
    const second = await start('second');
    expect({ ready: second.ready, err: second.err() }).toEqual({ ready: false, err: 'lab not started: another lab is running on this database\n' });
    expect(await marker()).toBe(1);
  });

  it('leaves the data when the spend file is damaged', { timeout: 60_000 }, async () => {
    await opened();
    await own(ADD_USAGE);
    writeFileSync(path.join(folder, 'damaged.spend.json'), '{"day":');
    const refused = await start('damaged');
    expect({ ready: refused.ready, err: refused.err() }).toEqual({ ready: false, err: 'lab not started: the spend file next to the settings cannot be read; start with --fresh-budget\n' });
    expect(await marker()).toBe(1);
  });

  it('leaves the data when a port is taken', { timeout: 60_000 }, async () => {
    await opened();
    await own(ADD_USAGE);
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    try {
      const refused = await start('taken', { labPort: (other.address() as AddressInfo).port });
      expect({ ready: refused.ready, err: refused.err() }).toEqual({ ready: false, err: 'lab not started: Error EADDRINUSE\n' });
      expect(await marker()).toBe(1);
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });
});
