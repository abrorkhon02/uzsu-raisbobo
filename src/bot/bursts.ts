import type { Message } from 'grammy/types';
import { isForwarded } from './attachments';
import type { BotContext } from './context';

/** How long a burst must be quiet, with no new message, before it is answered. */
export const BURST_QUIET_MS = 1500;
/** The same for a burst that holds only forwards: the question about them is still being typed. */
export const BURST_FORWARDS_QUIET_MS = 5000;
/** The longest a burst keeps collecting, counted from its first message. */
export const BURST_MAX_MS = 10_000;
/** Most files (photos, documents, recordings) of one burst handed to the model; the rest are dropped. */
export const BURST_MAX_FILES = 5;
/** How long after its answer started a part of an album is still taken for a late part of it. */
export const ALBUM_LATE_MS = 10_000;

/** One message of a burst. */
export interface BurstPart {
  ctx: BotContext;
  message: Message;
  /** Its words once the bot's own mention is cut, or null when it is not addressed to the bot. */
  addressed: string | null;
  /** Its caption or text once the bot's own mention is cut, addressed or not. */
  words: string;
}

/** What a burst came to when it went quiet: its messages in arrival order, and whether it began while its sender's earlier turn was still running. */
export interface Burst {
  parts: BurstPart[];
  followUp: boolean;
}

interface Pending extends Burst {
  /** The media group of the album this burst holds, when it holds one. */
  groupId?: string;
  quiet?: ReturnType<typeof setTimeout>;
  cap?: ReturnType<typeof setTimeout>;
  settle: () => void;
  fail: (error: unknown) => void;
}

export interface BurstCollectorOptions {
  /** Starts work that outlives the update; the collector keeps one task open per pending burst, and it rejects when the burst's request fails. */
  background: (work: () => Promise<void>) => void;
  /** Runs the request of a finished burst; true when it started a turn, false when the burst was not addressed to the bot. */
  flush: (burst: Burst) => Promise<boolean>;
  /** The time now, in milliseconds. */
  now: () => number;
  /** Whether a turn of this sender in this conversation is running or waiting, asked when a burst opens. */
  busy: (key: string) => boolean;
}

/**
 * Gathers the messages one person sends in quick succession in one
 * conversation, which Telegram delivers one by one, into one request: a text, a
 * forward, an album, a recording. The update loop is never held: a message is
 * stored and the update returns; a timer runs the request once the burst has
 * been quiet, or when its time cap is reached.
 */
export class BurstCollector {
  private readonly pending = new Map<string, Pending>();
  /** The album each conversation last had answered, and until when its late parts are ignored. */
  private readonly flushed = new Map<string, { groupId: string; until: number }>();

  constructor(private readonly options: BurstCollectorOptions) {}

  /** Adds a message to the burst of `key`, opening one when none is pending. A part of album `groupId` answered a moment ago is dropped; an album of the same sender still pending under another id is run first. */
  add(key: string, part: BurstPart, groupId?: string): void {
    if (groupId !== undefined) {
      const late = this.flushed.get(key);
      if (late !== undefined && late.groupId === groupId && this.options.now() <= late.until) return;
      const current = this.pending.get(key);
      if (current?.groupId !== undefined && current.groupId !== groupId) this.run(key, current);
    }
    const burst = this.pending.get(key) ?? this.open(key);
    if (groupId !== undefined) burst.groupId = groupId;
    this.push(key, burst, part);
  }

  /** Joins a message of the same sender to the burst pending for `key`; nothing happens when none is pending. */
  join(key: string, part: BurstPart): void {
    const burst = this.pending.get(key);
    if (burst !== undefined) this.push(key, burst, part);
  }

  /** Whether a burst is pending for `key`. */
  has(key: string): boolean {
    return this.pending.has(key);
  }

  /** Whether the burst pending for `key` holds the message `messageId`. */
  holds(key: string, messageId: number): boolean {
    return this.pending.get(key)?.parts.some((part) => part.message.message_id === messageId) ?? false;
  }

  /** Runs every pending burst at once, as at shutdown, when no timer may be waited for. */
  flushAll(): void {
    for (const [key, burst] of [...this.pending]) this.run(key, burst);
  }

  private push(key: string, burst: Pending, part: BurstPart): void {
    burst.parts.push(part);
    clearTimeout(burst.quiet);
    const onlyForwards = burst.parts.every((each) => isForwarded(each.message));
    burst.quiet = setTimeout(() => this.run(key, burst), onlyForwards ? BURST_FORWARDS_QUIET_MS : BURST_QUIET_MS);
  }

  private open(key: string): Pending {
    let settle!: () => void;
    let fail!: (error: unknown) => void;
    const open = new Promise<void>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    this.options.background(() => open);
    const burst: Pending = { parts: [], followUp: this.options.busy(key), settle, fail };
    burst.cap = setTimeout(() => this.run(key, burst), BURST_MAX_MS);
    this.pending.set(key, burst);
    return burst;
  }

  private run(key: string, burst: Pending): void {
    clearTimeout(burst.quiet);
    clearTimeout(burst.cap);
    if (this.pending.get(key) === burst) this.pending.delete(key);
    const now = this.options.now();
    for (const [other, entry] of this.flushed) if (entry.until < now) this.flushed.delete(other);
    // Late parts are dropped from the moment the flush starts, whatever its outcome; the record stays only when it started a turn that did not fail.
    const groupId = burst.groupId;
    const record = groupId === undefined ? undefined : { groupId, until: now + ALBUM_LATE_MS };
    if (record !== undefined) this.flushed.set(key, record);
    const forget = (): void => {
      if (record !== undefined && this.flushed.get(key) === record) this.flushed.delete(key);
    };
    // An async wrapper turns a synchronous throw into the same rejection as a failed request.
    void (async () => this.options.flush(burst))().then(
      (started) => {
        if (!started) forget();
        burst.settle();
      },
      (error: unknown) => {
        forget();
        burst.fail(error);
      },
    );
  }
}
