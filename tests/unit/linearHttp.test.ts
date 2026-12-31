import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { HttpLinearClient } from '../../src/linear/http';
import { LinearError, refusedByLinear } from '../../src/linear/types';
import { createLogger } from '../../src/logger';

const KEY = 'lin_api_test_key_not_real';

interface Sent {
  query: string;
  variables: Record<string, unknown>;
  authorization: string;
}

/** An answer is a response, a network error, or a function that builds the response when the request is sent. */
function client(answers: (Response | Error | (() => Response))[]) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const logger = createLogger(
    'trace',
    new Writable({
      write(chunk: Buffer | string, _e, cb) {
        logs.push(chunk.toString());
        cb();
      },
    }),
  );
  const fetchStub = (_url: unknown, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(init?.body as string) as { query: string; variables: Record<string, unknown> };
    sent.push({ ...body, authorization: String((init?.headers as Record<string, string>).Authorization) });
    const next = answers.shift();
    if (!next) return Promise.reject(new Error('no answer'));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(typeof next === 'function' ? next() : next);
  };
  const linear = new HttpLinearClient({ apiKey: KEY, logger, fetch: fetchStub, sleep: () => Promise.resolve(), now: () => new Date('2026-12-01T12:00:00.000Z') });
  return { linear, sent, logs };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ISSUE = {
  id: 'uuid-1',
  identifier: 'OPS-12',
  title: 'Book the hall',
  url: 'https://linear.app/x/issue/OPS-12',
  dueDate: '2026-11-20',
  updatedAt: '2026-11-18T10:00:00.000Z',
  team: { id: 't1', key: 'OPS', name: 'Operations' },
  state: { id: 's1', name: 'Todo', type: 'unstarted', position: 1 },
  assignee: null,
  description: 'Ask first.',
  trashed: false,
  archivedAt: null,
};

/** The points of a request by the rule Linear publishes: 0.1 for a field, 1 for an object, and a list counts its `first` times what one of it holds; rounded up. */
function pointsOf(query: string, variables: Record<string, unknown>): number {
  const tokens = query.slice(query.indexOf('{', query.indexOf(')'))).match(/\((?:[^()])*\)|[{}]|[A-Za-z]+:?/g)!;
  let at = 0;
  const block = (): number => {
    let sum = 0;
    for (at += 1; tokens[at] !== '}'; ) {
      if (tokens[at]!.endsWith(':')) at += 1;
      at += 1;
      const args = tokens[at]!.startsWith('(') ? tokens[at++]! : '';
      if (tokens[at] !== '{') {
        sum += 0.1;
        continue;
      }
      const inside = block();
      const size = /first: (\$?\w+)/.exec(args)?.[1];
      sum += size === undefined ? 1 + inside : inside * Number(size.startsWith('$') ? variables[size.slice(1)] : size);
    }
    at += 1;
    return sum;
  };
  return Math.ceil(Math.round(block() * 10) / 10);
}

describe('HttpLinearClient', () => {
  it('sends the bare key and maps an issue', async () => {
    const { linear, sent } = client([json({ data: { issue: ISSUE } })]);

    const issue = await linear.getIssue('OPS-12');

    expect(sent[0]!.authorization).toBe(KEY);
    expect(sent[0]!.variables).toEqual({ id: 'OPS-12' });
    expect(issue).toMatchObject({ identifier: 'OPS-12', team: { key: 'OPS' }, assigneeId: null, description: 'Ask first.' });
  });

  it('sends the parent of a new issue and reads it back, null for an issue that is part of none', async () => {
    const { linear, sent } = client([
      json({ data: { issueCreate: { success: true, issue: { id: 'uuid-2', identifier: 'OPS-13', url: 'https://linear.app/x/issue/OPS-13' } } } }),
      json({ data: { issue: { ...ISSUE, parent: { id: 'uuid-1' } } } }),
      json({ data: { issue: { ...ISSUE, parent: null } } }),
    ]);

    await linear.createIssue({ teamId: 't1', title: 'New', parentId: 'uuid-1' });
    const part = await linear.getIssue('OPS-13');
    const alone = await linear.getIssue('OPS-12');

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', parentId: 'uuid-1' } });
    expect(sent[1]!.query).toContain('parent { id }');
    expect([part?.parentId, alone?.parentId]).toEqual(['uuid-1', null]);
  });

  it('answers null for a missing, trashed or archived issue', async () => {
    const { linear } = client([
      json({ data: null, errors: [{ message: 'Entity not found: Issue', extensions: { code: 'INPUT_ERROR' } }] }),
      json({ data: { issue: { ...ISSUE, trashed: true } } }),
      json({ data: { issue: { ...ISSUE, archivedAt: '2026-01-01T00:00:00Z' } } }),
    ]);

    expect(await linear.getIssue('OPS-1')).toBeNull();
    expect(await linear.getIssue('OPS-12')).toBeNull();
    expect(await linear.getIssue('OPS-12')).toBeNull();
  });

  it('builds the issue filter from the query', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [ISSUE] } } }), json({ data: { issues: { nodes: [] } } })]);

    await linear.listIssues({ assigneeId: 'u1', teamId: 't1', openOnly: true, dueOnOrBefore: '2026-11-15', limit: 50 });
    await linear.listIssues({ unassigned: true, openOnly: false, limit: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 50,
      after: null,
      filter: {
        assignee: { id: { eq: 'u1' } },
        team: { id: { eq: 't1' } },
        state: { type: { nin: ['completed', 'canceled'] } },
        dueDate: { lte: '2026-11-15' },
      },
    });
    expect(sent[1]!.variables).toEqual({ first: 10, after: null, filter: { assignee: { null: true } } });
  });

  it('filters issues whose title or description holds every word, case ignored', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [] } } })]);

    await linear.listIssues({ words: ['spring', 'poster'], openOnly: false, limit: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 10,
      after: null,
      filter: {
        and: [
          { or: [{ title: { containsIgnoreCase: 'spring' } }, { description: { containsIgnoreCase: 'spring' } }] },
          { or: [{ title: { containsIgnoreCase: 'poster' } }, { description: { containsIgnoreCase: 'poster' } }] },
        ],
      },
    });
  });

  it('keeps the team filter beside the word filter', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [] } } })]);

    await linear.listIssues({ words: ['venue'], teamId: 'team-ops', openOnly: false, limit: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 10,
      after: null,
      filter: {
        team: { id: { eq: 'team-ops' } },
        and: [{ or: [{ title: { containsIgnoreCase: 'venue' } }, { description: { containsIgnoreCase: 'venue' } }] }],
      },
    });
  });

  it('pages through the matches with the cursor until there are no more, up to the limit', async () => {
    const page = (identifiers: string[], next: string | null) =>
      json({
        data: {
          issues: {
            nodes: identifiers.map((identifier) => ({ ...ISSUE, id: identifier, identifier })),
            pageInfo: { hasNextPage: next !== null, endCursor: next },
          },
        },
      });
    const { linear, sent } = client([page(['OPS-1', 'OPS-2'], 'c1'), page(['OPS-3'], null)]);

    const issues = await linear.listIssues({ openOnly: true, limit: 500 });

    expect(issues.map((i) => i.identifier)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect(sent.map((s) => [s.variables.first, s.variables.after])).toEqual([
      [100, null],
      [100, 'c1'],
    ]);
    expect(sent[0]!.query).toContain('pageInfo { hasNextPage endCursor }');
    expect(sent[0]!.query).toContain('orderBy: updatedAt');

    const capped = client([page(['OPS-1', 'OPS-2'], 'c1'), page(['OPS-3'], 'c2')]);
    expect((await capped.linear.listIssues({ openOnly: true, limit: 3 })).map((i) => i.identifier)).toEqual(['OPS-1', 'OPS-2', 'OPS-3']);
    expect(capped.sent.map((s) => s.variables.first)).toEqual([3, 1]);
    expect(capped.logs.join('')).toContain('linear_issue_list_capped');
  });

  it('sends only the fields of an update, with null to clear', async () => {
    const { linear, sent } = client([json({ data: { issueUpdate: { success: true } } }), json({ data: { issueUpdate: { success: true } } })]);

    await linear.updateIssue('uuid-1', { dueDate: null });
    await linear.updateIssue('uuid-1', { assigneeId: 'u2' });

    expect(sent.map((s) => s.variables)).toEqual([
      { id: 'uuid-1', input: { dueDate: null } },
      { id: 'uuid-1', input: { assigneeId: 'u2' } },
    ]);
    expect(sent[0]!.query).toContain('issueUpdate(id: $id, input: $input)');
  });

  it('selects the priority and keeps only integers 0 to 4', async () => {
    const values = [0, 2, null, 7, 1, 1.5, 4];
    const { linear, sent } = client(values.map((priority) => json({ data: { issue: { ...ISSUE, priority } } })));

    const seen = [];
    for (let i = 0; i < values.length; i++) seen.push((await linear.getIssue('OPS-12'))?.priority);

    expect(sent[0]!.query).toContain('priority');
    expect(seen).toEqual([0, 2, undefined, undefined, 1, undefined, 4]);
  });

  it('sends priority 0 and 2 in an update', async () => {
    const { linear, sent } = client([json({ data: { issueUpdate: { success: true } } }), json({ data: { issueUpdate: { success: true } } })]);

    await linear.updateIssue('uuid-1', { priority: 0 });
    await linear.updateIssue('uuid-1', { priority: 2 });

    expect(sent.map((s) => s.variables)).toEqual([
      { id: 'uuid-1', input: { priority: 0 } },
      { id: 'uuid-1', input: { priority: 2 } },
    ]);
  });

  it('sends the column of a new issue', async () => {
    const { linear, sent } = client([json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } })]);

    await linear.createIssue({ teamId: 't1', title: 'New', stateId: 's-todo' });

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', stateId: 's-todo' } });
  });

  it('reads the state a team gives its new issues', async () => {
    const { linear } = client([json({ data: { team: { defaultIssueState: { id: 's-backlog' } } } })]);

    expect(await linear.teamDefaultStateId('t1')).toBe('s-backlog');
  });

  it('sends the priority of a new issue', async () => {
    const { linear, sent } = client([json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } })]);

    await linear.createIssue({ teamId: 't1', title: 'New', priority: 2 });

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', priority: 2 } });
  });

  it('creates an issue and comments', async () => {
    const { linear, sent } = client([
      json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } }),
      json({ data: { commentCreate: { success: true } } }),
    ]);

    expect(await linear.createIssue({ teamId: 't1', title: 'New', dueDate: '2026-12-01' })).toEqual({
      id: 'uuid-99',
      identifier: 'OPS-99',
      url: 'https://linear.app/x/issue/OPS-99',
    });
    await linear.addComment('uuid-1', 'RaisBobo, for Amina:\n\nhi');

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', dueDate: '2026-12-01' } });
    expect(sent[1]!.variables).toEqual({ input: { issueId: 'uuid-1', body: 'RaisBobo, for Amina:\n\nhi' } });
  });

  it('lists a team\'s labels with the team filter, pages with the cursor and skips group labels', async () => {
    const { linear, sent } = client([
      json({
        data: {
          issueLabels: {
            nodes: [
              { id: 'l1', name: 'Event', isGroup: false, retiredBy: null },
              { id: 'l2', name: 'Priority', isGroup: true },
              { id: 'l6', name: 'Bug', isGroup: false, retiredBy: { id: 'u1' } },
              { id: 'bad', name: '' },
            ],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
          },
        },
      }),
      json({
        data: {
          issueLabels: {
            nodes: [
              { id: 'l3', name: 'design', isGroup: false, parent: { id: 'g1', name: 'Area', groupType: 'singleSelect' } },
              { id: 'l4', name: 'Finance', isGroup: false, parent: { id: 'g2', name: 'Department', groupType: 'multiSelect' } },
              { id: 'l5', name: 'Berlin', isGroup: false, parent: { id: 'g3', name: 'Region' } },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      }),
    ]);

    expect(await linear.listTeamLabels('t1')).toEqual([
      { id: 'l1', name: 'Event' },
      { id: 'l6', name: 'Bug', retired: true },
      { id: 'l3', name: 'design', group: { id: 'g1', name: 'Area', single: true } },
      { id: 'l4', name: 'Finance', group: { id: 'g2', name: 'Department' } },
      { id: 'l5', name: 'Berlin', group: { id: 'g3', name: 'Region' } },
    ]);

    expect(sent.map((s) => s.variables)).toEqual([
      { team: 't1', after: null },
      { team: 't1', after: 'c1' },
    ]);
    expect(sent[0]!.query).toContain('filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }');
    expect(sent[0]!.query).toContain('isGroup');
    expect(sent[0]!.query).toContain('parent { id name groupType }');
    expect(sent[0]!.query).toContain('retiredBy { id }');
  });

  it('reads the labels of an issue, bounds the nested connection and gives no names when there are more', async () => {
    const { linear, sent } = client([json({ data: { issue: { ...ISSUE, labels: { nodes: [{ id: 'l1', name: 'Event' }, { id: 'l3', name: 'design' }, { name: 'bad' }] } } } }), json({ data: { issue: ISSUE } }), json({ data: { issue: { ...ISSUE, labels: { nodes: [{ id: 'l1', name: 'Event' }], pageInfo: { hasNextPage: true } } } } })]);

    const issue = await linear.getIssue('OPS-12');
    const plain = await linear.getIssue('OPS-12');
    const cut = await linear.getIssue('OPS-12');

    expect(issue).toMatchObject({ labels: ['Event', 'design'], labelIds: ['l1', 'l3'] });
    expect(plain).not.toHaveProperty('labels');
    expect(cut).not.toHaveProperty('labels');
    expect(sent[0]!.query).toContain('labels(first: 50) { nodes { id name } pageInfo { hasNextPage } }');
  });

  it('sends the title, the description and the label delta of an update, and the labels of a new issue', async () => {
    const { linear, sent } = client([
      json({ data: { issueUpdate: { success: true } } }),
      json({ data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } }),
    ]);

    await linear.updateIssue('uuid-1', { title: 'Hall booked', description: '', addedLabelIds: ['l1'], removedLabelIds: ['l2'] });
    await linear.createIssue({ teamId: 't1', title: 'New', labelIds: ['l1', 'l3'] });

    expect(sent[0]!.variables).toEqual({ id: 'uuid-1', input: { title: 'Hall booked', description: '', addedLabelIds: ['l1'], removedLabelIds: ['l2'] } });
    expect(sent[1]!.variables).toEqual({ input: { teamId: 't1', title: 'New', labelIds: ['l1', 'l3'] } });
  });

  it('moves an issue to the trash and back without ever asking for a permanent delete, and reads one that is there', async () => {
    const { linear, sent } = client([
      json({ data: { issueDelete: { success: true } } }),
      json({ data: { issue: { ...ISSUE, trashed: true, archivedAt: '2026-11-18T10:00:00.000Z' } } }),
      json({ data: { issueUnarchive: { success: true } } }),
    ]);

    await linear.deleteIssue('uuid-1');
    expect(await linear.getIssueOrRemoved('uuid-1')).toMatchObject({ id: 'uuid-1', trashed: true });
    await linear.restoreIssue('uuid-1');

    expect(sent.map(({ query, variables }) => [/issue(?:Delete|Unarchive)?\(id: \$id[^)]*\)/.exec(query)?.[0], variables])).toEqual([
      ['issueDelete(id: $id)', { id: 'uuid-1' }],
      ['issue(id: $id)', { id: 'uuid-1' }],
      ['issueUnarchive(id: $id)', { id: 'uuid-1' }],
    ]);
  });

  it('lists the parts of an issue over every page, removed ones included, and never a list it could not read whole', async () => {
    const page = (nodes: object[], next: string | null = null) => json({ data: { issues: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } } } });
    const removed = { ...ISSUE, id: 'uuid-2', trashed: true, archivedAt: '2026-11-18T10:00:00.000Z' };
    const { linear, sent } = client([page([ISSUE], 'more'), page([removed]), json({ data: { issues: { nodes: [] } } })]);

    expect((await linear.listParts('main')).map(({ id, trashed }) => [id, trashed ?? false])).toEqual([['uuid-1', false], ['uuid-2', true]]);
    expect(sent.map(({ variables }) => [variables.id, variables.after])).toEqual([['main', null], ['main', 'more']]);
    // Linear leaves out what was removed unless it is asked for.
    expect(sent[0]!.query).toContain('includeArchived: true');
    await expect(linear.listParts('main')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('reads the parts of several main issues in one request, and asks nothing for none', async () => {
    const { linear, sent } = client([json({ data: { issues: { nodes: [{ ...ISSUE, parent: { id: 'b' } }], pageInfo: { hasNextPage: false, endCursor: null } } } })]);

    expect(await linear.listPartsOf([])).toEqual([]);
    expect((await linear.listPartsOf(['a', 'b'])).map(({ id, parentId }) => [id, parentId])).toEqual([['uuid-1', 'b']]);
    expect(sent.map(({ variables }) => variables.ids)).toEqual([['a', 'b']]);
    expect(sent[0]!.query).toContain('includeArchived: true');
  });

  it('reads several issues by their ids in one request, removed ones included, with when each was canceled', async () => {
    const canceled = { ...ISSUE, canceledAt: '2026-11-18T10:00:00.000Z' };
    const { linear, sent } = client([json({ data: { issues: { nodes: [canceled], pageInfo: { hasNextPage: false, endCursor: null } } } })]);

    expect(await linear.listIssuesOrRemoved([])).toEqual([]);
    expect((await linear.listIssuesOrRemoved(['uuid-1', 'gone'])).map(({ id, canceledAt }) => [id, canceledAt])).toEqual([['uuid-1', '2026-11-18T10:00:00.000Z']]);
    expect(sent.map(({ variables }) => variables.ids)).toEqual([['uuid-1', 'gone']]);
    expect(sent[0]!.query).toContain('issues(filter: { id: { in: $ids } }');
    expect(sent[0]!.query).toContain('includeArchived: true');
    expect(sent[0]!.query).toContain('canceledAt');
  });

  it('reads the board of a team in one request for 50 open tasks and one more for each further 100, the finished ones by when they were finished, for few points, and never one it could not read whole', async () => {
    const page = (nodes: unknown[], next: string | null = null) => ({ nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } });
    const card = (n: number, extra: object = {}) => ({ id: `i${n}`, identifier: `OPS-${n}`, title: `Task ${n}`, dueDate: null, priority: 2, updatedAt: '2026-11-18T10:00:00.000Z', completedAt: null, state: { id: 's1' }, assignee: null, labels: { nodes: [{ id: 'l1', name: 'Event', color: '#EB5757' }] }, comments: { nodes: [{ id: 'c1' }] }, children: { nodes: [{ state: { type: 'completed' } }, { state: { type: 'canceled' } }, { state: { type: 'started' } }] }, ...extra });
    const cards = (from: number, count: number, next: string | null) => page(Array.from({ length: count }, (_, n) => card(from + n)), next);
    const first = (issues: unknown) => json({ data: { team: { id: 't1', key: 'OPS', name: 'Operations', states: { nodes: [{ id: 's1', name: 'Todo', type: 'unstarted', position: 1 }] } }, done: page([]), older: { nodes: [{ id: 'old' }] }, issues } });
    const next = (issues: unknown) => json({ data: { issues } });
    const query = { doneSince: '2026-11-17T12:00:00.000Z', openLimit: 500, doneLimit: 50 };

    const thirty = client([first(cards(1, 30, null))]);
    const hundred = client([first(cards(1, 50, 'c1')), next(cards(51, 50, null))]);
    const threeHundred = client([first(cards(1, 50, 'c1')), next(cards(51, 100, 'c2')), next(cards(151, 100, 'c3')), next(cards(251, 50, null))]);
    const boards = [];
    for (const { linear, sent } of [thirty, hundred, threeHundred]) {
      const { open, points } = await linear.teamBoard('t1', query);
      const reckoned = sent.map(({ query: text, variables }) => pointsOf(text, variables));
      expect(Math.abs(points - reckoned.reduce((sum, each) => sum + each, 0))).toBeLessThan(5);
      boards.push([open.length, reckoned]);
    }
    expect(boards).toEqual([[30, [3683]], [100, [3683, 3540]], [300, [3683, 3540, 3540, 3540]]]);
    expect(hundred.sent[0]!.query).toContain('sort: [{ completedAt: { order: Descending } }]');

    const more = client([first(cards(1, 50, 'c1')), next({ ...cards(51, 10, 'c2'), nodes: [...cards(51, 9, null).nodes, card(60, { comments: { nodes: Array.from({ length: 10 }, (_, n) => ({ id: `c${n}` })) } })] })]);
    const board = await more.linear.teamBoard('t1', { ...query, openLimit: 60 });
    expect(board).toMatchObject({ team: { id: 't1', name: 'Operations' }, cut: true, open: { length: 60 }, done: [], moreDone: true });
    expect(board.open[0]).toEqual({ id: 'i1', identifier: 'OPS-1', title: 'Task 1', stateId: 's1', assignee: null, dueDate: null, priority: 2, labels: [{ id: 'l1', name: 'Event', color: '#EB5757' }], comments: 1, parts: { done: 1, total: 2 }, updatedAt: '2026-11-18T10:00:00.000Z', completedAt: null });
    // Ten may be more than ten, which is no number to show.
    expect(board.open[59]).not.toHaveProperty('comments');
    expect(more.sent.map(({ variables }) => [variables.first, variables.after])).toEqual([[50, undefined], [10, 'c1']]);

    // Each request is told before it is sent, that of a page that fails too, and pages that repeat tasks are no more of them.
    const charged: number[] = [];
    const charge = (points: number): void => void charged.push(points);
    await expect(client([first(cards(1, 50, 'c1')), next({ nodes: [] })]).linear.teamBoard('t1', { ...query, charge })).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    expect(charged).toEqual([3683, 3540]);
    const repeating = client([first(cards(1, 50, 'c')), ...Array.from({ length: 9 }, () => next(cards(1, 100, 'c')))]);
    expect(await repeating.linear.teamBoard('t1', query)).toMatchObject({ cut: true, open: { length: 100 } });
    expect(repeating.sent.map(({ variables }) => variables.first)).toEqual([50, 100, 100, 100, 100, 50]);

    for (const broken of [{ nodes: [] }, page([card(1, { state: null })])]) {
      await expect(client([first(broken)]).linear.teamBoard('t1', query)).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    }
  });

  it('rejects an unsuccessful mutation', async () => {
    const { linear } = client([json({ data: { issueUpdate: { success: false } } })]);

    await expect(linear.updateIssue('uuid-1', { stateId: 's2' })).rejects.toMatchObject({ code: 'REJECTED' });
  });

  it('asks the exec check again before the retry of a rate-limited issue create and sends no second request', async () => {
    const created = { data: { issueCreate: { success: true, issue: { id: 'uuid-99', identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } };
    const { linear, sent } = client([new Response('', { status: 429, headers: { 'retry-after': '1' } }), json(created)]);
    let calls = 0;

    const error = (await linear.createIssue({ teamId: 't1', title: 'New' }, () => Promise.resolve(++calls === 1)).catch((e: unknown) => e)) as LinearError;

    expect(error.code).toBe('ACCESS_LAPSED');
    expect(error.mayHaveWritten).toBe(false);
    expect(calls).toBe(2);
    expect(sent).toHaveLength(1);
  });

  it('passes on the reason of a check that refuses the retry of a rate-limited write, and sends no second request', async () => {
    const { linear, sent } = client([new Response('', { status: 429, headers: { 'retry-after': '1' } }), json({ data: { issueUpdate: { success: true } } })]);
    const refusal = new Error('left the team');
    let calls = 0;

    const error = await linear
      .updateIssue('uuid-1', { stateId: 's2' }, () => (++calls === 1 ? Promise.resolve(true) : Promise.reject(refusal)))
      .catch((e: unknown) => e);

    expect(error).toBe(refusal);
    expect(sent).toHaveLength(1);
  });

  const ID = '7f3c1b52-4a0e-4d7e-9a53-0c6f2e8b1d11';

  it('sends a create under the given id and, when the answer is lost, finds the issue by that id', async () => {
    const { linear, sent } = client([new Error('socket hang up'), json({ data: { issue: { ...ISSUE, id: ID } } })]);

    expect(await linear.createIssue({ id: ID, teamId: 't1', title: 'New' })).toEqual({ id: ID, identifier: 'OPS-12', url: 'https://linear.app/x/issue/OPS-12', found: 'lost' });

    expect(sent.map((s) => s.variables)).toEqual([{ input: { id: ID, teamId: 't1', title: 'New' } }, { id: ID }]);
  });

  it('answers a create Linear refuses for an id it already holds with the issue that has the id', async () => {
    const { linear } = client([json({ errors: [{ message: 'conflict on insert', extensions: { code: 'INPUT_ERROR' } }] }), json({ data: { issue: { ...ISSUE, id: ID } } })]);

    expect(await linear.createIssue({ id: ID, teamId: 't1', title: 'New' })).toMatchObject({ identifier: 'OPS-12', found: 'refused' });
  });

  it('keeps a lost create unconfirmed when its id is not found, and never sends it again', async () => {
    const { linear, sent } = client([new Error('socket hang up'), json({ data: { issue: null } })]);

    const error = (await linear.createIssue({ id: ID, teamId: 't1', title: 'New' }).catch((e: unknown) => e)) as LinearError;

    expect(error.code).toBe('NETWORK');
    expect(error.mayHaveWritten).toBe(true);
    expect(sent.filter((s) => s.query.includes('issueCreate'))).toHaveLength(1);
  });

  it('pages through comments, keeps the newest limit oldest first, marks the viewer’s own and drops e-mail-shaped names', async () => {
    const node = (id: string, body: string, at: string, user: { id: string; name: string }) => ({ id, body, createdAt: `2026-11-07T${at}:00.000Z`, user });
    const page = (nodes: unknown[], next: string | null) => ({
      data: {
        viewer: { id: 'v1' },
        issue: { comments: { nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } } },
      },
    });
    const { linear, sent } = client([
      json(page([node('c4', 'four', '13:00', { id: 'v1', name: 'RaisBobo' }), node('c3', 'three', '12:00', { id: 'u2', name: 'bek@uzsu.example' })], 'cur-1')),
      json(page([node('c2', 'two', '11:00', { id: 'v1', name: 'RaisBobo' }), node('c1', 'one', '10:00', { id: 'u1', name: 'Bek N.' })], null)),
    ]);

    expect(await linear.listComments('issue-1', 3)).toEqual([
      { id: 'c2', body: 'two', createdAt: '2026-11-07T11:00:00.000Z', authorName: 'RaisBobo', own: true },
      { id: 'c3', body: 'three', createdAt: '2026-11-07T12:00:00.000Z', authorName: null, own: false },
      { id: 'c4', body: 'four', createdAt: '2026-11-07T13:00:00.000Z', authorName: 'RaisBobo', own: true },
    ]);
    expect(sent.map((request) => request.variables)).toEqual([
      { id: 'issue-1', first: 100, after: null },
      { id: 'issue-1', first: 100, after: 'cur-1' },
    ]);
  });

  it('sends a comment under the given id, and a lost answer succeeds only when that id is found on the same task', async () => {
    const found = client([new Error('socket hang up'), json({ data: { comment: { id: ID, issue: { id: 'uuid-1' } } } })]);
    expect(await found.linear.addComment('uuid-1', 'hi', undefined, ID)).toBe('lost');
    expect(found.sent.map((s) => s.variables)).toEqual([{ input: { id: ID, issueId: 'uuid-1', body: 'hi' } }, { id: ID }]);

    for (const comment of [null, { id: ID, issue: { id: 'uuid-2' } }]) {
      const missing = client([new Error('socket hang up'), json({ data: { comment } })]);
      await expect(missing.linear.addComment('uuid-1', 'hi', undefined, ID)).rejects.toMatchObject({ code: 'NETWORK', mayHaveWritten: true });
    }
  });

  const NOT_FOUND = { errors: [{ message: 'Entity not found: Issue', extensions: { code: 'INPUT_ERROR' } }] };
  const REFUSED = { errors: [{ message: 'conflict on insert', extensions: { code: 'INPUT_ERROR' } }] };
  const createError = async (answers: (Response | Error)[]): Promise<LinearError> =>
    (await client(answers).linear.createIssue({ id: ID, teamId: 't1', title: 'New' }).catch((e: unknown) => e)) as LinearError;

  it.each([
    ['the network', () => new Error('socket hang up')],
    ['an HTTP 500', () => json({}, 500)],
    ['a refused key', () => json({}, 401)],
    ['an answer in another shape', () => json({ data: { issue: { id: 'other' } } })],
  ])('reports a refused create as possibly written when the lookup of its id fails with %s', async (_name, lookup) => {
    const error = await createError([json(REFUSED), lookup()]);

    expect({ code: error.code, mayHaveWritten: error.mayHaveWritten, notLanded: error.notLanded }).toEqual({ code: 'INPUT_ERROR', mayHaveWritten: true, notLanded: false });
  });

  it.each([
    ['an HTTP 401', () => json({}, 401), 'UNAUTHORIZED'],
    ['a permission error', () => json({ errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }] }), 'FORBIDDEN'],
  ])('keeps a create refused with %s a refusal that leaves its id open when the lookup is refused too', async (_name, refusal, code) => {
    const error = await createError([refusal(), refusal()]);

    expect({ code: error.code, mayHaveWritten: error.mayHaveWritten, notLanded: error.notLanded }).toEqual({ code, mayHaveWritten: false, notLanded: false });
  });

  it('reports a refused comment as possibly written when the lookup of its id fails', async () => {
    const { linear } = client([json(REFUSED), new Error('socket hang up')]);

    await expect(linear.addComment('uuid-1', 'hi', undefined, ID)).rejects.toMatchObject({ code: 'INPUT_ERROR', mayHaveWritten: true, notLanded: false });
  });

  it.each([
    ['answers that no such issue exists', NOT_FOUND],
    ['answers with no issue', { data: { issue: null } }],
    ['shows the issue in the trash', { data: { issue: { ...ISSUE, id: ID, trashed: true } } }],
  ])('keeps a refused create a refusal, with nothing under its id, when the lookup %s', async (_name, lookup) => {
    const error = await createError([json(REFUSED), json(lookup)]);

    expect({ code: error.code, mayHaveWritten: error.mayHaveWritten, notLanded: error.notLanded }).toEqual({ code: 'INPUT_ERROR', mayHaveWritten: false, notLanded: true });
  });

  it('keeps a lost create unconfirmed, never as absent, when the lookup answers that no such issue exists', async () => {
    const error = await createError([new Error('socket hang up'), json(NOT_FOUND)]);

    expect({ code: error.code, mayHaveWritten: error.mayHaveWritten, notLanded: error.notLanded }).toEqual({ code: 'NETWORK', mayHaveWritten: true, notLanded: false });
  });

  it('sends nothing, looks nothing up and stays a lapse when access ended before the first send', async () => {
    const { linear, sent } = client([]);

    await expect(linear.createIssue({ id: ID, teamId: 't1', title: 'New' }, () => Promise.resolve(false))).rejects.toMatchObject({ code: 'ACCESS_LAPSED', mayHaveWritten: false, notLanded: false });

    expect(sent).toEqual([]);
  });

  it('marks an issue create answered without a success flag as possibly written', async () => {
    const { linear } = client([json({ data: { issueCreate: {} } })]);

    const error = (await linear.createIssue({ teamId: 't1', title: 'New' }, () => Promise.resolve(true)).catch((e: unknown) => e)) as LinearError;

    expect(error.code).toBe('BAD_RESPONSE');
    expect(error.mayHaveWritten).toBe(true);
  });

  it('marks a confirmed issue create whose issue fields are missing as possibly written', async () => {
    const { linear } = client([json({ data: { issueCreate: { success: true } } })]);

    const error = (await linear.createIssue({ teamId: 't1', title: 'New' }, () => Promise.resolve(true)).catch((e: unknown) => e)) as LinearError;

    expect(error.code).toBe('BAD_RESPONSE');
    expect(error.mayHaveWritten).toBe(true);
  });

  it('waits out one rate limit, and never puts the key into an error or a log', async () => {
    const { linear, logs } = client([new Response('', { status: 429, headers: { 'retry-after': '1' } }), json({ data: { teams: { nodes: [] } } })]);
    expect(await linear.listTeams()).toEqual([]);

    const failing = client([new Error(`connect failed with ${KEY}`)]);
    const error = (await failing.linear.viewer().catch((e: unknown) => e)) as LinearError;
    expect(error).toBeInstanceOf(LinearError);
    expect(error.code).toBe('NETWORK');
    expect(error.message).not.toContain(KEY);
    expect([...logs, ...failing.logs].join('')).not.toContain(KEY);
  });

  it('lists active users page by page with the cursor and skips deactivated and malformed ones', async () => {
    const { linear, sent } = client([
      json({
        data: {
          users: {
            nodes: [
              { id: 'u1', name: 'Amina K.', email: 'amina@uzsu.example', active: true },
              { id: 'u2', name: 'Gone', email: 'gone@uzsu.example', active: false },
              { id: 'u3', name: 'No Email' },
            ],
            pageInfo: { hasNextPage: true, endCursor: 'c1' },
          },
        },
      }),
      json({ data: { users: { nodes: [{ id: 'u4', name: 'Bek N.', email: 'bek@uzsu.example', active: true }], pageInfo: { hasNextPage: false, endCursor: null } } } }),
    ]);

    expect(await linear.listUsers()).toEqual([
      { id: 'u1', name: 'Amina K.', email: 'amina@uzsu.example' },
      { id: 'u4', name: 'Bek N.', email: 'bek@uzsu.example' },
    ]);
    expect(sent.map((request) => request.variables)).toEqual([{ after: null }, { after: 'c1' }]);
  });
  it('lists the members of a team without the deactivated ones and tells which are applications', async () => {
    const nodes = [
      { id: 'u1', name: 'Amina K.', email: 'amina@uzsu.example', active: true, app: false },
      { id: 'u2', name: 'Gone', email: 'gone@uzsu.example', active: false, app: false },
      { id: 'u3', name: 'Deploy Bot', email: 'bot@apps.example', active: true, app: true },
    ];
    const { linear, sent } = client([json({ data: { team: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } })]);

    expect(await linear.teamMembers('t1')).toEqual([
      { id: 'u1', name: 'Amina K.', email: 'amina@uzsu.example' },
      { id: 'u3', name: 'Deploy Bot', email: 'bot@apps.example', app: true },
    ]);
    expect(sent[0]!.query).toContain('active app');
  });

  it('adds a user to a team only when they are not a member, and sends the membership input', async () => {
    const empty = { data: { team: { members: { nodes: [{ id: 'u1', name: 'A', email: 'a@example.test', active: true }], pageInfo: { hasNextPage: false, endCursor: null } } } } };
    const { linear, sent } = client([json(empty), json(empty), json({ data: { teamMembershipCreate: { success: true } } })]);

    expect(await linear.addTeamMember('t1', 'u1')).toBe('already');
    expect(await linear.addTeamMember('t1', 'u2')).toBe('added');
    expect(sent.map((request) => request.variables)).toEqual([{ id: 't1', after: null }, { id: 't1', after: null }, { input: { teamId: 't1', userId: 'u2' } }]);
    expect(sent[2]!.query).toContain('teamMembershipCreate');
  });

  it('adds a project member by sending the whole member list, confirms it by a read-back, and reports an existing member without a mutation', async () => {
    const page = (nodes: { id: string; name: string }[]) => json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const before = [{ id: 'u1', name: 'Dilnoza R.' }, { id: 'u2', name: 'Timur S.' }];
    const { linear, sent } = client([page(before), json({ data: { projectUpdate: { success: true } } }), page([...before, { id: 'u3', name: 'Laylo Q.' }]), page(before)]);

    expect(await linear.addProjectMember('p1', 'u3')).toEqual({ outcome: 'added', dropped: [] });
    expect(await linear.addProjectMember('p1', 'u2')).toEqual({ outcome: 'already', dropped: [] });
    expect(sent[1]!.variables).toEqual({ id: 'p1', input: { memberIds: ['u1', 'u2', 'u3'] } });
    expect(sent[2]!.variables).toEqual({ id: 'p1', after: null });
    expect(sent).toHaveLength(4);
  });

  it('reports a member missing from the read-back as dropped, and fails when the read-back lacks the added user', async () => {
    const page = (nodes: { id: string; name: string }[]) => json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const ok = () => json({ data: { projectUpdate: { success: true } } });
    const before = [{ id: 'u1', name: 'Dilnoza R.' }, { id: 'u2', name: 'Timur S.' }];
    const { linear } = client([page(before), ok(), page([{ id: 'u1', name: 'Dilnoza R.' }, { id: 'u3', name: 'Laylo Q.' }]), page(before), ok(), page(before)]);

    expect(await linear.addProjectMember('p1', 'u3')).toEqual({ outcome: 'added', dropped: ['Timur S.'] });
    const error = await linear.addProjectMember('p1', 'u3').catch((e: unknown) => e as LinearError);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as LinearError).code).toBe('NOT_CONFIRMED');
    expect((error as LinearError).mayHaveWritten).toBe(true);
  });

  it('sends nothing for a team add when authorize answers false', async () => {
    const empty = { data: { team: { members: { nodes: [{ id: 'u1', name: 'A', email: 'a@example.test', active: true }], pageInfo: { hasNextPage: false, endCursor: null } } } } };
    const { linear, sent } = client([json(empty), json({ data: { teamMembershipCreate: { success: true } } })]);

    const error = (await linear.addTeamMember('t1', 'u2', () => Promise.resolve(false)).catch((e: unknown) => e)) as LinearError;
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(error.mayHaveWritten).toBe(false);
    expect(sent).toEqual([]);
  });

  it('marks a team add as possibly written when the reply after the send is malformed or an HTTP 5xx', async () => {
    const members = () => json({ data: { team: { members: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const { linear } = client([members(), json({ errors: 'boom', data: null }), members(), json({ errors: [null] }), members(), json({ errors: [[]] }), members(), json({ errors: [{}] }), members(), json({ errors: [{ extensions: { code: 'RATELIMITED' } }] }, 503)]);

    for (let i = 0; i < 5; i += 1) {
      const error = (await linear.addTeamMember('t1', 'u2', () => Promise.resolve(true)).catch((e: unknown) => e)) as LinearError;
      expect(error).toBeInstanceOf(LinearError);
      expect(error.mayHaveWritten).toBe(true);
    }
  });

  it('sends no project write when access is lost while the member list is read', async () => {
    const a = { id: 'u1', name: 'Dilnoza R.' };
    const c = { id: 'u3', name: 'Laylo Q.' };
    let lost = false;
    const page = (nodes: { id: string; name: string }[]) => () => {
      lost = true;
      return json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    };
    const { linear, sent } = client([page([a]), json({ data: { projectUpdate: { success: true } } }), page([a, c])]);

    const error = (await linear.addProjectMember('p1', 'u3', () => Promise.resolve(!lost)).catch((e: unknown) => e)) as LinearError;
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(sent.map((request) => request.query.includes('projectUpdate'))).toEqual([false]);
  });

  it('ends a team add as lapsed when access is lost while the read finds the user in the team already', async () => {
    let lost = false;
    const members = () => {
      lost = true;
      return json({ data: { team: { members: { nodes: [{ id: 'u2', name: 'B', email: 'b@example.test', active: true }], pageInfo: { hasNextPage: false, endCursor: null } } } } });
    };
    const { linear, sent } = client([members]);

    const result = (await linear.addTeamMember('t1', 'u2', () => Promise.resolve(!lost)).catch((e: unknown) => e)) as LinearError;
    expect(result).toBeInstanceOf(LinearError);
    expect(result.code).toBe('ACCESS_LAPSED');
    expect(sent).toHaveLength(1);
  });

  it('ends a project add as lapsed when access is lost while the read finds the user in the project already', async () => {
    let lost = false;
    const members = () => {
      lost = true;
      return json({ data: { project: { members: { nodes: [{ id: 'u1', name: 'Dilnoza R.' }, { id: 'u3', name: 'Laylo Q.' }], pageInfo: { hasNextPage: false, endCursor: null } } } } });
    };
    const { linear, sent } = client([members]);

    const result = (await linear.addProjectMember('p1', 'u3', () => Promise.resolve(!lost)).catch((e: unknown) => e)) as LinearError;
    expect(result).toBeInstanceOf(LinearError);
    expect(result.code).toBe('ACCESS_LAPSED');
    expect(sent).toHaveLength(1);
  });

  it('reads no member list and sends no project write when authorize answers false', async () => {
    const page = (nodes: { id: string; name: string }[]) => json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const { linear, sent } = client([page([{ id: 'u1', name: 'Dilnoza R.' }]), json({ data: { projectUpdate: { success: true } } })]);

    const error = (await linear.addProjectMember('p1', 'u3', () => Promise.resolve(false)).catch((e: unknown) => e)) as LinearError;
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(sent).toEqual([]);
  });

  it('ends a project add as lapsed when authorize answers false, even for a user who is a member already', async () => {
    const page = (nodes: { id: string; name: string }[]) => json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const { linear } = client([page([{ id: 'u1', name: 'Dilnoza R.' }, { id: 'u3', name: 'Laylo Q.' }])]);

    const result = await linear.addProjectMember('p1', 'u3', () => Promise.resolve(false)).catch((e: unknown) => e);
    expect(result).toBeInstanceOf(LinearError);
    expect((result as LinearError).code).toBe('ACCESS_LAPSED');
  });

  it('writes the member list read after the exec check, so a member removed while the check runs stays removed', async () => {
    const a = { id: 'u1', name: 'Dilnoza R.' };
    const b = { id: 'u2', name: 'Timur S.' };
    const c = { id: 'u3', name: 'Laylo Q.' };
    // The project as Linear holds it at the moment each request arrives.
    let members = [a, b];
    const page = () => json({ data: { project: { members: { nodes: members, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const write = () => {
      members = [...members, c];
      return json({ data: { projectUpdate: { success: true } } });
    };
    const { linear, sent } = client([page, write, page]);
    // Someone removes Timur in Linear while the exec check is still running.
    const authorize = (): Promise<boolean> => {
      members = [a];
      return Promise.resolve(true);
    };

    expect(await linear.addProjectMember('p1', 'u3', authorize)).toEqual({ outcome: 'added', dropped: [] });
    expect(sent.find((request) => request.query.includes('projectUpdate'))!.variables).toEqual({ id: 'p1', input: { memberIds: ['u1', 'u3'] } });
  });

  it('writes the member list read after a rate-limit wait, so a member removed meanwhile stays removed', async () => {
    const page = (nodes: { id: string; name: string }[]) => json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const a = { id: 'u1', name: 'Dilnoza R.' };
    const b = { id: 'u2', name: 'Timur S.' };
    const c = { id: 'u3', name: 'Laylo Q.' };
    const { linear, sent } = client([page([a, b]), new Response('', { status: 429, headers: { 'retry-after': '1' } }), page([a]), json({ data: { projectUpdate: { success: true } } }), page([a, c])]);

    expect(await linear.addProjectMember('p1', 'u3')).toEqual({ outcome: 'added', dropped: [] });
    expect(sent[3]!.variables).toEqual({ id: 'p1', input: { memberIds: ['u1', 'u3'] } });
  });

  it('runs two adds to one project one after another, so the second reads the list the first wrote', async () => {
    const page = (nodes: { id: string; name: string }[]) => json({ data: { project: { members: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } });
    const ok = () => json({ data: { projectUpdate: { success: true } } });
    const a = { id: 'u1', name: 'Dilnoza R.' };
    const b = { id: 'u2', name: 'Timur S.' };
    const c = { id: 'u3', name: 'Laylo Q.' };
    const { linear, sent } = client([page([a]), ok(), page([a, b]), page([a, b]), ok(), page([a, b, c])]);

    const results = await Promise.all([linear.addProjectMember('p1', 'u2'), linear.addProjectMember('p1', 'u3')]);
    expect(results).toEqual([{ outcome: 'added', dropped: [] }, { outcome: 'added', dropped: [] }]);
    expect(sent.map((request) => request.query.includes('projectUpdate'))).toEqual([false, true, false, false, true, false]);
    expect(sent[4]!.variables).toEqual({ id: 'p1', input: { memberIds: ['u1', 'u2', 'u3'] } });
  });

  it('sends a workspace invite with the role and team after checking the address, and maps a permission refusal to FORBIDDEN without its text', async () => {
    const address = 'new' + '@' + 'example.test';
    const noUser = json({ data: { users: { nodes: [] } } });
    const noInvite = json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    const { linear, sent } = client([
      noInvite,
      noUser,
      json({ data: { organizationInviteCreate: { success: true } } }),
      json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }),
      json({ data: { users: { nodes: [] } } }),
      json({ data: { organization: { subscription: { id: 's1' }, trialEndsAt: null } } }),
      json({ errors: [{ message: 'Forbidden: you need admin access to invite users', extensions: { code: 'FORBIDDEN' } }], data: null }),
    ]);

    expect(await linear.inviteToWorkspace({ email: address, role: 'member', teamId: 't1' })).toBe('invited');
    expect(sent[2]!.variables).toEqual({ input: { email: address, role: 'user', teamIds: ['t1'] } });
    const error = await linear.inviteToWorkspace({ email: address, role: 'guest' }).catch((e: unknown) => e as LinearError);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as LinearError).code).toBe('FORBIDDEN');
    expect((error as LinearError).message).not.toContain('admin access');
    expect(sent[6]!.variables).toEqual({ input: { email: address, role: 'guest' } });
  });

  it('sends no invite when the address has an open invite on a later page or a user, and ignores expired and accepted invites', async () => {
    const address = 'Laylo' + '@' + 'example.test';
    const invite = (email: string, acceptedAt: string | null, expiresAt: string | null) => ({ id: 'i1', email, acceptedAt, expiresAt });
    const { linear, sent } = client([
      json({ data: { organizationInvites: { nodes: [invite(address, null, '2026-11-30T00:00:00.000Z'), invite(address, '2026-11-20T00:00:00.000Z', null)], pageInfo: { hasNextPage: true, endCursor: 'c1' } } } }),
      json({ data: { organizationInvites: { nodes: [invite('laylo' + '@' + 'example.test', null, '2026-12-08T00:00:00.000Z')], pageInfo: { hasNextPage: false, endCursor: null } } } }),
      json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }),
      json({ data: { users: { nodes: [{ id: 'u9', email: 'laylo' + '@' + 'EXAMPLE.test' }] } } }),
    ]);

    expect(await linear.inviteToWorkspace({ email: address, role: 'member' })).toBe('pending');
    expect(sent[1]!.variables).toEqual({ after: 'c1' });
    expect(await linear.inviteToWorkspace({ email: address, role: 'member' })).toBe('existing');
    expect(sent.some((request) => request.query.includes('organizationInviteCreate'))).toBe(false);
    expect(sent).toHaveLength(4);
  });

  it('sends an admin invite only where Linear itself says the plan is Free', async () => {
    const address = 'new' + '@' + 'example.test';
    const plan = async (organization: unknown) => {
      const { linear, sent } = client([
        json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }),
        json({ data: { users: { nodes: [] } } }),
        json({ data: { organization } }),
        json({ data: { organizationInviteCreate: { success: true } } }),
      ]);
      const outcome = await linear.inviteToWorkspace({ email: address, role: 'admin' }).catch((e: unknown) => (e as LinearError).code);
      return [outcome, (sent[3]?.variables as { input?: { role?: string } } | undefined)?.input?.role];
    };

    expect([
      await plan({ subscription: null, trialEndsAt: null }),
      await plan({ subscription: null, trialEndsAt: '2020-01-01T00:00:00.000Z' }),
      await plan({ subscription: null, trialEndsAt: '2999-01-01T00:00:00.000Z' }),
      await plan({ subscription: { id: 's1' }, trialEndsAt: null }),
      await plan({ trialEndsAt: null }),
      await plan({ subscription: null, trialEndsAt: 1798000000 }),
      await plan(null),
    ]).toEqual([
      ['invited', 'admin'],
      ['invited', 'admin'],
      ['invited_as_member', 'user'],
      ['invited_as_member', 'user'],
      ['BAD_RESPONSE', undefined],
      ['BAD_RESPONSE', undefined],
      ['BAD_RESPONSE', undefined],
    ]);
  });

  it('reads the plan anew before the retry of an invite, and gives a Free workspace no guest', async () => {
    const start = () => [json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } }), json({ data: { users: { nodes: [] } } })];
    const plan = (subscription: unknown) => json({ data: { organization: { subscription, trialEndsAt: null } } });
    const { linear, sent } = client([...start(), plan(null), new Response('', { status: 429, headers: { 'retry-after': '1' } }), plan({ id: 's1' }), json({ data: { organizationInviteCreate: { success: true } } }), ...start(), plan(null)]);

    expect(await linear.inviteToWorkspace({ email: 'upgraded@example.test', role: 'admin' })).toBe('invited_as_member');
    expect(await linear.inviteToWorkspace({ email: 'visitor@example.test', role: 'guest' }).catch((e: unknown) => (e as LinearError).reason)).toBe('guest_on_free');
    expect(sent.flatMap(({ variables }) => (variables as { input?: { role: string } }).input?.role ?? [])).toEqual(['admin', 'user']);
  });

  it('reconciles an invite whose answer was lost by the same check, and rethrows when no invite is found', async () => {
    const address = 'new' + '@' + 'example.test';
    const noUser = () => json({ data: { users: { nodes: [] } } });
    const invites = (nodes: unknown[]) => json({ data: { organizationInvites: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
    const { linear, sent } = client([
      invites([]),
      noUser(),
      json({}, 502),
      invites([{ id: 'i1', email: address, acceptedAt: null, expiresAt: null }]),
      invites([]),
      noUser(),
      new Error('socket hang up'),
      invites([]),
      noUser(),
    ]);

    expect(await linear.inviteToWorkspace({ email: address, role: 'member' })).toBe('invited');
    const error = await linear.inviteToWorkspace({ email: address, role: 'member' }).catch((e: unknown) => e as LinearError);
    expect((error as LinearError).code).toBe('NETWORK');
    expect(sent.filter((request) => request.query.includes('organizationInviteCreate'))).toHaveLength(2);
    expect(sent).toHaveLength(9);
  });

  it('sends one invite mutation when two presses for one address run together, and sees the first invite in the second check', async () => {
    const address = 'twice' + '@' + 'example.test';
    const noUser = () => json({ data: { users: { nodes: [] } } });
    const invites = (nodes: unknown[]) => json({ data: { organizationInvites: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
    const { linear, sent } = client([
      invites([]),
      noUser(),
      json({ data: { organizationInviteCreate: { success: true } } }),
      invites([{ id: 'i1', email: address, acceptedAt: null, expiresAt: null }]),
    ]);

    const outcomes = await Promise.all([
      linear.inviteToWorkspace({ email: address, role: 'member' }),
      linear.inviteToWorkspace({ email: ' ' + address.toUpperCase(), role: 'member' }),
    ]);

    expect(outcomes).toEqual(['invited', 'pending']);
    expect(sent.filter((request) => request.query.includes('organizationInviteCreate'))).toHaveLength(1);
    expect(sent).toHaveLength(4);
  });

  it('reconciles an invite whose answer arrived unreadable or without a success flag, and keeps an explicit refusal a refusal', async () => {
    const address = 'odd' + '@' + 'example.test';
    const noUser = () => json({ data: { users: { nodes: [] } } });
    const invites = (nodes: unknown[]) => json({ data: { organizationInvites: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
    const open = [{ id: 'i1', email: address, acceptedAt: null, expiresAt: null }];
    const { linear, sent } = client([
      invites([]),
      noUser(),
      new Response('<html>gateway</html>', { status: 200 }),
      invites(open),
      invites([]),
      noUser(),
      json({ data: { organizationInviteCreate: {} } }),
      invites(open),
      invites([]),
      noUser(),
      json({ data: { organizationInviteCreate: {} } }),
      invites([]),
      noUser(),
      invites([]),
      noUser(),
      json({ data: { organizationInviteCreate: { success: false } } }),
    ]);

    expect(await linear.inviteToWorkspace({ email: address, role: 'member' })).toBe('invited');
    expect(await linear.inviteToWorkspace({ email: address, role: 'member' })).toBe('invited');
    const unconfirmed = await linear.inviteToWorkspace({ email: address, role: 'member' }).catch((e: unknown) => e as LinearError);
    expect((unconfirmed as LinearError).code).toBe('BAD_RESPONSE');
    const refused = await linear.inviteToWorkspace({ email: address, role: 'member' }).catch((e: unknown) => e as LinearError);
    expect((refused as LinearError).code).toBe('REJECTED');
    expect(sent.filter((request) => request.query.includes('organizationInviteCreate'))).toHaveLength(4);
    expect(sent).toHaveLength(16);
  });

  it('reads projects with status, lead, teams and percent, filters by status, and reads one with members and milestones', async () => {
    const node = (id: string, name: string, status: string) => ({
      id,
      name,
      url: `https://linear.app/x/project/${id}`,
      targetDate: '2026-12-20',
      progress: 0.456,
      status: { name: status, type: status === 'Done' ? 'completed' : 'started' },
      lead: { name: 'Lead' },
      teams: { pageInfo: { hasNextPage: false }, nodes: [{ id: 't1', key: 'OPS', name: 'Operations' }] },
    });
    const { linear, sent } = client([
      json({ data: { projects: { nodes: [node('p1', 'One', 'In Progress'), node('p2', 'Two', 'Done')], pageInfo: { hasNextPage: false, endCursor: null } } } }),
      json({ data: { project: { ...node('p1', 'One', 'In Progress'), description: 'Text', members: { nodes: [{ id: 'u1', name: 'A', email: 'a@example.test', active: true }] }, projectMilestones: { nodes: [{ name: 'M1', targetDate: '2026-11-30' }] } } } }),
    ]);

    const projects = await linear.listProjects({ state: 'started', query: 'o', limit: 50 });
    expect(projects.map((project) => [project.name, project.status, project.progress, project.leadName, project.teams[0]!.key])).toEqual([['One', 'In Progress', 46, 'Lead', 'OPS']]);
    expect(sent[0]!.variables).toMatchObject({ filter: { name: { containsIgnoreCase: 'o' } } });
    const detail = await linear.getProject('p1');
    expect(detail).toMatchObject({ description: 'Text', milestones: [{ name: 'M1', targetDate: '2026-11-30' }], members: [{ id: 'u1', name: 'A', active: true }] });
  });

  it('marks a project whose team list has a further page, or no page info, as incomplete', async () => {
    const node = (id: string, teams: unknown) => ({ id, name: id, url: `https://linear.app/x/project/${id}`, targetDate: null, progress: 0, status: { name: 'Planned', type: 'planned' }, lead: null, teams });
    const one = [{ id: 't1', key: 'OPS', name: 'Operations' }];
    const { linear, sent } = client([
      json({ data: { projects: { nodes: [node('whole', { pageInfo: { hasNextPage: false }, nodes: one }), node('cut', { pageInfo: { hasNextPage: true }, nodes: one }), node('blind', { nodes: one })], pageInfo: { hasNextPage: false, endCursor: null } } } }),
    ]);

    const projects = await linear.listProjects({ limit: 50 });
    expect(projects.map((project) => [project.id, project.teamsIncomplete === true])).toEqual([['whole', false], ['cut', true], ['blind', true]]);
    expect(sent[0]!.query).toContain('teams(first: 50) { pageInfo { hasNextPage }');
  });

  it('marks a project whose team node was discarded as incomplete even when hasNextPage is false', async () => {
    const node = (id: string, teams: unknown) => ({ id, name: id, url: `https://linear.app/x/project/${id}`, targetDate: null, progress: 0, status: { name: 'Planned', type: 'planned' }, lead: null, teams });
    const { linear } = client([
      json({ data: { projects: { nodes: [node('torn', { pageInfo: { hasNextPage: false }, nodes: [{ id: 't1', key: 'OPS', name: 'Operations' }, { id: 't2', key: 'IT' }] })], pageInfo: { hasNextPage: false, endCursor: null } } } }),
    ]);

    const [project] = await linear.listProjects({ limit: 50 });
    expect(project!.teams).toHaveLength(1);
    expect(project!.teamsIncomplete).toBe(true);
  });

  it('asks the exec check again before the retry of a rate-limited invite and sends no second mutation', async () => {
    const address = 'retry' + '@' + 'example.test';
    const noUser = () => json({ data: { users: { nodes: [] } } });
    const noInvite = () => json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    const { linear, sent } = client([noInvite(), noUser(), new Response('', { status: 429, headers: { 'retry-after': '1' } }), json({ data: { organizationInviteCreate: { success: true } } })]);
    let calls = 0;
    const error = (await linear.inviteToWorkspace({ email: address, role: 'member', authorize: () => Promise.resolve(++calls <= 2) }).catch((e: unknown) => e)) as LinearError;

    expect(error.code).toBe('ACCESS_LAPSED');
    expect(calls).toBe(3);
    expect(sent.filter((request) => request.query.includes('organizationInviteCreate'))).toHaveLength(1);
  });

  it('sends no invite when access lapses while the invite waits behind another one for the same address', async () => {
    const address = 'queued' + '@' + 'example.test';
    const noUser = () => json({ data: { users: { nodes: [] } } });
    const noInvite = () => json({ data: { organizationInvites: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
    const { linear, sent } = client([noInvite(), noUser(), json({ errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }], data: null }), noInvite(), noUser()]);
    // Access is still there for the first invite and gone by the time the queued one is asked.
    let exec = true;
    const authorize = (): Promise<boolean> => Promise.resolve(exec);
    const first = linear.inviteToWorkspace({ email: address, role: 'member', authorize: () => { exec = false; return Promise.resolve(true); } }).catch((e: unknown) => e as LinearError);
    const second = linear.inviteToWorkspace({ email: address.toUpperCase(), role: 'member', authorize }).catch((e: unknown) => e as LinearError);
    expect(((await first) as LinearError).code).toBe('FORBIDDEN');
    const error = (await second) as LinearError;

    expect(error).toBeInstanceOf(LinearError);
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(sent.filter((request) => request.query.includes('organizationInviteCreate'))).toHaveLength(1);
  });

  const more = (nodes: unknown[], endCursor: string | null = null) => ({ nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } });
  const membership = (n: number) => ({ id: `m${n}`, team: { id: `t${n}`, key: `T${n}`, name: `Team ${n}` } });
  const bek = (memberships: unknown, flags: object = { active: true, app: false }, invites: unknown = more([])) => json({ data: { user: { id: 'u1', name: 'Bek N.', email: 'Bek@uzsu.example', ...flags, teamMemberships: memberships }, organizationInvites: invites } });

  it('reads an account with the memberships of every page, and a suspended one by its address', async () => {
    const { linear, sent } = client([
      bek(more([membership(1)], 'c1')),
      bek(more([membership(2)]), { active: false, app: false }),
      json({ data: { users: { nodes: [{ id: 'u9', email: 'other@uzsu.example' }, { id: 'u1', email: 'Bek@uzsu.example' }] } } }),
      bek(more([]), { active: false, app: false }),
      json({ data: null, errors: [{ message: 'Entity not found: User', extensions: { code: 'INPUT_ERROR' } }] }),
    ]);

    expect(await linear.account('u1')).toEqual({
      id: 'u1',
      name: 'Bek N.',
      email: 'Bek@uzsu.example',
      active: false,
      invited: false,
      inviteOpen: false,
      app: false,
      memberships: [
        { id: 'm1', team: { id: 't1', key: 'T1', name: 'Team 1' } },
        { id: 'm2', team: { id: 't2', key: 'T2', name: 'Team 2' } },
      ],
    });
    expect(await linear.accountByEmail('BEK@uzsu.example')).toMatchObject({ id: 'u1', active: false, memberships: [] });
    expect(await linear.account('nobody')).toBeNull();
    expect(sent.map(({ variables }) => variables)).toEqual([{ id: 'u1', after: null }, { id: 'u1', after: 'c1' }, { email: 'bek@uzsu.example' }, { id: 'u1', after: null }, { id: 'nobody', after: null }]);
    expect(sent[2]!.query).toContain('includeDisabled: true');
  });

  it.each([
    ['a team left out of a membership', more([membership(1), { id: 'm2' }]), {}],
    ['no word on further pages', { nodes: [membership(1)] }, {}],
    ['a further page without its cursor', { nodes: [membership(1)], pageInfo: { hasNextPage: true, endCursor: null } }, {}],
    ['no memberships at all', undefined, {}],
    ['no word on whether the account is active', more([membership(1)]), { active: undefined }],
    ['no word on whether it is an application', more([membership(1)]), { app: undefined }],
  ])('fails to read an account whose answer has %s', async (_what, memberships, flags) => {
    const { linear } = client([bek(memberships, { active: true, app: false, ...flags })]);

    await expect(linear.account('u1')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it.each([
    ['an account that is not active and has an open invite as invited', false, {}, true, true],
    ['one that is not active and has accepted its invite as suspended', false, { acceptedAt: '2026-11-01T00:00:00.000Z' }, false, false],
    ['one that is not active and whose invite has expired as invited, with nothing to cancel', false, { expiresAt: '2026-12-01T12:00:00.000Z' }, true, false],
    ['one that is not active where the open invite is for another address as suspended', false, { email: 'other@uzsu.example' }, false, false],
    ['an active one with an open invite as joined', true, {}, false, false],
  ])('reads %s, in one request', async (_what, active, fields, invited, inviteOpen) => {
    const { linear, sent } = client([bek(more([membership(1)]), { active, app: false }, more([{ id: 'i1', email: 'bek@UZSU.example', acceptedAt: null, expiresAt: null, ...fields }]))]);

    expect(await linear.account('u1')).toMatchObject({ active, invited, inviteOpen });
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['pending, for one whose invite is open', { expiresAt: '2026-12-01T12:00:00.001Z' }, 'pending'],
    ['invited anew, for one whose invite has expired', { expiresAt: '2026-12-01T12:00:00.000Z' }, 'invited'],
    ['existing, for one who once accepted an invite', { acceptedAt: '2026-11-01T00:00:00.000Z' }, 'existing'],
  ])('answers an invite to an account that is not active with %s', async (_what, fields, outcome) => {
    const invites = json({ data: { organizationInvites: more([{ id: 'i1', email: 'bek@uzsu.example', acceptedAt: null, expiresAt: null, ...fields }]) } });
    const { linear } = client([invites, ...(outcome === 'pending' ? [] : [json({ data: { users: { nodes: [{ id: 'u1', email: 'Bek@uzsu.example', active: false }] } } })]), json({ data: { organizationInviteCreate: { success: true } } })]);

    expect(await linear.inviteToWorkspace({ email: 'bek@uzsu.example', role: 'member' })).toBe(outcome);
  });

  it('looks for the open invite of an account that is not active on every page of invites', async () => {
    const { linear, sent } = client([
      bek(more([membership(1)]), { active: false, app: false }, more([{ id: 'i1', email: 'other@uzsu.example', acceptedAt: null, expiresAt: null }], 'i-page-2')),
      json({ data: { organizationInvites: more([{ id: 'i2', email: 'bek@uzsu.example', acceptedAt: null, expiresAt: null }]) } }),
    ]);

    expect(await linear.account('u1')).toMatchObject({ active: false, invited: true });
    expect(sent.map(({ variables }) => variables)).toEqual([{ id: 'u1', after: null }, { after: 'i-page-2' }]);
  });

  it('fails to read an account that is not active when the answer has no invites', async () => {
    const { linear } = client([bek(more([membership(1)]), { active: false, app: false }, null)]);

    await expect(linear.account('u1')).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
  });

  it('refuses to pick one of two accounts with the same address', async () => {
    const { linear } = client([json({ data: { users: { nodes: [{ id: 'u1', email: 'bek@uzsu.example' }, { id: 'u2', email: 'BEK@uzsu.example' }] } } })]);

    const refusal = await linear.accountByEmail('bek@uzsu.example').catch((error: unknown) => error);

    expect(refusal).toMatchObject({ code: 'TWO_ACCOUNTS' });
    // Rais could not tell whom it is about; Linear itself refused nothing.
    expect(refusedByLinear(refusal)).toBe(false);
  });

  it("lists the active accounts of every page with Rais's own id, and takes an account for a person only when Linear says so", async () => {
    const user = (id: string, flags: object) => ({ id, name: id, email: `${id}@uzsu.example`, ...flags });
    const people = (users: unknown) => json({ data: { viewer: { id: 'u-rais' }, users } });
    const { linear } = client([people(more([user('u1', { active: true, app: false }), user('u2', { active: false, app: false })], 'c1')), people(more([user('u3', { active: true, app: true }), user('u4', { active: true })]))]);

    expect(await linear.workspacePeople()).toEqual({
      viewerId: 'u-rais',
      active: [
        { id: 'u1', name: 'u1', email: 'u1@uzsu.example' },
        { id: 'u3', name: 'u3', email: 'u3@uzsu.example', app: true },
        { id: 'u4', name: 'u4', email: 'u4@uzsu.example', app: true },
      ],
    });
  });

  it('finds the open invites of an address on every page, without accepted, expired and foreign ones', async () => {
    const invite = (id: string, fields: object = {}) => ({ id, email: 'New@uzsu.example', acceptedAt: null, expiresAt: null, ...fields });
    const { linear } = client([
      json({ data: { organizationInvites: more([invite('i1', { acceptedAt: '2026-11-01T00:00:00.000Z' }), invite('i2', { expiresAt: '2026-12-01T12:00:00.000Z' }), invite('i3', { email: 'other@uzsu.example' })], 'c1') } }),
      json({ data: { organizationInvites: more([invite('i4', { expiresAt: '2026-12-01T12:00:00.001Z' }), invite('i5')]) } }),
    ]);

    expect(await linear.openInvites('new@UZSU.example')).toEqual([
      { id: 'i4', email: 'New@uzsu.example' },
      { id: 'i5', email: 'New@uzsu.example' },
    ]);
  });

  describe.each([
    ['teamMembershipDelete', (linear: HttpLinearClient, authorize: () => Promise<boolean>) => linear.removeTeamMembership('id-1', authorize)],
    ['userSuspend', (linear: HttpLinearClient, authorize: () => Promise<boolean>) => linear.suspendAccount('id-1', authorize)],
    ['userUnsuspend', (linear: HttpLinearClient, authorize: () => Promise<boolean>) => linear.reactivateAccount('id-1', authorize)],
    ['organizationInviteDelete', (linear: HttpLinearClient, authorize: () => Promise<boolean>) => linear.cancelInvite('id-1', authorize)],
  ] as const)('%s', (mutation, change) => {
    const done = (success: unknown) => json({ data: { [mutation]: { success } } });
    const yes = () => Promise.resolve(true);

    it('is sent once, for the id alone', async () => {
      const { linear, sent } = client([done(true)]);

      await change(linear, yes);

      expect(sent.map(({ query, variables }) => [query, variables])).toEqual([[`mutation ChangeAccess($id: String!) { ${mutation}(id: $id) { success } }`, { id: 'id-1' }]]);
    });

    it('is not sent again after a rate limit when the right has ended meanwhile', async () => {
      const answers = [true, false];
      const { linear, sent } = client([json({}, 429), done(true)]);

      await expect(change(linear, () => Promise.resolve(answers.shift()!))).rejects.toMatchObject({ code: 'ACCESS_LAPSED', mayHaveWritten: false });
      expect(sent).toHaveLength(1);
    });

    it('tells a refusal from a lost answer, and repeats neither', async () => {
      const { linear, sent } = client([done(false), new Error('connection reset'), done(undefined)]);

      await expect(change(linear, yes)).rejects.toMatchObject({ code: 'REJECTED', mayHaveWritten: false });
      await expect(change(linear, yes)).rejects.toMatchObject({ code: 'NETWORK', mayHaveWritten: true });
      await expect(change(linear, yes)).rejects.toMatchObject({ code: 'BAD_RESPONSE', mayHaveWritten: true });
      expect(sent).toHaveLength(3);
    });
  });

  it('lists views with their team, owner and link, keeping only the asked team', async () => {
    const view = (id: string, team: string | null) => ({ id, name: id, description: null, shared: true, slugId: `slug-${id}`, team: team === null ? null : { id: team }, owner: { name: 'Owner' } });
    const { linear } = client([json({ data: { organization: { urlKey: 'example' }, customViews: { nodes: [view('v1', 't1'), view('v2', 't2'), view('v3', null)], pageInfo: { hasNextPage: false, endCursor: null } } } })]);

    expect(await linear.listViews({ teamId: 't1', limit: 50 })).toEqual([
      { id: 'v1', name: 'v1', description: null, ownerName: 'Owner', shared: true, teamId: 't1', url: 'https://linear.app/example/view/slug-v1' },
    ]);
  });
});
