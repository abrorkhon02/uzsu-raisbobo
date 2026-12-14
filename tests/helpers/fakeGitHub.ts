import { GitHubError, type GitHubClient, type GitHubPullRequest } from '../../src/github/types';

/** In-memory GitHub: repositories, their pull requests, branch and latest run. */
export class FakeGitHub implements GitHubClient {
  readonly reads: string[] = [];
  readonly pulls: Record<string, GitHubPullRequest[]> = {};
  readonly branches: Record<string, string> = {};
  readonly conclusions: Record<string, string | null> = {};
  /** Repositories whose every call fails. */
  readonly failing = new Set<string>();

  pullRequests(repo: string): Promise<GitHubPullRequest[]> {
    this.reads.push(`pulls:${repo}`);
    this.check(repo);
    return Promise.resolve(this.pulls[repo] ?? []);
  }

  defaultBranch(repo: string): Promise<string> {
    this.reads.push(`branch:${repo}`);
    this.check(repo);
    return Promise.resolve(this.branches[repo] ?? 'main');
  }

  latestRunConclusion(repo: string): Promise<string | null> {
    this.reads.push(`runs:${repo}`);
    this.check(repo);
    return Promise.resolve(this.conclusions[repo] ?? null);
  }

  private check(repo: string): void {
    if (this.failing.has(repo)) throw new GitHubError('GitHub answered HTTP 404', 404);
  }
}
