import { describe, expect, it } from 'vitest';
import { peopleRight, type AccountAction, type PeopleAsker, type PeoplePlace, type PeopleRefusal, type PeopleTarget } from '../../src/linear/peopleRights';

// Bek, a member of the teams Events and Media, in the workspace DE_OPS with two more active people.

const EVENTS = { id: 'm-events', teamId: 'events' };
const MEDIA = { id: 'm-media', teamId: 'media' };
const BEK: PeopleTarget = { id: 'bek', rank: 'member', self: false, app: false, active: true, invited: false, inviteOpen: false, memberships: [EVENTS, MEDIA] };
const PLACE: PeoplePlace = { mayHideTeams: false, viewerId: 'rais', activeIds: ['bek', 'amina', 'rais'] };

const OWNER: PeopleAsker = { rank: 'owner' };
const LEADER: PeopleAsker = { rank: 'leader', country: 'DE' };
const BOTH: PeopleAsker = { rank: 'exec', country: 'DE', teamIds: ['events', 'media'] };
const EVENTS_ONLY: PeopleAsker = { rank: 'exec', country: 'DE', teamIds: ['events'] };
const NO_COUNTRY: PeopleAsker = { rank: 'exec', country: null, teamIds: ['events', 'media'] };
const OTHER: PeopleAsker = { rank: 'other' };

const REMOVE: AccountAction = { kind: 'remove', membershipId: 'm-events' };
const SUSPEND: AccountAction = { kind: 'suspend' };
const REACTIVATE: AccountAction = { kind: 'reactivate' };
const suspended = { active: false };
const invited = { active: false, invited: true, inviteOpen: true };
const inviteExpired = { ...invited, inviteOpen: false };

type Case = [title: string, asker: PeopleAsker, action: AccountAction, outcome: 'allowed' | PeopleRefusal, target?: Partial<PeopleTarget> | null, workspace?: string, place?: Partial<PeoplePlace>];

const CASES: Case[] = [
  ['the owner suspends a member', OWNER, SUSPEND, 'allowed'],
  ['the owner acts in the other country', OWNER, SUSPEND, 'allowed', {}, 'UK_OPS'],
  ['the owner acts in a workspace of no country', OWNER, REMOVE, 'allowed', {}, 'LAB'],
  ['the owner suspends an exec', OWNER, SUSPEND, 'allowed', { rank: 'exec' }],
  ['the owner suspends a leader', OWNER, SUSPEND, 'allowed', { rank: 'leader' }],
  ['the owner suspends somebody of unknown rank', OWNER, SUSPEND, 'allowed', { rank: 'unknown' }],

  ['a leader suspends a member in the own country', LEADER, SUSPEND, 'allowed'],
  ['a leader suspends an exec in the own country', LEADER, SUSPEND, 'allowed', { rank: 'exec' }],
  ['a leader removes from a team in the own country', LEADER, REMOVE, 'allowed'],
  ['a leader reactivates in the own country', LEADER, REACTIVATE, 'allowed', suspended],
  ['a leader suspends in the other country', LEADER, SUSPEND, 'other_country', {}, 'UK_OPS'],
  ['a leader removes in the other country', LEADER, REMOVE, 'other_country', {}, 'UK_OPS'],
  ['a leader reactivates in the other country', LEADER, REACTIVATE, 'other_country', suspended, 'UK_OPS'],
  ['a leader acts in a workspace of no country', LEADER, SUSPEND, 'other_country', {}, 'LAB'],
  ['a leader acts on another leader', LEADER, SUSPEND, 'same_rank', { rank: 'leader' }],
  ['a leader acts on somebody of unknown rank', LEADER, REMOVE, 'unknown_rank', { rank: 'unknown' }],

  ['an exec removes from the own team', EVENTS_ONLY, REMOVE, 'allowed'],
  ['an exec removes from a foreign team', EVENTS_ONLY, { kind: 'remove', membershipId: 'm-media' }, 'foreign_team'],
  ['an exec suspends a person whose teams are all own', BOTH, SUSPEND, 'allowed'],
  ['an exec suspends a person with one foreign team', EVENTS_ONLY, SUSPEND, 'not_all_own_teams'],
  ['an exec suspends a person without a team', BOTH, SUSPEND, 'not_all_own_teams', { memberships: [] }],
  ['an exec reactivates a person whose teams are all own', BOTH, REACTIVATE, 'allowed', suspended],
  ['an exec reactivates a person with one foreign team', EVENTS_ONLY, REACTIVATE, 'not_all_own_teams', suspended],
  ['an exec removes from the own team in the other country', BOTH, REMOVE, 'other_country', {}, 'UK_OPS'],
  ['an exec suspends in the other country', BOTH, SUSPEND, 'other_country', {}, 'UK_OPS'],
  ['an exec reactivates in the other country', BOTH, REACTIVATE, 'other_country', suspended, 'UK_OPS'],
  ['an exec without a country removes from the own team', NO_COUNTRY, REMOVE, 'other_country'],
  ['an exec without a country acts in a workspace of no country', NO_COUNTRY, REMOVE, 'other_country', {}, 'LAB'],
  ['an exec acts on another exec', BOTH, REMOVE, 'same_rank', { rank: 'exec' }],
  ['an exec acts on a leader', BOTH, REMOVE, 'higher_rank', { rank: 'leader' }],
  ['an exec acts on somebody of unknown rank', BOTH, REMOVE, 'unknown_rank', { rank: 'unknown' }],

  ['somebody who is no exec removes', OTHER, REMOVE, 'not_allowed'],
  ['somebody who is no exec suspends', OTHER, SUSPEND, 'not_allowed'],

  ['the owner acts on the own account', OWNER, SUSPEND, 'self', { rank: 'owner', self: true }],
  ['an exec leaves the own team', BOTH, REMOVE, 'self', { rank: 'exec', self: true }],
  ['a leader acts on the owner', LEADER, SUSPEND, 'owner', { rank: 'owner' }],
  ['the owner acts on another account of the owner', OWNER, REMOVE, 'owner', { rank: 'owner' }],
  ["the owner acts on Rais's account", OWNER, SUSPEND, 'rais', { id: 'rais' }],
  ["the owner takes Rais's account out of a team", OWNER, REMOVE, 'rais', { id: 'rais' }],
  ['the owner acts on an application', OWNER, SUSPEND, 'application', { app: true }],
  ['the account is gone', OWNER, SUSPEND, 'gone', null],

  ['the person has left the team already', OWNER, { kind: 'remove', membershipId: 'm-it' }, 'gone'],
  ['an exec removes from a team the person has left', BOTH, { kind: 'remove', membershipId: 'm-it' }, 'gone'],
  ['the team is the last one', OWNER, REMOVE, 'last_team', { memberships: [EVENTS] }],
  ['the person has not accepted the invite and leaves one of two teams', OWNER, REMOVE, 'allowed', invited],
  ['the person has not accepted the invite and leaves the last team', OWNER, REMOVE, 'cancel_invite_instead', { ...invited, memberships: [EVENTS] }],
  ['the invite of the person has expired and they leave the last team', OWNER, REMOVE, 'not_joined', { ...inviteExpired, memberships: [EVENTS] }],
  ['the invite of the person is open and they are suspended', OWNER, SUSPEND, 'cancel_invite_instead', invited],
  ['the invite of the person has expired and they are suspended', OWNER, SUSPEND, 'not_joined', inviteExpired],
  ['the invite of the person has expired and they are let back in', OWNER, REACTIVATE, 'not_joined', inviteExpired],
  ['the person is suspended already', OWNER, SUSPEND, 'already_suspended', suspended],
  ['the person is active already', OWNER, REACTIVATE, 'already_active'],
  ['only Rais would stay active', OWNER, SUSPEND, 'last_active', {}, 'DE_OPS', { activeIds: ['bek', 'rais'] }],
  ['one other person stays active', OWNER, SUSPEND, 'allowed', {}, 'DE_OPS', { activeIds: ['bek', 'amina'] }],
];

describe('peopleRight', () => {
  it.each(CASES)('%s', (_title, asker, action, outcome, target = {}, workspace = 'DE_OPS', place = {}) => {
    const right = peopleRight({ asker, action, workspace, target: target === null ? null : { ...BEK, ...target }, place: { ...PLACE, ...place } });

    expect(right).toEqual(outcome === 'allowed' ? { allowed: true } : { allowed: false, reason: outcome });
  });

  it.each<[string, PeopleAsker, string, boolean, 'allowed' | PeopleRefusal]>([
    ['the owner cancels an invite anywhere', OWNER, 'UK_OPS', true, 'allowed'],
    ['a leader cancels an invite in the own country', LEADER, 'DE_IT', true, 'allowed'],
    ['a leader cancels an invite in the other country', LEADER, 'UK_OPS', true, 'other_country'],
    ['an exec cancels an invite', BOTH, 'DE_OPS', true, 'not_allowed'],
    ['an exec cancels an invite in the other country', BOTH, 'UK_OPS', true, 'other_country'],
    ['somebody who is no exec cancels an invite', OTHER, 'DE_OPS', true, 'not_allowed'],
    ['the invite is not open any more', OWNER, 'DE_OPS', false, 'gone'],
  ])('%s', (_title, asker, workspace, open, outcome) => {
    expect(peopleRight({ asker, workspace, action: { kind: 'cancel_invite' }, open })).toEqual(outcome === 'allowed' ? { allowed: true } : { allowed: false, reason: outcome });
  });

  it.each<[string, PeopleAsker, string, 'allowed' | PeopleRefusal, own?: boolean]>([
    ['the owner invites in Germany', OWNER, 'DE_OPS', 'allowed'],
    ['the owner invites in the UK', OWNER, 'UK_OPS', 'allowed'],
    ['a leader invites in the own country', LEADER, 'DE_IT', 'allowed'],
    ['a leader invites in the other country', LEADER, 'UK_OPS', 'other_country'],
    ['an exec invites in the own country', EVENTS_ONLY, 'DE_IT', 'allowed'],
    ['an exec invites in the other country', EVENTS_ONLY, 'UK_OPS', 'other_country'],
    ['an exec without a country invites', NO_COUNTRY, 'DE_OPS', 'other_country'],
    ['somebody who is no exec invites', OTHER, 'DE_OPS', 'not_allowed'],
    ['an exec adds the own account', EVENTS_ONLY, 'DE_OPS', 'own_account', true],
    ['a leader adds the own account', LEADER, 'DE_OPS', 'allowed', true],
    ['the owner adds the own account', OWNER, 'DE_OPS', 'allowed', true],
  ])('%s', (_title, asker, workspace, outcome, own = false) => {
    expect(peopleRight({ asker, workspace, action: { kind: 'invite' }, own })).toEqual(outcome === 'allowed' ? { allowed: true } : { allowed: false, reason: outcome });
  });
});
