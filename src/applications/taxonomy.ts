// Keys and labels of the application form of the Verify platform. Copied
// from libs/shared/applications.taxonomy.ts of uzsu-verifier-app (BRANCHES
// and TEAMS_AND_POSITIONS); Verify stores the keys in the `branch` and `team`
// columns and the position label in `position`.

export const BRANCH_LABELS = {
  germany: 'UzSU Germany',
  uk: 'UzSU UK',
} as const;

export const TEAM_LABELS = {
  leadership: 'Leadership',
  operations: 'Operations',
  infocom: 'InfoCom',
  finance_cooperation: 'Finance & Cooperation',
  it: 'IT',
} as const;

export type BranchKey = keyof typeof BRANCH_LABELS;
export type TeamKey = keyof typeof TEAM_LABELS;

export const BRANCH_KEYS = Object.keys(BRANCH_LABELS) as [BranchKey, ...BranchKey[]];
export const TEAM_KEYS = Object.keys(TEAM_LABELS) as [TeamKey, ...TeamKey[]];

export function branchLabel(key: string): string | undefined {
  return Object.hasOwn(BRANCH_LABELS, key) ? BRANCH_LABELS[key as BranchKey] : undefined;
}

export function teamLabel(key: string): string | undefined {
  return Object.hasOwn(TEAM_LABELS, key) ? TEAM_LABELS[key as TeamKey] : undefined;
}
