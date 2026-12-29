import type { AnswerTurnDeps } from '../bot/answerTurn';
import { checkEmails } from '../calendar/meetings';
import type { PositionAsked } from '../positions/desk';
import type { InviteOpened, InviteTaken } from '../positions/inviteDesk';
import { mayChat } from '../positions/inviteService';
import { MAX_POSITION_TITLE_CHARS, POSITION_COUNTRIES, POSITION_TEAMS, type Place, type PositionCountry, type TitledPlace } from '../positions/types';
import { COUNTRY_NAMES, heldText, inviteGone, inviteOften, LEADERSHIP_TITLES, oftenText, placeWords, refusedText, waitingText } from '../positions/words';
import { hasNoAt } from '../register/fields';

export type DetailsAction = 'get' | 'save';

const FIELDS = ['name', 'email', 'country', 'team', 'position', 'title'] as const;
type DetailsField = (typeof FIELDS)[number];

/** The result of one details form call: a body to send, a refusal that answers the one 403 body, or the fields that do not pass. */
export type DetailsOutcome = { kind: 'ok'; body: unknown } | { kind: 'refused' } | { kind: 'invalid'; fields: DetailsField[] };

/** The shortest and longest name and position, in characters. */
const MIN_CHARS = 2;
const MAX_CHARS = 64;
/** Control characters, line separators, lone surrogates, and format characters (bidi overrides, zero-width spaces) except the joiners that scripts and emoji need. */
const UNPRINTABLE = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/** The value as it is stored, or null when it does not pass. */
export function accepted(field: 'name' | 'email' | 'position' | 'title', value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (UNPRINTABLE.test(text)) return null;
  if (field === 'email') return checkEmails([text]).ok ? text : null;
  const chars = [...text].length;
  return chars >= MIN_CHARS && chars <= MAX_CHARS && hasNoAt(text) ? text : null;
}

/** The choices of the form beside the teams: the leadership as a team, no team at all, and a position in one's own words. */
export const LEADERSHIP = 'leadership';
const NO_TEAM = 'none';
const OTHER = 'other';
const TEAM_POSITIONS = ['executive', 'officer', 'member'] as const;

/** One of the values, as sent; undefined for anything else. */
export const oneOf = <T extends string>(values: readonly T[], sent: unknown): T | undefined => values.find((value) => value === sent);

/** The rank and title a chosen position stands for; a title is asked for only where no listed position fits. */
function chosenRole(team: Place['team'], position: unknown, title: unknown): Pick<TitledPlace, 'rank' | 'title'> | 'position' | 'title' {
  const listed = team === null ? oneOf(LEADERSHIP_TITLES, position) : oneOf(TEAM_POSITIONS, position);
  if (listed === undefined && position !== OTHER) return 'position';
  const own = listed === undefined ? accepted('title', title) : null;
  if (listed === undefined && own === null) return 'title';
  if (team === null) return { rank: 'leadership', title: listed ?? own };
  return { rank: oneOf(TEAM_POSITIONS, listed) ?? 'member', title: own };
}

/** What the form says of a position: the place to claim, none without a team, and its words for the people search. */
export function chosenPlace({ country: at, team: chosen, position, title }: Record<string, unknown>): { wish: TitledPlace | null; words: string } | { fields: DetailsField[] } {
  const country = oneOf<PositionCountry>(POSITION_COUNTRIES, at);
  const team = oneOf([...POSITION_TEAMS, LEADERSHIP, NO_TEAM], chosen);
  if (country === undefined || team === undefined) return { fields: [...(country === undefined ? ['country' as const] : []), ...(team === undefined ? ['team' as const] : [])] };
  if (team === NO_TEAM) return { wish: null, words: `No team · ${COUNTRY_NAMES[country]}` };
  const within = team === LEADERSHIP ? null : team;
  const role = chosenRole(within, position, title);
  if (typeof role === 'string') return { fields: [role] };
  const wish = { country, team: within, ...role };
  return { wish, words: storedWords(wish) };
}

/** A place in the words the form keeps. */
function storedWords(wish: TitledPlace): string {
  const words = placeWords(wish);
  // The column of the form holds no more; a long title says more than the team before it.
  return [...words].length <= MAX_POSITION_TITLE_CHARS || wish.title === null ? words : wish.title;
}

/** A place as the form chooses it: the opposite of `chosenPlace`. */
export function asChosen({ country, team, rank, title }: TitledPlace): Record<string, string | null> {
  const listed = team === null ? (title === null ? null : oneOf(LEADERSHIP_TITLES, title)) : rank === 'member' && title !== null ? undefined : rank;
  return { country, team: team ?? LEADERSHIP, position: listed === undefined ? OTHER : listed, title: listed === undefined ? title : null };
}

/** What the claim of a saved form came to, in the words the form shows. */
async function claimed({ positionService }: Pick<AnswerTurnDeps, 'positionService'>, userId: number, wish: TitledPlace, asked: PositionAsked): Promise<Record<string, unknown>> {
  switch (asked.outcome) {
    case 'claimed':
    case 'waiting': {
      const own = await positionService.own(userId);
      // Decided in the moment since: the person hears of it as of every decision.
      const by = own?.state === 'claimed' ? own.by : [];
      return { state: 'waiting', by, text: waitingText(by.map(({ name }) => name)) };
    }
    case 'held':
      return { state: 'held', text: heldText };
    case 'often':
      return { state: 'often', text: oftenText };
    case 'declined': {
      const { name, username } = await positionService.refuser(userId, asked.by, wish);
      return { state: 'declined', text: refusedText(name), username };
    }
    case 'place':
    case 'title':
      throw new Error(`the form let a wrong ${asked.outcome} through`);
  }
}

type InviteDeps = Pick<AnswerTurnDeps, 'access' | 'details' | 'store' | 'invites'>;

/** What the form opens with: what the person typed before, else their register entry. */
async function openedWith(store: AnswerTurnDeps['store'], userId: number): Promise<{ name: string; email: string; position: string; saved: boolean }> {
  const typed = await store.getMemberDetails(userId);
  if (typed !== null) return { name: typed.fullName, email: typed.email, position: typed.position, saved: true };
  const entry = await store.findRegisterPersonByContact({ telegramId: userId });
  const email = entry === null || entry.telegramIdByUsername ? null : entry.email;
  return { name: entry?.name ?? '', email: email ?? '', position: entry?.role ?? '', saved: false };
}

/** Every answer about an invite that is not the form itself. */
async function inviteAnswer({ access, invites }: InviteDeps, userId: number, met: Exclude<InviteOpened, { outcome: 'good' }> | InviteTaken | { outcome: 'often' }): Promise<Record<string, unknown>> {
  switch (met.outcome) {
    case 'joined':
    case 'claimed':
    case 'yours':
      return { ...(await invites.standing(userId, met)) };
    case 'held':
      return { state: 'held', text: heldText, chat: await mayChat(access, userId) };
    case 'often':
      return { state: 'often', text: inviteOften };
    case 'bad':
      return { state: 'gone', text: inviteGone, inviter: await invites.contact(userId, met.inviter) };
    case 'place':
    case 'title':
      throw new Error(`the form let a wrong ${met.outcome} through`);
  }
}

/**
 * The form of whoever opens an invite, also without a tier: the code opens this one form and nothing else. A save without
 * a place takes the offered one, and `known` takes the details the person saved before.
 */
async function inviteCall(deps: InviteDeps, action: DetailsAction, userId: number, code: string, body: Record<string, unknown>, username: string | null): Promise<DetailsOutcome> {
  const { store, invites } = deps;
  const opened = await invites.open(userId, code);
  if (opened.outcome !== 'good') return { kind: 'ok', body: await inviteAnswer(deps, userId, opened) };
  const before = await openedWith(store, userId);
  if (action === 'get') {
    const { name, email, saved } = before;
    return { kind: 'ok', body: { state: 'invite', firstName: opened.firstName, words: placeWords(opened.place), place: asChosen(opened.place), name, email, saved } };
  }
  const known = body.known === true && before.saved;
  const [fullName, email] = known ? [before.name, before.email] : [accepted('name', body.name), accepted('email', body.email)];
  const changed = ['country', 'team', 'position', 'title'].some((field) => field in body);
  const offered = asChosen(opened.place);
  const place = !changed || FIELDS.slice(2).every((field) => (body[field] ?? null) === offered[field]) ? { wish: opened.place, words: storedWords(opened.place) } : chosenPlace(body);
  const wrong = 'fields' in place ? place.fields : place.wish === null ? ['team' as const] : [];
  if (fullName === null || email === null || 'fields' in place || place.wish === null) {
    const fields = new Set<DetailsField>([...(fullName === null ? ['name' as const] : []), ...(email === null ? ['email' as const] : []), ...wrong]);
    return { kind: 'invalid', fields: FIELDS.filter((field) => fields.has(field)) };
  }
  const taken = await invites.take(userId, code, { fullName, email, position: place.words, username }, place.wish);
  if (taken.outcome === 'joined' || taken.outcome === 'claimed') deps.details.submitted(userId);
  return { kind: 'ok', body: await inviteAnswer(deps, userId, taken) };
}

/**
 * One call of the details form, for a user already verified from initData. The tier is read fresh and only a person with
 * one passes. The form opens with what the person typed before, else with their register entry; an entry tied to the
 * account by its username alone keeps its email back, since it may be another person's. A saved form resumes the
 * question that waited for it, whatever becomes of the position in it. A page from before the lists sends the position as
 * free text: it is stored and claims nothing. `username` is the one Telegram signed.
 */
export async function detailsCall(
  deps: Pick<AnswerTurnDeps, 'access' | 'details' | 'store' | 'positionService' | 'invites' | 'clock'>,
  action: DetailsAction,
  userId: number,
  body: Record<string, unknown>,
  username: string | null = null,
): Promise<DetailsOutcome> {
  if (typeof body.invite === 'string') return inviteCall(deps, action, userId, body.invite, body, username);
  if ((await deps.access.tier(userId, { fresh: true })).kind === 'none') return { kind: 'refused' };
  if (action === 'get') {
    const [opened, held] = await Promise.all([openedWith(deps.store, userId), deps.positionService.placeOf(userId)]);
    return { kind: 'ok', body: { ...opened, ...(held === null ? {} : { place: asChosen(held) }) } };
  }
  const [name, email] = [accepted('name', body.name), accepted('email', body.email)];
  const listed = 'country' in body || 'team' in body || 'title' in body;
  const typed = accepted('position', body.position);
  const place = listed ? chosenPlace(body) : typed === null ? { fields: ['position' as const] } : { wish: null, words: typed };
  if (name === null || email === null || 'fields' in place) {
    const wrong = new Set<DetailsField>([...(name === null ? ['name' as const] : []), ...(email === null ? ['email' as const] : []), ...('fields' in place ? place.fields : [])]);
    return { kind: 'invalid', fields: FIELDS.filter((field) => wrong.has(field)) };
  }
  const { wish, words } = place;
  const asked = await deps.positionService.sent(userId, { fullName: name, email, position: words, username }, wish);
  // Whoever chose no team was asked for a position by that.
  if (listed && wish === null) await deps.store.positionRequests.claimPositionAsk(userId, deps.clock());
  const waiting = deps.details.submitted(userId);
  if (!listed) return { kind: 'ok', body: { state: 'saved', waiting } };
  return { kind: 'ok', body: { state: 'saved', waiting, claim: wish === null || asked.outcome === 'saved' ? null : await claimed(deps, userId, wish, asked) } };
}
