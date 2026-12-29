import { heldRights, type RightsRegister } from '../accessRegister';
import type { People } from '../people';
import type { Country } from '../register/country';
import { ownEntries } from '../register/ownCountry';
import { workspaceCountry } from './country';
import { linkOf } from './officerScope';
import { EMAIL_WRITER_UNKNOWN, type RegisterPerson, type Store } from '../store/types';
import { peopleRight, TARGET_RANKS, type AccountAction, type PeopleAsker, type PeopleRight, type TargetRank } from './peopleRights';
import { LinearError, type LinearAccount, type LinearClient } from './types';

// Reads the facts `peopleRight` decides on, past every cache and anew on every call, so a check asked right before a
// send sees the teams and ranks of that moment. A read that fails rejects: nothing is decided on half of the facts.

export interface PeopleFactsDeps {
  linear: Pick<LinearClient, 'account' | 'accountByEmail' | 'workspacePeople' | 'openInvites' | 'onFreePlan'>;
  access: RightsRegister;
  people: People;
  store: Pick<Store, 'findRegisterPersonByContact' | 'listStructureRoles'>;
}

/** The decision with the account it was made on, so that a caller can compare it with the one on the card. */
export interface AccountRight {
  right: PeopleRight;
  account: LinearAccount | null;
}

/** Whether the asker may do this to the account `<LABEL>:<id>` now. */
export async function accountRight(deps: PeopleFactsDeps, askerId: number, action: AccountAction, accountId: string): Promise<AccountRight> {
  const workspace = labelOf(accountId);
  const [account, own, { viewerId, active }, free] = await Promise.all([
    deps.linear.account(accountId),
    ownAccount(deps, askerId, workspace),
    deps.linear.workspacePeople(workspace),
    deps.linear.onFreePlan({ workspace }),
  ]);
  const holder = account === null ? null : await holderOf(deps, askerId, account);
  const place = { viewerId, activeIds: active.filter(({ app }) => app !== true).map(({ id }) => id), mayHideTeams: !free };
  const asker = await askerOf(deps, askerId, workspace, own);
  // Both ranks are taken after the last read, so that a position that ended meanwhile counts.
  const target =
    account === null || holder === null
      ? null
      : {
          id: account.id,
          rank: holder.rank(),
          self: account.id === own?.id || holder.telegramIds.includes(askerId),
          app: account.app,
          active: account.active,
          invited: account.invited,
          inviteOpen: account.inviteOpen,
          memberships: account.memberships.map(({ id, team }) => ({ id, teamId: team.id })),
        };
  return { right: peopleRight({ asker: asker(), workspace, action, target, place }), account };
}

/**
 * The asker's own account in this workspace: by the address in people.json, else by the address Linear has for the
 * account their register entry is linked to. The address of the entry is never asked, since an exec can edit it. A
 * linked account that is suspended leaves none of the others active.
 */
async function ownAccount({ linear, people, store }: PeopleFactsDeps, askerId: number, workspace: string): Promise<LinearAccount | null> {
  const listed = people.byTelegramId(askerId)?.linearEmail;
  if (listed !== undefined) return linear.accountByEmail(listed, workspace);
  const linearId = linkOf(await store.findRegisterPersonByContact({ telegramId: askerId }), askerId);
  const linked = linearId === null ? null : await linear.account(linearId);
  if (linked === null || labelOf(linked.id) === workspace) return linked;
  const here = await linear.accountByEmail(linked.email, workspace);
  return here && { ...here, active: here.active && linked.active };
}

/**
 * Whether this account is that person's and nobody else's: every holder is them, and people.json or a register entry
 * whose writer is known says so. What the asker wrote themselves proves nothing, except for the owner.
 */
export async function isTheirs(deps: Pick<PeopleFactsDeps, 'access' | 'people' | 'store'>, askerId: number, personId: number, account: Pick<LinearAccount, 'id' | 'email'>): Promise<boolean> {
  const { proven, telegramIds } = await holderOf(deps, deps.access.owner === askerId ? null : askerId, account);
  return proven && telegramIds.length > 0 && telegramIds.every((id) => id === personId);
}

/** Whether the asker may cancel this invite `<LABEL>:<id>` to this address now. */
export async function inviteCancelRight(deps: PeopleFactsDeps, askerId: number, invite: { id: string; email: string }): Promise<PeopleRight> {
  const workspace = labelOf(invite.id);
  const open = (await deps.linear.openInvites(invite.email, workspace)).some(({ id }) => id === invite.id);
  return peopleRight({ asker: (await askerOf(deps, askerId, workspace, null))(), workspace, action: { kind: 'cancel_invite' }, open });
}

/** Whom an invite is for; `userId` is the account in that workspace, null without one. */
export interface Invitee {
  email: string;
  userId: string | null;
}

/** Whether the asker may invite or add this person in this workspace now, or anybody when it is null; a workspace without a label belongs to no country. */
export async function inviteRight(deps: Pick<PeopleFactsDeps, 'access' | 'people' | 'store'>, askerId: number, workspace: string | null, person: Invitee | null): Promise<PeopleRight> {
  const own = person !== null && (await isOwnAccount(deps, askerId, person));
  const asker = await askerOf(deps, askerId, workspace ?? '', null);
  // Only while somebody's rights are in doubt is the invitee looked up, so that otherwise a register that fails on them stops nothing.
  const holders = person !== null && deps.access.positions?.anySuspended() === true ? await holderIds(deps, person) : [];
  return peopleRight({ asker: asker(), workspace: workspace ?? '', action: { kind: 'invite' }, own, unsure: holders.some((id) => deps.access.positions?.suspended(id) === true) });
}

/** Whether the asker has any say in this workspace now, whoever it is about: everybody but the owner only in the own country. */
export const workspaceRight = (deps: Pick<PeopleFactsDeps, 'access' | 'people' | 'store'>, askerId: number, workspace: string): Promise<PeopleRight> => inviteRight(deps, askerId, workspace, null);

/** Whether it is the asker's own account: by the address in people.json, or by the address or the Linear id of an own register entry. */
async function isOwnAccount(deps: Pick<PeopleFactsDeps, 'people' | 'store'>, askerId: number, person: Invitee): Promise<boolean> {
  const { email, entries } = await ownEntries(deps, askerId);
  const address = person.email.toLowerCase();
  return address === email || entries.some((entry) => entry.email === address || (person.userId !== null && entry.linearId === person.userId));
}

function labelOf(id: string): string {
  const at = id.indexOf(':');
  if (at <= 0) throw new LinearError('no workspace prefix in the id', 'unknown_workspace');
  return id.slice(0, at);
}

function rankOf(access: PeopleFactsDeps['access'], telegramId: number): Exclude<TargetRank, 'unknown'> {
  if (access.owner === telegramId) return 'owner';
  if (access.leaders?.some((leader) => leader.telegramId === telegramId)) return 'leader';
  return access.exec.includes(telegramId) ? 'exec' : 'member';
}

/**
 * The asker's rank from the access register alone, a claimed position only by an exec group of its country. An exec's
 * country comes from such a position there or else, for an exec of the files, from the own register entry alone, as long
 * as no position of theirs was ended there: the Structure roles are matched by the name, which the exec can change. A
 * suspended account of an exec gives no teams. Everything is read first; the answer reads the positions when it is called.
 */
async function askerOf({ access, store }: Pick<PeopleFactsDeps, 'access' | 'store'>, telegramId: number, workspace: string, own: LinearAccount | null): Promise<() => PeopleAsker> {
  if (access.owner === telegramId) return () => ({ rank: 'owner' });
  const here = workspaceCountry(workspace);
  const held = await heldRights(access, telegramId);
  const named = held().execByFiles && held().leads.length === 0 ? await entryCountry(store, telegramId) : null;
  const teamIds = own?.active === true ? own.memberships.map(({ team }) => team.id) : [];
  return () => {
    const { leads, claimed, execByFiles, namesExec } = held();
    const execHere = here !== null && claimed.some(({ country }) => country === here);
    const led = here !== null && leads.includes(here) ? here : execHere ? undefined : leads.find((country) => country !== 'Global');
    if (led !== undefined) return { rank: 'leader', country: led };
    if (execHere) return { rank: 'exec', country: here, teamIds };
    if (execByFiles) return { rank: 'exec', country: named !== null && namesExec(named) ? named : null, teamIds };
    return access.exec.includes(telegramId) ? { rank: 'exec', country: null, teamIds } : { rank: 'other' };
  };
}

/**
 * Whose account it is: the Telegram ids of its address in people.json, and those of the register's entries for its
 * address and its Linear id. The highest rank wins. An exec can edit the address of a register entry, and its Linear id
 * follows an address written earlier, so a low rank is proven only by people.json or by the entry with this very
 * address, written by somebody else than the asker; a writer nobody knows may have been the asker. Every other entry only
 * ever raises the rank; without a proof it is unknown. Without an asker nobody's own writing is in doubt.
 */
async function holderOf({ access, people, store }: Pick<PeopleFactsDeps, 'access' | 'people' | 'store'>, askerId: number | null, account: Pick<LinearAccount, 'id' | 'email'>): Promise<{ rank: () => TargetRank; proven: boolean; telegramIds: number[] }> {
  const email = account.email.toLowerCase();
  const listed = people.all.filter((person) => person.linearEmail.toLowerCase() === email).map(({ telegramId }) => telegramId);
  const [byAddress, byLinearId] = await Promise.all([store.findRegisterPersonByContact({ email }), store.findRegisterPersonByContact({ linearId: account.id })]);
  const telegramIds = [...listed, ...[byAddress, byLinearId].map((entry) => entry && provenId(entry)).filter((id) => id !== null)];
  const proven = listed.length > 0 || (byAddress !== null && provenId(byAddress) !== null && (askerId === null || byAddress.emailBy !== askerId) && byAddress.emailBy !== EMAIL_WRITER_UNKNOWN);
  const rank = (): TargetRank => {
    // Somebody whose rights are not known now may stand higher than the lists say.
    const ranks: TargetRank[] = telegramIds.flatMap((id): TargetRank[] => (access.positions?.suspended(id) === true ? [rankOf(access, id), 'unknown'] : [rankOf(access, id)]));
    if (!proven) ranks.push('unknown');
    return TARGET_RANKS.findLast((each) => ranks.includes(each))!;
  };
  return { rank, proven, telegramIds };
}

/** The Telegram ids of whoever an invite is for, by their address and their account. */
async function holderIds({ people, store }: Pick<PeopleFactsDeps, 'people' | 'store'>, { email, userId }: Invitee): Promise<number[]> {
  const address = email.toLowerCase();
  const entries = await Promise.all([store.findRegisterPersonByContact({ email: address }), userId === null ? null : store.findRegisterPersonByContact({ linearId: userId })]);
  return [...people.all.filter((person) => person.linearEmail.toLowerCase() === address).map(({ telegramId }) => telegramId), ...entries.map((entry) => entry && provenId(entry)).filter((id) => id !== null)];
}

async function entryCountry(store: PeopleFactsDeps['store'], telegramId: number): Promise<Country | null> {
  const entry = await store.findRegisterPersonByContact({ telegramId });
  return entry === null || provenId(entry) !== telegramId || entry.country === 'Global' ? null : entry.country;
}

function provenId({ telegramId, telegramIdByUsername }: RegisterPerson): number | null {
  return telegramIdByUsername ? null : telegramId;
}
