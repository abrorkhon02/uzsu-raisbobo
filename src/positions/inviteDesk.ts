import { randomUUID } from 'node:crypto';
import { randomSecret, sha256Hex } from '../calendar/crypto';
import { checkEmails } from '../calendar/meetings';
import { berlinDate, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { hasNoAt, MAX_NAME, normalizeEmail } from '../register/fields';
import type { Store } from '../store/types';
import { singleLine } from '../text';
import { confirmIn, fitted, holds, newClaim, type NotDecided, type PositionDesk, type PositionFacts, type Unfit } from './desk';
import type { InviteForm, InviteLink, PositionInvite } from './invites';
import { resulting } from './link';
import { mayDecide, mayInvite, needsNone, placesToInvite, samePlace, type PositionDecider, type PositionHolder } from './rules';
import type { Place, Position, PositionReads, PositionStore, TitledPlace } from './types';

const DAY = 24 * 60 * 60 * 1000;
/** How long a link works. */
const OPEN_FOR_MS = 7 * DAY;
/** How long after the taking the inviter can say "Not them" or start the link to Linear, and the address is kept at most. */
export const SETTLE_MS = 7 * DAY;
/** How long after them what "Not them" needs is still kept, for a press that was under way at their end. */
const PRESS_MS = 60 * 60 * 1000;
const MAX_OPEN = 20;

export interface InviteDeskDeps {
  /** The live positions, so that a right given or taken counts at once. */
  positions: PositionStore;
  store: Pick<Store, 'positionInvites' | 'unlinkRegisterLinear'>;
  desk: Pick<PositionDesk, 'end' | 'withRight'>;
  facts: PositionFacts;
  clock: Clock;
  logger: Logger;
}

/** What the inviter types. */
export interface InviteWish {
  firstName: string;
  place: TitledPlace;
  email: string | null;
}

/** An invite as its inviter and the owner see it, without the hash of its code. */
export type InviteSeen = Pick<PositionInvite, 'id' | 'inviter' | 'createdAt' | 'endsAt' | 'email' | 'firstName'> & { place: TitledPlace };

/** The code is here and nowhere else: it is not stored and cannot be asked for again. */
type Made = { outcome: 'made'; invite: InviteSeen; code: string };
/** `full`: as many invites are open as one person may have. */
export type InviteMade = Made | { outcome: 'refused' | 'full' | 'name' | 'email' } | Unfit;
export type InviteShared = Made | { outcome: 'gone' | 'refused' };

/** One answer for every code that does not work; `inviter` where an invite still names one, to write to. */
type Bad = { outcome: 'bad'; inviter: number | null };

export type InviteOpened =
  | { outcome: 'good'; inviteId: string; inviter: number; firstName: string; place: TitledPlace }
  /** The reader took it before, and what it became still stands. */
  | { outcome: 'yours'; inviteId: string; position: Position }
  | Bad;

export type InviteTaken =
  /** Confirmed by the inviter. `link`: `now` when Linear is tried at once, `waiting` until the inviter starts it. */
  | { outcome: 'joined'; inviteId: string; inviter: number; position: Position; link: 'now' | 'waiting' }
  /** An ordinary claim for whoever is above. */
  | { outcome: 'claimed'; inviteId: string; inviter: number; position: Position }
  /** They have the place or a higher one: nothing is written, and the invite stays open. */
  | { outcome: 'held' }
  /** Taken by the same person before: nothing is done twice. */
  | { outcome: 'yours'; inviteId: string; position: Position }
  | Unfit
  | Bad;

/**
 * `undone`: the register is as it was before the link. `kept`: something else stands on the entry, and the owner has to
 * know. `later`: the register could not be written, and `tidy` tries again.
 */
export type InviteDisowned = { outcome: 'ended'; link: 'none' | 'undone' | 'kept' | 'later' } | NotDecided;

/** The code as it is typed into a link: what Telegram allows in a start parameter, at the length of ours. */
const CODE = /^[A-Za-z0-9_-]{43}$/;

const placeOf = ({ country, team, rank, title }: TitledPlace): TitledPlace => ({ country, team, rank, title });

/** The first name and the address as an invite stores them, or which of the two cannot be taken. */
export function inviteWords({ firstName, email }: { firstName: string; email: string | null }): { firstName: string; email: string | null } | { outcome: 'name' | 'email' } {
  const name = singleLine(firstName);
  if (name === '' || [...name].length > MAX_NAME || !hasNoAt(name)) return { outcome: 'name' };
  const address = email === null || email.trim() === '' ? null : normalizeEmail(email);
  if (address !== null && !checkEmails([address]).ok) return { outcome: 'email' };
  return { firstName: name, email: address };
}
const seen = ({ id, inviter, createdAt, endsAt, email, firstName, ...place }: PositionInvite): InviteSeen => ({ id, inviter, createdAt, endsAt, email, firstName, place: placeOf(place) });
const bad = (invite: PositionInvite | null): Bad => ({ outcome: 'bad', inviter: invite?.inviter ?? null });

/**
 * Invites by link. An invite is the confirmation of its inviter given beforehand: their right is checked when it is made
 * and again when it is taken. Every write of an invite holds its inviter in the transaction of the positions.
 */
export class InviteDesk {
  constructor(private readonly deps: InviteDeskDeps) {}

  /** The places this person may offer now; none for somebody who may not invite. */
  async places(userId: number): Promise<Place[]> {
    return placesToInvite(await this.decider(this.deps.positions, userId, await this.deps.facts.execNow(userId)));
  }

  async make(userId: number, wish: InviteWish): Promise<InviteMade> {
    const place = fitted(wish.place);
    if ('outcome' in place) return place;
    const words = inviteWords(wish);
    if ('outcome' in words) return words;
    const { firstName, email } = words;
    const inExecGroupsOf = await this.deps.facts.execNow(userId);
    return this.deps.positions.locked([userId], async (positions): Promise<InviteMade> => {
      if (!mayInvite(await this.decider(positions, userId, inExecGroupsOf), place)) return { outcome: 'refused' };
      const at = this.deps.clock();
      if ((await positions.invites.open(at)).filter(({ inviter }) => inviter === userId).length >= MAX_OPEN) return { outcome: 'full' };
      const { invite, code } = this.fresh(userId, { firstName, place, email }, at);
      await positions.invites.add(invite);
      return { outcome: 'made', invite: seen(invite), code };
    });
  }

  /** A new link for an open invite, for seven days again; the old one ends with it. */
  async share(userId: number, inviteId: string): Promise<InviteShared> {
    const known = await this.theirs(userId, inviteId);
    if (known === null) return { outcome: 'gone' };
    const { inviter } = known;
    const inExecGroupsOf = await this.deps.facts.execNow(inviter);
    return this.deps.positions.locked([inviter], async (positions): Promise<InviteShared> => {
      const old = await positions.invites.find(inviteId);
      const at = this.deps.clock();
      if (old === null || !works(old, at)) return { outcome: 'gone' };
      if (!mayInvite(await this.decider(positions, inviter, inExecGroupsOf), old)) return { outcome: 'refused' };
      const { invite, code } = this.fresh(inviter, { firstName: old.firstName, place: placeOf(old), email: old.email }, at);
      if (!(await positions.invites.end(inviteId, 'replaced'))) return { outcome: 'gone' };
      await positions.invites.add(invite);
      return { outcome: 'made', invite: seen(invite), code };
    });
  }

  async withdraw(userId: number, inviteId: string): Promise<{ outcome: 'withdrawn' | 'gone' }> {
    const known = await this.theirs(userId, inviteId);
    if (known === null) return { outcome: 'gone' };
    const ended = await this.deps.positions.locked([known.inviter], ({ invites }) => invites.end(inviteId, 'withdrawn'));
    return { outcome: ended ? 'withdrawn' : 'gone' };
  }

  /** The open invites of this person, and of everybody for the owner. */
  async list(userId: number): Promise<InviteSeen[]> {
    const open = await this.deps.store.positionInvites.open(this.deps.clock());
    return open.filter(({ inviter }) => this.sees(userId, inviter)).map(seen);
  }

  /** What a link says to whoever opens it. It reserves nothing. */
  async open(userId: number, code: string): Promise<InviteOpened> {
    const invite = await this.byCode(this.deps.store.positionInvites, code);
    const own = await this.taken(this.deps.positions, userId, invite);
    if (own !== null) return own;
    if (invite === null || invite.firstName === null || !this.isFor(userId, invite, this.deps.clock())) return bad(invite);
    return { outcome: 'good', inviteId: invite.id, inviter: invite.inviter, firstName: invite.firstName, place: placeOf(invite) };
  }

  /** The invite this person took, with the position it gave them, while that is confirmed. */
  async confirmed(userId: number, inviteId: string): Promise<{ invite: PositionInvite; position: Position } | null> {
    const invite = await this.deps.store.positionInvites.find(inviteId);
    const own = await this.taken(this.deps.positions, userId, invite);
    return invite !== null && own?.position.state === 'confirmed' ? { invite, position: own.position } : null;
  }

  /**
   * Takes the invite with the form of the person, all in one transaction. `wish` is the place in the form: unchanged, and
   * with an inviter who may still give it, it is confirmed; otherwise it is an ordinary claim. The limits against flooding
   * do not count here.
   */
  async take(userId: number, code: string, form: InviteForm, wish: TitledPlace): Promise<InviteTaken> {
    const place = fitted(wish);
    if ('outcome' in place) return place;
    const { positions: store, store: { positionInvites }, facts, clock } = this.deps;
    const known = await this.byCode(positionInvites, code);
    if (known === null || known.inviter === userId) return bad(known);
    const { inviter } = known;
    const inExecGroupsOf = await facts.execNow(inviter);
    return store.locked([inviter, userId], async (positions): Promise<InviteTaken> => {
      const { invites } = positions;
      const invite = await invites.find(known.id);
      const own = await this.taken(positions, userId, invite);
      if (own !== null) return own;
      // One time for the check and the writes, so that the end cannot pass between them.
      const at = clock();
      if (invite === null || !this.isFor(userId, invite, at)) return bad(invite);
      const person = await this.holder(positions, userId);
      if (needsNone(person, invite) || holds(person, place)) return { outcome: 'held' };

      const open = person.positions.find(({ state }) => state === 'claimed');
      if (open !== undefined) await positions.change(open.id, { state: 'ended', endedBy: userId, endedAt: at, endedWhy: 'replaced' });
      const claim = newClaim(userId, place, at);
      await positions.add(claim);
      const offered = samePlace(place, invite) && place.title === invite.title;
      const confirms = offered && mayDecide(await this.decider(positions, inviter, inExecGroupsOf), person, [place]);
      const position = confirms ? await confirmIn(positions, { claim, person, place, deciderId: inviter, since: berlinDate(at), at }) : claim;
      if (!(await invites.take(invite.id, { takenBy: userId, takenAt: at, claimId: claim.id }))) throw new Error('position invite not taken');
      const vouched = invite.email !== null && invite.email === normalizeEmail(form.email);
      await invites.form(userId, claim.id, form, confirms ? linkOf(vouched, at) : { link: null, next: null, until: null }, at);
      const about = { inviteId: invite.id, inviter, position };
      return confirms ? { ...about, outcome: 'joined', link: vouched ? 'now' : 'waiting' } : { ...about, outcome: 'claimed' };
    });
  }

  /**
   * "Link Linear" of the inviter for the address the person typed: the next tick of the position service links it, with all
   * its checks. `gone`: nothing waits for them any more.
   */
  async linkLinear(userId: number, inviteId: string): Promise<{ outcome: 'started' } | NotDecided> {
    const given = await this.given(userId, inviteId);
    if (given === null) return { outcome: 'gone' };
    const started = await this.deps.desk.withRight(userId, given.position.id, ({ invites }) => invites.startLink(given.claimId, this.deps.clock()));
    if (typeof started !== 'boolean') return started;
    return { outcome: started ? 'started' : 'gone' };
  }

  /** "Not them" of the inviter, within seven days: ends the position, and with it the link made through the invite. */
  async notThem(userId: number, inviteId: string): Promise<InviteDisowned> {
    const given = await this.given(userId, inviteId);
    if (given === null) return { outcome: 'gone' };
    const ended = await this.deps.desk.end(userId, given.position.id, ({ invites }) => {
      const now = this.deps.clock();
      return invites.disown(inviteId, now, new Date(now.getTime() - SETTLE_MS));
    });
    if (ended.outcome !== 'ended') return ended;
    return { outcome: 'ended', link: await this.unlink(inviteId) };
  }

  /**
   * Empties what nobody needs any more and finishes what a stop left of "Not them". Returns the invites whose link stays,
   * of which the owner has to be told; each comes again until `ownerTold`.
   */
  async tidy(now = this.deps.clock()): Promise<PositionInvite[]> {
    const { positionInvites } = this.deps.store;
    await positionInvites.tidy(now, new Date(now.getTime() - SETTLE_MS), new Date(now.getTime() - SETTLE_MS - PRESS_MS));
    const kept: PositionInvite[] = [];
    for (const invite of await positionInvites.owing()) if ((await this.unlink(invite.id)) === 'kept') kept.push(invite);
    return kept;
  }

  ownerTold(inviteId: string): Promise<void> {
    return this.deps.store.positionInvites.settled(inviteId);
  }

  private async unlink(inviteId: string): Promise<'none' | 'undone' | 'kept' | 'later'> {
    try {
      return await this.deps.store.unlinkRegisterLinear(inviteId, this.deps.clock());
    } catch (error) {
      logError(this.deps.logger, error, 'position_unlink_failed');
      return 'later';
    }
  }

  /** The position an invite of this very inviter gave, while it stands and its seven days are not over. */
  private async given(userId: number, inviteId: string): Promise<{ claimId: string; position: Position } | null> {
    const invite = await this.deps.store.positionInvites.find(inviteId);
    if (invite === null || invite.inviter !== userId || invite.claimId === null || invite.takenAt === null) return null;
    if (this.deps.clock().getTime() >= invite.takenAt.getTime() + SETTLE_MS) return null;
    const position = await resulting(this.deps.positions, invite.claimId);
    return position?.state === 'confirmed' ? { claimId: invite.claimId, position } : null;
  }

  /** What this person made of an invite they took, while it stands. */
  private async taken(positions: PositionReads, userId: number, invite: PositionInvite | null): Promise<{ outcome: 'yours'; inviteId: string; position: Position } | null> {
    if (invite === null || invite.takenBy !== userId || invite.claimId === null) return null;
    const position = await resulting(positions, invite.claimId);
    return position?.state === 'confirmed' || position?.state === 'claimed' ? { outcome: 'yours', inviteId: invite.id, position } : null;
  }

  private isFor(userId: number, invite: PositionInvite, at: Date): boolean {
    return invite.inviter !== userId && works(invite, at);
  }

  private async byCode(invites: Pick<Store['positionInvites'], 'byCode'>, code: string): Promise<PositionInvite | null> {
    return CODE.test(code) ? invites.byCode(sha256Hex(code)) : null;
  }

  private async theirs(userId: number, inviteId: string): Promise<PositionInvite | null> {
    const invite = await this.deps.store.positionInvites.find(inviteId);
    return invite !== null && this.sees(userId, invite.inviter) ? invite : null;
  }

  private sees(userId: number, inviter: number): boolean {
    return userId === inviter || this.deps.facts.byFiles(userId).owner;
  }

  private fresh(inviter: number, { firstName, place, email }: Omit<InviteWish, 'firstName'> & { firstName: string | null }, at: Date): { invite: PositionInvite; code: string } {
    const code = randomSecret();
    const nobody = { takenBy: null, takenAt: null, claimId: null, disownedAt: null, linkMade: false, group: null };
    return { code, invite: { ...place, ...nobody, id: randomUUID(), codeHash: sha256Hex(code), inviter, firstName, email, createdAt: at, endsAt: new Date(at.getTime() + OPEN_FOR_MS), state: 'open' } };
  }

  private async decider(positions: PositionReads, userId: number, inExecGroupsOf: PositionDecider['inExecGroupsOf']): Promise<PositionDecider> {
    return { ...(await this.holder(positions, userId)), inExecGroupsOf };
  }

  private async holder(positions: PositionReads, userId: number): Promise<PositionHolder> {
    return { userId, files: this.deps.facts.byFiles(userId), positions: await positions.of(userId) };
  }
}

const works = ({ state, endsAt }: PositionInvite, now: Date): boolean => state === 'open' && now < endsAt;

/** The address the inviter typed is linked at once, any other waits for them; both until the seven days are over. */
function linkOf(vouched: boolean, at: Date): InviteLink {
  const until = new Date(at.getTime() + SETTLE_MS);
  return vouched ? { link: null, next: null, until } : { link: 'waiting', next: until, until };
}
