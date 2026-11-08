import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { HttpLinearClient } from '../../src/linear/http';
import { LinearError } from '../../src/linear/types';
import { createLogger } from '../../src/logger';

const KEY = 'lin_api_test_key_not_real';

interface Sent {
  query: string;
  variables: Record<string, unknown>;
  authorization: string;
}

function client(answers: (Response | Error)[]) {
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
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const linear = new HttpLinearClient({ apiKey: KEY, logger, fetch: fetchStub, sleep: () => Promise.resolve() });
  return { linear, sent, logs };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ISSUE = {
  id: 'uuid-1',
  identifier: 'OPS-12',
  title: 'Book the hall',
  url: 'https://linear.app/x/issue/OPS-12',
  dueDate: '2026-11-20',
  team: { id: 't1', key: 'OPS', name: 'Operations' },
  state: { id: 's1', name: 'Todo', type: 'unstarted', position: 1 },
  assignee: null,
  description: 'Ask first.',
  trashed: false,
  archivedAt: null,
};

describe('HttpLinearClient', () => {
  it('sends the bare key and maps an issue', async () => {
    const { linear, sent } = client([json({ data: { issue: ISSUE } })]);

    const issue = await linear.getIssue('OPS-12');

    expect(sent[0]!.authorization).toBe(KEY);
    expect(sent[0]!.variables).toEqual({ id: 'OPS-12' });
    expect(issue).toMatchObject({ identifier: 'OPS-12', team: { key: 'OPS' }, assigneeId: null, description: 'Ask first.' });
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

    await linear.listIssues({ assigneeId: 'u1', teamId: 't1', openOnly: true, dueOnOrBefore: '2026-11-15', first: 50 });
    await linear.listIssues({ unassigned: true, openOnly: false, first: 10 });

    expect(sent[0]!.variables).toEqual({
      first: 50,
      filter: {
        assignee: { id: { eq: 'u1' } },
        team: { id: { eq: 't1' } },
        state: { type: { nin: ['completed', 'canceled'] } },
        dueDate: { lte: '2026-11-15' },
      },
    });
    expect(sent[1]!.variables).toEqual({ first: 10, filter: { assignee: { null: true } } });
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

  it('creates an issue and comments', async () => {
    const { linear, sent } = client([
      json({ data: { issueCreate: { success: true, issue: { identifier: 'OPS-99', url: 'https://linear.app/x/issue/OPS-99' } } } }),
      json({ data: { commentCreate: { success: true } } }),
    ]);

    expect(await linear.createIssue({ teamId: 't1', title: 'New', dueDate: '2026-12-01' })).toEqual({
      identifier: 'OPS-99',
      url: 'https://linear.app/x/issue/OPS-99',
    });
    await linear.addComment('uuid-1', 'RaisBobo, for Amina:\n\nhi');

    expect(sent[0]!.variables).toEqual({ input: { teamId: 't1', title: 'New', dueDate: '2026-12-01' } });
    expect(sent[1]!.variables).toEqual({ issueId: 'uuid-1', body: 'RaisBobo, for Amina:\n\nhi' });
  });

  it('rejects an unsuccessful mutation', async () => {
    const { linear } = client([json({ data: { issueUpdate: { success: false } } })]);

    await expect(linear.updateIssue('uuid-1', { stateId: 's2' })).rejects.toMatchObject({ code: 'REJECTED' });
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
});
