// The values every mail path shares: limits, the read-only client interface
// and the shapes a read returns. No password and no message text live here.

/** Longest text of one message a tool result or the summary reads. */
export const MAX_MAIL_TEXT_CHARS = 8_000;
/** Longest snippet of one search hit. */
export const MAX_SEARCH_SNIPPET_CHARS = 300;
/** Longest message text the watch summariser passes to the model. */
export const MAX_SUMMARY_MESSAGE_CHARS = 1_500;
/** Longest summary the model may return. */
export const MAX_SUMMARY_CHARS = 1_200;
/** Most search hits one call returns. */
export const MAX_SEARCH_RESULTS = 10;
/** Most messages one watch run reads per mailbox. */
export const MAX_WATCH_MESSAGES = 100;
/** The one mailbox folder that is read. */
export const MAILBOX_INBOX = 'INBOX';

/** One message as the mailbox list shows it, without its body. */
export interface MailEnvelope {
  uid: number;
  fromName: string | null;
  fromAddress: string | null;
  subject: string;
  /** The Date header when there is one, otherwise the arrival time. */
  date: Date;
  /** IMAP INTERNALDATE: when the message reached the mailbox. */
  arrivedAt: Date;
  seen: boolean;
  messageId: string | null;
}

/** One search hit: the envelope and the first characters of the text. */
export interface MailSearchHit {
  uid: number;
  fromName: string | null;
  fromAddress: string | null;
  subject: string;
  date: Date;
  snippet: string;
}

/** An attachment named, never read: its file name and size only. */
export interface MailAttachment {
  filename: string;
  size: number;
}

/** One parsed message. */
export interface MailText {
  from: string;
  to: string;
  subject: string;
  date: Date | null;
  text: string;
  attachments: MailAttachment[];
}

/** Where the next read starts, as stored in MailCursor. */
export interface MailCursor {
  uidValidity: bigint;
  lastUid: bigint;
}

/** What one body read ended with. A uid absent from the result was not reached. */
export type MailBody = MailText | 'unreadable' | 'failed';

/** The stored read position of a mailbox and how many runs in a row stalled at it. */
export interface MailWatchState extends MailCursor {
  stalledRuns: number;
}

/** Where a list starts: a date (the last 24 hours on a first run) or a stored cursor. */
export type MailSince = { kind: 'date'; date: Date } | ({ kind: 'cursor' } & MailCursor);

/** What one list read returns. */
export interface MailListResult {
  uidValidity: bigint;
  /** The highest uid this run accounted for; the next run starts above it. */
  lastUid: bigint;
  messages: MailEnvelope[];
}

/** Unread counts for the morning brief, without reading any message body. */
export interface MailUnread {
  /** Unread messages in the last `sinceDays` days. */
  unread: number;
  /** Of those, unread for longer than `waitingHours` hours. */
  waiting: number;
}

/**
 * The read-only mail operations. An implementation opens INBOX with EXAMINE
 * for one batch, reads, and logs out; it never stores or changes a flag,
 * moves, copies, deletes or appends a message.
 */
export interface MailClient {
  /** Envelopes newer than the cursor, or since a date, oldest first. */
  listSince(since: MailSince, limit: number): Promise<MailListResult>;
  /** Messages whose subject, sender or body text matches, newest first. */
  search(query: string, sinceDays: number, limit: number): Promise<MailSearchHit[]>;
  /** One parsed message, or null when the mailbox has no such uid. */
  fetchText(uid: number): Promise<MailText | null>;
  /**
   * Several messages, read in chunks, each read on its own connection. Never
   * throws. A uid maps to its text, to 'unreadable' (unparsable, or the
   * mailbox no longer has it) or to 'failed' (its own reads failed on an
   * opened mailbox). A uid the read never reached is absent: the map holds a
   * prefix of the request order only.
   */
  fetchTexts(uids: readonly number[]): Promise<Map<number, MailBody>>;
  /** Unread counts by IMAP SEARCH UNSEEN; counts only, no body is fetched. */
  unreadSummary(sinceDays: number, waitingHours: number): Promise<MailUnread>;
  /** Opens and closes one connection: the smoke check's login test. */
  verify(): Promise<void>;
}
