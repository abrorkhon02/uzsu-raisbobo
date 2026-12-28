import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it } from 'vitest';
import { OfficerScopes } from '../../src/linear/officerScope';
import { LinearError } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { createLogger } from '../../src/logger';
import { People } from '../../src/people';
import { linkClaim, type LinkDeps } from '../../src/positions/link';
import type { TitledPlace } from '../../src/positions/types';
import type { RegisterPerson, StructureRole } from '../../src/store/types';
import { FakeLinear } from '../helpers/fakeLinear';
import { MemoryStore } from '../helpers/memoryStore';
import { claimed, deskOn, LEADER_DE, MALIKA, NOW, OWNER, place } from '../helpers/positionStoreSpec';

// When the holder of a confirmed position is linked to the Linear account of the address they typed, and when not.

const EMAIL = 'malika@example.org';
const OTHER = 6_000_000_009;
const user = (id: string, email = EMAIL, app = false) => ({ id, name: 'Malika Example', email, ...(app ? { app } : {}) });

let store: MemoryStore;
let workspaces: Record<'DE_IT' | 'DE_OPS' | 'UK_OPS', FakeLinear>;
let deps: LinkDeps;
let logged: string;

beforeEach(() => {
  store = new MemoryStore();
  const workspace = (users: ReturnType<typeof user>[]) => {
    const linear = new FakeLinear({ teams: [], users: [user('rais', 'rais@example.org'), ...users], members: {}, inactive: [] });
    linear.viewerId = 'rais';
    return linear;
  };
  workspaces = { DE_OPS: workspace([user('m-ops')]), DE_IT: workspace([user('m-it')]), UK_OPS: workspace([]) };
  logged = '';
  const sink = new PassThrough();
  sink.on('data', (chunk: Buffer) => (logged += chunk.toString()));
  deps = {
    linear: new WorkspaceLinearClient(Object.entries(workspaces).map(([label, client]) => ({ label, client }))),
    people: new People([]),
    access: { owner: OWNER },
    store,
    clock: () => NOW,
    logger: createLogger('trace', sink),
  };
});

/** A claim with its address, confirmed by the leader of Germany unless somebody else is named. */
async function confirmed(wish: TitledPlace = place('DE', 'officer'), by = LEADER_DE, email = EMAIL): Promise<string> {
  const desk = deskOn(store.positions);
  const id = await claimed(desk, MALIKA, wish);
  await store.positionRequests.add(id, { email, username: 'malika' });
  expect(await desk.confirm(by, id)).toMatchObject({ outcome: 'confirmed' });
  return id;
}

async function entry(over: Partial<RegisterPerson>): Promise<RegisterPerson> {
  const added = (await store.insertRegisterPerson({ name: `Person ${store.register.size}`, source: 'linear', now: NOW }))!;
  const row = { ...added, ...over };
  store.register.set(row.id, row);
  return row;
}
/** What the Telegram groups leave of somebody: their profile and nothing else. */
const profile = (over: Partial<RegisterPerson> = {}) => entry({ telegramId: MALIKA, telegramUsername: 'malika', source: 'telegram', ...over });
/** What the daily sync leaves of a Linear account. */
const account = (over: Partial<RegisterPerson> = {}) => entry({ email: EMAIL, linearId: 'DE_IT:m-it', ...over });

const role = (over: Partial<StructureRole>): StructureRole => ({
  id: 'role',
  workspace: 'DE',
  name: 'Somebody',
  registerPersonId: null,
  branch: 'DE',
  team: 'it',
  role: 'IT executive',
  level: 'executive',
  toConfirm: false,
  extractedAt: NOW,
  pageEditedAt: NOW,
  ...over,
});

const register = () => structuredClone([...store.register.values()]);
/** Runs the link and expects that it wrote nothing. */
async function refusedAs(link: string, claimId: string): Promise<void> {
  const before = register();
  expect(await linkClaim(deps, claimId)).toBe(link);
  expect(register()).toEqual(before);
}

describe('a link that is made', () => {
  it('merges the bare profile into the entry of the address, once, however often it runs', async () => {
    await profile();
    const target = await account({ name: 'Malika Example' });
    const claimId = await confirmed();

    expect(await linkClaim(deps, claimId)).toBe('linked');
    expect(await linkClaim(deps, claimId)).toBe('linked');

    expect(register()).toHaveLength(1);
    expect(register()[0]).toMatchObject({ id: target.id, name: 'Malika Example', telegramId: MALIKA, telegramIdByUsername: false, telegramUsername: 'malika', email: EMAIL, emailBy: MALIKA, linearId: 'DE_IT:m-it' });
  });

  it('writes the account of the first workspace by label on the own entry, with the address of the request and not of the form', async () => {
    const own = await profile({ role: 'IT' });
    await store.saveMemberDetails({ telegramId: MALIKA, fullName: 'Malika', email: 'typed-later@example.org', position: 'Officer', now: NOW });

    expect(await linkClaim(deps, await confirmed())).toBe('linked');
    expect(register()).toMatchObject([{ id: own.id, role: 'IT', email: EMAIL, emailBy: MALIKA, linearId: 'DE_IT:m-it' }]);
  });

  it('proves an entry a username attached when it holds the very address', async () => {
    await account({ linearId: null, telegramId: MALIKA, telegramIdByUsername: true });

    expect(await linkClaim(deps, await confirmed())).toBe('linked');
    expect(register()).toMatchObject([{ telegramId: MALIKA, telegramIdByUsername: false, linearId: 'DE_IT:m-it' }]);
  });

  it('keeps a stored account of another workspace that has the address too', async () => {
    await profile({ email: EMAIL, linearId: 'DE_OPS:m-ops' });

    expect(await linkClaim(deps, await confirmed())).toBe('linked');
    expect(register()).toMatchObject([{ linearId: 'DE_OPS:m-ops' }]);
  });

  it('writes nothing for somebody people.json lists, who is linked by it', async () => {
    deps.people = new People([{ name: 'Malika', telegramId: MALIKA, linearEmail: 'malika@elsewhere.example' }]);

    await refusedAs('linked', await confirmed());
  });

  it('follows the position confirmed in place of the claim', async () => {
    const desk = deskOn(store.positions);
    const claimId = await claimed(desk, MALIKA, place('DE', 'officer'));
    await store.positionRequests.add(claimId, { email: EMAIL, username: null });
    expect(await desk.adjust(LEADER_DE, claimId, place('DE', 'member', 'finance-coop'))).toMatchObject({ outcome: 'confirmed' });

    expect(await linkClaim(deps, claimId)).toBe('linked');
  });
});

describe('a link that is not made', () => {
  it('is skipped while the claim is open, after a no and after the position ended', async () => {
    // A confirmed claim would end in held here, so the state of the position is judged first.
    deps.people = new People([{ name: 'Bek', telegramId: OTHER, linearEmail: EMAIL }]);
    const desk = deskOn(store.positions);
    const claimId = await claimed(desk, MALIKA, place('DE', 'officer'));
    await store.positionRequests.add(claimId, { email: EMAIL, username: null });
    await refusedAs('skipped', claimId);
    await desk.decline(LEADER_DE, claimId);
    await refusedAs('skipped', claimId);

    const ended = await confirmed(place('DE', 'officer', 'finance-coop'));
    await desk.end(LEADER_DE, ended);
    await refusedAs('skipped', ended);
  });

  it('names the address of somebody else in people.json, whatever its case, before anything else', async () => {
    deps.people = new People([{ name: 'Bek', telegramId: OTHER, linearEmail: 'MALIKA@example.org' }]);
    await store.saveMemberDetails({ telegramId: OTHER, fullName: 'Bek', email: EMAIL, position: 'Officer', now: NOW });

    await refusedAs('held', await confirmed());
  });

  it('names an address somebody else typed into their form too', async () => {
    await store.saveMemberDetails({ telegramId: OTHER, fullName: 'Bek', email: EMAIL, position: 'Officer', now: NOW });

    await refusedAs('two', await confirmed());
  });

  it('names two accounts with the address in one workspace', async () => {
    workspaces.DE_OPS.users.push(user('m-second'));

    await refusedAs('two', await confirmed());
  });

  it('finds no account among suspended ones and applications', async () => {
    workspaces.DE_IT.inactive.push('m-it');
    workspaces.DE_OPS.users.splice(0, workspaces.DE_OPS.users.length, user('robot', EMAIL, true));

    await refusedAs('none', await confirmed());
  });

  it("never gives anybody Rais's own account", async () => {
    await refusedAs('held', await confirmed(place('DE', 'officer'), LEADER_DE, 'rais@example.org'));
  });

  it('waits while one workspace cannot be read, and logs no address', async () => {
    workspaces.UK_OPS.failNext = new LinearError(`${EMAIL} could not be read`, 'NETWORK');

    await refusedAs('pending', await confirmed());
    expect(logged).toContain('position_link_failed');
    expect(logged).not.toContain('malika@');
  });

  it("leaves an account in another country's workspace to the owner", async () => {
    workspaces.UK_OPS.users.push(user('m-uk'));
    const claimId = await confirmed();
    await refusedAs('country', claimId);

    await deskOn(store.positions).end(OWNER, claimId);
    expect(await linkClaim(deps, await confirmed(place('DE', 'officer', 'finance-coop'), OWNER))).toBe('linked');
  });

  it.each<[string, string, () => Promise<unknown>]>([
    ['held', 'the address is on the entry of another Telegram account', () => account({ telegramId: OTHER })],
    ['held', 'the account is on the entry of another Telegram account', () => account({ telegramId: OTHER, email: 'old@example.org' })],
    ['two', 'the address and the account are on two entries', async () => [await account({ linearId: null }), await account({ email: null })]],
    ['held', 'the own entry has another address', () => profile({ email: 'old@example.org' })],
    ['held', 'the own entry has another account', () => profile({ linearId: 'DE_IT:somebody' })],
    ['held', 'the own entry has another address and the typed one is on a free entry', async () => [await profile({ email: 'old@example.org' }), await account()]],
    ['held', 'the entry of the address has another account', () => account({ linearId: 'DE_IT:somebody' })],
    ['held', 'a username alone attached the own entry, which has no address', () => profile({ source: 'card', telegramIdByUsername: true })],
    ['two', 'the own entry already says who the person is', async () => [await profile({ role: 'IT officer' }), await account()]],
    ['two', 'the own entry was not made from a profile', async () => [await profile({ source: 'card' }), await account()]],
    ['two', 'both entries name a username', async () => [await profile(), await account({ telegramUsername: 'malika_work' })]],
    ['two', 'both entries name a country, and not the same', async () => [await profile({ country: 'UK' }), await account({ country: 'DE' })]],
  ])('is %s when %s', async (link, _when, arrange) => {
    await arrange();

    await refusedAs(link, await confirmed());
  });

  it.each<[string, Partial<StructureRole>, string]>([
    ['a higher rank', { level: 'executive' }, 'held'],
    ['the same rank', { level: 'officer' }, 'linked'],
    ['the same rank in another country', { level: 'officer', branch: 'UK' }, 'held'],
  ])('judges an entry with a Structure role by the confirmed rank: %s', async (_what, over, link) => {
    const target = await account();
    store.structureRoles.push(role({ ...over, registerPersonId: target.id }));

    expect(await linkClaim(deps, await confirmed())).toBe(link);
    expect((await store.getRegisterPerson(target.id))!.telegramId).toBe(link === 'linked' ? MALIKA : null);
  });

  it('counts a role that waits for the name of the entry, and none the person holds already', async () => {
    await account({ name: 'Malika  Karimova', telegramId: MALIKA, telegramIdByUsername: true, linearId: null });
    store.structureRoles.push(role({ name: 'malika karimova' }));
    const claimId = await confirmed();
    await refusedAs('held', claimId);

    const own = [...store.register.values()][0]!;
    own.telegramIdByUsername = false;
    expect(await linkClaim(deps, claimId)).toBe('linked');
  });
});

describe('the Linear access of a linked entry', () => {
  it('belongs to a proven Telegram id alone, never to one a username attached', async () => {
    const scopes = new OfficerScopes({ store, linear: deps.linear as WorkspaceLinearClient, clock: () => NOW });
    const own = await account({ telegramId: MALIKA });
    expect(await scopes.linked(MALIKA)).toBe(true);
    expect(await scopes.forTelegram(MALIKA)).toMatchObject({ email: EMAIL });

    store.register.set(own.id, { ...own, telegramIdByUsername: true });
    expect(await scopes.linked(MALIKA)).toBe(false);
    expect(await scopes.forTelegram(MALIKA)).toBeNull();
  });
});
