import { randomUUID } from 'node:crypto';
import type { Api } from 'grammy';
import type { Access } from '../access';
import type { AccessGroup } from '../accessRegister';
import { nextReminderDue } from '../chatReminders';
import type { Clock } from '../clock';
import { KeyedLock } from '../keyedLock';
import { logError, type Logger } from '../logger';
import { workspaceCountry } from '../linear/country';
import { workspaceOf } from '../reminders/departments';
import { nextRun } from '../skills/due';
import type { Store } from '../store/types';
import { HTML_OPTIONS } from '../text';
import { MAX_MEMBER_REMINDERS, MAX_PERSONAL_REMINDERS } from '../tools/definitions';
import { BACK_FOR_MS, BACK_STEPS, LEAVING_STEPS, type BackStep, type Departure, type DepartureChange, type LeavingStep, type StayedOff, type StepRow, type Switched } from './departures';
import { holds } from './desk';
import type { InviteService } from './inviteService';
import type { LeavingLinear } from './leavingLinear';
import type { Asked, LeavingRight, LeavingRights } from './leavingRights';
import { rightsOf, standing } from './rules';
import type { PositionService } from './service';
import type { TeamGroups } from './teamGroups';
import type { Position, PositionCountry, PositionReads, PositionStore, PositionWrites } from './types';
import { leftQuestionText } from './words';

export interface LeavingDeps {
  store: Pick<Store, 'departures' | 'nudges' | 'privateReminders' | 'switchPrivateReminder' | 'routines'>;
  /** The live positions, so that a right taken or given back counts at once. */
  positions: PositionStore;
  rights: LeavingRights;
  linear: LeavingLinear;
  invites: Pick<InviteService, 'endGroupLinks'>;
  /** Draws the card of a reminder again after the leaving ended it. */
  nudgeEnded: (askerId: number, batch: string) => void;
  /** Draws the cards about a claim again after it ended. */
  claims: Pick<PositionService, 'soon'>;
  groups: Pick<TeamGroups, 'isIn'>;
  /** The groups of the register. */
  known: () => readonly AccessGroup[];
  access: Pick<Access, 'freshTier'>;
  api: Pick<Api, 'sendMessage'>;
  nameOf: (userId: number) => Promise<string>;
  background: (work: () => Promise<void>) => void;
  /** Told after every stored change of a departure, so that its card is drawn again. Never rejects. */
  changed?: (id: string) => void;
  clock: Clock;
  logger: Logger;
}

/** `gone`: no confirmed position there. `last_leadership`: nobody else leads the branch, so only the owner may. `unknown`: Telegram did not answer. */
type NotLeaving = { outcome: 'gone' | 'refused' | 'unknown' | 'last_leadership' };
/** `under_way`: they are leaving, or coming back, already. */
export type LeavingStarted = { outcome: 'leaving' | 'under_way'; id: string } | NotLeaving;
/** What a card shows before the press; nothing of the person for somebody who may not. `elsewhere`: they keep a place in another country, and all that belongs to it. */
export type LeavingLook = { outcome: 'allowed'; places: Position[]; elsewhere: boolean } | { outcome: 'under_way'; id: string } | NotLeaving;
/** `gone`: nothing is stopped. */
export type LeavingRetried = { outcome: 'going_on' | 'gone' | 'refused' | 'unknown' };
/** `late`: a day has passed. `gone`: it is not the last departure of the person there, or it is taken back already. */
export type LeavingTakenBack = { outcome: 'returning' | 'late' | 'gone' | 'refused' | 'unknown' };

/**
 * `unsure`: Telegram did not answer for one of the groups. `access`: what of Rais these groups still give once the
 * position has ended, and so what ends with them: nothing, plain access, or that of an exec by the exec list alone;
 * `stays` when a group of another country gives it too, or may.
 */
export interface GroupsLeft {
  groups: AccessGroup[];
  unsure: boolean;
  access: 'none' | 'plain' | 'all' | 'stays';
}

/** A departure read under the lock, with what may be done about it there. */
interface Taken {
  departure: Departure;
  /** `back` asks for the right to take it back as well. */
  may: (back: boolean) => Promise<LeavingRight>;
  change: (change: DepartureChange) => Promise<void>;
  writes: PositionWrites;
}

const open = (row: StepRow | undefined): boolean => row === undefined || row.state === 'open';
/** The next step of a departure under way, null when only what waits for "Try again" is left, or nothing. */
function nextStep({ state, steps, backSteps }: Departure): LeavingStep | BackStep | null {
  if (state === 'leaving') return LEAVING_STEPS.find((name) => open(steps[name]) && steps[name]?.linkLeft !== true) ?? null;
  // The other side of a question that closed has to hear of it, whatever comes back.
  if (steps.questions?.state === 'open') return 'questions';
  return BACK_STEPS.find((name) => open(backSteps[name])) ?? null;
}
const underWay = ({ state }: Departure): boolean => state === 'leaving' || state === 'returning';
/** Whether they were given a position in the country again since they left it, so that nothing more of theirs may end. */
const placedAgain = ({ state, country }: Departure, own: readonly Position[]): boolean => state === 'leaving' && own.some((position) => position.state === 'confirmed' && position.country === country);
/** Whether it holds up a new leaving, which one that stopped does not once they have a position there again. */
const blocks = (departure: Departure, own: readonly Position[]): boolean => underWay(departure) && (departure.stopped === null || (departure.state === 'leaving' && !placedAgain(departure, own)));

/**
 * Somebody leaves UzSU in one country, and may come back within a day. The positions end where the departure is stored;
 * every later step stores what it ends before it ends it, so that a stop goes on where it was. Right before each step
 * the right of whoever it runs for is read again. One run at a time for a person.
 */
export class Leaving {
  private readonly runs = new KeyedLock();

  constructor(private readonly deps: LeavingDeps) {}

  async look(actor: number, userId: number, country: PositionCountry): Promise<LeavingLook> {
    const { rights, positions, store } = this.deps;
    const asked = await rights.ask(actor);
    const latest = await store.departures.latest(userId, country);
    if (latest !== null && blocks(latest, await positions.of(userId))) return this.seen(asked, latest, positions);
    const { right, held } = rights.judge(asked, userId, country, await positions.all());
    return right === 'allowed' ? { outcome: 'allowed', places: held, elsewhere: await this.elsewhere(userId, country, positions) } : { outcome: right };
  }

  /** Ends the positions of the person in the country at once, and everything else step by step after it. `id`: the card it was pressed on, so that a stop right after it still knows what the press began. */
  async leave(actor: number, userId: number, country: PositionCountry, id: string = randomUUID()): Promise<LeavingStarted> {
    const { rights, positions, clock, logger } = this.deps;
    const asked = await rights.ask(actor);
    const started = await positions.locked('all', async (writes): Promise<LeavingStarted> => {
      const latest = await writes.departures.latest(userId, country);
      if (latest !== null && blocks(latest, await writes.of(userId))) return this.seen(asked, latest, writes);
      const { right, held } = rights.judge(asked, userId, country, await writes.all());
      if (right !== 'allowed') return { outcome: right };
      const at = clock();
      if (latest !== null && underWay(latest)) await writes.departures.change(latest.id, { state: latest.state === 'returning' ? 'returned' : 'left', stopped: null }, at);
      for (const position of held) await writes.change(position.id, { state: 'ended', endedBy: actor, endedAt: at, endedWhy: 'removed' });
      const steps: Departure['steps'] = { position: { state: 'done', positions: held.map((position) => position.id) } };
      await writes.departures.add({ id, userId, country, startedBy: actor, actor, state: 'leaving', stopped: null, steps, backSteps: {}, createdAt: at, changedAt: at, backBy: null, backAt: null });
      // From here on it could be deleted, as that of anybody whose last position ended.
      if (!(await this.elsewhere(userId, country, writes))) await writes.departures.keepPicture(id);
      return { outcome: 'leaving', id };
    });
    logger.info({ event: 'departure_start', outcome: started.outcome }, 'departure started');
    if (started.outcome === 'leaving') {
      const departure = await this.deps.store.departures.find(started.id);
      // The reminders step comes back to it after a failure or a stop of the process.
      if (departure !== null) await this.endNudges(departure).catch((error: unknown) => logError(logger, error, 'departure_nudges_failed'));
      this.start(started.id);
    }
    return started;
  }

  /** "Try again" on a departure that stopped, on the right of whoever presses. */
  async retry(actor: number, id: string): Promise<LeavingRetried> {
    const retried = await this.taken(actor, id, async ({ departure, may, change }): Promise<LeavingRetried> => {
      if (!underWay(departure) || departure.stopped === null) return { outcome: 'gone' };
      const right = await may(departure.state === 'returning');
      if (right !== 'allowed') return { outcome: right };
      const { invites } = departure.steps;
      await change({ actor, stopped: null, ...(invites?.linkLeft === true ? { steps: { ...departure.steps, invites: { ...invites, linkLeft: false } } } : {}) });
      return { outcome: 'going_on' };
    });
    this.deps.logger.info({ event: 'departure_retry', outcome: retried.outcome }, 'departure tried again');
    if (retried.outcome === 'going_on') this.start(id);
    return retried;
  }

  /** Gives the positions back at once, and what was switched off step by step after it. */
  async takeBack(actor: number, id: string): Promise<LeavingTakenBack> {
    const { rights, clock, logger } = this.deps;
    const taken = await this.taken(actor, id, async ({ departure, may, change, writes }): Promise<LeavingTakenBack> => {
      const { userId, country, steps, state, createdAt } = departure;
      if (state !== 'leaving' && state !== 'left') return { outcome: 'gone' };
      if ((await writes.departures.latest(userId, country))?.id !== id) return { outcome: 'gone' };
      const right = await may(true);
      if (right !== 'allowed') return { outcome: right };
      const at = clock();
      if (at.getTime() >= createdAt.getTime() + BACK_FOR_MS) return { outcome: 'late' };
      const back: string[] = [];
      for (const position of await writes.of(userId)) {
        if (position.state !== 'ended' || steps.position?.positions?.includes(position.id) !== true) continue;
        // They were given it again meanwhile, or a higher one.
        if (holds(await rights.read(userId, writes), position)) continue;
        await writes.change(position.id, { state: 'confirmed', endedBy: null, endedAt: null, endedWhy: null });
        back.push(position.id);
      }
      await change({ actor, state: 'returning', stopped: null, backBy: actor, backAt: at, backSteps: { position: { state: 'done', positions: back } } });
      return { outcome: 'returning' };
    });
    logger.info({ event: 'departure_back', outcome: taken.outcome }, 'departure taken back');
    if (taken.outcome === 'returning') this.start(id);
    return taken;
  }

  /** The groups of the country the person is still in, for somebody to remove them by hand. */
  async groupsLeft({ userId, country }: Pick<Departure, 'userId' | 'country'>): Promise<GroupsLeft> {
    const { rights, positions, known, groups: telegram } = this.deps;
    const person = await rights.read(userId, positions);
    // As it is once the places there have ended, which they may not have yet.
    const shut = rightsOf({ ...person, positions: person.positions.map((each) => (each.state === 'confirmed' && each.country === country ? { ...each, state: 'ended', endedWhy: 'removed' } : each)) }, { claims: true }).shut;
    const gives = ({ kind, country: at }: AccessGroup): boolean => kind === 'members' || !shut.includes(at);
    const groups: AccessGroup[] = [];
    let unsure = false;
    const there = (group: AccessGroup): boolean => (group.branch ?? group.country) === country;
    for (const group of known().filter(there)) {
      const inside = await telegram.isIn(group.chatId, userId);
      if (inside === true) groups.push(group);
      if (inside === null) unsure = true;
    }
    const giving = groups.filter(gives);
    if (giving.length === 0) return { groups, unsure, access: 'none' };
    for (const group of known()) if (!there(group) && gives(group) && (await telegram.isIn(group.chatId, userId)) !== false) return { groups, unsure, access: 'stays' };
    return { groups, unsure, access: giving.some(({ kind }) => kind !== 'members') ? 'all' : 'plain' };
  }

  /** Goes on with every departure that did not stop for good, and empties the pictures whose day is over. */
  async tick(): Promise<void> {
    const { store, clock, logger } = this.deps;
    for (const { id } of await store.departures.underWay()) await this.run(id).catch((error: unknown) => logError(logger, error, 'departure_failed'));
    const count = await store.departures.dropPictures(new Date(clock().getTime() - BACK_FOR_MS));
    if (count > 0) logger.info({ event: 'departure_pictures_deleted', count }, 'pictures of departures deleted');
  }

  private start(id: string): void {
    this.deps.background(() => this.run(id));
  }

  private async run(id: string): Promise<void> {
    const departure = await this.deps.store.departures.find(id);
    if (departure === null) return;
    await this.runs.run(String(departure.userId), async () => {
      let more = true;
      while (more) {
        more = await this.goOn(id);
        this.deps.changed?.(id);
      }
    });
  }

  /** Does the next step; false when there is none, or none now. */
  private async goOn(id: string): Promise<boolean> {
    const { logger, store, positions } = this.deps;
    const departure = await store.departures.find(id);
    if (departure === null || !underWay(departure) || departure.stopped !== null) return false;
    const back = departure.state === 'returning';
    const step = nextStep(departure);
    if (step === null) {
      if (!back && departure.steps.invites?.linkLeft === true) await this.close(departure, { stopped: 'failed' });
      else await this.close(departure, { state: back ? 'returned' : 'left' });
      return false;
    }
    if (placedAgain(departure, await positions.of(departure.userId))) {
      if (departure.steps.questions?.state === 'open') await this.endQuestions(departure);
      await this.close(departure, { state: 'left' });
      return false;
    }
    let outcome: LeavingRight | 'done' | 'failed' = await this.mayNow(departure);
    if (outcome === 'allowed') {
      outcome = (await this.tried(departure, step)) ? 'done' : 'failed';
      // Linear asks for the right again before every send, so it may be the right that was lost, or Telegram that did not answer.
      const right = outcome === 'failed' ? await this.mayNow(departure) : 'allowed';
      if (right !== 'allowed') outcome = right;
    }
    if (outcome === 'refused' || outcome === 'failed') await this.close(departure, { stopped: outcome });
    logger.info({ event: 'departure_step', step, back, outcome }, 'step of a departure');
    return outcome === 'done';
  }

  /** False when it did not come off; what it did until then is stored. */
  private async tried(departure: Departure, step: LeavingStep | BackStep): Promise<boolean> {
    try {
      return await (departure.state === 'returning' ? this.backStep(departure, step) : this.leavingStep(departure, step));
    } catch (error) {
      logError(this.deps.logger, error, 'departure_step_failed');
      return false;
    }
  }

  private leavingStep(departure: Departure, step: LeavingStep): Promise<boolean> {
    switch (step) {
      case 'invites':
        return this.endInvites(departure);
      case 'questions':
        return this.endQuestions(departure);
      case 'reminders':
        return this.endNudges(departure).then(() => this.switchOff(departure));
      case 'picture':
        return this.hidePicture(departure);
      case 'linear':
        return this.linear(departure, 'steps');
      case 'position':
        throw new Error('the positions end where the departure is stored');
    }
  }

  private backStep(departure: Departure, step: LeavingStep | BackStep): Promise<boolean> {
    if (step === 'questions') return this.endQuestions(departure);
    if (step === 'reminders') return this.switchOn(departure);
    return step === 'picture' ? this.returnPicture(departure) : this.linear(departure, 'backSteps');
  }

  /** Their open claim there and their own open invites, then the links into groups. */
  private async endInvites({ id, userId, country, steps }: Departure): Promise<boolean> {
    const { positions, invites, claims, clock } = this.deps;
    const elsewhere = await this.elsewhere(userId, country, positions);
    const concerns = (at: PositionCountry): boolean => at === country || !elsewhere;
    let row = steps.invites;
    if (row === undefined) {
      row = await positions.locked([userId], async (writes) => {
        const at = clock();
        const own = (await writes.of(userId)).filter((position) => position.state === 'claimed' && position.country === country);
        // Nobody has decided about it, so it ends as its own person's.
        for (const claim of own) await writes.change(claim.id, { state: 'ended', endedBy: userId, endedAt: at, endedWhy: 'replaced' });
        const made = (await writes.invites.open(at)).filter((invite) => invite.inviter === userId && concerns(invite.country));
        for (const invite of made) await writes.invites.end(invite.id, 'withdrawn');
        const ended: StepRow = { state: 'open', claims: own.map((claim) => claim.id), invites: made.map((invite) => invite.id) };
        const now = await writes.departures.find(id);
        await writes.departures.change(id, { steps: { ...now?.steps, invites: ended } }, at);
        return ended;
      });
      claims.soon();
    }
    const ended = await invites.endGroupLinks(userId, concerns);
    // The Linear account matters more than a link of one day, so what comes after does not wait for it.
    await this.keep(id, 'steps', 'invites', { ...row, state: ended ? 'done' : 'open', linkLeft: !ended });
    return true;
  }

  /** What they asked and owe ends, and the other side of each is told in one line, once at most. */
  private async endQuestions({ id, userId, country, state, steps }: Departure): Promise<boolean> {
    const { store, positions, clock, api, nameOf, logger } = this.deps;
    if (steps.questions === undefined && (await this.elsewhere(userId, country, positions))) return this.leaveAlone(id, 'questions');
    const row = await store.departures.closeQuestions(id, clock());
    const tells = (row.tells ?? []).map((tell) => ({ ...tell }));
    const name = tells.some(({ told }) => !told) ? await nameOf(userId) : '';
    for (const tell of tells) {
      if (tell.told) continue;
      tell.told = true;
      await this.keep(id, 'steps', 'questions', { state: 'open', tells });
      try {
        await api.sendMessage(tell.to, leftQuestionText(name, tell.as, state === 'returning'), HTML_OPTIONS);
      } catch (error) {
        logError(logger, error, 'departure_tell_failed');
      }
    }
    await this.keep(id, 'steps', 'questions', { state: 'done', tells });
    return true;
  }

  /**
   * The reminders of tasks waiting to them or asked by them are never sent, not after a take-back either. With a place
   * elsewhere, only those of tasks of the country end.
   */
  private async endNudges({ userId, country, createdAt }: Departure): Promise<void> {
    const { store, positions, nudgeEnded } = this.deps;
    const elsewhere = await this.elsewhere(userId, country, positions);
    for (const row of await store.nudges.waitingOf(userId)) {
      // One asked after the leaving is not its own.
      if (row.createdAt > createdAt || (elsewhere && workspaceCountry(workspaceOf(row.issueId)) !== country)) continue;
      if (await store.nudges.end(row.id, 'left')) nudgeEnded(row.askerId, row.batch);
    }
  }

  private async switchOff({ id, userId, country, steps }: Departure): Promise<boolean> {
    const { store, positions, clock } = this.deps;
    if (steps.reminders === undefined && (await this.elsewhere(userId, country, positions))) return this.leaveAlone(id, 'reminders');
    const reminders = (await store.privateReminders(userId)).filter(({ status }) => status === 'active');
    const routines = (await store.routines.list(userId)).filter(({ enabled }) => enabled);
    const on: Switched[] = [...reminders.map((each) => ({ kind: 'reminder' as const, id: each.id })), ...routines.map((each) => ({ kind: 'routine' as const, id: each.id }))];
    const before = steps.reminders?.switched ?? [];
    const switched = [...before, ...on.filter((each) => !before.some((known) => known.id === each.id))];
    // Before the first is off, so that a stop in between loses none of them.
    await this.keep(id, 'steps', 'reminders', { state: 'open', switched });
    for (const each of on) {
      if (each.kind === 'reminder') await store.switchPrivateReminder(userId, each.id, null, 0);
      else await store.routines.switch(userId, each.id, null, clock());
    }
    await this.keep(id, 'steps', 'reminders', { state: 'done', switched });
    return true;
  }

  /** Switches on again what this departure switched off, and stores what stayed off and why. */
  private async switchOn({ id, userId, steps }: Departure): Promise<boolean> {
    const { store, access } = this.deps;
    const switched = steps.reminders?.switched ?? [];
    const stayedOff: StayedOff[] = [];
    if (switched.length > 0) {
      const limit = (await access.freshTier(userId)).kind === 'exec' ? MAX_PERSONAL_REMINDERS : MAX_MEMBER_REMINDERS;
      const reminders = await store.privateReminders(userId);
      const routines = await store.routines.list(userId);
      for (const each of switched) {
        const came = each.kind === 'reminder' ? await this.reminderOn(userId, reminders.find(({ id: known }) => known === each.id), limit) : await this.routineOn(userId, routines.find(({ id: known }) => known === each.id));
        if (came !== 'ok') stayedOff.push({ ...each, why: came });
      }
    }
    await this.keep(id, 'backSteps', 'reminders', { state: 'done', stayedOff });
    return true;
  }

  private async reminderOn(userId: number, reminder: Awaited<ReturnType<Store['privateReminders']>>[number] | undefined, limit: number): Promise<'ok' | StayedOff['why']> {
    const { store, clock } = this.deps;
    if (reminder === undefined) return 'gone';
    if (reminder.status === 'active') return 'ok';
    const now = clock();
    const due = reminder.dueAt > now ? reminder.dueAt : nextReminderDue(reminder.dueAt, reminder.repeat, now);
    return due === null ? 'passed' : store.switchPrivateReminder(userId, reminder.id, due, limit);
  }

  private async routineOn(userId: number, routine: Awaited<ReturnType<Store['routines']['list']>>[number] | undefined): Promise<'ok' | StayedOff['why']> {
    const { store, clock } = this.deps;
    if (routine === undefined) return 'gone';
    if (routine.enabled) return 'ok';
    const now = clock();
    return store.routines.switch(userId, routine.id, nextRun(routine.days, routine.minuteOfDay, now), now);
  }

  private async hidePicture({ id, userId, country }: Departure): Promise<boolean> {
    const { store, positions, clock } = this.deps;
    if (await this.elsewhere(userId, country, positions)) return this.leaveAlone(id, 'picture');
    await store.departures.takePicture(id, clock());
    await this.keep(id, 'steps', 'picture', { state: 'done' });
    return true;
  }

  private async returnPicture({ id }: Departure): Promise<boolean> {
    const { store, clock } = this.deps;
    await store.departures.returnPicture(id, clock());
    await this.keep(id, 'backSteps', 'picture', { state: 'done' });
    return true;
  }

  private async linear(departure: Departure, side: 'steps' | 'backSteps'): Promise<boolean> {
    const { store, linear, positions } = this.deps;
    const { id, userId, country, actor, state, steps, backSteps } = departure;
    let places = side === 'steps' ? (steps.linear?.places ?? linear.placesOf(country)) : (backSteps.linear?.places ?? linear.toReturn(steps.linear?.places ?? []));
    const done = await linear.run({
      userId,
      country,
      actor,
      kind: side === 'steps' ? 'linear_suspend' : 'linear_reactivate',
      places,
      // Taken back meanwhile, or in the country again, nothing more is suspended.
      gate: async () => (await store.departures.find(id))?.state === state && !placedAgain(departure, await positions.of(userId)) && (await this.mayNow(departure)) === 'allowed',
      save: (now) => {
        places = now;
        return this.keep(id, side, 'linear', { state: 'open', places });
      },
    });
    if (done) await this.keep(id, side, 'linear', { state: 'done', places: [...places] });
    return done;
  }

  private async leaveAlone(id: string, step: LeavingStep): Promise<boolean> {
    await this.keep(id, 'steps', step, { state: 'kept' });
    return true;
  }

  /** Stores one step. Only the one run of the person writes steps after the start, so nothing is lost between the read and the write. */
  private async keep(id: string, side: 'steps' | 'backSteps', step: LeavingStep, row: StepRow): Promise<void> {
    const { departures } = this.deps.store;
    const now = await departures.find(id);
    if (now !== null) await departures.change(id, { [side]: { ...now[side], [step]: row } }, this.deps.clock());
  }

  /** Ends a run, unless somebody has taken the departure back or tried it again since it was read. */
  private close({ id, userId, state }: Departure, change: DepartureChange): Promise<void> {
    return this.deps.positions.locked([userId], async ({ departures }) => {
      const now = await departures.find(id);
      if (now?.state === state && now.stopped === null) await departures.change(id, change, this.deps.clock());
    });
  }

  /** Runs `work` on a departure while the positions of the person, of whoever started it and of whoever presses stand still. */
  private async taken<T>(actor: number, id: string, work: (taken: Taken) => Promise<T>): Promise<T | { outcome: 'gone' }> {
    const { store, rights, positions, clock } = this.deps;
    const seen = await store.departures.find(id);
    if (seen === null) return { outcome: 'gone' };
    const asked = await rights.ask(actor);
    return positions.locked([actor, seen.userId, seen.startedBy], async (writes) => {
      const departure = await writes.departures.find(id);
      if (departure === null) return { outcome: 'gone' };
      return work({ departure, may: (back) => this.may(asked, departure, back, writes), change: (change) => writes.departures.change(id, change, clock()), writes });
    });
  }

  /** Whether the one it runs for may still do it: Telegram is asked, then the positions are read while nobody can change them. */
  private async mayNow(departure: Departure): Promise<LeavingRight> {
    const { rights, positions } = this.deps;
    const asked = await rights.ask(departure.actor);
    return positions.locked([departure.actor, departure.userId, departure.startedBy], (writes) => this.may(asked, departure, departure.state === 'returning', writes));
  }

  private async may(asked: Asked, departure: Departure, back: boolean, positions: PositionReads): Promise<LeavingRight> {
    const { rights } = this.deps;
    const right = await rights.stillMay(asked, departure, positions);
    if (right !== 'allowed' || !back || (await rights.overStarter(asked, departure, positions))) return right;
    return asked.unsure ? 'unknown' : 'refused';
  }

  /** A departure under way, for somebody who may do it too. */
  private async seen(asked: Asked, departure: Departure, positions: PositionReads): Promise<{ outcome: 'under_way'; id: string } | { outcome: 'refused' | 'unknown' }> {
    const right = await this.deps.rights.stillMay(asked, departure, positions);
    return right === 'allowed' ? { outcome: 'under_way', id: departure.id } : { outcome: right };
  }

  private async elsewhere(userId: number, country: PositionCountry, positions: PositionReads): Promise<boolean> {
    return standing(await this.deps.rights.read(userId, positions)).some((position) => position.country !== country);
  }
}
