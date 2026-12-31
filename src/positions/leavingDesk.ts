import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import type { AccessGroup } from '../accessRegister';
import type { Clock } from '../clock';
import { editHtmlMessage } from '../format/deliver';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import { sendFailure } from '../reminders/privateSend';
import { notModified } from '../services/batchPages';
import type { Store } from '../store/types';
import { HTML_OPTIONS } from '../text';
import type { PersonLeftPayload } from '../tools/positionSchemas';
import { UNNAMED_PERSON } from './directory';
import { againOf, endedBy, type Departure } from './departures';
import type { GroupLeavings } from './groupLeavings';
import { questionText } from './groupLeavingTelegram';
import type { LeavingTasks } from './leavingTasks';
import type { Leaving } from './leaving';
import type { LeavingLinear } from './leavingLinear';
import type { LeavingRights } from './leavingRights';
import { beforeFacts, handLabel, isLate, leavingCopy, leavingText, leftTitle, leftWords, ownerTasksText, placesWords, shownLeaving, viewAfter, withOpenTasks, type GroupsFound, type LeavingShown, type LeavingView, type LeftNote } from './leavingWords';
import { decidesFrom, standing } from './rules';
import { POSITION_COUNTRIES, type Position, type PositionCountry, type PositionStore, type PositionTeam } from './types';
import { COUNTRY_NAMES, positionCopy, TEAM_NAMES } from './words';

/** A group whose title Rais has not seen yet, by its team or its kind. */
const groupName = ({ team, kind }: AccessGroup, country: PositionCountry): string => `${COUNTRY_NAMES[country]} ${(TEAM_NAMES as Partial<Record<string, string>>)[team ?? ''] ?? team ?? kind}`;

const PREFIX = 'left:';
/** The buttons under the card of a leaving that was pressed. */
export const LEFT_CALLBACK = /^left:(b|a|r):([0-9a-f-]{36})$/;
/** What a button under it does, by the letter Telegram brings back. */
export const LEFT_CHOICES = { b: 'back', a: 'again', r: 'again_back' } as const;
type LeavingChoice = (typeof LEFT_CHOICES)[keyof typeof LEFT_CHOICES];
export const isLeftPress = (data: string | undefined): boolean => data?.startsWith(PREFIX) === true;

export interface LeavingDeskDeps {
  store: Pick<Store, 'departures' | 'leavingCards' | 'chatTitles' | 'claimJobRun' | 'retryJobRun' | 'finishJobRun' | 'failJobRun'>;
  leaving: Pick<Leaving, 'look' | 'leftToday' | 'leave' | 'retry' | 'takeBack' | 'groupsLeft'>;
  /** Null while nobody is asked about somebody who left a group. */
  groupLeavings: () => Pick<GroupLeavings, 'answer'> | null;
  rights: LeavingRights;
  linear: Pick<LeavingLinear, 'found'>;
  /** The open tasks of those who left. */
  tasks: Pick<LeavingTasks, 'onCard' | 'forget' | 'suspendedOf'>;
  /** The button that opens the app at what `target` names; null where the app has no address. */
  button: (target: string) => { kind: 'web_app' | 'url'; url: string } | null;
  positions: PositionStore;
  access: Pick<Access, 'freshTier'>;
  memory: Pick<ChatMemory, 'recordEdit'>;
  api: Pick<Api, 'editMessageText' | 'sendMessage'>;
  /** Who hears of the open tasks nobody else can hand over; undefined when nobody is named. */
  owner: number | undefined;
  /** What people are called, as the People page and list_positions call them. */
  names: (userIds: readonly number[]) => Promise<ReadonlyMap<number, string>>;
  clock: Clock;
  logger: Logger;
}

/** `gone`: no position there. `going`: it is under way already. */
export type LeavingDrafted = { card: PersonLeftPayload } | { outcome: 'gone' | 'refused' | 'unknown' | 'last_leadership' | 'going' };
export type LeftPressed = { departure: string } | { note: LeftNote };
export interface LeftSince {
  name: string;
  place: string;
  at: Date;
}

const NOTES: Record<'gone' | 'refused' | 'unknown' | 'last_leadership' | 'late', LeftNote> = { late: 'left_late', gone: 'left_gone', refused: 'left_refused', unknown: 'left_unknown', last_leadership: 'left_last' };
const noGroups: GroupsFound = { titles: [], unsure: false, access: 'none' };

/** The card of somebody who leaves: what it says before the press, what the press does, and how it stands afterwards. */
export class LeavingDesk {
  private readonly lock = new KeyedLock();
  /** What was worked out last of a departure, with the state it was worked out for. */
  private readonly views = new Map<string, { sig: string; shown: LeavingShown }>();
  /** The state each card was drawn for; empty after a start, so that every card of the last day is drawn once again. */
  private readonly drawn = new Map<string, string>();
  /** The cards drawn of each departure. */
  private readonly drawnOf = new Map<string, Set<string>>();

  constructor(private readonly deps: LeavingDeskDeps) {}

  /** The branches in which `actor` may end what this person holds, or take back that they left, each with what the card would be headed; never for themself. */
  async mayEnd(actor: number, userId: number): Promise<{ country: PositionCountry; label: string }[]> {
    if (actor === userId) return [];
    const places = standing(await this.deps.rights.read(userId, this.deps.positions));
    const may: { country: PositionCountry; label: string }[] = [];
    for (const country of POSITION_COUNTRIES) {
      const held = places.some((place) => place.country === country);
      // Only for one who left within the day is Telegram asked about a branch they hold nothing in.
      const last = held ? null : await this.deps.store.departures.latest(userId, country);
      if (!held && (last?.state !== 'left' || isLate(last, this.deps.clock()))) continue;
      if ((await this.deps.leaving.look(actor, userId, country)).outcome !== (held ? 'allowed' : 'left')) continue;
      may.push({ country, label: leftTitle(country, places.some((place) => place.country !== country)) });
    }
    return may;
  }

  /** The card for this person, or why there is none: of one who left within the day, how that stands, with Take back. Nothing ends by it. */
  async draft(actor: number, askerName: string, userId: number, country: PositionCountry, asks?: PersonLeftPayload['asks']): Promise<LeavingDrafted> {
    const { leaving, linear, positions, store } = this.deps;
    const look = await leaving.look(actor, userId, country);
    const base = { kind: 'person_left' as const, askerName, userId, country, ...(asks === undefined ? {} : { asks }) };
    const elsewhere = async (): Promise<Position[]> => standing(await this.deps.rights.read(userId, positions)).filter((position) => position.country !== country);
    if (look.outcome === 'under_way') {
      const departure = await store.departures.find(look.id);
      if (departure === null || departure.stopped === null) return { outcome: 'going' };
      const { name, place, facts } = await this.withTasks(departure, await this.show(departure), actor);
      return { card: { ...base, name, place, title: leftTitle(country, (await elsewhere()).length > 0), facts, again: departure.id } };
    }
    if (look.outcome === 'left') {
      // "Left" on a question says that they are gone, so it never opens the way back.
      const departure = asks === undefined ? await store.departures.find(look.id) : null;
      if (departure === null) return { outcome: 'gone' };
      const { name, place, facts } = await this.withTasks(departure, await this.show(departure), actor);
      return { card: { ...base, name, place, title: leftTitle(country, (await elsewhere()).length > 0), facts, back: departure.id } };
    }
    if (look.outcome !== 'allowed') return { outcome: look.outcome };
    const stays = await elsewhere();
    const [name, found, groups] = await Promise.all([this.name(userId), linear.found(actor, userId, country), this.groups({ userId, country })]);
    return { card: { ...base, name, place: placesWords(look.places), title: leftTitle(country, stays.length > 0), facts: beforeFacts({ name, stays, linear: found, groups, all: actor === this.deps.owner }) } };
  }

  /** The confirming press. The rights are asked again by the leaving itself. */
  async press(actor: number, { userId, country, again, back, asks }: PersonLeftPayload, cardId: string): Promise<LeftPressed> {
    const { leaving, groupLeavings } = this.deps;
    if (again !== undefined) {
      const { outcome } = await leaving.retry(actor, again, 'again');
      if (outcome === 'gone' && !(await this.moved(again, 'again'))) return { note: 'left_changed' };
      // Somebody else was quicker, which the card then shows.
      return outcome === 'refused' || outcome === 'unknown' ? { note: NOTES[outcome] } : { departure: again };
    }
    if (back !== undefined) {
      const { outcome } = await leaving.takeBack(actor, back);
      return outcome === 'refused' || outcome === 'unknown' || outcome === 'late' ? { note: NOTES[outcome] } : { departure: back };
    }
    const questions = groupLeavings();
    let answered = asks === undefined || questions === null ? null : await questions.answer(actor, asks.id, true, cardId);
    // The question may be over while the person is still there.
    if (answered === null || answered.outcome === 'gone' || answered.outcome === 'stays') answered = await leaving.leave(actor, userId, country, cardId);
    if (answered.outcome === 'stays') return { note: 'left_gone' };
    if ('id' in answered) {
      if (asks !== undefined) await this.closeQuestion(actor, userId, asks.messageId);
      return { departure: answered.id };
    }
    return { note: NOTES[answered.outcome] };
  }

  /** The departure a press on this card began, tried again or took back before the process stopped; null when nothing moved. */
  async begunBy(cardId: string, { again, back }: Pick<PersonLeftPayload, 'again' | 'back'>): Promise<string | null> {
    if (back !== undefined) return (await this.moved(back, 'back')) ? back : null;
    if (again !== undefined) return (await this.moved(again, 'again')) ? again : null;
    return (await this.deps.store.departures.find(cardId))?.id ?? null;
  }

  /** Whether the departure of a "Take back" or a "Try again" goes that way by now, or has gone it. */
  private async moved(id: string, way: 'again' | 'back'): Promise<boolean> {
    const departure = await this.deps.store.departures.find(id);
    if (departure === null) return false;
    return way === 'back' ? againOf(departure) === 'again_back' : departure.stopped === null && againOf(departure) === way;
  }

  /** "Take back" or "Try again" on the card; the words for a press that did nothing. Only a card of this very person takes one. */
  async act(actor: number, cardId: string, choice: LeavingChoice): Promise<{ state: 'done' | 'refused'; text?: string }> {
    const { leaving, store } = this.deps;
    const card = (await store.leavingCards()).find(({ id }) => id === cardId);
    // After two days the card is no longer kept; what stopped is tried again by asking anew.
    if (card === undefined) return { state: 'refused', text: leavingCopy.toastGone };
    if (card.telegramUserId !== actor) return { state: 'refused', text: leavingCopy.toastRefused };
    const { outcome } = choice === 'back' ? await leaving.takeBack(actor, card.departure) : await leaving.retry(actor, card.departure, choice);
    await this.redraw(card.departure);
    if (outcome === 'returning' || outcome === 'going_on') return { state: 'done' };
    const text = { late: leavingCopy.toastLate, refused: leavingCopy.toastRefused, unknown: leavingCopy.toastUnknown, gone: leavingCopy.toastGone }[outcome];
    return { state: 'refused', text };
  }

  /** The same press from the app, with the card as it stands after it; the card of somebody else is not told. */
  async actInApp(actor: number, cardId: string, choice: LeavingChoice): Promise<{ state: 'done' | 'refused'; text?: string; leaving?: LeavingView }> {
    const result = await this.act(actor, cardId, choice);
    const card = (await this.deps.store.leavingCards()).find(({ id, telegramUserId }) => id === cardId && telegramUserId === actor);
    const leaving = card === undefined ? null : await this.view(card.departure, actor);
    return leaving === null ? result : { ...result, leaving };
  }

  /** The accounts of somebody who left that no listing by address finds, so that Rais can still list their tasks. */
  async suspendedAccounts(reader: number, userId: number): Promise<string[]> {
    const left: PositionCountry[] = [];
    for (const country of POSITION_COUNTRIES) {
      const state = (await this.deps.store.departures.latest(userId, country))?.state;
      if (state === 'left' || state === 'leaving') left.push(country);
    }
    return left.length === 0 ? [] : this.deps.tasks.suspendedOf(reader, userId, left);
  }

  /** The card of a departure as the app draws it for `actor`, whose card it is; null without one. */
  async view(departureId: string, actor: number): Promise<LeavingView | null> {
    const departure = await this.deps.store.departures.find(departureId);
    return departure === null ? null : viewAfter(await this.withTasks(departure, await this.show(departure), actor));
  }

  /** The departure behind the person's own card; null for any other card. */
  async departureOf(actor: number, cardId: string): Promise<Departure | null> {
    const card = (await this.deps.store.leavingCards()).find(({ id, telegramUserId }) => id === cardId && telegramUserId === actor);
    return card === undefined ? null : this.deps.store.departures.find(card.departure);
  }

  /** Counts the open tasks again and draws the cards of a departure anew, as after a hand-over. Never rejects. */
  async tasksChanged(departureId: string): Promise<void> {
    this.deps.tasks.forget(departureId);
    for (const id of this.drawnOf.get(departureId) ?? []) this.drawn.delete(id);
    await this.redraw(departureId);
  }

  /** The card with how many tasks wait for a new person, for whoever may hand them over. */
  private async withTasks(departure: Departure, shown: LeavingShown, actor: number): Promise<LeavingShown> {
    const open = await this.deps.tasks.onCard(actor, departure);
    return open === undefined ? shown : withOpenTasks(shown, open);
  }

  /** After every stored change of a confirmed departure: draws its cards, and once the person is out tells the owner of the tasks left for them. Never rejects. */
  async went(departureId: string): Promise<void> {
    await this.redraw(departureId);
    try {
      const departure = await this.deps.store.departures.find(departureId);
      const open = departure === null ? null : await this.deps.tasks.onCard(departure.actor, departure);
      if (departure !== null && open != null && open.outside !== null) await this.tellOwner(departure, open.outside);
    } catch (error) {
      logError(this.deps.logger, error, 'departure_owner_failed');
    }
  }

  /** Tells the owner, once for each departure, how many open tasks lie outside the teams of whoever ended it or handed over; nothing without any. Only a message that surely did not go out is tried again, by the next hand-over. Never rejects. */
  async tellOwner({ id, userId, country }: Departure, count: number): Promise<void> {
    const { store, api, owner, clock, logger } = this.deps;
    if (owner === undefined || count === 0) return;
    const now = clock();
    const key = `departure-owner:${id}`;
    try {
      const text = ownerTasksText(await this.name(userId), country, count);
      if (!(await store.claimJobRun(key, now)) && !(await store.retryJobRun(key, now))) return;
      try {
        await api.sendMessage(owner, text, HTML_OPTIONS);
      } catch (error) {
        logError(logger, error, 'departure_owner_failed');
        if (sendFailure(error) === 'refused') return await store.failJobRun(key);
      }
      await store.finishJobRun(key, now);
    } catch (error) {
      logError(logger, error, 'departure_owner_failed');
    }
  }

  /** Draws every card of a departure again. Never rejects. */
  async redraw(departureId: string): Promise<void> {
    try {
      for (const card of await this.deps.store.leavingCards()) if (card.departure === departureId) await this.draw(card);
    } catch (error) {
      logError(this.deps.logger, error, 'departure_card_failed');
    }
  }

  /** Draws what changed without a card being told: after a stop, and once the day of taking back is over. */
  async tick(): Promise<void> {
    const cards = await this.deps.store.leavingCards();
    for (const card of cards) await this.draw(card);
    const [ids, departures] = [new Set(cards.map(({ id }) => id)), new Set(cards.map(({ departure }) => departure))];
    for (const id of this.drawn.keys()) if (!ids.has(id)) this.drawn.delete(id);
    for (const id of this.views.keys()) if (!departures.has(id)) this.views.delete(id);
    for (const id of this.drawnOf.keys()) if (!departures.has(id)) this.drawnOf.delete(id);
  }

  /**
   * Who left since a time, in the countries this person leads or is an executive of now, seen from the exec group of that
   * very country; the owner and the Global chairperson see all. Null for anybody else.
   */
  async leftSince(actor: number, from: Date, country?: PositionCountry): Promise<{ countries: PositionCountry[]; left: LeftSince[] } | null> {
    const { rights, positions, store } = this.deps;
    const { inExecGroupsOf } = await rights.ask(actor);
    if (inExecGroupsOf.length === 0) return null;
    const person = await rights.read(actor, positions);
    const ranked = decidesFrom({ ...person, inExecGroupsOf }).filter(({ rank }) => rank === 'executive' || rank === 'leadership');
    const all = person.files.owner || ranked.some((place) => place.country === 'Global' && place.rank === 'leadership');
    // A Global position names no country, so any exec group does.
    const inside = (country: PositionCountry): boolean => country === 'Global' || inExecGroupsOf.includes(country);
    const own = POSITION_COUNTRIES.filter((each) => all || (inside(each) && ranked.some((place) => place.country === each)));
    const countries = own.filter((each) => country === undefined || each === country);
    if (countries.length === 0) return null;
    const left: LeftSince[] = [];
    for (const each of countries) {
      for (const departure of await store.departures.since(each, from)) {
        if (departure.state !== 'left' && departure.state !== 'leaving') continue;
        left.push({ name: await this.name(departure.userId), place: leftWords(endedBy(departure, await positions.of(departure.userId)), each), at: departure.createdAt });
      }
    }
    return { countries, left: left.sort((one, other) => other.at.getTime() - one.at.getTime()) };
  }

  /** Everybody whose name holds `name`, with each country they could leave now. A way out that stopped is found by those alone who may go on with it, and one of the last day by those who may take it back. */
  async named(actor: number, name: string, { country, team }: { country?: PositionCountry | undefined; team?: PositionTeam | undefined } = {}): Promise<{ userId: number; name: string; country: PositionCountry; place: string }[]> {
    const { leaving, positions, store } = this.deps;
    const rows = await positions.all();
    const found = new Map<string, { userId: number; country: PositionCountry; places: readonly Position[] }>();
    for (const userId of new Set(rows.map((row) => row.userId))) {
      const places = standing(await this.deps.rights.read(userId, positions));
      for (const each of new Set(places.map((place) => place.country))) found.set(`${userId} ${each}`, { userId, country: each, places: places.filter((place) => place.country === each) });
    }
    for (const departure of [...(await store.departures.stopped()), ...(await leaving.leftToday())]) {
      const { userId, country: each, state } = departure;
      if (found.has(`${userId} ${each}`) || (await leaving.look(actor, userId, each)).outcome !== (state === 'left' ? 'left' : 'under_way')) continue;
      found.set(`${userId} ${each}`, { userId, country: each, places: endedBy(departure, await positions.of(userId)) });
    }
    const names = await this.deps.names([...new Set([...found.values()].map(({ userId }) => userId))]);
    const wanted = name.toLowerCase().split(/\s+/).filter(Boolean);
    const meant: { userId: number; name: string; country: PositionCountry; place: string }[] = [];
    for (const { userId, country: each, places } of found.values()) {
      if ((country !== undefined && each !== country) || (team !== undefined && !places.some((place) => place.team === team))) continue;
      const called = names.get(userId) ?? UNNAMED_PERSON;
      const words = called.toLowerCase().split(/\s+/);
      if (wanted.length > 0 && wanted.every((word) => words.includes(word))) meant.push({ userId, name: called, country: each, place: leftWords(places, each) });
    }
    return meant;
  }

  async name(userId: number): Promise<string> {
    return (await this.deps.names([userId])).get(userId) ?? UNNAMED_PERSON;
  }

  private async show(departure: Departure): Promise<LeavingShown> {
    const { positions, clock } = this.deps;
    const sig = this.sigOf(departure);
    const known = this.views.get(departure.id);
    if (known?.sig === sig) return known.shown;
    const places = endedBy(departure, await positions.of(departure.userId));
    // Asked once it stands still: on the way it would be asked again for every step.
    const still = departure.state === 'left' || departure.stopped !== null;
    const stays = standing(await this.deps.rights.read(departure.userId, positions)).some((position) => position.country !== departure.country);
    const shown = shownLeaving(departure, { name: await this.name(departure.userId), places, stays, groups: still ? await this.groups(departure) : noGroups, now: clock() });
    this.views.set(departure.id, { sig, shown });
    return shown;
  }

  private sigOf(departure: Departure): string {
    const { state, stopped, steps, backSteps } = departure;
    return JSON.stringify([state, stopped, steps, backSteps, isLate(departure, this.deps.clock())]);
  }

  private async groups(of: Pick<Departure, 'userId' | 'country'>): Promise<GroupsFound> {
    const { groups, unsure, access } = await this.deps.leaving.groupsLeft(of);
    const titles = await this.deps.store.chatTitles(groups.map(({ chatId }) => chatId));
    return { titles: groups.map((group: AccessGroup) => titles.get(group.chatId)?.trim() || groupName(group, of.country)), unsure, access };
  }

  /** One draw of a card at a time, each of what is stored right then, so that the last one always shows the end. */
  private draw({ id, telegramUserId, chatId, cardMessageId, departure: departureId }: Awaited<ReturnType<Store['leavingCards']>>[number]): Promise<void> {
    const { store, access, api, memory, logger } = this.deps;
    return this.lock.run(id, async () => {
      let sig = '';
      try {
        const departure = await store.departures.find(departureId);
        if (departure === null || cardMessageId === null) return;
        sig = this.sigOf(departure);
        if (this.drawn.get(id) === sig) return;
        // Whoever is no exec any more is told nothing more about it.
        if ((await access.freshTier(telegramUserId)).kind !== 'exec') return;
        this.drawnOf.set(departureId, (this.drawnOf.get(departureId) ?? new Set()).add(id));
        const shown = await this.withTasks(departure, await this.show(departure), telegramUserId);
        const text = leavingText(shown);
        const buttons = [
          ...(shown.again === null ? [] : [InlineKeyboard.text(leavingCopy.again, `${PREFIX}${shown.again === 'again' ? 'a' : 'r'}:${id}`)]),
          ...(shown.back ? [InlineKeyboard.text(leavingCopy.back, `${PREFIX}b:${id}`)] : []),
        ];
        const app = shown.tasks === undefined || shown.tasks === 0 ? null : this.deps.button(`hand-${id}`);
        const hand = app === null ? [] : [app.kind === 'web_app' ? InlineKeyboard.webApp(handLabel(shown.tasks!), app.url) : InlineKeyboard.url(handLabel(shown.tasks!), app.url)];
        const rows = [buttons, hand].filter((row) => row.length > 0);
        const written = await editHtmlMessage(api, logger, chatId, cardMessageId, text, undefined, { reply_markup: InlineKeyboard.from(rows) }).catch((error: unknown) => {
          if (notModified(error)) return null;
          throw error;
        });
        this.drawn.set(id, sig);
        if (written !== null) await memory.recordEdit(chatId, null, cardMessageId, written);
      } catch (error) {
        // A card that is gone is not tried again every minute; the next change tries it.
        if (sendFailure(error) !== 'uncertain' && error instanceof GrammyError && error.error_code !== 429) this.drawn.set(id, sig);
        logError(logger, error, 'departure_card_failed');
      }
    });
  }

  /** The question that led to the card has its answer; without a word of it when the message is gone. */
  private async closeQuestion(actor: number, userId: number, messageId: number): Promise<void> {
    try {
      await editHtmlMessage(this.deps.api, this.deps.logger, actor, messageId, `${questionText(await this.name(userId))}\n\n${positionCopy.left}`);
    } catch (error) {
      if (!notModified(error)) logError(this.deps.logger, error, 'group_leaving_edit_failed');
    }
  }
}
