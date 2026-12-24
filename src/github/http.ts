import { GitHubError, type GitHubClient, type GitHubPullRequest } from './types';

export const GITHUB_API = 'https://api.github.com';

const REQUEST_TIMEOUT_MS = 10_000;

export interface HttpGitHubOptions {
  token: string;
  /** Defaults to the global fetch; tests pass a stub. */
  fetch?: typeof fetch;
}

/**
 * GitHub over REST with `fetch`, authenticated with a personal access token.
 * The token travels only in the Authorization header: it is never logged and
 * never put into an error. Every failure names the HTTP status or the
 * unreachable service, nothing else.
 */
export class HttpGitHubClient implements GitHubClient {
  private readonly token: string;
  private readonly fetchImpl: typeof fetch | undefined;

  constructor(options: HttpGitHubOptions) {
    this.token = options.token;
    this.fetchImpl = options.fetch;
  }

  async pullRequests(repo: string): Promise<GitHubPullRequest[]> {
    const body = await this.get<unknown[]>(`${repoPath(repo)}/pulls?state=open&per_page=50`);
    if (!Array.isArray(body)) throw new GitHubError('GitHub sent no pull request list', 200);
    return body.flatMap((entry) => {
      const pull = asObject(entry);
      if (!pull) return [];
      const number = typeof pull.number === 'number' ? pull.number : null;
      const title = typeof pull.title === 'string' ? pull.title : null;
      const createdAt = typeof pull.created_at === 'string' ? pull.created_at : null;
      if (number === null || title === null || createdAt === null) return [];
      const author = asObject(pull.user)?.login;
      return [{ number, title, draft: pull.draft === true, createdAt, ...(typeof author === 'string' ? { author } : {}) }];
    });
  }

  async defaultBranch(repo: string): Promise<string> {
    const body = await this.get<Record<string, unknown>>(repoPath(repo));
    const branch = body.default_branch;
    if (typeof branch !== 'string' || branch.length === 0) {
      throw new GitHubError('GitHub sent no default branch', 200);
    }
    return branch;
  }

  async latestRunConclusion(repo: string, branch: string): Promise<string | null> {
    const body = await this.get<{ workflow_runs?: unknown[] }>(
      `${repoPath(repo)}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=1`,
    );
    const runs = body.workflow_runs;
    const first = Array.isArray(runs) ? asObject(runs[0]) : null;
    const conclusion = first?.conclusion;
    return typeof conclusion === 'string' ? conclusion : null;
  }

  private async get<T>(path: string): Promise<T> {
    const doFetch = this.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await doFetch(`${GITHUB_API}${path}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new GitHubError('GitHub could not be reached', 0);
    }
    if (!response.ok) throw new GitHubError(`GitHub answered HTTP ${response.status}`, response.status);
    try {
      return (await response.json()) as T;
    } catch {
      throw new GitHubError('GitHub sent no JSON', response.status);
    }
  }
}

/** `/repos/<owner>/<name>`, each segment encoded. */
function repoPath(repo: string): string {
  const [owner = '', name = ''] = repo.split('/');
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}
