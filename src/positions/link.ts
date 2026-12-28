import type { AccessRegister } from '../accessRegister';
import type { Clock } from '../clock';
import { workspaceCountry } from '../linear/country';
import { LinearError, type LinearAccount, type LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import { normalizeName, type People } from '../people';
import { normalizeEmail } from '../register/fields';
import type { RegisterLink, RegisterPerson, Store, StructureRole } from '../store/types';
import type { PositionLink, PositionRequestStore } from './requests';
import { outside } from './rules';
import type { Place, Position, PositionReads } from './types';

// Links the holder of a confirmed position to the Linear account with the address they typed. The address proves nothing
// by itself: whoever confirmed the claim saw it, and every check runs anew at every try. In doubt nothing is linked.

export interface LinkDeps {
  linear: Pick<LinearClient, 'accountByEmail' | 'workspaceLabels' | 'workspacePeople'>;
  people: People;
  access: Pick<AccessRegister, 'owner'>;
  store: Pick<Store, 'listMemberDetails' | 'getMemberDetails' | 'linkRegisterLinear'> & { positions: PositionReads; positionRequests: Pick<PositionRequestStore, 'find'> };
  clock: Clock;
  logger: Logger;
}

/** Tries to link the claimant of this claim and says how it ended; the first check that fails names the result. */
export async function linkClaim(deps: LinkDeps, claimId: string): Promise<PositionLink> {
  const link = await tryLink(deps, claimId);
  deps.logger.info({ event: 'position_link', claimId, link }, 'position link to Linear');
  return link;
}

async function tryLink(deps: LinkDeps, claimId: string): Promise<PositionLink> {
  const { store } = deps;
  const request = await store.positionRequests.find(claimId);
  if (request === null) return 'skipped';
  // A settled request holds no address any more, and its result stays.
  if (request.email === null) return request.link ?? 'skipped';
  // Only the word of the inviter starts this one.
  if (request.link === 'waiting') return 'waiting';
  const position = await resulting(store.positions, claimId);
  if (position?.state !== 'confirmed') return 'skipped';
  const { userId } = position;
  const email = normalizeEmail(request.email);
  const accounts = await accountsFor(deps, userId, email);
  if (!Array.isArray(accounts)) return accounts;
  const first = accounts[0]!;
  const byOwner = deps.access.owner !== undefined && position.decidedBy === deps.access.owner;
  if (!byOwner && accounts.some(({ label }) => label === undefined || workspaceCountry(label) !== position.country)) return 'country';

  const name = (await store.getMemberDetails(userId))?.fullName ?? first.account.name;
  return store.linkRegisterLinear({ telegramId: userId, positionId: position.id, email, linearIds: accounts.map(({ account }) => account.id), name, now: deps.clock() });
}

/** The accounts this person may be linked to by the address they typed, at least one; or why there are none. */
async function accountsFor(deps: LinkDeps, userId: number, email: string): Promise<FoundAccount[] | 'linked' | 'held' | 'two' | 'none' | 'pending'> {
  const { store, people } = deps;
  if (people.byTelegramId(userId) !== undefined) return 'linked';
  if (people.byEmail(email) !== undefined) return 'held';
  if ((await store.listMemberDetails({ email })).some(({ telegramId }) => telegramId !== userId)) return 'two';
  const accounts = await accountsOf(deps, email);
  if (!Array.isArray(accounts)) return accounts;
  if (accounts.some(({ own }) => own)) return 'held';
  return accounts.length === 0 ? 'none' : accounts;
}

/** What Linear says of the address of an open claim, for whoever decides it. Nothing is written, and the link checks everything again. */
export interface AddressFound {
  state: 'found' | 'none' | 'two' | 'held' | 'pending';
  /** The name of the account; null without one. */
  name: string | null;
}

export async function findAddress(deps: LinkDeps & { store: Pick<Store, 'findRegisterPersonByContact'> }, userId: number, typed: string): Promise<AddressFound> {
  const email = normalizeEmail(typed);
  const accounts = await accountsFor(deps, userId, email);
  if (accounts === 'linked') return { state: 'found', name: null };
  if (!Array.isArray(accounts)) return { state: accounts, name: null };
  const holder = await deps.store.findRegisterPersonByContact({ email });
  if (holder !== null && holder.telegramId !== null && holder.telegramId !== userId) return { state: 'held', name: null };
  return { state: 'found', name: accounts[0]!.account.name };
}

/** What the claim ended in: the claim itself, or the position confirmed in its place. */
export async function resulting(positions: PositionReads, claimId: string): Promise<Position | null> {
  const claim = await positions.find(claimId);
  if (claim?.state !== 'declined') return claim;
  return (await positions.of(claim.userId)).find(({ adjusts }) => adjusts === claimId) ?? null;
}

interface FoundAccount {
  label: string | undefined;
  account: LinearAccount;
  /** The account of the key, Rais's own. */
  own: boolean;
}

/** The active accounts of people with this address in every workspace, in the order of the labels as the daily sync takes them; or why none can be named. */
async function accountsOf({ linear, logger }: LinkDeps, email: string): Promise<FoundAccount[] | 'two' | 'pending'> {
  const labels: readonly (string | undefined)[] = linear.workspaceLabels === undefined ? [undefined] : linear.workspaceLabels();
  const reads = await Promise.allSettled(
    labels.map(async (label): Promise<FoundAccount | null> => {
      const account = await linear.accountByEmail(email, label);
      if (account === null || account.app || !account.active) return null;
      return { label, account, own: (await linear.workspacePeople(label)).viewerId === account.id };
    }),
  );
  const failures = reads.flatMap((read) => (read.status === 'rejected' ? [read.reason as unknown] : []));
  if (failures.some((error) => error instanceof LinearError && error.code === 'TWO_ACCOUNTS')) return 'two';
  if (failures.length > 0) {
    logError(logger, failures[0], 'position_link_failed');
    return 'pending';
  }
  return reads.flatMap((read) => (read.status === 'fulfilled' && read.value !== null ? [read.value] : []));
}

/** What a link does to the register: a new entry, or writes on one, into which a bare profile entry may be merged. */
export type RegisterLinkPlan =
  | { outcome: 'held' | 'two' }
  | { outcome: 'insert' }
  | { outcome: 'write'; target: RegisterPerson; merge: RegisterPerson | null; linearId: string };

/** Everything the plan is made from, read under the lock of the register. */
export interface RegisterLinkFacts {
  link: RegisterLink;
  /** The confirmed place. */
  place: Place;
  /** The entries that hold the Telegram id, the address or one of the Linear ids. */
  entries: readonly RegisterPerson[];
  roles: readonly StructureRole[];
}

export function planRegisterLink({ link, place, entries, roles }: RegisterLinkFacts): RegisterLinkPlan {
  const own = entries.find(({ telegramId }) => telegramId === link.telegramId);
  const named = entries.filter(({ email, linearId }) => email === link.email || (linearId !== null && link.linearIds.includes(linearId)));
  if (named.some((entry) => entry.telegramId !== null && entry !== own)) return { outcome: 'held' };
  if (named.length > 1) return { outcome: 'two' };
  const target = named[0] ?? own;
  if (target === undefined) return { outcome: 'insert' };

  const elsewhere = ({ email, linearId }: RegisterPerson): boolean => (email !== null && email !== link.email) || (linearId !== null && !link.linearIds.includes(linearId));
  if (elsewhere(target) || (own !== undefined && elsewhere(own))) return { outcome: 'held' };
  if (own?.telegramIdByUsername === true && own.email !== link.email) return { outcome: 'held' };
  // The entry starts to stand for this person, and with it every role it holds, or gets at the next reading of the Structure page.
  const handedOver = target !== own || own.telegramIdByUsername;
  const holdsRole = (entry: RegisterPerson, role: StructureRole): boolean => role.registerPersonId === entry.id || normalizeName(role.name) === normalizeName(entry.name);
  if (handedOver && roles.some((role) => holdsRole(target, role) && outside(role, place))) return { outcome: 'held' };

  const linearId = target.linearId ?? link.linearIds[0]!;
  if (own === undefined || target === own) return { outcome: 'write', target, merge: null, linearId };
  const clash = (['telegramUsername', 'country', 'team'] as const).some((field) => own[field] !== null && target[field] !== null && own[field] !== target[field]);
  const bare = own.source === 'telegram' && own.email === null && own.role === null && own.linearId === null && !roles.some(({ registerPersonId }) => registerPersonId === own.id);
  return bare && !clash ? { outcome: 'write', target, merge: own, linearId } : { outcome: 'two' };
}
