import { cardDateTime } from '../clock';
import { escapeHtml, singleLine } from '../text';
import type { AddressFound } from './link';
import type { PositionLink } from './requests';
import type { PositionCountry, PositionRank, PositionTeam, TitledPlace } from './types';

// Every text about a claim that goes over Telegram. All values are escaped here.

export const COUNTRY_NAMES: Record<PositionCountry, string> = { DE: 'Germany', UK: 'UK', Global: 'Global' };
export const TEAM_NAMES: Record<PositionTeam, string> = { operations: 'Operations', infocom: 'InfoCom', 'finance-coop': 'Finance', it: 'IT', strategy: 'Strategy' };
/** The places of the leadership that the form offers by name. */
export const LEADERSHIP_TITLES: readonly string[] = ['Secretary General', 'Deputy', 'Head of Strategy'];
const RANK_NAMES: Record<PositionRank, string> = { leadership: 'Leadership', executive: 'executive', officer: 'officer', member: 'member' };

export const positionCopy = {
  confirm: 'Confirm',
  adjust: 'Adjust',
  decline: 'Not right',
  message: 'Message',
  changePosition: 'Change position',
  stillWaiting: 'Still waiting',
  /** A group whose title is not known. */
  group: 'Group',
  toastRefused: 'You can’t confirm this',
  toastChanged: 'This changed. Look again.',
  toastGone: 'Already decided',
  toastFailed: 'Try again',
} as const;

/** A place in words. The rank always stands beside a title somebody typed, so that no title hides what is confirmed. */
export function placeWords({ country, team, rank, title }: TitledPlace): string {
  const place = team === null ? RANK_NAMES[rank] : `${TEAM_NAMES[team]} ${RANK_NAMES[rank]}`;
  const own = title === null ? place : rank === 'leadership' && LEADERSHIP_TITLES.includes(title) ? title : `${place}, ${title}`;
  return `${own} · ${COUNTRY_NAMES[country]}`;
}

const FOUND: Record<AddressFound['state'], string> = { found: 'Found', none: 'Not found', two: 'Two accounts', held: 'Used by someone else', pending: 'Not checked' };

const linkedWords = (link: PositionLink | null): string =>
  link === 'linked' ? 'Linked' : link === 'country' ? 'Other country' : link === null || link === 'pending' ? 'Linked later' : 'Not linked';

export interface CardPerson {
  userId: number;
  name: string;
  username: string | null;
  place: TitledPlace;
}

const head = ({ name, place }: CardPerson): string => `<b>${escapeHtml(singleLine(name))}</b>\n${escapeHtml(placeWords(place))}`;
const row = (label: string, value: string): string => `${label}: ${value}`;

const telegramRow = ({ userId, name, username }: CardPerson): string =>
  row('Telegram', username === null ? `<a href="tg://user?id=${userId}">${escapeHtml(singleLine(name))}</a>, no username` : `@${escapeHtml(username)}`);

/** The rows of an open card as Telegram hands its text back: whatever reads like this holds an address. */
const OPEN_ROWS = new RegExp(`^Telegram: .*\\nGroups: .*\\nLinear: (?:${Object.values(FOUND).join('|')})$`, 'm');
export const holdsOpenCard = (text: string): boolean => OPEN_ROWS.test(text);

export interface OpenCard extends CardPerson {
  groups: readonly string[];
  /** Whether the person is in an exec group of the country, without which a leading place gives nothing yet. */
  inExecGroup: boolean;
  email: string;
  found: AddressFound;
}

/** The card of an open claim: the only text that holds the address. */
export function openCard(card: OpenCard, again = false): string {
  const leading = card.place.rank === 'executive' || card.place.rank === 'leadership';
  const groups = [...card.groups.map((title) => escapeHtml(singleLine(title))), ...(leading && !card.inExecGroup ? ['Not in an exec group'] : [])];
  const { state, name } = card.found;
  const other = name !== null && singleLine(name).toLowerCase() !== singleLine(card.name).toLowerCase() ? [escapeHtml(singleLine(name))] : [];
  const rows = [telegramRow(card), row('Groups', groups.join(', ') || 'None'), row('Linear', FOUND[state]), escapeHtml(card.email), ...other];
  return `${again ? `${positionCopy.stillWaiting}\n\n` : ''}${head(card)}\n\n${rows.join('\n')}`;
}

/** The one reminder, under a card that is there. */
export const reminderText = (card: CardPerson): string => `${positionCopy.stillWaiting}\n\n${head(card)}`;

export interface ClosedCard extends CardPerson {
  status: 'Confirmed' | 'Not confirmed' | 'Changed' | 'Already confirmed';
  /** Who did it; null where nobody is known. */
  by: string | null;
  at: Date | null;
  /** Only of a confirmed claim. */
  link?: PositionLink | null;
}

export function closedCard(card: ClosedCard): string {
  const status = [card.status, ...(card.by === null ? [] : [escapeHtml(singleLine(card.by))]), ...(card.at === null ? [] : [cardDateTime(card.at)])].join(' · ');
  return `${head(card)}\n\n${[telegramRow(card), ...(card.link === undefined ? [] : [row('Linear', linkedWords(card.link))]), row('Status', status)].join('\n')}`;
}

/** The card of somebody who may not decide the claim any more. */
export const refusedCard = (card: CardPerson): string => `${head(card)}\n\n${positionCopy.toastRefused}`;

/** What the claimant hears. `adjusted`: another place was confirmed than the one they named. */
export function confirmedText({ place, adjusted, link, decider }: { place: TitledPlace; adjusted: boolean; link: PositionLink | null; decider: string }): string {
  const words = escapeHtml(placeWords(place));
  const linear = link === 'linked' ? ' Linear linked.' : link === null || link === 'pending' || link === 'skipped' ? '' : ` Linear not linked. Ask ${escapeHtml(firstName(decider))}.`;
  return `${adjusted ? `Confirmed as ${words}.` : `Confirmed. ${words}.`}${linear}`;
}

export const declinedText = 'Not confirmed';

const firstName = (name: string): string => singleLine(name).split(' ')[0] ?? name;
