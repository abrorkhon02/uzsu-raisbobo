import { describe, expect, it } from 'vitest';
import { accountRight, inviteCancelRight, inviteRight, type PeopleFactsDeps } from '../../src/linear/peopleFacts';
import { LinearError } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { People } from '../../src/people';
import type { RegisterPerson } from '../../src/store/types';
import { FakeLinear } from '../helpers/fakeLinear';
import { MemoryStore } from '../helpers/memoryStore';

const [OWNER, LEADER, EXEC, SECOND_EXEC, MEMBER] = [1, 2, 3, 4, 5];
const NOW = new Date('2026-12-01T12:00:00.000Z');

/**
 * The workspace DE_OPS with the teams Events (ev) and Top Leadership (tl). The exec is in Events, as is Bek, whom
 * people.json knows unless `listed` is false. Bek's register entry holds a Telegram id; `entry` changes it, null leaves it out.
 */
async function world(entry: Partial<RegisterPerson> | null = {}, listed = true) {
  const user = (id: string) => ({ id, name: id, email: `${id}@uzsu.example` });
  const linear = new FakeLinear({
    teams: [
      { id: 'ev', key: 'EV', name: 'Events' },
      { id: 'tl', key: 'TL', name: 'Top Leadership' },
    ],
    users: ['owner', 'leader', 'exec', 'second', 'bek', 'rais'].map(user),
    members: { ev: ['exec', 'bek'], tl: ['bek'] },
    inactive: [],
    pendingInvites: ['new@uzsu.example'],
  });
  linear.viewerId = 'rais';
  linear.freePlan = true;
  const store = new MemoryStore();
  if (entry !== null) {
    const added = (await store.insertRegisterPerson({ name: 'Bek N.', email: 'bek@uzsu.example', telegramId: MEMBER, source: 'card', now: NOW }))!;
    store.register.set(added.id, { ...added, ...entry });
  }
  await store.insertRegisterPerson({ name: 'Exec', telegramId: EXEC, country: 'DE', source: 'card', now: NOW });
  const person = (name: string, telegramId: number) => ({ name, telegramId, linearEmail: `${name.toUpperCase()}@uzsu.example` });
  const deps: PeopleFactsDeps = {
    linear: new WorkspaceLinearClient([{ label: 'DE_OPS', client: linear }]),
    access: { owner: OWNER, leaders: [{ telegramId: LEADER, country: 'DE' }], exec: [OWNER, LEADER, EXEC, SECOND_EXEC] },
    people: new People([person('owner', OWNER), person('leader', LEADER), person('exec', EXEC), person('second', SECOND_EXEC), ...(listed ? [person('bek', MEMBER)] : [])]),
    store,
  };
  const removal = (asker: number, team = 'ev', target = 'bek') => accountRight(deps, asker, { kind: 'remove', membershipId: `DE_OPS:${team}/${target}` }, `DE_OPS:${target}`).then(({ right }) => right);
  const suspension = (asker: number, target = 'bek') => accountRight(deps, asker, { kind: 'suspend' }, `DE_OPS:${target}`).then(({ right }) => right);
  return { linear, store, deps, removal, suspension };
}

const ALLOWED = { allowed: true };
const refused = (reason: string) => ({ allowed: false, reason });

describe('accountRight', () => {
  it("reads an exec's teams anew each time", async () => {
    const { linear, removal } = await world();

    expect(await removal(EXEC)).toEqual(ALLOWED);
    linear.members.ev = ['bek'];
    expect(await removal(EXEC)).toEqual(refused('foreign_team'));
  });

  it("reads all teams of the person anew before an exec closes a workspace", async () => {
    const { linear, suspension } = await world();

    expect(await suspension(EXEC)).toEqual(refused('not_all_own_teams'));
    linear.members.tl = [];
    expect(await suspension(EXEC)).toEqual(ALLOWED);
  });

  it('gives an exec with a suspended account no teams', async () => {
    const { linear, removal } = await world();
    linear.inactive.push('exec');

    expect(await removal(EXEC)).toEqual(refused('foreign_team'));
  });

  it('takes the ranks of people.json by address, whatever its case', async () => {
    const { linear, suspension } = await world();
    linear.members.ev = ['exec', 'second', 'leader', 'owner'];

    expect(await suspension(EXEC, 'second')).toEqual(refused('same_rank'));
    expect(await suspension(EXEC, 'leader')).toEqual(refused('higher_rank'));
    expect(await suspension(LEADER, 'second')).toEqual(ALLOWED);
    expect(await suspension(LEADER, 'owner')).toEqual(refused('owner'));
  });

  it.each<[string, Partial<RegisterPerson> | null, object]>([
    ['a Telegram id of no rank', {}, ALLOWED],
    ['a Telegram id of no rank whose address the owner wrote', { emailBy: OWNER }, ALLOWED],
    ['a Telegram id of no rank whose address the owner wrote and the asker edited since', { emailBy: OWNER, updatedBy: EXEC }, ALLOWED],
    ['a Telegram id of no rank whose address the asker wrote', { emailBy: EXEC, updatedBy: OWNER }, refused('unknown_rank')],
    ['a Telegram id of no rank whose address an unknown writer wrote', { emailBy: 0, updatedBy: OWNER }, refused('unknown_rank')],
    ['another address and a Telegram id of no rank, but the Linear id, which followed an address written earlier', { email: 'corrected@uzsu.example', emailBy: OWNER, linearId: 'DE_OPS:bek' }, refused('unknown_rank')],
    ['the Telegram id of a leader', { telegramId: LEADER }, refused('higher_rank')],
    ['no Telegram id', { telegramId: null }, refused('unknown_rank')],
    ['the Telegram id of a leader attached by username', { telegramId: LEADER, telegramIdByUsername: true }, refused('unknown_rank')],
    ['no entry at all', null, refused('unknown_rank')],
    ['another address, but the Linear id', { email: 'old@uzsu.example', telegramId: LEADER, linearId: 'DE_OPS:bek' }, refused('higher_rank')],
  ])('ranks a person people.json does not know by the register entry with %s', async (_what, entry, outcome) => {
    const { removal } = await world(entry, false);

    expect(await removal(EXEC)).toEqual(outcome);
  });

  it('takes the higher rank when the address and the Linear id lead to two entries', async () => {
    const { store, removal } = await world();
    await store.insertRegisterPerson({ name: 'Second N.', telegramId: SECOND_EXEC, linearId: 'DE_OPS:bek', source: 'card', now: NOW });

    expect(await removal(EXEC)).toEqual(refused('same_rank'));
  });

  it('raises the rank people.json gives by a register entry, and never lowers it', async () => {
    const raised = await world({ telegramId: SECOND_EXEC });
    expect(await raised.removal(EXEC)).toEqual(refused('same_rank'));

    const { linear, suspension } = await world({ email: 'leader@uzsu.example' });
    linear.members.ev = ['exec', 'leader'];
    expect(await suspension(EXEC, 'leader')).toEqual(refused('higher_rank'));
  });

  it('refuses an exec to close a workspace whose plan can hide teams from Rais, and only that', async () => {
    const { linear, suspension, removal } = await world();
    linear.freePlan = false;

    expect(await removal(EXEC)).toEqual(ALLOWED);
    linear.members.tl = [];
    expect(await suspension(EXEC)).toEqual(refused('hidden_teams'));
    expect(await suspension(LEADER)).toEqual(ALLOWED);
    linear.freePlan = true;
    expect(await suspension(EXEC)).toEqual(ALLOWED);
  });

  it('gives no right for a title, a department or a team name', async () => {
    const { linear, removal } = await world({ role: 'President', team: 'Top Leadership', country: 'DE' });
    linear.members.ev = ['exec', 'bek', 'second'];

    expect(await removal(MEMBER, 'ev', 'second')).toEqual(refused('not_allowed'));
    linear.members.tl = ['exec', 'bek', 'second'];
    expect(await removal(EXEC, 'tl', 'second')).toEqual(refused('same_rank'));
    // Nor does a title protect the person: the rank comes from the access register alone.
    expect(await removal(EXEC)).toEqual(ALLOWED);
  });

  it('finds the account of an exec outside people.json by the Linear link of their own entry, never by its address', async () => {
    const outside = async (over: Partial<RegisterPerson>) => {
      const { linear, store, deps } = await world();
      // The asker's address in the register is that of an account in the team; their own account is in no team.
      linear.users.push({ id: 'mine', name: 'Mine', email: 'mine@uzsu.example' });
      const own = (await store.findRegisterPersonByContact({ telegramId: EXEC }))!;
      store.register.set(own.id, { ...own, email: 'exec@uzsu.example', linearId: 'DE_OPS:mine', ...over });
      const facts: PeopleFactsDeps = { ...deps, people: new People(deps.people.all.filter(({ telegramId }) => telegramId !== EXEC)) };
      const removal = async () => (await accountRight(facts, EXEC, { kind: 'remove', membershipId: 'DE_OPS:ev/bek' }, 'DE_OPS:bek')).right;
      return { linear, facts, removal };
    };

    const linked = await outside({});
    expect(await linked.removal()).toEqual(refused('foreign_team'));
    linked.linear.members.ev = ['mine', 'bek'];
    expect(await linked.removal()).toEqual(ALLOWED);

    // A link to another workspace leads here by the address that account has in Linear, while it is active there.
    const home = new FakeLinear({ teams: [], users: [{ id: 'home', name: 'Mine', email: 'mine@uzsu.example' }], members: {}, inactive: [] });
    const abroad = await outside({ linearId: 'DE_IT:home' });
    abroad.linear.members.ev = ['mine', 'bek'];
    abroad.facts.linear = new WorkspaceLinearClient([{ label: 'DE_IT', client: home }, { label: 'DE_OPS', client: abroad.linear }]);
    expect(await abroad.removal()).toEqual(ALLOWED);
    home.inactive.push('home');
    expect(await abroad.removal()).toEqual(refused('foreign_team'));

    const unlinked = await outside({ linearId: null });
    unlinked.linear.members.ev = ['mine', 'exec', 'bek'];
    expect(await unlinked.removal()).toEqual(refused('foreign_team'));
  });

  it("knows the asker's own account by its Linear id and by the Telegram id of the register", async () => {
    const byAccount = await world();
    byAccount.linear.members.tl = ['exec'];
    expect(await byAccount.removal(EXEC, 'ev', 'exec')).toEqual(refused('self'));

    const secondAccount = await world({ telegramId: EXEC, country: 'DE' });
    expect(await secondAccount.removal(EXEC)).toEqual(refused('self'));
  });

  it("protects Rais's own account by the id Linear gives for the key", async () => {
    const { linear, suspension } = await world();

    expect(await suspension(OWNER)).toEqual(ALLOWED);
    linear.viewerId = 'bek';
    expect(await suspension(OWNER)).toEqual(refused('rais'));
  });

  it('counts neither applications nor suspended accounts as people who stay active', async () => {
    const { linear, suspension } = await world();
    linear.users.push({ id: 'bot', name: 'Bot', email: 'bot@uzsu.example', app: true });
    linear.inactive.push('owner', 'leader', 'exec');

    expect(await suspension(OWNER)).toEqual(ALLOWED);
    linear.inactive.push('second');
    expect(await suspension(OWNER)).toEqual(refused('last_active'));
  });

  it('hands out the account it decided on, and null for one that is gone', async () => {
    const { linear, deps } = await world();

    expect(await accountRight(deps, OWNER, { kind: 'reactivate' }, 'DE_OPS:bek')).toMatchObject({ right: refused('already_active'), account: { id: 'DE_OPS:bek', email: 'bek@uzsu.example' } });
    linear.users.splice(0);
    expect(await accountRight(deps, OWNER, { kind: 'suspend' }, 'DE_OPS:bek')).toEqual({ right: refused('gone'), account: null });
  });

  it('decides nothing when a read fails', async () => {
    const { linear, suspension } = await world();
    linear.failNext = new LinearError('Linear could not be reached', 'NETWORK');

    await expect(suspension(OWNER)).rejects.toMatchObject({ code: 'NETWORK' });
  });
});

describe('inviteCancelRight', () => {
  const INVITE = { id: 'DE_OPS:invite/new@uzsu.example', email: 'new@uzsu.example' };

  it('lets a leader cancel an open invite in the own country, not an exec', async () => {
    const { deps } = await world();

    expect(await inviteCancelRight(deps, LEADER, INVITE)).toEqual(ALLOWED);
    expect(await inviteCancelRight(deps, EXEC, INVITE)).toEqual(refused('not_allowed'));
  });

  it('refuses once this invite is closed, also when a newer one for the address is open', async () => {
    const { linear, deps } = await world();

    expect(await inviteCancelRight(deps, OWNER, { ...INVITE, id: 'DE_OPS:invite/older' })).toEqual(refused('gone'));
    linear.pendingInvites.splice(0);
    expect(await inviteCancelRight(deps, OWNER, INVITE)).toEqual(refused('gone'));
  });
});

describe('inviteRight', () => {
  it.each<[string, Partial<RegisterPerson>, object]>([
    ['the own country', { country: 'DE' }, ALLOWED],
    ['the other country', { country: 'UK' }, refused('other_country')],
    ['Global', { country: 'Global' }, refused('other_country')],
    ['no country', { country: null }, refused('other_country')],
    ['the own country, but a Telegram id attached by username', { country: 'DE', telegramIdByUsername: true }, refused('other_country')],
  ])('goes by the register entry of the exec, here with %s', async (_what, entry, outcome) => {
    const { store, deps } = await world();
    const own = (await store.findRegisterPersonByContact({ telegramId: EXEC }))!;
    store.register.set(own.id, { ...own, ...entry });

    expect(await inviteRight(deps, EXEC, 'DE_OPS', null)).toEqual(outcome);
  });

  it('never takes the country from Structure roles, which follow a name the exec can change', async () => {
    const { store, deps } = await world();
    const own = (await store.findRegisterPersonByContact({ telegramId: EXEC }))!;
    store.register.set(own.id, { ...own, country: null });
    await store.replaceStructureRoles('DE', [{ name: 'Exec', branch: 'UK', team: 'operations', role: 'Head', level: 'head-of-office', toConfirm: false }], NOW, NOW);

    expect(await inviteRight(deps, EXEC, 'UK_OPS', null)).toEqual(refused('other_country'));
  });

  it.each<[string, { email: string; userId: string | null }, object]>([
    ['the address of people.json, whatever its case', { email: 'Exec@uzsu.example', userId: null }, refused('own_account')],
    ['the address of the own register entry', { email: 'exec.private@uzsu.example', userId: null }, refused('own_account')],
    ['the Linear id of the own register entry', { email: 'exec.old@uzsu.example', userId: 'DE_OPS:exec-old' }, refused('own_account')],
    ['neither', { email: 'bek@uzsu.example', userId: 'DE_OPS:bek' }, ALLOWED],
  ])('knows the own account of an exec by %s', async (_what, person, outcome) => {
    const { store, deps } = await world();
    const own = (await store.findRegisterPersonByContact({ telegramId: EXEC }))!;
    store.register.set(own.id, { ...own, email: 'exec.private@uzsu.example', linearId: 'DE_OPS:exec-old' });

    expect(await inviteRight(deps, EXEC, 'DE_OPS', person)).toEqual(outcome);
  });

  it('refuses an exec who has no register entry, and a workspace without a label', async () => {
    const { deps } = await world();

    expect(await inviteRight(deps, SECOND_EXEC, 'DE_OPS', null)).toEqual(refused('other_country'));
    expect(await inviteRight(deps, EXEC, null, null)).toEqual(refused('other_country'));
  });

  it("goes by the leader's entry in the access register, whatever the people register says", async () => {
    const { store, deps } = await world();
    await store.insertRegisterPerson({ name: 'Leader', telegramId: LEADER, country: 'UK', source: 'card', now: NOW });

    expect(await inviteRight(deps, LEADER, 'DE_OPS', null)).toEqual(ALLOWED);
    expect(await inviteRight(deps, LEADER, 'UK_OPS', null)).toEqual(refused('other_country'));
  });
});
