import { describe, expect, it } from 'vitest';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { FakeLinear } from '../helpers/fakeLinear';

const de = new FakeLinear({
  teams: [{ id: 'team-1', key: 'DE', name: 'Germany' }],
  projects: [{ id: 'p-1', name: 'Hall', status: 'Started', statusType: 'started', leadName: null, targetDate: null, progress: 10, teams: [{ id: 'team-1', key: 'DE', name: 'Germany' }], url: 'https://linear.app/de/p', description: null }],
  users: [{ id: 'u-1', name: 'Amina', email: 'amina@example.test' }],
  members: { 'team-1': [] },
});
const uk = new FakeLinear({ teams: [{ id: 'team-1', key: 'UK', name: 'UK' }], users: [], members: { 'team-1': [] } });
const composite = new WorkspaceLinearClient([
  { label: 'DE', client: de },
  { label: 'UK', client: uk },
]);

describe('the composite client routes the people tools by workspace', () => {
  it('prefixes project ids and team ids, and sends an add to the workspace that owns the team', async () => {
    const projects = await composite.listProjects({ limit: 50 });
    expect(projects.map((project) => [project.id, project.teams[0]!.id])).toEqual([['DE:p-1', 'DE:team-1']]);

    expect(await composite.addTeamMember('DE:team-1', 'email:amina@example.test')).toBe('added');
    expect(await composite.addProjectMember('DE:p-1', 'email:amina@example.test')).toEqual({ outcome: 'added', dropped: [] });
    expect(de.mutations.map((mutation) => [mutation.method, mutation.args])).toEqual([
      ['addTeamMember', ['team-1', 'u-1']],
      ['addProjectMember', ['p-1', 'u-1']],
    ]);
    expect(uk.mutations).toEqual([]);
  });

  it('refuses an add for a person who has no account in that workspace', async () => {
    await expect(composite.addTeamMember('UK:team-1', 'email:amina@example.test')).rejects.toMatchObject({ code: 'user_not_in_workspace' });
  });

  it('reads the plan of the workspace the invite is for', async () => {
    uk.freePlan = true;
    expect(await Promise.all([composite.onFreePlan({ teamId: 'UK:team-1' }), composite.onFreePlan({ workspace: 'uk' }), composite.onFreePlan({ teamId: 'DE:team-1' })])).toEqual([true, true, false]);
    await expect(composite.onFreePlan({})).rejects.toMatchObject({ code: 'unknown_workspace' });
  });

  it('invites by the workspace of the team, by label, and refuses an unnamed workspace when there are two', async () => {
    await composite.inviteToWorkspace({ email: 'new@example.test', role: 'member', teamId: 'UK:team-1' });
    await composite.inviteToWorkspace({ email: 'new@example.test', role: 'guest', workspace: 'de' });
    expect(uk.mutations).toEqual([{ method: 'inviteToWorkspace', args: [{ email: 'new@example.test', role: 'member', teamId: 'team-1' }] }]);
    expect(de.mutations.at(-1)).toEqual({ method: 'inviteToWorkspace', args: [{ email: 'new@example.test', role: 'guest' }] });
    await expect(composite.inviteToWorkspace({ email: 'x@example.test', role: 'member' })).rejects.toMatchObject({ code: 'unknown_workspace' });
  });

  it('reads an account and sends each change of access in the workspace its id names, with every id prefixed', async () => {
    const one = { id: 'team-1', key: 'ONE', name: 'One' };
    const users = [{ id: 'u-1', name: 'Bek', email: 'bek@example.test' }];
    const [a, b] = [new FakeLinear({ teams: [one], users: [...users], pendingInvites: ['new@example.test'] }), new FakeLinear({ teams: [one], users: [...users], pendingInvites: ['new@example.test'] })];
    const both = new WorkspaceLinearClient([
      { label: 'DE_IT', client: a },
      { label: 'UK_OPS', client: b },
    ]);
    const yes = () => Promise.resolve(true);

    const bek = { id: 'UK_OPS:u-1', name: 'Bek', email: 'bek@example.test', active: true, invited: false, inviteOpen: false, app: false, memberships: [{ id: 'UK_OPS:team-1/u-1', team: { ...one, id: 'UK_OPS:team-1' } }] };
    expect(await both.accountByEmail('bek@example.test', 'uk_ops')).toEqual(bek);
    expect(await both.account('UK_OPS:u-1')).toEqual(bek);
    expect(await both.workspacePeople('UK_OPS')).toEqual({ viewerId: 'UK_OPS:lu-bot', active: [{ id: 'UK_OPS:u-1', name: 'Bek', email: 'bek@example.test' }] });
    expect(await both.openInvites('new@example.test', 'UK_OPS')).toEqual([{ id: 'UK_OPS:invite/new@example.test', email: 'new@example.test' }]);

    await both.suspendAccount('UK_OPS:u-1', yes);
    // Asked again at once: the suspension shows, so no answer came out of the ten-minute cache of addresses.
    expect(await both.accountByEmail('bek@example.test', 'UK_OPS')).toMatchObject({ active: false });
    await both.reactivateAccount('UK_OPS:u-1', yes);
    await both.removeTeamMembership('UK_OPS:team-1/u-1', yes);
    await both.cancelInvite('UK_OPS:invite/new@example.test', yes);
    await expect(both.suspendAccount('UK_OPS:u-1', () => Promise.resolve(false))).rejects.toMatchObject({ code: 'ACCESS_LAPSED' });

    expect(b.mutations).toEqual([
      { method: 'suspendAccount', args: ['u-1'] },
      { method: 'reactivateAccount', args: ['u-1'] },
      { method: 'removeTeamMembership', args: ['team-1/u-1'] },
      { method: 'cancelInvite', args: ['invite/new@example.test'] },
    ]);
    expect(a.mutations).toEqual([]);
    await expect(both.accountByEmail('bek@example.test')).rejects.toMatchObject({ code: 'unknown_workspace' });
  });
});
