// Who may summarise which group chat, and where the summary may appear.
// This file is the only owner of the rule; callers pass request-time data
// and never cache the result.

import type { STRUCTURE_ROLE_BRANCHES, STRUCTURE_ROLE_LEVELS, STRUCTURE_ROLE_TEAMS } from '../structure/roles.js';

export type SummaryBranch = (typeof STRUCTURE_ROLE_BRANCHES)[number];
export type SummaryTeam = (typeof STRUCTURE_ROLE_TEAMS)[number];
export type SummaryLevel = (typeof STRUCTURE_ROLE_LEVELS)[number];

export interface AskerRole {
  branch: SummaryBranch;
  team: SummaryTeam;
  level: SummaryLevel;
  /** The role as written on the Structure page, e.g. "Deputy Secretary-General". */
  role: string;
  toConfirm: boolean;
}

export interface SummaryAsker {
  roles: readonly AskerRole[];
  /** Chat ids where the asker has a current `member` membership row. */
  memberOf: ReadonlySet<number>;
}

export interface SummaryTarget {
  chatId: number;
  branch?: SummaryBranch;
  team?: SummaryTeam;
}

export type SummaryScope = { allowed: true } | { allowed: false; reason: 'untagged' | 'no_role' | 'out_of_scope' };

const SEC_GEN_OR_DEPUTY = /secretary|sec(?:\.|retary)?[\s-]*gen|deputy/i;

function roleGrants(role: AskerRole, target: Required<SummaryTarget>): boolean {
  if (role.toConfirm || role.level === 'head-of-office' || role.level === 'officer') return false;
  if (role.level === 'chairperson') return true;
  if (role.branch === 'Global') return role.level === 'executive' && role.team === target.team;
  if (role.branch !== target.branch) return false;
  if (role.level === 'branch-leadership' && SEC_GEN_OR_DEPUTY.test(role.role)) return true;
  return role.team === target.team;
}

export function summaryScope(asker: SummaryAsker, target: SummaryTarget): SummaryScope {
  if (asker.roles.length === 0) return { allowed: false, reason: 'no_role' };
  if (asker.roles.some((role) => !role.toConfirm && role.level === 'chairperson')) return { allowed: true };
  if (target.branch === undefined || target.team === undefined) return { allowed: false, reason: 'untagged' };
  const tagged = { chatId: target.chatId, branch: target.branch, team: target.team };
  if (asker.roles.some((role) => roleGrants(role, tagged))) return { allowed: true };
  if (asker.memberOf.has(target.chatId)) return { allowed: true };
  return { allowed: false, reason: 'out_of_scope' };
}

/**
 * A summary appears in the chat where it was asked only when that chat is the
 * asker's private chat or the summarised chat itself; everywhere else it goes
 * to the asker privately, so a group never reads a chat its members may not.
 */
export function summaryPlacement(input: { currentChatId: number; askerId: number; targetChatId: number }): 'here' | 'private' {
  if (input.currentChatId === input.askerId || input.currentChatId === input.targetChatId) return 'here';
  return 'private';
}
