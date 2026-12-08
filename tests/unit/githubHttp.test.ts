import { describe, expect, it } from 'vitest';
import { GITHUB_API, HttpGitHubClient } from '../../src/github/http';
import { GitHubError } from '../../src/github/types';

const TOKEN = 'ghp_test_token_000000000000';

interface Sent {
  url: string;
  headers: Record<string, string>;
}

function client(answers: (Response | Error)[]) {
  const sent: Sent[] = [];
  const fetchStub = (url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    const next = answers.shift();
    if (!next) return Promise.reject(new Error('no answer'));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { github: new HttpGitHubClient({ token: TOKEN, fetch: fetchStub }), sent };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('HttpGitHubClient', () => {
  it('reads open pull requests with the auth and version headers', async () => {
    const { github, sent } = client([
      json([{ number: 12, title: 'Fix the hall', draft: true, created_at: '2026-10-30T12:00:00Z' }]),
    ]);

    const pulls = await github.pullRequests('owner/repo');

    expect(sent[0]!.url).toBe(`${GITHUB_API}/repos/owner/repo/pulls?state=open&per_page=50`);
    expect(sent[0]!.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    });
    expect(pulls).toEqual([{ number: 12, title: 'Fix the hall', draft: true, createdAt: '2026-10-30T12:00:00Z' }]);
  });

  it('reads the default branch', async () => {
    const { github, sent } = client([json({ default_branch: 'main' })]);

    expect(await github.defaultBranch('owner/repo')).toBe('main');
    expect(sent[0]!.url).toBe(`${GITHUB_API}/repos/owner/repo`);
  });

  it('reads the conclusion of the latest run on a branch', async () => {
    const { github, sent } = client([json({ workflow_runs: [{ conclusion: 'failure' }] })]);

    expect(await github.latestRunConclusion('owner/repo', 'main')).toBe('failure');
    expect(sent[0]!.url).toBe(`${GITHUB_API}/repos/owner/repo/actions/runs?branch=main&per_page=1`);
  });

  it('answers null when the latest run has no conclusion yet', async () => {
    const { github } = client([json({ workflow_runs: [{ conclusion: null }] })]);

    expect(await github.latestRunConclusion('owner/repo', 'main')).toBeNull();
  });

  it('fails on a non-2xx answer with the status only, never the token', async () => {
    const { github } = client([json({ message: 'Bad credentials' }, 401)]);

    let error: unknown;
    try {
      await github.defaultBranch('owner/repo');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(401);
    expect((error as Error).message).toBe('GitHub answered HTTP 401');
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it('reports an unreachable GitHub without leaking the token', async () => {
    const { github } = client([new Error(`connect failed for ${TOKEN}`)]);

    let error: unknown;
    try {
      await github.pullRequests('owner/repo');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(0);
    expect((error as Error).message).toBe('GitHub could not be reached');
    expect((error as Error).message).not.toContain(TOKEN);
  });
});
