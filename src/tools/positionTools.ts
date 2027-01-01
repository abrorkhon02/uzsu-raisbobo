import { berlinDate, berlinDayStart } from '../clock';
import { fitted } from '../positions/desk';
import { inviteWords, type InviteSeen } from '../positions/inviteDesk';
import type { LeavingDesk } from '../positions/leavingDesk';
import type { OwnPosition } from '../positions/service';
import { rankOfPlace, type PeoplePageAnswer, type ShownPerson, type ShownTeam } from '../positions/structurePlaces';
import { POSITION_COUNTRIES, POSITION_RANKS, POSITION_TEAMS, type Place, type PositionCountry, type PositionRank, type PositionTeam } from '../positions/types';
import { COUNTRY_NAMES, placeWords, TEAM_NAMES } from '../positions/words';
import type { AnswerRank } from '../store/types';
import { singleLine } from '../text';
import type { ChangeInvitePayload, InvitePersonPayload, PersonLeftPayload } from './positionSchemas';

// What Rais reads and proposes about positions. Reading goes through the People page's own gate and source, inviting
// through the invite desk, so a chat never does more than the app.

/** The most people one call lists; the counts are of all of them. */
export const MAX_LISTED_HOLDERS = 60;

export interface PositionToolDeps {
  /** The gate of the People page. */
  standing: (userId: number, rank: AnswerRank) => Promise<{ reads: boolean }>;
  /** The People page as this person reads it. */
  page: (userId: number) => Promise<PeoplePageAnswer>;
  /** The person's own claim, as their form shows it. */
  own: (userId: number) => Promise<OwnPosition | null>;
  /** The places this person may offer by invite now. */
  places: (userId: number) => Promise<Place[]>;
  /** The open invites this person may see. */
  invites: (userId: number) => Promise<InviteSeen[]>;
  /** The desk of those who leave, which asks every right itself. */
  leaving: () => Pick<LeavingDesk, 'named' | 'draft' | 'leftSince'>;
  /** The suspended accounts of somebody who left, by which alone their tasks are found, as far as they are proven to be theirs for this reader. */
  suspendedTasksOf: (reader: number, userId: number) => Promise<string[]>;
}

export interface PositionQuery {
  country?: PositionCountry | undefined;
  team?: PositionTeam | undefined;
  rank?: PositionRank | undefined;
  name?: string | undefined;
  vacant?: boolean | undefined;
}

export const POSITIONS_PRIVATE_ONLY = 'Not shown: who holds which position is read only in the private chat with Rais or in the app. Tell the person to ask there.';
export const POSITIONS_CLOSED = 'Not shown: the People page is open to people with a confirmed position and to exec groups, and this person is neither. Tell them so in one line.';
export const POSITIONS_FAILED = 'The positions could not be read just now. Tell the person to try again later.';
export const INVITE_LINK_PRIVATE_ONLY = 'Not proposed: invites are made only in the private chat with Rais or in the app. Nothing was made. Tell the person to ask there.';
export const INVITE_NOT_OWN_WORDS =
  "Not proposed: an invite gives rights, so it starts only from the person's own words: a plain message or voice message in Telegram, or a typed message in the app, with no file, photo, forward, quote, edit or search in the turn. Nothing was made. Ask them to write it as a message of its own.";
export const CANNOT_INVITE = 'Not proposed: this person cannot invite anybody. Inviting by link is for leadership and executives, for the places under their own. Nothing was made. Tell them so in one line.';
export const INVITE_FAILED = 'Not proposed: the invite could not be prepared. Tell the person to try again later.';

export const LEAVING_PRIVATE_ONLY = 'Not done: who leaves UzSU is told and asked only in the private chat with Rais or in the app. Nothing was proposed. Tell the person to ask there.';
export const LEAVING_NOT_OWN_WORDS =
  "Not proposed: nobody is removed on words that are not the person's own: it takes a plain message or voice message in Telegram, or a typed message in the app, with no file, photo, forward, quote, edit or search in the turn. Nothing ended. Ask them to write it as a message of its own.";
export const LEAVING_FAILED = 'Not proposed: the card could not be prepared, and nothing ended. Tell the person to try again later.';
export const WHO_LEFT_CLOSED = 'Not shown: who left is for the leadership and executives of that country, and this person is neither. Tell them so in one line.';
export const WHO_LEFT_FAILED = 'Who left could not be read just now. Tell the person to try again later.';

/** How anybody's own position is set and decided: no tool does either. */
const OWN_POSITION_NOTE =
  'A person sets or changes their own position in their form (open_my_details posts its button). A claim is confirmed, adjusted or declined on the card Rais sends to whoever is above, or in the app; no tool does it. Who is above: the executive of the team, the leadership of the branch, the Global chairperson, the owner.';

const matches = (place: { country: PositionCountry; team: ShownTeam; rank: PositionRank }, query: PositionQuery): boolean =>
  (query.country === undefined || place.country === query.country) && (query.team === undefined || place.team === query.team) && (query.rank === undefined || place.rank === query.rank);

const invited = ({ firstName, place, createdAt, endsAt }: InviteSeen) => ({ first_name: firstName, place: placeWords(place), sent: berlinDate(createdAt), ends: berlinDate(endsAt) });

/** A read for one person. `page` false leaves out everything of the People page; their own claim is theirs either way. */
export async function readPositions(deps: PositionToolDeps, userId: number, rank: AnswerRank, query: PositionQuery): Promise<{ result: Record<string, unknown> } | { refused: string }> {
  const [{ reads }, own] = await Promise.all([deps.standing(userId, rank), deps.own(userId)]);
  const claim = own?.state === 'claimed' ? { your_claim: { place: placeWords(own.place), confirmed_by: own.by.map(({ name }) => name) } } : {};
  if (!reads) {
    return own?.state === 'claimed' ? { result: { ...claim, note: `The People page is not open to this person yet. ${OWN_POSITION_NOTE}` } } : { refused: POSITIONS_CLOSED };
  }
  const [page, open] = await Promise.all([deps.page(userId), deps.invites(userId)]);
  const name = query.name === undefined ? '' : singleLine(query.name).toLowerCase();
  const holders = page.people
    .filter((person) => person.name.toLowerCase().includes(name))
    .flatMap((person): ShownPerson[] => {
      const places = person.places.filter((place) => matches(place, query));
      return places.length === 0 ? [] : [{ ...person, places }];
    });
  const others = page.others
    .filter((person) => person.name.toLowerCase().includes(name))
    .flatMap((person) => {
      const places = person.places.filter((place) => matches({ ...place, rank: rankOfPlace(place) }, query));
      return places.length === 0 ? [] : [{ ...person, places }];
    });
  const count = (held: PositionRank): number => holders.filter((person) => person.places.some((place) => place.rank === held)).length;
  const vacancies = name === '' ? page.vacancies.filter((vacancy) => matches(vacancy, query)) : [];
  const invites = open.filter((invite) => invite.place.country === (query.country ?? invite.place.country) && matches(invite.place, query) && (invite.firstName ?? '').toLowerCase().includes(name));
  const listed =
    query.vacant === true
      ? {}
      : {
          counts: { people: holders.length, ...Object.fromEntries(POSITION_RANKS.map((held) => [held, count(held)])), ...(others.length === 0 ? {} : { named_on_structure_page: others.length }) },
          people: holders.slice(0, MAX_LISTED_HOLDERS).map(({ name: called, places }) => ({
            name: called,
            places: places.map(({ country, team, rank: held, level, title, region, since }) => ({ country, team, rank: held, level, position: title, ...(region === null ? {} : { region }), ...(since === null ? {} : { since }) })),
          })),
          ...(holders.length > MAX_LISTED_HOLDERS ? { not_listed: holders.length - MAX_LISTED_HOLDERS } : {}),
          ...(others.length === 0
            ? {}
            : {
                named_on_structure_page: others.slice(0, MAX_LISTED_HOLDERS).flatMap(({ name: called, known, places }) =>
                  places.map(({ country, team, level, title, region }) => ({ name: called, country, team, level, position: title, ...(region === null ? {} : { region }), on_rais: known })),
                ),
              }),
          ...(others.length > MAX_LISTED_HOLDERS ? { named_not_listed: others.length - MAX_LISTED_HOLDERS } : {}),
        };
  return {
    result: {
      ...listed,
      vacancies,
      ...claim,
      ...(invites.length === 0 ? {} : { open_invites: invites.map(invited) }),
      note: `A vacancy is a team without an executive or a branch without leadership; officer and member places are never counted as vacant. ${OWN_POSITION_NOTE}`,
    },
  };
}

const list = (words: readonly string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`);

/** The places in one line, teams with the same ranks named together. */
export function placesLine(places: readonly Place[]): string {
  return POSITION_COUNTRIES.flatMap((country) => {
    const here = places.filter((place) => place.country === country);
    const teams = new Map<string, string[]>();
    for (const team of POSITION_TEAMS) {
      const ranks = list(here.filter((place) => place.team === team).map((place) => place.rank));
      if (ranks !== '') teams.set(ranks, [...(teams.get(ranks) ?? []), TEAM_NAMES[team]]);
    }
    const parts = [...(here.some((place) => place.team === null) ? ['leadership'] : []), ...[...teams].map(([ranks, named]) => `${ranks} in ${named.join(', ')}`)];
    return parts.length === 0 ? [] : [`${COUNTRY_NAMES[country]}: ${parts.join('; ')}`];
  }).join('. ');
}

export interface InviteAsked {
  first_name?: string | undefined;
  country?: PositionCountry | undefined;
  team?: PositionTeam | undefined;
  position?: PositionRank | undefined;
  title?: string | undefined;
  email?: string | undefined;
}

type Drafted<T> = { card: T } | { refused: string; reason: string };
const refused = (reason: string, words: string): { refused: string; reason: string } => ({ reason, refused: words });

/**
 * The card of a new invite. What is not said is filled in only where the person may offer one value alone; anything else
 * missing is asked for. The press asks the desk everything again.
 */
export async function draftInvite(deps: PositionToolDeps, userId: number, askerName: string, asked: InviteAsked): Promise<Drafted<InvitePersonPayload>> {
  const places = await deps.places(userId);
  if (places.length === 0) return refused('cannot_invite', CANNOT_INVITE);
  const leadership = asked.position === 'leadership';
  const fits = places.filter(
    (place) => (asked.country === undefined || place.country === asked.country) && (asked.team === undefined || leadership || place.team === asked.team) && (asked.position === undefined || place.rank === asked.position),
  );
  const offer = `This person may invite these and no other: ${placesLine(places)}.`;
  if (fits.length === 0) return refused('not_offered', `Not proposed: they may not invite for that place. ${offer} Nothing was made. Say it in one line.`);
  const only = <T>(values: readonly T[]): T | undefined => (new Set(values).size === 1 ? values[0] : undefined);
  const country = asked.country ?? only(fits.map((place) => place.country));
  const rank = asked.position ?? only(fits.map((place) => place.rank));
  const team = rank === 'leadership' ? null : (asked.team ?? only(fits.map((place) => place.team)) ?? undefined);
  const firstName = asked.first_name === undefined ? '' : singleLine(asked.first_name);
  const missing = [
    ...(firstName === '' ? ['the first name'] : []),
    ...(country === undefined ? ['the country'] : []),
    ...(team === undefined ? ['the team'] : []),
    ...(rank === undefined ? ['the position'] : []),
  ];
  if (firstName === '' || country === undefined || team === undefined || rank === undefined) {
    return refused('missing', `Not proposed yet: ask in one line for ${missing.join(' and ')}. ${offer} Nothing was made.`);
  }
  const place = fitted({ country, team, rank, title: asked.title ?? null });
  if ('outcome' in place) return refused('unfit', `Not proposed: the ${place.outcome === 'title' ? 'title' : 'team and position'} cannot be used. ${offer} Nothing was made.`);
  if (!fits.some((one) => one.country === place.country && one.team === place.team && one.rank === place.rank)) return refused('not_offered', `Not proposed: they may not invite for that place. ${offer} Nothing was made. Say it in one line.`);
  const words = inviteWords({ firstName, email: asked.email ?? null });
  if ('outcome' in words) return refused(words.outcome, `Not proposed: the ${words.outcome === 'name' ? 'first name' : 'email address'} cannot be used. Ask for it in one line. Nothing was made.`);
  return { card: { kind: 'invite_person', askerName, ...words, ...place } };
}

export interface InviteChangeAsked {
  first_name: string;
  action: 'share' | 'withdraw';
  country?: PositionCountry | undefined;
  team?: PositionTeam | undefined;
}

/** The card that withdraws an open invite or makes a new link for it. Of two alike from one person, the newest. */
export async function draftInviteChange(deps: PositionToolDeps, userId: number, askerName: string, asked: InviteChangeAsked): Promise<Drafted<ChangeInvitePayload>> {
  const open = await deps.invites(userId);
  const name = singleLine(asked.first_name).toLowerCase();
  const found = open.filter(
    ({ firstName, place }) => (firstName ?? '').toLowerCase() === name && (asked.country === undefined || place.country === asked.country) && (asked.team === undefined || place.team === asked.team),
  );
  const said = ({ firstName, place, createdAt }: InviteSeen): string => `${firstName} (${placeWords(place)}, sent ${berlinDate(createdAt)})`;
  if (found.length === 0) {
    return refused('no_invite', open.length === 0 ? 'Not proposed: there is no open invite. Nothing was changed.' : `Not proposed: no open invite for that name. Open: ${open.slice(0, 20).map(said).join('; ')}. Nothing was changed.`);
  }
  if (new Set(found.map(({ inviter, place }) => [inviter, place.country, place.team, place.rank].join(' '))).size > 1) {
    return refused('several', `Not proposed: more than one open invite fits: ${found.map(said).join('; ')}. Ask which one. Nothing was changed.`);
  }
  const invite = found.reduce((newest, other) => (other.createdAt > newest.createdAt ? other : newest));
  return { card: { kind: 'change_invite', askerName, action: asked.action, inviteId: invite.id, firstName: invite.firstName ?? '', ...invite.place, sentAt: invite.createdAt.toISOString() } };
}

const NOT_LEAVING = {
  gone: 'they hold no confirmed position there',
  refused: 'only somebody above them can remove them, and nobody removes themselves',
  unknown: 'Telegram did not answer whether this person may do it; they can try again in a moment',
  last_leadership: 'nobody else leads this branch, so only the owner can remove them',
  going: 'it is under way already, as the card of whoever pressed shows',
} as const;

export interface LeavingAsked {
  name: string;
  country?: PositionCountry | undefined;
  team?: PositionTeam | undefined;
}

/** The card of somebody who left. Of two who fit, or one who fits in two countries, nobody is taken: the person says which. */
export async function draftLeaving(deps: PositionToolDeps, userId: number, askerName: string, { name, country, team }: LeavingAsked): Promise<Drafted<PersonLeftPayload>> {
  const desk = deps.leaving();
  const meant = await desk.named(userId, singleLine(name), { country, team });
  if (meant.length === 0) return refused('nobody', 'Not proposed: nobody with a confirmed position has that name there. Ask for the full name as list_positions shows it; for somebody who holds no position, linear_suspend can still end their Linear account. Nothing ended.');
  if (meant.length > 1) {
    const said = meant.slice(0, 20).map((one) => `${one.name} (${one.place})`);
    return refused('several', `Not proposed: more than one fits: ${said.join('; ')}. Ask in one line which one is meant. Nothing ended.`);
  }
  const [one] = meant as [(typeof meant)[0]];
  const drafted = await desk.draft(userId, askerName, one.userId, one.country);
  return 'card' in drafted ? drafted : refused(drafted.outcome, `Not proposed for ${one.name} (${one.place}): ${NOT_LEAVING[drafted.outcome]}. Nothing ended. Say it in one line.`);
}

/** How far back who left is read when no day is named. */
const LEFT_DAYS = 90;

/** Who left since a day in the countries this person leads or is an executive of: names, places and days. */
export async function readLeft(deps: PositionToolDeps, userId: number, now: Date, { country, since }: { country?: PositionCountry | undefined; since?: string | undefined }): Promise<{ result: Record<string, unknown> } | { refused: string }> {
  const from = since === undefined ? new Date(now.getTime() - LEFT_DAYS * 24 * 60 * 60 * 1000) : berlinDayStart(since);
  const read = await deps.leaving().leftSince(userId, from, country);
  if (read === null) return { refused: WHO_LEFT_CLOSED };
  const { countries, left } = read;
  return {
    result: {
      countries,
      since: since ?? berlinDate(from),
      count: left.length,
      left: left.slice(0, MAX_LISTED_HOLDERS).map(({ name, place, at }) => ({ name, place, left: berlinDate(at) })),
      ...(left.length > MAX_LISTED_HOLDERS ? { not_listed: left.length - MAX_LISTED_HOLDERS } : {}),
    },
  };
}
