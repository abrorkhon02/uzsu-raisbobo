import { InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { questionCopy } from '../copy';
import { sendFailure } from '../reminders/privateSend';
import type { Store } from '../store/types';
import { telegramUser } from '../telegramUser';
import { escapeHtml, HTML_OPTIONS } from '../text';
import { SETTLE_MS, type InviteDesk, type InviteDisowned, type InviteOpened, type InviteTaken } from './inviteDesk';
import type { InviteForm, PositionInvite } from './invites';
import { resulting } from './link';
import type { PositionService } from './service';
import type { GroupButton, TeamGroups } from './teamGroups';
import type { Position, PositionCountry, TitledPlace } from './types';
import { addsYouText, firstName, greetingText, inviteGone, inviteOften, joinedWords, joinText, linkStays, positionCopy, waitingText, writeTo } from './words';

/** This many codes one person may try within the window, right ones too. */
const MAX_TRIES = 10;
const TRIES_WINDOW_MS = 10 * 60 * 1000;

export interface InviteServiceDeps {
  store: Pick<Store, 'positions' | 'positionInvites' | 'positionRequests' | 'getMemberDetails'>;
  desk: InviteDesk;
  positions: Pick<PositionService, 'own' | 'holding' | 'soon'>;
  groups: Pick<TeamGroups, 'link' | 'button' | 'isIn' | 'revoke' | 'standing'>;
  access: Pick<Access, 'freshTier'>;
  api: Pick<Api, 'sendMessage' | 'getChatMember' | 'getChat'>;
  nameOf: (userId: number) => Promise<string>;
  /** The address of the details form in the app; null without one. */
  formUrl: string | null;
  owner: number | undefined;
  botUsername: () => string;
  clock: Clock;
  logger: Logger;
}

/** Whoever an ended link may be asked about, only somebody with a username. */
export interface InviterContact {
  name: string;
  username: string;
}

/** An invite that can be sent on. It holds the code, so it is kept in memory only. */
export interface InviteShare {
  link: string;
  text: string;
  share: string;
}

/**
 * Where somebody stands who took an invite. `adds`: who lets them into the team, for one who has no way in by
 * themselves. `chat`: whether the chat is open to them.
 */
export type InviteStanding = { state: 'joined'; text: string; group: GroupButton | null; adds: string | null; chat: boolean } | { state: 'waiting'; by: { name: string; role: string | null }[]; text: string; chat: boolean };

/** Whether the chat is open to this person now; a tier that cannot be read is none. */
export const mayChat = async (access: Pick<Access, 'freshTier'>, userId: number): Promise<boolean> => (await access.freshTier(userId)).kind !== 'none';

/** The line for whoever joined, is not in the group and cannot open the chat yet: `by` gave them the position. */
export async function addsLine({ nameOf }: Pick<InviteServiceDeps, 'nameOf'>, by: number, place: TitledPlace): Promise<string> {
  const name = await nameOf(by);
  return addsYouText(name === questionCopy.someone ? null : name, place);
}

/** What a press on the notice came to. `gone`: there is nothing left to do. */
export type InvitePress = 'done' | 'refused' | 'gone';

/** Everything around an invite that its two people see beside the claim it becomes. */
export class InviteService {
  private readonly tries = new Map<number, { since: number; count: number }>();
  /** Messages to the owner that certainly did not arrive, tried again. */
  private readonly unsent = new Set<string>();

  constructor(private readonly deps: InviteServiceDeps) {}

  /** The link that carries a code to whoever it is sent to. */
  linkTo(code: string): string {
    return `https://t.me/${this.deps.botUsername()}?start=${code}`;
  }

  /** The link, and what goes with it into Telegram's own share sheet: nothing about the person. `share` opens that sheet. */
  shareOf(place: TitledPlace, code: string): InviteShare {
    const link = this.linkTo(code);
    const text = joinText(place);
    return { link, text, share: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}` };
  }

  /** What `/start` with a code says; null for silence, after the one word about too many tries. */
  async greeting(userId: number, code: string): Promise<{ text: string; keys?: InlineKeyboard } | null> {
    const opened = await this.open(userId, code);
    if (opened.outcome === 'often') return opened.first ? { text: inviteOften } : null;
    if (opened.outcome === 'yours') {
      const standing = await this.standing(userId, opened);
      const adds = standing.state === 'joined' && standing.adds !== null ? `\n${standing.adds}` : '';
      return { text: escapeHtml(`${standing.text}${adds}`), ...(standing.state === 'joined' && standing.group !== null ? { keys: new InlineKeyboard().url(standing.group.text, standing.group.url) } : {}) };
    }
    const { formUrl, nameOf } = this.deps;
    if (opened.outcome === 'good' && formUrl !== null) {
      // After the "#", which is never sent to a server and so stands in no log of one.
      return { text: greetingText(opened.firstName, await nameOf(opened.inviter), opened.place), keys: new InlineKeyboard().webApp(positionCopy.join, `${formUrl}#invite=${code}`) };
    }
    const contact = opened.outcome === 'bad' ? await this.contact(userId, opened.inviter) : null;
    return { text: inviteGone, ...(contact === null ? {} : { keys: new InlineKeyboard().url(writeTo(contact.name), `https://t.me/${contact.username}`) }) };
  }

  /** Looks a code up; the tries of a person are counted before anything is asked. */
  async open(userId: number, code: string): Promise<InviteOpened | { outcome: 'often'; first: boolean }> {
    const count = this.counted(userId);
    if (count > MAX_TRIES) return { outcome: 'often', first: count === MAX_TRIES + 1 };
    return this.deps.desk.open(userId, code);
  }

  async take(userId: number, code: string, form: InviteForm, wish: TitledPlace): Promise<InviteTaken> {
    const { desk, positions, logger } = this.deps;
    const taken = await positions.holding(userId, () => desk.take(userId, code, form, wish));
    logger.info({ event: 'invite_taken', outcome: taken.outcome }, 'invite taken');
    positions.soon();
    return taken;
  }

  async standing(userId: number, { inviteId, position }: { inviteId: string; position: TitledPlace & Pick<Position, 'state' | 'decidedBy'> }): Promise<InviteStanding> {
    if (position.state === 'confirmed') {
      const { access, groups, store } = this.deps;
      const group = await this.wayIn(userId, inviteId);
      const chat = await mayChat(access, userId);
      const added = group !== null || chat || (await groups.standing(position, userId)) === 'in';
      const by = added ? null : (position.decidedBy ?? (await store.positionInvites.find(inviteId))?.inviter ?? null);
      return { state: 'joined', text: joinedWords(position), group, adds: by === null ? null : await addsLine(this.deps, by, position), chat };
    }
    const own = await this.deps.positions.own(userId);
    const by = own?.state === 'claimed' ? own.by : [];
    return { state: 'waiting', by, text: waitingText(by.map(({ name }) => name)), chat: await mayChat(this.deps.access, userId) };
  }

  /**
   * The way into the group of the team for whoever took this invite. There is one link at a time, the same at every opening,
   * and none is made after the seven days of the inviter: "Not them" has to be able to end it.
   */
  private wayIn(userId: number, inviteId: string): Promise<GroupButton | null> {
    const { store, desk, positions, groups, clock } = this.deps;
    return positions.holding(userId, async () => {
      const now = clock();
      const own = await desk.confirmed(userId, inviteId);
      if (own === null) return null;
      const { invite, position } = own;
      if (invite.group !== null && now < invite.group.until) return (await groups.isIn(invite.group.chatId, userId)) ? null : groups.button(position, invite.group);
      if (now.getTime() >= invite.takenAt!.getTime() + SETTLE_MS) return null;
      const made = await groups.link(position, userId);
      if (made === null) return null;
      // Kept before anybody sees it.
      await store.positionInvites.holdGroup(inviteId, made);
      return groups.button(position, made);
    });
  }

  /** Ends the links into groups made for this person, and those made through their own invites, in the countries that `concerns` names; false when Telegram did not revoke every one. `still` is asked right before each request and rejects when no more may end. */
  async endGroupLinks(userId: number, concerns: (country: PositionCountry) => boolean, still: () => Promise<void>): Promise<boolean> {
    const { store, positions } = this.deps;
    let all = true;
    for (const { id, takenBy, inviter, country, claimId } of await store.positionInvites.grouped()) {
      if (takenBy !== userId && inviter !== userId) continue;
      if (!concerns((await resulting(store.positions, claimId!))?.country ?? country)) continue;
      if (!(await positions.holding(takenBy!, () => this.closeGroup(id, still)))) all = false;
    }
    return all;
  }

  /**
   * Ends the link of this invite after a "Not them" about the person in that team, once they are in, or in any case when `still` lets it; what
   * Telegram did not revoke is tried again until its day is over. False while there still is one.
   */
  private async closeGroup(inviteId: string, still: (() => Promise<void>) | null = null): Promise<boolean> {
    const { store, groups, clock } = this.deps;
    const invite = await store.positionInvites.find(inviteId);
    if (invite === null || invite.group === null) return true;
    const { group, takenBy } = invite;
    const disowned = await this.disowning(invite);
    if (clock() < group.until) {
      const ends = still !== null || disowned.length > 0 || (await groups.isIn(group.chatId, takenBy!)) === true;
      if (!ends) return false;
      await still?.();
      if (!(await groups.revoke(group))) return false;
    }
    // They may have come in up to now, which the notice has to say. Before the link is forgotten, so that a stop between the two loses neither.
    for (const { claimId, inviter } of disowned) await store.positionRequests.drew(claimId!, inviter, null);
    await store.positionInvites.holdGroup(inviteId, null);
    return true;
  }

  /** The invites whose "Not them" ends the link of this one: of the same person in the same team, and so the same group, said after this one gave its position. */
  private async disowning({ id, takenBy, claimId }: PositionInvite): Promise<PositionInvite[]> {
    const { positions, positionInvites } = this.deps.store;
    const place = await resulting(positions, claimId!);
    const found: PositionInvite[] = [];
    for (const other of await positionInvites.disowned(takenBy!)) {
      const theirs = await resulting(positions, other.claimId!);
      const same = theirs?.country === place?.country && theirs?.team === place?.team;
      if (other.id === id || (same && place?.decidedAt != null && other.disownedAt! >= place.decidedAt)) found.push(other);
    }
    return found;
  }

  /** The inviter of a link that ended, for somebody else to write to. */
  async contact(userId: number, inviter: number | null): Promise<InviterContact | null> {
    if (inviter === null || inviter === userId) return null;
    const { api, nameOf, logger } = this.deps;
    try {
      const username = (await telegramUser(api, [], inviter))?.username ?? null;
      return username === null ? null : { name: firstName(await nameOf(inviter)), username };
    } catch (error) {
      logError(logger, error, 'invite_contact_failed');
      return null;
    }
  }

  /** A press on the notice, with the right the inviter has now. The notice is written again whatever it came to. */
  async press({ userId, messageId }: { userId: number; messageId: number }, inviteId: string, choice: 'link' | 'notThem'): Promise<InvitePress> {
    const { store, desk, access, positions, logger } = this.deps;
    const invite = await store.positionInvites.find(inviteId);
    if (invite === null || invite.inviter !== userId || invite.claimId === null) return 'refused';
    // A press proves that a message arrived whose end was unknown.
    await store.positionRequests.noticeSent(invite.claimId, userId, messageId, null);
    let press: InvitePress = 'refused';
    if ((await access.freshTier(userId)).kind === 'exec') {
      // Together with the way into the group, so that no link is made for them beside it.
      const disown = async (): Promise<InviteDisowned> => {
        const disowned = await desk.notThem(userId, inviteId);
        if (disowned.outcome !== 'ended') return disowned;
        for (const { id, takenBy } of await store.positionInvites.grouped()) if (takenBy === invite.takenBy) await this.closeGroup(id);
        return disowned;
      };
      const { outcome } = choice === 'link' ? await desk.linkLinear(userId, inviteId) : await positions.holding(invite.takenBy!, disown);
      press = outcome === 'started' || outcome === 'ended' ? 'done' : outcome;
    }
    logger.info({ event: 'invite_press', inviteId, choice, press }, 'invite press');
    await store.positionRequests.drew(invite.claimId, userId, null);
    positions.soon();
    return press;
  }

  /** Takes buttons and address from the notices whose seven days are over, tidies, ends links into groups, and tells the owner of links to Linear that stay. */
  async tick(): Promise<void> {
    const { store, desk, positions, clock, logger } = this.deps;
    // One time for both: what is emptied has its notice written again.
    const now = clock();
    for (const { claimId, inviter } of await store.positionInvites.settling(new Date(now.getTime() - SETTLE_MS))) {
      if (claimId !== null) await store.positionRequests.drew(claimId, inviter, null);
    }
    const owing = await desk.tidy(now);
    for (const { id, takenBy } of await store.positionInvites.grouped()) {
      await positions.holding(takenBy!, () => this.closeGroup(id)).catch((error: unknown) => logError(logger, error, 'group_link_revoke_failed'));
    }
    for (const invite of owing) {
      try {
        if (invite.claimId !== null && invite.takenBy !== null) await this.tellOwner(invite.id, invite.claimId, invite.takenBy);
      } catch (error) {
        logError(logger, error, 'invite_owner_failed');
      }
    }
  }

  /** Claimed before it is sent, so that a stop in between never sends it twice. */
  private async tellOwner(inviteId: string, claimId: string, person: number): Promise<void> {
    const { store, desk, api, owner, nameOf, clock, logger } = this.deps;
    if (owner === undefined) return;
    if (this.unsent.has(inviteId) || (await store.positionRequests.claimOwnerTold(claimId, clock()))) {
      const name = (await store.getMemberDetails(person))?.fullName ?? (await nameOf(person));
      try {
        await api.sendMessage(owner, linkStays(name), HTML_OPTIONS);
      } catch (error) {
        logError(logger, error, 'invite_owner_failed');
        if (sendFailure(error) !== 'uncertain') {
          this.unsent.add(inviteId);
          return;
        }
      }
    }
    this.unsent.delete(inviteId);
    await desk.ownerTold(inviteId);
  }

  private counted(userId: number): number {
    const now = this.deps.clock().getTime();
    for (const [id, { since }] of this.tries) if (now - since >= TRIES_WINDOW_MS) this.tries.delete(id);
    const seen = this.tries.get(userId) ?? { since: now, count: 0 };
    seen.count += 1;
    this.tries.set(userId, seen);
    return seen.count;
  }
}
