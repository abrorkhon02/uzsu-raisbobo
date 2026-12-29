import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import type { AccessRegister } from '../accessRegister';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { normalizeEmail } from '../register/fields';
import { sendFailure } from '../reminders/privateSend';
import { notModified } from '../services/batchPages';
import type { Store } from '../store/types';
import { telegramUser } from '../telegramUser';
import { escapeHtml, HTML_OPTIONS } from '../text';
import { decidersOf } from './deciders';
import type { PositionAsked, PositionDesk } from './desk';
import { SETTLE_MS } from './inviteDesk';
import { addsLine, mayChat } from './inviteService';
import type { PositionInvite } from './invites';
import { findAddress, linkClaim, resulting, type LinkDeps } from './link';
import type { PositionLink, PositionNotice, PositionRequest } from './requests';
import { covers, highestOf, mayDecide, placesFor, samePlace, standing, type FileRanks, type PositionDecider, type PositionHolder } from './rules';
import type { TeamGroups } from './teamGroups';
import { invitePress, pressData } from './telegram';
import { POSITION_COUNTRIES, type Place, type Position, type PositionCountry, type TitledPlace } from './types';
import { closedCard, confirmedText, COUNTRY_NAMES, declinedText, joinedAsClaim, joinedNotice, openCard, placeWords, positionCopy, refusedCard, reminderText, roleWords, type CardPerson, type ClosedCard, type OpenCard } from './words';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** After this long without a decision everybody told is reminded once, and then the owner is told. */
const REMIND_AFTER_MS = 2 * DAY;
const OWNER_AFTER_MS = 7 * DAY;
/** The first tries of a link after the decision; then one an hour, until it is given up. */
const EARLY_TRIES_MS = [MINUTE, 6 * MINUTE, 36 * MINUTE];
const GIVE_UP_AFTER_MS = DAY;
/** How long an address without an account is looked up again, once a day. */
const LOOK_FOR_MS = 30 * DAY;
/** How long nobody else is told because Telegram does not say who is in the exec groups. */
const DOUBT_MS = HOUR;

export interface PositionServiceDeps {
  store: LinkDeps['store'] & Pick<Store, 'positionRequests' | 'positionInvites' | 'saveMemberDetails' | 'findRegisterPersonByContact' | 'chatTitles'>;
  linear: LinkDeps['linear'];
  people: LinkDeps['people'];
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'getChatMember' | 'getChat'>;
  access: Pick<Access, 'freshTier' | 'probeMember'>;
  register: AccessRegister;
  desk: PositionDesk;
  groups: Pick<TeamGroups, 'standing'>;
  byFiles: (userId: number) => FileRanks;
  nameOf: (userId: number) => Promise<string>;
  /** The button that opens the app at a target from a private chat; null while the app has no address. */
  button: (target: string) => { url: string } | null;
  /** The address of the details form in the app; null without one. */
  formUrl: string | null;
  /** Hears of a newly confirmed person right after they were told so in private. */
  greeted?: (userId: number) => Promise<void>;
  /** Runs work that nobody waits for. */
  background: (work: () => Promise<void>) => void;
  clock: Clock;
  logger: Logger;
}

/** The form as its person sent it. */
export interface PositionForm {
  fullName: string;
  email: string;
  /** The position in words, for the people search. */
  position: string;
  username: string | null;
}

/** Who decides, with the message they pressed when it was in Telegram. */
export interface PositionPresser {
  userId: number;
  username: string | null;
  messageId?: number;
}

/** `changed`: the claim is not as the card showed it. `gone`: decided already. `held`: the person has the place by now. */
export type PositionDecision = 'confirmed' | 'declined' | 'refused' | 'changed' | 'gone' | 'held' | 'place' | 'title';

/** An open claim as its card shows it. */
interface Shown {
  version: number;
  card: OpenCard;
}

/** Somebody who decides, as the app shows them to the claimant: their role in words, null where they hold none. */
export interface NamedDecider {
  name: string;
  role: string | null;
}

/** Where a person stands with their own position. It never says what the check of the address found. */
export type OwnPosition =
  | { state: 'claimed'; place: TitledPlace; by: NamedDecider[] }
  | { state: 'confirmed'; place: TitledPlace; adjusted: boolean; by: NamedDecider | null; at: Date | null }
  | { state: 'declined'; place: TitledPlace; by: NamedDecider | null; at: Date | null; username: string | null };

/** The card of a claim in the app: an open one with what its reader may confirm instead, or a closed one, which has no address. */
export type AppCard = { claimId: string } & (({ state: 'open'; places: Place[] } & Shown) | { state: 'closed'; card: ClosedCard });

interface Chats {
  countries: PositionCountry[];
  titles: string[];
  /** Telegram answered for every group. */
  sure: boolean;
}

/** What was looked up during one pass, so that Telegram and Linear are asked once. */
interface Pass {
  chats: Map<number, Promise<Chats>>;
  shown: Map<string, Promise<Shown | null>>;
}

/**
 * When a link that did not come off is tried again, from the time of the decision; null when it is settled. With `until`,
 * for a position given by an invite, it is tried up to then and never after.
 */
export function nextTry(link: PositionLink, before: PositionLink | null, decidedAt: Date, now: Date, until: Date | null = null): { link: PositionLink; next: Date | null } {
  const age = now.getTime() - decidedAt.getTime();
  const capped = (at: number): Date => new Date(until === null ? at : Math.min(at, until.getTime()));
  const after = (ms: number): Date => capped(now.getTime() + ms);
  const within = (ms: number): boolean => (until === null ? age < ms : now < until);
  if (link === 'none') return { link, next: within(LOOK_FOR_MS) ? after(DAY) : null };
  if (link !== 'pending') return { link, next: null };
  // Linear answered before that nobody has the address: it is only looked up again.
  if (before === 'none') return { link: 'none', next: within(LOOK_FOR_MS) ? after(HOUR) : null };
  if (!within(GIVE_UP_AFTER_MS)) return { link: 'failed', next: null };
  const early = EARLY_TRIES_MS.find((ms) => ms > age);
  return { link, next: early === undefined ? after(HOUR) : capped(decidedAt.getTime() + early) };
}

/**
 * Everything around a claim that people see in Telegram: the card for whoever decides, what a press does, and what the
 * claimant hears. The tables say what is owed, so a stop at any point is finished by the next tick. Every message is
 * claimed in the store before it is sent, and one whose end is unknown is never sent again.
 */
export class PositionService {
  private running: Promise<unknown> = Promise.resolve();
  /** Holds what a person's form says and the decision about it apart. */
  private readonly persons = new KeyedLock();
  /** The claims whose card this process has sent to everybody it is for. */
  private readonly spread = new Set<string>();
  /** Since when Telegram does not say whether somebody told may still decide. */
  private readonly doubts = new Map<string, number>();

  constructor(private readonly deps: PositionServiceDeps) {}

  /** Stores a form and claims the place in it, none for null and none for the owner. */
  async sent(userId: number, { username, ...form }: PositionForm, wish: TitledPlace | null): Promise<PositionAsked | { outcome: 'saved' }> {
    const { store, desk, register, clock } = this.deps;
    const claimant = { email: form.email, username };
    const asked = await this.persons.run(String(userId), async () => {
      const open = await this.openOf(userId);
      const request = open === null ? null : await store.positionRequests.find(open.id);
      const before = await store.getMemberDetails(userId);
      // Raised before the form is stored: a card with the new name never carries the old version.
      if (request !== null && (request.email !== normalizeEmail(form.email) || request.username !== (username || null) || before?.fullName !== form.fullName)) {
        await store.positionRequests.revise(request.claimId, claimant);
      }
      await store.saveMemberDetails({ telegramId: userId, ...form, now: clock() });
      if (wish === null || userId === register.owner) return { outcome: 'saved' } as const;
      const result = await desk.ask(userId, wish);
      if (result.outcome === 'claimed' || result.outcome === 'waiting') await store.positionRequests.add(result.position.id, claimant);
      return result;
    });
    this.soon();
    return asked;
  }

  /** Decides a claim for somebody who was told of it. Everything is read again, and the first decision wins. */
  async decide(presser: PositionPresser, claimId: string, version: number, choice: 'confirm' | 'decline' | TitledPlace): Promise<PositionDecision> {
    const { store, logger } = this.deps;
    const claim = await store.positions.find(claimId);
    if (claim === null) return 'gone';
    const decision = await this.persons.run(String(claim.userId), () => this.decideNow(presser, claimId, version, choice));
    logger.info({ event: 'position_press', claimId, decision }, 'position decision');
    this.soon();
    return decision;
  }

  /** The place the form opens with: the one that waits, else the highest one the person holds. */
  async placeOf(userId: number): Promise<TitledPlace | null> {
    return (await this.openOf(userId)) ?? highestOf(standing(await this.holder(userId)));
  }

  /** The claim that waits, else what was decided last; null for a person without either. A place read in from the files has no moment: nobody confirmed it. */
  async own(userId: number): Promise<OwnPosition | null> {
    const open = await this.openOf(userId);
    if (open !== null) return { state: 'claimed', place: open, by: await this.confirmers(open) };
    const person = await this.holder(userId);
    // A claim that was adjusted is declined beside the position confirmed for it, which is the answer to it.
    const adjusted = new Set(person.positions.map(({ adjusts }) => adjusts));
    const confirmed = standing(person);
    // A place that was asked for says more than one read in from the files, whichever came later.
    const asked = confirmed.filter(({ source }) => source !== 'files');
    const decided = [...(asked.length > 0 ? asked : confirmed), ...person.positions.filter(({ id, state }) => state === 'declined' && !adjusted.has(id))];
    const time = ({ decidedAt }: Position): number => decidedAt?.getTime() ?? 0;
    const last = decided.sort((a, b) => time(b) - time(a))[0];
    if (last === undefined) return null;
    const about = { place: last, by: last.decidedBy === null ? null : await this.named(last.decidedBy, last.country), at: last.source === 'files' ? null : last.decidedAt };
    if (last.state === 'confirmed') return { ...about, state: 'confirmed', adjusted: last.adjusts !== null };
    return { ...about, state: 'declined', username: await this.deciderUsername(last.id) };
  }

  /** Who said no to this place last, and the username they said it under. */
  async refuser(userId: number, by: number, place: Place): Promise<{ name: string; username: string | null }> {
    const said = (await this.deps.store.positions.of(userId))
      .filter((position) => position.state === 'declined' && position.decidedBy === by && samePlace(position, place))
      .sort((a, b) => b.decidedAt!.getTime() - a.decidedAt!.getTime())[0];
    return { name: await this.deps.nameOf(by), username: said === undefined ? null : await this.deciderUsername(said.id) };
  }

  /** The open claims this person was told of and may decide now. */
  async cards(userId: number): Promise<AppCard[]> {
    const { positions, positionRequests } = this.deps.store;
    const pass: Pass = { chats: new Map(), shown: new Map() };
    const cards: AppCard[] = [];
    for (const { claimId } of await positionRequests.unsettled()) {
      const claim = await positions.find(claimId);
      if (claim?.state !== 'claimed' || !(await this.told(userId, claim))) continue;
      const card = await this.openFor(pass, userId, claim);
      if (card !== null) cards.push(card);
    }
    return cards;
  }

  /** One claim this person was told of, open only while they may decide it; null for everything else. */
  async card(userId: number, claimId: string): Promise<AppCard | null> {
    const claim = await this.deps.store.positions.find(claimId);
    if (claim === null || !(await this.told(userId, claim))) return null;
    if (claim.state === 'claimed') return this.openFor({ chats: new Map(), shown: new Map() }, userId, claim);
    const request = await this.deps.store.positionRequests.find(claimId);
    return { claimId, state: 'closed', card: await this.closed(claim, request?.link ?? null) };
  }

  private async told(userId: number, { id, userId: claimant }: Position): Promise<boolean> {
    return userId !== claimant && (await this.deps.store.positionRequests.notices(id)).some(({ recipient }) => recipient === userId);
  }

  private async openFor(pass: Pass, userId: number, claim: Position): Promise<AppCard | null> {
    const person = await this.holder(claim.userId);
    if ((await this.may(pass, userId, person, claim)) !== true) return null;
    const shown = await this.shown(pass, claim);
    if (shown === null) return null;
    const decider = { ...(await this.holder(userId)), inExecGroupsOf: (await this.chatsOf(pass, userId)).countries };
    return { claimId: claim.id, state: 'open', ...shown, places: placesFor(decider, person, claim) };
  }

  /** Who decides an open claim: those who have its card and still may, else those it goes to next. */
  private async confirmers(claim: Position): Promise<NamedDecider[]> {
    const pass: Pass = { chats: new Map(), shown: new Map() };
    const person = await this.holder(claim.userId);
    const notices = await this.deps.store.positionRequests.notices(claim.id);
    const ids: number[] = [];
    for (const { recipient, state } of notices) {
      if (state !== 'failed' && (await this.may(pass, recipient, person, claim)) === true) ids.push(recipient);
    }
    if (ids.length === 0) {
      const failed = new Set(notices.filter(({ state }) => state === 'failed').map(({ recipient }) => recipient));
      const { people } = await this.candidates(pass, claim, person);
      ids.push(...(decidersOf(claim, person, people.filter(({ userId }) => !failed.has(userId)))[0] ?? []));
    }
    return Promise.all(ids.map((userId) => this.named(userId, claim.country)));
  }

  private async named(userId: number, country: PositionCountry): Promise<NamedDecider> {
    const places = standing(await this.holder(userId));
    const near = highestOf(places.filter((place) => place.country === country)) ?? highestOf(places);
    // A role held elsewhere, as the chairperson's, is told with where it is.
    return { name: await this.deps.nameOf(userId), role: near === null ? null : near.country === country ? roleWords(near) : placeWords(near) };
  }

  private async deciderUsername(claimId: string): Promise<string | null> {
    return (await this.deps.store.positionRequests.find(claimId))?.deciderUsername ?? null;
  }

  /** Sends, links, tells and redraws whatever is owed. One run at a time. */
  tick(): Promise<void> {
    const run = this.running.then(() => this.pass());
    this.running = run.catch(() => undefined);
    return run;
  }

  /** Runs `work` while nothing else stores a form of this person or decides about them. */
  holding<T>(userId: number, work: () => Promise<T>): Promise<T> {
    return this.persons.run(String(userId), work);
  }

  soon(): void {
    this.deps.background(() => this.tick());
  }

  private async openOf(userId: number): Promise<Position | null> {
    return (await this.deps.store.positions.of(userId)).find(({ state }) => state === 'claimed') ?? null;
  }

  private async decideNow(presser: PositionPresser, claimId: string, version: number, choice: 'confirm' | 'decline' | TitledPlace): Promise<PositionDecision> {
    const { store, access, desk, logger } = this.deps;
    const { positionRequests: requests } = store;
    const told = (await requests.notices(claimId)).find(({ recipient }) => recipient === presser.userId);
    const claim = await store.positions.find(claimId);
    if (told === undefined || claim === null || presser.userId === claim.userId) return 'refused';
    // A press proves that a message arrived whose end was unknown.
    if (told.state === 'sending' && presser.messageId !== undefined) await requests.noticeSent(claimId, presser.userId, presser.messageId, version);
    if (claim.state !== 'claimed') return 'gone';
    if ((await access.freshTier(presser.userId)).kind !== 'exec') return 'refused';
    if ((await requests.find(claimId))?.version !== version) return 'changed';
    const { outcome } =
      choice === 'confirm' ? await desk.confirm(presser.userId, claimId) : choice === 'decline' ? await desk.decline(presser.userId, claimId) : await desk.adjust(presser.userId, claimId, choice);
    if (outcome === 'held') await desk.withdraw(claimId);
    // Never named here, so never wrong.
    if (outcome === 'since') return 'place';
    if (outcome === 'confirmed' || outcome === 'declined') {
      // Only the button to write to them depends on it: the decision stands.
      await requests.noteDecider(claimId, presser.username).catch((error: unknown) => logError(logger, error, 'position_decider_failed'));
    }
    return outcome;
  }

  private async pass(): Promise<void> {
    const { store, logger } = this.deps;
    const pass: Pass = { chats: new Map(), shown: new Map() };
    await this.adopt();
    for (const request of await store.positionRequests.unsettled()) {
      try {
        const claim = await store.positions.find(request.claimId);
        if (claim === null) continue;
        if (claim.state === 'claimed') await this.wait(pass, claim, request);
        else await this.conclude(claim, request);
      } catch (error) {
        logError(logger, error, 'position_claim_failed');
      }
    }
    for (const notice of await store.positionRequests.staleNotices()) {
      await this.draw(pass, notice).catch((error: unknown) => logError(logger, error, 'position_draw_failed'));
    }
  }

  /** A stop between a claim and what is kept beside it: the form was stored first, so it says the address. */
  private async adopt(): Promise<void> {
    const { positions, positionRequests, getMemberDetails } = this.deps.store;
    for (const { id, userId, state } of await positions.all()) {
      if (state !== 'claimed' || (await positionRequests.find(id)) !== null) continue;
      await this.persons.run(String(userId), async () => {
        const form = await getMemberDetails.call(this.deps.store, userId);
        if (form !== null) await positionRequests.add(id, { email: form.email, username: null });
      });
    }
  }

  /** An open claim: it is with somebody who may decide it, and after some days they are reminded. */
  private async wait(pass: Pass, claim: Position, request: PositionRequest): Promise<void> {
    const { store, register, clock } = this.deps;
    const { positionRequests: requests } = store;
    const now = clock().getTime();
    const person = await this.holder(claim.userId);
    const notices = await requests.notices(claim.id);
    const able: PositionNotice[] = [];
    let unsure = false;
    for (const notice of notices.filter(({ state }) => state !== 'failed')) {
      const may = await this.may(pass, notice.recipient, person, claim);
      if (may === true) able.push(notice);
      else if (may === null) unsure = true;
      else if (notice.state === 'sent' && notice.drawn !== 0) await this.draw(pass, notice);
    }
    if (able.length > 0 && this.spread.has(claim.id)) this.doubts.delete(claim.id);
    else await this.tell(pass, claim, person, notices, able.length > 0 || !unsure);
    await this.tellInviter(pass, claim, person);

    const age = now - claim.claimedAt!.getTime();
    if (age >= REMIND_AFTER_MS && request.remindedAt === null && able.length > 0 && (await requests.claimReminder(claim.id, clock()))) {
      for (const notice of able) await this.remind(pass, claim, notice);
    }
    const { owner } = register;
    if (age < OWNER_AFTER_MS || request.ownerToldAt !== null || owner === undefined) return;
    const may = await this.may(pass, owner, person, claim);
    if (may === null || !(await requests.claimOwnerTold(claim.id, clock())) || !may) return;
    await this.send(pass, claim, owner);
  }

  /** Sends the card to the first ones who may decide, and to the next when none of them can be reached. */
  private async tell(pass: Pass, claim: Position, person: PositionHolder, notices: readonly PositionNotice[], sure: boolean): Promise<void> {
    const { people, sure: seen } = await this.candidates(pass, claim, person);
    sure &&= seen;
    // Somebody nearer may be missing from the list: they are waited for, but not for ever.
    const now = this.deps.clock().getTime();
    if (sure) this.doubts.delete(claim.id);
    else if (!this.doubts.has(claim.id)) this.doubts.set(claim.id, now);
    if (!sure && now - this.doubts.get(claim.id)! < DOUBT_MS) return;
    for (const turn of decidersOf(claim, person, people)) {
      let reached = false;
      for (const userId of turn) {
        const notice = notices.find(({ recipient }) => recipient === userId);
        const arrived = notice === undefined ? await this.send(pass, claim, userId) : notice.state !== 'failed';
        reached ||= arrived;
      }
      if (!reached) continue;
      this.spread.add(claim.id);
      return;
    }
  }

  /** Somebody joined by an invite and has to be confirmed: its inviter gets the card where they may decide, else a word of it. */
  private async tellInviter(pass: Pass, claim: Position, person: PositionHolder): Promise<void> {
    const { positionInvites, positionRequests: requests } = this.deps.store;
    const invite = await positionInvites.byClaim(claim.id);
    if (invite === null || (await requests.notices(claim.id)).some(({ recipient }) => recipient === invite.inviter)) return;
    const may = await this.may(pass, invite.inviter, person, claim);
    if (may === null) return;
    if (may) {
      await this.send(pass, claim, invite.inviter);
      return;
    }
    // Kept as a closed card: it becomes an open one if they may decide after all.
    await this.once(claim.id, invite.inviter, async () => ({ text: joinedAsClaim(await this.person(claim, claim), samePlace(claim, invite) && claim.title === invite.title) }));
  }

  /** Everybody who could decide the claim, with the exec groups they are in now. Telegram is asked only about those who could. */
  private async candidates(pass: Pass, claim: Position, person: PositionHolder): Promise<{ people: PositionDecider[]; sure: boolean }> {
    const { register } = this.deps;
    const people: PositionDecider[] = [];
    let sure = true;
    for (const userId of new Set([...register.exec, ...(register.owner === undefined ? [] : [register.owner])])) {
      const holder = await this.holder(userId);
      if (!mayDecide({ ...holder, inExecGroupsOf: POSITION_COUNTRIES }, person, [claim])) continue;
      const chats = await this.chatsOf(pass, userId);
      sure &&= chats.sure;
      people.push({ ...holder, inExecGroupsOf: chats.countries });
    }
    return { people, sure };
  }

  /** The one card to this person about this claim. False when it certainly did not arrive. */
  private async send(pass: Pass, claim: Position, userId: number): Promise<boolean> {
    const { store, logger } = this.deps;
    const { positionRequests: requests } = store;
    const shown = await this.shown(pass, claim);
    // Decided meanwhile: nobody else has to be told.
    if (shown === null || !(await requests.claimNotice(claim.id, userId))) return true;
    const old = await this.replacedCard(claim, userId);
    if (old !== null) {
      // The card they have shows the new claim from now on, without a new message.
      await requests.drew(old.claimId, userId, 0);
      await requests.noticeSent(claim.id, userId, old.messageId!, 0);
      return true;
    }
    const outcome = await this.message(userId, openCard(shown.card), this.keys(claim.id, shown.version));
    logger.info({ event: 'position_card', claimId: claim.id, outcome: typeof outcome === 'number' ? 'sent' : outcome }, 'position card');
    if (outcome === 'uncertain') return true;
    if (typeof outcome === 'number') await requests.noticeSent(claim.id, userId, outcome, shown.version);
    else await requests.noticeFailed(claim.id, userId);
    return typeof outcome === 'number';
  }

  /** The message about a claim this one replaced that still shows it as open. */
  private async replacedCard({ id, userId }: Position, recipient: number): Promise<PositionNotice | null> {
    const { positions, positionRequests } = this.deps.store;
    for (const old of await positions.of(userId)) {
      if (old.id === id || old.endedWhy !== 'replaced') continue;
      const notice = (await positionRequests.notices(old.id)).find((row) => row.recipient === recipient && row.state === 'sent' && row.drawn !== 0);
      if (notice !== undefined) return notice;
    }
    return null;
  }

  /** Under the card that is there, or the card itself where nobody knows whether it arrived. */
  private async remind(pass: Pass, claim: Position, { recipient, state, messageId }: PositionNotice): Promise<void> {
    if (state === 'sent') {
      await this.message(recipient, reminderText(await this.person(claim, claim)), undefined, messageId!);
      return;
    }
    const shown = await this.shown(pass, claim);
    if (shown === null) return;
    const outcome = await this.message(recipient, openCard(shown.card, true), this.keys(claim.id, shown.version));
    if (typeof outcome === 'number') await this.deps.store.positionRequests.noticeSent(claim.id, recipient, outcome, shown.version);
  }

  /** A claim that is not open any more: the link to Linear, and the one message to its person. */
  private async conclude(claim: Position, request: PositionRequest): Promise<void> {
    const { store, register, clock, logger } = this.deps;
    const { positionRequests: requests } = store;
    this.spread.delete(claim.id);
    this.doubts.delete(claim.id);
    const position = await resulting(store.positions, claim.id);
    if (position === null) await this.hear(claim, () => this.declined(claim, request));
    if (position?.state !== 'confirmed') {
      await requests.setLink(claim.id, 'skipped', null);
      return;
    }
    const now = clock();
    if (request.link === 'waiting') {
      // The person does not wait for the word of the inviter to hear that they are in.
      if (await this.hear(claim, async () => ({ text: await this.confirmed(claim, position, request, request.link) }))) await this.greetNew(claim, position);
      await this.tellJoined(claim, request);
      if (request.linkNext !== null && request.linkNext > now) return;
      // The inviter never said a word: the address goes, and nothing is linked.
      for (const { recipient, state } of await requests.notices(claim.id)) if (state === 'sent') await requests.drew(claim.id, recipient, null);
      await requests.setLink(claim.id, 'skipped', null);
      return;
    }
    if (request.link !== null && request.linkNext !== null && request.linkNext > now) return;
    const { link, next } = nextTry(await linkClaim({ ...this.deps, access: register }, claim.id), request.link, position.decidedAt!, now, request.linkUntil);
    const heard = await this.hear(claim, async () => ({ text: await this.confirmed(claim, position, request, link) }));
    // Never under a word of something that did not work.
    if (heard && link !== 'failed') await this.greetNew(claim, position);
    const { owner } = register;
    if (link === 'failed' && owner !== undefined && owner !== claim.userId && (await requests.claimNotice(claim.id, owner))) {
      const outcome = await this.message(owner, closedCard(await this.closed(claim, link)));
      if (typeof outcome === 'number') await requests.noticeSent(claim.id, owner, outcome, 0);
      else if (outcome !== 'uncertain') await requests.noticeFailed(claim.id, owner);
    }
    // Before the state is written: a stop between the two tries the link again, and no card keeps the old one.
    if (link !== request.link) {
      for (const { recipient, state } of await requests.notices(claim.id)) if (state === 'sent' && !(heard && recipient === claim.userId)) await requests.drew(claim.id, recipient, null);
    }
    await this.tellJoined(claim, { ...request, link });
    await requests.setLink(claim.id, link, next);
    logger.info({ event: 'position_concluded', claimId: claim.id, link }, 'position claim concluded');
  }

  /** New is somebody who held no position before this one, and whom no file knows. */
  private async greetNew(claim: Position, position: Position): Promise<void> {
    const { store, byFiles, greeted, logger } = this.deps;
    if (greeted === undefined) return;
    try {
      const earlier = (await store.positions.of(claim.userId)).some((other) => other.id !== claim.id && other.id !== position.id && (other.state === 'confirmed' || other.state === 'ended') && other.decidedAt !== null);
      const { owner, exec, leads, holds } = byFiles(claim.userId);
      if (!earlier && !owner && !exec && leads.length === 0 && holds.length === 0) await greeted(claim.userId);
    } catch (error) {
      logError(logger, error, 'sticker_greeting_failed');
    }
  }

  /**
   * The one message to the claimant about the end of the claim. True when it was sent now. The words are made only while
   * it is owed, and before it is claimed, so that a failure there leaves it owed.
   */
  private async hear(claim: Position, words: () => Promise<{ text: string; keys?: InlineKeyboard }>): Promise<boolean> {
    const notices = await this.deps.store.positionRequests.notices(claim.id);
    if (notices.some(({ recipient }) => recipient === claim.userId)) return false;
    const made = await words();
    return this.once(claim.id, claim.userId, () => Promise.resolve(made));
  }

  /** The one closed message to this person about this claim. True when it was sent now. */
  private async once(claimId: string, userId: number, words: () => Promise<{ text: string; keys?: InlineKeyboard; due?: boolean }>): Promise<boolean> {
    const { positionRequests: requests } = this.deps.store;
    if (!(await requests.claimNotice(claimId, userId))) return false;
    const { text, keys, due } = await words();
    const outcome = await this.message(userId, text, keys);
    if (outcome === 'uncertain') return false;
    if (typeof outcome === 'number') await requests.noticeSent(claimId, userId, outcome, due === true ? null : 0);
    else await requests.noticeFailed(claimId, userId);
    return typeof outcome === 'number';
  }

  /** The one notice to the inviter about somebody their invite confirmed. */
  private async tellJoined(claim: Position, request: PositionRequest): Promise<void> {
    const invite = await this.confirming(claim.id, request);
    if (invite === null) return;
    const open = this.mayAct(invite);
    await this.once(claim.id, invite.inviter, () => this.joined(claim, request, invite));
    if (open) await this.overtaken(invite);
  }

  /** Whether the inviter can still press the buttons of the notice. */
  private mayAct({ takenAt, disownedAt }: PositionInvite): boolean {
    return disownedAt === null && this.deps.clock().getTime() < takenAt!.getTime() + SETTLE_MS;
  }

  /** A notice whose end came while it was written may still show address and buttons, so it is written again. */
  private async overtaken({ claimId, inviter }: PositionInvite): Promise<void> {
    const now = await this.deps.store.positionInvites.byClaim(claimId!);
    if (now === null || !this.mayAct(now)) await this.deps.store.positionRequests.drew(claimId!, inviter, null);
  }

  /** The invite that confirmed this claim; null for one that somebody has decided. */
  private confirming(claimId: string, { linkUntil }: PositionRequest): Promise<PositionInvite | null> {
    return linkUntil === null ? Promise.resolve(null) : this.deps.store.positionInvites.byClaim(claimId);
  }

  /** The notice as it is now. The address stands in it only together with a button, which is how it is known in a reply. `due`: Telegram did not say who is in the group, so it is written again. */
  private async joined(claim: Position, { link, email }: PositionRequest, invite: PositionInvite): Promise<{ text: string; keys?: InlineKeyboard; due: boolean }> {
    const { store, groups, api } = this.deps;
    const position = await resulting(store.positions, claim.id);
    const state = invite.disownedAt !== null ? 'disowned' : position?.state === 'confirmed' ? 'stands' : 'gone';
    const open = state === 'stands' && this.mayAct(invite);
    // A settled request holds no address any more; the register has the linked one.
    const linked = link === 'linked' ? ((await store.findRegisterPersonByContact({ telegramId: claim.userId }))?.email ?? null) : null;
    const inGroup = state === 'gone' ? null : await groups.standing(position ?? claim, claim.userId);
    const group = state === 'stands' && inGroup === 'closed' ? 'add' : state === 'disowned' && inGroup === 'in' ? 'remove' : null;
    const person = await this.person(claim, position ?? claim);
    // "Not them" deleted their form: the account's own name is the one the group lists them under.
    if (state === 'disowned' && (await store.getMemberDetails(claim.userId)) === null) person.name = (await telegramUser(api, [], claim.userId))?.name ?? person.name;
    const text = joinedNotice({ ...person, state, email: open ? (email ?? linked) : null, link, group });
    const due = inGroup === 'unknown';
    if (!open) return { text, due };
    const keys = new InlineKeyboard();
    if (link === 'waiting') keys.text(positionCopy.linkLinear, invitePress('l', invite.id)).row();
    return { text, due, keys: keys.text(positionCopy.notThem, invitePress('x', invite.id)) };
  }

  private async confirmed(claim: Position, position: Position, request: PositionRequest, link: PositionLink | null): Promise<string> {
    const decider = position.decidedBy === null ? '' : await this.deps.nameOf(position.decidedBy);
    const text = confirmedText({ place: position, adjusted: position.id !== claim.id, link, decider });
    // Of a position an invite gave: who adds them, unless they are in the group or the app offers them the way into it.
    const invite = await this.confirming(claim.id, request);
    if (invite === null) return text;
    const group = await this.deps.groups.standing(position, claim.userId);
    if (group === 'open' || group === 'in' || (await mayChat(this.deps.access, claim.userId))) return text;
    return `${text}\n${escapeHtml(await addsLine(this.deps, position.decidedBy ?? invite.inviter, position))}`;
  }

  private declined(claim: Position, { deciderUsername }: PositionRequest): Promise<{ text: string; keys?: InlineKeyboard }> {
    const keys = new InlineKeyboard();
    if (this.deps.formUrl !== null) keys.webApp(positionCopy.changePosition, this.deps.formUrl);
    if (deciderUsername !== null) keys.url(positionCopy.message, `https://t.me/${deciderUsername}`);
    return Promise.resolve({ text: declinedText, ...(keys.inline_keyboard.flat().length === 0 ? {} : { keys }) });
  }

  /** Makes a message show its claim as it stands. */
  private async draw(pass: Pass, notice: PositionNotice): Promise<void> {
    const { store, api, logger } = this.deps;
    const { claimId, recipient, messageId } = notice;
    const claim = await store.positions.find(claimId);
    const request = await store.positionRequests.find(claimId);
    if (claim === null || request === null || messageId === null) return;
    let text: string;
    let keys: InlineKeyboard | undefined;
    let drawn: number | null = 0;
    let open: PositionInvite | null = null;
    if (claim.state === 'claimed') {
      const may = await this.may(pass, recipient, await this.holder(claim.userId), claim);
      const shown = may === true ? await this.shown(pass, claim) : null;
      if (may === null || (may && shown === null)) return;
      if (shown === null) {
        // Closed already, and still not theirs.
        if (notice.drawn === 0) return;
        text = refusedCard(await this.person(claim, claim));
      } else {
        text = openCard(shown.card);
        keys = this.keys(claimId, shown.version);
        drawn = shown.version;
      }
    } else if (recipient === claim.userId) {
      const position = await resulting(store.positions, claimId);
      if (position === null) ({ text, keys } = await this.declined(claim, request));
      else text = await this.confirmed(claim, position, request, request.link);
    } else {
      const invite = await this.confirming(claimId, request);
      if (invite?.inviter === recipient) {
        if (this.mayAct(invite)) open = invite;
        const notice = await this.joined(claim, request, invite);
        ({ text, keys } = notice);
        if (notice.due) drawn = null;
      } else {
        text = closedCard(await this.closed(claim, request.link));
        if (request.username !== null && (await resulting(store.positions, claimId))?.state === 'confirmed') keys = new InlineKeyboard().url(positionCopy.message, `https://t.me/${request.username}`);
      }
    }
    try {
      await api.editMessageText(recipient, messageId, text, { ...HTML_OPTIONS, ...(keys === undefined ? {} : { reply_markup: keys }) });
    } catch (error) {
      const lost = error instanceof GrammyError && (error.error_code === 400 || error.error_code === 403);
      if (!notModified(error)) logError(logger, error, 'position_edit_failed');
      // An edit may be made twice, so all but a message that is gone is tried again.
      if (!notModified(error)) {
        if (!lost) return;
        drawn ??= 0;
        open = null;
      }
    }
    await store.positionRequests.drew(claimId, recipient, drawn);
    if (open !== null) await this.overtaken(open);
  }

  /** The card of a claim that is not open any more, without the address. */
  private async closed(claim: Position, link: PositionLink | null): Promise<ClosedCard> {
    const { store, nameOf } = this.deps;
    const position = await resulting(store.positions, claim.id);
    const place = position ?? claim;
    let status: ClosedCard['status'] = position === null ? 'Not confirmed' : 'Confirmed';
    let [by, at] = [place.decidedBy, place.decidedAt];
    if (position !== null && position.decidedBy === null) {
      // It ended undecided: its person has the place by now, or named another one.
      const held = (await store.positions.of(claim.userId)).find((other) => other.state === 'confirmed' && covers(other, claim));
      status = held === undefined ? 'Changed' : 'Already confirmed';
      [by, at] = held === undefined ? [claim.userId, claim.endedAt] : [held.decidedBy, held.decidedAt];
    }
    const person = await this.person(claim, place);
    const name = by === null ? null : by === claim.userId ? person.name : await nameOf(by);
    return { ...person, status, by: name, at, ...(status === 'Confirmed' ? { link } : {}) };
  }

  private async person({ id, userId }: Position, place: TitledPlace): Promise<CardPerson> {
    const { store, nameOf } = this.deps;
    const [form, request] = [await store.getMemberDetails(userId), await store.positionRequests.find(id)];
    return { userId, name: form?.fullName ?? (await nameOf(userId)), username: request?.username ?? null, place };
  }

  /** The open card, looked up once a pass; null when the claim is decided. */
  private shown(pass: Pass, claim: Position): Promise<Shown | null> {
    const known = pass.shown.get(claim.id);
    if (known !== undefined) return known;
    const made = this.makeCard(pass, claim);
    pass.shown.set(claim.id, made);
    return made;
  }

  private async makeCard(pass: Pass, { id, userId }: Position): Promise<Shown | null> {
    const { store, linear, people, register, clock, logger } = this.deps;
    // Name, address and version belong together, so no form is stored between their reads.
    const seen = await this.persons.run(String(userId), async () => {
      const claim = await store.positions.find(id);
      const request = await store.positionRequests.find(id);
      if (claim?.state !== 'claimed' || request === null || request.email === null) return null;
      return { claim, version: request.version, email: request.email, person: await this.person(claim, claim) };
    });
    if (seen === null) return null;
    const { claim, version, email, person } = seen;
    const { titles, countries } = await this.chatsOf(pass, userId);
    const found = await findAddress({ linear, people, access: register, store, clock, logger }, userId, email);
    const inExecGroup = claim.country === 'Global' ? countries.length > 0 : countries.includes(claim.country);
    return { version, card: { ...person, email, groups: titles, inExecGroup, found } };
  }

  private keys(claimId: string, version: number): InlineKeyboard {
    const adjust = this.deps.button(`position-${claimId}`);
    const keys = new InlineKeyboard().text(positionCopy.confirm, pressData('c', claimId, version)).row();
    if (adjust !== null) keys.webApp(positionCopy.adjust, adjust.url);
    return keys.text(positionCopy.decline, pressData('n', claimId, version));
  }

  /** Whether somebody may decide this claim now; null when Telegram does not say. */
  private async may(pass: Pass, userId: number, person: PositionHolder, claim: Position): Promise<boolean | null> {
    const { countries, sure } = await this.chatsOf(pass, userId);
    if (mayDecide({ ...(await this.holder(userId)), inExecGroupsOf: countries }, person, [claim])) return true;
    return sure ? false : null;
  }

  private async holder(userId: number): Promise<PositionHolder> {
    return { userId, files: this.deps.byFiles(userId), positions: await this.deps.store.positions.of(userId) };
  }

  private chatsOf(pass: Pass, userId: number): Promise<Chats> {
    const known = pass.chats.get(userId);
    if (known !== undefined) return known;
    const asked = this.askChats(userId);
    pass.chats.set(userId, asked);
    return asked;
  }

  private async askChats(userId: number): Promise<Chats> {
    const { register, access, store } = this.deps;
    const found: { chatId: number; country: PositionCountry | null; exec: PositionCountry | null }[] = [];
    let sure = true;
    for (const { chatId, country, kind } of register.groups) {
      const status = await access.probeMember(userId, chatId);
      if (status === 'allowed') found.push({ chatId, country, exec: kind === 'exec' ? country : null });
      else if (status === 'unknown' && kind === 'exec') sure = false;
    }
    const titles = await store.chatTitles(found.map(({ chatId }) => chatId));
    return {
      countries: [...new Set(found.flatMap(({ exec }) => (exec === null ? [] : [exec])))],
      titles: found.map(({ chatId, country }) => titles.get(chatId)?.trim() || (country === null ? positionCopy.group : COUNTRY_NAMES[country])),
      sure,
    };
  }

  /** The id of the message, or why there is none. */
  private async message(userId: number, text: string, keys?: InlineKeyboard, under?: number): Promise<number | ReturnType<typeof sendFailure>> {
    try {
      const sent = await this.deps.api.sendMessage(userId, text, {
        ...HTML_OPTIONS,
        ...(keys === undefined ? {} : { reply_markup: keys }),
        ...(under === undefined ? {} : { reply_parameters: { message_id: under, allow_sending_without_reply: true } }),
      });
      return sent.message_id;
    } catch (error) {
      logError(this.deps.logger, error, 'position_message_failed');
      return sendFailure(error);
    }
  }
}
