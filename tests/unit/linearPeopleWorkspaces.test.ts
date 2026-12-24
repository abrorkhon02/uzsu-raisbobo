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
});
