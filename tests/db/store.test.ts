import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaRoutineStore } from '../../src/skills/prismaRoutineStore';
import { PrismaStore } from '../../src/store/prismaStore';
import type { ActionLogEntry, NewPendingAction } from '../../src/store/types';
import { testPrisma, truncateAll } from '../helpers/harness';

const prisma = testPrisma();
const store = new PrismaStore(prisma);
const T0 = new Date('2026-11-08T12:00:00.000Z');
const MINUTE = 60 * 1000;
/** A Telegram user id above 32 bits, as Telegram issues them. */
const BIG_USER = 5_123_456_789;
const GROUP = -1001000000777;

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

function action(over: Partial<NewPendingAction> = {}): NewPendingAction {
  return {
    id: randomUUID(),
    telegramUserId: BIG_USER,
    chatId: GROUP,
    kind: 'add_comment',
    payload: { kind: 'add_comment', askerName: 'Amina', issueId: 'i1', identifier: 'OPS-12', title: 'T', body: 'RaisBobo, for Amina:\n\nhi' },
    createdAt: T0,
    expiresAt: new Date(T0.getTime() + 10 * MINUTE),
    ...over,
  };
}

describe('PrismaStore application alert error codes', () => {
  it('never stores the reserved baseline code from a retry or a settle', async () => {
    const e = { lastCreatedAt: new Date('2026-12-07T09:01:02.345Z'), lastId: 'e' };
    await store.beginApplicationAlerts(e, [], T0);
    await store.recordApplicationScan([{ applicationId: 'a', recipient: 1 }, { applicationId: 'b', recipient: 1 }], null, T0);
    const [a, b] = await store.claimApplicationDeliveries(T0, 10, MINUTE);
    await store.retryApplicationDelivery(a!.id, a!.leaseToken, T0, 'baseline', T0);
    await store.settleApplicationDelivery(b!.id, b!.leaseToken, 'failed_permanent', 'baseline', T0);
    const all = await prisma.applicationAlertDelivery.findMany({ orderBy: { id: 'asc' } });
    expect(all.map((r) => r.lastErrorCode)).toEqual(['send_error', 'send_error']);
  });
});

describe('PrismaStore pending actions', () => {
  it('round-trips a pending action with large ids and its JSON payload', async () => {
    const a = action();
    await store.createPending(a);
    await store.setCardMessage(a.id, 5001);

    expect(await store.getPending(a.id)).toEqual({ ...a, cardMessageId: 5001, state: 'pending', resolvedAt: null, claimedAt: null });
    expect(await store.getPending(randomUUID())).toBeNull();
  });

  it('lets exactly one of many simultaneous claims win', async () => {
    const a = action();
    await store.createPending(a);

    const results = await Promise.all(Array.from({ length: 8 }, () => store.claimPending(a.id, T0)));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await store.getPending(a.id))?.state).toBe('running');
  });

  it('keeps the payload of the claim that won, and of no other', async () => {
    const a = action();
    await store.createPending(a);
    const chosen = [1, 2, 3, 4].map((step) => ({ leftOut: [step] }));

    const results = await Promise.all(chosen.map((payload) => store.claimPending(a.id, T0, payload)));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'running', payload: chosen[results.indexOf(true)] });
    expect(await store.claimPending(a.id, T0, { leftOut: [9] })).toBe(false);
    expect((await store.getPending(a.id))?.payload).toEqual(chosen[results.indexOf(true)]);
  });

  it('keeps the stored payload when a claim brings none', async () => {
    const a = action();
    await store.createPending(a);

    await store.claimPending(a.id, T0);

    expect((await store.getPending(a.id))?.payload).toEqual(a.payload);
  });

  it('lets exactly one of two processes claim, each with its own connection', async () => {
    const a = action();
    await store.createPending(a);
    const { PrismaClient } = await import('@prisma/client');
    const other = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL!, log: [] });
    try {
      const results = await Promise.all([store.claimPending(a.id, T0), new PrismaStore(other).claimPending(a.id, T0)]);
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await other.$disconnect();
    }
  });

  it('does not claim or cancel an expired action, and expires it once', async () => {
    const a = action();
    await store.createPending(a);
    const late = a.expiresAt;

    expect(await store.claimPending(a.id, late)).toBe(false);
    expect(await store.cancelPending(a.id, late)).toBe(false);
    expect((await store.duePendingExpiries(late)).map((r) => r.id)).toEqual([a.id]);
    expect(await store.expirePending(a.id, late)).toBe(true);
    expect(await store.expirePending(a.id, late)).toBe(false);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'expired', resolvedAt: late, payload: {} });
    expect(await store.duePendingExpiries(late)).toEqual([]);
  });

  it('does not expire an action that is still in time', async () => {
    const a = action();
    await store.createPending(a);

    expect(await store.expirePending(a.id, new Date(a.expiresAt.getTime() - 1))).toBe(false);
    expect(await store.duePendingExpiries(new Date(a.expiresAt.getTime() - 1))).toEqual([]);
  });

  it('finishes only a running action; the payload is cleared in its own step', async () => {
    const a = action();
    await store.createPending(a);
    await store.finishPending(a.id, 'done', T0);
    expect((await store.getPending(a.id))?.state).toBe('pending');

    await store.claimPending(a.id, T0);
    await store.finishPending(a.id, 'failed', T0);

    expect(await store.getPending(a.id)).toMatchObject({ state: 'failed', resolvedAt: T0, payload: a.payload });
    expect(await store.claimPending(a.id, T0)).toBe(false);

    await store.clearPayload(a.id);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'failed', payload: {} });
  });

  it('finishes a running action with its results in place of the payload, and leaves a waiting one alone', async () => {
    const a = action();
    const kept = { end: 'done', results: [{ what: 'Comment in Linear', title: 'T', identifier: 'OPS-12', url: 'https://linear.app/example/issue/OPS-12', state: 'done' as const }] };
    await store.createPending(a);
    expect(await store.finishWithResult(a.id, 'done', T0, kept)).toBe(false);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'pending', payload: a.payload });

    await store.claimPending(a.id, T0);
    expect(await store.finishWithResult(a.id, 'done', T0, kept)).toBe(true);

    const row = await store.getPending(a.id);
    expect(row).toMatchObject({ state: 'done', resolvedAt: T0 });
    expect(row!.payload).toEqual({
      end: 'done',
      results: [{ what: 'Comment in Linear', title: 'T', identifier: 'OPS-12', url: 'https://linear.app/example/issue/OPS-12', state: 'done' }],
    });
  });

  it('stamps the claim time and lists running actions claimed at or before a cutoff', async () => {
    const early = action();
    const late = action();
    const waiting = action();
    for (const a of [early, late, waiting]) await store.createPending(a);
    await store.claimPending(early.id, T0);
    await store.claimPending(late.id, new Date(T0.getTime() + MINUTE));

    expect(await store.getPending(early.id)).toMatchObject({ state: 'running', claimedAt: T0 });
    expect((await store.runningClaimedBefore(T0)).map((r) => r.id)).toEqual([early.id]);
    expect((await store.runningClaimedBefore(new Date(T0.getTime() + MINUTE))).map((r) => r.id).sort()).toEqual([early.id, late.id].sort());
    expect(await store.runningClaimedBefore(new Date(T0.getTime() - 1))).toEqual([]);
  });

  it('lists a running action with no claim time, as rows from before the claim time was stored', async () => {
    const a = action();
    await store.createPending(a);
    await prisma.pendingAction.update({ where: { id: a.id }, data: { state: 'running' } });

    expect(await store.getPending(a.id)).toMatchObject({ state: 'running', claimedAt: null });
    expect((await store.runningClaimedBefore(new Date(0))).map((r) => r.id)).toEqual([a.id]);
    expect(await store.interruptPending(a.id, T0)).toBe(true);
    expect(await store.runningClaimedBefore(T0)).toEqual([]);
  });

  it('interrupts only a running action, once, clearing the payload', async () => {
    const a = action();
    await store.createPending(a);
    expect(await store.interruptPending(a.id, T0)).toBe(false);
    expect((await store.getPending(a.id))?.state).toBe('pending');

    await store.claimPending(a.id, T0);
    const later = new Date(T0.getTime() + 5 * MINUTE);
    expect(await store.interruptPending(a.id, later)).toBe(true);
    expect(await store.interruptPending(a.id, later)).toBe(false);

    expect(await store.getPending(a.id)).toMatchObject({ state: 'interrupted', resolvedAt: later, payload: {} });
    expect(await store.runningClaimedBefore(later)).toEqual([]);
    await store.finishPending(a.id, 'done', later);
    expect((await store.getPending(a.id))?.state).toBe('interrupted');
  });

  it('writes an interrupted outcome to the action log', async () => {
    await store.logAction({ at: T0, telegramUserId: BIG_USER, kind: 'add_comment', linearIdentifier: 'OPS-12', outcome: 'interrupted' });

    expect((await prisma.actionLog.findMany()).map((r) => r.outcome)).toEqual(['interrupted']);
  });

  it('cancels once, clearing the payload', async () => {
    const a = action();
    await store.createPending(a);

    expect(await store.cancelPending(a.id, T0)).toBe(true);
    expect(await store.cancelPending(a.id, T0)).toBe(false);
    expect(await store.claimPending(a.id, T0)).toBe(false);
    expect(await store.getPending(a.id)).toMatchObject({ state: 'cancelled', payload: {} });
  });

  it('keeps how a cancelled action ended and the one that took its place', async () => {
    const a = action();
    await store.createPending(a);

    await store.cancelPending(a.id, T0, { end: 'replaced', by: '99999999-9999-4999-8999-000000000001' });

    expect((await store.getPending(a.id))?.payload).toEqual({ end: 'replaced', by: '99999999-9999-4999-8999-000000000001' });
  });

  it('purges resolved actions after the retention and any action past the maximum age', async () => {
    const resolvedOld = action();
    const resolvedNew = action();
    const stuck = action({ createdAt: new Date(T0.getTime() - 49 * 60 * MINUTE) });
    const open = action();
    for (const a of [resolvedOld, resolvedNew, stuck, open]) await store.createPending(a);
    await store.cancelPending(resolvedOld.id, new Date(T0.getTime() - 25 * 60 * MINUTE + 10 * MINUTE));
    await store.cancelPending(resolvedNew.id, T0);
    await store.claimPending(stuck.id, new Date(T0.getTime() - 49 * 60 * MINUTE));

    const count = await store.purgePending(new Date(T0.getTime() - 24 * 60 * MINUTE), new Date(T0.getTime() - 48 * 60 * MINUTE));

    expect(count).toBe(2);
    expect(await store.getPending(resolvedOld.id)).toBeNull();
    expect(await store.getPending(stuck.id)).toBeNull();
    expect(await store.getPending(resolvedNew.id)).not.toBeNull();
    expect(await store.getPending(open.id)).not.toBeNull();
  });

  it('lists each open card with the chats its own row is bound to', async () => {
    const [CREW, HARBOUR, BOARD] = [-1001000000801, -1001000000802, -1001000000803];
    const cards = [
      { messageId: 11, from: { sourceChatIds: [CREW, HARBOUR] }, origins: { rank: 'member', sourceChatIds: [CREW, HARBOUR] } },
      { messageId: 13, from: { originChatId: BOARD }, origins: { rank: 'member', originChatId: BOARD } },
      { messageId: 15, from: {}, origins: { rank: 'member' } },
    ];
    const row = { chatId: BIG_USER, conversationId: null, threadId: null, chatTitle: null, date: T0 };
    for (const { messageId, from } of cards) {
      await store.recordChatMessage({ ...row, messageId: messageId - 1, senderName: 'Amina', senderId: BIG_USER, text: 'Move it' });
      await store.recordChatMessage({ ...row, messageId, senderName: 'RaisBobo', senderId: null, text: 'Card', answer: { replyTo: messageId - 1, askerId: BIG_USER, tier: 'member', rank: 'member', card: true, ...from } });
      const waiting = action({ chatId: BIG_USER });
      await store.createPending(waiting);
      await store.setCardMessage(waiting.id, messageId);
    }

    const listed = await store.openCards(BIG_USER, null, new Date(T0.getTime() - MINUTE), { includeExecRows: false, includeOfficerRows: false });

    expect(listed.map(({ cardMessageId, origins }) => ({ messageId: cardMessageId, origins }))).toEqual(cards.map(({ messageId, origins }) => ({ messageId, origins })));
  });

  it('deletes an action whose card could not be posted', async () => {
    const a = action();
    await store.createPending(a);
    await store.deletePending(a.id);
    await store.deletePending(a.id);

    expect(await store.getPending(a.id)).toBeNull();
  });
});

describe('PrismaStore skills', () => {
  it('keeps 20 of a person when several are saved at once', async () => {
    const save = (name: string, userId = BIG_USER) => store.skills.create(userId, { name, text: 'Say hello' }, T0);
    for (let index = 0; index < 15; index += 1) await save(`skill-${index}`);
    await save('monday', 77);

    // The table takes no row until all ten saves wait, so every one that reads before it holds the person's lock sees 15.
    let saving: ReturnType<typeof save>[] = [];
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE "skills" IN SHARE MODE`;
        saving = Array.from({ length: 10 }, (_, index) => save(`more-${index}`));
        const waiting = () => prisma.$queryRaw`SELECT 1 FROM pg_stat_activity WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`;
        await vi.waitFor(async () => expect(await waiting()).toHaveLength(10), 5_000);
      },
      { timeout: 15_000 },
    );
    const saved = await Promise.all(saving);

    expect(saved.filter((skill) => skill === 'full')).toHaveLength(5);
    expect(await store.skills.list(BIG_USER)).toHaveLength(20);
  });
});

describe('PrismaStore routines', () => {
  const ofSkill = (skillId: string) => ({ skillId, days: [1], minuteOfDay: 540, dueAt: T0, on: true, quiet: false });
  const saidSkill = async (name: string): Promise<string> => {
    const skill = await store.skills.create(BIG_USER, { name, text: 'Say hello' }, T0);
    if (typeof skill === 'string') throw new Error(skill);
    return skill.id;
  };
  const waiting = () => prisma.$queryRaw<unknown[]>`SELECT 1 FROM pg_stat_activity WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`;

  const written = (title: string) => ({ title, text: 'Say hello', days: [1], minuteOfDay: 540, dueAt: T0, on: true, quiet: false });

  it('keeps 5 on of a person when four more are set at once, by a skill or in their own words', async () => {
    for (const title of ['one', 'two', 'three', 'four']) await store.routines.create(BIG_USER, written(title), 'refuse', T0);
    const skills = [await saidSkill('monday'), await saidSkill('tuesday')];

    // The table takes no row until all four wait, so every one that reads before it holds the person's lock sees only four on.
    let setting: Promise<string>[] = [];
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE "routines" IN SHARE MODE`;
        setting = skills.flatMap((id) => [ofSkill(id), written('In own words')]).map(async (routine) => {
          const made = await store.routines.create(BIG_USER, routine, 'refuse', T0);
          return typeof made === 'string' ? made : 'set';
        });
        await vi.waitFor(async () => expect(await waiting()).toHaveLength(4), 5_000);
      },
      { timeout: 15_000 },
    );

    expect((await Promise.all(setting)).toSorted()).toEqual(['full', 'full', 'full', 'set']);
    expect(await store.routines.list(BIG_USER)).toHaveLength(5);
  });

  it('a change that switches a routine on changes nothing with five others on, and does both once one is off', async () => {
    const made = await store.routines.create(BIG_USER, { ...written('Hello'), on: false }, 'refuse', T0);
    if (typeof made === 'string') throw new Error(made);
    const others = [];
    for (const title of ['one', 'two', 'three', 'four', 'five']) others.push(await store.routines.create(BIG_USER, written(title), 'refuse', T0));
    const change = { days: [2], minuteOfDay: 600, dueAt: new Date(T0.getTime() + MINUTE), quiet: true, on: true as const };
    const now = async () => (await store.routines.list(BIG_USER)).find(({ id }) => id === made.id);

    expect(await store.routines.change(BIG_USER, made.id, change, T0)).toBe('full');
    expect(await now()).toEqual(made);

    const [first] = others;
    if (first === undefined || typeof first === 'string') throw new Error('not made');
    await store.routines.switch(BIG_USER, first.id, null, T0);
    expect(await store.routines.change(BIG_USER, made.id, change, T0)).toMatchObject({ enabled: true, days: [2], minuteOfDay: 600, quiet: true });
    // One that is on already takes nobody's place.
    expect(await store.routines.change(BIG_USER, made.id, { ...change, days: [3] }, T0)).toMatchObject({ enabled: true, days: [3] });
  });

  it('keeps 20 of a person, the ones that are off included', async () => {
    for (let index = 0; index < 20; index += 1) {
      expect(await store.routines.create(BIG_USER, { ...written(`Hello ${index}`), on: false }, 'refuse', T0)).toMatchObject({ title: `Hello ${index}`, enabled: false });
    }

    expect(await store.routines.create(BIG_USER, { ...written('One more'), on: false }, 'refuse', T0)).toBe('kept_full');
    expect(await store.routines.create(BIG_USER, ofSkill(await saidSkill('monday')), 'refuse', T0)).toBe('kept_full');

    expect(await store.routines.list(BIG_USER)).toHaveLength(20);
  });

  it('a routine is gone for another person, and its own person changes and deletes it', async () => {
    const other = BIG_USER + 1;
    const made = await store.routines.create(BIG_USER, written('Hello'), 'refuse', T0);
    if (typeof made === 'string') throw new Error(made);
    const { id } = made;
    const change = { days: [2, 4], minuteOfDay: 600, dueAt: new Date(T0.getTime() + MINUTE), quiet: true, words: { title: 'Bye', text: 'Say bye' } };

    expect([await store.routines.switch(other, id, null, T0), await store.routines.change(other, id, change, T0), await store.routines.delete(other, id)]).toEqual(['gone', 'gone', null]);
    expect(await store.routines.list(other)).toEqual([]);
    expect(await store.routines.list(BIG_USER)).toEqual([made]);

    const changed = { id, userId: BIG_USER, title: 'Bye', text: 'Say bye', skill: null, days: [2, 4], minuteOfDay: 600, dueAt: new Date('2026-11-08T12:01:00.000Z'), enabled: true, quiet: true, paused: false, failures: 0, claimedAt: null, attempts: 0 };
    expect(await store.routines.change(BIG_USER, id, change, T0)).toEqual(changed);
    // An undo gives the id along: nobody takes a routine over by it, and its own person brings it back once.
    const again = { id, title: 'Bye', text: 'Say bye', days: [2, 4], minuteOfDay: 600, dueAt: change.dueAt, on: true, quiet: true };
    expect(await store.routines.create(other, { ...again, text: 'Mine now' }, 'off', T0)).toBe('gone');
    expect(await store.routines.delete(BIG_USER, id)).toEqual(changed);
    expect(await store.routines.list(BIG_USER)).toEqual([]);
    expect([await store.routines.create(BIG_USER, again, 'off', T0), await store.routines.create(BIG_USER, again, 'off', T0)]).toEqual([changed, changed]);
    expect([await store.routines.list(BIG_USER), await store.routines.list(other)]).toEqual([[changed], []]);
  });

  it('the migration copies the schedule of a skill with its days, time and state', async () => {
    const skill = await store.skills.create(BIG_USER, { name: 'monday', text: 'Say hello' }, T0);
    if (typeof skill === 'string') throw new Error(skill);
    const statements = readFileSync(join(__dirname, '../../prisma/migrations/20261224190000_routines/migration.sql'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n')
      .split(';')
      .filter((statement) => statement.trim() !== '');
    let copied: unknown;
    const undone = new Error('undone');

    // On the tables as they were before it, all of it taken back at the end.
    await prisma
      .$transaction(async (tx) => {
        await tx.$executeRaw`DROP TABLE "routines"`;
        await tx.$executeRaw`ALTER TABLE "memory_settings" DROP COLUMN "brief_days", DROP COLUMN "brief_minute", DROP COLUMN "brief_set_at"`;
        await tx.$executeRaw`
          INSERT INTO "skill_schedules" ("skill_id", "user_id", "days", "minute_of_day", "due_at", "enabled", "failures", "paused", "created_at", "updated_at")
          VALUES (${skill.id}::uuid, ${BigInt(BIG_USER)}, '{1,5}', 545, ${T0}, false, 3, 'failed', ${T0}, ${T0})`;
        for (const statement of statements) await tx.$executeRawUnsafe(statement);
        copied = await new PrismaRoutineStore(tx as PrismaClient).list(BIG_USER);
        throw undone;
      })
      .catch((error: unknown) => {
        if (error !== undone) throw error;
      });

    expect(copied).toEqual([
      { id: skill.id, userId: BIG_USER, title: null, text: null, skill: { id: skill.id, name: 'monday' }, days: [1, 5], minuteOfDay: 545, dueAt: new Date('2026-11-08T12:00:00.000Z'), enabled: false, quiet: false, paused: true, failures: 3, claimedAt: null, attempts: 0 },
    ]);
  });

  it('keeps the days and time of the brief beside its switch', async () => {
    await prisma.memorySetting.create({ data: { userId: BigInt(BIG_USER), enabled: false } });
    expect(await store.routines.brief(BIG_USER)).toEqual({ on: true, plan: null });

    await store.routines.setBriefOn(BIG_USER, false);
    await store.routines.setBriefPlan(BIG_USER, { days: [1, 3], minuteOfDay: 450 }, T0);

    expect(await store.routines.brief(BIG_USER)).toEqual({ on: false, plan: { days: [1, 3], minuteOfDay: 450, setAt: new Date('2026-11-08T12:00:00.000Z') } });
    expect((await prisma.memorySetting.findMany()).map(({ enabled }) => enabled)).toEqual([false]);
  });

  it('switches on no more private reminders than the limit when several are pressed at once', async () => {
    const at = new Date(T0.getTime() + 86_400_000);
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const { id } = await store.createChatReminder({ chatId: BIG_USER, threadId: null, createdBy: BIG_USER, createdByTier: 'exec', text: `Call ${index}`, dueAt: at, repeat: 'none', createdAt: T0 });
      await store.switchPrivateReminder(BIG_USER, id, null, 2);
      ids.push(id);
    }

    // The table takes no row until all four wait, so every one that counts before it holds the person's lock sees none on.
    let pressed: ReturnType<typeof store.switchPrivateReminder>[] = [];
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE "chat_reminders" IN SHARE MODE`;
        pressed = ids.map((id) => store.switchPrivateReminder(BIG_USER, id, at, 2));
        await vi.waitFor(async () => expect(await waiting()).toHaveLength(4), 5_000);
      },
      { timeout: 15_000 },
    );

    expect((await Promise.all(pressed)).toSorted()).toEqual(['full', 'full', 'ok', 'ok']);
  });

  it('deletes a private reminder of its own person alone, one that is switched off too', async () => {
    const add = async (text: string): Promise<string> => (await store.createChatReminder({ chatId: BIG_USER, threadId: null, createdBy: BIG_USER, createdByTier: 'exec', text, dueAt: T0, repeat: 'none', createdAt: T0 })).id;
    const [on, off] = [await add('Call the hall'), await add('Call the printer')];
    await store.switchPrivateReminder(BIG_USER, off, null, 2);

    expect([await store.cancelPrivateReminder(BIG_USER + 1, on), await store.cancelPrivateReminder(BIG_USER + 1, off)]).toEqual([false, false]);
    expect(await store.privateReminders(BIG_USER)).toHaveLength(2);

    expect([await store.cancelPrivateReminder(BIG_USER, on), await store.cancelPrivateReminder(BIG_USER, off), await store.cancelPrivateReminder(BIG_USER, off)]).toEqual([true, true, false]);
    expect(await store.privateReminders(BIG_USER)).toEqual([]);
  });

  it('gives a due routine to one of two ticks that claim at once, and again when 10 minutes have passed', async () => {
    await store.routines.create(BIG_USER, ofSkill(await saidSkill('monday')), 'refuse', T0);

    // The first tick's claim is not committed yet while the second one looks for what is due.
    let second: ReturnType<typeof store.routines.claimDue> | undefined;
    const first = await prisma.$transaction(
      async (tx) => {
        const claimed = await new PrismaRoutineStore(tx as PrismaClient).claimDue(T0, 3);
        let settled = false;
        second = store.routines.claimDue(T0, 3).finally(() => (settled = true));
        await vi.waitFor(async () => expect(settled || (await waiting()).length === 1).toBe(true), 5_000);
        return claimed;
      },
      { timeout: 15_000 },
    );

    expect(first.map(({ skill }) => skill?.name)).toEqual(['monday']);
    expect(await second).toEqual([]);
    expect(await store.routines.claimDue(new Date('2026-11-08T12:10:00.000Z'), 3)).toEqual([]);
    expect(await store.routines.claimDue(new Date('2026-11-08T12:10:00.001Z'), 3)).toMatchObject([{ skill: { name: 'monday' }, attempts: 2 }]);
  });

  describe('with a run under way', () => {
    const NEXT = new Date('2026-11-16T08:00:00.000Z');
    const times = { days: [1], minuteOfDay: 540, dueAt: NEXT };
    /** The id of a routine due at T0 whose run took it then. */
    const claimed = async (): Promise<string> => {
      const made = await store.routines.create(BIG_USER, written('Hello'), 'refuse', T0);
      if (typeof made === 'string') throw new Error(made);
      expect(await store.routines.claimDue(T0, 1)).toMatchObject([{ id: made.id, claimedAt: T0, attempts: 1 }]);
      return made.id;
    };
    const kept = async () => (await store.routines.list(BIG_USER)).map(({ dueAt, claimedAt, enabled, text }) => ({ dueAt, claimedAt, enabled, text }));

    it('the run that holds the claim moves the date on and settles once', async () => {
      const id = await claimed();

      expect(await store.routines.advance(id, T0, NEXT)).toBe(true);
      expect(await kept()).toEqual([{ dueAt: NEXT, claimedAt: T0, enabled: true, text: 'Say hello' }]);
      expect(await store.routines.settle(id, T0, { dueAt: NEXT, failures: 0 })).toBe(true);
      expect(await store.routines.settle(id, T0, { dueAt: T0, failures: 1 })).toBe(false);

      expect(await kept()).toEqual([{ dueAt: NEXT, claimedAt: null, enabled: true, text: 'Say hello' }]);
    });

    it('a change that says what is there already leaves the claim and the date', async () => {
      const id = await claimed();

      expect(await store.routines.change(BIG_USER, id, { ...times, quiet: false, words: { title: 'Hello', text: 'Say hello' }, on: true }, T0)).toMatchObject({ id, dueAt: T0, claimedAt: T0, attempts: 1 });

      expect(await kept()).toEqual([{ dueAt: T0, claimedAt: T0, enabled: true, text: 'Say hello' }]);
      expect(await store.routines.advance(id, T0, NEXT)).toBe(true);
    });

    it.each([
      ['a newer claim', (id: string) => store.routines.claimDue(new Date(T0.getTime() + 11 * MINUTE), 1).then(([again]) => expect(again?.id).toBe(id)), { dueAt: T0, claimedAt: new Date('2026-11-08T12:11:00.000Z'), enabled: true, text: 'Say hello' }],
      ['a switch-off', (id: string) => store.routines.switch(BIG_USER, id, null, T0), { dueAt: T0, claimedAt: null, enabled: false, text: 'Say hello' }],
      ['new words', (id: string) => store.routines.change(BIG_USER, id, { ...times, words: { title: 'Bye', text: 'Say bye' } }, T0), { dueAt: T0, claimedAt: null, enabled: true, text: 'Say bye' }],
      ['another time', (id: string) => store.routines.change(BIG_USER, id, { ...times, minuteOfDay: 600 }, T0), { dueAt: NEXT, claimedAt: null, enabled: true, text: 'Say hello' }],
    ])('%s ends its claim, and neither its date nor its outcome is written', async (_what, end, left) => {
      const id = await claimed();
      await end(id);

      const wrong = new Date('2026-12-01T08:00:00.000Z');
      expect([await store.routines.advance(id, T0, wrong), await store.routines.settle(id, T0, { dueAt: wrong, failures: 3, off: 'failed' })]).toEqual([false, false]);

      expect(await kept()).toEqual([left]);
    });

    it('new words that arrive while the run moves the date on do not bring the old date back', async () => {
      const id = await claimed();

      let changing: ReturnType<typeof store.routines.change> | undefined;
      await prisma.$transaction(
        async (tx) => {
          expect(await new PrismaRoutineStore(tx as PrismaClient).advance(id, T0, NEXT)).toBe(true);
          changing = store.routines.change(BIG_USER, id, { ...times, dueAt: new Date('2026-12-01T08:00:00.000Z'), words: { title: 'Bye', text: 'Say bye' } }, T0);
          await vi.waitFor(async () => expect(await waiting()).toHaveLength(1), 5_000);
        },
        { timeout: 15_000 },
      );

      expect(await changing).toMatchObject({ text: 'Say bye', dueAt: NEXT });
      expect(await kept()).toEqual([{ dueAt: NEXT, claimedAt: null, enabled: true, text: 'Say bye' }]);
    });
  });
});

describe('PrismaStore job runs, mail cursors and knowledge pages', () => {
  it('claims a job once; a running or finished claim blocks every later claim', async () => {
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(true);
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(false);
    await store.finishJobRun('brief:2026-11-08', new Date(T0.getTime() + MINUTE));
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(false);
  });

  it('retries only a failed run, once, and never an absent, running or finished one', async () => {
    expect(await store.retryJobRun('brief:absent', T0)).toBe(false);

    await store.claimJobRun('brief:running', T0);
    expect(await store.retryJobRun('brief:running', T0)).toBe(false);

    await store.claimJobRun('brief:finished', T0);
    await store.finishJobRun('brief:finished', T0);
    expect(await store.retryJobRun('brief:finished', T0)).toBe(false);

    await store.claimJobRun('brief:failed', T0);
    await store.failJobRun('brief:failed');
    expect(await store.retryJobRun('brief:failed', new Date(T0.getTime() + MINUTE))).toBe(true);
    expect(await store.retryJobRun('brief:failed', T0)).toBe(false);
  });

  it('reads the status of a job run row, and null for an absent key', async () => {
    expect(await store.jobRunStatus('brief:2026-11-08')).toBeNull();

    await store.claimJobRun('brief:2026-11-08', T0);
    expect(await store.jobRunStatus('brief:2026-11-08')).toBe('running');
    await store.failJobRun('brief:2026-11-08');
    expect(await store.jobRunStatus('brief:2026-11-08')).toBe('failed');
    await store.retryJobRun('brief:2026-11-08', T0);
    await store.finishJobRun('brief:2026-11-08', T0);
    expect(await store.jobRunStatus('brief:2026-11-08')).toBe('finished');
    expect(await store.jobRunStatus('brief:2026-11-08:7001')).toBeNull();
  });

  it('lets exactly one of many simultaneous retries of a failed run win', async () => {
    await store.claimJobRun('mail:2026-11-08@07:IT', T0);
    await store.failJobRun('mail:2026-11-08@07:IT');

    const results = await Promise.all(Array.from({ length: 8 }, () => store.retryJobRun('mail:2026-11-08@07:IT', T0)));

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('deletes only the running rows at startup and keeps failed and finished ones', async () => {
    await store.claimJobRun('brief:2026-11-08', T0);
    await store.claimJobRun('mail:2026-11-08@07:IT', T0);
    await store.failJobRun('mail:2026-11-08@07:IT');
    await store.claimJobRun('knowledge:2026-11-08', T0);
    await store.finishJobRun('knowledge:2026-11-08', T0);

    expect(await store.releaseInterruptedJobRuns()).toBe(1);
    expect(await store.claimJobRun('brief:2026-11-08', T0)).toBe(true);
    expect(await store.retryJobRun('mail:2026-11-08@07:IT', T0)).toBe(true);
    expect(await store.claimJobRun('knowledge:2026-11-08', T0)).toBe(false);
  });

  it('keeps the running rows of patch notes and group posts at startup and deletes other running rows', async () => {
    await store.claimJobRun('patch-note:2026-12-17-1', T0);
    await store.claimJobRun('reminder-post:2026-11-08:7001:MAIN:i1', T0);
    await store.claimJobRun('brief:2026-11-08', T0);

    expect(await store.releaseInterruptedJobRuns()).toBe(1);
    expect(await store.jobRunStatus('patch-note:2026-12-17-1')).toBe('running');
    expect(await store.jobRunStatus('reminder-post:2026-11-08:7001:MAIN:i1')).toBe('running');
    expect(await store.jobRunStatus('brief:2026-11-08')).toBeNull();
  });

  it('finishes many absent keys in one write and leaves existing rows alone', async () => {
    await store.claimJobRun('patch-note:b', T0);
    await store.failJobRun('patch-note:b');

    await store.finishJobRuns(['patch-note:a', 'patch-note:b', 'patch-note:c'], T0);
    await store.finishJobRuns([], T0);

    expect(await store.jobRunStatus('patch-note:a')).toBe('finished');
    expect(await store.jobRunStatus('patch-note:b')).toBe('failed');
    expect(await store.jobRunStatus('patch-note:c')).toBe('finished');
    expect(await store.claimJobRun('patch-note:a', T0)).toBe(false);
  });

  it('round-trips a mail cursor with a bigint UIDVALIDITY', async () => {
    const cursor = { uidValidity: 9_007_199_254_740_993n, lastUid: 12_345n, failedUids: { "1": 2 }, owedAfter: 7n };
    await store.setMailCursor('IT', cursor);

    expect(await store.getMailCursor('IT')).toEqual(cursor);
    await store.setMailCursor('IT', { ...cursor, failedUids: {}, owedAfter: 0n });
    expect(await store.getMailCursor('IT')).toEqual({ ...cursor, failedUids: {}, owedAfter: 0n });
    expect(await store.getMailCursor('HR')).toBeNull();
  });

  describe('application alert start', () => {
    const E1 = { lastCreatedAt: new Date('2026-12-07T09:01:02.345Z'), lastId: '0b9d4a0e-0000-4000-8000-000000000001' };
    const E2 = { lastCreatedAt: new Date('2026-12-07T09:05:00.000Z'), lastId: '0b9d4a0e-0000-4000-8000-000000000002' };
    const E3 = { lastCreatedAt: new Date('2026-12-07T09:09:00.000Z'), lastId: '0b9d4a0e-0000-4000-8000-000000000003' };
    const item = (applicationId: string, recipient: number) => ({ applicationId, recipient });
    const bad = item('x'.repeat(65), 1);
    const rows = () =>
      prisma.applicationAlertDelivery.findMany({ orderBy: { id: 'asc' } }).then((all) => all.map((r) => [r.applicationId, Number(r.recipient), r.status, r.attempts]));

    it('begins the alerts once', async () => {
      expect(await store.getApplicationCursor()).toBeNull();
      expect(await store.beginApplicationAlerts(E1, [item('a', 1)], T0)).toBe(true);
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: true });
      expect(await rows()).toEqual([['a', 1, 'sent', 0]]);
      expect((await prisma.applicationAlertDelivery.findMany()).map((r) => r.lastErrorCode)).toEqual(['baseline']);
      expect(await store.claimApplicationDeliveries(new Date(T0.getTime() + MINUTE), 10, MINUTE)).toEqual([]);

      expect(await store.beginApplicationAlerts(E2, [item('b', 1)], T0)).toBe(false);
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: true });
      expect(await rows()).toEqual([['a', 1, 'sent', 0]]);
    });

    it('starts with 20000 applications times 3 recipients in one call', async () => {
      const big = Array.from({ length: 20000 }, (_, i) => [1, 2, 3].map((r) => item(`app-${i}`, r))).flat();
      expect(await store.beginApplicationAlerts(E1, big, T0)).toBe(true);
      expect(await prisma.applicationAlertDelivery.count()).toBe(60000);
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: true });
    }, 180_000);

    it('writes no cursor when a suppression row fails', async () => {
      await expect(store.beginApplicationAlerts(E1, [item('a', 1), bad], T0)).rejects.toThrow();
      expect(await store.getApplicationCursor()).toBeNull();
      expect(await rows()).toEqual([]);
    });

    it('lets exactly one of two concurrent starts with the same epoch win', async () => {
      const results = await Promise.all([
        store.beginApplicationAlerts(E1, [item('a', 1), item('a', 2)], T0),
        store.beginApplicationAlerts(E1, [item('b', 1), item('b', 2)], T0),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = results[0] ? 'a' : 'b';
      expect(await rows()).toEqual([[winner, 1, 'sent', 0], [winner, 2, 'sent', 0]]);
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: true });
    });

    it('rolls back the marker and the first chunk when a row of the second chunk fails', async () => {
      const first = Array.from({ length: 1000 }, (_, i) => item(`ok-${i}`, 1));
      await expect(store.beginApplicationAlerts(E1, [...first, bad], T0)).rejects.toThrow();
      expect(await store.getApplicationCursor()).toBeNull();
      expect(await rows()).toEqual([]);
    });

    it('flips an upgraded cursor only at its own position', async () => {
      await prisma.applicationCursor.create({ data: { key: 'verify_applications', lastCreatedAt: E1.lastCreatedAt, lastId: E1.lastId } });
      expect(await store.beginApplicationAlerts(E2, [item('a', 1)], T0)).toBe(false);
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: false });
      expect(await rows()).toEqual([]);

      await expect(store.beginApplicationAlerts(E1, [item('a', 1), bad], T0)).rejects.toThrow();
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: false });
      expect(await rows()).toEqual([]);

      expect(await store.beginApplicationAlerts(E1, [item('a', 1)], T0)).toBe(true);
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: true });
      expect(await rows()).toEqual([['a', 1, 'sent', 0]]);
    });

    it('records no scan before the baseline', async () => {
      await expect(store.recordApplicationScan([item('a', 1)], E1, T0)).rejects.toThrow('application alerts not started');
      expect(await store.getApplicationCursor()).toBeNull();
      expect(await rows()).toEqual([]);

      await prisma.applicationCursor.create({ data: { key: 'verify_applications', lastCreatedAt: E1.lastCreatedAt, lastId: E1.lastId } });
      await expect(store.recordApplicationScan([item('a', 1)], E2, T0)).rejects.toThrow('application alerts not started');
      expect(await store.getApplicationCursor()).toEqual({ ...E1, baselineDone: false });
      expect(await rows()).toEqual([]);
    });

    it('moves the cursor and records the pairs together', async () => {
      await store.beginApplicationAlerts(E1, [], T0);
      expect(await store.recordApplicationScan([item('a', 1), item('a', 2)], E2, T0)).toEqual({ added: 2, firstDelivered: ['a'] });
      expect(await store.getApplicationCursor()).toEqual({ ...E2, baselineDone: true });
      expect(await store.recordApplicationScan([item('a', 1), item('b', 1)], null, T0)).toEqual({ added: 1, firstDelivered: ['b'] });
      expect(await store.getApplicationCursor()).toEqual({ ...E2, baselineDone: true });
      await expect(store.recordApplicationScan([item('c', 1), bad], E3, T0)).rejects.toThrow();
      expect(await store.getApplicationCursor()).toEqual({ ...E2, baselineDone: true });
      expect((await rows()).filter((r) => r[0] === 'c')).toEqual([]);
    });

    it('reports an application as first delivered only while it has no row for any recipient', async () => {
      await store.beginApplicationAlerts(E1, [], T0);
      expect(await store.recordApplicationScan([item('a', 1)], null, T0)).toEqual({ added: 1, firstDelivered: ['a'] });
      expect(await store.recordApplicationScan([item('a', 2)], null, T0)).toEqual({ added: 1, firstDelivered: [] });
      expect(await store.recordApplicationScan([item('a', 1), item('a', 2), item('a', 3)], null, T0)).toEqual({ added: 1, firstDelivered: [] });
    });

    it('reports an application first exactly once when scans overlap with different recipients', async () => {
      for (let round = 0; round < 20; round += 1) {
        await truncateAll(prisma);
        await store.beginApplicationAlerts(E1, [], T0);
        const id = `app-${round}`;
        const results = await Promise.all([
          store.recordApplicationScan([item(id, 1)], null, T0),
          store.recordApplicationScan([item(id, 2)], null, T0),
          store.recordApplicationScan([item(id, 3)], null, T0),
        ]);
        expect(results.flatMap((r) => r.firstDelivered), `round ${round}`).toEqual([id]);
        expect(results.reduce((sum, r) => sum + r.added, 0), `round ${round}`).toBe(3);
      }
    });
  });

  describe('application alert deliveries', () => {
    const item = (applicationId: string, recipient: number) => ({ applicationId, recipient });
    const rows = () =>
      prisma.applicationAlertDelivery.findMany({ orderBy: { id: 'asc' } }).then((all) => all.map((r) => [r.applicationId, Number(r.recipient), r.status, r.attempts]));
    const seed = async (items: { applicationId: string; recipient: number }[]) => {
      await store.beginApplicationAlerts({ lastCreatedAt: T0, lastId: '' }, [], T0);
      return (await store.recordApplicationScan(items, null, T0)).added;
    };

    it('keeps one row per application and recipient', async () => {
      expect(await seed([item('a', BIG_USER), item('a', 2)])).toBe(2);
      expect((await store.recordApplicationScan([item('a', BIG_USER), item('b', BIG_USER)], null, T0)).added).toBe(1);
      expect(await rows()).toEqual([
        ['a', BIG_USER, 'pending', 0],
        ['a', 2, 'pending', 0],
        ['b', BIG_USER, 'pending', 0],
      ]);
    });

    it('claims due rows once, counts the attempt and holds them for the lease', async () => {
      await seed([item('a', BIG_USER), item('b', 2), item('c', 3)]);
      const claimed = await store.claimApplicationDeliveries(T0, 2, 10 * MINUTE);
      expect(claimed).toEqual([
        { id: expect.any(Number) as number, applicationId: 'a', recipient: BIG_USER, attempts: 1, leaseToken: expect.any(String) as string },
        { id: expect.any(Number) as number, applicationId: 'b', recipient: 2, attempts: 1, leaseToken: expect.any(String) as string },
      ]);
      expect((await store.claimApplicationDeliveries(T0, 10, 10 * MINUTE)).map((d) => d.applicationId)).toEqual(['c']);
      expect(await store.claimApplicationDeliveries(new Date(T0.getTime() + 5 * MINUTE), 10, 10 * MINUTE)).toEqual([]);
      const again = await store.claimApplicationDeliveries(new Date(T0.getTime() + 11 * MINUTE), 10, 10 * MINUTE);
      expect(again.map((d) => [d.applicationId, d.attempts])).toEqual([['a', 2], ['b', 2], ['c', 2]]);
    });

    it('never hands one row to two concurrent claims', async () => {
      await seed(Array.from({ length: 30 }, (_, i) => item(`app-${i}`, 1)));
      const claims = await Promise.all(Array.from({ length: 5 }, () => store.claimApplicationDeliveries(T0, 30, 10 * MINUTE)));
      const ids = claims.flat().map((d) => d.id);
      expect(ids).toHaveLength(30);
      expect(new Set(ids).size).toBe(30);
    });

    it('settles and reschedules only a pending row', async () => {
      await seed([item('a', 1), item('b', 2)]);
      const [first, second] = await store.claimApplicationDeliveries(T0, 10, 10 * MINUTE);
      const retryAt = new Date(T0.getTime() + MINUTE);
      await store.retryApplicationDelivery(first!.id, first!.leaseToken, retryAt, 'tg_502', T0);
      await store.settleApplicationDelivery(second!.id, second!.leaseToken, 'forbidden', 'tg_403', T0);
      await store.settleApplicationDelivery(second!.id, second!.leaseToken, 'sent', null, T0);
      expect(await store.claimApplicationDeliveries(new Date(T0.getTime() + 30 * 1000), 10, MINUTE)).toEqual([]);
      expect((await store.claimApplicationDeliveries(retryAt, 10, MINUTE)).map((d) => d.applicationId)).toEqual(['a']);
      const stored = await prisma.applicationAlertDelivery.findMany({ orderBy: { id: 'asc' } });
      expect(stored.map((r) => [r.status, r.lastErrorCode])).toEqual([['pending', 'tg_502'], ['forbidden', 'tg_403']]);
    });

    it('ignores a settle or retry from a stale claim after the row was claimed again', async () => {
      await seed([item('a', 1)]);
      const [stale] = await store.claimApplicationDeliveries(T0, 10, MINUTE);
      const [current] = await store.claimApplicationDeliveries(new Date(T0.getTime() + 2 * MINUTE), 10, MINUTE);
      expect(current!.leaseToken).not.toBe(stale!.leaseToken);
      await store.settleApplicationDelivery(stale!.id, stale!.leaseToken, 'sent', null, T0);
      await store.retryApplicationDelivery(stale!.id, stale!.leaseToken, T0, 'tg_502', T0);
      const stored = await prisma.applicationAlertDelivery.findMany();
      expect(stored.map((r) => [r.status, r.lastErrorCode, r.attempts])).toEqual([['pending', null, 2]]);
      await store.settleApplicationDelivery(current!.id, current!.leaseToken, 'sent', null, T0);
      expect((await prisma.applicationAlertDelivery.findMany()).map((r) => r.status)).toEqual(['sent']);
    });
  });

  it('the owed_after migration empties legacy counts and keeps the read position', async () => {
    const legacy = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [String(index + 100), 2]));
    legacy['10'] = 2;
    await prisma.$executeRaw`INSERT INTO "mail_cursors" ("label", "uid_validity", "last_uid", "failed_uids", "owed_after")
      VALUES ('IT', 9007199254740993, 12345, ${JSON.stringify(legacy)}::jsonb, 77)`;
    expect(Object.keys((await store.getMailCursor('IT'))!.failedUids)).toHaveLength(61);

    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261214120000_mail_owed_after/migration.sql'), 'utf8');
    const update = sql
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n')
      .split(';')
      .map((statement) => statement.trim())
      .find((statement) => statement.startsWith('UPDATE'));
    expect(update).toBeDefined();
    await prisma.$executeRawUnsafe(update!);

    expect(await store.getMailCursor('IT')).toEqual({
      uidValidity: 9_007_199_254_740_993n,
      lastUid: 12_345n,
      failedUids: {},
      owedAfter: 0n,
    });
  });

  it('round-trips a knowledge page', async () => {
    const page = {
      id: 'p1',
      workspace: 'DE' as const,
      title: 'Budget',
      url: 'https://www.notion.so/p1',
      text: 'The budget is approved.',
      editedAt: T0,
      syncedAt: T0,
      publicUrl: null,
    };
    await store.upsertKnowledgePage(page);

    expect(await store.listKnowledgePages()).toEqual([page]);
    await store.deleteKnowledgePages('DE', ['p1']);
    expect(await store.listKnowledgePages()).toEqual([]);
  });

  it('stores the web link of a published knowledge page and clears it on upsert', async () => {
    const page = {
      id: 'p1',
      workspace: 'DE' as const,
      title: 'Budget',
      url: 'https://www.notion.so/p1',
      text: 'Text.',
      editedAt: T0,
      syncedAt: T0,
      publicUrl: 'https://uzsu.notion.site/p1',
    };
    await store.upsertKnowledgePage(page);
    expect(await store.listKnowledgePages()).toEqual([page]);

    await store.upsertKnowledgePage({ ...page, publicUrl: null });
    expect(await store.listKnowledgePages()).toEqual([{ ...page, publicUrl: null }]);
  });

  it('never moves a row of the other workspace on an upsert with the same id', async () => {
    const base = { title: 'Budget', url: 'https://www.notion.so/x', text: 'Text.', editedAt: T0, syncedAt: T0, publicUrl: null };
    const de = { ...base, id: 'shared', workspace: 'DE' as const };
    expect(await store.upsertKnowledgePage(de)).toBe(true);

    expect(await store.upsertKnowledgePage({ ...base, id: 'shared', workspace: 'UK', title: 'Other', text: 'Other.' })).toBe(false);
    expect(await store.listKnowledgePages()).toEqual([de]);

    expect(await store.upsertKnowledgePage({ ...de, text: 'Newer.' })).toBe(true);
    expect(await store.listKnowledgePages()).toEqual([{ ...de, text: 'Newer.' }]);
  });

  it('stores the workspace of a page and deletes only inside that workspace', async () => {
    const base = { title: 'Budget', url: 'https://www.notion.so/x', text: 'Text.', editedAt: T0, syncedAt: T0, publicUrl: null };
    await store.upsertKnowledgePage({ ...base, id: 'de1', workspace: 'DE' });
    await store.upsertKnowledgePage({ ...base, id: 'uk1', workspace: 'UK' });

    await store.deleteKnowledgePages('DE', ['de1', 'uk1']);
    expect((await store.listKnowledgePages()).map((page) => [page.id, page.workspace])).toEqual([['uk1', 'UK']]);

    await store.deleteKnowledgePages('UK', ['uk1']);
    expect(await store.listKnowledgePages()).toEqual([]);
  });

  it('gives a knowledge row written without a workspace the Germany workspace, as the migration does for existing rows', async () => {
    await prisma.$executeRaw`
      INSERT INTO "knowledge_pages" ("id", "title", "url", "text", "edited_at", "synced_at")
      VALUES ('legacy', 'Legacy', 'https://www.notion.so/legacy', 'Text.', ${T0}, ${T0})`;
    const column = await prisma.$queryRaw<{ data_type: string; character_maximum_length: number; is_nullable: string }[]>`
      SELECT data_type, character_maximum_length, is_nullable FROM information_schema.columns
      WHERE table_name = 'knowledge_pages' AND column_name = 'workspace'`;

    expect((await store.listKnowledgePages()).map((page) => [page.id, page.workspace])).toEqual([['legacy', 'DE']]);
    expect(column).toEqual([{ data_type: 'character varying', character_maximum_length: 2, is_nullable: 'NO' }]);
  });

  it('reads a knowledge row written before the web link column as not published', async () => {
    await prisma.$executeRaw`
      INSERT INTO "knowledge_pages" ("id", "title", "url", "text", "edited_at", "synced_at")
      VALUES ('old', 'Old', 'https://www.notion.so/old', 'Text.', ${T0}, ${T0})`;

    expect((await store.listKnowledgePages()).map((page) => [page.id, page.publicUrl])).toEqual([['old', null]]);
  });
});

describe('PrismaStore usage and action log', () => {
  it('sums the cost of the usage recorded at or after a moment', async () => {
    const base = { pool: 'exec' as const, telegramUserId: BIG_USER, model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 2, cacheWriteTokens: 3, cacheReadTokens: 4 };
    await store.recordUsage({ ...base, at: new Date('2026-10-31T22:59:59.999Z'), costMicroUsd: 1_000_000 });
    await store.recordUsage({ ...base, at: new Date('2026-10-31T23:00:00.000Z'), costMicroUsd: 2_500_000_000 });
    await store.recordUsage({ ...base, at: T0, costMicroUsd: 7 });

    expect(await store.costSince(new Date('2026-10-31T23:00:00.000Z'), 'exec')).toBe(2_500_000_007);
    expect(await store.costSince(new Date('2027-01-01T00:00:00.000Z'), 'exec')).toBe(0);
    const row = await prisma.usageRecord.findFirst({ where: { at: T0 } });
    expect(row).toMatchObject({ telegramUserId: BigInt(BIG_USER), inputTokens: 10, outputTokens: 2, cacheWriteTokens: 3, cacheReadTokens: 4, costMicroUsd: 7n });
  });

  it('sums each pool on its own, and a row written without a pool counts as exec', async () => {
    const base = { telegramUserId: BIG_USER, model: 'claude-haiku-5-5', inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 };
    await store.recordUsage({ ...base, at: T0, pool: 'exec', costMicroUsd: 100 });
    await store.recordUsage({ ...base, at: T0, pool: 'member', costMicroUsd: 30 });
    await store.recordUsage({ ...base, at: T0, pool: 'member', costMicroUsd: 4 });
    await prisma.$executeRaw`INSERT INTO "usage_records" ("at", "telegram_user_id", "model", "input_tokens", "output_tokens", "cache_write_tokens", "cache_read_tokens", "cost_micro_usd") VALUES (${T0}, 1, 'claude-haiku-5-5', 0, 0, 0, 0, 7)`;

    expect(await store.costSince(new Date(0), 'exec')).toBe(107);
    expect(await store.costSince(new Date(0), 'member')).toBe(34);
  });

  it('writes action log rows without any payload', async () => {
    await store.logAction({ at: T0, telegramUserId: BIG_USER, kind: 'create_issue', linearIdentifier: null, outcome: 'refused' });

    const rows = await prisma.actionLog.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ telegramUserId: BigInt(BIG_USER), kind: 'create_issue', linearIdentifier: null, outcome: 'refused' });
  });
});

describe('PrismaStore audit rows of an interrupted action', () => {
  const entry = (id: string, step: number, over: Partial<ActionLogEntry> = {}): ActionLogEntry => ({ at: T0, telegramUserId: BIG_USER, kind: 'linear_batch', actionId: id, step, linearIdentifier: null, outcome: 'interrupted', ...over });

  it('writes them with the interruption, in the order given', async () => {
    const a = action();
    await store.createPending(a);
    await store.claimPending(a.id, T0);

    expect(await store.interruptPending(a.id, T0, [entry(a.id, 3), entry(a.id, 2), entry(a.id, 1, { outcome: 'unconfirmed' })])).toBe(true);

    const rows = await prisma.actionLog.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((row) => [row.actionId, row.step, row.outcome])).toEqual([[a.id, 3, 'interrupted'], [a.id, 2, 'interrupted'], [a.id, 1, 'unconfirmed']]);
  });

  it('leaves the action running with its payload, and no row, when one row is refused', async () => {
    const a = action();
    await store.createPending(a);
    await store.claimPending(a.id, T0);

    await expect(store.interruptPending(a.id, T0, [entry(a.id, 2), entry(a.id, 1, { linearIdentifier: 'X'.repeat(33) })])).rejects.toThrow();

    expect(await store.getPending(a.id)).toMatchObject({ state: 'running', payload: a.payload });
    expect(await prisma.actionLog.count()).toBe(0);
  });

  it('writes none for an action that is no longer running', async () => {
    const a = action();
    await store.createPending(a);

    expect(await store.interruptPending(a.id, T0, [entry(a.id, 1)])).toBe(false);

    expect(await prisma.actionLog.count()).toBe(0);
  });
});

describe('PrismaStore steps of a card that are logged', () => {
  it('names the steps of this card that hold an outcome of its run, and no refused press', async () => {
    const CARD = '5d0c0b1e-7c39-4c52-9d5e-0a6d3f0c1a01';
    const OTHER = '5d0c0b1e-7c39-4c52-9d5e-0a6d3f0c1a02';
    const row = { at: T0, telegramUserId: BIG_USER, kind: 'linear_batch' as const, linearIdentifier: null };
    await store.logAction({ ...row, actionId: CARD, outcome: 'refused' });
    await store.logAction({ ...row, actionId: CARD, step: 1, outcome: 'done' });
    await store.logAction({ ...row, actionId: CARD, step: 2, outcome: 'failed' });
    await store.logAction({ ...row, actionId: CARD, step: 3, outcome: 'unconfirmed' });
    await store.logAction({ ...row, actionId: CARD, step: 4, outcome: 'interrupted' });
    await store.logAction({ ...row, actionId: CARD, outcome: 'cancelled' });
    await store.logAction({ ...row, actionId: OTHER, step: 5, outcome: 'done' });

    expect(await store.loggedSteps(CARD)).toEqual([
      { step: 1, outcome: 'done' },
      { step: 2, outcome: 'failed' },
      { step: 3, outcome: 'unconfirmed' },
      { step: 4, outcome: 'interrupted' },
      { step: null, outcome: 'cancelled' },
    ]);
  });
});

describe('PrismaStore writes of unknown outcome', () => {
  const FIRST = '0b8f6a52-52a1-4f0e-8b43-0f3f3a0f7a01';
  const KEY = 'a'.repeat(64);
  const row = (outcome: 'done' | 'failed' | 'unconfirmed' | 'interrupted', at = T0) => ({ at, telegramUserId: BIG_USER, kind: 'create_issue' as const, linearIdentifier: null, outcome, writeId: FIRST, writeKey: KEY });
  const query = { telegramUserId: BIG_USER, writeKey: KEY, since: T0 };

  it('counts an unconfirmed change like a done one, and a failed or interrupted one not', async () => {
    for (const outcome of ['done', 'unconfirmed', 'failed', 'interrupted'] as const) await store.logAction(row(outcome));

    expect(await store.countChanges({ telegramUserId: BIG_USER, since: T0, kinds: ['create_issue'] })).toBe(2);
  });

  it('settles the row of one write of one person, which then counts by its new outcome', async () => {
    const SECOND = '0b8f6a52-52a1-4f0e-8b43-0f3f3a0f7a02';
    const deleted = { at: T0, telegramUserId: BIG_USER, kind: 'delete_issue' as const, linearIdentifier: null, outcome: 'unconfirmed' as const };
    await store.logAction({ ...deleted, writeId: FIRST });
    await store.logAction({ ...deleted, writeId: SECOND });
    const counted = (): Promise<number> => store.countChanges({ telegramUserId: BIG_USER, since: T0, kinds: ['delete_issue'] });

    await store.settleAction({ telegramUserId: BIG_USER + 1, writeId: FIRST, outcome: 'cancelled' });
    expect(await counted()).toBe(2);
    await store.settleAction({ telegramUserId: BIG_USER, writeId: FIRST, outcome: 'cancelled' });
    expect(await counted()).toBe(1);
  });

  it('gives back the id of an open write until a row says it is done', async () => {
    await store.logAction(row('unconfirmed'));
    expect(await store.openWriteId(query)).toBe(FIRST);
    expect(await store.openWriteId({ ...query, telegramUserId: BIG_USER + 1 })).toBeNull();
    expect(await store.openWriteId({ ...query, writeKey: 'b'.repeat(64) })).toBeNull();
    expect(await store.openWriteId({ ...query, since: new Date(T0.getTime() + 1) })).toBeNull();

    await store.logAction(row('done'));
    expect(await store.openWriteId(query)).toBeNull();
  });

  it('closes an open id once Linear refused it, and opens it again when a later send of it is lost', async () => {
    await store.logAction(row('unconfirmed'));
    await store.logAction(row('failed'));
    expect(await store.openWriteId(query)).toBeNull();

    await store.logAction(row('unconfirmed'));
    expect(await store.openWriteId(query)).toBe(FIRST);
  });
});

describe('PrismaStore history purge', () => {
  it('deletes action log and usage rows before the cut-off and keeps the rest', async () => {
    const cut = new Date('2024-11-08T12:00:00.000Z');
    const usage = (at: Date) => ({ at, pool: 'exec' as const, telegramUserId: BIG_USER, model: 'm', inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, costMicroUsd: 5 });
    const log = (at: Date) => ({ at, telegramUserId: BIG_USER, kind: 'add_comment' as const, linearIdentifier: null, outcome: 'done' as const });
    await store.logAction(log(new Date(cut.getTime() - 1)));
    await store.logAction(log(cut));
    await store.recordUsage(usage(new Date(cut.getTime() - 1)));
    await store.recordUsage(usage(cut));

    expect(await store.purgeHistory(cut)).toEqual({ actionLog: 1, usage: 1 });
    expect((await prisma.actionLog.findMany()).map((row) => row.at.toISOString())).toEqual([cut.toISOString()]);
    expect((await prisma.usageRecord.findMany()).map((row) => row.at.toISOString())).toEqual([cut.toISOString()]);
  });
});

describe('PrismaStore member daily cap', () => {
  const DAY = '2026-11-08';

  it('counts up to the cap, then reports capped once and silent after', async () => {
    for (let i = 0; i < 3; i += 1) expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('counted');
    expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('capped');
    expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('silent');
    expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('silent');
  });

  it('stays capped for a second client on the same database, as after a restart', async () => {
    for (let i = 0; i < 3; i += 1) await store.takeMemberRequest(8001, DAY, 3);
    const other = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_URL, log: [] });
    try {
      const second = new PrismaStore(other);
      expect(await second.takeMemberRequest(8001, DAY, 3)).toBe('capped');
      expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('silent');
      expect(await second.takeMemberRequest(8001, DAY, 3)).toBe('silent');
    } finally {
      await other.$disconnect();
    }
  });

  it('counts again on a different Berlin day and per user', async () => {
    for (let i = 0; i < 3; i += 1) await store.takeMemberRequest(8001, DAY, 3);
    expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('capped');
    expect(await store.takeMemberRequest(8001, '2026-11-09', 3)).toBe('counted');
    expect(await store.takeMemberRequest(8002, DAY, 3)).toBe('counted');
  });

  it('lets exactly one of many simultaneous over-cap requests send the notice', async () => {
    for (let i = 0; i < 3; i += 1) await store.takeMemberRequest(8001, DAY, 3);
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => store.takeMemberRequest(8001, DAY, 3)));
    expect(outcomes.filter((o) => o === 'capped')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'silent')).toHaveLength(9);
  });

  it('counts a quiet request up to the cap and reports every one over it as capped', async () => {
    for (let i = 0; i < 3; i += 1) expect(await store.takeMemberRequestQuiet(8001, DAY, 3)).toBe('counted');
    expect(await store.memberRequestsUsed(8001, DAY)).toBe(3);
    expect(await store.takeMemberRequestQuiet(8001, DAY, 3)).toBe('capped');
    expect(await store.takeMemberRequestQuiet(8001, DAY, 3)).toBe('capped');
    expect(await store.memberRequestsUsed(8001, DAY)).toBe(3);
  });

  it('leaves the one-time over-cap notice to the Telegram chat after quiet requests over the cap', async () => {
    for (let i = 0; i < 3; i += 1) await store.takeMemberRequestQuiet(8001, DAY, 3);
    await store.takeMemberRequestQuiet(8001, DAY, 3);
    await store.takeMemberRequestQuiet(8001, DAY, 3);

    expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('capped');
    expect(await store.takeMemberRequest(8001, DAY, 3)).toBe('silent');
  });

  it('lets exactly one of two simultaneous quiet requests at the last slot be counted', async () => {
    for (let i = 0; i < 2; i += 1) await store.takeMemberRequestQuiet(8001, DAY, 3);
    const outcomes = await Promise.all([store.takeMemberRequestQuiet(8001, DAY, 3), store.takeMemberRequestQuiet(8001, DAY, 3)]);
    expect(outcomes.filter((o) => o === 'counted')).toHaveLength(1);
    expect(await store.memberRequestsUsed(8001, DAY)).toBe(3);
  });
});

describe('PrismaStore member voice cap', () => {
  const DAY = '2026-11-08';

  it('counts voice messages up to the limit, then refuses', async () => {
    for (let i = 0; i < 3; i += 1) expect(await store.takeMemberVoice(8001, DAY, 3)).toBe(true);
    expect(await store.takeMemberVoice(8001, DAY, 3)).toBe(false);
    expect(await store.memberVoiceUsed(8001, DAY)).toBe(3);
  });

  it('lets exactly one of two simultaneous claims at the last voice slot succeed', async () => {
    for (let i = 0; i < 2; i += 1) await store.takeMemberVoice(8001, DAY, 3);
    const outcomes = await Promise.all([store.takeMemberVoice(8001, DAY, 3), store.takeMemberVoice(8001, DAY, 3)]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(await store.memberVoiceUsed(8001, DAY)).toBe(3);
  });

  it('lets exactly one of two simultaneous claims at the last request slot be counted', async () => {
    for (let i = 0; i < 2; i += 1) await store.takeMemberRequest(8001, DAY, 3);
    const outcomes = await Promise.all([store.takeMemberRequest(8001, DAY, 3), store.takeMemberRequest(8001, DAY, 3)]);
    expect(outcomes.filter((o) => o === 'counted')).toHaveLength(1);
    expect(await store.memberRequestsUsed(8001, DAY)).toBe(3);
  });
});

describe('PrismaStore web search counter', () => {
  const DAY = '2026-11-08';

  it('adds counts per user and per day, and counts nothing for 0 or less', async () => {
    expect(await store.webSearchesUsed(BIG_USER, DAY)).toBe(0);
    await store.addWebSearches(BIG_USER, DAY, 2);
    await store.addWebSearches(BIG_USER, DAY, 3);
    await store.addWebSearches(BIG_USER, DAY, 0);
    await store.addWebSearches(BIG_USER, DAY, -4);
    await store.addWebSearches(BIG_USER, '2026-11-09', 7);
    await store.addWebSearches(8001, DAY, 1);
    expect(await store.webSearchesUsed(BIG_USER, DAY)).toBe(5);
    expect(await store.webSearchesUsed(BIG_USER, '2026-11-09')).toBe(7);
    expect(await store.webSearchesUsed(8001, DAY)).toBe(1);
  });

  it('adds simultaneous counts without losing one', async () => {
    await Promise.all(Array.from({ length: 10 }, () => store.addWebSearches(8001, DAY, 2)));
    expect(await store.webSearchesUsed(8001, DAY)).toBe(20);
  });

  it('prunes the days before the given day and returns how many rows went', async () => {
    await store.addWebSearches(8001, '2026-11-06', 1);
    await store.addWebSearches(8001, '2026-11-07', 1);
    await store.addWebSearches(8001, DAY, 4);
    expect(await store.pruneWebSearchUsage(DAY)).toBe(2);
    expect(await store.webSearchesUsed(8001, '2026-11-06')).toBe(0);
    expect(await store.webSearchesUsed(8001, DAY)).toBe(4);
  });
});

describe('PrismaStore poll totals', () => {
  it('keeps the closed totals and close time when a later update is not a close', async () => {
    const poll = await store.savePoll({ telegramPollId: 'tp-1', chatId: GROUP, threadId: null, messageId: 7, question: 'Lunch?', options: ['A', 'B'], anonymous: false, multiple: false, createdBy: BIG_USER, createdAt: T0 });
    const closedAt = new Date(T0.getTime() + MINUTE);
    await store.updatePollTotals(poll.id, { counts: [3, 1], voters: 4 }, closedAt);
    await store.updatePollTotals(poll.id, { counts: [1, 0], voters: 1 }, null);

    const stored = (await store.findPollById(poll.id))!;
    expect(stored.totals).toEqual({ counts: [3, 1], voters: 4 });
    expect(stored.closedAt).toEqual(closedAt);
  });
});
