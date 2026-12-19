import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { inviteStatus } from '../../src/copy';
import { LinearError, type LinearProject, type LinearUser, type LinearView } from '../../src/linear/types';
import { cardResultText, type ActionPayload } from '../../src/tools/actions';
import { MEMBER_TOOL_REFUSAL, OFFICER_TOOL_REFUSAL } from '../../src/tools/runner';
import { FakeLinear, TEAMS, USERS } from '../helpers/fakeLinear';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const OFFICER = TG.member;
const OFFICER_USER: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };
const MALIKA: LinearUser = { id: 'lu-malika', name: 'Malika Linear', email: 'malika@example.test' };
const NEW_EMAIL = 'newcomer@example.test';

const OPS = TEAMS[0]!;
const IT = TEAMS[1]!;

const PROJECTS: LinearProject[] = [
  {
    id: 'proj-hall',
    name: 'Winter hall',
    status: 'In Progress',
    statusType: 'started',
    leadName: 'Amina K.',
    targetDate: '2026-12-20',
    progress: 40,
    teams: [OPS],
    url: 'https://linear.app/example/project/winter-hall',
    description: 'Plan the hall for the winter meetup.',
    milestones: [{ name: 'Book venue', targetDate: '2026-11-30' }, { name: 'Send invites', targetDate: null }],
  },
  {
    id: 'proj-domain',
    name: 'Domain move',
    status: 'Planned',
    statusType: 'planned',
    leadName: null,
    targetDate: null,
    progress: 0,
    teams: [IT],
    url: 'https://linear.app/example/project/domain-move',
    description: 'Move the domain.',
  },
];

const VIEWS: LinearView[] = [
  { id: 'view-ops', name: 'Ops board', description: 'Everything open in Operations', ownerName: 'Amina K.', shared: true, teamId: 'team-ops', url: 'https://linear.app/example/view/ops-board' },
  { id: 'view-it', name: 'IT backlog', description: null, ownerName: 'Bek N.', shared: false, teamId: 'team-it', url: 'https://linear.app/example/view/it-backlog' },
  { id: 'view-all', name: 'Company roadmap', description: null, ownerName: null, shared: true, teamId: null, url: 'https://linear.app/example/view/roadmap' },
];

function register(): AccessRegister {
  return {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
      { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
}

/** OPS holds Amina and the officer Olim, IT holds Bek and the bot; Malika has an account but no team; Gone is deactivated in OPS. */
async function setup(): Promise<{ h: Harness; linear: FakeLinear }> {
  const gone: LinearUser = { id: 'lu-gone', name: 'Gone Linear', email: 'gone@example.test' };
  const linear = new FakeLinear({
    users: [...USERS, OFFICER_USER, MALIKA, gone],
    members: { 'team-ops': ['lu-amina', 'lu-olim', 'lu-gone'], 'team-it': ['lu-bek', 'lu-bot'] },
    projects: PROJECTS,
    projectMembers: { 'proj-hall': ['lu-amina', 'lu-olim'] },
    views: VIEWS,
    inactive: ['lu-gone'],
  });
  const h = await createHarness({ register: register(), linearClient: linear });
  await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: OFFICER_USER.id, source: 'card', now: h.now.value });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return { h, linear };
}

type Asker = 'exec' | 'execPrivate' | 'officer';

async function ask(h: Harness, who: Asker, ...calls: { name: string; input: unknown }[]): Promise<void> {
  h.model.script(calls.length === 1 ? tool(calls[0]!.name, calls[0]!.input) : tools(...calls), text('Done.'));
  if (who === 'execPrivate') await h.send(privateText(TG.amina, 'please'));
  else await h.send(groupText(who === 'exec' ? TG.amina : OFFICER, GROUP_ID, `${BOT_MENTION} please`));
}

const toolNames = (h: Harness, index: number): string[] => ((h.model.requests[index]!.tools ?? []) as { name?: string }[]).map((entry) => entry.name ?? '');
const result = (h: Harness, request: number): unknown => JSON.parse(h.model.toolResults(request)[0]!.content as string);
const errorOf = (h: Harness, request: number): string => (result(h, request) as { error: string }).error;

const READS = ['list_team_members', 'list_projects', 'get_project', 'list_views'];

describe('exec reads of members, projects and views', () => {
  it('lists the members of a team with their active flag and no email', async () => {
    const { h } = await setup();
    await ask(h, 'exec', { name: 'list_team_members', input: { team: 'OPS' } });

    expect(toolNames(h, 0)).toEqual(expect.arrayContaining([...READS, 'linear_invite']));
    expect(result(h, 1)).toEqual({
      team: 'Operations',
      members: [
        { name: 'Amina', active: true },
        { name: 'Olim Linear', active: true },
        { name: 'Gone Linear', active: false },
      ],
    });
    expect(h.model.toolResults(1)[0]!.content as string).not.toContain('@');
  });

  it('lists projects of all teams, filters by team, words and status, and reads one with its members and milestones', async () => {
    const { h } = await setup();
    await ask(h, 'exec', { name: 'list_projects', input: {} }, { name: 'list_projects', input: { team: 'IT' } });
    const all = (result(h, 1) as { projects: { name: string }[] }).projects;
    expect(all.map((project) => project.name)).toEqual(['Winter hall', 'Domain move']);
    expect(all[0]).toEqual({
      name: 'Winter hall',
      status: 'In Progress',
      lead: 'Amina K.',
      target_date: '2026-12-20',
      progress_percent: 40,
      teams: ['Operations'],
      url: 'https://linear.app/example/project/winter-hall',
    });
    expect((JSON.parse(h.model.toolResults(1)[1]!.content as string) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Domain move']);

    await ask(h, 'exec', { name: 'list_projects', input: { state: 'planned' } }, { name: 'list_projects', input: { query: 'hall' } });
    expect((result(h, 3) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Domain move']);
    expect((JSON.parse(h.model.toolResults(3)[1]!.content as string) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall']);

    await ask(h, 'exec', { name: 'get_project', input: { project: 'winter hall' } });
    expect(result(h, 5)).toMatchObject({
      name: 'Winter hall',
      members: ['Amina', 'Olim Linear'],
      milestones: [{ name: 'Book venue', target_date: '2026-11-30' }, { name: 'Send invites' }],
      description: 'Plan the hall for the winter meetup.',
    });
    expect(h.model.toolResults(5)[0]!.content as string).not.toContain('@');
  });

  it('lists the saved views, of one team or of all', async () => {
    const { h } = await setup();
    await ask(h, 'exec', { name: 'list_views', input: {} }, { name: 'list_views', input: { team: 'IT' } });

    const all = (result(h, 1) as { views: { name: string; team?: string; shared: boolean }[] }).views;
    expect(all.map((view) => view.name)).toEqual(['Ops board', 'IT backlog', 'Company roadmap']);
    expect(all[0]).toEqual({ name: 'Ops board', description: 'Everything open in Operations', owner: 'Amina K.', shared: true, team: 'Operations', url: 'https://linear.app/example/view/ops-board' });
    expect((JSON.parse(h.model.toolResults(1)[1]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['IT backlog']);
  });
});

describe('officer reads of members, projects and views are scoped to their teams', () => {
  it('shows an own team and answers another team as not theirs', async () => {
    const { h } = await setup();
    await ask(h, 'officer', { name: 'list_team_members', input: { team: 'OPS' } }, { name: 'list_team_members', input: { team: 'IT' } });

    expect((result(h, 1) as { members: unknown[] }).members).toHaveLength(3);
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toEqual({ error: '"IT" is not one of your teams; yours: OPS' });
  });

  it('lists only the projects of own teams and answers an out-of-scope project as not found', async () => {
    const { h, linear } = await setup();
    await ask(h, 'officer', { name: 'list_projects', input: {} }, { name: 'get_project', input: { project: 'Domain move' } }, { name: 'get_project', input: { project: 'Winter hall' } });

    expect((result(h, 1) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall']);
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toEqual({ error: 'no project "Domain move"; call list_projects for the names' });
    expect((JSON.parse(h.model.toolResults(1)[2]!.content as string) as { name: string }).name).toBe('Winter hall');
    // The other team's project was never read in full.
    expect(linear.reads.filter((read) => read === 'getProject')).toHaveLength(1);
  });

  it('refuses a project list of another team and lists only own-team views, never a workspace-wide one', async () => {
    const { h } = await setup();
    await ask(h, 'officer', { name: 'list_projects', input: { team: 'IT' } }, { name: 'list_views', input: {} }, { name: 'list_views', input: { team: 'IT' } });

    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toEqual({ error: '"IT" is not one of your teams; yours: OPS' });
    expect((JSON.parse(h.model.toolResults(1)[1]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['Ops board']);
    expect(JSON.parse(h.model.toolResults(1)[2]!.content as string)).toEqual({ error: '"IT" is not one of your teams; yours: OPS' });
  });

  it('offers the read tools but never the invite tool, and refuses the invite tool if it is called', async () => {
    const { h, linear } = await setup();
    await ask(h, 'officer', { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });

    expect(toolNames(h, 0)).toEqual(expect.arrayContaining(READS));
    expect(toolNames(h, 0)).not.toContain('linear_invite');
    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_TOOL_REFUSAL }) });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });
});

describe('a member never gets the Linear people tools', () => {
  it('is offered none and is refused each of them without touching Linear', async () => {
    const { h, linear } = await setup();
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    const outsider = TG.member;
    h.model.script(tools(...[...READS, 'linear_invite'].map((name) => ({ name, input: { team: 'OPS', project: 'Winter hall', person: MALIKA.email } }))), text('Nothing.'));
    await h.send(privateText(outsider, 'show me'));

    // Only three tool calls of one response run; each is refused like any other Linear tool.
    for (const outcome of h.model.toolResults(1).slice(0, 3)) expect(outcome.content).toBe(JSON.stringify({ error: MEMBER_TOOL_REFUSAL }));
    expect(toolNames(h, 0).filter((name) => [...READS, 'linear_invite'].includes(name))).toEqual([]);
    expect(linear.reads).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });
});

describe('linear_invite', () => {
  it('adds an existing user to a team on a card only an exec presses, with no email on the card', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });

    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    expect(card.text).toBe('Add in Linear\n\nMalika Linear\nTeam: Operations');
    expect(linear.mutations).toEqual([]);

    // An officer in the same group cannot press it, and nothing changes.
    await h.press(OFFICER, card, '✅ Do it');
    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).buttons.map((button) => button.text)).toContain('✅ Do it');

    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([{ method: 'addTeamMember', args: ['team-ops', 'lu-malika'] }]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('Added Malika Linear to team Operations.');
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'done' }]);
  });

  it('adds an existing user to a project keeping the others, and to a team and project on one card', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });

    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    expect(card.text).toBe('Add in Linear\n\nMalika Linear\nTeam: Operations\nProject: Winter hall');
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([
      { method: 'addTeamMember', args: ['team-ops', 'lu-malika'] },
      { method: 'addProjectMember', args: ['proj-hall', 'lu-malika'] },
    ]);
    expect(linear.projectMembers['proj-hall']).toEqual(['lu-amina', 'lu-olim', 'lu-malika']);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('Added Malika Linear to team Operations and project Winter hall.');
  });

  it('invites a new email to the workspace into the team, masks the address on a group card and shows it in private', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS', role: 'guest' } });
    const groupCard = h.tg.cardsIn(GROUP_ID)[0]!;
    expect(groupCard.text).toBe('Invite to Linear\n\nn***[@]example[.]test\nTeam: Operations\nRole: guest');
    expect(groupCard.text).not.toContain('newcomer');

    await h.press(TG.amina, groupCard, '✅ Do it');
    expect(linear.mutations).toEqual([{ method: 'inviteToWorkspace', args: [{ email: NEW_EMAIL, role: 'guest', teamId: 'team-ops' }] }]);
    const done = h.tg.message(GROUP_ID, groupCard.messageId).text;
    expect(done).toBe('Invited n***[@]example[.]test to team Operations.');

    await ask(h, 'execPrivate', { name: 'linear_invite', input: { person: NEW_EMAIL } });
    const privateCard = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(privateCard.text).toContain('newcomer');
    expect(privateCard.text).toContain('Role: member');
  });

  it('invites a new email to the only workspace when no team is named', async () => {
    const { h, linear } = await setup();
    await ask(h, 'execPrivate', { name: 'linear_invite', input: { person: NEW_EMAIL } });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, '✅ Do it');

    expect(linear.mutations).toEqual([{ method: 'inviteToWorkspace', args: [{ email: NEW_EMAIL, role: 'member' }] }]);
  });

  it('refuses a project for a person with no account yet, and a person with an account but no target', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: NEW_EMAIL, project: 'Winter hall' } }, { name: 'linear_invite', input: { person: MALIKA.email } });

    expect(errorOf(h, 1)).toContain('Invite them to the team first');
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toMatchObject({ error: expect.stringContaining('already has a Linear account') as string });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });

  it('resolves a register name to the register email', async () => {
    const { h, linear } = await setup();
    await h.rawStore.insertRegisterPerson({ name: 'Malika Yusupova', email: MALIKA.email, source: 'card', now: h.now.value });
    await ask(h, 'exec', { name: 'linear_invite', input: { person: 'Malika Yusupova', team: 'OPS' } });
    await h.press(TG.amina, h.tg.cardsIn(GROUP_ID)[0]!, '✅ Do it');

    expect(linear.mutations).toEqual([{ method: 'addTeamMember', args: ['team-ops', 'lu-malika'] }]);
    expect(h.tg.message(GROUP_ID, h.tg.cardsIn(GROUP_ID)[0]!.messageId).text).toBe('Added Malika Yusupova to team Operations.');
  });

  it('is idempotent: a person already in the team gets no card, and one who joined while the card waited changes nothing', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: 'amina@uzsu.example', team: 'OPS' } });
    expect(result(h, 1)).toEqual({ status: 'already_member', message: 'Amina K. is already in team Operations. Nothing changed.' });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);

    await ask(h, 'exec', { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    linear.members['team-ops']!.push('lu-malika');
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.members['team-ops']!.filter((id) => id === 'lu-malika')).toHaveLength(1);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('Malika Linear is already in team Operations. Nothing changed.');
  });

  it('shows the fixed line for a key without admin rights and nothing else from Linear', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    linear.failNext = new LinearError('Linear returned GraphQL errors', 'FORBIDDEN');

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe(`n***[@]example[.]test: ${inviteStatus.noAdmin(null)}`);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'failed' }]);
  });

  it('names the workspace in the no-admin line', () => {
    const payload: ActionPayload = { kind: 'linear_invite', askerName: 'Amina', email: NEW_EMAIL, userId: null, personLabel: 'n***@example.test', workspace: 'DE', teamId: 'DE:t', teamName: 'Ops', projectId: null, projectName: null, role: 'member' };
    expect(cardResultText(payload, 'failed', undefined, undefined, 'no_admin')).toBe("n***@example.test: ⚠️ Rais's Linear key in DE cannot invite people. A workspace admin needs to give Rais an admin key.");
  });

  it('does not run when the asker lost exec access before the press, and logs no email', async () => {
    const { h, linear } = await setup();
    await ask(h, 'exec', { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    h.revoke(TG.amina);

    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    const logged = h.logs.join('');
    expect(logged).not.toContain(NEW_EMAIL);
    expect(logged).not.toContain(MALIKA.email);
  });

  it('writes no email into the logs of a full invite', async () => {
    const { h } = await setup();
    await ask(h, 'execPrivate', { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, '✅ Do it');

    expect(h.logs.join('')).not.toContain('newcomer');
    expect(h.logs.join('')).toContain('linear_invite_proposed');
  });
});
