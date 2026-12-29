import { encryptForUser } from '../../src/calendar/crypto';
import { ACCOUNT_EMAIL, ADMIN_ID, FakeGoogle, FULL_SCOPE, testSettings } from '../helpers/fakeGoogle';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { linearStatus } from '../../src/copy';
import type { LinearProject, LinearUser, LinearView } from '../../src/linear/types';
import { OFFICER_DAILY_LIMIT } from '../../src/tools/runner';
import { FakeLinear, STATES, TEAMS, USERS } from '../helpers/fakeLinear';
import { text, tool, tools } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { BOT_MENTION, groupChat, groupText, topicText } from '../helpers/telegram';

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

  it('refuses the 21st change of a Berlin day and allows changes again the next day', async () => {
    const { h, linear } = await officerHarness();
    for (let i = 0; i < 19; i += 1) {
      await h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    await h.press(OFFICER, h.tg.cardsIn(GROUP_ID)[0]!, '✅ Do it');
    expect(linear.mutations.filter((m) => m.method === 'updateIssue')).toHaveLength(1);

    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-12-01' } });
    expect(h.model.toolResults(3)[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: OFFICER_DAILY_LIMIT }) });
    expect(OFFICER_DAILY_LIMIT).toBe('Daily limit of 20 Linear changes reached.');
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(1);

    // 2026-11-08T23:00Z is midnight in Berlin.
    h.now.value = new Date('2026-11-08T23:00:00.000Z');
    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-12-01' } });
    expect(h.tg.cardsIn(GROUP_ID)).toHaveLength(2);
  });

  it('refuses at Do it a card whose press would pass the daily cap', async () => {
    const { h, linear } = await officerHarness();
    for (let i = 0; i < 19; i += 1) {
      await h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'set_state', linearIdentifier: 'OPS-13', outcome: 'done' });
    }
    await ask(h, { name: 'set_due_date', input: { identifier: 'OPS-12', due_date: '2026-11-30' } });
    const card = h.tg.cardsIn(GROUP_ID)[0]!;
    await h.rawStore.logAction({ at: h.now.value, telegramUserId: OFFICER.id, kind: 'add_comment', linearIdentifier: 'OPS-13', outcome: 'done' });

    await h.press(OFFICER, card, '✅ Do it');

    expect(linear.mutations).toEqual([]);
    expect(h.tg.message(GROUP_ID, card.messageId).text).toBe(`OPS-12: ${linearStatus.rejected.limit}`);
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
