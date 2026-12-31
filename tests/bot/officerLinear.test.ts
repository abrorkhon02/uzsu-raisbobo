import { encryptForUser } from '../../src/calendar/crypto';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { linearStatus } from '../../src/copy';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { LinearError, type LinearProject, type LinearUser, type LinearView } from '../../src/linear/types';
import { FakeLinear, STATES, TEAMS, USERS } from '../helpers/fakeLinear';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import type { MemoryStore } from '../helpers/memoryStore';
import { BOT_MENTION, groupChat, groupText, privateText, topicText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const OFFICER = TG.member;
const OFFICER_USER: LinearUser = { id: 'lu-olim', name: 'Olim Linear', email: 'olim@uzsu.example' };
const CARD = 'Move due date to 30 Nov (was 20 Nov)\n\nBook the hall for the winter meetup OPS-12\nAssigned to Amina';

const project = (id: string, name: string, team: (typeof TEAMS)[number]): LinearProject => ({ id, name, status: 'Planned', statusType: 'planned', leadName: null, targetDate: null, progress: 0, teams: [team], url: `https://linear.app/example/project/${id}`, description: null });
const PROJECTS = [project('proj-hall', 'Winter hall', TEAMS[0]!), project('proj-domain', 'Domain move', TEAMS[1]!)];
const view = (id: string, name: string, teamId: string): LinearView => ({ id, name, description: null, ownerName: null, shared: true, teamId, url: `https://linear.app/example/view/${id}` });
const VIEWS = [view('view-ops', 'Ops board', 'team-ops'), view('view-it', 'IT backlog', 'team-it')];

function register(linearTeams?: string[]): AccessRegister {
  return {
    on: true,
    groups: [{ key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec', ...(linearTeams === undefined ? {} : { linearTeams }) }],
    exec: [TG.amina.id, TG.bek.id],
    brief: [],
    mail: new Map(),
    owner: TG.amina.id,
    members: { dailyRequests: 200, maxAnswerTokens: 400 },
  };
}

/** The officer is in OPS with Amina; IT holds Bek and the bot. */
async function officerHarness(options: { linked?: boolean; google?: FakeGoogle; groupTeams?: string[] } = {}): Promise<{ h: Harness; linear: FakeLinear }> {
  const linear = new FakeLinear({
    users: [...USERS, OFFICER_USER],
    members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-bot'] },
    projects: [...PROJECTS],
    views: [...VIEWS],
  });
  const h = await createHarness({
    register: register(options.groupTeams),
    linearClient: linear,
    ...(options.google === undefined ? {} : { calendar: { settings: testSettings(), fetch: options.google.fetch } }),
  });
  await h.rawStore.insertRegisterPerson({
    name: 'Olim',
    telegramId: OFFICER.id,
    ...(options.linked === false ? {} : { linearId: OFFICER_USER.id }),
    source: 'card',
    now: h.now.value,
  });
  return { h, linear };
}

async function ask(h: Harness, ...calls: { name: string; input: unknown }[]): Promise<void> {
  h.model.script(...calls.map((call) => tool(call.name, call.input)), text('Done.'));
  await h.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} please`));
}

const OWN_TEAMS =
  'These are only the members of the Linear teams this person is in, for tasks. It says nothing about who is in the people register: to invite someone to a meeting, pass the name to create_meeting or update_meeting, which look it up in the register.';

const toolNames = (h: Harness, index: number): string[] =>
  ((h.model.requests[index]!.tools ?? []) as { name?: string }[]).map((entry) => entry.name ?? '');

const result = (h: Harness, request: number): unknown => JSON.parse(h.model.toolResults(request)[0]!.content as string);

describe('officer Linear reads are scoped to their own teams', () => {
  it('lists only the issues of the officer team and refuses another team', async () => {
    const { h } = await officerHarness();
    await ask(h, { name: 'list_issues', input: {} });
    const listed = result(h, 1) as { issues: { identifier: string }[] };
    expect(listed.issues.map((issue) => issue.identifier)).toEqual(['OPS-13', 'OPS-12']);

    await ask(h, { name: 'list_issues', input: { team: 'IT' } });
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: '"IT" is not one of your teams; yours: OPS' }) });
  });

  it('keeps the team scope when list_issues searches by words', async () => {
    const { h } = await officerHarness();
    await ask(h, { name: 'list_issues', input: { query: 'domain' } });
    expect((result(h, 1) as { issues: unknown[]; total: number }).issues).toEqual([]);

    await ask(h, { name: 'list_issues', input: { query: 'meetup' } });
    const listed = result(h, 3) as { issues: { identifier: string }[]; total: number };
    expect(listed.issues.map((issue) => issue.identifier)).toEqual(['OPS-13', 'OPS-12']);
    expect(listed.total).toBe(2);
  });

  it('answers a get_issue of another team exactly like a missing issue, without asking Linear for it', async () => {
    const { h, linear } = await officerHarness();
    await ask(h, { name: 'get_issue', input: { identifier: 'IT-7' } });
    await ask(h, { name: 'get_issue', input: { identifier: 'OPS-99' } });

    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: 'issue IT-7 cannot be seen with your Linear access' }) });
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: 'issue OPS-99 cannot be seen with your Linear access' }) });
    // IT-7 never reached Linear: no own team has the key IT. OPS-99 did.
    expect(linear.reads.filter((read) => read === 'getIssue')).toHaveLength(1);
  });

  it('answers a project of another team and one that exists nowhere in the same words', async () => {
    const { h } = await officerHarness({ groupTeams: ['OPS', 'IT'] });
    await ask(h, { name: 'get_project', input: { project: 'Domain move' } }, { name: 'get_project', input: { project: 'Moon base' } });

    expect([result(h, 1), result(h, 2)]).toEqual([
      { error: 'project "Domain move" cannot be seen with your Linear access in this chat; call list_projects for the names' },
      { error: 'project "Moon base" cannot be seen with your Linear access in this chat; call list_projects for the names' },
    ]);
  });

  it('says with the project and view lists that what is not on them cannot be seen with their access', async () => {
    const { h } = await officerHarness({ groupTeams: ['OPS', 'IT'] });
    await ask(h, { name: 'list_projects', input: { query: 'Domain' } }, { name: 'list_views', input: {} });

    const [projects, views] = [result(h, 1), result(h, 2) as { views: { name: string }[] }] as const;
    expect(projects).toEqual({ projects: [], note: 'A project or view that is not listed here cannot be seen with your Linear access in this chat' });
    expect(views.views.map((entry) => entry.name)).toEqual(['Ops board']);
    expect(views).toMatchObject({ note: 'A project or view that is not listed here cannot be seen with your Linear access in this chat' });
  });

  it('has the officer prompt repeat that wording instead of saying a thing does not exist', async () => {
    const { h } = await officerHarness();
    await ask(h, { name: 'list_issues', input: {} });

    const system = JSON.stringify(h.model.requests[0]!.system);
    expect(system).toContain('say in those words that it cannot be seen with their Linear access, never that it does not exist');
  });

  it('lists only the officer teams and the members of those teams', async () => {
    const { h } = await officerHarness();
    await ask(h, { name: 'list_teams', input: {} });
    await ask(h, { name: 'list_people', input: {} });

    expect(result(h, 1)).toEqual({ teams: [{ key: 'OPS', name: 'Operations' }] });
    expect(result(h, 3)).toEqual({ people: ['Amina', 'Olim Linear'], note: OWN_TEAMS });
  });
});

describe('officer compact rows', () => {
  it('lists the rows past 100 for an officer of two teams, without the issues of a third team', async () => {
    const hr = { id: 'team-hr', key: 'HR', name: 'People' };
    const linear = new FakeLinear({
      teams: [...TEAMS, hr],
      states: { ...STATES, 'team-hr': STATES['team-it']! },
      users: [...USERS, OFFICER_USER],
      members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': ['lu-bek', 'lu-olim'], 'team-hr': ['lu-bek'] },
    });
    const template = { ...linear.issues[0]!, dueDate: null, assigneeName: null, assigneeEmail: null, assigneeId: null };
    linear.issues.length = 0;
    const teamOf = { OPS: TEAMS[0]!, IT: TEAMS[1]!, HR: hr };
    for (const [key, count] of [['OPS', 60], ['IT', 60], ['HR', 30]] as const) {
      for (let n = 1; n <= count; n += 1) {
        linear.issues.push({ ...template, id: `${key}-id-${n}`, identifier: `${key}-${n}`, title: `${key} task ${n}`, team: teamOf[key], state: { ...template.state } });
      }
    }
    const h = await createHarness({ register: register(), linearClient: linear });
    await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, linearId: OFFICER_USER.id, source: 'card', now: h.now.value });

    await ask(h, { name: 'list_issues', input: {} });

    const listed = result(h, 1) as { issues: { identifier: string }[]; more: string[]; total: number };
    expect(listed.total).toBe(120);
    expect(listed.issues).toHaveLength(100);
    expect(listed.more).toHaveLength(20);
    expect([...listed.issues.map((issue) => issue.identifier), ...listed.more.map((row) => row.split(' | ')[0]!)].some((id) => id.startsWith('HR-'))).toBe(false);
  });
});

describe('an officer without a Linear link', () => {
  it('has a report to the developer offered in place of the leadership', async () => {
    const { h } = await officerHarness({ linked: false });
    await ask(h, { name: 'list_issues', input: {} });

    const system = JSON.stringify(h.model.requests[0]!.system);
    expect(system).toContain('you can tell the person who looks after it');
    expect(system).not.toContain('ask leadership to link their Linear account');
  });

  it('is offered no Linear tool and is refused if one is called anyway', async () => {
    const { h, linear } = await officerHarness({ linked: false });
    await ask(h, { name: 'list_issues', input: {} });

    expect(toolNames(h, 0)).toEqual(['search_knowledge', 'search_chat_memory', 'open_chat_file', 'ask_chat_history', 'summarize_chat', 'list_positions', 'propose_idea', 'load_tools', 'forget_message', 'invite_person', 'set_reminder', 'list_reminders', 'cancel_reminder', 'whats_new', 'read_google_file']);
    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: '{"error":"This person\'s Linear account is not connected yet, so you cannot read Linear for them. Say so in one sentence and that you can tell the person who looks after it; when they agree, call propose_idea with kind report. Nothing was read or changed."}' });
    expect(linear.reads).toEqual([]);
  });
});

describe('officer Linear changes', () => {
  it('offers the change tools and applies a due date change of an own-team issue on Do it, named after the officer', async () => {
    const { h, linear } = await officerHarness();
    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });

    expect(toolNames(h, 0)).toEqual(expect.arrayContaining(['list_issues', 'get_issue', 'set_due_date', 'set_state', 'assign', 'update_issue', 'add_comment', 'create_issue']));
    for (const forbidden of ['create_poll', 'pin_message', 'notion_append', 'notion_remove_text', 'notion_change_text', 'update_person', 'mention_people', 'save_to_knowledge', 'find_people']) {
      expect(toolNames(h, 0)).not.toContain(forbidden);
    }
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    expect(card.text).toBe(CARD);
    expect(linear.mutations).toEqual([]);

    await h.press(OFFICER, card, '✅ Do it');

    expect(linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Olim asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('Due date of OPS-12 moved to 30 Nov.');
    expect(h.tg.message(GROUP_ID, card.messageId).buttons).toEqual([{ text: 'Open OPS-12', url: 'https://linear.app/example/issue/OPS-12' }]);
    expect(await h.actionLog()).toEqual([{ telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'done' }]);
  });

  const LOOKUPS = [{ name: 'list_teams', input: {} }, { name: 'list_issues', input: {} }];
  const TASK = { name: 'create_issue', input: { team: 'OPS', title: 'Print the volunteer list' } };

  it('posts the card of a change asked for after both lookup rounds', async () => {
    const { h } = await officerHarness();
    await ask(h, ...LOOKUPS, TASK);
    expect(h.model.toolResults(3)[0]!.is_error).toBeUndefined();
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);
  });

  it('runs no other lookup after both rounds, and no second change after the late one', async () => {
    const { h } = await officerHarness();
    await ask(h, ...LOOKUPS, { name: 'list_people', input: {} });
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true });

    const second = await officerHarness();
    await ask(second.h, ...LOOKUPS, { name: 'create_issue', input: { team: 'IT', title: 'Print the volunteer list' } }, TASK);
    expect(second.h.model.toolResults(4)[0]).toMatchObject({ is_error: true });
    expect(second.h.tg.cardsIn(GROUP_ID)).toEqual([]);
  });

  it('gives nobody without Linear a third round for a change they are not offered', async () => {
    const { h } = await officerHarness({ linked: false });
    h.model.script(tool('search_knowledge', { query: 'hall' }), tool('search_knowledge', { query: 'chairs' }), tools(TASK, { name: 'search_knowledge', input: { query: 'tables' } }), text('Done.'));
    await h.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} please`));
    expect(h.model.toolResults(3).map((entry) => entry.is_error)).toEqual([true, true]);
  });

  it('refuses a change of another team issue at proposal, with no card', async () => {
    const { h, linear } = await officerHarness();
    await ask(h, { name: 'set_due_date', input: { identifier: 'IT-7', due_date: '2026-11-30' } });

    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: 'issue IT-7 cannot be seen with your Linear access' }) });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(linear.mutations).toEqual([]);
  });

  it('refuses the change at Do it when the officer left the team after the card was posted', async () => {
    const { h, linear } = await officerHarness();
    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    linear.members['team-ops'] = ['lu-amina'];

    await h.press(OFFICER, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe(`OPS-12: ${linearStatus.rejected.team}`);
    expect(await h.actionLog()).toEqual([{ telegramUserId: OFFICER.id, kind: 'set_due_date', linearIdentifier: 'OPS-12', outcome: 'failed' }]);
  });

  it('refuses an assignee outside the issue team and accepts a member of it', async () => {
    const { h } = await officerHarness();
    await ask(h, { name: 'assign', input: { identifier: 'OPS-12', person: 'Bek' } });
    expect(h.model.toolResults(1)[0]).toMatchObject({
      is_error: true,
      content: JSON.stringify({ error: 'Bek is not a member of team Operations; call list_people for the names' }),
    });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);

    await ask(h, { name: 'assign', input: { identifier: 'OPS-12', person: 'Amina' } });
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);
  });

  it('makes the 21st change of a day like the first', async () => {
    const { h, linear } = await officerHarness();
    for (let i = 0; i < 20; i += 1) {
      await h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await h.press(OFFICER, h.tg.cardsIn(GROUP_ID)[0]!, '✅ Do it');

    expect(linear.mutations[0]).toEqual({ method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] });
  });

  it('checks the officer teams fresh when proposing any Linear write, refusing a removed team', async () => {
    const { h, linear } = await officerHarness();
    linear.members['team-it'] = [...(linear.members['team-it'] ?? []), OFFICER_USER.id];
    await ask(h, { name: 'list_issues', input: {} });
    linear.members['team-it'] = ['lu-bek', 'lu-bot'];
    await ask(h, { name: 'set_state', input: { identifier: 'IT-7', state: 'todo' } });

    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: 'issue IT-7 cannot be seen with your Linear access' }) });
    expect(linear.mutations).toEqual([]);
  });

  it('lets an officer create an issue only in an own team', async () => {
    const { h } = await officerHarness();
    await ask(h, { name: 'create_issue', input: { team: 'IT', title: 'New laptop' } });
    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: '"IT" is not one of your teams; yours: OPS' }) });

    await ask(h, { name: 'create_issue', input: { team: 'OPS', title: 'Print posters', assignee: 'me', no_due_date: true } });
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);
  });

  it('refuses labelling an issue outside the officer teams and allows one inside', async () => {
    const { h, linear } = await officerHarness();
    await ask(h, { name: 'update_issue', input: { identifier: 'IT-7', add_labels: ['Bug'] } });
    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true });
    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);

    await ask(h, { name: 'update_issue', input: { identifier: 'OPS-12', add_labels: ['Event'] } });
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);
    expect(linear.mutations).toEqual([]);
  });

  it('does not let an officer press a card of someone else', async () => {
    const { h, linear } = await officerHarness();
    h.model.script(tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Card is up.'));
    await h.send(groupText(TG.amina, GROUP_ID, `${BOT_MENTION} move OPS-12`));
    const card = h.tg.cardsIn(GROUP_ID)[0]!;

    await h.press(OFFICER, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe('Move due date to 30 Nov (was 20 Nov)\n\nBook the hall for the winter meetup OPS-12');
  });
});

describe('officer reply-task assignee by @username', () => {
  const replied = (extra: Record<string, unknown> = {}) => ({ message_id: 311, date: 1_700_000_000, chat: groupChat(GROUP_ID), from: TG.amina, text: 'The poster needs a new date', ...extra });
  const input = (assignee: string) => ({ team: 'OPS', title: 'Poster date', description: 'The poster needs a new date', from_reply: true, assignee, no_due_date: true });

  it('assigns the team member whose @username is given', async () => {
    const { h, linear } = await officerHarness();
    h.model.script(tool('create_issue', input('@AminaK')), text('Card is up.'));
    await h.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} make this a task`, { reply_to_message: replied() }));
    await h.press(OFFICER, h.tg.cardsIn(GROUP_ID).at(-1)!, '✅ Do it');

    const create = linear.mutations.find((m) => m.method === 'createIssue')!;
    expect((create.args[0] as { assigneeId?: string }).assigneeId).toBe('lu-amina');
  });

  it('refuses the @username of a person who is not in the team', async () => {
    const { h, linear } = await officerHarness();
    linear.members['team-ops'] = ['lu-olim'];
    h.model.script(tool('create_issue', input('@aminak')), text('Not possible.'));
    await h.send(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} make this a task`, { reply_to_message: replied() }));

    expect(h.tg.cardsIn(GROUP_ID)).toEqual([]);
    expect(h.model.toolResults(1)[0]).toMatchObject({ is_error: true });
    expect(linear.mutations).toEqual([]);
  });

  it('does not write the address of a member without a name on the card', async () => {
    const { h, linear } = await officerHarness();
    linear.users.push({ id: 'lu-nameless', name: 'nameless@uzsu.example', email: 'nameless@uzsu.example' });
    linear.members['team-ops'] = ['lu-amina', 'lu-olim', 'lu-nameless'];
    await ask(h, { name: 'assign', input: { identifier: 'OPS-12', person: 'nameless@uzsu.example' } });

    expect(h.tg.cardsIn(GROUP_ID).at(-1)!.text).toContain('Assign to Nameless (was Amina)');
  });

  it('adds the exact Source line for a reply inside a supergroup topic', async () => {
    const { h, linear } = await officerHarness();
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Poster date', description: 'The poster needs a new date', from_reply: true }), text('Card is up.'));
    const reply = replied({ message_thread_id: 42, is_topic_message: true });
    await h.send(topicText(OFFICER, GROUP_ID, 42, `${BOT_MENTION} make this a task`, { reply_to_message: reply }));
    await h.press(OFFICER, h.tg.cardsIn(GROUP_ID).at(-1)!, '✅ Do it');

    const create = linear.mutations.find((m) => m.method === 'createIssue')!;
    expect((create.args[0] as { description: string }).description).toBe('The poster needs a new date\n\nSource: https://t.me/c/1000000777/42/311\n\nRequested by Olim through RaisBobo.');
  });
});

describe('an officer invites someone outside their Linear teams', () => {
  it('says that the Linear names are not the register, and finds the person there for the meeting card', async () => {
    const { h } = await officerHarness({ google: new FakeGoogle() });
    await h.rawStore.saveCalendarAccount({
      telegramUserId: ADMIN_ID,
      googleEmail: ACCOUNT_EMAIL,
      refreshTokenEnc: encryptForUser(testSettings().key, ADMIN_ID, 'refresh-seeded'),
      scopes: FULL_SCOPE,
      connectedAt: h.now.value,
      updatedAt: h.now.value,
    });
    await h.rawStore.insertRegisterPerson({ name: 'Sevara Example', email: 'sevara@example.org', source: 'people', now: h.now.value });
    await ask(h, { name: 'list_people', input: {} }, { name: 'create_meeting', input: { title: 'Festival artists', start: '2026-11-12T18:00:00+01:00', invitees: ['Sevara'] } });

    expect(result(h, 1)).toEqual({ people: ['Amina', 'Olim Linear'], note: OWN_TEAMS });
    expect(result(h, 2)).toEqual({ status: 'awaiting_confirmation' });
    expect(h.tg.cardsIn(GROUP_ID).at(-1)!.text).toBe('Schedule a meeting\n\nFestival artists\n12 Nov 2026, 18:00 Berlin · 60 minutes\nInvitees: Sevara Example');
  });
});

type Rank = 'owner' | 'executive' | 'leader' | 'head of department' | 'Global role' | 'officer' | 'member';

const MEMBERS_CHAT = -1002000000001;
const BEK_USER = USERS[1]!;

/** Bek with this rank; Amina, who asked for nothing here, stays an exec. OPS holds the tasks, and Bek is in it or in IT alone. */
async function rankHarness(rank: Rank, inTeam: boolean, users: LinearUser[] = [...USERS], membersMaySee?: string[]): Promise<{ h: Harness; linear: FakeLinear }> {
  const linear = new FakeLinear({
    users,
    members: { 'team-ops': ['lu-amina', ...(inTeam ? [BEK_USER.id] : [])], 'team-it': [BEK_USER.id] },
    projects: [...PROJECTS],
    views: [...VIEWS],
  });
  const h = await createHarness({
    linearClient: linear,
    register: {
      ...register(['OPS', 'IT']),
      groups: [...register(['OPS', 'IT']).groups, { key: 'members', chatId: MEMBERS_CHAT, country: 'DE', kind: 'members', ...(membersMaySee === undefined ? {} : { linearTeams: membersMaySee }) }],
      exec: rank === 'officer' || rank === 'member' ? [TG.amina.id] : [TG.amina.id, TG.bek.id],
      owner: rank === 'owner' ? TG.bek.id : TG.amina.id,
      ...(rank === 'leader' ? { leaders: [{ telegramId: TG.bek.id, country: 'DE' as const }] } : {}),
      ...(rank === 'Global role' ? { globalRoles: [{ telegramId: TG.bek.id, level: 'chairperson' as const, team: 'operations' as const }] } : {}),
    },
  });
  if (rank === 'member') h.tg.setStatus(GROUP_ID, TG.bek.id, 'left');
  h.tg.setStatus(MEMBERS_CHAT, TG.bek.id, 'member');
  await h.rawStore.insertRegisterPerson({ name: 'Bek', telegramId: TG.bek.id, ...(users.includes(BEK_USER) ? { linearId: BEK_USER.id } : {}), source: 'card', now: h.now.value });
  if (rank === 'head of department') {
    await h.rawStore.replaceStructureRoles('DE', [{ name: 'Bek', branch: 'DE', team: 'operations', role: 'Head of Operations', level: 'head-of-office', toConfirm: false }], h.now.value, h.now.value);
  }
  return { h, linear };
}

/** Takes the Linear link off the register entry. */
async function unlink(h: Harness, telegramId: number): Promise<void> {
  const entry = (await h.rawStore.findRegisterPersonByContact({ telegramId }))!;
  if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { linearId: null } });
  else (h.rawStore as MemoryStore).register.set(entry.id, { ...entry, linearId: null });
}

/** Makes the address of the register entry one that the person wrote. */
async function wroteOwnAddress(h: Harness, telegramId: number): Promise<void> {
  const entry = (await h.rawStore.findRegisterPersonByContact({ telegramId }))!;
  if (usingPrisma()) await testPrisma().registerPerson.update({ where: { id: entry.id }, data: { emailBy: BigInt(telegramId) } });
  else (h.rawStore as MemoryStore).register.set(entry.id, { ...entry, emailBy: telegramId });
}

/** What a tool answers Bek, in the private chat unless a group is named. */
async function answerTo(h: Harness, name: string, input: unknown, chatId: number = TG.bek.id): Promise<string> {
  h.model.script(tool(name, input), text('Done.'));
  await h.send(chatId === TG.bek.id ? privateText(TG.bek, 'please') : groupText(TG.bek, chatId, `${BOT_MENTION} please`));
  const { content } = h.model.toolResults(h.model.requests.length - 1).at(-1)!;
  return typeof content === 'string' ? content : JSON.stringify(content);
}

const TITLES: Record<string, string> = { 'OPS-12': 'Book the hall for the winter meetup', 'OPS-13': 'Order tea for the meetup' };

/** Whether Bek is shown the title of a task, and whether a new due date of it reaches Linear. */
async function reach({ h, linear }: { h: Harness; linear: FakeLinear }, identifier: string, chatId: number = TG.bek.id): Promise<{ sees: boolean; changes: boolean }> {
  const sees = (await answerTo(h, 'get_issue', { identifier }, chatId)).includes(TITLES[identifier]!);
  await answerTo(h, 'set_due_date', { identifier, due_date: '2026-11-30' }, chatId);
  const card = h.tg.cardsIn(chatId).at(-1);
  if (card !== undefined) await h.press(TG.bek, card, '✅ Do it');
  return { sees, changes: linear.mutations.some(({ method }) => method === 'updateIssue') };
}

const NO_ACCOUNT = 'No person for you in the people register; give a person name, "unassigned", or leave assignee out.';

describe('whose boards and tasks somebody reaches', () => {
  // OPS-12 is of Amina, OPS-13 of Bek.
  it.each<[string, Rank, { inTeam: boolean; task: string; chat?: number }, { sees: boolean; changes: boolean }]>([
    ['the owner outside the team', 'owner', { inTeam: false, task: 'OPS-12' }, { sees: true, changes: true }],
    ['an executive in the team', 'executive', { inTeam: true, task: 'OPS-12' }, { sees: true, changes: true }],
    ['an executive outside the team', 'executive', { inTeam: false, task: 'OPS-12' }, { sees: false, changes: false }],
    ['the leader of the country in the team', 'leader', { inTeam: true, task: 'OPS-12' }, { sees: true, changes: true }],
    ['the leader of the country outside the team', 'leader', { inTeam: false, task: 'OPS-12' }, { sees: false, changes: false }],
    ['a head of department in the team', 'head of department', { inTeam: true, task: 'OPS-12' }, { sees: true, changes: true }],
    ['a head of department outside the team', 'head of department', { inTeam: false, task: 'OPS-12' }, { sees: false, changes: false }],
    ['a Global role in the team', 'Global role', { inTeam: true, task: 'OPS-12' }, { sees: true, changes: true }],
    ['a Global role outside the team', 'Global role', { inTeam: false, task: 'OPS-12' }, { sees: false, changes: false }],
    ['an officer in the team', 'officer', { inTeam: true, task: 'OPS-12' }, { sees: true, changes: true }],
    ['an officer outside the team', 'officer', { inTeam: false, task: 'OPS-12' }, { sees: false, changes: false }],
    ['a member in the team', 'member', { inTeam: true, task: 'OPS-12' }, { sees: true, changes: true }],
    ['a member outside the team', 'member', { inTeam: false, task: 'OPS-12' }, { sees: false, changes: false }],
    ['an executive with an own task outside the team', 'executive', { inTeam: false, task: 'OPS-13' }, { sees: true, changes: true }],
    ['an officer with an own task outside the team', 'officer', { inTeam: false, task: 'OPS-13' }, { sees: true, changes: true }],
    ['a member with an own task outside the team', 'member', { inTeam: false, task: 'OPS-13' }, { sees: true, changes: true }],
    ['an executive in the team, in a group', 'executive', { inTeam: true, task: 'OPS-12', chat: GROUP_ID }, { sees: true, changes: true }],
    ['an executive outside the team, in a group', 'executive', { inTeam: false, task: 'OPS-12', chat: GROUP_ID }, { sees: false, changes: false }],
    ['an executive with an own task outside the team, in a group', 'executive', { inTeam: false, task: 'OPS-13', chat: GROUP_ID }, { sees: false, changes: false }],
    ['an officer with an own task outside the team, in a group', 'officer', { inTeam: false, task: 'OPS-13', chat: GROUP_ID }, { sees: false, changes: false }],
  ])('%s', async (_who, rank, { inTeam, task, chat }, expected) => {
    expect(await reach(await rankHarness(rank, inTeam), task, chat)).toEqual(expected);
  });

  it('opens no team to an executive without a linked account, and says how to get one', async () => {
    const target = await rankHarness('executive', true, [USERS[0]!, USERS[2]!]);

    expect(await reach(target, 'OPS-12')).toEqual({ sees: false, changes: false });
    expect(await answerTo(target.h, 'list_teams', {})).toBe(
      JSON.stringify({
        teams: [],
        shown:
          'This person has no Linear account connected, so no boards are open to them, only the tasks assigned to them. Say so in one plain sentence, and that leadership can connect it in the people register. Never say or hint whether a team, project or task exists beyond that.',
      }),
    );
  });

  it.each<[string, boolean, string[] | string]>([
    ['the tasks of their register address', false, ['OPS-13']],
    ['none of an address that only they themselves wrote', true, NO_ACCOUNT],
  ])('lists for "me" of an executive without a linked account, in the private chat alone, %s', async (_whose, own, expected) => {
    const linear = new FakeLinear({ users: [...USERS, OFFICER_USER], members: { 'team-ops': ['lu-amina', 'lu-olim'], 'team-it': [] } });
    Object.assign(linear.issues.find(({ identifier }) => identifier === 'OPS-13')!, { assigneeId: OFFICER_USER.id, assigneeName: OFFICER_USER.name, assigneeEmail: OFFICER_USER.email });
    const h = await createHarness({ linearClient: new WorkspaceLinearClient([{ label: 'DE', client: linear }]), register: { ...register(), exec: [TG.amina.id, OFFICER.id] } });
    await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, email: OFFICER_USER.email, source: 'card', now: h.now.value });
    if (own) await wroteOwnAddress(h, OFFICER.id);
    const mine = async (message: Parameters<Harness['send']>[0]): Promise<unknown> => {
      h.model.script(tool('list_issues', { assignee: 'me' }), text('Done.'));
      await h.send(message);
      const answer = JSON.parse(h.model.toolResults(h.model.requests.length - 1).at(-1)!.content as string) as { issues?: { identifier: string }[]; error?: string };
      return answer.issues?.map(({ identifier }) => identifier) ?? answer.error;
    };

    expect(await mine(privateText(OFFICER, 'my tasks'))).toEqual(expected);
    expect(await mine(groupText(OFFICER, GROUP_ID, `${BOT_MENTION} my tasks`))).toBe(NO_ACCOUNT);
  });

  it.each<[string, string, string, string | null, string]>([
    ['the account for somebody whose address only their own word proves', 'Zafar', 'bek@uzsu.example', null, 'Bek N.'],
    ['the account for them by their username', '@zafar_t', 'bek@uzsu.example', null, 'Bek N.'],
    ['the account for them beside a link whose Linear user is gone', 'Zafar', 'bek@uzsu.example', 'lu-nobody', 'Bek N.'],
    ['the person whose link leads to that account', 'Zafar', 'zt@uzsu.example', 'lu-zt', 'Zafar Testov'],
  ])('names on the card of a task %s', async (_whom, asked, email, linearId, named) => {
    const h = await createHarness();
    // In Linear alone, not in people.json.
    h.linear.users.push({ id: 'lu-zt', name: 'Z. T.', email: 'zt@uzsu.example' });
    await h.rawStore.insertRegisterPerson({ name: 'Zafar Testov', telegramId: 88002, telegramUsername: 'zafar_t', email, linearId, source: 'card', now: h.now.value });
    await wroteOwnAddress(h, 88002);
    h.model.script(tool('assign', { identifier: 'OPS-12', person: asked }), text('Done.'));

    await h.send(privateText(TG.amina, 'give OPS-12 to Zafar'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([`Assign to ${named} (was Amina)\n\nBook the hall for the winter meetup OPS-12`]);
  });

  it.each(['executive', 'officer', 'member'] as const)('refuses an %s whose membership cannot be read, to see and at the press', async (rank) => {
    const target = await rankHarness(rank, true);
    await answerTo(target.h, 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    const card = target.h.tg.cardsIn(TG.bek.id).at(-1)!;
    target.linear.userTeams = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK'));

    await target.h.press(TG.bek, card, '✅ Do it');
    target.h.now.value = new Date(target.h.now.value.getTime() + 60 * 60 * 1000);
    const seen = await answerTo(target.h, 'get_issue', { identifier: 'OPS-12' });

    expect(target.linear.mutations).toEqual([]);
    expect(target.h.tg.message(TG.bek.id, card.messageId).text).toContain(linearStatus.rejected.unchecked);
    expect(seen).not.toContain(TITLES['OPS-12']);
  });

  it.each<[string, Record<string, unknown>, (missing: boolean) => Record<string, unknown>]>([
    ['get_issue', {}, (missing) => ({ identifier: missing ? 'OPS-999' : 'OPS-12' })],
    ['list_issues', {}, (missing) => ({ team: missing ? 'Nowhere' : 'Operations' })],
    ['list_team_members', {}, (missing) => ({ team: missing ? 'Nowhere' : 'Operations' })],
    ['list_projects', {}, (missing) => ({ team: missing ? 'Nowhere' : 'Operations' })],
    ['get_project', {}, (missing) => ({ project: missing ? 'Nowhere' : 'Winter hall' })],
    ['list_views', {}, (missing) => ({ team: missing ? 'Nowhere' : 'Operations' })],
  ])('answers %s about a team that is not theirs in the words for what does not exist', async (name, _none, input) => {
    const { h } = await rankHarness('executive', false);

    const outside = await answerTo(h, name, input(false));
    const missing = await answerTo(h, name, input(true));

    expect(outside).toContain('error');
    expect(outside.replace(/OPS-12|Operations|Winter hall/g, '#')).toBe(missing.replace(/OPS-999|Nowhere/g, '#'));
  });

  it('leaves out of every list what lies in a team that is not theirs', async () => {
    const { h, linear } = await rankHarness('executive', false);
    // Each search below finds a task on the board that is theirs too, so an error or an empty answer cannot pass for it.
    const domain = linear.issues.find(({ identifier }) => identifier === 'IT-7')!;
    linear.issues.push(
      { ...domain, id: 'issue-IT-8', identifier: 'IT-8', title: 'Clean the hall' },
      { ...domain, id: 'issue-IT-9', identifier: 'IT-9', title: 'Sort the keys', assigneeId: 'lu-amina', assigneeName: 'Amina K.', assigneeEmail: 'amina@uzsu.example' },
    );
    const said: string[] = [];
    const titles = (answer: string): string[] => (JSON.parse(answer) as { issues: { title: string }[] }).issues.map(({ title }) => title);
    for (const [name, input] of [
      ['list_teams', {}],
      ['list_issues', {}],
      ['list_issues', { assignee: 'me' }],
      ['list_issues', { query: 'hall' }],
      ['list_issues', { assignee: 'Amina' }],
      ['list_projects', {}],
      ['list_views', {}],
    ] as const) said.push(await answerTo(h, name, input));

    // The board that is theirs is there, and of the other only the own task.
    expect(said[0]).toContain('Germany IT');
    expect(said[1]).toContain('Renew the domain');
    expect(titles(said[2]!)).toEqual(['Order tea for the meetup']);
    expect(titles(said[3]!)).toEqual(['Clean the hall']);
    expect(titles(said[4]!)).toEqual(['Sort the keys']);
    expect(said[5]).toContain('Domain move');
    expect(said[6]).toContain('IT backlog');
    for (const answer of said) expect(answer).not.toMatch(/Book the hall|Archive old photos|Winter hall|Ops board/);
    expect(said[0]).not.toContain('Operations');
  });
});

describe('a card made while still in the team', () => {
  const NEW_TASK = { team: 'OPS', title: 'Print the badges', no_due_date: true, assignee: 'Amina' };
  const KINDS: [string, unknown, string[]][] = [
    ['set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }, ['updateIssue', 'addComment']],
    ['set_state', { identifier: 'OPS-12', state: 'done' }, ['updateIssue', 'addComment']],
    ['assign', { identifier: 'OPS-12', person: 'Bek' }, ['updateIssue', 'addComment']],
    ['update_issue', { identifier: 'OPS-12', title: 'Book the big hall' }, ['updateIssue', 'addComment']],
    ['add_comment', { identifier: 'OPS-12', text: 'The hall is free.' }, ['addComment']],
    ['create_issue', NEW_TASK, ['createIssue', 'addComment']],
    [
      'linear_batch',
      { steps: [{ action: 'comment', identifier: 'OPS-12', text: 'The hall is free.' }, { action: 'update', identifier: 'OPS-14', due_date: '2026-11-30' }, { action: 'create', ...NEW_TASK }] },
      ['addComment', 'updateIssue', 'addComment', 'createIssue', 'addComment'],
    ],
  ];

  it.each(KINDS.flatMap(([kind, input, written]) => [[kind, 'is written for somebody still in it', true, input, written] as const, [kind, 'writes nothing for somebody who has left it', false, input, []] as const]))(
    '%s %s',
    async (kind, _what, stays, input, written) => {
      const { h, linear } = await rankHarness('executive', true);
      await answerTo(h, kind, input);
      const card = h.tg.cardsIn(TG.bek.id).at(-1)!;
      if (!stays) linear.members['team-ops'] = ['lu-amina'];

      await h.press(TG.bek, card, card.buttons[0]!.text);
      await h.app.idle();

      expect(linear.mutations.map(({ method }) => method)).toEqual(written);
      if (!stays) expect(h.tg.message(TG.bek.id, card.messageId).text).toContain('not one of your Linear teams now');
    },
  );

  it.each(['executive', 'officer', 'member'] as const)('gives no own task of an %s to somebody else once they are out of its team, by the card or by a new one', async (rank) => {
    const { h, linear } = await rankHarness(rank, true);
    const give = { identifier: 'OPS-13', person: 'Amina' };
    await answerTo(h, 'assign', give);
    const card = h.tg.cardsIn(TG.bek.id).at(-1)!;
    linear.members['team-ops'] = ['lu-amina'];

    await h.press(TG.bek, card, '✅ Do it');
    h.now.value = new Date(h.now.value.getTime() + 60 * 60 * 1000);
    const again = [await answerTo(h, 'assign', give), await answerTo(h, 'update_issue', { identifier: 'OPS-13', person: 'Amina' })];

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(TG.bek.id, card.messageId).text).toContain('⚠️ Not changed: that issue or team is not one of your Linear teams now.');
    for (const answer of again) expect(answer).toContain('OPS-13 stays with whoever has it: this person is not a member of its team.');
    expect(h.tg.cardsIn(TG.bek.id)).toHaveLength(1);
  });

  it.each([
    ['executive', 'no Linear account is linked to them', 'link', '⚠️ Not changed: no Linear account is linked to you now. Leadership can connect it in the people register.'],
    ['officer', 'no Linear account is linked to them', 'link', '⚠️ Not changed: no Linear account is linked to you now. Leadership can connect it in the people register.'],
    ['member', 'no Linear account is linked to them', 'link', '⚠️ Not changed: no Linear account is linked to you now. Leadership can connect it in the people register.'],
    ['executive', 'their linked account is gone', 'account', '⚠️ Not changed: your account is no longer linked to Linear.'],
    ['member', 'their linked account is gone', 'account', '⚠️ Not changed: your account is no longer linked to Linear.'],
  ] as const)('says to the %s at the press that %s', async (rank, _what, missing, said) => {
    const { h, linear } = await rankHarness(rank, true);
    await answerTo(h, 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    const card = h.tg.cardsIn(TG.bek.id).at(-1)!;
    // Gone from Linear, so that people.json names no account either.
    linear.users.splice(linear.users.indexOf(BEK_USER), 1);
    if (missing === 'link') await unlink(h, TG.bek.id);

    await h.press(TG.bek, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(TG.bek.id, card.messageId).text).toContain(said);
  });
});

describe('a member with a linked account and a team', () => {
  it('lists the tasks of the team and moves one of a colleague by a card, past 20 changes a day', async () => {
    const { h, linear } = await rankHarness('member', true);
    for (let i = 0; i < 20; i += 1) await h.rawStore.logAction({ at: h.now.value, telegramUserId: TG.bek.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });

    expect(await answerTo(h, 'list_issues', { team: 'OPS' })).toContain('Book the hall for the winter meetup');
    // Bound to its asker alone, so the app posts it into no group.
    expect(await h.rawStore.getChatMessage(TG.bek.id, null, h.tg.messagesTo(TG.bek.id).at(-1)!.messageId!)).toMatchObject({ answerSourceChatIds: [TG.bek.id] });
    await answerTo(h, 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' });
    const card = h.tg.cardsIn(TG.bek.id).at(-1)!;
    expect(linear.mutations).toEqual([]);
    await h.press(TG.bek, card, '✅ Do it');

    expect(linear.mutations).toEqual([
      { method: 'updateIssue', args: ['issue-OPS-12', { dueDate: '2026-11-30' }] },
      { method: 'addComment', args: ['issue-OPS-12', 'Log: Bek asked to update deadline from 2026-11-20 to 2026-11-30. Done.'] },
    ]);
  });

  it('gets the Linear tools and none of the other tools of an officer', async () => {
    const { h } = await rankHarness('member', true);
    const refused = await answerTo(h, 'ask_people', { text: 'Free on Friday?', people: ['Amina'] });
    // A status round writes to other people, by the tool and by a card.
    expect(await answerTo(h, 'status_round', { issues: ['OPS-12'] })).toContain('That tool is not available to this person.');
    expect(await h.app.actions.propose({ kind: 'status_round', askerName: 'Bek', threadId: 1, issues: [{ identifier: 'OPS-12', title: 'Hall' }] }, TG.bek.id, { chatId: MEMBERS_CHAT })).toBe(false);

    expect(toolNames(h, 0)).toEqual(expect.arrayContaining(['list_issues', 'set_due_date', 'whats_new']));
    for (const name of ['ask_people', 'delete_task', 'linear_invite', 'linear_remove', 'remind_about_task', 'status_round', 'status_round_report']) expect(toolNames(h, 0)).not.toContain(name);
    expect(refused).toContain('That tool is not available to this person.');
    expect(JSON.stringify(h.model.requests[0]!.system)).toContain("you may view and change Linear issues of the person's own teams only");
  });

  it.each<[string, (target: { h: Harness; linear: FakeLinear }) => Promise<void> | void]>([
    ['without a linked account', ({ h }) => unlink(h, TG.bek.id)],
    ['without a team', ({ linear }) => void (linear.members['team-ops'] = linear.members['team-it'] = ['lu-amina'])],
    ['whose teams cannot be read', ({ linear }) => void (linear.userTeams = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK')))],
  ])('is offered no Linear tool %s', async (_who, change) => {
    const target = await rankHarness('member', true);
    await change(target);
    const refused = await answerTo(target.h, 'list_issues', {});

    expect(toolNames(target.h, 0)).toContain('search_knowledge');
    expect(toolNames(target.h, 0).filter((name) => /issue|linear|list_teams|list_people|assign|set_state|set_due/.test(name))).toEqual([]);
    expect(refused).toContain('no Linear, mail, brief or saving');
    expect(JSON.stringify(target.h.model.requests[0]!.system)).toContain('You have no access to Linear');
  });

  it('finds nothing of another team, by its key either, and is not told its name', async () => {
    const { h } = await rankHarness('member', false);

    const outside = await answerTo(h, 'get_issue', { identifier: 'OPS-12' });
    expect(outside).toBe('{"error":"issue OPS-12 cannot be seen with your Linear access"}');
    expect(await answerTo(h, 'list_issues', { team: 'Operations' })).toBe('{"error":"\\"Operations\\" is not one of your teams; yours: IT"}');
    expect(await answerTo(h, 'list_teams', {})).not.toContain('Operations');
  });

  it('writes nothing once the membership ended before the press', async () => {
    const { h, linear } = await rankHarness('member', true);
    await answerTo(h, 'set_state', { identifier: 'OPS-12', state: 'done' });
    const card = h.tg.cardsIn(TG.bek.id).at(-1)!;
    linear.members['team-ops'] = ['lu-amina'];

    await h.press(TG.bek, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(TG.bek.id, card.messageId).text).toContain('that issue or team is not one of your Linear teams now');
  });

  it('writes nothing on an own task either once the link ended before the press, though Linear still has the account', async () => {
    const { h, linear } = await rankHarness('member', true, [...USERS, OFFICER_USER]);
    linear.members['team-ops']!.push(OFFICER_USER.id);
    Object.assign(linear.issues.find(({ identifier }) => identifier === 'OPS-13')!, { assigneeId: OFFICER_USER.id, assigneeName: OFFICER_USER.name, assigneeEmail: OFFICER_USER.email });
    h.tg.setStatus(GROUP_ID, OFFICER.id, 'left');
    h.tg.setStatus(MEMBERS_CHAT, OFFICER.id, 'member');
    await h.rawStore.insertRegisterPerson({ name: 'Olim', telegramId: OFFICER.id, email: OFFICER_USER.email, linearId: OFFICER_USER.id, source: 'card', now: h.now.value });
    h.model.script(tool('set_due_date', { identifier: 'OPS-13', due_date: '2026-11-30' }), text('Done.'));
    await h.send(privateText(OFFICER, 'move it'));
    const card = h.tg.cardsIn(OFFICER.id).at(-1)!;
    await unlink(h, OFFICER.id);

    await h.press(OFFICER, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(OFFICER.id, card.messageId).text).toContain('⚠️ Not changed: no Linear account is linked to you now.');
  });

  it('is shown and changes in a group only the teams that the group may be shown, tasks, main tasks and cards included', async () => {
    const closed = await rankHarness('member', true);
    const refused = await answerTo(closed.h, 'list_issues', {}, MEMBERS_CHAT);
    expect(toolNames(closed.h, 0)).not.toContain('list_issues');
    expect(refused).toContain('That tool is not available to this person.');

    // Bek is in OPS and IT, and the group may be shown IT.
    const { h, linear } = await rankHarness('member', true, [...USERS], ['IT']);
    const listed = await answerTo(h, 'list_issues', {}, MEMBERS_CHAT);
    expect(listed).toContain('Renew the domain');
    expect(listed).not.toContain('Book the hall');
    expect(await answerTo(h, 'get_issue', { identifier: 'OPS-12' }, MEMBERS_CHAT)).toBe('{"error":"issue OPS-12 cannot be seen with your Linear access in this chat"}');
    await answerTo(h, 'set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }, MEMBERS_CHAT);
    expect(h.tg.cardsIn(MEMBERS_CHAT)).toEqual([]);

    // A task of IT for several people, with Amina's part in OPS.
    linear.parents['issue-OPS-12'] = 'issue-IT-7';
    await h.rawStore.addSharedTask({ issueId: 'issue-IT-7', askerId: TG.amina.id, identifier: 'IT-7', title: 'Renew the domain', url: 'https://linear.app/example/issue/IT-7', passed: { title: 'Renew the domain', dueDate: null, labelIds: [] }, createdAt: h.now.value });
    expect(JSON.parse(await answerTo(h, 'get_issue', { identifier: 'IT-7' }))).toMatchObject({ people: [{ name: 'Amina', done: false }] });
    expect(JSON.parse(await answerTo(h, 'get_issue', { identifier: 'IT-7' }, MEMBERS_CHAT))).not.toHaveProperty('people');

    // The main task of a part is named only where its own team is open too.
    {
      const { h, linear } = await rankHarness('member', true, [...USERS], ['IT']);
      // OPS-13 is of Bek, a part of IT-7; IT-7 is a part of OPS-12.
      for (const [id, identifier] of [['issue-IT-7', 'IT-7'], ['issue-OPS-12', 'OPS-12']] as const) {
        await h.rawStore.addSharedTask({ issueId: id, askerId: TG.amina.id, identifier, title: 'Secret', url: `https://linear.app/example/issue/${identifier}`, passed: { title: 'Secret', dueDate: null, labelIds: [] }, createdAt: h.now.value });
      }
      const parentOf = (id: string, parentId: string): void => void (linear.issues.find((issue) => issue.id === id)!.parentId = parentId);
      parentOf('issue-OPS-13', 'issue-IT-7');
      parentOf('issue-IT-7', 'issue-OPS-12');
      const mainOf = async (identifier: string, chatId?: number): Promise<unknown> => (JSON.parse(await answerTo(h, 'get_issue', { identifier }, chatId)) as { main_task?: string }).main_task;

      expect([await mainOf('OPS-13'), await mainOf('IT-7')]).toEqual(['IT-7', 'OPS-12']);
      expect(await mainOf('IT-7', MEMBERS_CHAT)).toBeUndefined();
      expect(await answerTo(h, 'list_issues', {}, MEMBERS_CHAT)).not.toContain('OPS-12');
      // The answer goes on without it when the main tasks cannot be read.
      const mains = linear.listIssuesOrRemoved.bind(linear);
      linear.listIssuesOrRemoved = () => Promise.reject(new LinearError('Linear could not be reached', 'NETWORK'));
      const answer = JSON.parse(await answerTo(h, 'get_issue', { identifier: 'OPS-13' })) as object;
      expect(answer).toMatchObject({ identifier: 'OPS-13' });
      expect(answer).not.toHaveProperty('main_task');
      linear.listIssuesOrRemoved = mains;
      // Bek leaves IT, where the main task of his own part lies.
      linear.members['team-it'] = [];
      h.now.value = new Date(h.now.value.getTime() + 11 * 60_000);
      expect(await mainOf('OPS-13')).toBeUndefined();
    }

    // A card of the group writes nothing once the task lies in a team that the group may not be shown.
    {
      for (const moves of ['before the press', 'before the send'] as const) {
        const { h, linear } = await rankHarness('member', true, [...USERS], ['IT']);
        await answerTo(h, 'set_due_date', { identifier: 'IT-7', due_date: '2026-11-30' }, MEMBERS_CHAT);
        const card = h.tg.cardsIn(MEMBERS_CHAT).at(-1)!;
        const move = (): void => void (linear.issues.find(({ id }) => id === 'issue-IT-7')!.team = linear.teams[0]!);
        const update = linear.updateIssue.bind(linear);
        if (moves === 'before the press') move();
        else linear.updateIssue = (...args) => (move(), update(...args));

        await h.press(TG.bek, card, '✅ Do it');

        expect(linear.mutations).toEqual([]);
        expect(h.tg.message(MEMBERS_CHAT, card.messageId).text).toContain('is not one of your Linear teams that this chat may see now');
      }
    }

    // In a group whose teams they do not share they get no Linear tool, with nothing asked of Linear once the teams are known.
    {
      const { h, linear } = await rankHarness('member', false, [...USERS], ['OPS']);
      await answerTo(h, 'list_issues', {}, MEMBERS_CHAT);
      expect(toolNames(h, 0)).not.toContain('list_issues');
      const asked = linear.reads.length;
      await answerTo(h, 'list_issues', {}, MEMBERS_CHAT);
      expect(toolNames(h, 2)).not.toContain('list_issues');
      expect(linear.reads.slice(asked).filter((name) => name === 'listTeams' || name === 'userTeams')).toEqual([]);
    }
  });
});
