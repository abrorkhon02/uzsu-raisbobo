import { randomBytes, randomUUID } from 'node:crypto';
import { berlinDate, berlinDayStart, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import { containsEmail } from '../notion/write';
import type { CalendarMeeting, Store } from '../store/types';
import { MAX_MEETING_DAYS } from '../tools/definitions';
import type { GoogleApi, GoogleClient } from './google';

// Meetings in the Rais Google Calendar. This module owns every Google call of the meeting tools and the pure rules
// around them (who may change a meeting, how emails are checked). It never logs an email, a Meet link, a meeting
// code or a token: logs carry event names, counts and HTTP statuses only.

const DAY_MS = 24 * 60 * 60 * 1000;
const MEETING_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** A Meet room address: the scheme is optional, a query or fragment is allowed, any further path is not. */
const MEET_ADDRESS = String.raw`(?:https?:\/\/)?meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?![\w-]|\/[\w-])`;
const WHOLE_MEET_LINK = new RegExp(`^${MEET_ADDRESS}\\/?(?:[?#]\\S*)?$`, 'i');
// Not preceded by what would make it part of another host or path.
const WRITTEN_MEET_LINK = new RegExp(String.raw`(?<![\w.\/@-])` + MEET_ADDRESS, 'gi');
const PENDING_READS = 5;
const PENDING_WAIT_MS = 1000;
/** A pending row older than this is an insert whose outcome nobody recorded: the sweep removes its event. */
const STRANDED_AFTER_MS = 5 * 60 * 1000;
/** How long after its reservation an insert may still land at Google: until then a missing event is not proof of cleanup. */
const LATE_INSERT_MS = 30 * 60 * 1000;
const BASE32HEX = '0123456789abcdefghijklmnopqrstuv';

/** What a card that must not show an address calls a guest neither the register nor a details form knows. */
export const OUTSIDE_GUEST = 'a guest outside the register';

/**
 * Why a Google step did not complete: no connected account, the event is gone, the event changed since it was read
 * (a refused If-Match), Google's answer about the event could not be read (no JSON object, no etag), or Google refused
 * or failed.
 */
export type MeetingErrorCode = 'not_connected' | 'gone' | 'changed' | 'unreadable' | 'google';

export class MeetingError extends Error {
  override readonly name = 'MeetingError';
  constructor(
    readonly code: MeetingErrorCode,
    /** HTTP status of Google's refusal, when there was one. */
    readonly status?: number,
  ) {
    super(`meeting ${code}`);
  }
}

const meetUrl = (code: string): string => `https://meet.google.com/${code.toLowerCase()}`;

/** `raw` as the one stored form of a Meet link, or null when it is not a Google Meet link. */
export function normalMeetLink(raw: string): string | null {
  const code = WHOLE_MEET_LINK.exec(raw.trim())?.[1];
  return code === undefined ? null : meetUrl(code);
}

/** Every Google Meet link written in a text, in the stored form. */
export function writtenMeetLinks(text: string): string[] {
  return [...text.matchAll(WRITTEN_MEET_LINK)].map((match) => meetUrl(match[1]!));
}

/** One attendee as Google returns it; everything but the email is kept so a change leaves answers intact. */
export interface Attendee {
  email: string;
  [key: string]: unknown;
}

export interface NewEvent {
  /** The event id Rais chose and stored on the pending row before the insert. */
  eventId: string;
  title: string;
  description: string | null;
  startAt: Date;
  endAt: Date;
  invitees: readonly string[];
  /** A Meet room that already exists: the event carries it and no conference is created. */
  meetLink?: string;
}

export interface CreatedEvent {
  eventId: string;
  meetLink: string;
  /** False when switching the call to open access failed: people may have to knock. True for a room Rais does not own. */
  open: boolean;
}

/** An event as read before a change: its attendees without Rais itself, and the etag a change must match. */
export interface EventSnapshot {
  attendees: Attendee[];
  /** False when Google shortened the list or holds an entry without an address: the list must not be rewritten whole. */
  complete: boolean;
  etag: string;
}

export interface EventChange {
  title?: string;
  startAt?: Date;
  endAt?: Date;
  attendees?: readonly Attendee[];
}

export interface MeetingsOptions {
  google: Pick<GoogleClient, 'accountFetch'>;
  store: Store;
  clock: Clock;
  logger: Logger;
  /** CALENDAR_ACCOUNT_EMAIL: a stored grant of any other account counts as not connected. */
  accountEmail: string;
  sleep?: (ms: number) => Promise<void>;
  newId?: () => string;
}

/** The result of the email check: the cleaned list, or the first problem in plain words. */
export type EmailCheck = { ok: true; emails: string[] } | { ok: false; problem: string };

const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+$/;

/**
 * Checks invitee emails: one `@`, a dotted domain without empty parts, at most 254 characters. Duplicates are dropped
 * case-insensitively; the first spelling stays. The problem text never repeats an address.
 */
export function checkEmails(raw: readonly string[]): EmailCheck {
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const [index, entry] of raw.entries()) {
    const email = entry.trim();
    const domain = email.split('@')[1] ?? '';
    const valid = email.length <= 254 && EMAIL.test(email) && email.split('@').length === 2 && domain.includes('.') && domain.split('.').every((part) => part !== '');
    if (!valid) return { ok: false, problem: `Invitee ${index + 1} is not a valid email address.` };
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    emails.push(email);
  }
  return { ok: true, emails };
}

// Any scheme, a www. host, a dotted host followed by a path, or a dotted host on a common top-level domain.
const LINK_PATTERNS: readonly RegExp[] = [
  /[a-z][a-z0-9+.-]*:\/\//i,
  /(?:^|[^a-z0-9-])www\./i,
  /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)+[a-z]{2,}\//i,
  /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)+(?:com|org|net|edu|gov|info|io|co|me|app|dev|link|ly|gl|gle|to|uz|de|uk|ru|eu|us)(?![a-z0-9-])/i,
];

/**
 * Why a meeting title cannot be stored: it holds an email address, or a link (a Meet link among them). Titles are
 * listed in other chats, so both are refused when a card is proposed and again when it is confirmed.
 */
export function titleProblem(title: string): 'email' | 'link' | null {
  if (containsEmail(title)) return 'email';
  const normal = title.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return LINK_PATTERNS.some((pattern) => pattern.test(normal)) ? 'link' : null;
}

/** Whether a start is acceptable for a new or moved meeting: after `now`, at most MAX_MEETING_DAYS ahead. */
export function startProblem(startAt: Date, now: Date): 'past' | 'far' | null {
  if (startAt.getTime() <= now.getTime()) return 'past';
  if (startAt.getTime() - now.getTime() > MAX_MEETING_DAYS * DAY_MS) return 'far';
  return null;
}

/** The only people who may change or cancel a meeting: the person who asked for it (by the stored id) and leadership. */
export function mayManage(meeting: CalendarMeeting, telegramUserId: number, exec: boolean): boolean {
  return exec || meeting.creatorTelegramId === telegramUserId;
}

/** Whether one of the attendees Google holds is invited under `email`, compared case-insensitively. */
export function invitedAs(event: Pick<EventSnapshot, 'attendees'>, email: string): boolean {
  const own = email.toLowerCase();
  return event.attendees.some((attendee) => attendee.email.toLowerCase() === own);
}

/** The meeting a person named: by full or short id, else by part of its title. */
export function findMeeting(meetings: readonly CalendarMeeting[], wanted: string): { match: CalendarMeeting } | { matches: CalendarMeeting[] } {
  const text = wanted.trim().toLowerCase();
  const exact = meetings.filter((meeting) => meeting.id.toLowerCase() === text || shortMeetingId(meeting) === text);
  if (exact.length > 0) return exact.length === 1 ? { match: exact[0]! } : { matches: exact };
  const matches = meetings.filter((meeting) => (text.length >= 4 && meeting.id.toLowerCase().startsWith(text)) || meeting.title.toLowerCase().includes(text));
  return matches.length === 1 ? { match: matches[0]! } : { matches };
}

export const shortMeetingId = (meeting: Pick<CalendarMeeting, 'id'>): string => meeting.id.slice(0, 8).toLowerCase();

/** A Google event id: 26 base32hex characters (a-v, 0-9) carrying 16 random bytes, as Calendar accepts for a client-chosen id. */
export function newEventId(bytes: Uint8Array = randomBytes(16)): string {
  let id = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      id += BASE32HEX[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) id += BASE32HEX[(buffer << (5 - bits)) & 31];
  return id;
}

/** Whether two invitee lists hold the same addresses, compared case-insensitively. */
export function sameInvitees(left: readonly string[], right: readonly string[]): boolean {
  const a = new Set(left.map((email) => email.toLowerCase()));
  const b = new Set(right.map((email) => email.toLowerCase()));
  return a.size === b.size && [...a].every((email) => b.has(email));
}

/** Guests may neither invite others nor change the event: only Rais changes it, on a confirmed card. */
const GUEST_LIMITS = { guestsCanInviteOthers: false, guestsCanModify: false } as const;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export class Meetings {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly newId: () => string;

  constructor(private readonly options: MeetingsOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.newId = options.newId ?? randomUUID;
  }

  /** Whether the Rais account is connected right now. */
  async connected(): Promise<boolean> {
    const account = await this.options.store.getCalendarAccount();
    return account !== null && account.googleEmail === this.options.accountEmail;
  }

  /**
   * The start of the Berlin day of `now`: meetings created since then count against a member's daily limit. The caller
   * passes the one instant it also stamps on the row, so the quota day and the creation time never straddle midnight.
   */
  dayStart(now: Date): Date {
    return berlinDayStart(berlinDate(now));
  }

  createdToday(telegramUserId: number, now: Date): Promise<number> {
    return this.options.store.countCalendarMeetingsCreatedSince(telegramUserId, this.dayStart(now));
  }

  newMeetingId(): string {
    return this.newId();
  }

  newEventId(): string {
    return newEventId();
  }

  /**
   * Creates the event under the id Rais chose, with a Meet link and invitations, then switches the call to open
   * access. A failure of the open-access step leaves the meeting created (`open: false`) and is logged by class and
   * status only. Any other failure is thrown as is: the caller discards the event by its id.
   *
   * With `meetLink`, the event carries that room as its location and as the first line of its description. The room is
   * not Rais's: no conference is created and who may join is left as it is.
   */
  async createEvent(event: NewEvent): Promise<CreatedEvent> {
    const own = event.meetLink === undefined;
    const description = own ? event.description : [event.meetLink, ...(event.description === null ? [] : [event.description])].join('\n');
    const created = await this.call('create_event', 'calendar', `/calendars/primary/events?${own ? 'conferenceDataVersion=1&' : ''}sendUpdates=all`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: event.eventId,
        summary: event.title,
        ...(description === null ? {} : { description }),
        ...(own ? {} : { location: event.meetLink }),
        start: { dateTime: event.startAt.toISOString() },
        end: { dateTime: event.endAt.toISOString() },
        ...(event.invitees.length === 0 ? {} : { attendees: event.invitees.map((email) => ({ email })) }),
        ...(own ? { conferenceData: { createRequest: { requestId: this.newId(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
        ...GUEST_LIMITS,
      }),
    });
    if (created.body?.id !== event.eventId) throw new MeetingError('google');
    if (event.meetLink !== undefined) return { eventId: event.eventId, meetLink: event.meetLink, open: true };
    const eventPath = `/calendars/primary/events/${encodeURIComponent(event.eventId)}`;
    let current: Record<string, unknown> | null = created.body;
    for (let read = 0; read < PENDING_READS && conferenceStatus(current) === 'pending'; read += 1) {
      await this.sleep(PENDING_WAIT_MS);
      current = (await this.call('read_event', 'calendar', `${eventPath}?conferenceDataVersion=1`)).body;
    }
    const code = record(current?.conferenceData)?.conferenceId;
    if (typeof code !== 'string' || !MEETING_CODE.test(code)) throw new MeetingError('google');
    return { eventId: event.eventId, meetLink: `https://meet.google.com/${code}`, open: await this.openAccess(code) };
  }

  /**
   * Removes a meeting that never became usable. A pending row is first claimed for cleanup (pending to discarding) by a
   * conditional update: when its activation won instead, nothing else happens and Google is not touched. A row already
   * discarding belongs to cleanup. Then the event is deleted and the row marked cancelled. An event already missing
   * counts as deleted only once LATE_INSERT_MS have passed since the reservation, because an insert still on its way
   * could land after this look. Until then, and when the delete fails, the row stays discarding for the next sweep.
   * Never throws; true when done.
   */
  async discard(meeting: Pick<CalendarMeeting, 'id' | 'eventId' | 'state' | 'createdAt'>): Promise<boolean> {
    const { store, logger, clock } = this.options;
    if (meeting.state !== 'discarding') {
      try {
        if (!(await store.claimCalendarMeetingDiscard(meeting.id))) return false;
      } catch (error) {
        logError(logger, error, 'meeting_cleanup_claim_failed');
        return false;
      }
    }
    // The age is taken before the look, so a 404 counts as final only when the look itself started past the window.
    const settled = clock().getTime() - meeting.createdAt.getTime() >= LATE_INSERT_MS;
    try {
      const removed = await this.removeUnconfirmedEvent(meeting.eventId);
      if (removed === 'missing' && !settled) return false;
    } catch (error) {
      logError(logger, error, 'meeting_cleanup_failed');
      return false;
    }
    try {
      await store.finishCalendarMeetingDiscard(meeting.id, clock());
      return true;
    } catch (error) {
      logError(logger, error, 'meeting_mark_cancelled_failed');
      return false;
    }
  }

  /**
   * Discards pending meetings older than STRANDED_AFTER_MS (inserts whose outcome was lost) and retries discarding rows
   * whose cleanup failed before. Logs counts only.
   */
  async sweep(): Promise<void> {
    const stranded = await this.options.store.listStrandedCalendarMeetings(new Date(this.options.clock().getTime() - STRANDED_AFTER_MS));
    if (stranded.length === 0) return;
    let discarded = 0;
    for (const meeting of stranded) if (await this.discard(meeting)) discarded += 1;
    this.options.logger.info({ event: 'meeting_stranded_swept', found: stranded.length, discarded }, 'stranded meetings swept');
  }

  /** Switches the Meet space of a meeting code to OPEN; false (logged by status only) when any step fails. */
  private async openAccess(code: string): Promise<boolean> {
    try {
      const space = await this.call('get_space', 'meet', `/spaces/${code}`);
      const name = space.body?.name;
      if (typeof name !== 'string' || !/^spaces\/[\w-]+$/.test(name)) throw new MeetingError('google');
      await this.call('set_open', 'meet', `/${name}?updateMask=config.accessType`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: { accessType: 'OPEN' } }),
      });
      return true;
    } catch (error) {
      if (error instanceof MeetingError && error.code === 'not_connected') throw error;
      this.options.logger.warn({ event: 'meeting_open_access_failed', ...(error instanceof MeetingError && error.status !== undefined ? { status: error.status } : {}) }, 'meeting open access failed');
      return false;
    }
  }

  /**
   * The attendees Google holds for an event, without Rais itself, and the event's etag. An answer that is not a JSON
   * object, has no etag, or has attendees that are not a list is `unreadable`: no change is ever built on a guess.
   */
  async event(eventId: string): Promise<EventSnapshot> {
    const read = await this.call('read_event', 'calendar', `/calendars/primary/events/${encodeURIComponent(eventId)}`);
    const body = read.body;
    if (body === null || typeof body.etag !== 'string' || body.etag === '') throw new MeetingError('unreadable');
    if (body.attendees !== undefined && !Array.isArray(body.attendees)) throw new MeetingError('unreadable');
    // A list Google shortened, or an entry without an address, cannot be rewritten whole without losing someone.
    let complete = body.attendeesOmitted !== true;
    const etag = body.etag;
    const list = (body.attendees as unknown[] | undefined) ?? [];
    const attendees: Attendee[] = [];
    for (const entry of list) {
      const item = record(entry);
      if (item === null || typeof item.email !== 'string' || item.email === '') {
        complete = false;
        continue;
      }
      if (item.organizer === true || item.self === true) continue;
      attendees.push({ ...item, email: item.email });
    }
    return { attendees, complete, etag };
  }

  /** Applies a change to the event version `etag` names and tells the attendees; Google refuses (`changed`) any other version. */
  async updateEvent(eventId: string, change: EventChange, etag: string): Promise<void> {
    await this.call('update_event', 'calendar', `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'if-match': etag },
      body: JSON.stringify({
        ...(change.title === undefined ? {} : { summary: change.title }),
        ...(change.startAt === undefined ? {} : { start: { dateTime: change.startAt.toISOString() } }),
        ...(change.endAt === undefined ? {} : { end: { dateTime: change.endAt.toISOString() } }),
        ...(change.attendees === undefined ? {} : { attendees: change.attendees }),
        ...GUEST_LIMITS,
      }),
    });
  }

  /** Deletes the event version `etag` names and tells the attendees; Google refuses (`changed`) any other version. */
  async deleteEvent(eventId: string, etag: string): Promise<void> {
    await this.call('delete_event', 'calendar', `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: 'DELETE', headers: { 'if-match': etag } });
  }

  /**
   * Deletes an event whose insert was never confirmed, so no version of it was ever shown to anyone and there is no
   * etag to match. An event that is already gone counts as deleted.
   */
  async removeUnconfirmedEvent(eventId: string): Promise<'deleted' | 'missing'> {
    try {
      await this.call('delete_event', 'calendar', `/calendars/primary/events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: 'DELETE' });
      return 'deleted';
    } catch (error) {
      if (error instanceof MeetingError && error.code === 'gone') return 'missing';
      throw error;
    }
  }

  /** One Google call as the Rais account. 404 and 410 are `gone`; any other refusal is `google` with its status. */
  private async call(step: string, api: GoogleApi, path: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> | null }> {
    const result = await this.options.google.accountFetch(api, path, init);
    if (result.kind === 'not_connected') throw new MeetingError('not_connected');
    const { response } = result;
    if (response.status === 404 || response.status === 410) throw new MeetingError('gone', response.status);
    if (response.status === 412) throw new MeetingError('changed', response.status);
    if (!response.ok) {
      this.options.logger.warn({ event: 'meeting_google_refused', step, status: response.status }, 'google refused a meeting call');
      throw new MeetingError('google', response.status);
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = record(await response.json());
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }
}

function conferenceStatus(event: Record<string, unknown> | null): string | null {
  const status = record(record(record(event?.conferenceData)?.createRequest)?.status)?.statusCode;
  return typeof status === 'string' ? status : null;
}

/** The attendee list after adding and removing emails, matched case-insensitively; kept attendees stay as Google returned them. */
export function applyInvitees(current: readonly Attendee[], add: readonly string[], remove: readonly string[]): Attendee[] {
  const removed = new Set(remove.map((email) => email.toLowerCase()));
  const kept = current.filter((attendee) => !removed.has(attendee.email.toLowerCase()));
  const have = new Set(kept.map((attendee) => attendee.email.toLowerCase()));
  const added = add.filter((email) => !have.has(email.toLowerCase())).map((email): Attendee => ({ email }));
  return [...kept, ...added];
}
