import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import type { Transcriber } from '../../src/model/transcribe';
import { LinearError, type LinearProject, type LinearTeam, type LinearUser, type LinearView } from '../../src/linear/types';
import { parseCallbackData } from '../../src/services/actions';
import { cardResultText, type ActionPayload } from '../../src/tools/actions';
import { guestAsked, INVITE_NOT_TYPED, INVITE_PRIVATE_ONLY, INVITE_UNTRUSTED_TURN, LINEAR_LISTS_PRIVATE, MEMBER_LINEAR_TOOL_REFUSAL, newTurnPings, OFFICER_TOOL_REFUSAL, SCHEDULED_TURN_REFUSAL, type TurnFacts } from '../../src/tools/runner';
import { onlyOwnWords, PEOPLE_NOT_NAMED, PEOPLE_NOT_OWN_WORDS, PEOPLE_PRIVATE_ONLY } from '../../src/tools/peopleTools';
import { routineRunner } from '../../src/skills/schedule';
import { FakeLinear, TEAMS, USERS } from '../helpers/fakeLinear';
import type { Raw } from '../helpers/answerPageWeb';
import type { Started } from '../helpers/chatWeb';
import { contextOf } from '../helpers/context';
import { message, text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, PEOPLE, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { ask as askInApp, call as callApp, exchange, heard, MAIN_ROW, speak, start as startApp, uploaded } from '../helpers/webConversations';
import { BOT_INFO, BOT_MENTION, callback, documentMessage, groupText, photoMessage, privateChat, privateText, videoMessage, voiceMessage, type ShownMessage } from '../helpers/telegram';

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
    expect(JSON.parse(h.model.toolResults(1)[1]!.content as string)).toEqual({ error: 'project "Domain move" cannot be seen with your Linear access in this chat; call list_projects for the names' });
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
  it('is offered none and is refused each of them, in a Linear team or not', async () => {
    const { h, linear } = await setup();
    h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
    const outsider = TG.member;
    const ACCESS = ['linear_invite', 'linear_remove', 'linear_suspend'];
    h.model.script(tools(...ACCESS.map((name) => ({ name, input: { team: 'OPS', person: MALIKA.email } }))), text('Nothing.'));
    await h.send(privateText(outsider, 'show me'));

    // The register links them to an account in OPS.
    expect(h.model.toolResults(1).map(({ content }) => content)).toEqual(ACCESS.map(() => JSON.stringify({ error: MEMBER_LINEAR_TOOL_REFUSAL })));
    expect(toolNames(h, 0)).toContain('list_team_members');
    expect(toolNames(h, 0).filter((name) => ACCESS.includes(name))).toEqual([]);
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
    expect(cardResultText(payload, 'done', undefined, undefined, undefined, undefined, [{ target: 'project', name: 'Spring festival logistics and volunteers', outcome: 'added', dropped: [dropped, 'Dilnoza R.'] }])).toBe(
      'Added Malika Linear to project Spring festival logistics and volunteers.\nAlso no longer in project Spring festival logistics and volunteers: t***@example.test, Dilnoza R.',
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

/** Invented; people.json knows him, so his rank is proven. */
const RUSTAM = { name: 'Rustam Testov', telegramId: 8500, linearEmail: 'rustam@example.test' };
const SUSPEND = { name: 'linear_suspend', input: { person: 'Rustam Testov' } };
const REACTIVATE = { name: 'linear_reactivate', input: { person: 'Rustam Testov' } };
const remove = (...team: string[]) => ({ name: 'linear_remove', input: { person: 'Rustam Testov', team } });

interface Workspaces {
  h: Harness;
  /** The access register the bot runs on; a test changes it as an edit of the file and a restart would. */
  access: AccessRegister;
  /** Germany: Rustam is in Events and Operations, with two open tasks. */
  deOps: FakeLinear;
  /** Germany Exec & IT: Rustam is in IT alone, with one open task. */
  deIt: FakeLinear;
  ukOps: FakeLinear;
  ukExec: FakeLinear;
  /** The web chat over the same bot, when asked for. */
  s?: Started;
  /** Every change sent to any workspace, as `<label> <method> <id>`. */
  sent: () => string[];
}

/** One workspace: Amina, Bek, Rustam and Rais are in every team. */
function workspace(label: string, teams: LinearTeam[], tasks: [team: LinearTeam, title: string][] = []): FakeLinear {
  const user = { id: 'lu-rustam', name: RUSTAM.name, email: RUSTAM.linearEmail };
  const linear = new FakeLinear({
    teams,
    users: [...USERS, user],
    inactive: [],
    pendingInvites: [],
    issues: tasks.map(([team, title], index) => ({
      id: `task-${index}`,
      identifier: `${team.key}-${index}`,
      title,
      url: `https://linear.app/${label.toLowerCase()}/issue/${team.key}-${index}`,
      dueDate: null,
      updatedAt: '2026-11-01T10:00:00.000Z',
      team,
      state: { id: 'todo', name: 'Todo', type: 'unstarted', position: 1 },
      assigneeId: user.id,
      assigneeName: user.name,
      assigneeEmail: user.email,
      description: null,
    })),
  });
  linear.freePlan = true;
  return linear;
}

/** The four workspaces with Amina as the owner; Bek is an exec, or a leader of `leader`, with `country` in the people register. */
async function workspaces(options: { leader?: 'DE' | 'UK'; country?: 'DE' | 'UK' | 'Global' | null; webSearchDailyPerUser?: number; app?: true; transcribe?: Transcriber } = {}): Promise<Workspaces> {
  const events = { id: 'team-ev', key: 'EV', name: 'Events' };
  const operations = { id: 'team-ops', key: 'OPS', name: 'Operations' };
  const it = { id: 'team-it', key: 'IT', name: 'IT' };
  const deOps = workspace('DE_OPS', [events, operations], [[events, 'Book the hall'], [operations, 'Order tea']]);
  const deIt = workspace('DE_IT', [it], [[it, 'Renew the domain']]);
  const ukOps = workspace('UK_OPS', [{ id: 'team-uke', key: 'UKE', name: 'UK Events' }]);
  const ukExec = workspace('UK_EXEC', [{ id: 'team-ukx', key: 'UKX', name: 'UK Leads' }]);
  const access: AccessRegister = { ...register(['OPS']), leaders: options.leader === undefined ? [] : [{ telegramId: TG.bek.id, country: options.leader }] };
  // In the order the client keeps them, by label.
  const all: [string, FakeLinear][] = [['DE_IT', deIt], ['DE_OPS', deOps], ['UK_EXEC', ukExec], ['UK_OPS', ukOps]];
  const bot = {
    register: access,
    people: [RUSTAM],
    linearClient: new WorkspaceLinearClient(all.map(([label, client]) => ({ label, client }))),
    webSearchDailyPerUser: options.webSearchDailyPerUser ?? 0,
    ...(options.transcribe === undefined ? {} : { transcribe: options.transcribe }),
  };
  const s = options.app === undefined ? undefined : await startApp(bot);
  const h = s?.h ?? (await createHarness(bot));
  await h.rawStore.insertRegisterPerson({ name: 'Rustam Testov', email: RUSTAM.linearEmail, source: 'card', now: h.now.value });
  await h.rawStore.insertRegisterPerson({ name: 'Newcomer Test', email: NEW_EMAIL, source: 'card', now: h.now.value });
  if (options.country !== undefined) await h.rawStore.insertRegisterPerson({ name: 'Bek', telegramId: TG.bek.id, country: options.country, source: 'card', now: h.now.value });
  return { h, access, deOps, deIt, ukOps, ukExec, ...(s === undefined ? {} : { s }), sent: () => all.flatMap(([label, { mutations }]) => mutations.map(({ method, args }) => `${label} ${method} ${typeof args[0] === 'string' ? args[0] : (args[0] as { email: string }).email}`)) };
}

type Presser = typeof TG.amina;

/** `who` writes `said` in the private chat and the model answers with these calls; the cards then waiting there. */
async function wish(h: Harness, who: Presser, said: string, ...calls: { name: string; input: unknown }[]): Promise<ShownMessage[]> {
  h.model.script(calls.length === 1 ? tool(calls[0]!.name, calls[0]!.input) : tools(...calls), text('Done.'));
  await h.send(privateText(who, said));
  return h.tg.cardsIn(who.id);
}

/** Presses the card; what it then says. */
async function pressed(h: Harness, who: Presser, card: ShownMessage): Promise<string> {
  await h.press(who, card, '✅ Do it');
  return h.tg.message(who.id, card.messageId).text;
}

const lastError = (h: Harness): string => errorOf(h, h.model.requests.length - 1);
/** Runs `change` once, right after the first change of access was sent to this workspace. */
function afterFirstSuspension(linear: FakeLinear, change: () => void | Promise<void>): void {
  const suspend = linear.suspendAccount.bind(linear);
  linear.suspendAccount = async (id, authorize) => {
    await suspend(id, authorize);
    await change();
  };
}
/** Changes the country in Bek's entry of the people register. */
async function moveBek(h: Harness, country: 'DE' | 'UK'): Promise<void> {
  const entry = (await h.rawStore.findRegisterPersonByContact({ telegramId: TG.bek.id }))!;
  if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { country } });
  else (h.rawStore as MemoryStore).register.set(entry.id, { ...entry, country });
}

/** Rustam's account in this workspace gets other fields. */
function changeRustam(linear: FakeLinear, fields: Partial<LinearUser>): void {
  const at = linear.users.findIndex(({ id }) => id === 'lu-rustam');
  linear.users[at] = { ...linear.users[at]!, ...fields };
}
/** Runs `change` within the next read of this workspace's people, a part of the check of the right to act. */
function duringNextRightCheck(linear: FakeLinear, change: () => void): void {
  const read = linear.workspacePeople.bind(linear);
  linear.workspacePeople = () => {
    linear.workspacePeople = read;
    change();
    return read();
  };
}
const suspendAt = (workspace: string) => ({ name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: [workspace] } });

describe('one card takes a person out of every workspace', () => {
  it('names each workspace with the open tasks there, and one press suspends in all four', async () => {
    const { h, sent, deOps } = await workspaces();
    const cards = await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND);

    expect(cards.map((card) => card.text)).toEqual(['Suspend in Linear\n\nRustam Testov (rustam@example.test)\nDE_EXEC_IT: Loses access to the whole workspace. 1 open task stays with them: "Renew the domain".\nDE_OPS_INFOCOM: Loses access to the whole workspace. 2 open tasks stay with them: "Book the hall", "Order tea".\nUK_EXEC: Loses access to the whole workspace. No open tasks.\nUK_OPS: Loses access to the whole workspace. No open tasks.']);
    expect(sent()).toEqual([]);

    expect(await pressed(h, TG.amina, cards[0]!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Suspended. 1 open task is still with them.\nDE_OPS_INFOCOM: Suspended. 2 open tasks are still with them.\nUK_EXEC: Suspended.\nUK_OPS: Suspended.\nLetting them back in undoes the suspension.');
    expect(sent()).toEqual(['DE_IT suspendAccount lu-rustam', 'DE_OPS suspendAccount lu-rustam', 'UK_EXEC suspendAccount lu-rustam', 'UK_OPS suspendAccount lu-rustam']);
    expect(deOps.inactive).toEqual(['lu-rustam']);
    expect((await h.actionLog()).map(({ kind, linearIdentifier, outcome }) => [kind, linearIdentifier, outcome])).toEqual([
      ['linear_suspend', 'workspace:DE_IT', 'done'],
      ['linear_suspend', 'workspace:DE_OPS', 'done'],
      ['linear_suspend', 'workspace:UK_EXEC', 'done'],
      ['linear_suspend', 'workspace:UK_OPS', 'done'],
    ]);
    expect((await h.auditIds()).map(({ step }) => step)).toEqual([1, 2, 3, 4]);
  });

  it.each<[string, string, ModelCall, string, (string | number)[][]]>([
    [
      'a suspension',
      'take Rustam out of Germany',
      { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_IT', 'DE_OPS'] } },
      'Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Suspended.\nDE_OPS_INFOCOM: Linear did not answer, so this may be done. Check there before asking again.\nLetting them back in undoes the suspension.',
      [[1, 'first', 'done'], [2, 'workspace:DE_OPS', 'interrupted']],
    ],
    [
      'an invite',
      'invite Newcomer to IT, EV and UKE',
      inviteTo('Newcomer Test', ['IT', 'EV', 'UKE']),
      `Newcomer Test (${NEW_EMAIL})\nDE_EXEC_IT: Invited to team IT.\nDE_OPS_INFOCOM: ⚠️ Not confirmed, it may already be in Linear. Check before asking again.\nUK_OPS: Not done, the run was interrupted before this.`,
      // What the run stopped at is logged last.
      [[1, 'first', 'done'], [3, 'workspace:UK_OPS team:UK Events', 'interrupted'], [2, 'workspace:DE_OPS team:Events', 'interrupted']],
    ],
    [
      'a removal',
      'take Rustam out of IT, EV and UKE',
      remove('IT', 'EV', 'UKE'),
      'Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Suspended.\nDE_OPS_INFOCOM: Linear did not answer, so this may be done. Check there before asking again.\nUK_OPS: Not done, the run was interrupted before this.\nLetting them back in undoes the suspension.',
      [[1, 'first', 'done'], [3, 'workspace:UK_OPS', 'interrupted'], [2, 'workspace:DE_OPS team:Events', 'interrupted']],
    ],
  ])('logs every place of %s that a restart left without a row and says what is known of each', async (_what, words, call, shown, rows) => {
    const { h } = await workspaces();
    const [card] = await wish(h, TG.amina, words, call);
    const id = parseCallbackData(card!.buttons[0]!.data!)!.id;
    await h.store.claimPending(id, h.now.value);
    await h.rawStore.logAction({ at: h.now.value, telegramUserId: TG.amina.id, kind: call.name as 'linear_suspend', linearIdentifier: 'first', outcome: 'done', actionId: id, step: 1 });

    await h.app.recover();

    const steps = await h.auditIds();
    expect((await h.actionLog()).map(({ linearIdentifier, outcome }, index) => [steps[index]!.step, linearIdentifier, outcome])).toEqual(rows);
    expect(h.tg.message(TG.amina.id, card!.messageId).text).toBe(shown);
  });

  it.each<[string, string, ModelCall, (deIt: FakeLinear) => unknown, 'inviteToWorkspace' | 'suspendAccount', string]>([
    [
      'an invite that was open already',
      'invite Newcomer to IT, EV and UKE',
      inviteTo('Newcomer Test', ['IT', 'EV', 'UKE']),
      (deIt) => deIt.pendingInvites.push(NEW_EMAIL),
      'inviteToWorkspace',
      `Newcomer Test (<code>${NEW_EMAIL}</code>)\nDE_EXEC_IT: Already has a pending Linear invite. Nothing changed.\nDE_OPS_INFOCOM: ⚠️ Not confirmed, it may already be in Linear. Check before asking again.\nUK_OPS: Not done, the run was interrupted before this.`,
    ],
    [
      'an account that was suspended already',
      'take Rustam out of Linear',
      SUSPEND,
      (deIt) => deIt.inactive.push('lu-rustam'),
      'suspendAccount',
      'Rustam Testov (<code>rustam@example.test</code>)\nDE_EXEC_IT: Already suspended.\nDE_OPS_INFOCOM: Linear did not answer, so this may be done. Check there before asking again.\nUK_EXEC: Not done, the run was interrupted before this.\nUK_OPS: Not done, the run was interrupted before this.',
    ],
  ])('says after a restart in the middle of a card that nothing changed for %s', async (_what, words, call, meanwhile, method, shown) => {
    const { h, deIt, deOps } = await workspaces();
    const [card] = await wish(h, TG.amina, words, call);
    meanwhile(deIt);
    let goOn!: () => void;
    const held = new Promise<void>((resolve) => (goOn = resolve));
    const atSecond = new Promise<void>((reached) => {
      deOps[method] = async () => {
        reached();
        await held;
        throw new Error('stopped');
      };
    });
    await h.deliver(callback(TG.amina, TG.amina.id, card!.buttons[0]!.data!, card!.messageId));
    await atSecond;

    const restarted = await createHarness({ store: h.store, now: h.now.value });
    await restarted.app.recover();

    // Before the check: the press holds the lock of every such card.
    goOn();
    await h.app.idle();
    expect(restarted.tg.callsOf('editMessageText').map(({ payload }) => [payload.message_id, payload.text])).toEqual([[card!.messageId, shown]]);
  });

  it.each<[string, (h: Harness, card: ShownMessage) => Promise<unknown>, string]>([
    ['a press', (h, card) => pressed(h, TG.amina, card), 'done'],
    [
      'a restart',
      async (h, card) => {
        await h.store.claimPending(parseCallbackData(card.buttons[0]!.data!)!.id, h.now.value);
        await h.app.recover();
      },
      'interrupted',
    ],
  ])('keeps the one row of a card with one place without a number after %s', async (_what, end, outcome) => {
    const { h } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of DE Ops', suspendAt('DE_OPS'));

    await end(h, card!);

    expect((await h.auditIds()).map((row) => [row.step, row.outcome])).toEqual([[null, outcome]]);
  });

  it('lists the titles of open tasks once where places share them, two at most, and counts the rest', async () => {
    const { h, deOps, deIt } = await workspaces();
    const titles = ['Book the hall', 'Order tea', 'Print posters', 'Send the call', 'Pay the deposit'];
    for (const linear of [deOps, deIt]) {
      const held = linear.issues[0]!;
      linear.issues.splice(0, linear.issues.length, ...titles.map((title, index) => ({ ...held, id: `task-${index}`, identifier: `${held.team.key}-${index}`, title })));
    }
    const [card] = await wish(h, TG.amina, 'take Rustam out of Germany', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_IT', 'DE_OPS'] } });

    expect(card!.text).toBe('Suspend in Linear\n\nRustam Testov (rustam@example.test)\nDE_EXEC_IT: Loses access to the whole workspace. 5 open tasks stay with them: "Book the hall", "Order tea" and 3 more.\nDE_OPS_INFOCOM: Loses access to the whole workspace. 5 open tasks stay with them.');
  });

  it('names the person on each line where Linear calls them by several names', async () => {
    const { h, deIt } = await workspaces();
    changeRustam(deIt, { name: 'Rustam T.' });
    const [card] = await wish(h, TG.amina, 'take Rustam out of Germany', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_IT', 'DE_OPS'] } });

    expect(card!.text).toBe('Suspend in Linear\n\nRustam T., Rustam Testov (rustam@example.test)\nIn the register: Rustam Testov\nDE_EXEC_IT: Rustam T. loses access to the whole workspace. 1 open task stays with them: "Renew the domain".\nDE_OPS_INFOCOM: Rustam Testov loses access to the whole workspace. 2 open tasks stay with them: "Book the hall", "Order tea".');
    expect(await pressed(h, TG.amina, card!)).toBe('Rustam T., Rustam Testov (rustam@example.test)\nIn the register: Rustam Testov\nDE_EXEC_IT: Rustam T. is suspended. 1 open task is still with them.\nDE_OPS_INFOCOM: Rustam Testov is suspended. 2 open tasks are still with them.\nLetting them back in undoes the suspension.');
  });

  it('leaves the name the title has out of the notes on what is not on the card', async () => {
    const { h, deOps, ukOps } = await workspaces();
    deOps.members['team-ops'] = ['lu-amina'];
    ukOps.users.splice(ukOps.users.findIndex(({ id }) => id === 'lu-rustam'), 1);
    const [card] = await wish(h, TG.amina, 'take Rustam out of EV, OPS and UKE', remove('EV', 'OPS', 'UKE'));

    expect(card!.text.split('\n').slice(-2)).toEqual(['Not in team Operations (DE_OPS_INFOCOM).', 'Not included: UK_OPS, no account there.']);
  });

  it.each(['FORBIDDEN', 'INPUT_ERROR', 'REJECTED'])('says of a place Linear refuses with %s that nothing changed there, and does the others', async (code) => {
    const { h, deIt, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND);
    deIt.failOn.suspendAccount = new LinearError('Linear returned GraphQL errors: secret detail', code);

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: ⚠️ Linear refused this. Nothing changed.\nDE_OPS_INFOCOM: Suspended. 2 open tasks are still with them.\nUK_EXEC: Suspended.\nUK_OPS: Suspended.\nLetting them back in undoes the suspension.');
    expect(deIt.inactive).toEqual([]);
    expect(sent()).toHaveLength(4);
  });

  it('says of a place whose answer was lost that it may be done, and does the others', async () => {
    const { h, ukOps, ukExec } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND);
    ukOps.failOn.suspendAccount = new LinearError('no answer', 'NETWORK', { mayHaveWritten: true });

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Suspended. 1 open task is still with them.\nDE_OPS_INFOCOM: Suspended. 2 open tasks are still with them.\nUK_EXEC: Suspended.\nUK_OPS: Linear did not answer, so this may be done. Check there before asking again.\nLetting them back in undoes the suspension.');
    expect(ukExec.inactive).toEqual(['lu-rustam']);
    expect((await h.actionLog()).map(({ outcome }) => outcome)).toEqual(['done', 'done', 'done', 'unconfirmed']);
  });

  it('names the person as Linear does on the card and in the result, with the name in the register beside it', async () => {
    const { h, deIt } = await workspaces();
    // A name that ends in a period ends its sentence too.
    changeRustam(deIt, { name: 'Rustam T.' });
    const [card] = await wish(h, TG.amina, 'suspend Rustam Testov', suspendAt('DE_IT'));

    expect(card!.text).toBe('Suspend in Linear\n\nRustam T. (rustam@example.test)\nIn the register: Rustam Testov\nDE_EXEC_IT: Loses access to the whole workspace. 1 open task stays with them: "Renew the domain".');
    expect(await pressed(h, TG.amina, card!)).toBe('Rustam T. (rustam@example.test)\nIn the register: Rustam Testov\nDE_EXEC_IT: Suspended. 1 open task is still with them.\nLetting them back in undoes the suspension.');
  });

  it('asks back with both names when the words fit the register entry and not the name in Linear, unless the address is written', async () => {
    const { h, deIt } = await workspaces();
    changeRustam(deIt, { name: 'Malika Karimova' });

    expect(await wish(h, TG.amina, 'suspend Rustam in Germany', suspendAt('DE_IT'))).toEqual([]);
    expect(lastError(h)).toBe('Linear calls the person with the address rustam@example.test Malika Karimova, the register calls them Rustam Testov. Ask which person they mean, with the email address written in their own message. Nothing was proposed.');
    const cards = await wish(h, TG.amina, `suspend ${RUSTAM.linearEmail}`, { name: 'linear_suspend', input: { person: RUSTAM.linearEmail, workspaces: ['DE_IT'] } });
    expect(cards.map((card) => card.text.split('\n').slice(2, 4))).toEqual([['Malika Karimova (rustam@example.test)', 'In the register: Rustam Testov']]);
  });

  it('says who is suspended already without a card', async () => {
    const { h, deOps, deIt, ukOps, ukExec } = await workspaces();
    for (const linear of [deOps, deIt, ukOps, ukExec]) linear.inactive.push('lu-rustam');

    expect(await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND)).toEqual([]);
    expect(result(h, 1)).toEqual({ status: 'already_so', message: 'Rustam Testov is already suspended in DE_EXEC_IT. Rustam Testov is already suspended in DE_OPS_INFOCOM. Rustam Testov is already suspended in UK_EXEC. Rustam Testov is already suspended in UK_OPS. Nothing was proposed.' });
  });

  it('points to canceling the invite for a person who has not accepted it', async () => {
    const { h, deOps } = await workspaces();
    deOps.invite('lu-rustam');

    expect(await wish(h, TG.amina, 'suspend Rustam in Germany', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } })).toEqual([]);
    expect(lastError(h)).toBe('Not included: DE_OPS_INFOCOM, Rustam Testov has not accepted the invite yet, ask me to cancel the invite instead. Nothing was proposed.');
  });

  it('asks back when the name in the message fits two people', async () => {
    const { h } = await workspaces();
    await h.rawStore.insertRegisterPerson({ name: 'Rustam Probov', email: 'probov@example.test', source: 'card', now: h.now.value });

    expect(await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND)).toEqual([]);
    expect(lastError(h)).toBe('The words of the message fit more than one person: Rustam Testov, Rustam Probov. Ask which one they mean, by full name or email address. Nothing was proposed.');
  });
});

describe('the right to change access is read again before every change', () => {
  it('refuses a person who became an exec between the card and the press', async () => {
    const { h, access, deOps, sent } = await workspaces({ leader: 'DE' });
    changeRustam(deOps, { name: 'Rustam T.' });
    const [card] = await wish(h, TG.bek, 'suspend Rustam in Germany', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } });
    access.leaders = [...access.leaders!, { telegramId: RUSTAM.telegramId, country: 'DE' }];

    expect(await pressed(h, TG.bek, card!)).toBe('Rustam T. (rustam@example.test)\nIn the register: Rustam Testov\nDE_OPS_INFOCOM: Not done, only the owner of Rais can do this for them.');
    expect(sent()).toEqual([]);
  });

  it.each<[string, Presser, string[], string, string]>([
    ['the owner, a member of none of them', TG.amina, [], '2 open tasks stay with them: "Book the hall", "Order tea".', 'Suspended. 2 open tasks are still with them.'],
    ['a leader in one of the two teams', TG.bek, ['team-ev'], '1 open task in your teams stays with them: "Book the hall".', 'Suspended. 1 open task in your teams is still with them.'],
    ['a leader in neither team', TG.bek, [], 'No open tasks in your teams.', 'Suspended. No open tasks in your teams.'],
  ])('names and counts the open tasks of the teams of whoever asks alone, for %s', async (_who, asker, teams, tasks, result) => {
    const { h, deOps } = await workspaces({ leader: 'DE' });
    for (const [team, members] of Object.entries(deOps.members)) if (!teams.includes(team)) members.splice(0, members.length, ...members.filter((id) => id !== 'lu-bek' && id !== 'lu-amina'));
    const [card] = await wish(h, asker, 'suspend Rustam in DE Ops', suspendAt('DE_OPS'));

    expect([card!.text, await pressed(h, asker, card!)]).toEqual([
      `Suspend in Linear\n\nRustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Loses access to the whole workspace. ${tasks}`,
      `Rustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: ${result}\nLetting them back in undoes the suspension.`,
    ]);
  });

  it('stops after the first place when the asker is no leader any more', async () => {
    const { h, access, deIt, sent } = await workspaces({ leader: 'DE' });
    const [card] = await wish(h, TG.bek, 'take Rustam out of Linear', SUSPEND);
    afterFirstSuspension(deIt, () => void (access.leaders = []));

    expect(await pressed(h, TG.bek, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Suspended. 1 open task in your teams is still with them.\nDE_OPS_INFOCOM: Not done, only the top leadership of Germany can do this.\nLetting them back in undoes the suspension.');
    expect(sent()).toEqual(['DE_IT suspendAccount lu-rustam']);
  });

  it('stops after the first place when the asker has left the leadership group', async () => {
    const { h, deIt, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND);
    afterFirstSuspension(deIt, () => h.revoke(TG.amina));

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Suspended. 1 open task is still with them.\nDE_OPS_INFOCOM: Not done, you may no longer do this.\nUK_EXEC: Not done, you may no longer do this.\nUK_OPS: Not done, you may no longer do this.\nLetting them back in undoes the suspension.');
    expect(sent()).toEqual(['DE_IT suspendAccount lu-rustam']);
  });

  it.each<[string, { role: string } | { email: string }]>([
    ['changed the role of the entry', { role: 'Coordinator' }],
    ['corrected the address, once a sync had linked the account', { email: 'malika.right@example.test' }],
  ])('refuses an exec a person whose rank rests on an address the exec wrote, also after the owner %s', async (_what, edit) => {
    const { h, access, deIt, sent } = await workspaces({ country: 'DE' });
    // Rustam is an exec, and his account here has an address nobody has listed.
    access.exec = [...access.exec, RUSTAM.telegramId];
    const unlisted = 'rustam.private@example.test';
    changeRustam(deIt, { email: unlisted });
    const refusal = async (): Promise<string> => {
      const before = h.tg.cardsIn(TG.bek.id).length;
      expect(await wish(h, TG.bek, `suspend ${unlisted}`, { name: 'linear_suspend', input: { person: unlisted, workspaces: ['DE_IT'] } })).toHaveLength(before);
      return lastError(h);
    };
    const noProof = 'Not included: DE_EXEC_IT, I cannot tell what role Rustam Testov has, so only the owner of Rais can do this. Nothing was proposed.';
    const malika = (await h.rawStore.insertRegisterPerson({ name: 'Malika Probova', telegramId: 9100, email: 'malika@example.test', source: 'card', now: h.now.value }))!;
    const update = (fields: object) => ({ name: 'update_person', input: { person: 'Malika Probova', ...fields } });

    await pressed(h, TG.bek, (await wish(h, TG.bek, `Malika Probova has the address ${unlisted}`, update({ email: unlisted }))).at(-1)!);
    expect(await refusal()).toBe(noProof);
    await h.rawStore.fillRegisterPerson(malika.id, { linearId: 'DE_IT:lu-rustam' }, h.now.value);
    await pressed(h, TG.amina, (await wish(h, TG.amina, `Malika Probova: ${Object.values(edit)[0]}`, update(edit))).at(-1)!);

    expect(await h.rawStore.findRegisterPersonByContact({ telegramId: 9100 })).toMatchObject({ ...edit, linearId: 'DE_IT:lu-rustam', updatedBy: TG.amina.id });
    expect(await refusal()).toBe(noProof);
    expect(sent()).toEqual([]);
  });

  it('checks the access of the asker after the right to act on the person, as the last thing before the send', async () => {
    const { h, deIt, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'suspend Rustam in Germany', suspendAt('DE_IT'));
    duringNextRightCheck(deIt, () => h.revoke(TG.amina));
    await pressed(h, TG.amina, card!);

    expect(sent()).toEqual([]);
  });

  it('posts no card when the asker leaves the leadership group while the card is built', async () => {
    const { h, deIt } = await workspaces();
    // Within the minute in which an earlier answer about the membership still stands for everything but a fresh check.
    duringNextRightCheck(deIt, () => h.tg.setStatus(GROUP_ID, TG.amina.id, 'left'));

    expect(await wish(h, TG.amina, 'suspend Rustam in Germany', suspendAt('DE_IT'))).toEqual([]);
    expect(h.logs.join('')).toContain('"event":"linear_people_refused","tool":"linear_suspend","reason":"not_exec"');
  });

  it('runs a card only from the private chat', async () => {
    const { h, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'suspend Rustam in Germany', suspendAt('DE_IT'));
    if (usingPrisma()) await testPrisma().pendingAction.updateMany({ data: { chatId: BigInt(GROUP_ID) } });
    else for (const row of (h.rawStore as MemoryStore).pending.values()) row.chatId = GROUP_ID;
    await h.press(TG.amina, { ...card!, chatId: GROUP_ID }, '✅ Do it');

    expect(sent()).toEqual([]);
    expect((await h.actionLog()).map(({ outcome }) => outcome)).toEqual(['failed']);
  });

  it('runs a card only for somebody who is still an exec, not for one who is only a member by now', async () => {
    const { h, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'suspend Rustam in Germany', suspendAt('DE_IT'));
    h.tg.setStatus(DE_MEMBERS, TG.amina.id, 'member');
    h.revoke(TG.amina);
    await pressed(h, TG.amina, card!);

    expect(sent()).toEqual([]);
  });

  it('refuses a removal whose membership is of another team by now', async () => {
    const { h, deOps, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of EV', remove('EV'));
    const read = deOps.account.bind(deOps);
    deOps.account = async (id) => {
      const account = await read(id);
      return account && { ...account, memberships: account.memberships.map((held) => (held.team.key === 'EV' ? { ...held, team: IT } : held)) };
    };

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Not done, this is no longer as the card showed it, ask me again.');
    expect(sent()).toEqual([]);
  });

  it('refuses a place whose account has another address than the card', async () => {
    const { h, deIt, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND);
    changeRustam(deIt, { email: 'somebody.else@example.test' });

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Not done, this is no longer as the card showed it, ask me again.\nDE_OPS_INFOCOM: Suspended. 2 open tasks are still with them.\nUK_EXEC: Suspended.\nUK_OPS: Suspended.\nLetting them back in undoes the suspension.');
    expect(sent()).toEqual(['DE_OPS suspendAccount lu-rustam', 'UK_EXEC suspendAccount lu-rustam', 'UK_OPS suspendAccount lu-rustam']);
  });

  it('leaves one of the last two active people when both are suspended at once', async () => {
    const { h, ukExec, sent } = await workspaces();
    await h.rawStore.insertRegisterPerson({ name: 'Sardor Probov', email: 'sardor@example.test', source: 'card', now: h.now.value });
    ukExec.users.push({ id: 'lu-sardor', name: 'Sardor Probov', email: 'sardor@example.test' });
    ukExec.inactive.push('lu-amina', 'lu-bek');
    const at = { workspaces: ['UK_EXEC'] };
    const [first] = await wish(h, TG.amina, 'suspend Rustam in UK Exec', { name: 'linear_suspend', input: { person: 'Rustam Testov', ...at } });
    const second = (await wish(h, TG.amina, 'suspend Sardor in UK Exec', { name: 'linear_suspend', input: { person: 'Sardor Probov', ...at } })).at(-1)!;
    expect(second.messageId).not.toBe(first!.messageId);

    const texts = await Promise.all([pressed(h, TG.amina, first!), pressed(h, TG.amina, second)]);

    // Which press comes first is open on a real database.
    const [gone, kept, sentFor] = texts[0].includes('Suspended.') ? ['Rustam Testov', 'Sardor Probov', 'lu-rustam'] : ['Sardor Probov', 'Rustam Testov', 'lu-sardor'];
    const head = (name: string): string => `${name} (${name === 'Rustam Testov' ? 'rustam' : 'sardor'}@example.test)`;
    expect([...texts].sort()).toEqual([`${head(gone)}\nUK_EXEC: Suspended.\nLetting them back in undoes the suspension.`, `${head(kept)}\nUK_EXEC: Not done, they are the last active person there.`].sort());
    expect(sent()).toEqual([`UK_EXEC suspendAccount ${sentFor}`]);
  });
});

describe('linear_remove', () => {
  it('takes a person out of one team, and suspends where the team is the last one', async () => {
    const { h, deOps, deIt, sent } = await workspaces();
    const cards = await wish(h, TG.amina, 'take Rustam out of EV and IT', remove('EV', 'IT'));

    expect(cards.map((card) => card.text)).toEqual(['Remove from a Linear team\n\nRustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Loses access to team Events. 1 open task stays with them: "Book the hall".\nDE_EXEC_IT: Nobody can leave their last team (IT), so this suspends. Loses access to the whole workspace. 1 open task stays with them: "Renew the domain".']);
    expect(await pressed(h, TG.amina, cards[0]!)).toBe('Rustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Out of team Events. 1 open task is still with them.\nDE_EXEC_IT: Suspended. 1 open task is still with them.\nLetting them back in undoes the suspension.');
    expect(sent()).toEqual(['DE_IT suspendAccount lu-rustam', 'DE_OPS removeTeamMembership team-ev/lu-rustam']);
    expect([deOps.members['team-ev'], deOps.inactive, deIt.members['team-it'], deIt.inactive]).toEqual([['lu-amina', 'lu-bek', 'lu-bot'], [], ['lu-amina', 'lu-bek', 'lu-bot', 'lu-rustam'], ['lu-rustam']]);
  });

  it('heads the card as a suspension when the last team is all there is', async () => {
    const { h } = await workspaces();
    const cards = await wish(h, TG.amina, 'take Rustam out of IT', remove('IT'));

    expect(cards.map((card) => card.text)).toEqual(['Suspend in Linear\n\nRustam Testov (rustam@example.test)\nDE_EXEC_IT: Nobody can leave their last team (IT), so this suspends. Loses access to the whole workspace. 1 open task stays with them: "Renew the domain".']);
  });

  it('never leaves a person without a team when the other one went away after the card', async () => {
    const { h, deOps, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of EV', remove('EV'));
    deOps.members['team-ops'] = ['lu-amina'];

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Not done, it is now their last team there, ask me to suspend instead.');
    expect(sent()).toEqual([]);
  });

  it('suspends nobody for leaving the last team who is in another team by the time of the press', async () => {
    const { h, deIt, sent } = await workspaces();
    const [card] = await wish(h, TG.amina, 'take Rustam out of IT', remove('IT'));
    deIt.teams.push({ id: 'team-new', key: 'NEW', name: 'New team' });
    deIt.members['team-new'] = ['lu-rustam'];

    expect(await pressed(h, TG.amina, card!)).toBe('Rustam Testov (rustam@example.test)\nDE_EXEC_IT: Not done, they are in another team there by now, ask me again.');
    expect(sent()).toEqual([]);
  });

  it('lets an exec take a person out of the own team and names who can suspend', async () => {
    const { h, deOps } = await workspaces({ country: 'DE' });
    deOps.members['team-ops'] = ['lu-amina', 'lu-rustam'];
    const cards = await wish(h, TG.bek, 'take Rustam out of EV', remove('EV'));

    expect(cards.map((card) => card.text)).toEqual(['Remove from a Linear team\n\nRustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Loses access to team Events. 1 open task in your teams stays with them: "Book the hall".\nStays in DE_OPS_INFOCOM. Only the top leadership of Germany can suspend there.']);
  });

  it('refuses an exec to suspend where Rais may not see every team', async () => {
    const { h, deOps } = await workspaces({ country: 'DE' });
    deOps.freePlan = false;

    expect(await wish(h, TG.bek, 'suspend Rustam in Germany', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } })).toEqual([]);
    expect(lastError(h)).toBe('Not included: DE_OPS_INFOCOM, Rustam Testov may be in teams I cannot see, only the top leadership of Germany can do this. Nothing was proposed.');
  });
});

describe('linear_reactivate and linear_cancel_invite', () => {
  it('lets a person back in wherever they are suspended, on one card', async () => {
    const { h, deOps, ukExec, sent } = await workspaces();
    deOps.inactive.push('lu-rustam');
    ukExec.inactive.push('lu-rustam');
    const cards = await wish(h, TG.amina, 'let Rustam back into Linear', REACTIVATE);

    expect(cards.map((card) => card.text)).toEqual(['Let back into Linear\n\nRustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Gets access back, in Events, Operations.\nUK_EXEC: Gets access back, in UK Leads.\nAlready has access to DE_EXEC_IT.\nAlready has access to UK_OPS.']);
    expect(await pressed(h, TG.amina, cards[0]!)).toBe('Rustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Has access again.\nUK_EXEC: Has access again.\nSuspending undoes this.');
    expect(sent()).toEqual(['DE_OPS reactivateAccount lu-rustam', 'UK_EXEC reactivateAccount lu-rustam']);
  });

  it.each([
    ['one of the teams the person comes back to', ['team-ev'], ', in Events'],
    ['none of them', [], ''],
  ])('names the teams of the leader who asks alone, a member of %s, and says that others may stay', async (_which, teams, named) => {
    const { h, deOps } = await workspaces({ leader: 'DE' });
    deOps.inactive.push('lu-rustam');
    for (const [team, members] of Object.entries(deOps.members)) if (!teams.includes(team)) members.splice(0, members.length, ...members.filter((id) => id !== 'lu-bek'));

    const [card] = await wish(h, TG.bek, 'let Rustam back into DE Ops', { name: 'linear_reactivate', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } });

    expect(card!.text).toBe(`Let back into Linear\n\nRustam Testov (rustam@example.test)\nDE_OPS_INFOCOM: Gets access back${named}. Only your teams are named, others may stay.`);
  });

  it('says of a person who has not accepted the invite that there is nothing to let back in', async () => {
    const { h, deOps } = await workspaces();
    deOps.invite('lu-rustam');

    expect(await wish(h, TG.amina, 'let Rustam back into Germany', { name: 'linear_reactivate', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } })).toEqual([]);
    expect(lastError(h)).toBe('Not included: DE_OPS_INFOCOM, Rustam Testov has not accepted the invite yet. Nothing was proposed.');
  });

  it('cancels the open invites of an address on one card', async () => {
    const { h, deOps, ukOps, sent } = await workspaces();
    deOps.pendingInvites.push(NEW_EMAIL);
    ukOps.pendingInvites.push(NEW_EMAIL);
    const cards = await wish(h, TG.amina, `cancel the invite of ${NEW_EMAIL}`, { name: 'linear_cancel_invite', input: { person: NEW_EMAIL } });

    expect(cards.map((card) => card.text)).toEqual([`Cancel a Linear invite\n\nNewcomer Test (${NEW_EMAIL})\nDE_OPS_INFOCOM: The open invite stops working.\nUK_OPS: The open invite stops working.`]);
    expect(await pressed(h, TG.amina, cards[0]!)).toBe(`Newcomer Test (${NEW_EMAIL})\nDE_OPS_INFOCOM: The invite is canceled.\nUK_OPS: The invite is canceled.`);
    expect(sent()).toEqual([`DE_OPS cancelInvite invite/${NEW_EMAIL}`, `UK_OPS cancelInvite invite/${NEW_EMAIL}`]);
  });
});

describe("access is changed only on the asker's own words", () => {
  const SAID = 'suspend Rustam Testov in Linear';
  const quoted = { message_id: 900, date: 0, chat: privateChat(TG.amina), from: TG.bek, text: SAID };

  it('is still proposed once the tasks of the person were listed for the same message', async () => {
    const { h } = await workspaces();
    h.model.script(tool('list_issues', {}), tool(SUSPEND.name, SUSPEND.input), text('Confirm the card.'));

    await h.send(privateText(TG.amina, `What does Rustam still have open? Then ${SAID}`));

    expect(h.tg.cardsIn(TG.amina.id)).toHaveLength(1);
  });

  it.each<[string, (h: Harness) => Parameters<Harness['send']>[0]]>([
    ['a document', (h) => {
      const bytes = Buffer.from('%PDF-1.4\n/Type /Pages\n/Type /Page\n%%EOF', 'latin1');
      h.tg.addFile('list1', bytes);
      return documentMessage(TG.amina, privateChat(TG.amina), { id: 'list1', name: 'list.pdf', mime: 'application/pdf', size: bytes.length }, SAID);
    }],
    ['a forwarded message', () => privateText(TG.amina, SAID, { forward_origin: { type: 'user', sender_user: TG.bek, date: 0 } })],
    ["a reply to somebody's message", () => privateText(TG.amina, SAID, { reply_to_message: quoted })],
    ['a quoted part of a message', () => privateText(TG.amina, SAID, { quote: { text: SAID, position: 0 } })],
  ])('refuses %s', async (_what, update) => {
    const { h, sent } = await workspaces();
    h.model.script(tool(SUSPEND.name, SUSPEND.input), text('Done.'));
    await h.send(update(h));

    expect(lastError(h)).toBe(PEOPLE_NOT_OWN_WORDS);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(sent()).toEqual([]);
  });

  const turnOf = (facts: Partial<TurnFacts>): TurnFacts => ({ messageId: 1, date: new Date(0), chatTitle: null, stored: [], cards: { posted: 0 }, pings: newTurnPings(), ...facts });
  it.each<[string, TurnFacts | undefined, fileTurn: boolean, taken: boolean]>([
    ['a plain message in Telegram', turnOf({ inviteEligible: true }), false, true],
    ['a typed message in the app', turnOf({ typedInApp: true }), false, true],
    ['a turn of neither kind', turnOf({}), false, false],
    ['no turn', undefined, false, false],
    ['a turn with a file', turnOf({ inviteEligible: true }), true, false],
    ["a turn that read somebody else's words", turnOf({ inviteEligible: true, othersText: true }), false, false],
    ["a turn that tags somebody else's message", turnOf({ inviteEligible: true, taggedOthers: true }), false, false],
    ['a turn that read a public page', turnOf({ inviteEligible: true, untrusted: true }), false, false],
    ['a routine', turnOf({ typedInApp: true, scheduled: true }), false, false],
  ])("takes %s for the asker's own words or not", (_what, turn, fileTurn, taken) => {
    expect(onlyOwnWords(turn, fileTurn)).toBe(taken);
  });

  function searched() {
    const found = { type: 'web_search_result' as const, url: 'https://example.org/a', title: 'A page', page_age: null, encrypted_content: 'opaque' };
    return message([
      { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'q' }, caller: { type: 'direct' } },
      { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', caller: { type: 'direct' }, content: [found] },
    ], 'pause_turn', { server_tool_use: { web_fetch_requests: 0, web_search_requests: 1 } });
  }

  /** Amina's private chat in the app, with Rustam in one workspace. */
  async function app(options: Parameters<typeof startApp>[0] = {}, ...before: ReturnType<typeof message>[]) {
    const s = await startApp({ register: register(['OPS']), linearClient: new WorkspaceLinearClient([{ label: 'DE_IT', client: workspace('DE_IT', [IT]) }]), ...options });
    await s.h.rawStore.insertRegisterPerson({ name: 'Rustam Testov', email: RUSTAM.linearEmail, source: 'card', now: s.h.now.value });
    s.h.model.script(...before, tool(SUSPEND.name, SUSPEND.input), text('Done.'));
    return s;
  }

  it('takes a message typed in the app', async () => {
    const s = await app();
    expect((await askInApp(s, SAID)).status).toBe(200);

    expect(result(s.h, 1)).toEqual({ status: 'awaiting_confirmation' });
    expect(s.h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(['Suspend in Linear\n\nRustam Testov (rustam@example.test)\nDE_EXEC_IT: Loses access to the whole workspace. No open tasks.']);
    // The app is told what a line does at its workspace, and reads it from no word of the line.
    const { cards } = JSON.parse((await callApp(s, 'changes', {})).body) as { cards: { items: { facts: unknown[] }[] }[] };
    expect(cards.map(({ items }) => items.map(({ facts }) => facts))).toEqual([[[{ label: 'DE_EXEC_IT', value: 'Loses access to the whole workspace. No open tasks.', act: 'suspend' }]]]);
  });

  it.each<[string, () => Promise<Harness>]>([
    ['a voice message', async () => {
      const s = await app(heard(SAID));
      expect((await speak(s)).status).toBe(200);
      expect((await callApp(s, 'send', { voice: true, clientId: 'client-0001' })).status).toBe(200);
      return s.h;
    }],
    ['a typed message with a file', async () => {
      const s = await app();
      expect((await askInApp(s, SAID, { files: [await uploaded(s, 'the plan')] })).status).toBe(200);
      return s.h;
    }],
    ['a reply to an earlier message', async () => {
      const s = await app();
      await exchange(s.h, null, MAIN_ROW, 'ferry main');
      expect((await askInApp(s, SAID, { reply: { messageId: MAIN_ROW } })).status).toBe(200);
      return s.h;
    }],
    ['a quote of an earlier answer', async () => {
      const s = await app();
      await exchange(s.h, null, MAIN_ROW, 'ferry main');
      expect((await askInApp(s, SAID, { reply: { messageId: MAIN_ROW + 1, quote: 'ferry main answer' } })).status).toBe(200);
      return s.h;
    }],
    ['a turn with a search result', async () => {
      const s = await app({ webSearchDailyPerUser: 5 }, searched());
      expect((await askInApp(s, SAID)).status).toBe(200);
      return s.h;
    }],
  ])('refuses %s in the app', async (_what, said) => {
    expect(lastError(await said())).toBe(PEOPLE_NOT_OWN_WORDS);
  });

  it('refuses a turn that has a search result in it', async () => {
    const { h } = await workspaces({ webSearchDailyPerUser: 5 });
    h.model.script(searched(), tool(SUSPEND.name, SUSPEND.input), text('Done.'));
    await h.send(privateText(TG.amina, SAID));

    expect(lastError(h)).toBe(PEOPLE_NOT_OWN_WORDS);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
  });

  it('refuses a person the message does not name', async () => {
    const { h } = await workspaces();

    expect(await wish(h, TG.amina, 'who left this month?', SUSPEND)).toEqual([]);
    expect(lastError(h)).toBe(PEOPLE_NOT_NAMED);
  });

  it('answers a group with the fixed line before anything is read in Linear', async () => {
    const { h, deOps } = await workspaces();
    h.model.script(tool(SUSPEND.name, SUSPEND.input), text('Done.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} ${SAID}`));

    expect(h.tg.messagesTo(GROUP_ID).map(({ payload }) => payload.text)).toEqual([PEOPLE_PRIVATE_ONLY]);
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(deOps.reads).not.toContain('accountByEmail');
    expect(deOps.reads).not.toContain('account');
  });

  it('proposes nothing in a routine', async () => {
    const { h, sent } = await workspaces();
    const dueAt = new Date(h.now.value.getTime() - 60_000);
    await h.rawStore.routines.create(TG.amina.id, { title: 'Clean up', text: SAID, days: [1, 2, 3, 4, 5, 6, 7], minuteOfDay: 540, quiet: false, on: true, dueAt }, 'refuse', h.now.value);
    h.model.script(tool(SUSPEND.name, SUSPEND.input), text('Done.'));
    await routineRunner({ answer: { ...h.app.answerDeps, botUsername: () => BOT_INFO.username }, delivery: h.app.delivery }).tick();

    expect(lastError(h)).toBe(SCHEDULED_TURN_REFUSAL);
    expect(h.tg.cardsIn(TG.amina.id)).toEqual([]);
    expect(sent()).toEqual([]);
  });
});

const OTHER_NAMED = 'The message names somebody other than the person of the card: Newcomer Test. Give the person it names, or ask which one they mean, by full name or email address. Nothing was proposed.';
const OTHER_ADDRESS = 'The message holds the address of somebody other than the person of the card. Give that address as the person, or ask whom they mean. Nothing was proposed.';

interface Listed {
  id: string;
  messageId: number;
  kind: string;
  state: string;
  replacedBy?: string;
  items?: { act?: string }[];
  results?: { did?: string }[];
}

type ModelCall = { name: string; input: unknown };
const inviteTo = (person: string, team: string | string[]): ModelCall => ({ name: 'linear_invite', input: { person, team } });

/** The cards of `who` as the web chat lists them, oldest first. */
const listed = async (w: Workspaces, who: Presser): Promise<Listed[]> => (JSON.parse((await callApp(w.s!, 'changes', {}, who.id)).body) as { cards?: Listed[] }).cards ?? [];
/** What the page sends with words from the field of a card. */
const changeOf = (card: Listed): object => ({ change: card.id, reply: { messageId: card.messageId } });

let typedSends = 0;
/** `who` sends `words` in the web chat and the model answers with this call. */
function typed(w: Workspaces, who: Presser, words: string, call: ModelCall, body: object = {}): Promise<Raw> {
  w.h.model.script(tool(call.name, call.input), text('Done.'));
  typedSends += 1;
  return askInApp(w.s!, words, { clientId: `client-p${String(typedSends).padStart(4, '0')}`, ...body }, who.id);
}
/** The same, for a message that makes a card; the card. */
async function typedCard(w: Workspaces, who: Presser, words: string, call: ModelCall, body: object = {}): Promise<Listed> {
  expect((await typed(w, who, words, call, body)).status).toBe(200);
  return (await listed(w, who)).at(-1)!;
}

describe('an invite of somebody who is in none of the teams it names', () => {
  /** Bek leads Germany and is in IT alone. */
  const outside = async (): Promise<Workspaces> => {
    const w = await workspaces({ leader: 'DE' });
    w.deOps.projects.push({ ...PROJECTS[0]!, id: 'proj-gala', name: 'Spring gala', teams: [w.deOps.teams[0]!] });
    for (const { members } of [w.deOps, w.ukOps, w.ukExec]) for (const team of Object.keys(members)) members[team] = [];
    return w;
  };
  const toProject = (project: string): ModelCall => ({ name: 'linear_invite', input: { person: 'Rustam Testov', project } });

  it('answers a project of such a team in the words for one that does not exist', async () => {
    const { h, sent } = await outside();

    await wish(h, TG.bek, 'add Rustam to Spring gala in Linear', toProject('Spring gala'));
    const there = lastError(h);
    await wish(h, TG.bek, 'add Rustam to Nowhere at all in Linear', toProject('Nowhere at all'));

    expect(there).toContain('Spring gala');
    expect(there.replaceAll('Spring gala', '#')).toBe(lastError(h).replaceAll('Nowhere at all', '#'));
    expect(h.tg.cardsIn(TG.bek.id)).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('is made for a team of the country they lead, and one of the other country cannot be named, for a removal neither', async () => {
    const { h, sent } = await outside();

    const [card, ...more] = await wish(h, TG.bek, 'add Rustam to EV', inviteTo('Rustam Testov', 'EV'));
    expect(more).toEqual([]);
    expect(await pressed(h, TG.bek, card!)).toContain('Events');
    expect(sent()).toEqual(['DE_OPS addTeamMember team-ev']);

    await wish(h, TG.bek, 'add Rustam to UKE', inviteTo('Rustam Testov', 'UKE'));
    expect(lastError(h)).toBe('no team "UKE"; call list_teams for the keys');
    await wish(h, TG.bek, 'take Rustam out of UKE', remove('UKE'));
    expect(lastError(h)).toBe('no team "UKE"; call list_teams for the keys');
    expect(sent()).toHaveLength(1);
  });
});

describe('words typed in the field of a waiting card about a person', () => {
  it.each<[string, string, ModelCall, string, ModelCall, string, string]>([
    [
      'a suspension',
      'take Rustam out of Linear',
      SUSPEND,
      'only the UK Ops one',
      { name: 'linear_suspend', input: { person: 'same', workspaces: ['UK_OPS'] } },
      'Suspend in Linear\n\nRustam Testov (rustam@example.test)\nUK_OPS: Loses access to the whole workspace. No open tasks.',
      'UK_OPS suspendAccount lu-rustam',
    ],
    [
      'an invite of an address the register does not know',
      `invite ${STRANGER} to EV and UKE`,
      inviteTo(STRANGER, ['EV', 'UKE']),
      'only the UK one',
      inviteTo('same', 'UKE'),
      `Invite to Linear\n\n${STRANGER}\nWorkspace: UK_OPS\nTeam: UK Events\nRole: admin`,
      `UK_OPS inviteToWorkspace ${STRANGER}`,
    ],
  ])('keep the person of %s and put the new card in the place of the old one', async (_what, words, first, change, second, shown, sent) => {
    const w = await workspaces({ app: true });
    const asked = await typed(w, TG.amina, words, first);
    const old = (await listed(w, TG.amina)).at(-1)!;
    // The first message no longer holds the name or the address: only the card says who is meant.
    await w.h.rawStore.editChatMessage(TG.amina.id, null, (JSON.parse(asked.body) as { question: { id: number } }).question.id, 'the first wish');

    const now = await typedCard(w, TG.amina, change, second, changeOf(old));

    expect((await listed(w, TG.amina)).map(({ id, state, replacedBy }) => [id, state, replacedBy])).toEqual([[old.id, 'changed', now.id], [now.id, 'waiting', undefined]]);
    const card = w.h.tg.cardsIn(TG.amina.id).at(-1)!;
    expect(card.text).toBe(shown);
    expect(JSON.stringify(w.h.model.requests.at(-1))).toContain('give \\"same\\" as person');
    expect(w.sent()).toEqual([]);
    await w.h.press(TG.amina, card, '✅ Do it');
    expect(w.sent()).toEqual([sent]);
  });

  it.each<[string, boolean, string, ModelCall]>([
    ['tasks', false, 'suspend Rustam in DE Ops', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } }],
    ['teams', true, 'let Rustam back into DE Ops', { name: 'linear_reactivate', input: { person: 'Rustam Testov', workspaces: ['DE_OPS'] } }],
  ])('do not show a waiting card again that names %s of a team the asker has left', async (_what, out, words, wanted) => {
    const w = await workspaces({ app: true, leader: 'DE' });
    if (out) w.deOps.inactive.push('lu-rustam');
    await typed(w, TG.bek, words, wanted);
    const states = async (): Promise<string[]> => (await listed(w, TG.bek)).map(({ state }) => state);

    expect(await states()).toEqual(['waiting']);
    for (const members of Object.values(w.deOps.members)) members.splice(0, members.length, ...members.filter((id) => id !== 'lu-bek'));
    w.h.now.value = new Date(w.h.now.value.getTime() + 2 * 60 * 1000);
    expect(await states()).toEqual([]);
  });

  it.each<[string, string, string, ModelCall, string, ModelCall, 'changed' | 'waiting']>([
    ['end', 'a suspension', 'suspend Rustam Testov', SUSPEND, 'no, Malika, and only in UK_OPS', { name: 'linear_suspend', input: { person: 'Malika Yusupova', workspaces: ['UK_OPS'] } }, 'changed'],
    ['end', 'an invite', `invite ${STRANGER} to EV`, inviteTo(STRANGER, 'EV'), 'no, Newcomer to UKE', inviteTo('Newcomer Test', 'UKE'), 'changed'],
    ['end', 'a suspension narrowed for the same person', 'suspend Rustam Testov', SUSPEND, 'and only in UK_OPS', { name: 'linear_suspend', input: { person: 'same', workspaces: ['UK_OPS'] } }, 'changed'],
    ['leave', 'a suspension', 'suspend Rustam Testov', SUSPEND, 'also Malika, in UK_OPS', { name: 'linear_suspend', input: { person: 'Malika Yusupova', workspaces: ['UK_OPS'] } }, 'waiting'],
    ['leave', 'a suspension joined by one more', 'suspend Rustam Testov', SUSPEND, 'and Malika in UK_OPS', { name: 'linear_suspend', input: { person: 'Malika Yusupova', workspaces: ['UK_OPS'] } }, 'waiting'],
    ['leave', 'an invite', `invite ${STRANGER} to EV`, inviteTo(STRANGER, 'EV'), 'also Newcomer to UKE', inviteTo('Newcomer Test', 'UKE'), 'waiting'],
  ])('%s the card of %s when a change is typed on it as the words ask', async (_end, _what, words, first, change, second, state) => {
    const w = await workspaces({ app: true });
    await w.h.rawStore.insertRegisterPerson({ name: 'Malika Yusupova', email: MALIKA.email, source: 'card', now: w.h.now.value });
    w.ukOps.users.push({ ...MALIKA, name: 'Malika Yusupova' });
    w.ukOps.members['team-uke']!.push(MALIKA.id);
    const old = await typedCard(w, TG.amina, words, first);

    const now = await typedCard(w, TG.amina, change, second, changeOf(old));

    expect((await listed(w, TG.amina)).map(({ id, state, replacedBy }) => [id, state, replacedBy])).toEqual([[old.id, state, state === 'changed' ? now.id : undefined], [now.id, 'waiting', undefined]]);
  });

  const SAID = 'suspend Rustam Testov';
  it.each<[string, (w: Workspaces, own: Listed) => Promise<Raw>, [number, string | null]]>([
    ['with a file', async (w, own) => typed(w, TG.amina, SAID, SUSPEND, { ...changeOf(own), files: [await uploaded(w.s!, 'the plan')] }), [400, null]],
    ['with a quote', (w, own) => typed(w, TG.amina, SAID, SUSPEND, { change: own.id, reply: { messageId: own.messageId, quote: SAID } }), [400, null]],
    ['by voice', async (w, own) => {
      await speak(w.s!);
      w.h.model.script(tool(SUSPEND.name, SUSPEND.input), text('Done.'));
      return callApp(w.s!, 'send', { voice: true, clientId: 'client-0001', ...changeOf(own) });
    }, [400, null]],
    ['in a reply to another message', async (w, own) => {
      await exchange(w.h, null, MAIN_ROW, 'ferry main');
      return typed(w, TG.amina, SAID, SUSPEND, { change: own.id, reply: { messageId: MAIN_ROW } });
    }, [200, PEOPLE_NOT_OWN_WORDS]],
    ['on the card of somebody else', async (w) => typed(w, TG.amina, SAID, SUSPEND, changeOf(await typedCard(w, TG.bek, 'suspend Rustam in Germany', suspendAt('DE_OPS')))), [200, PEOPLE_NOT_OWN_WORDS]],
    ['on a card that is not about a person', async (w) => typed(w, TG.amina, SAID, SUSPEND, changeOf(await typedCard(w, TG.amina, 'a task to order tea', { name: 'create_issue', input: { team: 'EV', title: 'Order tea' } }))), [200, PEOPLE_NOT_OWN_WORDS]],
    ['that names nobody while the model names another person', (w, own) => typed(w, TG.amina, 'only the Events one', { name: 'linear_suspend', input: { person: 'Newcomer Test' } }, changeOf(own)), [200, PEOPLE_NOT_NAMED]],
    ['of an invite that names nobody while the model names another person', async (w) => typed(w, TG.amina, 'only the UK one', inviteTo('Rustam Testov', 'UKE'), changeOf(await typedCard(w, TG.amina, `invite ${STRANGER} to EV`, inviteTo(STRANGER, 'EV')))), [200, PEOPLE_NOT_NAMED]],
    ['that names somebody else while the model keeps the person', (w, own) => typed(w, TG.amina, 'no, Newcomer', { name: 'linear_suspend', input: { person: 'same' } }, changeOf(own)), [200, OTHER_NAMED]],
    ['that puts somebody else in the place of the person while the model keeps the person', (w, own) => typed(w, TG.amina, 'replace Rustam with Newcomer', { name: 'linear_suspend', input: { person: 'same' } }, changeOf(own)), [200, OTHER_NAMED]],
    ['that puts somebody else in the place of the address of the person while the model keeps them', (w, own) => typed(w, TG.amina, 'replace rustam@example.test with Newcomer', { name: 'linear_suspend', input: { person: 'same' } }, changeOf(own)), [200, OTHER_NAMED]],
    ['that holds the address of somebody else while the model keeps the person', (w, own) => typed(w, TG.amina, `no, ${STRANGER}`, { name: 'linear_suspend', input: { person: 'same' } }, changeOf(own)), [200, OTHER_ADDRESS]],
    ['that holds another address beside the name of the kept person while the model keeps the person', (w, own) => typed(w, TG.amina, `Rustam is ${STRANGER}`, { name: 'linear_suspend', input: { person: 'same' } }, changeOf(own)), [200, OTHER_ADDRESS]],
    ['of an invite that names somebody else while the model keeps the person', async (w) => typed(w, TG.amina, 'no, Rustam', inviteTo('same', 'EV'), changeOf(await typedCard(w, TG.amina, `invite ${STRANGER} to EV`, inviteTo(STRANGER, 'EV')))), [200, OTHER_NAMED.replace('Newcomer Test', 'Rustam Testov')]],
    ['that changes no card and gives the person as "same"', (w) => typed(w, TG.amina, 'and in the UK too', { name: 'linear_suspend', input: { person: 'same' } }), [200, 'No one in the register matches "same". Ask for their email address. Nothing was proposed.']],
  ])('change nobody\'s access in a message %s', async (_what, send, expected) => {
    const w = await workspaces({ app: true, leader: 'DE', ...heard(SAID) });
    const own = await typedCard(w, TG.amina, SAID, suspendAt('DE_IT'));

    const res = await send(w, own);

    expect([res.status, res.status === 200 ? lastError(w.h) : null]).toEqual(expected);
    expect((await listed(w, TG.amina)).filter(({ kind }) => kind === 'linear_suspend').map(({ state }) => state)).toEqual(['waiting']);
  });

  it.each<[string, string, ModelCall, string, ModelCall, string]>([
    [
      'a removal',
      'take Rustam out of EV',
      remove('EV'),
      'out of UK Events instead',
      { name: 'linear_remove', input: { person: 'same', team: ['UKE'] } },
      'Not included: UK_OPS UK Events, only the top leadership of the UK can do this. Nothing was proposed.',
    ],
    ['an invite', `invite ${NEW_EMAIL} to EV`, inviteTo(NEW_EMAIL, 'EV'), 'to UK Events instead', inviteTo('same', 'UKE'), 'Not included: UK_OPS, only the top leadership of the UK can do this. Nothing was proposed.'],
  ])('are checked anew when an exec moves %s to the other country', async (_what, words, first, change, second, refusal) => {
    const w = await workspaces({ app: true, country: 'DE' });
    const old = await typedCard(w, TG.bek, words, first);

    await typed(w, TG.bek, change, second, changeOf(old));

    expect(lastError(w.h)).toBe(refusal);
    expect((await listed(w, TG.bek)).map(({ id, state }) => [id, state])).toEqual([[old.id, 'waiting']]);
  });
});

describe('the waiting cards of somebody whose Linear teams cannot be read', () => {
  it('are all listed but the one about a task', async () => {
    const w = await workspaces({ app: true, leader: 'DE' });
    const invite = await typedCard(w, TG.bek, `invite ${NEW_EMAIL} to EV`, inviteTo(NEW_EMAIL, 'EV'));
    const due = await typedCard(w, TG.bek, 'move EV-0 to 30 November', { name: 'set_due_date', input: { identifier: 'EV-0', due_date: '2026-11-30' } });
    expect((await listed(w, TG.bek)).map(({ id }) => id)).toEqual([invite.id, due.id]);
    w.deOps.userTeams = () => Promise.reject(new Error('offline'));
    w.h.now.value = new Date(w.h.now.value.getTime() + 2 * 60 * 1000);

    expect((await listed(w, TG.bek)).map(({ id }) => id)).toEqual([invite.id]);
  });
});

describe('an invite of an address the register does not know, typed in the app', () => {
  const WORDS = `invite ${STRANGER} to IT`;
  const CARD = `Invite to Linear\n\n${STRANGER}\nWorkspace: DE_EXEC_IT\nTeam: IT\nRole: admin`;

  it.each<[string, string, (w: Workspaces) => Promise<object>, string | null]>([
    ['proposes it from the words alone', WORDS, () => Promise.resolve({}), null],
    ['refuses it with a quote', WORDS, async (w) => {
      await exchange(w.h, null, MAIN_ROW, 'ferry main');
      return { reply: { messageId: MAIN_ROW + 1, quote: 'ferry main answer' } };
    }, INVITE_UNTRUSTED_TURN],
    ['refuses it with a file', WORDS, async (w) => ({ files: [await uploaded(w.s!, 'the plan')] }), INVITE_UNTRUSTED_TURN],
    ['refuses an address the words do not hold', 'invite the new colleague to IT', () => Promise.resolve({}), INVITE_NOT_TYPED],
  ])('%s', async (_what, words, body, refusal) => {
    const w = await workspaces({ app: true });

    expect((await typed(w, TG.amina, words, inviteTo(STRANGER, 'IT'), await body(w))).status).toBe(200);

    expect(result(w.h, w.h.model.requests.length - 1)).toEqual(refusal === null ? { status: 'awaiting_confirmation' } : { error: refusal });
    expect(w.h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual(refusal === null ? [CARD] : []);
  });

  it('tells the app what the card does, and after the press that a repeated invite changed nothing', async () => {
    const w = await workspaces({ app: true });
    w.deIt.pendingInvites.push(STRANGER);
    const card = await typedCard(w, TG.amina, WORDS, inviteTo(STRANGER, 'IT'));
    expect(card.items!.map(({ act }) => act)).toEqual(['invite']);

    await callApp(w.s!, 'confirm', { own: card.id });

    expect((await listed(w, TG.amina)).map(({ state, results }) => [state, results?.map(({ did }) => did)])).toEqual([['changed', ['nothing']]]);
  });
});

it('writes neither a name nor an address into the logs from the wish to the result', async () => {
  const { h, deIt } = await workspaces();
  const [card] = await wish(h, TG.amina, 'take Rustam out of Linear', SUSPEND);
  deIt.failOn.suspendAccount = new LinearError('Linear returned GraphQL errors', 'FORBIDDEN');
  await pressed(h, TG.amina, card!);

  const logs = h.logs.join('');
  expect(logs).toContain('"event":"linear_people_place"');
  expect(logs).not.toMatch(/rustam|testov/i);
});

describe('everybody but the owner invites in the own country only', () => {
  const invite = (...team: string[]) => ({ name: 'linear_invite', input: { person: NEW_EMAIL, team: team.length === 1 ? team[0] : team } });

  it('puts all the workspaces of the owner on one card, and one press invites to each', async () => {
    const { h, sent } = await workspaces();
    const cards = await wish(h, TG.amina, `invite ${NEW_EMAIL} to EV, IT, UKE and UKX`, invite('EV', 'IT', 'UKE', 'UKX'));

    expect(cards.map((card) => card.text)).toEqual([`Invite to Linear\n\nNewcomer Test (${NEW_EMAIL})\nDE_OPS_INFOCOM: invite to team Events as admin\nDE_EXEC_IT: invite to team IT as admin\nUK_OPS: invite to team UK Events as admin\nUK_EXEC: invite to team UK Leads as admin`]);
    expect(await pressed(h, TG.amina, cards[0]!)).toBe(`Newcomer Test (${NEW_EMAIL})\nDE_OPS_INFOCOM: Invited to team Events.\nDE_EXEC_IT: Invited to team IT.\nUK_OPS: Invited to team UK Events.\nUK_EXEC: Invited to team UK Leads.`);
    expect(sent()).toEqual([`DE_IT inviteToWorkspace ${NEW_EMAIL}`, `DE_OPS inviteToWorkspace ${NEW_EMAIL}`, `UK_EXEC inviteToWorkspace ${NEW_EMAIL}`, `UK_OPS inviteToWorkspace ${NEW_EMAIL}`]);
  });

  it.each<[string, Parameters<typeof workspaces>[0]]>([
    ['a UK leader', { leader: 'UK' }],
    ['a UK exec', { country: 'UK' }],
    ['an exec whose entry says Global', { country: 'Global' }],
    ['an exec without an entry', {}],
  ])('refuses %s an invite to Germany and says who can', async (_who, options) => {
    const { h, sent } = await workspaces(options);

    expect(await wish(h, TG.bek, `invite ${NEW_EMAIL} to EV`, invite('EV'))).toEqual([]);
    expect(lastError(h)).toBe('Not included: DE_OPS_INFOCOM, only the top leadership of Germany can do this. Nothing was proposed.');
    expect(sent()).toEqual([]);
  });

  it.each<[string, Parameters<typeof workspaces>[0]]>([
    ['a UK leader', { leader: 'UK' }],
    ['a UK exec', { country: 'UK' }],
  ])('keeps the own place of %s and names the foreign one', async (_who, options) => {
    const { h, sent } = await workspaces(options);
    const cards = await wish(h, TG.bek, `invite ${NEW_EMAIL} to EV and UKE`, invite('EV', 'UKE'));

    expect(cards.map((card) => card.text)).toEqual([`Invite to Linear\n\nNewcomer Test (${NEW_EMAIL})\nWorkspace: UK_OPS\nTeam: UK Events\nRole: admin\nNot included: DE_OPS_INFOCOM Events, only the top leadership of Germany can do this.`]);
    await pressed(h, TG.bek, cards[0]!);
    expect(sent()).toEqual([`UK_OPS inviteToWorkspace ${NEW_EMAIL}`]);
  });

  it('refuses the press when the country changed after the card', async () => {
    const { h, sent } = await workspaces({ country: 'DE' });
    const [card] = await wish(h, TG.bek, `invite ${NEW_EMAIL} to EV`, invite('EV'));
    await moveBek(h, 'UK');

    expect(await pressed(h, TG.bek, card!)).toBe(`Newcomer Test (${NEW_EMAIL})\nDE_OPS_INFOCOM: Not done, only the top leadership of Germany can do this.`);
    expect(sent()).toEqual([]);
    expect(await h.actionLog()).toEqual([{ telegramUserId: TG.bek.id, kind: 'linear_invite', linearIdentifier: 'workspace:DE_OPS', outcome: 'failed' }]);
  });

  it('refuses the second place when the country changed after the first', async () => {
    const { h, deOps, sent } = await workspaces({ country: 'DE' });
    const [card] = await wish(h, TG.bek, `invite ${NEW_EMAIL} to EV and IT`, invite('EV', 'IT'));
    const send = deOps.inviteToWorkspace.bind(deOps);
    deOps.inviteToWorkspace = async (wanted) => {
      const answer = await send(wanted);
      await moveBek(h, 'UK');
      return answer;
    };

    expect(await pressed(h, TG.bek, card!)).toBe(`Newcomer Test (${NEW_EMAIL})\nDE_OPS_INFOCOM: Invited to team Events.\nDE_EXEC_IT: Not done, only the top leadership of Germany can do this.`);
    expect(sent()).toEqual([`DE_OPS inviteToWorkspace ${NEW_EMAIL}`]);
  });

  it('lets a leader add the own account to a team, and no exec, before the card and at the press', async () => {
    const { h, access, deIt, sent } = await workspaces({ leader: 'DE', country: 'DE' });
    deIt.members['team-it'] = ['lu-amina', 'lu-rustam'];
    const own = PEOPLE.byTelegramId(TG.bek.id)!.linearEmail;
    const add = { name: 'linear_invite', input: { person: own, team: 'IT' } };
    const cards = await wish(h, TG.bek, `add me, ${own}, to IT in Linear`, add);
    expect(cards.map((card) => card.text.split('\n')[0])).toEqual(['Add in Linear']);
    access.leaders = [];

    expect(await pressed(h, TG.bek, cards[0]!)).toBe('Bek N. (bek@uzsu.example)\nDE_EXEC_IT: Not done, you cannot add your own account, only the top leadership of Germany can do this.');
    const before = h.tg.cardsIn(TG.bek.id).length;
    expect(await wish(h, TG.bek, `add me, ${own}, to IT in Linear`, add)).toHaveLength(before);
    expect(lastError(h)).toBe('Not included: DE_EXEC_IT, you cannot add your own account, only the top leadership of Germany can do this. Nothing was proposed.');
    expect(sent()).toEqual([]);
  });

  it('logs the workspace of each team a person is added to', async () => {
    const { h, deIt, ukOps } = await workspaces();
    deIt.members['team-it'] = ukOps.members['team-uke'] = ['lu-amina'];
    const [card] = await wish(h, TG.amina, 'add Rustam to IT and UKE in Linear', { name: 'linear_invite', input: { person: 'Rustam Testov', team: ['IT', 'UKE'] } });
    await pressed(h, TG.amina, card!);

    expect((await h.actionLog()).map(({ linearIdentifier }) => linearIdentifier)).toEqual(['workspace:DE_IT team:IT', 'workspace:UK_OPS team:UK Events']);
  });

  it('names on the card the team the person is in already', async () => {
    const { h, deOps } = await workspaces();
    deOps.members['team-ops'] = ['lu-amina'];
    const [card] = await wish(h, TG.amina, 'add Rustam to EV and OPS in Linear', { name: 'linear_invite', input: { person: 'Rustam Testov', team: ['EV', 'OPS'] } });

    expect(card!.text.split('\n')).toContain('DE_OPS_INFOCOM: Already in team Events.');
  });

  it('refuses an exec to take a person out of an own team in the other country', async () => {
    const { h, sent } = await workspaces({ country: 'UK' });

    expect(await wish(h, TG.bek, 'take Rustam out of EV', remove('EV'))).toEqual([]);
    expect(lastError(h)).toBe('Not included: DE_OPS_INFOCOM Events, only the top leadership of Germany can do this. Nothing was proposed.');
    expect(sent()).toEqual([]);
  });

  it('lets nobody but the owner change the country of the own register entry, before the card and at the press', async () => {
    const { h } = await workspaces({ country: 'DE' });
    const country = (who: string, to: string) => ({ name: 'update_person', input: { person: who, country: to } });
    const countries = async () => (await h.rawStore.findRegisterPeople({ limit: 50 })).filter(({ name }) => ['Amina', 'Bek', 'Second Bek'].includes(name)).map(({ name, country: held }) => [name, held]).sort();
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, country: 'DE', source: 'card', now: h.now.value });

    expect(await wish(h, TG.bek, 'move me to the UK', country('Bek', 'UK'))).toEqual([]);
    expect(lastError(h)).toBe('Nobody can change the country of their own entry in the people register. Somebody else from leadership can do it. Nothing was proposed.');

    const own = PEOPLE.byTelegramId(TG.bek.id)!.linearEmail;
    const second = (await h.rawStore.insertRegisterPerson({ name: 'Second Bek', country: 'DE', source: 'card', now: h.now.value }))!;
    // A card that writes the address people.json has for Bek makes the entry his own.
    expect(await wish(h, TG.bek, `Second Bek is ${own}, in the UK`, { name: 'update_person', input: { person: 'Second Bek', email: own, country: 'UK' } })).toEqual([]);
    expect(lastError(h)).toBe('Nobody can change the country of their own entry in the people register. Somebody else from leadership can do it. Nothing was proposed.');

    // Here the entry gets that address between the card and the press.
    const [card] = await wish(h, TG.bek, 'move Second Bek to the UK', country('Second Bek', 'UK'));
    await h.rawStore.fillRegisterPerson(second.id, { email: own }, h.now.value);
    expect(await pressed(h, TG.bek, card!)).toBe('Second Bek: ⚠️ Not saved: you cannot change the country of your own entry. Somebody else from leadership can do it.');

    const [owners] = await wish(h, TG.amina, 'move me to the UK', country('Amina', 'UK'));
    await pressed(h, TG.amina, owners!);
    expect(await countries()).toEqual([['Amina', 'UK'], ['Bek', 'DE'], ['Second Bek', 'DE']]);
  });

  it.each<[string, string, ModelCall, string]>([
    ['a suspension', 'take Rustam out of Germany', { name: 'linear_suspend', input: { person: 'Rustam Testov', workspaces: ['DE_IT', 'DE_OPS'] } }, 'Not included: DE_EXEC_IT, only the top leadership of Germany can do this. Not included: DE_OPS_INFOCOM, only the top leadership of Germany can do this. Nothing was proposed.'],
    ['a removal', 'take Rustam out of EV', remove('EV'), 'Not included: DE_OPS_INFOCOM Events, only the top leadership of Germany can do this. Nothing was proposed.'],
    ['an invite to cancel', 'cancel the invite of Newcomer', { name: 'linear_cancel_invite', input: { person: 'Newcomer Test' } }, 'Newcomer Test has no open Linear invite in UK_EXEC, UK_OPS. Not included: DE_EXEC_IT, only the top leadership of Germany can do this. Not included: DE_OPS_INFOCOM, only the top leadership of Germany can do this. Nothing was proposed.'],
  ])('looks nobody up outside the own country of a leader for %s', async (_what, words, call, refusal) => {
    const { h, deOps, deIt } = await workspaces({ leader: 'UK' });
    changeRustam(deOps, { name: 'Another Name' });
    deOps.pendingInvites.push(NEW_EMAIL);

    expect(await wish(h, TG.bek, words, call)).toEqual([]);
    expect(lastError(h)).toBe(refusal);
    expect([...deOps.reads, ...deIt.reads].filter((read) => ['accountByEmail', 'account', 'openInvites', 'workspacePeople'].includes(read))).toEqual([]);
  });

  it('suspends in the own country of a leader and names the places left out', async () => {
    const { h, sent } = await workspaces({ leader: 'UK' });
    const cards = await wish(h, TG.bek, 'take Rustam out of Linear', SUSPEND);

    expect(cards.map((card) => card.text)).toEqual(['Suspend in Linear\n\nRustam Testov (rustam@example.test)\nUK_EXEC: Loses access to the whole workspace. No open tasks in your teams.\nUK_OPS: Loses access to the whole workspace. No open tasks in your teams.\nNot included: DE_EXEC_IT, only the top leadership of Germany can do this.\nNot included: DE_OPS_INFOCOM, only the top leadership of Germany can do this.']);
    await pressed(h, TG.bek, cards[0]!);
    expect(sent()).toEqual(['UK_EXEC suspendAccount lu-rustam', 'UK_OPS suspendAccount lu-rustam']);
  });
});

/** The shown_text column of a card row, in either store. */
async function shownTextOf(h: Harness, chatId: number, messageId: number): Promise<string | null> {
  if (!usingPrisma()) return (h.rawStore as MemoryStore).chatShownTexts.get(`${chatId}:${messageId}`) ?? null;
  const rows = await testPrisma().$queryRaw<{ shown_text: string | null }[]>`SELECT "shown_text" FROM "chat_messages" WHERE "chat_id" = ${BigInt(chatId)} AND "message_id" = ${messageId}`;
  return rows[0]?.shown_text ?? null;
}
