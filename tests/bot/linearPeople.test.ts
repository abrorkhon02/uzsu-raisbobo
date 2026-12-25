import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import type { Transcriber } from '../../src/model/transcribe';
import { LinearError, type LinearProject, type LinearUser, type LinearView } from '../../src/linear/types';
import { cardResultText, type ActionPayload } from '../../src/tools/actions';
import { guestAsked, INVITE_NOT_TYPED, INVITE_PRIVATE_ONLY, INVITE_UNTRUSTED_TURN, LINEAR_LISTS_PRIVATE, MEMBER_TOOL_REFUSAL, OFFICER_TOOL_REFUSAL } from '../../src/tools/runner';
import { FakeLinear, TEAMS, USERS } from '../helpers/fakeLinear';
import { contextOf } from '../helpers/context';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_INFO, BOT_MENTION, documentMessage, groupText, photoMessage, privateChat, privateText, videoMessage, voiceMessage } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const OFFICER = TG.member;
const OFFICER_USER: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };
const MALIKA: LinearUser = { id: 'lu-malika', name: 'Malika Linear', email: 'malika@example.test' };
const NEW_EMAIL = 'newcomer@example.test';
/** An address no register entry holds. */
const STRANGER = 'stranger' + '@' + 'example.test';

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

/** The exec group lists both Linear teams unless a test names others, or none (null). */
function register(linearTeams: string[] | null): AccessRegister {
  return {
    on: true,
    groups: [
      { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', ...(linearTeams === null ? {} : { linearTeams }) },
      { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
    ],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
}

/**
 * OPS holds Amina and the officer Olim, IT holds Bek and the bot; Malika has an account but no team; Gone is deactivated
 * in OPS. The register holds Malika and the newcomer by address.
 */
async function setup(options: { linearTeams?: string[] | null; transcribe?: Transcriber } = {}): Promise<{ h: Harness; linear: FakeLinear }> {
  const gone: LinearUser = { id: 'lu-gone', name: 'Gone Linear', email: 'gone@example.test' };
  const linear = new FakeLinear({
    users: [...USERS, OFFICER_USER, MALIKA, gone],
    members: { 'team-ops': ['lu-amina', 'lu-olim', 'lu-gone'], 'team-it': ['lu-bek', 'lu-bot'] },
    projects: [...PROJECTS],
    projectMembers: { 'proj-hall': ['lu-amina', 'lu-olim'] },
    views: [...VIEWS],
    inactive: ['lu-gone'],
  });
  const h = await createHarness({ register: register(options.linearTeams === undefined ? ['OPS', 'IT'] : options.linearTeams), linearClient: linear, ...(options.transcribe ? { transcribe: options.transcribe } : {}) });
  await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: OFFICER_USER.id, source: 'card', now: h.now.value });
  await h.rawStore.insertRegisterPerson({ name: 'Malika Yusupova', email: MALIKA.email, source: 'card', now: h.now.value });
  await h.rawStore.insertRegisterPerson({ name: 'Newcomer Test', email: NEW_EMAIL, source: 'card', now: h.now.value });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return { h, linear };
}

type Asker = 'exec' | 'execPrivate' | 'officer';

async function ask(h: Harness, who: Asker, ...calls: { name: string; input: unknown }[]): Promise<void> {
  await say(h, who, 'please', ...calls);
}

/** The asker writes `said`, and the model answers it with `calls`. */
async function say(h: Harness, who: Asker, said: string, ...calls: { name: string; input: unknown }[]): Promise<void> {
  h.model.script(calls.length === 1 ? tool(calls[0]!.name, calls[0]!.input) : tools(...calls), text('Done.'));
  if (who === 'execPrivate') await h.send(privateText(TG.amina, said));
  else await h.send(groupText(who === 'exec' ? TG.amina : OFFICER, GROUP_ID, `${BOT_MENTION} ${said}`));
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
      target_date: '20 Dec 2026',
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
      milestones: [{ name: 'Book venue', target_date: '30 Nov 2026' }, { name: 'Send invites' }],
      description: 'Plan the hall for the winter meetup.',
    });
    expect(h.model.toolResults(5)[0]!.content as string).not.toContain('@');
  });

  it('lists the saved views, of one team or of all', async () => {
    const { h } = await setup();
    await ask(h, 'execPrivate', { name: 'list_views', input: {} }, { name: 'list_views', input: { team: 'IT' } });

    const all = (result(h, 1) as { views: { name: string; team?: string; shared: boolean }[] }).views;
    expect(all.map((view) => view.name)).toEqual(['Ops board', 'IT backlog', 'Company roadmap']);
    expect(all[0]).toEqual({ name: 'Ops board', description: 'Everything open in Operations', owner: 'Amina K.', shared: true, team: 'Operations', url: 'https://linear.app/example/view/ops-board' });
    expect((JSON.parse(h.model.toolResults(1)[1]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['IT backlog']);
  });
});

describe('what the model is told about keeping things', () => {
  const systemOf = (h: Harness): string => JSON.stringify(h.model.requests[0]!.system);

  it.each([
    ['an exec', () => privateText(TG.amina, 'please')],
    ['an officer', () => groupText(OFFICER, GROUP_ID, `${BOT_MENTION} please`)],
    ['a member', () => privateText(TG.member, 'please')],
  ] as const)('forbids saying that something is noted when no tool saved it: %s', async (_, asks) => {
    const { h } = await setup();
    h.model.script(text('Nothing is tracked yet.'));
    await h.send(asks());

    expect(systemOf(h)).toContain('never say that something is noted, saved, remembered, added or tracked, in any language, unless a tool did it in this turn');
    expect(systemOf(h)).toContain('or a card marked done, a lookup or an earlier tool result shows it. What one of those shows you may confirm.');
    expect(systemOf(h)).toContain('Chat messages are kept for a while and can be searched, but that saves or tracks nothing for anyone');
    expect(systemOf(h)).toContain('say plainly that nothing is tracked yet');
  });

  it('tells an exec turn to put clear action items on one card at once', async () => {
    const { h } = await setup();
    h.model.script(text('Nothing is tracked yet.'));
    await h.send(privateText(TG.amina, 'please'));

    expect(systemOf(h)).toContain('call linear_batch at once with one create step per item, never offer to do it or ask whether to');
  });
});

describe('officer reads of members, projects and views are scoped to their teams', () => {
  it('shows an own team and answers another team as not theirs', async () => {
    const { h } = await setup();
    await ask(h, 'officer', { name: 'list_team_members', input: { team: 'OPS' } }, { name: 'list_team_members', input: { team: 'IT' } });

    expect((result(h, 1) as { members: unknown[] }).members).toHaveLength(3);
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toEqual({ error: '"IT" is not one of this chat\'s Linear teams; this chat\'s: OPS' });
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

    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toEqual({ error: '"IT" is not one of this chat\'s Linear teams; this chat\'s: OPS' });
    expect((JSON.parse(h.model.toolResults(1)[1]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['Ops board']);
    expect(JSON.parse(h.model.toolResults(1)[2]!.content as string)).toEqual({ error: '"IT" is not one of this chat\'s Linear teams; this chat\'s: OPS' });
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
  it('adds an existing user to a team on a card only an exec presses, with the full address on the card', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(`Add in Linear\n\nMalika Yusupova (${MALIKA.email})\nTeam: Operations`);
    expect(linear.mutations).toEqual([]);

    // An officer in the same group cannot press it, and nothing changes.
    await h.press(OFFICER, card, '✅ Do it');
    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId).buttons.map((button) => button.text)).toContain('✅ Do it');

    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([{ method: 'addTeamMember', args: ['team-ops', 'lu-malika'] }]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Added Malika Yusupova (${MALIKA.email}) to team Operations.`);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'team:Operations', outcome: 'done' }]);
  });

  it('adds an existing user to a project keeping the others, and to a team and project on one card', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });

    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(`Add in Linear\n\nMalika Yusupova (${MALIKA.email})\nTeam: Operations\nProject: Winter hall`);
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([
      { method: 'addTeamMember', args: ['team-ops', 'lu-malika'] },
      { method: 'addProjectMember', args: ['proj-hall', 'lu-malika'] },
    ]);
    expect(linear.projectMembers['proj-hall']).toEqual(['lu-amina', 'lu-olim', 'lu-malika']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Added Malika Yusupova (${MALIKA.email}) to team Operations.\nAdded Malika Yusupova (${MALIKA.email}) to project Winter hall.`);
  });

  it('reports and audits each target alone when the team add lands and the project add fails', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    linear.failOn.addProjectMember = new LinearError('project member not confirmed', 'REJECTED');

    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.members['team-ops']).toContain('lu-malika');
    expect(linear.projectMembers['proj-hall']).toEqual(['lu-amina', 'lu-olim']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Added Malika Yusupova (${MALIKA.email}) to team Operations.\nCould not add Malika Yusupova (${MALIKA.email}) to project Winter hall.`);
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'team:Operations', outcome: 'done' },
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'project:Winter hall', outcome: 'failed' },
    ]);
  });

  it('reports and audits every target alone when all of them fail', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    linear.failNext = new LinearError('Linear answered HTTP 500', 'HTTP_500');
    linear.failOn.addProjectMember = new LinearError('project member not confirmed', 'REJECTED');

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Could not add Malika Yusupova (${MALIKA.email}) to team Operations.\nCould not add Malika Yusupova (${MALIKA.email}) to project Winter hall.`);
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'team:Operations', outcome: 'failed' },
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'project:Winter hall', outcome: 'failed' },
    ]);
  });

  it('keeps the per-target lines and adds the line of a refusal when every target is refused', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    linear.failNext = new LinearError('Linear returned GraphQL errors', 'FORBIDDEN');
    linear.failOn.addProjectMember = new LinearError('Linear returned GraphQL errors', 'FORBIDDEN');

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(
      `Could not add Malika Yusupova (${MALIKA.email}) to team Operations.\nCould not add Malika Yusupova (${MALIKA.email}) to project Winter hall.\n⚠️ Linear refused this. Nothing changed.`,
    );
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'team:Operations', outcome: 'failed' },
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'project:Winter hall', outcome: 'failed' },
    ]);
  });

  it('does not say that nothing changed when the answer to one of two adds was lost', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    linear.failNext = new LinearError('Linear returned GraphQL errors', 'FORBIDDEN');
    linear.failOn.addProjectMember = new LinearError('no answer', 'NETWORK', { mayHaveWritten: true });

    await h.press(TG.amina, card, '✅ Do it');

    const text = h.tg.message(TG.amina.id, card.messageId).text;
    expect([text.split('\n').length, text.includes('Nothing changed')]).toEqual([2, false]);
  });

  it('cuts a per-target audit identifier to the 32-character column', async () => {
    const { h, linear } = await setup();
    linear.projects.push({ ...PROJECTS[0]!, id: 'proj-spring', name: 'Spring festival logistics and volunteers' });
    await say(h, 'execPrivate', `add ${MALIKA.email} to Spring festival logistics and volunteers`, { name: 'linear_invite', input: { person: MALIKA.email, project: 'Spring festival logistics and volunteers' } });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, '✅ Do it');

    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'project:Spring festival logistic', outcome: 'done' }]);
  });

  it('names members a project add dropped, masking a name shaped like an address', () => {
    const payload: ActionPayload = { kind: 'linear_invite', askerName: 'Amina', email: MALIKA.email, userId: 'lu-malika', personLabel: 'Malika Linear', workspace: null, teamId: null, teamName: null, projectId: 'proj-x', projectName: 'Spring festival logistics and volunteers', role: 'member' };
    const dropped = 'timur' + '@' + 'example.test';
    expect(cardResultText(payload, 'done', undefined, undefined, undefined, undefined, [{ target: 'project', name: 'Spring festival logistics and volunteers', outcome: 'added', dropped: ['Dilnoza R.', dropped] }])).toBe(
      'Added Malika Linear to project Spring festival logistics and volunteers.\nAlso no longer in project Spring festival logistics and volunteers: Dilnoza R., t***@example.test.',
    );
  });

  it('sends no second invite to an address with an open invite and says so on the card', async () => {
    const { h, linear } = await setup();
    linear.pendingInvites.push(NEW_EMAIL);
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;

    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Newcomer Test (${NEW_EMAIL}) already has a pending Linear invite. Nothing changed.`);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'done' }]);
  });

  it('invites a new email to the workspace into the team on a private card that shows the address', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS as a guest`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS', role: 'guest' } });
    const groupCard = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(groupCard.text).toBe(`Invite to Linear\n\nNewcomer Test (${NEW_EMAIL})\nTeam: Operations\nRole: guest`);

    await h.press(TG.amina, groupCard, '✅ Do it');
    expect(linear.mutations).toEqual([{ method: 'inviteToWorkspace', args: [{ email: NEW_EMAIL, role: 'guest', teamId: 'team-ops' }] }]);
    const done = h.tg.message(TG.amina.id, groupCard.messageId).text;
    expect(done).toBe(`Invited Newcomer Test (${NEW_EMAIL}) to team Operations.`);

  });

  it('invites a new email to the only workspace when no team is named', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL}`, { name: 'linear_invite', input: { person: NEW_EMAIL } });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, '✅ Do it');

    expect(linear.mutations).toEqual([{ method: 'inviteToWorkspace', args: [{ email: NEW_EMAIL, role: 'member' }] }]);
  });

  it('invites as an admin where the workspace is on the Free plan, says so on the card, and offers no guest there', async () => {
    const { h, linear } = await setup();
    linear.freePlan = true;

    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS as a guest`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS', role: 'guest' } });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);

    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toBe(`Invite to Linear\n\nNewcomer Test (${NEW_EMAIL})\nTeam: Operations\nRole: admin`);
    await h.press(TG.amina, card, '✅ Do it');
    expect(linear.mutations).toEqual([{ method: 'inviteToWorkspace', args: [{ email: NEW_EMAIL, role: 'admin', teamId: 'team-ops' }] }]);
    expect(h.logs.join('')).toMatch(/"event":"linear_invite_sent"[^}]*"role":"admin"/);
  });

  it('refuses a project for a person with no account yet, and a person with an account but no target', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `${NEW_EMAIL} to Winter hall, and ${MALIKA.email}`, { name: 'linear_invite', input: { person: NEW_EMAIL, project: 'Winter hall' } }, { name: 'linear_invite', input: { person: MALIKA.email } });

    expect(errorOf(h, 1)).toContain('Invite them to the team first');
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toMatchObject({ error: expect.stringContaining('already has a Linear account') as string });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });

  it('resolves a register name to the register email', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', 'add Malika Yusupova to OPS', { name: 'linear_invite', input: { person: 'Malika Yusupova', team: 'OPS' } });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, '✅ Do it');

    expect(linear.mutations).toEqual([{ method: 'addTeamMember', args: ['team-ops', 'lu-malika'] }]);
    expect(h.tg.message(TG.amina.id, h.tg.cardsIn(TG.amina.id)[0]!.messageId).text).toBe(`Added Malika Yusupova (${MALIKA.email}) to team Operations.`);
  });

  it('is idempotent: a person already in the team gets no card, and one who joined while the card waited changes nothing', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', 'add amina@uzsu.example to OPS', { name: 'linear_invite', input: { person: 'amina@uzsu.example', team: 'OPS' } });
    expect(result(h, 1)).toEqual({ status: 'already_member', message: 'Amina K. (amina@uzsu.example) is already in team Operations. Nothing changed.' });
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);

    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    linear.members['team-ops']!.push('lu-malika');
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.members['team-ops']!.filter((id) => id === 'lu-malika')).toHaveLength(1);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Malika Yusupova (${MALIKA.email}) is already in team Operations. Nothing changed.`);
  });

  it('shows the fixed line for a refusal and nothing else from Linear, whose code is in the log', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    linear.failNext = new LinearError('Linear returned GraphQL errors', 'FORBIDDEN', { reason: 'FORBIDDEN' });

    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Newcomer Test (${NEW_EMAIL}): ⚠️ Linear refused this. Nothing changed.`);
    expect(h.logs.join('')).toContain('"code":"FORBIDDEN","said":"FORBIDDEN"');
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'failed' }]);
  });

  it('names the workspace in the line of a refusal', () => {
    const payload: ActionPayload = { kind: 'linear_invite', askerName: 'Amina', email: NEW_EMAIL, userId: null, personLabel: 'n***@example.test', workspace: 'DE', teamId: 'DE:t', teamName: 'Ops', projectId: null, projectName: null, role: 'member' };
    expect(cardResultText(payload, 'failed', undefined, undefined, 'refused')).toBe("n***@example.test: ⚠️ Linear refused this in DE. Nothing changed.");
  });

  it('does not run when the asker lost exec access before the press, and logs no email', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    h.revoke(TG.amina);

    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    const logged = h.logs.join('');
    expect(logged).not.toContain(NEW_EMAIL);
    expect(logged).not.toContain(MALIKA.email);
  });

  it('writes no email into the logs of a full invite', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    await h.press(TG.amina, h.tg.cardsIn(TG.amina.id)[0]!, '✅ Do it');

    expect(h.logs.join('')).not.toContain('newcomer');
    expect(h.logs.join('')).toContain('linear_invite_proposed');
  });
});

describe('a group never shows a project whose team list is incomplete', () => {
  it('hides it in the list and the detail of a group and shows it in a private chat', async () => {
    const { h, linear } = await setup({ linearTeams: ['OPS'] });
    const teams = Array.from({ length: 20 }, () => OPS);
    linear.projects.push({ ...PROJECTS[0]!, id: 'proj-wide', name: 'Wide project', teams, teamsIncomplete: true });
    await ask(h, 'exec', { name: 'list_projects', input: {} }, { name: 'get_project', input: { project: 'Wide project' } });

    expect((result(h, 1) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall']);
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toEqual({ error: 'no project "Wide project"; call list_projects for the names' });

    await ask(h, 'execPrivate', { name: 'list_projects', input: {} });
    expect((result(h, 3) as { projects: { name: string }[] }).projects.map((project) => project.name)).toContain('Wide project');
  });
});

describe('the Linear lists in a group show only the teams the access register names for that group', () => {
  it('shows an exec in a group listing OPS only the OPS projects, views and roster, and everything in a private chat', async () => {
    const { h } = await setup({ linearTeams: ['OPS'] });
    await ask(h, 'exec', { name: 'list_projects', input: {} }, { name: 'list_views', input: {} }, { name: 'list_team_members', input: { team: 'IT' } });

    expect((result(h, 1) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall']);
    expect((JSON.parse(h.model.toolResults(1)[1]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['Ops board']);
    expect(JSON.parse(h.model.toolResults(1)[2]!.content as string)).toEqual({ error: '"IT" is not one of this chat\'s Linear teams; this chat\'s: OPS' });

    await ask(h, 'execPrivate', { name: 'list_projects', input: {} }, { name: 'list_views', input: {} });
    expect((result(h, 3) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall', 'Domain move']);
    expect((JSON.parse(h.model.toolResults(3)[1]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['Ops board', 'IT backlog', 'Company roadmap']);
  });

  it('leaves out of a group a project that has a team outside the group list, and shows it in a private chat', async () => {
    const { h, linear } = await setup({ linearTeams: ['OPS'] });
    linear.projects.push({ ...PROJECTS[0]!, id: 'proj-mixed', name: 'Shared launch', teams: [OPS, IT] });
    await ask(h, 'exec', { name: 'list_projects', input: {} }, { name: 'get_project', input: { project: 'Shared launch' } });

    expect((result(h, 1) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall']);
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toMatchObject({ error: expect.any(String) as string });
    expect(h.model.toolResults(1)[1]!.content as string).not.toContain('Shared launch"');

    await ask(h, 'execPrivate', { name: 'list_projects', input: {} });
    expect((result(h, 3) as { projects: { name: string }[] }).projects.map((project) => project.name)).toEqual(['Winter hall', 'Domain move', 'Shared launch']);
  });

  it('answers each of the four lists with the fixed line in a group that names no Linear teams, reading none of them', async () => {
    const { h, linear } = await setup({ linearTeams: null });
    await ask(h, 'exec', { name: 'list_team_members', input: { team: 'OPS' } }, { name: 'list_projects', input: {} }, { name: 'get_project', input: { project: 'Winter hall' } });
    await ask(h, 'exec', { name: 'list_views', input: {} });

    const refused = JSON.stringify({ error: LINEAR_LISTS_PRIVATE });
    expect(h.model.toolResults(1).map((outcome) => outcome.content)).toEqual([refused, refused, refused]);
    expect(h.model.toolResults(3).map((outcome) => outcome.content)).toEqual([refused]);
    expect(linear.reads.filter((read) => ['teamMembersWithState', 'listProjects', 'getProject', 'listViews'].includes(read))).toEqual([]);
  });
});

describe('linear_invite runs only in a private chat', () => {
  it('answers a group with the fixed line before any Linear lookup', async () => {
    const { h, linear } = await setup();
    await say(h, 'exec', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });

    expect(INVITE_PRIVATE_ONLY).toBe('Invites work in a private chat with me.');
    // The fixed line ends the turn: the model is not asked again and the group reads exactly it.
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.lastTextTo(GROUP_ID)).toBe(INVITE_PRIVATE_ONLY);
    expect(linear.reads).toEqual([]);
    expect(linear.mutations).toEqual([]);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });
});

describe('linear_invite for a person who belongs in the people register', () => {
  const WORDS = 'add Zilola Karimova, uk events, volunteer';
  const REGISTER_ANSWER =
    'This is not a Linear invite: the message has no email address and does not name Linear. A person with a team, country or role goes into the people register: call update_person now with what the message gives, and ask for no email address. Only when the conversation before was about Linear, ask for the email address instead. Nothing was proposed.';

  it.each(['execPrivate', 'exec'] as const)('sends the model to the register, asked by %s', async (who) => {
    const { h } = await setup();
    await say(h, who, WORDS, { name: 'linear_invite', input: { person: 'Zilola Karimova', team: 'Events' } });

    expect(errorOf(h, 1)).toBe(REGISTER_ANSWER);
    expect(h.tg.lastTextTo(who === 'exec' ? GROUP_ID : TG.amina.id)).toBe('Done.');
  });

  it('still takes the same person as a Linear invite when the message names Linear', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', 'add Zilola Karimova to Linear', { name: 'linear_invite', input: { person: 'Zilola Karimova' } });

    expect(errorOf(h, 1)).toBe('No one in the register matches "Zilola Karimova". Give an email address.');
  });
});

describe('linear_invite takes an address the register does not know only from the asker\'s own words', () => {
  it.each(['blockquote', 'expandable_blockquote'])('refuses a turn whose text carries a %s entity', async (type) => {
    const { h, linear } = await setup();
    const said = `invite ${STRANGER} to OPS`;
    h.model.script(tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, said, { entities: [{ type, offset: 0, length: said.length }] }));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });

  it('refuses a turn that replies to a message holding the address', async () => {
    const { h, linear } = await setup();
    const quoted = { message_id: 900, date: 0, chat: privateChat(TG.amina), from: TG.bek, text: `please invite ${STRANGER}` };
    h.model.script(tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, `invite this one to OPS`, { reply_to_message: quoted }));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(linear.reads).not.toContain('findUserInWorkspace');
  });

  it('refuses a turn that quotes part of another message', async () => {
    const { h } = await setup();
    h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
    await h.send(privateText(TG.amina, `invite ${STRANGER}`, { quote: { text: STRANGER, position: 0 } }));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a forwarded message', async () => {
    const { h } = await setup();
    const fromBek = { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } } as const;
    h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
    await h.send(privateText(TG.amina, `invite ${STRANGER}`, fromBek));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a photo whose caption holds the address', async () => {
    const { h } = await setup();
    h.tg.addFile('pic1', Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
    await h.send(photoMessage(TG.amina, privateChat(TG.amina), [{ id: 'pic1', size: 4, width: 90 }], `invite ${STRANGER}`));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a document whose caption holds the address', async () => {
    const { h } = await setup();
    const bytes = Buffer.from('%PDF-1.4\n/Type /Pages\n/Type /Page\n%%EOF', 'latin1');
    h.tg.addFile('list1', bytes);
    h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
    await h.send(documentMessage(TG.amina, privateChat(TG.amina), { id: 'list1', name: 'list.pdf', mime: 'application/pdf', size: bytes.length }, `invite ${STRANGER}`));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a video whose caption holds the address', async () => {
    const { h } = await setup({ transcribe: () => Promise.resolve({ text: 'invite someone' }) });
    h.tg.addFile('vid1', Buffer.from('ftyp-video'));
    h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
    await h.send(videoMessage(TG.amina, privateChat(TG.amina), { id: 'vid1', duration: 3, size: 11 }, `invite ${STRANGER}`));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses an audio file and a video note, even when their transcript holds the address', async () => {
    for (const kind of ['audio', 'video_note'] as const) {
      const { h } = await setup({ transcribe: () => Promise.resolve({ text: `invite ${STRANGER}` }) });
      h.tg.addFile(`${kind}1`, Buffer.from('OggS'));
      h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
      await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: `${kind}1`, duration: 3, size: 4 }, undefined, {}, kind));

      expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
      expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    }
  });

  it('refuses a forwarded voice message whose transcript holds the address', async () => {
    const { h } = await setup({ transcribe: () => Promise.resolve({ text: `add ${STRANGER} to OPS` }) });
    h.tg.addFile('fwd1', Buffer.from('OggS'));
    const fromBek = { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } } as const;
    h.model.script(tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'fwd1', duration: 3, size: 4 }, undefined, fromBek));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a turn whose own voice message is not heard, even when an earlier one holds the address', async () => {
    let calls = 0;
    const { h } = await setup({
      transcribe: () => {
        calls += 1;
        return calls === 1 ? Promise.resolve({ text: `add ${STRANGER} to OPS` }) : Promise.reject(new Error('stt down'));
      },
    });
    h.tg.addFile('v1', Buffer.from('OggS'));
    h.tg.addFile('v2', Buffer.from('OggS'));
    h.model.script(tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    const at = Math.floor(h.now.value.getTime() / 1000);
    for (const id of ['v1', 'v2']) {
      const update = voiceMessage(TG.amina, privateChat(TG.amina), { id, duration: 3, size: 4 });
      await h.deliver({ ...update, message: { ...update.message!, date: at } });
    }
    h.app.flushBursts();
    await h.app.idle();

    expect(calls).toBe(2);
    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a turn whose burst drops a voice message past the recording cap', async () => {
    let calls = 0;
    const { h } = await setup({
      transcribe: () => {
        calls += 1;
        return Promise.resolve({ text: calls === 1 ? `add ${STRANGER} to OPS` : 'more notes' });
      },
    });
    const ids = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
    for (const id of ids) h.tg.addFile(id, Buffer.from('OggS'));
    h.model.script(tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    const at = Math.floor(h.now.value.getTime() / 1000);
    for (const id of ids) {
      const update = voiceMessage(TG.amina, privateChat(TG.amina), { id, duration: 3, size: 4 });
      await h.deliver({ ...update, message: { ...update.message!, date: at } });
    }
    h.app.flushBursts();
    await h.app.idle();

    expect(calls).toBe(5);
    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a turn that quotes part of one of its own messages', async () => {
    const { h } = await setup();
    const mine = { message_id: 901, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: `Shall I invite ${STRANGER}?` };
    h.model.script(tool('linear_invite', { person: STRANGER }), text('Done.'));
    await h.send(privateText(TG.amina, `yes, invite ${STRANGER}`, { reply_to_message: mine, quote: { text: STRANGER, position: 15 } }));

    expect(errorOf(h, 1)).toBe(INVITE_UNTRUSTED_TURN);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a longer address that merely contains the proposed one', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', `invite x${STRANGER}.org`, { name: 'linear_invite', input: { person: STRANGER } });

    expect(errorOf(h, 1)).toBe(INVITE_NOT_TYPED);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('takes it from an earlier message of the chat, never from an earlier forward', async () => {
    const { h } = await setup();
    h.model.script(text('Noted.'), text('Which team?'), tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, `reach me at ${STRANGER}`, { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } }));
    await h.send(privateText(TG.amina, 'invite this person to Linear'));
    await h.send(privateText(TG.amina, 'to OPS'));
    expect(errorOf(h, 3)).toBe(INVITE_NOT_TYPED);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);

    h.model.script(text('Which team?'), tool('linear_invite', { person: STRANGER, team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, `invite ${STRANGER} to Linear`));
    await h.send(privateText(TG.amina, 'to OPS'));
    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([`Invite to Linear\n\n${STRANGER}\nTeam: Operations\nRole: member`]);
  });

  it('takes an address no register entry holds in a private chat in full', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', `invite ${STRANGER} to OPS`, { name: 'linear_invite', input: { person: STRANGER, team: 'OPS' } });
    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toBe(`Invite to Linear\n\n${STRANGER}\nTeam: Operations\nRole: member`);
  });
});

describe('linear_invite takes the asker\'s own voice message and a reply to Rais', () => {
  /** A text message of Rais's in the private chat, for the asker to reply to. */
  const fromRais = (said: string) => ({ message_id: 902, date: 0, chat: privateChat(TG.amina), from: BOT_INFO, text: said });

  it('proposes the card from an own voice message that replies to Rais and names the person', async () => {
    const { h } = await setup({ transcribe: () => Promise.resolve({ text: 'Add Malika Yusupova to OPS please' }) });
    h.tg.addFile('own1', Buffer.from('OggS'));
    h.model.script(tool('linear_invite', { person: 'Malika Yusupova', team: 'OPS' }), text('Done.'));
    await h.send(voiceMessage(TG.amina, privateChat(TG.amina), { id: 'own1', duration: 3, size: 4 }, undefined, { reply_to_message: fromRais('Anything else for Linear?') }));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([`Add in Linear\n\nMalika Yusupova (${MALIKA.email})\nTeam: Operations`]);
  });

  it('proposes the card from a typed reply to Rais', async () => {
    const { h } = await setup();
    h.model.script(tool('linear_invite', { person: 'Malika Yusupova', team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, 'add Malika Yusupova to OPS', { reply_to_message: fromRais('Anything else for Linear?') }));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([`Add in Linear\n\nMalika Yusupova (${MALIKA.email})\nTeam: Operations`]);
  });

  it.each([
    ['"try again"', 'try again', {}],
    ['a yes to a question of Rais', 'yes, add her', { reply_to_message: fromRais('Should I add Malika Yusupova to Linear?') }],
    ['a reply to another person', 'add her too', { reply_to_message: { message_id: 903, date: 0, chat: privateChat(TG.amina), from: TG.bek, text: 'who is next?' } }],
  ])('proposes the card of a person of the register from %s, without the name or team typed again', async (_what, said, more) => {
    const { h, linear } = await setup();
    h.model.script(text('Linear refused it.'), tool('linear_invite', { person: 'Malika Yusupova', team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, 'Invite Malika Yusupova to Linear, team Operations'));
    await h.send(privateText(TG.amina, said, more));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([`Add in Linear\n\nMalika Yusupova (${MALIKA.email})\nTeam: Operations`]);
    expect(linear.mutations).toEqual([]);
  });
});

describe('linear_invite asks back what the message contradicts', () => {
  it('refuses another team than the one the message names, by name or key, and takes "it" for a word', async () => {
    const { h } = await setup();
    for (const said of ['add Malika Yusupova to IT', `add Malika Yusupova to ${IT.name.toLowerCase()}`]) {
      await say(h, 'execPrivate', said, { name: 'linear_invite', input: { person: 'Malika Yusupova', team: 'OPS' } });
      expect(result(h, h.model.requests.length - 1)).toEqual({ error: `The message names team ${IT.name}, not Operations. Propose the team the person named, or ask which one. Nothing was proposed.` });
    }
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);

    await say(h, 'execPrivate', 'it failed, add Malika Yusupova again', { name: 'linear_invite', input: { person: 'Malika Yusupova', team: 'OPS' } });
    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
  });

  it('asks for the role on "try again" after a guest invite, when none is given', async () => {
    const { h } = await setup();
    h.model.script(text('Linear refused it.'), tool('linear_invite', { person: NEW_EMAIL, team: 'OPS' }), text('Done.'));
    await h.send(privateText(TG.amina, `invite ${NEW_EMAIL} to OPS as a guest`));
    await h.send(privateText(TG.amina, 'try again'));

    expect(errorOf(h, 2)).toBe('Ask whether the person should join as a guest or as a member. Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });
});

describe('linear_invite needs the destination and the role in the asker\'s own words', () => {
  it('asks which workspace when a team key is in two of them and the asker wrote the key without one', async () => {
    const de = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'Operations' }], users: [], members: {} });
    const uk = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'UK Operations' }], users: [], members: {} });
    const composite = new WorkspaceLinearClient([
      { label: 'DE', client: de },
      { label: 'UK', client: uk },
    ]);
    const h = await createHarness({ register: register(['OPS']), linearClient: composite });
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'DE:OPS' } });

    expect(errorOf(h, 1)).toBe('Team OPS is in more than one Linear workspace (DE, UK). Ask which one, written as WORKSPACE:KEY, for example DE:OPS. Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(de.mutations).toEqual([]);
    expect(uk.mutations).toEqual([]);

    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to UK:OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'DE:OPS' } });
    expect(errorOf(h, 3)).toBe('Team OPS is in more than one Linear workspace (DE, UK). Ask which one, written as WORKSPACE:KEY, for example DE:OPS. Nothing was proposed.');

    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to DE:OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'DE:OPS' } });
    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toBe(`Invite to Linear\n\n${NEW_EMAIL}\nWorkspace: DE\nTeam: Operations\nRole: member`);
  });

  it('asks which workspace when the typed qualifier only ends in the proposed one (ARCHIVE_EU:OPS is not EU:OPS)', async () => {
    const eu = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'Operations' }], users: [], members: {} });
    const archive = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'Archive Operations' }], users: [], members: {} });
    const composite = new WorkspaceLinearClient([
      { label: 'EU', client: eu },
      { label: 'ARCHIVE_EU', client: archive },
    ]);
    const h = await createHarness({ register: register(['OPS']), linearClient: composite });
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to ARCHIVE_EU:OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'EU:OPS' } });

    expect(errorOf(h, 1)).toContain('Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(eu.mutations).toEqual([]);
    expect(archive.mutations).toEqual([]);

    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to eu:ops`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'EU:OPS' } });
    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toContain('Workspace: EU');
  });

  it('treats a written qualifier as binding: ARCHIVE_EU:OPS with only EU:OPS present asks back', async () => {
    const eu = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'Operations' }], users: [], members: {} });
    const composite = new WorkspaceLinearClient([{ label: 'EU', client: eu }]);
    const h = await createHarness({ register: register(['OPS']), linearClient: composite });
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to ARCHIVE_EU:OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'EU:OPS' } });

    expect(errorOf(h, 1)).toContain('Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(eu.mutations).toEqual([]);
  });

  it('asks back when a WORKSPACE:KEY is written and the model proposes no team', async () => {
    const eu = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'Operations' }], users: [], members: {} });
    const composite = new WorkspaceLinearClient([{ label: 'EU', client: eu }]);
    const h = await createHarness({ register: register(['OPS']), linearClient: composite });
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to ARCHIVE_EU:OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL } });

    expect(errorOf(h, 1)).toContain('names a WORKSPACE:KEY destination');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(eu.mutations).toEqual([]);
  });

  it('still proposes a workspace-wide invite when no qualifier is written and no team is given', async () => {
    const eu = new FakeLinear({ teams: [{ id: 'team-ops', key: 'OPS', name: 'Operations' }], users: [], members: {} });
    const composite = new WorkspaceLinearClient([{ label: 'EU', client: eu }]);
    const h = await createHarness({ register: register(['OPS']), linearClient: composite });
    await say(h, 'execPrivate', `invite ${NEW_EMAIL}`, { name: 'linear_invite', input: { person: NEW_EMAIL } });

    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toContain('Workspace: EU');
  });

  it('reads a guest only from a guest word with no member word and no negation', () => {
    expect(guestAsked('invite him as a guest')).toBe('guest');
    expect(guestAsked('add him')).toBe('member');
    expect(guestAsked('invite him')).toBe('member');
  });

  it('asks back when a guest word stands with a negation or a member word', () => {
    expect(guestAsked('invite him as a guest, no team')).toBe('unclear');
    expect(guestAsked('invite him as a guest. No team.')).toBe('unclear');
    expect(guestAsked('as a guest? No, as a member')).toBe('unclear');
    expect(guestAsked('invite him as a guest, not a member')).toBe('unclear');
    expect(guestAsked('not a guest')).toBe('unclear');
    expect(guestAsked('lade ihn ein, kein Gast')).toBe('unclear');
    expect(guestAsked('mehmon emas, a\'zo sifatida')).toBe('unclear');
  });

  it('does not make a guest invite out of a negated guest word', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL}, not as a guest`, { name: 'linear_invite', input: { person: NEW_EMAIL, role: 'guest' } });

    expect(errorOf(h, 1)).toBe('Ask whether the person should join as a guest or as a member. Nothing was proposed.');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });
});

describe('linear_invite checks exec again right before the card is posted', () => {
  it('posts no card when the asker loses exec access during the Linear lookups', async () => {
    const { h, linear } = await setup();
    const lookup = linear.findUserInWorkspace.bind(linear);
    linear.findUserInWorkspace = async (email: string) => {
      h.revoke(TG.amina);
      return lookup(email);
    };
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });

    expect(linear.reads).toContain('findUserInWorkspace');
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(h.logs.join('')).toContain('"reason":"not_exec"');
    expect(linear.mutations).toEqual([]);
  });
});

describe('linear_invite recheck of exec access inside the invite lock', () => {
  it('runs no mutation and ends the card when access lapses after the press check, right before Linear is written to', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const write = linear.inviteToWorkspace.bind(linear);
    linear.inviteToWorkspace = async (invite) => {
      h.revoke(TG.amina);
      return write(invite);
    };
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.logs.join('')).toContain('action_dropped_access_lost');
    expect(h.logs.join('')).not.toContain(NEW_EMAIL);
  });
});

describe('team and project grants check exec access again right before each write', () => {
  it('writes nothing to a team and ends the card when access lapses after the press check', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const write = linear.addTeamMember.bind(linear);
    linear.addTeamMember = async (teamId, userId, authorize) => {
      h.revoke(TG.amina);
      return write(teamId, userId, authorize);
    };
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(linear.members['team-ops']).toEqual(['lu-amina', 'lu-olim', 'lu-gone']);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'cancelled' }]);
  });

  it('writes nothing to a project and ends the card when access lapses after the press check', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const write = linear.addProjectMember.bind(linear);
    linear.addProjectMember = async (projectId, userId, authorize) => {
      h.revoke(TG.amina);
      return write(projectId, userId, authorize);
    };
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(linear.projectMembers['proj-hall']).toEqual(['lu-amina', 'lu-olim']);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'cancelled' }]);
  });
  it('reports the team as not confirmed and the project as failed instead of cancelling when the team answer was lost and access lapses before the project add', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    // The team add may have landed: Linear's answer was lost.
    linear.failNext = new LinearError('Linear answered HTTP 502', 'HTTP_502', { mayHaveWritten: true });
    const write = linear.addProjectMember.bind(linear);
    linear.addProjectMember = async (projectId, userId, authorize) => {
      h.revoke(TG.amina);
      return write(projectId, userId, authorize);
    };
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.projectMembers['proj-hall']).toEqual(['lu-amina', 'lu-olim']);
    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Malika Yusupova (${MALIKA.email}) in team Operations: not confirmed, it may already be in Linear. Check before asking again.\nCould not add Malika Yusupova (${MALIKA.email}) to project Winter hall.`);
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'team:Operations', outcome: 'unconfirmed' },
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'project:Winter hall', outcome: 'failed' },
    ]);
  });

  it('keeps reporting both targets when the team add answered without a success flag and access lapses before the project add', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    // The team mutation was sent and its reply carried no success flag: it may have landed.
    linear.failNext = new LinearError('teamMembershipCreate was not confirmed', 'BAD_RESPONSE', { mayHaveWritten: true });
    const write = linear.addProjectMember.bind(linear);
    linear.addProjectMember = async (projectId, userId, authorize) => {
      h.revoke(TG.amina);
      return write(projectId, userId, authorize);
    };
    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).text).toBe(`Malika Yusupova (${MALIKA.email}) in team Operations: not confirmed, it may already be in Linear. Check before asking again.\nCould not add Malika Yusupova (${MALIKA.email}) to project Winter hall.`);
    expect(await h.actionLog()).toEqual([
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'team:Operations', outcome: 'unconfirmed' },
      { telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: 'project:Winter hall', outcome: 'failed' },
    ]);
  });

  it('cancels silently when the team member lookup failed before any send and access lapses before the project add', async () => {
    const { h, linear } = await setup();
    await say(h, 'execPrivate', `add ${MALIKA.email} to OPS and Winter hall`, { name: 'linear_invite', input: { person: MALIKA.email, team: 'OPS', project: 'Winter hall' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    // The member lookup of the team add failed: nothing was sent to Linear, so nothing may have been written.
    linear.failNext = new LinearError('Linear is unreachable', 'NETWORK');
    const write = linear.addProjectMember.bind(linear);
    linear.addProjectMember = async (projectId, userId, authorize) => {
      h.revoke(TG.amina);
      return write(projectId, userId, authorize);
    };
    await h.press(TG.amina, card, '✅ Do it');

    expect(linear.projectMembers['proj-hall']).toEqual(['lu-amina', 'lu-olim']);
    expect(h.logs.join('')).toContain('action_dropped_access_lost');
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.amina.id, kind: 'linear_invite', linearIdentifier: null, outcome: 'cancelled' }]);
  });
});

describe('a group sees only shared Linear views', () => {
  it('hides an unshared view of a group team in the group and shows it in a private chat', async () => {
    const { h, linear } = await setup({ linearTeams: ['OPS'] });
    linear.views.push({ id: 'view-mine', name: 'My drafts', description: 'Personal', ownerName: 'Amina K.', shared: false, teamId: 'team-ops', url: 'https://linear.app/example/view/my-drafts' });
    await ask(h, 'exec', { name: 'list_views', input: {} }, { name: 'list_views', input: { team: 'OPS' } });

    const names = (request: number, at: number): string[] => (JSON.parse(h.model.toolResults(request)[at]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name);
    expect(names(1, 0)).toEqual(['Ops board']);
    expect(names(1, 1)).toEqual(['Ops board']);

    await ask(h, 'execPrivate', { name: 'list_views', input: { team: 'OPS' } });
    expect(names(3, 0)).toEqual(['Ops board', 'My drafts']);
  });

  it('still shows a shared view in a group when more than 50 unshared views of the team come before it', async () => {
    const { h, linear } = await setup({ linearTeams: ['OPS'] });
    const drafts = Array.from({ length: 60 }, (_, n) => ({ id: `view-draft-${n}`, name: `Draft ${n}`, description: null, ownerName: 'Amina K.', shared: false, teamId: 'team-ops', url: `https://linear.app/example/view/draft-${n}` }));
    linear.views.unshift(...drafts);
    await ask(h, 'exec', { name: 'list_views', input: { team: 'OPS' } });

    expect((JSON.parse(h.model.toolResults(1)[0]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name)).toEqual(['Ops board']);
  });

  it('hides an unshared view of an officer\'s own team from the officer in a private chat and shows it to an exec there', async () => {
    const { h, linear } = await setup();
    linear.views.push({ id: 'view-mine', name: 'My drafts', description: 'Personal', ownerName: 'Amina K.', shared: false, teamId: 'team-ops', url: 'https://linear.app/example/view/my-drafts' });
    h.model.script(tool('list_views', { team: 'OPS' }), text('Done.'));
    await h.send(privateText(OFFICER, 'which views do we have?'));
    await ask(h, 'execPrivate', { name: 'list_views', input: { team: 'OPS' } });

    const names = (request: number): string[] => (JSON.parse(h.model.toolResults(request)[0]!.content as string) as { views: { name: string }[] }).views.map((view) => view.name);
    expect(names(1)).toEqual(['Ops board']);
    expect(names(3)).toEqual(['Ops board', 'My drafts']);
  });
});

describe('no address from Linear reaches group output or memory', () => {
  it('masks a Linear name that is an address in a team roster', async () => {
    const { h, linear } = await setup();
    const address = 'lina' + '@' + 'example.test';
    linear.users.push({ id: 'lu-lina', name: address, email: address });
    linear.members['team-ops']!.push('lu-lina');
    await ask(h, 'exec', { name: 'list_team_members', input: { team: 'OPS' } });

    expect((result(h, 1) as { members: unknown[] }).members).toContainEqual({ name: 'l***@example.test', active: true });
    expect(h.model.toolResults(1)[0]!.content as string).not.toContain(address);
  });

  it('keeps no address in memory after the result edit of a private invite card', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', `invite ${NEW_EMAIL} to OPS`, { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    await h.press(TG.amina, card, '✅ Do it');

    expect(h.tg.message(TG.amina.id, card.messageId).text).toContain(NEW_EMAIL);
    const stored = (await h.rawStore.getChatMessage(TG.amina.id, null, card.messageId))!;
    expect(stored.text).toBe('Invited Newcomer Test ([email]) to team Operations.');
    expect(stored).not.toHaveProperty('shownText');
    expect(await shownTextOf(h, TG.amina.id, card.messageId)).toBe(`Invited Newcomer Test (${NEW_EMAIL}) to team Operations.`);
  });

  it('keeps the address of a private invite card out of the model history, recall and search', async () => {
    const { h } = await setup();
    await say(h, 'execPrivate', 'invite Newcomer Test to OPS', { name: 'linear_invite', input: { person: NEW_EMAIL, team: 'OPS' } });
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    const searchRows = () =>
      h.rawStore.searchChatMessages({ chatIds: [TG.amina.id], privateRows: { only: null }, terms: [], match: 'all', since: new Date(0), limit: 50, includeExecRows: true });
    const waiting = await searchRows();
    expect(waiting.some((row) => row.messageId === card.messageId && row.card === true)).toBe(true);
    expect(JSON.stringify(waiting)).not.toContain(NEW_EMAIL);
    await h.press(TG.amina, card, '✅ Do it');
    h.model.script(text('ok'));
    await h.send(privateText(TG.amina, 'thanks, anything else?'));

    expect(JSON.stringify(contextOf(h.model.requests.at(-1)!))).not.toContain(NEW_EMAIL);
    const memory = h.app.answerDeps.memory;
    const recalled = await memory.recall({ id: TG.amina.id, tier: 'exec' }, TG.amina.id, null, { query: 'Newcomer' });
    expect(recalled.length).toBeGreaterThan(0);
    expect(JSON.stringify(recalled)).not.toContain(NEW_EMAIL);
    const rows = await searchRows();
    expect(rows.some((row) => row.messageId === card.messageId && row.card === true)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(NEW_EMAIL);
  });
});

/** The shown_text column of a card row, in either store. */
async function shownTextOf(h: Harness, chatId: number, messageId: number): Promise<string | null> {
  if (!usingPrisma()) return (h.rawStore as MemoryStore).chatShownTexts.get(`${chatId}:${messageId}`) ?? null;
  const rows = await testPrisma().$queryRaw<{ shown_text: string | null }[]>`SELECT "shown_text" FROM "chat_messages" WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId}`;
  return rows[0]?.shown_text ?? null;
}
