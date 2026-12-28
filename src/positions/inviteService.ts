import { InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { sendFailure } from '../reminders/privateSend';
import type { Store } from '../store/types';
import { telegramUser } from '../telegramUser';
import { HTML_OPTIONS } from '../text';
import { SETTLE_MS, type InviteDesk, type InviteOpened, type InviteTaken } from './inviteDesk';
import type { InviteForm } from './invites';
import type { PositionService } from './service';
import type { GroupButton, TeamGroups } from './teamGroups';
import type { TitledPlace } from './types';
import { firstName, greetingText, inviteGone, inviteOften, joinedWords, joinText, linkStays, positionCopy, waitingText, writeTo } from './words';

/** This many codes one person may try within the window, right ones too. */
const MAX_TRIES = 10;
const TRIES_WINDOW_MS = 10 * 60 * 1000;

export interface InviteServiceDeps {
  store: Pick<Store, 'positionInvites' | 'positionRequests' | 'getMemberDetails'>;
  desk: InviteDesk;
  positions: Pick<PositionService, 'own' | 'holding' | 'soon'>;
  groups: Pick<TeamGroups, 'button'>;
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

/** Where somebody stands who took an invite. */
export type InviteStanding = { state: 'joined'; text: string; group: GroupButton | null } | { state: 'waiting'; by: { name: string; role: string | null }[]; text: string };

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
      const standing = await this.standing(userId, opened.position);
      return { text: standing.text, ...(standing.state === 'joined' && standing.group !== null ? { keys: new InlineKeyboard().url(standing.group.text, standing.group.url) } : {}) };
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

  async standing(userId: number, { state, ...place }: TitledPlace & { state: string }): Promise<InviteStanding> {
    if (state === 'confirmed') return { state: 'joined', text: joinedWords(place), group: await this.deps.groups.button(place, userId) };
    const own = await this.deps.positions.own(userId);
    const by = own?.state === 'claimed' ? own.by : [];
    return { state: 'waiting', by, text: waitingText(by.map(({ name }) => name)) };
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
    await store.positionRequests.noticeSent(invite.claimId, userId, messageId, 0);
    let press: InvitePress = 'refused';
    if ((await access.freshTier(userId)).kind === 'exec') {
      const { outcome } = choice === 'link' ? await desk.linkLinear(userId, inviteId) : await desk.notThem(userId, inviteId);
      press = outcome === 'started' || outcome === 'ended' ? 'done' : outcome;
    }
    logger.info({ event: 'invite_press', inviteId, choice, press }, 'invite press');
    await store.positionRequests.drew(invite.claimId, userId, null);
    positions.soon();
    return press;
  }

  /** Takes buttons and address from the notices whose seven days are over, tidies, and tells the owner of links that stay. */
  async tick(): Promise<void> {
    const { store, desk, clock, logger } = this.deps;
    for (const { claimId, inviter } of await store.positionInvites.settling(new Date(clock().getTime() - SETTLE_MS))) {
      if (claimId !== null) await store.positionRequests.drew(claimId, inviter, null);
    }
    for (const invite of await desk.tidy()) {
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
