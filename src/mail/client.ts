import { ImapFlow, type FetchMessageObject, type MailboxObject } from 'imapflow';
import { singleLine, truncate } from '../text';
import { mailToText } from './mime';
import {
  MAILBOX_INBOX,
  MAX_SEARCH_SNIPPET_CHARS,
  type MailBodies,
  type MailBody,
  type MailClient,
  type MailEnvelope,
  type MailListResult,
  type MailSearchHit,
  type MailSince,
  type MailText,
  type MailUnread,
} from './types';

// The IMAP client behind the mail tools, the watch and the brief. Every
// batch opens INBOX read-only, reads, and logs out. Purely read operations:
// this module has no call that stores a flag, moves, copies, or removes a
// message, and no call that writes a mailbox.

/** Every operation, from connect to the last fetch, is given this long. */
export const MAIL_OPERATION_TIMEOUT_MS = 20_000;
/** Bodies are fetched this many uids at a time, each chunk on its own connection with its own deadline. */
export const MAIL_BODY_CHUNK_SIZE = 20;
/** Reads of one message, after its chunk failed, before it counts as failed. */
export const MAIL_BODY_SINGLE_ATTEMPTS = 2;
/** No body read starts once this many reads have failed in one batch. */
export const MAIL_BODY_MAX_FAILED_READS = 6;
/** No body read starts once a batch has run this long. */
export const MAIL_BODY_BUDGET_MS = 120_000;
/** Most bytes of a message that are parsed; a huge attachment is cut, never read whole. */
const MAX_SOURCE_BYTES = 256 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SEEN_FLAG = '\\Seen';

/** An IMAP failure, named by the mailbox label and the error class only. */
export class MailError extends Error {
  override readonly name = 'MailError';

  constructor(
    readonly label: string,
    readonly errorClass: string,
  ) {
    super(`${label}: ${errorClass}`);
  }
}

export interface ImapMailClientOptions {
  label: string;
  host: string;
  port: number;
  user: string;
  pass: string;
}

/** Rejects with a TimeoutError when the work has not settled in time. */
function within<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('mail operation timed out');
      error.name = 'TimeoutError';
      reject(error);
    }, MAIL_OPERATION_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function toDate(value: Date | string | undefined): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed) : new Date(0);
}

function envelopeOf(message: FetchMessageObject): MailEnvelope {
  const envelope = message.envelope;
  const from = envelope?.from?.[0];
  const arrivedAt = toDate(message.internalDate);
  return {
    uid: message.uid,
    fromName: from?.name === undefined || from.name.length === 0 ? null : singleLine(from.name),
    fromAddress: from?.address === undefined || from.address.length === 0 ? null : from.address,
    subject: singleLine(envelope?.subject ?? ''),
    date: toDate(envelope?.date ?? message.internalDate),
    arrivedAt: arrivedAt.getTime() === 0 ? toDate(envelope?.date) : arrivedAt,
    seen: message.flags?.has(SEEN_FLAG) ?? false,
    messageId: envelope?.messageId ?? null,
  };
}

/** The IMAP client of one mailbox. The password is passed in and never stored elsewhere. */
export class ImapMailClient implements MailClient {
  constructor(private readonly options: ImapMailClientOptions) {}

  async verify(): Promise<void> {
    const guard = this.guard();
    const client = this.connect(guard.onError);
    try {
      await Promise.race([within(client.connect()), guard.failure]);
    } catch (error) {
      throw this.wrap(guard.error() ?? error);
    } finally {
      await this.close(client);
    }
  }

  listSince(since: MailSince, limit: number): Promise<MailListResult> {
    return this.read(async (client, box) => {
      const uidValidity = box.uidValidity;
      const highest = box.uidNext - 1;
      if (cursorApplies(since, uidValidity)) {
        const from = Number(since.lastUid + 1n);
        if (from < 1 || from > highest) {
          return { uidValidity, lastUid: cursorCeiling(since, highest), messages: [] };
        }
        const collected = await this.envelopes(client, `${from}:${highest}`, limit);
        const lastUid = collected.capped ? BigInt(collected.messages[collected.messages.length - 1]?.uid ?? from) : cursorCeiling(since, highest);
        return { uidValidity, lastUid, messages: collected.messages };
      }
      const date = since.kind === 'date' ? since.date : new Date(Date.now() - DAY_MS);
      const found = await within(client.search({ since: date }, { uid: true }));
      const all = (Array.isArray(found) ? found : []).sort((a, b) => a - b);
      const capped = all.length > limit;
      const uids = capped ? all.slice(0, limit) : all;
      // IMAP SINCE is a calendar date, so the server also returns mail from
      // earlier that day. Keep only what really arrived inside the window.
      const messages =
        uids.length === 0
          ? []
          : (await this.envelopes(client, uids, limit)).messages.filter((message) => message.arrivedAt >= date);
      // A date read (a first run, or a cursor whose UIDVALIDITY no longer
      // matches) starts over from this mailbox's own highest uid: the old
      // cursor value means nothing here.
      const lastUid = capped ? BigInt(uids[uids.length - 1] ?? 0) : BigInt(Math.max(0, highest));
      return { uidValidity, lastUid, messages };
    });
  }

  search(query: string, sinceDays: number, limit: number): Promise<MailSearchHit[]> {
    return this.read(async (client) => {
      const since = new Date(Date.now() - Math.max(1, sinceDays) * DAY_MS);
      const found = await within(
        client.search({ since, or: [{ subject: query }, { from: query }, { body: query }] }, { uid: true }),
      );
      const uids = (Array.isArray(found) ? found : []).sort((a, b) => b - a).slice(0, limit);
      if (uids.length === 0) return [];
      return within(
        (async (): Promise<MailSearchHit[]> => {
          const hits: MailSearchHit[] = [];
          for await (const message of client.fetch(
            uids,
            { uid: true, envelope: true, flags: true, internalDate: true, source: { maxLength: MAX_SOURCE_BYTES } },
            { uid: true },
          )) {
            const envelope = envelopeOf(message);
            const text = message.source ? await textOf(message.source) : '';
            hits.push({
              uid: envelope.uid,
              fromName: envelope.fromName,
              fromAddress: envelope.fromAddress,
              subject: envelope.subject,
              date: envelope.date,
              snippet: truncate(singleLine(text), MAX_SEARCH_SNIPPET_CHARS),
            });
          }
          return hits.sort((a, b) => b.uid - a.uid);
        })(),
      );
    });
  }

  unreadSummary(sinceDays: number, waitingHours: number): Promise<MailUnread> {
    return this.read(async (client) => {
      const since = new Date(Date.now() - Math.max(1, sinceDays) * DAY_MS);
      const before = new Date(Date.now() - Math.max(1, waitingHours) * HOUR_MS);
      const unread = await within(client.search({ seen: false, since }, { uid: true }));
      const waiting = await within(client.search({ seen: false, since, before }, { uid: true }));
      return {
        unread: Array.isArray(unread) ? unread.length : 0,
        waiting: Array.isArray(waiting) ? waiting.length : 0,
      };
    });
  }

  fetchText(uid: number): Promise<MailText | null> {
    return this.read(async (client) => {
      const message = await within(
        client.fetchOne(String(uid), { uid: true, envelope: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true }),
      );
      if (!message || !message.source) return null;
      return mailToText(message.source);
    });
  }

  /**
   * Reads the bodies of `uids` in a fixed order, so the failed-read budget is
   * spent where it yields evidence:
   *  1. the newest uid alone, once (the probe): a readable probe is a text
   *     after every earlier uid, so every earlier failure counts however many
   *     uids fail in a row. A failed probe is not recorded and is not charged
   *     to the budget; that uid is read again in its normal place.
   *  2. uids with no stored failure, in uid order, in chunks, each failed
   *     chunk read message by message.
   *  3. uids with a stored failure count (`failedUids`), one read each. They
   *     go after stage 2, so mail not known to fail is not starved, except
   *     when the lowest unread uid is itself known to fail: the cursor can
   *     only pass that one, so its stage goes first and the head of the
   *     batch is counted in every run.
   * The result is keyed by uid and is not a prefix of the request order.
   */
  async fetchTexts(
    uids: readonly number[],
    uidValidity: bigint,
    failedUids: Readonly<Record<string, number>> = {},
  ): Promise<MailBodies> {
    const wanted = [...new Set(uids)].sort((a, b) => a - b);
    const bodies = new Map<number, MailBody>();
    const startedAt = Date.now();
    let failures = 0;
    const exhausted = (): boolean =>
      failures >= MAIL_BODY_MAX_FAILED_READS || Date.now() - startedAt >= MAIL_BODY_BUDGET_MS;

    if (wanted.length > 1) {
      const newest = wanted[wanted.length - 1]!;
      const probe = await this.readBodies([newest], uidValidity);
      if (probe === 'reset') return 'reset';
      if (probe === 'unopened') return bodies;
      if (probe !== 'failed') bodies.set(newest, probe.get(newest) ?? 'unreadable');
    }
    const pending = wanted.filter((uid) => !bodies.has(uid));
    const known = (uid: number): boolean => (failedUids[String(uid)] ?? 0) > 0;
    const fresh = pending.filter((uid) => !known(uid));
    const repeat = pending.filter(known);

    // One message on its own connection: its text, 'unreadable', or 'failed'
    // after `attempts` failed reads. 'stop' ends the batch with what it has.
    const single = async (uid: number, attempts: number): Promise<MailBody | 'reset' | 'stop'> => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (exhausted()) return 'stop';
        const one = await this.readBodies([uid], uidValidity);
        if (one === 'reset') return 'reset';
        if (one === 'unopened') return 'stop';
        if (one !== 'failed') return one.get(uid) ?? 'unreadable';
        failures += 1;
      }
      return 'failed';
    };

    const readFresh = async (): Promise<'reset' | 'stop' | null> => {
      for (let start = 0; start < fresh.length; start += MAIL_BODY_CHUNK_SIZE) {
        const chunk = fresh.slice(start, start + MAIL_BODY_CHUNK_SIZE);
        if (exhausted()) return 'stop';
        const whole = await this.readBodies(chunk, uidValidity);
        if (whole === 'reset') return 'reset';
        if (whole === 'unopened') return 'stop';
        if (whole !== 'failed') {
          for (const uid of chunk) bodies.set(uid, whole.get(uid) ?? 'unreadable');
          continue;
        }
        failures += 1;
        // The chunk failed: its messages are read one by one, each on its own
        // connection, so one message that cannot be read costs only itself.
        for (const uid of chunk) {
          const body = await single(uid, MAIL_BODY_SINGLE_ATTEMPTS);
          if (body === 'reset' || body === 'stop') return body;
          bodies.set(uid, body);
        }
      }
      return null;
    };
    const readRepeat = async (): Promise<'reset' | 'stop' | null> => {
      for (const uid of repeat) {
        const body = await single(uid, 1);
        if (body === 'reset' || body === 'stop') return body;
        bodies.set(uid, body);
      }
      return null;
    };

    // The lowest unread uid decides which group goes first: the cursor can
    // only pass it once its own read has failed enough times, so it is read
    // before anything that is further along.
    const headKnown = pending.length > 0 && known(pending[0]!);
    for (const stage of headKnown ? [readRepeat, readFresh] : [readFresh, readRepeat]) {
      const ended = await stage();
      if (ended === 'reset') return 'reset';
      if (ended === 'stop') return bodies;
    }
    return bodies;
  }

  /**
   * One read of the given uids: one connection, one FETCH, one deadline. Every
   * requested uid maps to its text, or to 'unreadable' when it could not be
   * parsed or the server returned nothing for it. 'failed' means the mailbox
   * was open and the read still failed; 'unopened' means it never opened;
   * 'reset' means the mailbox reports another UIDVALIDITY than the listing.
   */
  private async readBodies(
    uids: readonly number[],
    uidValidity: bigint,
  ): Promise<Map<number, MailText | 'unreadable'> | 'failed' | 'unopened' | 'reset'> {
    let opened = false;
    try {
      return await this.read(async (client, box) => {
        opened = true;
        if (box.uidValidity !== uidValidity) return 'reset' as const;
        const found = new Map<number, MailText | 'unreadable'>();
        await within(
          (async (): Promise<void> => {
            for await (const message of client.fetch(
              [...uids],
              { uid: true, envelope: true, source: { maxLength: MAX_SOURCE_BYTES } },
              { uid: true },
            )) {
              if (!message.source) continue;
              try {
                found.set(message.uid, await mailToText(message.source));
              } catch {
                found.set(message.uid, 'unreadable');
              }
            }
          })(),
        );
        for (const uid of uids) if (!found.has(uid)) found.set(uid, 'unreadable');
        return found;
      });
    } catch {
      return opened ? 'failed' : 'unopened';
    }
  }

  private connect(onError: (error: unknown) => void): ImapFlow {
    const client = new ImapFlow({
      host: this.options.host,
      port: this.options.port,
      secure: true,
      auth: { user: this.options.user, pass: this.options.pass },
      logger: false,
      connectionTimeout: MAIL_OPERATION_TIMEOUT_MS,
      greetingTimeout: MAIL_OPERATION_TIMEOUT_MS,
      socketTimeout: MAIL_OPERATION_TIMEOUT_MS,
    });
    // imapflow emits 'error' for a socket timeout or reset after connect()
    // has settled. With no listener, a Node EventEmitter throws, and the
    // process handler would exit the bot. The guard turns it into the
    // operation's own failure instead.
    client.on('error', onError);
    return client;
  }

  /**
   * A promise that rejects with the first 'error' event, so an operation
   * fails at once instead of waiting for its timeout. The rejection is
   * consumed here, so an event after the work finished is never unhandled.
   */
  private guard(): { onError: (error: unknown) => void; failure: Promise<never>; error: () => unknown } {
    let recorded: unknown = null;
    let reject: (error: unknown) => void = () => {};
    const failure = new Promise<never>((_resolve, fail) => {
      reject = fail;
    });
    failure.catch(() => undefined);
    return {
      onError: (error: unknown) => {
        recorded = error;
        reject(error);
      },
      failure,
      error: () => recorded,
    };
  }

  /** One connection, one read-only lock, every operation of the batch. */
  private async read<T>(work: (client: ImapFlow, box: MailboxObject) => Promise<T>): Promise<T> {
    const guard = this.guard();
    const client = this.connect(guard.onError);
    const state: { lock: { release: () => void } | null; failed: boolean } = { lock: null, failed: false };
    const workPromise = (async (): Promise<T> => {
      await within(client.connect());
      state.lock = await within(client.getMailboxLock(MAILBOX_INBOX, { readOnly: true }));
      const box = client.mailbox;
      if (!box) throw new Error('MailboxNotSelected');
      return await work(client, box);
    })();
    // When the guard failure wins the race, this work is abandoned but can
    // still reject later (a reset socket after the first error event). The
    // no-op catch keeps that rejection from surfacing as an unhandled one.
    workPromise.catch(() => undefined);
    try {
      return await Promise.race([workPromise, guard.failure]);
    } catch (error) {
      state.failed = true;
      throw this.wrap(guard.error() ?? error);
    } finally {
      state.lock?.release();
      // A failed read may leave a FETCH in flight: LOGOUT would wait behind
      // it, so the connection is closed at once and never reused.
      if (state.failed) this.drop(client);
      else await this.close(client);
    }
  }

  private drop(client: ImapFlow): void {
    try {
      client.close();
    } catch {
      // Already closed.
    }
  }

  private async close(client: ImapFlow): Promise<void> {
    try {
      await within(client.logout());
    } catch {
      // The connection is gone or timed out; nothing else waits on it.
    }
  }

  private wrap(error: unknown): MailError {
    if (error instanceof MailError) return error;
    const name = error instanceof Error ? error.name : typeof error;
    return new MailError(this.options.label, /^[A-Za-z0-9_.]{1,64}$/.test(name) ? name : 'Error');
  }

  /** Envelopes of a uid range or uid list, oldest first, stopping at the limit. */
  private async envelopes(
    client: ImapFlow,
    range: string | readonly number[],
    limit: number,
  ): Promise<{ messages: MailEnvelope[]; capped: boolean }> {
    return within(
      (async (): Promise<{ messages: MailEnvelope[]; capped: boolean }> => {
        const out: MailEnvelope[] = [];
        let capped = false;
        for await (const message of client.fetch(
          typeof range === 'string' ? range : [...range],
          { uid: true, envelope: true, flags: true, internalDate: true },
          { uid: true },
        )) {
          out.push(envelopeOf(message));
          if (out.length >= limit) {
            capped = true;
            break;
          }
        }
        out.sort((a, b) => a.uid - b.uid);
        return { messages: out, capped };
      })(),
    );
  }
}

/**
 * True when a stored cursor still applies: the mailbox kept its UIDVALIDITY,
 * so the uids kept their meaning. A changed UIDVALIDITY resets the read to
 * the last 24 hours.
 */
export function cursorApplies(
  since: MailSince,
  uidValidity: bigint,
): since is Extract<MailSince, { kind: 'cursor' }> {
  return since.kind === 'cursor' && since.uidValidity === uidValidity;
}

/** The highest uid accounted for when nothing was capped. */
function cursorCeiling(since: MailSince, highest: number): bigint {
  const ceiling = BigInt(Math.max(0, highest));
  if (since.kind === 'date') return ceiling;
  return since.lastUid > ceiling ? since.lastUid : ceiling;
}

async function textOf(source: Buffer): Promise<string> {
  try {
    return (await mailToText(source)).text;
  } catch {
    return '';
  }
}
