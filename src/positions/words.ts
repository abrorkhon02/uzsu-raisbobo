import { cardDateTime } from '../clock';
import { escapeHtml, singleLine } from '../text';
import type { AddressFound } from './link';
import type { PositionLink } from './requests';
import type { Place, PositionCountry, PositionRank, PositionTeam, TitledPlace } from './types';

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
  join: 'Join',
  linkLinear: 'Link Linear',
  notThem: 'Not them',
  left: 'Left',
  stillHere: 'Still here',
} as const;

/** A place without its country. The rank always stands beside a title somebody typed, so that no title hides what is confirmed. */
export function roleWords({ team, rank, title }: TitledPlace): string {
  const place = team === null ? RANK_NAMES[rank] : `${TEAM_NAMES[team]} ${RANK_NAMES[rank]}`;
  return title === null ? place : rank === 'leadership' && LEADERSHIP_TITLES.includes(title) ? title : `${place}, ${title}`;
}

/** The team as its group is called. */
export const teamWords = ({ team }: Pick<TitledPlace, 'team'>): string => (team === null ? RANK_NAMES.leadership : TEAM_NAMES[team]);

/** A place in words. */
export const placeWords = (place: TitledPlace): string => `${roleWords(place)} · ${COUNTRY_NAMES[place.country]}`;

export const FOUND: Record<AddressFound['state'], string> = { found: 'Found', none: 'Not found', two: 'Two accounts', held: 'Used by someone else', pending: 'Not checked' };

export const linkedWords = (link: PositionLink | null): string =>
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
/** The head and first row of the notice about somebody who joined by an invite. */
const NOTICE_ROWS = new RegExp(`^Joined as .* · (?:${Object.values(COUNTRY_NAMES).join('|')})\\n\\nTelegram: `, 'm');
export const holdsAddress = (text: string): boolean => OPEN_ROWS.test(text) || NOTICE_ROWS.test(text);

export interface OpenCard extends CardPerson {
  groups: readonly string[];
  /** Whether the person is in an exec group of the country, without which a leading place gives nothing yet. */
  inExecGroup: boolean;
  email: string;
  found: AddressFound;
}

/** The groups of the person, and what a leading place still lacks. */
export function groupWords({ place, groups, inExecGroup }: OpenCard): string[] {
  const leading = place.rank === 'executive' || place.rank === 'leadership';
  return [...groups.map(singleLine), ...(leading && !inExecGroup ? ['Not in an exec group'] : [])];
}

/** The name Linear has for the address, where it is another one; null otherwise. */
export const otherName = ({ name, found }: OpenCard): string | null =>
  found.name !== null && singleLine(found.name).toLowerCase() !== singleLine(name).toLowerCase() ? singleLine(found.name) : null;

/** The card of an open claim: the only text that holds the address. */
export function openCard(card: OpenCard, again = false): string {
  const other = otherName(card);
  const rows = [telegramRow(card), row('Groups', groupWords(card).map(escapeHtml).join(', ') || 'None'), row('Linear', FOUND[card.found.state]), escapeHtml(card.email), ...(other === null ? [] : [escapeHtml(other)])];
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
  const linear = link === 'linked' ? ' Linear linked.' : link === null || link === 'pending' || link === 'waiting' || link === 'skipped' ? '' : ` Linear not linked. Ask ${escapeHtml(firstName(decider))}.`;
  return `${adjusted ? `Confirmed as ${words}.` : `Confirmed. ${words}.`}${linear}`;
}

export const declinedText = 'Not confirmed';

export const firstName = (name: string): string => singleLine(name).split(' ')[0] ?? name;

// What the app shows a person about their own claim, as plain text.

/** Who a claim waits for: "Lena confirms", "Lena or Timur confirms". */
export function waitingText(names: readonly string[]): string {
  const first = names.map(firstName);
  if (first.length === 0) return positionCopy.stillWaiting;
  return `${first.length === 1 ? first[0] : `${first.slice(0, -1).join(', ')} or ${first.at(-1)}`} confirms`;
}
export const heldText = 'Already your position';
export const oftenText = 'Too many changes. Try again later.';
export const refusedText = (decider: string): string => `${firstName(decider)} said no to this. Message ${firstName(decider)}.`;

// Invites by link.

const IN_COUNTRY: Record<PositionCountry, string> = { DE: 'in Germany', UK: 'in the UK', Global: 'in UzSU Global' };
export const inviteGone = 'This invite link no longer works.';
export const inviteOften = 'Too many tries. Try again in ten minutes.';
export const writeTo = (name: string): string => `Write to ${firstName(name)}`;
export const greetingText = (person: string, inviter: string, place: TitledPlace): string => `${escapeHtml(singleLine(person))}, ${escapeHtml(firstName(inviter))} invites you as ${escapeHtml(roleWords(place))} ${IN_COUNTRY[place.country]}.`;
/** All that goes with a link into the share sheet of Telegram. */
export const joinText = ({ country }: Pick<Place, 'country'>): string => `Join UzSU ${COUNTRY_NAMES[country]}`;
export const joinedWords = (place: TitledPlace): string => `You’re in. ${placeWords(place)}.`;
/** For whoever joined and cannot open the chat yet: access comes with the group of the team. `inviter` is null without a name. */
export const addsYouText = (inviter: string | null, place: TitledPlace): string => `${inviter === null ? 'Your team' : firstName(inviter)} adds you to the ${teamWords(place)} group`;

/** The notice to the inviter about whoever joined. */
export interface JoinedNotice extends CardPerson {
  /** `gone`: the position does not stand any more. */
  state: 'stands' | 'disowned' | 'gone';
  /** Null once nobody may act on the notice: the address leaves it together with the buttons. */
  email: string | null;
  link: PositionLink | null;
  /** What is left to do by hand in the group of the team; null for nothing. */
  group: 'add' | 'remove' | null;
}

export function joinedNotice(card: JoinedNotice): string {
  const address = card.email === null ? [] : [escapeHtml(card.email)];
  const linear = card.link === 'waiting' || card.link === 'skipped' ? [] : [row('Linear', linkedWords(card.link))];
  const rows =
    card.state === 'stands'
      ? [
          telegramRow(card),
          ...(card.link === 'linked' ? [...linear, ...address] : [...address.map((email) => row('Email', email)), ...linear]),
        ]
      : [telegramRow(card), row('Status', card.state === 'disowned' ? positionCopy.notThem : 'Position ended')];
  if (card.group !== null) rows.push(row('Group', `${card.group === 'add' ? 'Add to' : 'Remove from'} ${teamWords(card.place)} ${COUNTRY_NAMES[card.place.country]}`));
  return `<b>${escapeHtml(singleLine(card.name))}</b>\nJoined as ${escapeHtml(placeWords(card.place))}\n\n${rows.join('\n')}`;
}

/** To an inviter who may not confirm it: what the person claims now, which others decide. */
export const joinedAsClaim = (card: CardPerson, offered: boolean): string =>
  `${head(card)}\n\n${offered ? 'Joined with your invite' : 'Joined with another place'}, waits to be confirmed\n${telegramRow(card)}`;

export const linkStays = (name: string): string => `The Linear link of ${escapeHtml(singleLine(name))} stays, please look.`;

/** The one question to whoever is above somebody who left a group; null where no name is known. */
export const hasLeftText = (name: string | null): string => `Has ${name === null ? 'somebody' : escapeHtml(singleLine(name))} left UzSU?`;

/** What the other side of a question reads once the person left: `asker` waited for their answer, `asked` was to give one. `back`: they are in UzSU again, the question stays closed. */
export const leftQuestionText = (name: string, as: 'asker' | 'asked', back: boolean): string => {
  if (back) return as === 'asker' ? `Your question to ${escapeHtml(singleLine(name))} is closed.` : `The question from ${escapeHtml(singleLine(name))} to you is closed.`;
  return as === 'asker' ? `${escapeHtml(singleLine(name))} has left UzSU and will not answer your question.` : `${escapeHtml(singleLine(name))} has left UzSU. Their question to you is closed.`;
};
