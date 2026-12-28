import { workspaceCountry, type WorkspaceCountry } from './country';

// Who may invite a person, take one out of a team or a workspace, let them back in, or cancel an open invite. A pure
// decision over facts read before; `./peopleFacts` reads them.

/** Who asks. Everybody but the owner acts in the workspaces of the own country only. */
export type PeopleAsker =
  | { rank: 'owner' }
  | { rank: 'leader'; country: WorkspaceCountry }
  /** The country of the exec's own register entry, null without one or for Global; the ids of the exec's own teams in the workspace of the target. */
  | { rank: 'exec'; country: WorkspaceCountry | null; teamIds: readonly string[] }
  | { rank: 'other' };

/** From low to high. `unknown` stands above an exec: only the owner acts on a person whose rank nobody can prove. */
export const TARGET_RANKS = ['member', 'exec', 'unknown', 'leader', 'owner'] as const;
export type TargetRank = (typeof TARGET_RANKS)[number];

/** The account acted on. Ids compared with each other are all of one form, `<LABEL>:<id>` from a composite client. */
export interface PeopleTarget {
  id: string;
  rank: TargetRank;
  /** The asker's own account. */
  self: boolean;
  /** An installed application, not a person. */
  app: boolean;
  active: boolean;
  /** Not active, with an invite nobody accepted, expired or not: not joined yet, and not suspended either. */
  invited: boolean;
  /** That invite is still open, so it can be canceled. */
  inviteOpen: boolean;
  /** Every team membership of the account in this workspace. */
  memberships: readonly { id: string; teamId: string }[];
}

/** What is read of the target's workspace: Rais's own account, and the active people, applications left out. */
export interface PeoplePlace {
  viewerId: string;
  activeIds: readonly string[];
  /** Whether the person may be in a team Rais cannot see: only the Free plan has no private teams. */
  mayHideTeams: boolean;
}

export type AccountAction = { kind: 'remove'; membershipId: string } | { kind: 'suspend' } | { kind: 'reactivate' };

export type PeopleRequest = { asker: PeopleAsker; workspace: string } & (
  /** A new invite, or adding somebody to a team or a project; `own` when it is the asker's own account, `unsure` when what the person may do is not known now. */
  | { action: { kind: 'invite' }; own: boolean; unsure?: boolean }
  | { action: { kind: 'cancel_invite' }; /** Whether the invite is still open. */ open: boolean }
  /** `target` is null when Linear no longer has the account. */
  | { action: AccountAction; target: PeopleTarget | null; place: PeoplePlace }
);

/** Why an action is refused, one reason each time; the first that holds in the order of `peopleRight`. */
export type PeopleRefusal =
  /** The asker is no exec, or an exec who asks to cancel an invite. */
  | 'not_allowed'
  /** A leader or an exec outside the own country, or an exec without one. */
  | 'other_country'
  /** An exec adding the own account: the own teams decide whom an exec may take out. */
  | 'own_account'
  /** The account, the membership or the open invite is not there any more. */
  | 'gone'
  | 'rais'
  | 'application'
  | 'self'
  | 'owner'
  | 'unknown_rank'
  | 'same_rank'
  | 'higher_rank'
  /** An exec removing from a team that is not the exec's own. */
  | 'foreign_team'
  /** An exec closing or opening a workspace for a person who has no team there or one that is not the exec's own. */
  | 'not_all_own_teams'
  /** The same exec, where a team Rais cannot see may be among the person's. */
  | 'hidden_teams'
  | 'last_team'
  /** Letting somebody back in who has not accepted the invite yet; also the next one, once that invite has expired. */
  | 'not_joined'
  /** Suspending such a person, or ending their last team: the invite is canceled instead. */
  | 'cancel_invite_instead'
  | 'already_suspended'
  | 'already_active'
  | 'last_active';

export type PeopleRight = { allowed: true } | { allowed: false; reason: PeopleRefusal };

/** Whether the asker may do this now: first the asker's reach, then whom it is about, then what it would leave behind. */
export function peopleRight(request: PeopleRequest): PeopleRight {
  const reason = refusal(request);
  return reason === null ? { allowed: true } : { allowed: false, reason };
}

function refusal(request: PeopleRequest): PeopleRefusal | null {
  const { asker, workspace } = request;
  if (asker.rank === 'other') return 'not_allowed';
  if (asker.rank !== 'owner' && (asker.country === null || workspaceCountry(workspace) !== asker.country)) return 'other_country';
  if ('open' in request) {
    if (asker.rank === 'exec') return 'not_allowed';
    return request.open ? null : 'gone';
  }
  if (!('target' in request)) {
    if (asker.rank === 'exec' && request.own) return 'own_account';
    return asker.rank !== 'owner' && request.unsure === true ? 'unknown_rank' : null;
  }
  const { action, target, place } = request;
  if (target === null) return 'gone';
  return protectedTarget(asker, target, place) ?? outsideOwnTeams(asker, action, target, place) ?? wrongState(action, target, place);
}

/** The accounts nobody touches, then the ranks: an asker acts only on a lower one. */
function protectedTarget(asker: PeopleAsker, target: PeopleTarget, place: PeoplePlace): PeopleRefusal | null {
  if (target.id === place.viewerId) return 'rais';
  if (target.app) return 'application';
  if (target.self) return 'self';
  if (target.rank === 'owner') return 'owner';
  if (asker.rank === 'owner') return null;
  if (target.rank === 'unknown') return 'unknown_rank';
  if (target.rank === asker.rank) return 'same_rank';
  return target.rank === 'leader' ? 'higher_rank' : null;
}

/** An exec's reach: the own team for a removal, and for a whole workspace only a person all of whose teams are own ones. */
function outsideOwnTeams(asker: PeopleAsker, action: AccountAction, { memberships }: PeopleTarget, { mayHideTeams }: PeoplePlace): PeopleRefusal | null {
  if (asker.rank !== 'exec') return null;
  const own = new Set(asker.teamIds);
  if (action.kind !== 'remove') {
    if (memberships.length === 0 || !memberships.every(({ teamId }) => own.has(teamId))) return 'not_all_own_teams';
    return mayHideTeams ? 'hidden_teams' : null;
  }
  const membership = memberships.find(({ id }) => id === action.membershipId);
  return membership === undefined || own.has(membership.teamId) ? null : 'foreign_team';
}

function wrongState(action: AccountAction, target: PeopleTarget, place: PeoplePlace): PeopleRefusal | null {
  switch (action.kind) {
    case 'remove':
      if (!target.memberships.some(({ id }) => id === action.membershipId)) return 'gone';
      if (target.memberships.length > 1) return null;
      return target.invited ? notJoined(target) : 'last_team';
    case 'suspend':
      if (target.invited) return notJoined(target);
      if (!target.active) return 'already_suspended';
      return place.activeIds.some((id) => id !== target.id && id !== place.viewerId) ? null : 'last_active';
    case 'reactivate':
      if (target.invited) return 'not_joined';
      return target.active ? 'already_active' : null;
  }
}

const notJoined = ({ inviteOpen }: PeopleTarget): PeopleRefusal => (inviteOpen ? 'cancel_invite_instead' : 'not_joined');
