import { escapeHtml } from '../text';
import type { CaseCountry, CaseKind, Route } from './routes';
import { DETAILS_PER_DAY, READER_TEXT_MAX, SENDER_TEXT_MAX, type AskedAction, type CaseStatus, type ClosedStatus, type ReaderAction } from './types';

// Every line a person reads about feedback. HTML where a card is built, plain elsewhere. `ownership.ts` knows the messages
// of Rais about a case by these same lines.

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

/** The buttons of a reader's card. */
export const ACTION_LABELS: Record<ReaderAction, string> = {
  SEEN: 'Seen',
  IN_PROGRESS: 'In progress',
  IMPLEMENTED: 'Done',
  DECLINED: 'Declined',
  REPLY: 'Reply',
  NOTE: 'Note',
};

/** Where a case stands, with the reader who moved it there. */
export const STATE_LINES: Record<CaseStatus, (reader: string) => string> = {
  RECEIVED: () => 'Received',
  SEEN: (reader) => `Seen by ${reader}`,
  IN_PROGRESS: (reader) => `In progress, ${reader}`,
  IMPLEMENTED: (reader) => `Done by ${reader}`,
  DECLINED: (reader) => `Declined by ${reader}`,
  WITHDRAWN: () => 'Withdrawn',
};

/** Where a case stands for its sender, who is told no reader. */
export const STATE_LABELS: Record<CaseStatus, string> = {
  RECEIVED: 'Received',
  SEEN: 'Seen',
  IN_PROGRESS: 'In progress',
  IMPLEMENTED: 'Done',
  DECLINED: 'Declined',
  WITHDRAWN: 'Withdrawn',
};

/** What a reader is asked after a press. The question is all that is kept of it: the answer is a reply to it. */
export const QUESTIONS: Record<AskedAction, (reference: string) => string> = {
  IMPLEMENTED: (reference) => `What was the result of feedback ${reference}?`,
  DECLINED: (reference) => `Why is feedback ${reference} declined?`,
  REPLY: (reference) => `What should the sender of feedback ${reference} read?`,
  NOTE: (reference) => `Internal note on feedback ${reference}`,
};

/** The messages beside a card that name a case. */
export const caseLines = {
  added: (reference: string): string => `The sender added to feedback ${reference}`,
  withdrew: (reference: string): string => `The sender withdrew feedback ${reference}.`,
  closed: (reference: string): string => `Feedback ${reference} is already closed.`,
  cards: (reference: string): string => `Feedback ${reference} for`,
  news: (reference: string): string => `News on your feedback ${reference}`,
  waiting: (reference: string, days: number): string => `⏳ Feedback ${reference} has been waiting for ${days} days.`,
  askDetails: (reference: string): string => `What do you want to add to feedback ${reference}?`,
};

/** The pinned board of a group. */
export const boardLines = {
  open: (count: number): string => `📋 Open feedback (${count})`,
  none: 'No open feedback.',
  unread: 'The list cannot be shown right now.',
  more: (count: number): string => `and ${count} more`,
  age: (days: number): string => (days <= 0 ? 'today' : days === 1 ? '1 day' : `${days} days`),
  anonymous: 'anonymous',
  closedTitle: 'Closed in the last 30 days:',
  closed: ({ IMPLEMENTED, DECLINED, WITHDRAWN }: Record<ClosedStatus, number>): string => `✅ ${IMPLEMENTED} · ❌ ${DECLINED} · ↩️ ${WITHDRAWN}`,
};

/** The one-line answers of Rais to a reader that name no case. */
export const readerLines = {
  notAvailable: 'Not available',
  useButtons: 'Use the buttons under this feedback.',
  notRead: 'I do not read feedback.',
  textOnly: 'Answer the question with text.',
  tooLong: (length: number | string): string => `At most ${READER_TEXT_MAX} characters, please. This has ${length}. Answer the question again.`,
  notSaved: 'Your answer was not saved. Answer the question again.',
  removeKey: 'Remove the access key and answer again.',
  anonymousAdmin: 'Turn off anonymous posting to answer.',
};

/** The one-line messages of Rais to the sender of a case that name no case. */
export const senderLines = {
  openAgain: 'Open this feedback again to add details.',
  tooLong: (length: number | string): string => `At most ${SENDER_TEXT_MAX} characters, please. This has ${length}. Answer the question again.`,
  limit: `This feedback takes ${DETAILS_PER_DAY} additions a day. Try again tomorrow.`,
  noCaseWithKey: 'No feedback has this key.',
  notOpened: 'This feedback did not open. Send the key again.',
  moreThanKey: 'Your message holds more than the key, so I left it. Delete it when you no longer need it.',
  cases: 'Your feedback',
  cardClosed: 'Closed.',
};

export const feedbackCopy = {
  command: 'Send feedback',
  ask: 'Write your feedback in one message.',
  askPerson: 'Who is it about? Write the name.',
  inPrivate: 'Feedback goes in our private chat. Write /feedback there.',
  inApp: 'Open Feedback from the plus menu.',
  textOnly: 'Send it as text.',
  asText: 'Write it as text after /feedback.',
  offered: 'To send this as feedback, write /feedback with the text.',
  cardOpen: 'Send or cancel your open feedback card first.',
  tooLong: (length: number): string => `At most ${SENDER_TEXT_MAX} characters, please. This has ${length}.`,
  shortName: 'Write at least three letters of the name.',
  notFound: (name: string): string => `I do not know "${name}". Write the full name.`,
  which: (name: string): string => `Which "${name}"?`,
  noReader: 'Nobody can read this feedback, so it cannot be sent.',
  noReaderWithNames: 'Nobody can read feedback with these names, so it cannot be sent.',
  readersChanged: 'The readers have changed. Check them before you send.',
  limit: 'You have sent today\'s five pieces of feedback. Try again tomorrow.',
  failed: 'That did not work. Try again.',
  gone: 'This card is closed. Write /feedback to start again.',
  cancelled: 'Cancelled. Nothing was sent.',
  sent: (reference: string): string => `Sent. Your feedback is ${reference}.`,
  sentAnonymously: (key: string): string => `Sent anonymously. Rais cannot write to you about it.\nOptional: keep this key to read replies here. It is shown only once.\n<code>${escapeHtml(key)}</code>`,
  keyAlert: (key: string): string => `Sent anonymously. Rais cannot write to you about it.\nOptional: keep this key to read replies here. It is shown only once.\n${key}`,
  chatKeeps: 'This chat keeps what you typed. The readers do not see your name.',
  operator: 'A piece of feedback has no reader. Check the feedback settings.',
  uncertain: (reference: string, route: Route, count: number): string =>
    `${caseLines.cards(reference)} ${ROUTE_LABELS[route]}: ${count} ${count === 1 ? 'card' : 'cards'} may not have arrived. Rais does not send ${count === 1 ? 'it' : 'them'} again.`,
  unreachable: (reference: string, route: Route, count: number): string =>
    `${caseLines.cards(reference)} ${ROUTE_LABELS[route]}: ${count} ${count === 1 ? 'card' : 'cards'} cannot be delivered. Check that the reader has started the chat with Rais, or that the group and its topic are open to Rais.`,
  nobody: 'nobody in particular',
  unknownPerson: 'a person whose account is not known',
  namedBySender: (name: string): string => `"${name}" (named by the sender)`,
  unnamedReader: 'a reader without a known name',
  anonymous: 'Anonymous',
  alsoWith: (names: string): string => `Also with ${names}`,
  addedOn: (date: string): string => `Added by the sender, ${date}`,
  replyBy: (reader: string): string => `Reply by ${reader}`,
  addedByYou: (date: string): string => `Added by you, ${date}`,
  replyFromTeam: (date: string): string => `Reply from the team, ${date}`,
  sentOn: (date: string): string => `Sent ${date}`,
  noteBy: (reader: string): string => `Internal note by ${reader}`,
  leftOut: (count: number): string => (count === 1 ? '1 older entry is left out.' : `${count} older entries are left out.`),
  movedOn: 'This feedback has moved on.',
  startChat: 'Start a private chat with Rais first.',
  sendKeyAgain: 'Send your access key again.',
  noCases: 'You have sent no feedback.',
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
    myCases: 'My feedback',
    open: 'Open feedback',
    add: 'Add details',
    withdraw: 'Withdraw',
    withdrawNow: 'Withdraw the feedback',
    keep: 'Keep it',
    close: 'Close',
  },
} as const;
