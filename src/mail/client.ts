import { ImapFlow, type FetchMessageObject, type MailboxObject } from 'imapflow';
import { singleLine, truncate } from '../text';
import { mailToText } from './mime';
import {
  MAILBOX_INBOX,
  MAX_SEARCH_SNIPPET_CHARS,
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
/** Bodies are fetched this many uids at a time, each chunk with its own deadline. */
export const MAIL_BODY_CHUNK_SIZE = 20;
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

  fetchTexts(uids: readonly number[]): Promise<Map<number, MailText | null>> {
    const wanted = [...new Set(uids)];
    const texts = new Map<number, MailText | null>(wanted.map((uid) => [uid, null]));
    if (wanted.length === 0) return Promise.resolve(texts);
    return this.read(async (client) => {
      // Chunks share the one connection. A chunk that fails or times out
      // leaves its uids null and the remaining chunks still run, so one slow
      // message never costs the whole run.
      // A chunk publishes its bodies only when it completes. The first chunk
      // that fails or times out ends the batch: the connection may still be
      // busy with the abandoned FETCH, so the remaining uids stay null
      // (unreadable) instead of each waiting out its own deadline.
      for (let start = 0; start < wanted.length; start += MAIL_BODY_CHUNK_SIZE) {
        const chunk = wanted.slice(start, start + MAIL_BODY_CHUNK_SIZE);
        const found = new Map<number, MailText | null>();
        try {
          await within(
            (async (): Promise<void> => {
              for await (const message of client.fetch(
                chunk,
                { uid: true, envelope: true, source: { maxLength: MAX_SOURCE_BYTES } },
                { uid: true },
              )) {
                if (!message.source) continue;
                try {
                  found.set(message.uid, await mailToText(message.source));
                } catch {
                  // One unparsable message stays null, as its own read would.
                  found.set(message.uid, null);
                }
              }
            })(),
          );
        } catch {
          break;
        }
        for (const [uid, text] of found) texts.set(uid, text);
      }
      return texts;
    });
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
    const state: { lock: { release: () => void } | null } = { lock: null };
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
      throw this.wrap(guard.error() ?? error);
    } finally {
      state.lock?.release();
      await this.close(client);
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
