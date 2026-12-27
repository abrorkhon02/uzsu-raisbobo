import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

const FIRST = new Date('2026-12-01T10:00:00.000Z');
const LATER = new Date('2026-12-03T11:00:00.000Z');
const TYPED = { telegramId: 5_123_456_789, fullName: 'Malika Yusupova', email: ' Malika@Example.ORG ', position: 'Helper' };

describe('member details', () => {
  it('has nothing for a person who typed nothing', async () => {
    expect(await store.getMemberDetails(TYPED.telegramId)).toBeNull();
  });

  it('stores what a person typed with the email lowercased and trimmed', async () => {
    await store.saveMemberDetails({ ...TYPED, now: FIRST });

    expect(await store.getMemberDetails(TYPED.telegramId)).toEqual({
      telegramId: 5_123_456_789,
      fullName: 'Malika Yusupova',
      email: 'malika@example.org',
      position: 'Helper',
      createdAt: FIRST,
      updatedAt: FIRST,
    });
  });

  it('replaces what was typed before and keeps the first time', async () => {
    await store.saveMemberDetails({ ...TYPED, now: FIRST });

    await store.saveMemberDetails({ ...TYPED, fullName: 'Malika Karimova', email: 'new@example.org', position: 'Lead', now: LATER });

    expect(await store.getMemberDetails(TYPED.telegramId)).toEqual({
      telegramId: 5_123_456_789,
      fullName: 'Malika Karimova',
      email: 'new@example.org',
      position: 'Lead',
      createdAt: FIRST,
      updatedAt: LATER,
    });
  });

  it('keeps two people with one email apart', async () => {
    await store.saveMemberDetails({ telegramId: 1, fullName: 'Aziz', email: 'shared@example.org', position: 'Helper', now: FIRST });
    await store.saveMemberDetails({ telegramId: 2, fullName: 'Nodira', email: 'shared@example.org', position: 'Lead', now: FIRST });

    expect((await store.getMemberDetails(1))?.fullName).toBe('Aziz');
    expect((await store.getMemberDetails(2))?.fullName).toBe('Nodira');
  });

  it('leaves the register entry of the person as it is', async () => {
    const before = await store.insertRegisterPerson({ name: 'Malika', telegramId: TYPED.telegramId, email: 'register@example.org', role: 'Helper', source: 'card', now: FIRST });

    await store.saveMemberDetails({ ...TYPED, now: LATER });

    expect(await store.getRegisterPerson(before!.id)).toEqual(before);
  });
});

describe('what the details rule judges by', () => {
  it('knows neither a form nor a register entry of a stranger', async () => {
    expect(await store.detailsStanding(7)).toEqual({ submitted: false, register: null });
  });

  it('reports a submitted form', async () => {
    await store.saveMemberDetails({ ...TYPED, now: FIRST });

    expect(await store.detailsStanding(TYPED.telegramId)).toEqual({ submitted: true, register: null });
  });

  it('reports the email and role of an entry added after the form went live', async () => {
    await store.insertRegisterPerson({ name: 'Malika', telegramId: 7, email: 'register@example.org', role: 'Lead', source: 'card', now: FIRST });

    expect(await store.detailsStanding(7)).toEqual({ submitted: false, register: { beforeDetails: false, email: 'register@example.org', role: 'Lead' } });
  });
});

const MIGRATION = '20261222120000_member_details';
const SCHEMA = 'details_migration';

describe('the claim of the note about missing details', () => {
  const ID = 21;
  const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;
  const at = (ms: number): Date => new Date(FIRST.getTime() + ms);
  const claim = (ms: number): Promise<boolean> => store.claimDetailsNote(ID, at(ms), at(ms - THREE_DAYS));

  async function row(fields: { email?: string; role?: string }, beforeDetails: boolean): Promise<void> {
    const person = await store.insertRegisterPerson({ name: 'Aziz', telegramId: ID, source: 'card', now: FIRST, ...fields });
    await prisma.registerPerson.update({ where: { id: person!.id }, data: { beforeDetails } });
  }

  it.each<[string, { email?: string; role?: string }, boolean, boolean]>([
    ['an earlier entry without an email', { role: 'Helper' }, true, true],
    ['an earlier entry without a role', { email: 'a@example.org' }, true, true],
    ['an earlier entry with both', { email: 'a@example.org', role: 'Helper' }, true, false],
    ['an entry added after the form went live', {}, false, false],
  ])('judges %s', async (_name, fields, before, claimed) => {
    await row(fields, before);

    expect(await claim(0)).toBe(claimed);
  });

  it('refuses a person who submitted the form', async () => {
    await row({}, true);
    await store.saveMemberDetails({ ...TYPED, telegramId: ID, now: FIRST });

    expect(await claim(0)).toBe(false);
  });

  it('gives one of two claims at once', async () => {
    await row({}, true);

    expect((await Promise.all([claim(0), claim(0)])).sort()).toEqual([false, true]);
  });

  it('gives the next claim three days after the last and not a millisecond before', async () => {
    await row({}, true);
    await claim(0);

    expect(await claim(THREE_DAYS - 1)).toBe(false);
    expect(await claim(THREE_DAYS)).toBe(true);
  });

  it('lists the forms of the named people only', async () => {
    await store.saveMemberDetails({ ...TYPED, telegramId: ID, now: FIRST });
    await store.saveMemberDetails({ ...TYPED, telegramId: 23, now: FIRST });

    expect((await store.listMemberDetails({ telegramIds: [ID, 22] })).map((form) => form.telegramId)).toEqual([ID]);
  });
});

describe('the migration on a database that already holds register entries', () => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set('schema', SCHEMA);
  const root = mkdtempSync(path.join(tmpdir(), 'details-migration-'));
  const migrations = path.join(root, 'migrations');
  const old = new PrismaClient({ datasourceUrl: url.toString(), log: [] });

  /** Deploys the migrations named so far to the separate schema, as a release does. */
  const deploy = (): void => {
    execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', path.join(root, 'schema.prisma')], {
      env: { ...process.env, DATABASE_URL: url.toString(), CHECKPOINT_DISABLE: '1' },
      stdio: 'ignore',
    });
  };

  afterAll(async () => {
    await old.$disconnect();
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    rmSync(root, { recursive: true, force: true });
  });

  it('marks the entries already there and not the ones added later', async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    mkdirSync(migrations);
    cpSync('prisma/schema.prisma', path.join(root, 'schema.prisma'));
    const all = readdirSync('prisma/migrations');
    for (const name of all.filter((entry) => entry < MIGRATION || entry.endsWith('.toml'))) cpSync(path.join('prisma/migrations', name), path.join(migrations, name), { recursive: true });
    deploy();
    await old.$executeRawUnsafe(
      `INSERT INTO "${SCHEMA}"."register_people" ("id", "name", "telegram_id", "email", "role", "source", "created_at", "updated_at")
       VALUES ('3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f601', 'Malika', 11, 'malika@example.org', 'Helper', 'card', now(), now())`,
    );

    // With the later ones, whose columns the store writes.
    for (const name of all.filter((entry) => entry >= MIGRATION && !entry.endsWith('.toml'))) cpSync(path.join('prisma/migrations', name), path.join(migrations, name), { recursive: true });
    deploy();
    const after = new PrismaStore(old);
    await after.insertRegisterPerson({ name: 'Nodira', telegramId: 12, source: 'card', now: LATER });
    // An insert that says nothing about the mark, as the release before this one writes it.
    await old.$executeRawUnsafe(
      `INSERT INTO "${SCHEMA}"."register_people" ("id", "name", "telegram_id", "source", "created_at", "updated_at")
       VALUES ('3f1c2b4a-5d6e-4f70-8a91-b2c3d4e5f602', 'Aziz', 13, 'card', now(), now())`,
    );

    expect(await after.detailsStanding(11)).toEqual({ submitted: false, register: { beforeDetails: true, email: 'malika@example.org', role: 'Helper' } });
    expect(await after.detailsStanding(12)).toEqual({ submitted: false, register: { beforeDetails: false, email: null, role: null } });
    expect(await after.detailsStanding(13)).toEqual({ submitted: false, register: { beforeDetails: false, email: null, role: null } });
  }, 60_000);
});

describe('the register names of Telegram accounts', () => {
  it('leave out, when only confirmed ones count, a bare Telegram profile and an account tied by username alone', async () => {
    await store.insertRegisterPerson({ name: 'Malika', telegramId: 1, source: 'card', now: FIRST });
    await store.insertRegisterPerson({ name: 'Aziz', telegramId: 2, source: 'telegram', now: FIRST });
    await store.insertRegisterPerson({ name: 'Sardor', telegramId: 3, source: 'telegram', email: 'sardor@example.org', now: FIRST });
    const tied = await store.insertRegisterPerson({ name: 'Nilufar', telegramId: 4, source: 'card', now: FIRST });
    await prisma.registerPerson.update({ where: { id: tied!.id }, data: { telegramIdByUsername: true } });

    expect(await store.registerNamesByTelegramId([1, 2, 3, 4, 5], { confirmed: true })).toEqual(new Map([[1, 'Malika'], [3, 'Sardor']]));
    expect(await store.registerNamesByTelegramId([1, 2, 3, 4, 5])).toEqual(new Map([[1, 'Malika'], [2, 'Aziz'], [3, 'Sardor'], [4, 'Nilufar']]));
  });
});
