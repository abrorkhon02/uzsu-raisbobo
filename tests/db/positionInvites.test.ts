import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaStore } from '../../src/store/prismaStore';
import { testPrisma, truncateAll } from '../helpers/harness';
import { DE_OFFICER, describeInvites, EMAIL, FORM, InviteWorld, STRANGER, UMID, wish } from '../helpers/inviteSpec';
import { LEADER_DE } from '../helpers/positionStoreSpec';

const prisma = testPrisma();
const store = new PrismaStore(prisma);

beforeEach(async () => {
  await truncateAll(prisma);
});
afterAll(async () => {
  await prisma.$disconnect();
});

describeInvites(() => Promise.resolve(store));

/** Until this many calls wait on a lock. */
async function lockWaiters(count: number): Promise<void> {
  await vi.waitFor(async () => {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    expect(row?.n).toBe(count);
  });
}

/** Starts the calls one after the other while no write can finish, each once the one before waits on a lock, and then lets go. */
async function atOnce(calls: (() => Promise<{ outcome: string }>)[]): Promise<string[]> {
  const started: Promise<{ outcome: string }>[] = [];
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('LOCK TABLE "positions" IN SHARE ROW EXCLUSIVE MODE');
      for (const call of calls) {
        started.push(call());
        await lockWaiters(started.length);
      }
    },
    { timeout: 15000 },
  );
  return (await Promise.all(started)).map(({ outcome }) => outcome);
}

describe('invites, two calls at once', () => {
  const world = new InviteWorld(store);
  const take = (userId: number, code: string) => () => world.invites.take(userId, code, FORM, DE_OFFICER);

  it.each<[string, number, number]>([
    ['the one', UMID, STRANGER],
    ['the other', STRANGER, UMID],
  ])('gives an invite to one of two takers, %s who came first', async (_which, first, second) => {
    const { id, code } = await world.made();

    expect(await atOnce([take(first, code), take(second, code)])).toEqual(['joined', 'bad']);
    expect(await store.positionInvites.find(id)).toMatchObject({ takenBy: first });
    expect(await store.positions.of(second)).toEqual([]);
    expect(await store.getMemberDetails(second)).toBeNull();
  });

  it('confirms once what one person sends twice', async () => {
    const { code } = await world.made();

    expect(await atOnce([take(UMID, code), take(UMID, code)])).toEqual(['joined', 'yours']);
    expect(await world.standing(UMID)).toEqual(['DE it officer confirmed']);
  });

  it('lets a taking that came before the withdrawing stand', async () => {
    const { id, code } = await world.made();

    expect(await atOnce([take(UMID, code), () => world.invites.withdraw(LEADER_DE, id)])).toEqual(['joined', 'gone']);
    expect(await store.positionInvites.find(id)).toMatchObject({ state: 'taken', takenBy: UMID });
  });

  it('gives nothing to a taking that came after the withdrawing', async () => {
    const { id, code } = await world.made();

    expect(await atOnce([() => world.invites.withdraw(LEADER_DE, id), take(UMID, code)])).toEqual(['withdrawn', 'bad']);
    expect(await store.positions.of(UMID)).toEqual([]);
  });

  it('makes no new link for an invite that is being taken', async () => {
    const { id, code } = await world.made();

    expect(await atOnce([take(UMID, code), () => world.invites.share(LEADER_DE, id)])).toEqual(['joined', 'gone']);
    expect(await store.positionInvites.open(new Date(world.time))).toEqual([]);
  });

  it('gives nothing by the old code while it is being shared again', async () => {
    const { id, code } = await world.made();

    expect(await atOnce([() => world.invites.share(LEADER_DE, id), take(UMID, code)])).toEqual(['made', 'bad']);
    expect(await store.positions.of(UMID)).toEqual([]);
    expect(await store.positionInvites.open(new Date(world.time))).toHaveLength(1);
  });

  it('makes a twentieth open invite and not a twenty-first', async () => {
    for (let n = 0; n < 19; n += 1) await world.made();
    const make = () => world.invites.make(LEADER_DE, wish());

    expect(await atOnce([make, make])).toEqual(['made', 'full']);
    expect(await store.positionInvites.open(new Date(world.time))).toHaveLength(20);
  });
});

describe('invite rows the database refuses', () => {
  let open: string;
  let taken: string;
  beforeEach(async () => {
    const world = new InviteWorld(store);
    open = (await world.made(LEADER_DE, { email: EMAIL })).id;
    taken = (await world.joined()).id;
  });

  const update = (id: string, set: string) => prisma.$executeRawUnsafe(`UPDATE "position_invites" SET ${set} WHERE "id" = '${id}'`);

  it.each<[string, string, string]>([
    ['a code that is no hash', `"code_hash" = 'abc'`, 'position_invites_code_check'],
    ['an unknown country', `"country" = 'FR'`, 'position_invites_country_check'],
    ['an unknown team', `"team" = 'media'`, 'position_invites_team_check'],
    ['an officer without a team', `"team" = NULL`, 'position_invites_leadership_check'],
    ['a leadership with a team', `"rank" = 'leadership'`, 'position_invites_leadership_check'],
    ['an empty title', `"title" = ''`, 'position_invites_title_check'],
    ['an empty first name', `"first_name" = ''`, 'position_invites_name_check'],
    ['an empty address', `"email" = ''`, 'position_invites_email_check'],
    ['an address in capitals', `"email" = 'Umid@example.org'`, 'position_invites_email_check'],
    ['an end that is not after the making', `"ends_at" = "created_at"`, 'position_invites_ends_check'],
    ['an end later than seven days', `"ends_at" = "created_at" + interval '168 hours 0.001 seconds'`, 'position_invites_ends_check'],
    ['a taker of an open invite', `"taken_by" = 7`, 'position_invites_taken_check'],
    ['a time of taking of an open invite', `"taken_at" = "created_at"`, 'position_invites_taken_check'],
    ['a claim of an open invite', `"claim_id" = (SELECT "id" FROM "positions" LIMIT 1), "email" = NULL`, 'position_invites_taken_check'],
    ['what was done after a taking that never was', `"disowned_at" = now()`, 'position_invites_after_check'],
    ['a link noted for an open invite', `"link_made" = '{}'`, 'position_invites_after_check'],
    ['an earlier form kept with an open invite', `"form_before" = '{}'`, 'position_invites_after_check'],
    ['a name of a withdrawn invite', `"state" = 'withdrawn', "email" = NULL`, 'position_invites_private_check'],
    ['an address of a withdrawn invite', `"state" = 'withdrawn', "first_name" = NULL`, 'position_invites_private_check'],
  ])('refuses %s', async (_what, set, rule) => {
    await expect(update(open, set)).rejects.toThrow(rule);
  });

  it.each<[string, string, string]>([
    ['a taken invite without its taker', `"taken_by" = NULL`, 'position_invites_taken_check'],
    ['a taken invite without its time', `"taken_at" = NULL`, 'position_invites_taken_check'],
    ['a taken invite without its claim', `"claim_id" = NULL`, 'position_invites_taken_check'],
    ['the inviter as the taker', `"taken_by" = "inviter"`, 'position_invites_taker_check'],
    ['a taking at the very end', `"taken_at" = "ends_at"`, 'position_invites_in_time_check'],
    ['an address of a taken invite', `"email" = 'umid@example.org'`, 'position_invites_private_check'],
    ['an earlier form kept after "Not them"', `"disowned_at" = now(), "form_before" = '{}'`, 'position_invites_form_check'],
    ['a claim that does not exist', `"claim_id" = '${randomUUID()}'`, 'position_invites_claim_id_fkey'],
  ])('refuses %s', async (_what, set, rule) => {
    await expect(update(taken, set)).rejects.toThrow(rule);
  });

  it('takes an end of exactly seven days', async () => {
    expect(await update(open, `"ends_at" = "created_at" + interval '168 hours'`)).toBe(1);
  });

  it.each<[string, string, RegExp]>([
    ['two invites with one code', '"code_hash"', /code_hash/],
    ['two invites that became one claim', '"claim_id", "state", "taken_by", "taken_at"', /claim_id/],
  ])('refuses %s', async (_what, columns, rule) => {
    const copy = prisma.$executeRawUnsafe(`UPDATE "position_invites" SET (${columns}, "email") = (SELECT ${columns}, NULL FROM "position_invites" WHERE "id" = '${taken}') WHERE "id" = '${open}'`);

    await expect(copy).rejects.toThrow(rule);
  });
});

describe('a waiting link the database refuses', () => {
  it.each<[string, string, string]>([
    ['without a time to give it up', `"link_until" = NULL`, 'position_requests_until_check'],
    ['with a next time after it is given up', `"link_next" = "link_until" + interval '1 millisecond'`, 'position_requests_until_check'],
    ['without a next time', `"link_next" = NULL, "email" = NULL`, 'position_requests_next_check'],
  ])('is one %s', async (_what, set, rule) => {
    await new InviteWorld(store).joined();

    await expect(prisma.$executeRawUnsafe(`UPDATE "position_requests" SET ${set}`)).rejects.toThrow(rule);
  });
});

describe('a taking that fails in the middle', () => {
  const world = new InviteWorld(store);
  const failure = (promise: Promise<unknown>): Promise<Error> => promise.then(() => Promise.reject(new Error('did not fail')), (error: Error) => error);

  it.each<[string, Partial<typeof FORM>]>([
    ['at the form of the person', { fullName: 'x'.repeat(200) }],
    ['at the claim beside the form', { username: 'x'.repeat(33) }],
  ])('leaves nothing behind %s, and names no address', async (_where, over) => {
    await world.desk.claim(UMID, { ...DE_OFFICER, rank: 'member' });
    const before = await store.positions.of(UMID);
    const { id, code } = await world.made(LEADER_DE, { email: EMAIL });

    const failed = await failure(world.invites.take(UMID, code, { ...FORM, ...over }, DE_OFFICER));

    expect(failed.message).toBe('position request not written: database error');
    expect(`${String(failed)} ${failed.stack} ${JSON.stringify(failed)}`).not.toContain(EMAIL);
    expect(await store.positions.of(UMID)).toEqual(before);
    expect(await store.positionInvites.find(id)).toMatchObject({ state: 'open', takenBy: null, firstName: 'Umid', email: EMAIL });
    expect(await store.getMemberDetails(UMID)).toBeNull();
    expect(await prisma.positionRequest.count()).toBe(0);
    expect(await world.invites.take(UMID, code, FORM, DE_OFFICER)).toMatchObject({ outcome: 'joined' });
  });

  it('names no address where the database refuses a new invite', async () => {
    const { id } = await world.made();
    const row = (await store.positionInvites.find(id))!;

    const failed = await failure(store.positions.locked([LEADER_DE], ({ invites }) => invites.add({ ...row, id: randomUUID(), codeHash: 'a'.repeat(64), email: 'Umid@Example.org' })));

    expect(failed.message).toBe('position request not written: position_invites_email_check');
    expect(`${failed.stack} ${JSON.stringify(failed)}`.toLowerCase()).not.toContain(EMAIL);
  });
});

describe('"Not them" where the entry of the link holds a Structure role', () => {
  it('leaves the entry, and owes the owner the word', async () => {
    const world = new InviteWorld(store);
    const { id } = await world.joined({ email: EMAIL });
    await world.service.tick();
    const [entry] = await world.register();
    // No reading of a Structure page matches such an entry by its name; only its id in the row ties a role to it.
    await store.replaceStructureRoles('DE', [{ name: 'Somebody Else', branch: 'DE', team: 'it', role: 'IT officer', level: 'officer', toConfirm: false }], new Date(world.time), new Date(world.time));
    await prisma.structureRole.updateMany({ data: { registerPersonId: entry!.id } });

    expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'kept' });
    expect(await world.register()).toMatchObject([{ id: entry!.id, telegramId: UMID }]);
    expect((await world.invites.tidy()).map((invite) => invite.id)).toEqual([id]);
  });
});

describe('an undoing that fails', () => {
  it('says only that it failed, in the error and in the log, never the address', async () => {
    const world = new InviteWorld(store);
    await store.insertRegisterPerson({ name: 'Umid Account', email: EMAIL, linearId: 'DE_IT:u-DE_IT', source: 'linear', now: new Date(world.time) });
    const { id } = await world.joined({ email: EMAIL });
    await world.service.tick();
    // What was noted no longer fits the table, and the database quotes the whole row it refuses.
    await prisma.$executeRawUnsafe(`UPDATE "position_invites" SET "link_made" = jsonb_set("link_made", '{target,country}', '"FR"') WHERE "id" = '${id}'`);

    expect(await world.invites.notThem(LEADER_DE, id)).toEqual({ outcome: 'ended', link: 'later' });
    await expect(store.unlinkRegisterLinear(id, new Date(world.time))).rejects.toThrow(/^register link not taken back$/);
    expect(world.logs.join('')).toContain('position_unlink_failed');
    expect(world.logs.join('')).not.toContain(EMAIL);
    expect(await world.register()).toMatchObject([{ telegramId: UMID }]);
  });
});
