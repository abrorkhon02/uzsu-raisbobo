import type { Clock } from '../clock';
import type { RightsRegister } from '../accessRegister';
import { workspaceCountry } from '../linear/country';
import { linkOf } from '../linear/officerScope';
import { isTheirs } from '../linear/peopleFacts';
import type { TeamAccess } from '../linear/teamAccess';
import type { LinearAccount, LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { isAddressProven } from '../register/ownWord';
import { runPeopleCard } from '../services/linearPeople';
import { EMAIL_WRITER_UNKNOWN, type Store } from '../store/types';
import type { PeoplePlaceResult } from '../tools/peopleCards';
import type { PeopleCardKind, PeoplePayload } from '../tools/peopleSchemas';
import { draftPeopleCard } from '../tools/peopleTools';
import type { Departure, LinearInviteOutcome, LinearInvitePlace, LinearPlace } from './departures';
import type { LinearFound } from './leavingWords';
import type { PositionCountry } from './types';

export interface LeavingLinearDeps {
  linear: LinearClient;
  /** Whose tasks the person who ends it reaches: only these are counted. */
  teamAccess: Pick<TeamAccess, 'linearFor'>;
  access: RightsRegister;
  people: People;
  store: Store;
  clock: Clock;
  logger: Logger;
}

interface RunFor {
  userId: number;
  /** On whose right it runs. */
  actor: number;
  /** Whether the actor may still do it, asked last before every send, with `theirs` as the last of it. */
  gate: (theirs: () => Promise<boolean>) => Promise<boolean>;
}

export interface LinearRun extends RunFor {
  kind: 'linear_suspend' | 'linear_reactivate';
  places: readonly LinearPlace[];
  /** Stores the places as they are now; awaited before and after every write to Linear. */
  save: (places: LinearPlace[]) => Promise<void>;
}

export interface LinearInviteRun extends RunFor {
  invites: readonly LinearInvitePlace[];
  save: (invites: LinearInvitePlace[]) => Promise<void>;
}

/** The account of a place and who suspended it, which every later step keeps. */
const known = (place: LinearPlace | undefined): Pick<LinearPlace, 'accountId' | 'mark'> => ({ ...(place?.accountId === undefined ? {} : { accountId: place.accountId }), ...(place?.mark === undefined ? {} : { mark: place.mark }) });
/** What nothing more is done about. */
const SETTLED = new Set<LinearPlace['outcome']>(['suspended', 'active', 'already', 'none', 'by_hand']);
const INVITE_SETTLED = new Set<LinearInviteOutcome>(['cancelled', 'closed', 'none', 'by_hand']);
/** By these nobody can have joined, nor will. */
const INVITE_OVER = new Set<LinearInviteOutcome>(['cancelled', 'none']);
/** What is said of several invites into one workspace: what is still to be done before what is done. */
const INVITE_FIRST: readonly LinearInviteOutcome[] = ['unsure', 'failed', 'by_hand', 'closed', 'cancelled'];
/** A refusal that trying again may change; every other one is for somebody's own hands. */
const TRANSIENT = new Set<PeoplePlaceResult['reason']>(['lapsed', 'unchecked', 'by_linear', 'changed']);

/**
 * The Linear accounts of somebody who leaves or comes back, one workspace of the country after another, by the cards and
 * the checks of a change an exec asks for.
 *
 * An account is touched, and its tasks handed over, only while one and the same proof, `theirs`, says that it is the
 * account of the person who leaves: when the change is drafted, and again right before each request.
 *
 * The way back reactivates only what Linear confirmed that a leaving suspended, which its `mark` says until it is active
 * again, over a second leaving too. One suspended before, or perhaps by somebody else, stays as it is.
 *
 * An open invite ends first, by the same proof of its address, so that nobody joins by it once their account was looked
 * for. The way back does not renew it.
 */
export class LeavingLinear {
  constructor(private readonly deps: LeavingLinearDeps) {}

  /** The workspaces of the country, nothing done yet. */
  placesOf(country: PositionCountry): LinearPlace[] {
    return (this.deps.linear.workspaceLabels?.() ?? []).filter((label) => workspaceCountry(label) === country).map((workspace) => ({ workspace, outcome: 'open' }));
  }

  /** The places a run starts from: an account is looked for again where somebody may have joined by an invite since the last look. */
  toLookFor(places: readonly LinearPlace[], invites: readonly LinearInvitePlace[]): LinearPlace[] {
    const may = new Set(invites.filter(({ outcome }) => !INVITE_OVER.has(outcome)).map(({ workspace }) => workspace));
    return places.map((place) => (SETTLED.has(place.outcome) && may.has(place.workspace) ? { ...place, outcome: 'open' } : place));
  }

  invitesOf(country: PositionCountry): LinearInvitePlace[] {
    return this.placesOf(country).map(({ workspace }) => ({ workspace, outcome: 'open' }));
  }

  /** What there is to give back: what this departure suspended, or may have. */
  toReturn(places: readonly LinearPlace[]): LinearPlace[] {
    return places.filter(({ mark }) => mark !== undefined).map((place) => ({ workspace: place.workspace, outcome: 'open', ...known(place) }));
  }

  /** What a new leaving starts from where a way back stopped: the workspaces of the country, with what is not given back yet; null when all of it is. */
  unreturned({ country, steps, backSteps }: Pick<Departure, 'country' | 'steps' | 'backSteps'>): LinearPlace[] | null {
    const owed = (backSteps.linear?.places ?? this.toReturn(steps.linear?.places ?? [])).filter(({ outcome, mark }) => outcome !== 'active' && mark !== undefined);
    if (owed.length === 0) return null;
    return this.placesOf(country).map((place) => ({ ...place, ...known(owed.find(({ workspace }) => workspace === place.workspace)) }));
  }

  /** What a leaving would find in each workspace of the country, as the card says it before the press. Changes nothing. */
  async found(actor: number, userId: number, country: PositionCountry): Promise<LinearFound[]> {
    const found: LinearFound[] = [];
    for (const place of this.placesOf(country)) {
      const { workspace } = place;
      try {
        const drafted = await this.draft({ userId, actor, kind: 'linear_suspend' }, place);
        const step = typeof drafted === 'string' ? undefined : drafted.places[0];
        const invites = await this.openInvites(actor, userId, workspace);
        found.push({
          workspace,
          state: typeof drafted === 'string' ? drafted : 'ends',
          tasks: step !== undefined && 'tasks' in step ? step.tasks.count : null,
          ...(invites.length === 0 ? {} : { invite: invites.includes('by_hand') ? 'stays' : 'ends' }),
        });
      } catch (error) {
        logError(this.deps.logger, error, 'departure_linear_look_failed');
        found.push({ workspace, state: 'unknown', tasks: null });
      }
    }
    return found;
  }

  /** Cancels the open invites, one workspace after another; true when nothing is left to try again. */
  async cancelInvites(run: LinearInviteRun): Promise<boolean> {
    let invites = [...run.invites];
    for (const [index, { workspace, outcome }] of invites.entries()) {
      if (INVITE_SETTLED.has(outcome)) continue;
      const put = async (next: LinearInviteOutcome): Promise<void> => {
        invites = invites.with(index, { workspace, outcome: next });
        await run.save(invites);
      };
      const next = await this.cancelAt(run, { workspace, outcome }, () => put('sending'));
      await put(next);
      this.deps.logger.info({ event: 'departure_linear', kind: 'linear_cancel_invite', outcome: next }, 'Linear of a departure');
    }
    return invites.every(({ outcome }) => INVITE_SETTLED.has(outcome));
  }

  private async cancelAt(run: RunFor, { workspace, outcome }: LinearInvitePlace, sending: () => Promise<void>): Promise<LinearInviteOutcome> {
    try {
      const open = await this.openInvites(run.actor, run.userId, workspace);
      // An earlier request may have cancelled it, or they joined by it; their account is looked up after this.
      if (open.length === 0) return outcome === 'sending' || outcome === 'unsure' ? 'closed' : 'none';
      const came: LinearInviteOutcome[] = [];
      for (const card of open) {
        if (card === 'by_hand') {
          came.push(card);
          continue;
        }
        await sending();
        const { proven, result } = await this.request(run, 'linear_cancel_invite', card);
        if (result?.outcome === 'done') came.push('cancelled');
        else if (result?.outcome === 'unconfirmed') came.push('unsure');
        else if (!proven) came.push('by_hand');
        else if (result?.reason === 'gone') came.push('closed');
        else came.push(result === undefined || TRANSIENT.has(result.reason) ? 'failed' : 'by_hand');
      }
      return INVITE_FIRST.find((each) => came.includes(each))!;
    } catch (error) {
      logError(this.deps.logger, error, 'departure_linear_invite_failed');
      // One that may have been sent before is not known to have failed.
      return outcome === 'sending' || outcome === 'unsure' ? 'unsure' : 'failed';
    }
  }

  /** True when nothing is left to try again. A place that fails does not stop the others. */
  async run(run: LinearRun): Promise<boolean> {
    let places = [...run.places];
    for (const [index, place] of places.entries()) {
      if (SETTLED.has(place.outcome)) continue;
      const put = async (next: Omit<LinearPlace, 'workspace'>): Promise<void> => {
        places = places.with(index, { workspace: place.workspace, ...next });
        await run.save(places);
      };
      const next = await this.place(run, place, put);
      await put(next);
      this.deps.logger.info({ event: 'departure_linear', kind: run.kind, outcome: next.outcome }, 'Linear of a departure');
    }
    return places.every(({ outcome }) => SETTLED.has(outcome));
  }

  private async place(run: LinearRun, place: LinearPlace, put: (next: Omit<LinearPlace, 'workspace'>) => Promise<void>): Promise<Omit<LinearPlace, 'workspace'>> {
    let account = known(place);
    try {
      const drafted = await this.draft(run, place);
      if (typeof drafted === 'string') {
        // Suspended by now, after a leaving did it or may have: its mark says which.
        if (drafted === 'already' && run.kind === 'linear_suspend' && place.mark !== undefined) return { outcome: 'suspended', ...account, ...(place.tasksLeft === undefined ? {} : { tasksLeft: place.tasksLeft }) };
        return { outcome: drafted === 'already' && run.kind === 'linear_reactivate' ? 'active' : drafted, ...account };
      }
      const [step] = drafted.places;
      if (step === undefined || !('accountId' in step)) return { outcome: 'by_hand', ...account };
      const { accountId } = step;
      if (run.kind === 'linear_reactivate') {
        // Only the very account that a leaving suspended comes back, and none that somebody else may have suspended.
        if (accountId !== place.accountId || place.mark !== 'ours') return { outcome: 'by_hand', ...account };
        await put({ outcome: 'sending', ...account });
        return { ...account, ...(await this.send(run, drafted)) };
      }
      // Active now, so whatever suspended it before is over, and until Linear confirms this one nobody knows whose the next is.
      account = { accountId, mark: 'maybe' };
      await put({ outcome: 'sending', ...account });
      const sent = await this.send(run, drafted);
      if (sent.outcome === 'suspended') return { ...sent, accountId, mark: 'ours' };
      // Known not to have been sent, it leaves no mark, but an earlier one that may yet have landed keeps its own.
      return { ...sent, accountId, ...(sent.outcome === 'unsure' || place.mark !== undefined ? { mark: 'maybe' } : {}) };
    } catch (error) {
      logError(this.deps.logger, error, 'departure_linear_failed');
      return { outcome: 'failed', ...account };
    }
  }

  /** One request by a card of one place, with the proof read once more right before it. No result: it was not sent. */
  private async request({ actor, userId, gate }: RunFor, kind: PeopleCardKind, card: PeoplePayload): Promise<{ proven: boolean; result: PeoplePlaceResult | undefined }> {
    const { linear, teamAccess, access, people, store, logger, clock } = this.deps;
    const [step] = card.places;
    let proven = true;
    const theirs = async (): Promise<boolean> => (proven = step !== undefined && (await this.theirs(actor, userId, { id: step.do === 'cancel_invite' ? step.inviteId : step.accountId, email: card.email })));
    let result: PeoplePlaceResult | undefined;
    const record = async (place: { workspace: string }, came: PeoplePlaceResult): Promise<void> => {
      result = came;
      await store.logAction({ at: clock(), telegramUserId: actor, kind, linearIdentifier: `workspace:${place.workspace}`, outcome: came.outcome === 'already' ? 'done' : came.outcome });
    };
    try {
      await runPeopleCard({ linear, teamAccess, logger, facts: { linear, access, people, store }, askerId: actor, gate: () => gate(theirs), record }, card);
    } catch {
      // That it failed is in the recorded result, and why; without one nothing was sent.
    }
    return { proven, result };
  }

  private async send(run: LinearRun, card: PeoplePayload): Promise<Pick<LinearPlace, 'outcome' | 'tasksLeft'>> {
    const { kind } = run;
    const { proven, result } = await this.request(run, kind, card);
    switch (result?.outcome) {
      case 'done':
        return { outcome: kind === 'linear_suspend' ? 'suspended' : 'active', ...(result.tasksLeft === undefined ? {} : { tasksLeft: result.tasksLeft }) };
      case 'already':
        return { outcome: kind === 'linear_suspend' ? 'already' : 'active' };
      case 'unconfirmed':
        return { outcome: 'unsure' };
      default:
        // Somebody else's by now, which trying again does not change.
        if (!proven) return { outcome: 'by_hand' };
        if (result?.reason === 'gone') return { outcome: 'none' };
        return { outcome: result === undefined || TRANSIENT.has(result.reason) ? 'failed' : 'by_hand' };
    }
  }

  /** The card for one workspace, or why there is none. An address nobody has proven to be the person's makes none (D-205). */
  private async draft({ userId, actor, kind }: Pick<LinearRun, 'userId' | 'actor' | 'kind'>, { workspace }: LinearPlace): Promise<PeoplePayload | 'none' | 'already' | 'by_hand'> {
    const { emails, name, linked } = await this.addresses(userId);
    const cards: (PeoplePayload | 'already' | 'by_hand')[] = [];
    let neverJoined = false;
    for (const email of emails) {
      const drafted = await draftPeopleCard({ ...this.deps, team: () => Promise.reject(new Error('no team is named here')) }, { name: kind, person: email, workspaces: [workspace] }, { telegramId: actor, name: '' }, '', { email, name });
      if ('card' in drafted) {
        const [step] = drafted.card.places;
        cards.push(step !== undefined && 'accountId' in step && (await this.theirs(actor, userId, { id: step.accountId, email: drafted.card.email })) ? drafted.card : 'by_hand');
      }
      else if ('nothing' in drafted) cards.push('already');
      else if (drafted.reason !== 'no_account') {
        // Whoever never joined has an invite and nothing to suspend.
        if ((await this.deps.linear.accountByEmail(email, workspace))?.invited === true) neverJoined = true;
        else cards.push('by_hand');
      }
    }
    // Two accounts in one workspace, or one only the register's link leads to: nobody said which is meant.
    if (cards.length > 1) return 'by_hand';
    if (cards.length === 1) return cards[0]!;
    if (neverJoined) return 'none';
    return emails.length === 0 || linked?.startsWith(`${workspace}:`) === true ? 'by_hand' : 'none';
  }

  /** The open invites to this person in one workspace, each as a card of its own, or `by_hand` where the actor may not cancel it or nobody has proven whose it is. */
  private async openInvites(actor: number, userId: number, workspace: string): Promise<(PeoplePayload | 'by_hand')[]> {
    const { emails, name } = await this.addresses(userId);
    const found: (PeoplePayload | 'by_hand')[] = [];
    for (const email of emails) {
      const open = await this.deps.linear.openInvites(email, workspace);
      if (open.length === 0) continue;
      const drafted = await draftPeopleCard({ ...this.deps, team: () => Promise.reject(new Error('no team is named here')) }, { name: 'linear_cancel_invite', person: email, workspaces: [workspace] }, { telegramId: actor, name: '' }, '', { email, name });
      const card = 'card' in drafted ? drafted.card : null;
      for (const { id } of open) {
        const step = card?.places.find((place) => place.do === 'cancel_invite' && place.inviteId === id);
        found.push(card !== null && step !== undefined && (await this.theirs(actor, userId, { id, email: card.email })) ? { ...card, places: [step] } : 'by_hand');
      }
    }
    return found;
  }

  /** Whether nobody but this person holds the account, by a proof the actor did not write themselves (D-205). */
  theirs(actor: number, userId: number, account: Pick<LinearAccount, 'id' | 'email'>): Promise<boolean> {
    return isTheirs(this.deps, actor, userId, account);
  }

  /**
   * The addresses that may stand for this Telegram account: in people.json, or in its own entry, with a known writer and
   * proven, which a link to an account that a leaving has suspended still does. The account behind any other is left for
   * somebody by hand.
   */
  async addresses(userId: number): Promise<{ emails: string[]; name: string; linked: string | null }> {
    const { people, store, linear } = this.deps;
    const listed = people.byTelegramId(userId);
    const entry = await store.findRegisterPersonByContact({ telegramId: userId });
    const own = entry !== null && entry.telegramId === userId && !entry.telegramIdByUsername ? entry : null;
    const written = own?.email != null && own.emailBy !== EMAIL_WRITER_UNKNOWN && (await isAddressProven(own, linear)) ? [own.email] : [];
    const emails = [...new Set([...(listed === undefined ? [] : [listed.linearEmail]), ...written].map((email) => email.toLowerCase()))];
    return { emails, name: own?.name ?? listed?.name ?? emails[0] ?? '', linked: linkOf(own, userId) };
  }
}
