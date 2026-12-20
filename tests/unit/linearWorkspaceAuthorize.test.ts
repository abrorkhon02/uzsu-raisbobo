import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { HttpLinearClient } from '../../src/linear/http';
import type { LinearError } from '../../src/linear/types';
import { WorkspaceLinearClient } from '../../src/linear/workspaces';
import { createLogger } from '../../src/logger';

/** A workspace client over the real HTTP client with a stubbed fetch that records every request and answers success. */
function composite() {
  const sent: string[] = [];
  const logger = createLogger('trace', new Writable({ write: (_chunk, _encoding, done) => done() }));
  const fetchStub = (_url: unknown, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(init?.body as string) as { query: string };
    sent.push(body.query);
    const data = { issueCreate: { success: true, issue: { id: 'u1', identifier: 'IT-1', url: 'https://linear.app/x/issue/IT-1' } }, issueUpdate: { success: true }, commentCreate: { success: true } };
    return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  const http = new HttpLinearClient({ apiKey: 'lin_api_test_key_not_real', logger, fetch: fetchStub, sleep: () => Promise.resolve(), now: () => new Date('2026-12-01T12:00:00.000Z') });
  return { linear: new WorkspaceLinearClient([{ label: 'IT', client: http }]), sent };
}

const lapsed = (): Promise<boolean> => Promise.resolve(false);

describe('WorkspaceLinearClient authorize', () => {
  it('sends no create and ends as ACCESS_LAPSED when authorize answers false', async () => {
    const { linear, sent } = composite();
    const error = (await linear.createIssue({ teamId: 'IT:team-1', title: 'Book the hall' }, lapsed).catch((e: unknown) => e)) as LinearError;
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(sent).toEqual([]);
  });

  it('sends no update and ends as ACCESS_LAPSED when authorize answers false', async () => {
    const { linear, sent } = composite();
    const error = (await linear.updateIssue('IT:issue-1', { title: 'New title' }, lapsed).catch((e: unknown) => e)) as LinearError;
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(sent).toEqual([]);
  });

  it('sends no comment and ends as ACCESS_LAPSED when authorize answers false', async () => {
    const { linear, sent } = composite();
    const error = (await linear.addComment('IT:issue-1', 'Hello', lapsed).catch((e: unknown) => e)) as LinearError;
    expect(error.code).toBe('ACCESS_LAPSED');
    expect(sent).toEqual([]);
  });

  it('sends the write when authorize answers true', async () => {
    const { linear, sent } = composite();
    await linear.addComment('IT:issue-1', 'Hello', () => Promise.resolve(true));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('commentCreate');
  });
});
