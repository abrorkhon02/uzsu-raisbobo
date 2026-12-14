import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaApplicationReader } from '../../src/applications/reader';
import { testPrisma } from '../helpers/harness';

// A stand-in for the Verify table, with the column types Prisma generates for
// it (timestamp(3) without time zone), created in the local throwaway
// database. Proves the keyset query on the real column types.

const prisma = testPrisma();
const reader = new PrismaApplicationReader(prisma);

beforeAll(async () => {
  await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "ApplicationSubmission"');
  await prisma.$executeRawUnsafe(`CREATE TABLE "ApplicationSubmission" (
    id text PRIMARY KEY, reference text NOT NULL, branch text NOT NULL, team text NOT NULL, position text NOT NULL,
    city text NOT NULL, "fullName" text NOT NULL, email text NOT NULL, "whyJoin" text NOT NULL,
    "hoursPerWeek" text NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT now())`);
  const insert = (id: string, ref: string, at: string) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO "ApplicationSubmission" (id, reference, branch, team, position, city, "fullName", email, "whyJoin", "hoursPerWeek", "createdAt")
       VALUES ($1, $2, 'germany', 'it', 'IT Executive', 'Berlin', 'Applicant ' || $2, 'secret@example.org', 'secret', '3–5 hours', $3::timestamp)`,
      id,
      ref,
      at,
    );
  await insert('b', 'APP-2', '2026-12-07 09:01:00.123');
  await insert('a', 'APP-1', '2026-12-07 09:01:00.123');
  await insert('c', 'APP-3', '2026-12-07 09:02:00.000');
});

afterAll(async () => {
  await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "ApplicationSubmission"');
  await prisma.$disconnect();
});

describe('PrismaApplicationReader on the real column types', () => {
  it('reads the newest application and the lookback before it', async () => {
    expect((await reader.newestWindow(59_877, 50)).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect((await reader.newestWindow(59_876, 50)).map((r) => r.id)).toEqual(['c']);
    expect((await reader.newestWindow(600_000, 2)).map((r) => r.id)).toEqual(['a', 'b']);
    const [first] = await reader.newestWindow(600_000, 50);
    expect(Object.keys(first!).sort()).toEqual(['branch', 'city', 'createdAt', 'fullName', 'hoursPerWeek', 'id', 'position', 'reference', 'team']);
  });

  it('pages after a position by (createdAt, id), breaking time ties by id', async () => {
    const after = await reader.after({ createdAt: new Date('2026-12-07T09:01:00.123Z'), id: 'a' }, 50);
    expect(after.map((r) => r.id)).toEqual(['b', 'c']);
    const limited = await reader.after({ createdAt: new Date('2026-12-07T09:00:00.000Z'), id: '' }, 2);
    expect(limited.map((r) => r.id)).toEqual(['a', 'b']);
    expect(await reader.after({ createdAt: new Date('2026-12-07T09:02:00.000Z'), id: 'c' }, 50)).toEqual([]);
  });

  it('reads applications by id with only the selected columns, leaving out unknown ids', async () => {
    const found = await reader.byIds(['c', 'a', 'missing']);
    expect(found.map((r) => r.id).sort()).toEqual(['a', 'c']);
    expect(Object.keys(found[0]!).sort()).toEqual(['branch', 'city', 'createdAt', 'fullName', 'hoursPerWeek', 'id', 'position', 'reference', 'team']);
    expect(await reader.byIds([])).toEqual([]);
  });

  it('returns nothing on an empty table', async () => {
    await prisma.$executeRawUnsafe('DELETE FROM "ApplicationSubmission"');
    expect(await reader.newestWindow(600_000, 50)).toEqual([]);
  });
});
