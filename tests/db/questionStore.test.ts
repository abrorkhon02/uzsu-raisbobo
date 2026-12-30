import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';
import { describeQuestionStore } from '../helpers/questionStoreSpec';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describeQuestionStore(() => Promise.resolve(store.questions));

const T0 = new Date('2026-12-28T10:00:00.000Z');
const DAY = { since: new Date('2026-12-27T23:00:00.000Z'), limit: 10 };
const MALIKA = 6_000_000_001;
const RUSTAM = 6_000_000_002;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const question = (n: number, askerId = 1) => ({ id: id(n), askerId, text: 'Does this hall plan work?', files: [], createdAt: new Date(T0.getTime() + n) });

/** Until this many calls wait on a lock. */
async function lockWaiters(count: number): Promise<void> {
  await vi.waitFor(async () => {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    expect(row?.n).toBe(count);
  });
}

/**
 * Starts both calls while `hold` keeps their writes from finishing, lets go once both wait on a lock, and returns what
 * they answered. Without it, two calls may simply run one after the other and prove nothing.
 */
async function atOnce<T>(hold: string, calls: () => Promise<T>[]): Promise<T[]> {
  let started: Promise<T[]> = Promise.resolve([]);
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(hold);
      started = Promise.all(calls());
      await lockWaiters(2);
    },
    { timeout: 15000 },
  );
  return started;
}

/** Writes wait, reads go on. */
const holdWrites = (table: 'questions' | 'question_people') => `LOCK TABLE "${table}" IN SHARE ROW EXCLUSIVE MODE`;

async function sent(n: number, userIds: number[]): Promise<void> {
  await store.questions.create(question(n), userIds, { since: DAY.since, limit: 100 });
  for (const userId of userIds) {
    await store.questions.claimSend(id(n), userId);
    await store.questions.markSent(id(n), userId, n * 100 + (userId % 10));
  }
}

describe('questions, two calls at once', () => {
  it('lets only one of two take the last question of the day', async () => {
    const made = await atOnce(holdWrites('questions'), () => [MALIKA, RUSTAM].map((userId, n) => store.questions.create(question(n + 1), [userId], { ...DAY, limit: 1 })));

    expect(made.map((result) => result.outcome).sort()).toEqual(['created', 'daily']);
  });

  it('lets only one of two askers take the last open place of a person', async () => {
    for (let n = 1; n <= 9; n += 1) await sent(n, [MALIKA]);

    const made = await atOnce(holdWrites('questions'), () => [10, 11].map((n) => store.questions.create(question(n, n), [MALIKA], DAY)));

    expect(made.map((result) => result.outcome).sort()).toEqual(['created', 'full']);
  });

  it('gives the mention of the day to one of two messages', async () => {
    await sent(1, [MALIKA]);

    const claims = await atOnce(holdWrites('question_people'), () => [1, 2].map(() => store.questions.claimMention(MALIKA, '2026-12-28')));

    expect(claims.sort((a, b) => a.length - b.length)).toEqual([[], [id(1)]]);
  });

  it('does not close as answered while somebody is being queued again', async () => {
    await sent(1, [MALIKA]);
    await store.questions.create(question(2), [MALIKA, RUSTAM], DAY);
    for (const userId of [MALIKA, RUSTAM]) await store.questions.claimSend(id(2), userId);
    await store.questions.markSent(id(2), MALIKA, 7);
    await store.questions.markNotReached(id(2), RUSTAM);
    await store.questions.saveAnswer(id(2), MALIKA, { text: 'Yes', files: [] }, T0);

    let again: Promise<boolean> | undefined;
    let closed: Promise<boolean> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(holdWrites('questions'));
        // The retry goes first and holds the question; the close starts while it is not yet committed.
        again = store.questions.retrySend(id(2), 1, RUSTAM, T0);
        await lockWaiters(1);
        closed = store.questions.close(id(2), { why: 'answered' }, T0);
        await lockWaiters(2);
      },
      { timeout: 15000 },
    );

    expect([await again, await closed]).toEqual([true, false]);
    expect(await store.questions.read(id(2), 1)).toMatchObject({ closedAt: null, people: [{ state: 'sent' }, { state: 'waiting' }] });
  });

  it('does not end by time a young question whose person is queued again while the due ones are read', async () => {
    await store.questions.create(question(1), [MALIKA, RUSTAM], DAY);
    for (const userId of [MALIKA, RUSTAM]) await store.questions.claimSend(id(1), userId);
    await store.questions.markSent(id(1), MALIKA, 7);
    await store.questions.markNotReached(id(1), RUSTAM);
    await store.questions.saveAnswer(id(1), MALIKA, { text: 'Yes', files: [] }, T0);
    // The questions are read first and their people by a second query; "Send again" lands between the two.
    const between = prisma.$extends({
      query: {
        question: {
          async findMany({ args, query }) {
            const rows = await query(args);
            await store.questions.retrySend(id(1), 1, RUSTAM, T0);
            const people = await prisma.questionPerson.findMany({ where: { questionId: id(1) } });
            return rows.map((row) => ({ ...row, people }));
          },
        },
      },
    }) as unknown as typeof prisma;

    const due = await new PrismaStore(between).questions.listDue(DAY.since);

    expect(due).toEqual([{ questionId: id(1), why: 'answered' }]);
    expect(await store.questions.close(id(1), { why: due[0]!.why }, T0)).toBe(false);
    expect(await store.questions.read(id(1), 1)).toMatchObject({ closedAt: null, people: [{ state: 'sent' }, { state: 'waiting' }] });
  });

  it('tells one of the last two answers that everybody has answered', async () => {
    await sent(1, [MALIKA, RUSTAM]);
    // Holds each answer at its commit, after it has counted who still owes one.
    await prisma.$executeRawUnsafe(`CREATE FUNCTION "hold_answer"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(7); RETURN NULL; END $$`);
    await prisma.$executeRawUnsafe(
      `CREATE CONSTRAINT TRIGGER "hold_answer" AFTER UPDATE ON "question_people" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "hold_answer"()`,
    );
    try {
      const saved = await atOnce('SELECT pg_advisory_xact_lock(7)', () => [MALIKA, RUSTAM].map((userId) => store.questions.saveAnswer(id(1), userId, { text: 'Yes', files: [] }, T0)));

      expect(saved).toContainEqual({ outcome: 'saved', complete: false, again: false });
      expect(saved).toContainEqual({ outcome: 'saved', complete: true, again: false });
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER "hold_answer" ON "question_people"');
      await prisma.$executeRawUnsafe('DROP FUNCTION "hold_answer"()');
    }
  });
});
