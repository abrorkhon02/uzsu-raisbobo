/** One open pull request, with the fields the brief reads. */
export interface GitHubPullRequest {
  number: number;
  title: string;
  draft: boolean;
  /** The login of who opened it. */
  author?: string;
  /** ISO instant of creation. */
  createdAt: string;
}

/** The GitHub data the morning brief needs. */
export interface GitHubClient {
  /** Open pull requests of a repository, newest first. */
  pullRequests(repo: string): Promise<GitHubPullRequest[]>;
  /** The repository's default branch. */
  defaultBranch(repo: string): Promise<string>;
  /**
   * The conclusion of the latest workflow run on a branch, or null when the
   * run has no conclusion yet (still queued or running).
   */
  latestRunConclusion(repo: string, branch: string): Promise<string | null>;
}

/** A failed GitHub call. The message carries the status and never the token. */
export class GitHubError extends Error {
  override readonly name = 'GitHubError';
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
