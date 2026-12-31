import { afterAll, describe, expect, it } from 'vitest';
import type { LinearIssue, LinearState, LinearTeam, LinearUser } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { bareTools, text, tool, tools } from '../helpers/fakeModel';
import { privateText } from '../helpers/telegram';
import { FakeLinear, USERS } from '../helpers/fakeLinear';

// Two Linear workspaces behind the composite client. The team ids and issue
// ids are unprefixed inside a fake; the composite adds the workspace label.

const AMINA: LinearUser = { id: 'amina', name: 'Amina', email: 'amina@uzsu.example' };
const BEK: LinearUser = { id: 'bek', name: 'Bek', email: 'bek@uzsu.example' };

interface WorkspaceOptions {
  users?: LinearUser[];
  issues?: LinearIssue[];
}

function workspace(prefix: string, teamKey: string, teamName: string, options: WorkspaceOptions = {}): FakeLinear {
  const team: LinearTeam = { id: `${prefix}-team`, key: teamKey, name: teamName };
  const states: LinearState[] = [
    { id: `${prefix}-todo`, name: 'Todo', type: 'unstarted', position: 1 },
    { id: `${prefix}-done`, name: 'Done', type: 'completed', position: 2 },
  ];
  return new FakeLinear({
    teams: [team],
    states: { [team.id]: states },
    users: options.users ?? [AMINA],
    issues: options.issues ?? [],
  });
}

function issue(prefix: string, teamKey: string, n: number): LinearIssue {
  const team: LinearTeam = { id: `${prefix}-team`, key: teamKey, name: `${prefix} team` };
  const state: LinearState = { id: `${prefix}-todo`, name: 'Todo', type: 'unstarted', position: 1 };
  return {
    id: `${prefix}-issue-${n}`,
    identifier: `${teamKey}-${n}`,
    title: `${teamKey} issue ${n}`,
    url: `https://linear.app/example/issue/${teamKey}-${n}`,
    dueDate: null,
    updatedAt: '2026-11-01T10:00:00.000Z',
    team,
    state,
    assigneeId: null,
    assigneeName: null,
    assigneeEmail: null,
    description: null,
  };
}

/** Two workspaces whose teams share the key OPS. */
function sharedKey() {
  const it = workspace('it', 'OPS', 'Operations', { issues: [issue('it', 'OPS', 12)] });
  const ops = workspace('ops', 'OPS', 'Operations', { issues: [issue('ops', 'OPS', 12)] });
  return { it, ops, linear: new WorkspaceLinearClient([{ label: 'IT', client: it }, { label: 'OPS', client: ops }]) };
}

function errorOf(result: { content?: unknown }): string {
  return (JSON.parse(result.content as string) as { error: string }).error;
}

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

describe('two Linear workspaces', () => {
  it('list_teams names the workspace of each team', async () => {
    const { linear } = sharedKey();
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('list_teams'), text('Two OPS teams.'));

    await h.send(privateText(TG.amina, 'teams?'));

    const result: unknown = JSON.parse(h.model.toolResults(1)[0]!.content as string);
    expect(result).toEqual({
      teams: [
        { key: 'OPS', name: 'Operations', workspace: 'IT' },
        { key: 'OPS', name: 'Operations', workspace: 'OPS' },
      ],
      shown: expect.stringMatching(/^Only the boards and tasks of the Linear teams this person is a member of are shown/) as string,
    });
  });

  it('refuses an unqualified team key that exists in both workspaces, naming both choices', async () => {
    const { it, ops, linear } = sharedKey();
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('create_issue', { team: 'OPS', title: 'Buy tea' }), text('Which workspace?'));

    await h.send(privateText(TG.amina, 'make an issue in OPS'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toMatch(/IT:OPS or OPS:OPS/);
    expect(it.mutations).toEqual([]);
    expect(ops.mutations).toEqual([]);
  });

  it('scopes WORKSPACE:KEY to a configured workspace even when it shows no teams, accepts underscore labels, and resolves a colon team name by name', async () => {
    const empty = workspace('eu', 'OPS', 'Operations', { issues: [] });
    empty.teams.length = 0;
    const ops = workspace('ops', 'OPS', 'EU_OPS: Ops', { issues: [issue('ops', 'OPS', 12)] });
    const linear = new WorkspaceLinearClient([{ label: 'EU_OPS', client: empty }, { label: 'OPS', client: ops }]);
    const h = await createHarness({ linearClient: linear });
    h.model.script(
      tool('list_issues', { team: 'EU_OPS:OPS' }),
      tool('get_issue', { identifier: 'EU_OPS:OPS-12' }),
      tool('list_issues', { team: 'EU_OPS: Ops' }),
      text('Nothing there.'),
    );

    await h.send(privateText(TG.amina, 'what is open in EU_OPS:OPS'));

    const [listed] = h.model.toolResults(1);
    expect(listed!.is_error).toBe(true);
    expect(errorOf(listed!)).toMatch(/no team "EU_OPS:OPS"/);
    const [got] = h.model.toolResults(2);
    expect(errorOf(got!)).toMatch(/^no issue EU_OPS:OPS-12 in Linear\. Only the boards and tasks of the Linear teams this person is a member of are shown/);
    // A configured prefix followed by something that is not a key is a name.
    const [byName] = h.model.toolResults(3);
    expect(byName!.is_error).toBeFalsy();
    expect(JSON.stringify(byName!.content)).toContain('OPS-12');
  });

  it('refuses an ambiguous issue identifier and tells the model to qualify it', async () => {
    const { linear } = sharedKey();
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('get_issue', { identifier: 'OPS-12' }), text('Which workspace?'));

    await h.send(privateText(TG.amina, 'what is OPS-12?'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toMatch(/more than one Linear workspace/);
    expect(errorOf(result)).toContain('WORKSPACE:IDENT');
  });

  it.each(['executive', 'officer'] as const)('finds and changes by its key an own task of an %s in the workspace where their team is not, though both share the key', async (rank) => {
    const own = { ...issue('it', 'OPS', 12), assigneeId: 'lu-bek', assigneeName: 'Bek N.', assigneeEmail: 'bek@uzsu.example' };
    const itClient = workspace('it', 'OPS', 'Operations', { users: [...USERS], issues: [own] });
    itClient.members['it-team'] = ['lu-amina'];
    const ops = workspace('ops', 'OPS', 'Operations', { users: [...USERS], issues: [issue('ops', 'OPS', 13)] });
    const h = await createHarness({
      linearClient: new WorkspaceLinearClient([{ label: 'IT', client: itClient }, { label: 'OPS', client: ops }]),
      register: {
        on: true,
        groups: [{ key: 'execs', chatId: GROUP_ID, country: 'DE', kind: 'exec' }],
        exec: rank === 'executive' ? [TG.amina.id, TG.bek.id] : [TG.amina.id],
        brief: [],
        mail: new Map(),
        owner: TG.amina.id,
        members: { dailyRequests: 200, maxAnswerTokens: 400 },
      },
    });
    await h.rawStore.insertRegisterPerson({ name: 'Bek', telegramId: TG.bek.id, linearId: 'OPS:lu-bek', source: 'card', now: h.now.value });
    h.model.script(tool('get_issue', { identifier: 'OPS-12' }), tool('set_due_date', { identifier: 'OPS-12', due_date: '2026-11-30' }), text('Confirm the card.'));

    await h.send(privateText(TG.bek, 'move OPS-12 to 30 November'));
    await h.press(TG.bek, h.tg.cardsIn(TG.bek.id).at(-1)!, '✅ Do it');

    expect(JSON.parse(h.model.toolResults(1)[0]!.content as string)).toMatchObject({ title: 'OPS issue 12', workspace: 'IT' });
    expect(itClient.mutations[0]).toEqual({ method: 'updateIssue', args: ['it-issue-12', { dueDate: '2026-11-30' }] });
    expect(ops.mutations).toEqual([]);
  });

  it('round trips WORKSPACE:IDENT through get_issue and WORKSPACE:KEY through list_issues', async () => {
    const { it, ops, linear } = sharedKey();
    const h = await createHarness({ linearClient: linear });
    h.model.script(
      tools({ name: 'get_issue', input: { identifier: 'it:OPS-12' } }, { name: 'list_issues', input: { team: 'IT:OPS' } }),
      text('The IT one.'),
    );

    await h.send(privateText(TG.amina, 'the IT OPS-12?'));

    const resultJson = (n: number): unknown => JSON.parse(h.model.toolResults(1)[n]!.content as string);
    expect(resultJson(0)).toMatchObject({ identifier: 'OPS-12', workspace: 'IT' });
    const listed = resultJson(1) as { issues: { identifier: string; workspace: string }[] };
    expect(listed.issues).toEqual([expect.objectContaining({ identifier: 'OPS-12', workspace: 'IT' })]);
    expect(it.reads).toContain('getIssue');
    expect(ops.reads).not.toContain('getIssue');
  });

  it('assigns with the target workspace user, without looking the person up in every workspace', async () => {
    const it = workspace('it', 'IT', 'Germany IT', { users: [AMINA] });
    const hr = workspace('hr', 'HR', 'People Ops', { users: [AMINA, BEK], issues: [issue('hr', 'HR', 1)] });
    const askedOfIt: string[] = [];
    const findInIt = it.findUserByEmail.bind(it);
    it.findUserByEmail = (email) => {
      askedOfIt.push(email);
      return findInIt(email);
    };
    const linear = new WorkspaceLinearClient([{ label: 'IT', client: it }, { label: 'HR', client: hr }]);
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('assign', { identifier: 'HR-1', person: 'Bek' }), text('Card is up.'));

    await h.send(privateText(TG.amina, 'assign HR-1 to Bek'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    await h.press(TG.amina, card, '✅ Do it');

    expect(hr.mutations).toEqual([
      { method: 'updateIssue', args: ['hr-issue-1', { assigneeId: 'bek' }] },
      { method: 'addComment', args: ['hr-issue-1', 'Log: Amina asked to assign Bek. Done.'] },
    ]);
    expect(it.mutations).toEqual([]);
    // The lookup runs in the issue's own workspace only.
    expect(askedOfIt).not.toContain(BEK.email);
    expect(hr.reads).toContain('findUserByEmail');
  });

  it('posts the create log on the new issue in the workspace that owns the team', async () => {
    const it = workspace('it', 'IT', 'Germany IT', { users: [AMINA] });
    const hr = workspace('hr', 'HR', 'People Ops', { users: [AMINA] });
    const linear = new WorkspaceLinearClient([{ label: 'IT', client: it }, { label: 'HR', client: hr }]);
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('create_issue', { team: 'HR', title: 'Buy tea' }), text('Card is up.'));

    await h.send(privateText(TG.amina, 'make an issue for HR'));
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    await h.press(TG.amina, card, '✅ Do it');

    expect(hr.mutations).toEqual([
      { method: 'createIssue', args: [{ teamId: 'hr-team', title: 'Buy tea', description: 'Requested by Amina through RaisBobo.', stateId: 'hr-todo' }] },
      { method: 'addComment', args: ['issue-HR-101', 'Log: Amina asked to create this issue. Done.'] },
    ]);
    expect(it.mutations).toEqual([]);
  });

  it('shows a renamed workspace by its clearer name and takes that name back, with the label behind it unchanged', async () => {
    const it = workspace('it', 'OPS', 'Exec Ops', { users: [AMINA] });
    const ops = workspace('ops', 'OPS', 'Operations', { users: [AMINA] });
    const linear = new WorkspaceLinearClient([{ label: 'DE_IT', client: it }, { label: 'DE_OPS', client: ops }]);
    const h = await createHarness({ linearClient: linear });
    await h.rawStore.insertRegisterPerson({ name: 'Amina', telegramId: TG.amina.id, country: 'DE', source: 'card', now: h.now.value });
    h.model.script(tool('list_teams'), tool('linear_invite', { person: 'new.person@uzsu.example', team: 'DE_OPS_INFOCOM:ops-team' }), tool('linear_invite', { person: 'new.person@uzsu.example', team: 'DE_OPS_INFOCOM:OPS' }), text('Card is up.'));

    await h.send(privateText(TG.amina, 'invite new.person@uzsu.example to DE_OPS_INFOCOM:OPS'));

    expect(JSON.stringify(h.model.requests[1]!.messages)).toContain('DE_EXEC_IT');
    expect(JSON.stringify(h.model.requests.at(-1)!.messages)).not.toMatch(/DE_IT|DE_OPS(?!_INFOCOM)/);
    const card = h.tg.cardsIn(TG.amina.id)[0]!;
    expect(card.text).toContain('Workspace: DE_OPS_INFOCOM');
    await h.press(TG.amina, card, '✅ Do it');
    expect(it.mutations).toEqual([]);
    expect(ops.mutations.map(({ method }) => method)).toContain('inviteToWorkspace');
  });

  it('names the workspace on a list card only when another workspace has a team of the same name', async () => {
    const twins = await createHarness({ linearClient: sharedKey().linear });
    twins.model.script(tool('linear_batch', { steps: [{ action: 'create', team: 'IT:OPS', title: 'Buy tea' }, { action: 'create', team: 'OPS:OPS', title: 'Buy cups' }] }), text('Proposed.'));
    await twins.send(privateText(TG.amina, 'two tasks'));

    expect(twins.tg.cardsIn(TG.amina.id)[0]!.text).toBe(['2 new tasks', 'column Todo', '1. Buy tea', 'no date · IT: Operations', '2. Buy cups', 'no date · OPS: Operations'].join('\n'));

    const one = await createHarness({ linearClient: sharedKey().linear });
    one.model.script(tool('linear_batch', { steps: [{ action: 'create', team: 'OPS:OPS', title: 'Buy tea' }, { action: 'create', team: 'OPS:OPS', title: 'Buy cups' }] }), text('Proposed.'));
    await one.send(privateText(TG.amina, 'two tasks'));

    expect(one.tg.cardsIn(TG.amina.id)[0]!.text).toBe(['2 new tasks', 'OPS: Operations · column Todo', '1. Buy tea', 'no date', '2. Buy cups', 'no date'].join('\n'));

    const it = workspace('it', 'IT', 'Germany IT', { users: [AMINA] });
    const hr = workspace('hr', 'HR', 'People Ops', { users: [AMINA] });
    const apart = await createHarness({ linearClient: new WorkspaceLinearClient([{ label: 'IT', client: it }, { label: 'HR', client: hr }]) });
    apart.model.script(tool('linear_batch', { steps: [{ action: 'create', team: 'IT', title: 'Buy tea' }, { action: 'create', team: 'HR', title: 'Buy cups' }] }), text('Proposed.'));
    await apart.send(privateText(TG.amina, 'two tasks'));

    expect(apart.tg.cardsIn(TG.amina.id)[0]!.text).toBe(['2 new tasks', 'column Todo', '1. Buy tea', 'no date · Germany IT', '2. Buy cups', 'no date · People Ops'].join('\n'));
  });

  it('lists the labels of two teams with one name apart, each under its workspace', async () => {
    const { linear } = sharedKey();
    const h = await createHarness({ linearClient: linear });
    const steps = [{ action: 'create', team: 'IT:OPS', title: 'Buy tea' }, { action: 'create', team: 'OPS:OPS', title: 'Buy cups' }];
    h.model.script(bareTools({ name: 'linear_batch', input: { steps } }), text(''));

    await h.send(privateText(TG.amina, 'two tasks'));

    const given = (h.model.requests[1]!.messages.at(-1)!.content as { content: string }[])[0]!.content;
    expect(given).toContain('Labels of IT: Operations: design. Labels of OPS: Operations: design.');
  });

  it('posts a confirmation card that names the workspace when the team is qualified', async () => {
    const { linear } = sharedKey();
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('create_issue', { team: 'IT:OPS', title: 'Buy tea' }), text('Proposed.'));

    await h.send(privateText(TG.amina, 'make an issue in IT:OPS'));

    const sent = h.tg.textsTo(TG.amina.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Create issue in IT: Operations');
  });

  it('refuses an assignee who is not in the target workspace before posting a card', async () => {
    const SAMIRA = { id: 'lu-samira', name: 'Samira S.', email: 'samira@uzsu.example' };
    const it = workspace('it', 'IT', 'Germany IT', { users: [AMINA, BEK, SAMIRA] });
    const hr = workspace('hr', 'HR', 'People Ops', { users: [AMINA], issues: [issue('hr', 'HR', 1)] });
    const askedOfIt: string[] = [];
    const findInIt = it.findUserByEmail.bind(it);
    it.findUserByEmail = (email) => {
      askedOfIt.push(email);
      return findInIt(email);
    };
    const linear = new WorkspaceLinearClient([{ label: 'IT', client: it }, { label: 'HR', client: hr }]);
    const h = await createHarness({ linearClient: linear });
    h.model.script(tool('assign', { identifier: 'HR-1', person: 'Bek' }), text('Bek is not there.'));

    await h.send(privateText(TG.amina, 'assign HR-1 to Bek'));

    const result = h.model.toolResults(1)[0]!;
    expect(result.is_error).toBe(true);
    expect(errorOf(result)).toMatch(/Bek has no active account in that Linear workspace/);
    expect(it.mutations).toEqual([]);
    expect(hr.mutations).toEqual([]);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Bek is not there.']);

    // A person only the register holds, found by their address in the other workspace alone.
    await h.rawStore.insertRegisterPerson({ name: 'Samira Sabirova', email: SAMIRA.email, source: 'card', now: h.now.value });
    h.model.script(tool('assign', { identifier: 'HR-1', person: 'Samira Sabirova' }), text('She is not there.'));
    await h.send(privateText(TG.amina, 'assign HR-1 to Samira Sabirova'));

    expect(errorOf(h.model.toolResults(3).at(-1)!)).toBe('Samira Sabirova has no active account in that Linear workspace');
    expect(hr.mutations).toEqual([]);
  });
});
