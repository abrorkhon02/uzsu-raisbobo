import type { IsoDate } from '../clock';
import type { CaseCountry, CaseFacts, CaseKind, GroupKind, Readers, Route, Subject } from './routes';

/** The most characters of what a sender writes. */
export const SENDER_TEXT_MAX = 1200;
/** The most characters of what a reader writes. */
export const READER_TEXT_MAX = 800;
/** The most persons one case names. */
export const SUBJECTS_MAX = 5;
/** How long the name of a person concerned may be. */
export const NAME_MAX = 100;
/** Details one case takes on one Berlin day; each goes to the readers at once. */
export const DETAILS_PER_DAY = 10;
/** Days without a touch of a reader after which the readers of an open case are reminded. */
export const REMIND_AFTER_DAYS = 3;
/** Cases one person may send on one Berlin day. */
export const CASES_PER_DAY = 5;

export type CaseStatus = 'RECEIVED' | 'SEEN' | 'IN_PROGRESS' | 'IMPLEMENTED' | 'DECLINED' | 'WITHDRAWN';
/** Where a reader may move a case. */
export type ReaderStatus = Exclude<CaseStatus, 'RECEIVED' | 'WITHDRAWN'>;
/** What a reader does with a case. All but `SEEN` and `IN_PROGRESS` need a text, which Rais asks for. */
export type ReaderAction = ReaderStatus | 'REPLY' | 'NOTE';
export type AskedAction = Exclude<ReaderAction, 'SEEN' | 'IN_PROGRESS'>;
export type SenderEventKind = 'SENDER_ADDITION' | 'WITHDRAWN';
export type EventKind = 'STATUS_CHANGE' | 'PUBLIC_REPLY' | 'INTERNAL_NOTE' | SenderEventKind;
export type CopyKind = GroupKind | 'PRIVATE';

export interface Sender {
  telegramId: number;
  username: string | null;
  displayName: string;
}

export interface Reader {
  telegramId: number;
  name: string;
}

/** How a sender shows that a case is theirs: the key of an anonymous one, or the verified Telegram id of a named one. */
export type SenderProof = { key: string } | { telegramId: number; reference: string };

export interface NewCase extends CaseFacts {
  body: string;
  /** The names of persons whose account is not known or was only guessed from the name, as the sender gave them. For the readers alone. */
  subjectNames: readonly string[];
}

/** One thing that happened to a case, as its sender sees it: no reader is named. */
export interface CaseEvent {
  id: string;
  seq: number;
  kind: EventKind;
  text: string | null;
  from: CaseStatus | null;
  to: CaseStatus | null;
  on: IsoDate;
  /** Null for what an anonymous sender did. */
  at: Date | null;
}

export interface ReaderEvent extends CaseEvent {
  actor: Reader | null;
}

export interface CaseSummary {
  id: string;
  reference: string;
  anonymous: boolean;
  kind: CaseKind;
  country: CaseCountry;
  status: CaseStatus;
  body: string;
  submittedOn: IsoDate;
  /** Null for an anonymous case. */
  submittedAt: Date | null;
  closedOn: IsoDate | null;
}

/** A case for its sender, without internal notes. */
export interface SenderCase extends CaseSummary {
  events: CaseEvent[];
}

/** A case for one of its readers. */
export interface ReaderCase extends CaseSummary {
  route: Route;
  subjects: Subject[];
  /** See `NewCase`. */
  subjectNames: string[];
  sender: Sender | null;
  events: ReaderEvent[];
}

export type TextProblem = 'empty' | 'too_long';

/**
 * `key` is given here once and stored nowhere; a named case has none. `readers_changed`: somebody would read it whom the
 * sender was not shown, so nothing is stored; the sender decides again with the readers of `routing`.
 */
export type CreateResult =
  | { state: 'sent'; id: string; reference: string; key: string | null }
  | { state: 'readers_changed'; routing: Readers }
  | { state: 'no_reader' | TextProblem };

/** `not_found` is the one answer for a case that does not exist and for one this person may not read. */
export type ReaderResult<Refusal extends string = never> = { state: 'done'; case: ReaderCase } | { state: 'not_found' | Refusal };
export type SenderResult<Refusal extends string = never> = { state: 'done'; case: SenderCase } | { state: 'not_found' | Refusal };

/** One card of a case in Telegram. */
export interface Copy {
  id: string;
  kind: CopyKind;
  chatId: number;
  threadId: number | null;
  /** Null until it is delivered. */
  messageId: number | null;
}

/** What one card is owed. Good for the moment only: asked again before each send, since the readers may have changed. */
export interface Delivery {
  copy: Copy;
  case: ReaderCase;
  /** Everybody who reads the case now, whichever card they have. */
  readers: readonly number[];
  /** The newest event `case` holds; handed back with what was sent. */
  seq: number;
  /** The card is there and shows an older state. */
  refresh: boolean;
  /** Messages owed under the card, oldest first. */
  notices: { id: string; event: ReaderEvent }[];
}

/** `no_reader`: nobody may read the case now, so whatever it is owed waits; the operator has to know, unless the case is about them. */
export type Deliveries = { state: 'ok'; owed: Delivery[] } | { state: 'no_reader'; subjects: Subject[] };

/** What a named sender has not been told yet, oldest first. */
export interface Push {
  telegramId: number;
  reference: string;
  /** Where the case stands now; an event may name an older state. */
  status: CaseStatus;
  events: CaseEvent[];
}

export type ClosedStatus = 'IMPLEMENTED' | 'DECLINED' | 'WITHDRAWN';

/** An open case as the board of a group shows it. Whom it concerns is left out on purpose. */
export interface BoardCase {
  reference: string;
  kind: CaseKind;
  status: CaseStatus;
  submittedOn: IsoDate;
  /** Null for an anonymous case. */
  author: string | null;
  /** Its card in this group. */
  messageId: number;
  threadId: number | null;
}

export interface Board {
  /** Oldest first, those of one day by reference. */
  open: BoardCase[];
  /** Closed today or on one of the 29 days before. */
  closed: Record<ClosedStatus, number>;
}

/** The reminder a card is owed. */
export interface Reminder {
  copy: Copy;
  reference: string;
  /** Since a reader last touched the case, or since it was sent. */
  days: number;
}

/**
 * The feedback cases. What a reader sees or does is checked against the readers of that moment, in the transaction that
 * reads or changes the case; a person the case is about is never one of them.
 */
export interface CaseStore {
  /**
   * `sender` is null for an anonymous case: then nothing about the sender reaches the store. `shown` are the Telegram ids
   * of the readers the sender was shown; the case goes to nobody else.
   */
  create(draft: NewCase, sender: Sender | null, shown: readonly number[]): Promise<CreateResult>;

  /** The case as its sender sees it. */
  ofSender(proof: SenderProof): Promise<SenderResult>;
  /** The named cases of a person, newest first. */
  casesOf(telegramId: number): Promise<CaseSummary[]>;
  /** Details sent again after a lost answer are stored once: the text of the newest entry, when the sender wrote it today, changes nothing and is `done`. */
  addDetails(proof: SenderProof, text: string): Promise<SenderResult<TextProblem | 'closed' | 'limit'>>;
  withdraw(proof: SenderProof): Promise<SenderResult<'closed'>>;

  /** `groups` are the chats the case goes to now; nowhere else but in private may it be talked about. */
  open(readerId: number, reference: string): Promise<{ state: 'done'; case: ReaderCase; groups: readonly number[] } | { state: 'not_found' }>;
  /** Forward only, steps may be skipped; `text` is the result or the reason of a closing. */
  move(reader: Reader, reference: string, to: ReaderStatus, text: string | null): Promise<ReaderResult<TextProblem | 'closed' | 'not_forward'>>;
  /** The sender sees it, without the name of the reader. `closed`: only a withdrawn case takes none. */
  reply(reader: Reader, reference: string, text: string): Promise<ReaderResult<TextProblem | 'closed'>>;
  /** The sender never sees it. Refused as a reply is. */
  note(reader: Reader, reference: string, text: string): Promise<ReaderResult<TextProblem | 'closed'>>;
  /**
   * The cases with a card in this group that may be named there now; one that may not be is not counted either. Null while
   * the members of the group cannot be read, whether it has cases or not.
   */
  boardOf(chatId: number): Promise<Board | null>;

  /** Those of these digests that are the access key of a case. */
  storedKeys(hashes: readonly string[]): Promise<string[]>;
  /** Whether this message is the card of a case. */
  isCard(chatId: number, messageId: number): Promise<boolean>;

  /** The cases that owe a card, a refresh or a notice. */
  casesToDeliver(): Promise<string[]>;
  /**
   * Makes the copies the readers of this moment need, and gives what is owed to those who may still have it. A withdrawn
   * case gets no new card; those that were sent are still brought up to date.
   */
  deliveriesOf(caseId: string): Promise<Deliveries>;
  /** Takes the first card of a copy for sending; false when it is taken, sent or gone. A card whose sending has no known end stays claimed for good. */
  claim(copyId: string): Promise<boolean>;
  /** Gives a claim back: the card was surely not sent. */
  unclaim(copyId: string): Promise<void>;
  /** The card was sent, or brought up to date, with the case as it was at `seq`. */
  delivered(copyId: string, messageId: number, seq: number): Promise<void>;
  noticeDelivered(noticeId: string): Promise<void>;

  /** The cards of open cases that no reader has touched for REMIND_AFTER_DAYS, without those whose readers were told of this quiet stretch. */
  waitingCards(): Promise<string[]>;
  /** Takes the reminder of a card for sending; null when it is owed none any more or its place may not have the case now. */
  takeReminder(copyId: string): Promise<Reminder | null>;
  /** Gives it back: it was surely not sent. */
  returnReminder(copyId: string): Promise<void>;

  pushes(): Promise<Push[]>;
  pushed(eventIds: readonly string[]): Promise<void>;

  /** Deletes the cases closed 12 months ago or longer, with everything that belongs to them. Returns how many. */
  purge(): Promise<number>;
}
