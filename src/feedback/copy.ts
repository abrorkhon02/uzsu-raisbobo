import { escapeHtml } from '../text';
import type { CaseCountry, CaseKind, Route } from './routes';
import { SENDER_TEXT_MAX } from './types';

// Every line a person reads about feedback. HTML where a card is built, plain elsewhere.

export const KIND_LABELS: Record<CaseKind, string> = {
  IDEA: '💡 Idea',
  FEEDBACK: '💬 Feedback',
  PERSON: '🤝 Working with someone',
  COMPLIANCE: '🛡 Compliance concern',
};

export const COUNTRY_LABELS: Record<CaseCountry, string> = { DE: 'Germany', UK: 'United Kingdom', Global: 'Global' };

/** The readers of a route without a name. */
export const ROUTE_LABELS: Record<Route, string> = {
  team: 'the leadership group of the country',
  confidential: 'the confidential readers of the country',
  star: 'the Star Chamber',
  global: 'UzSU Global',
  about_global: 'the readers of feedback about UzSU Global',
};

export const feedbackCopy = {
  command: 'Send feedback',
  ask: 'Write your feedback in one message.',
  askPerson: 'Who is it about? Write the name.',
  inPrivate: 'Feedback goes in our private chat. Write /feedback there.',
  inTelegram: 'Write /feedback in our Telegram chat.',
  textOnly: 'Send it as text.',
  asText: 'Write it as text after /feedback.',
  offered: 'To send this as feedback, write /feedback with the text.',
  cardOpen: 'Send or cancel your open feedback card first.',
  tooLong: (length: number): string => `At most ${SENDER_TEXT_MAX} characters, please. This has ${length}.`,
  shortName: 'Write at least three letters of the name.',
  notFound: (name: string): string => `I do not know "${name}". Write the full name.`,
  which: (name: string): string => `Which "${name}"?`,
  noReader: 'Nobody can read this case, so it cannot be sent.',
  noReaderWithNames: 'Nobody can read a case with these names, so it cannot be sent.',
  readersChanged: 'The readers have changed. Check them before you send.',
  limit: 'You have sent today\'s five cases. Try again tomorrow.',
  failed: 'That did not work. Try again.',
  gone: 'This card is closed. Write /feedback to start again.',
  cancelled: 'Cancelled. Nothing was sent.',
  sent: (reference: string): string => `Sent. Your case is ${reference}.`,
  sentAnonymously: (key: string): string => `Sent anonymously. Your access key, shown only once:\n<code>${escapeHtml(key)}</code>`,
  keyAlert: (key: string): string => `Sent. Your access key, shown only once: ${key}`,
  chatKeeps: 'This chat keeps what you typed. The readers do not see your name.',
  reply: 'Replies to feedback do not reach anybody yet.',
  operator: 'A feedback case has no reader. Check the feedback settings.',
  uncertain: (reference: string, route: Route, count: number): string =>
    `Feedback case ${reference} for ${ROUTE_LABELS[route]}: ${count} ${count === 1 ? 'card' : 'cards'} may not have arrived. Rais does not send ${count === 1 ? 'it' : 'them'} again.`,
  unreachable: (reference: string, route: Route, count: number): string =>
    `Feedback case ${reference} for ${ROUTE_LABELS[route]}: ${count} ${count === 1 ? 'card' : 'cards'} cannot be delivered. Check that the reader has started the chat with Rais, or that the group and its topic are open to Rais.`,
  nobody: 'nobody in particular',
  unknownPerson: 'a person whose account is not known',
  namedBySender: (name: string): string => `"${name}" (named by the sender)`,
  unnamedReader: 'a reader without a known name',
  anonymous: 'Anonymous',
  buttons: {
    kind: 'Kind',
    country: 'Country',
    person: 'Person',
    noPerson: 'Send without a name',
    asWritten: 'Keep as written',
    anonymous: 'Anonymous',
    globalOnly: 'UzSU Global only',
    send: 'Send',
    cancel: 'Cancel',
    back: 'Back',
  },
} as const;
