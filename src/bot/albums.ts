import type { Message } from 'grammy/types';
import type { BotContext } from './context';

/** How long an album must be quiet, with no new part, before it is answered. */
export const ALBUM_QUIET_MS = 1500;
/** Most files of one album handed to the model; the rest are dropped. */
export const ALBUM_MAX_FILES = 5;
/** How long after its answer started a part of an album is still taken for a late part of it. */
export const ALBUM_LATE_MS = 10_000;

/** One message of an album, or the text that joins it. */
export interface AlbumPart {
  ctx: BotContext;
  message: Message;
  /** Its words once the bot's own mention is cut, or null when it is not addressed to the bot. */
  addressed: string | null;
  /** Its caption or text once the bot's own mention is cut, addressed or not. */
  words: string;
}

/** What an album came to when it went quiet: its files in arrival order, and the texts that joined it. */
export interface Album {
  parts: AlbumPart[];
  texts: AlbumPart[];
}

interface Pending extends Album {
  groupId: string;
  timer?: ReturnType<typeof setTimeout>;
  settle: () => void;
  fail: (error: unknown) => void;
}

export interface AlbumCollectorOptions {
  /** Starts work that outlives the update; the collector keeps one task open per pending album, and it rejects when the album's request fails. */
  background: (work: () => Promise<void>) => void;
  /** Runs the request of a finished album; true when it started a turn, false when the album was not addressed to the bot. */
  flush: (album: Album) => Promise<boolean>;
  /** The time now, in milliseconds. */
  now: () => number;
}

/**
 * Gathers the messages of one album, which Telegram delivers one by one, into
 * one request per sender and conversation. The update loop is never held: a
 * part is stored and the update returns; a timer runs the request once the
 * album has been quiet.
 */
export class AlbumCollector {
  private readonly pending = new Map<string, Pending>();
  /** The album each conversation last had answered, and until when its late parts are ignored. */
  private readonly flushed = new Map<string, { groupId: string; until: number }>();

  constructor(private readonly options: AlbumCollectorOptions) {}

  /** Adds a file message of album `groupId`; an album of the same sender still pending under another id is run first. A late part of an album answered a moment ago is dropped. */
  addPart(key: string, groupId: string, part: AlbumPart): void {
    const late = this.flushed.get(key);
    if (late !== undefined && late.groupId === groupId && this.options.now() <= late.until) return;
    const current = this.pending.get(key);
    if (current !== undefined && current.groupId !== groupId) this.run(key, current);
    const album = this.pending.get(key) ?? this.open(key, groupId);
    album.parts.push(part);
    clearTimeout(album.timer);
    album.timer = setTimeout(() => this.run(key, album), ALBUM_QUIET_MS);
  }

  /** Joins a text of the same sender to the album pending for `key`; false when none is pending. */
  addText(key: string, part: AlbumPart): boolean {
    const album = this.pending.get(key);
    if (album === undefined) return false;
    album.texts.push(part);
    return true;
  }

  /** Runs every pending album at once, as at shutdown, when no timer may be waited for. */
  flushAll(): void {
    for (const [key, album] of [...this.pending]) this.run(key, album);
  }

  private open(key: string, groupId: string): Pending {
    let settle!: () => void;
    let fail!: (error: unknown) => void;
    const open = new Promise<void>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    this.options.background(() => open);
    const album: Pending = { groupId, parts: [], texts: [], settle, fail };
    this.pending.set(key, album);
    return album;
  }

  private run(key: string, album: Pending): void {
    clearTimeout(album.timer);
    if (this.pending.get(key) === album) this.pending.delete(key);
    const now = this.options.now();
    for (const [other, entry] of this.flushed) if (entry.until < now) this.flushed.delete(other);
    // Late parts are dropped from the moment the flush starts, whatever its outcome; the record stays only when it started a turn that did not fail.
    const record = { groupId: album.groupId, until: now + ALBUM_LATE_MS };
    this.flushed.set(key, record);
    // An async wrapper turns a synchronous throw into the same rejection as a failed request.
    void (async () => this.options.flush(album))().then(
      (started) => {
        if (!started && this.flushed.get(key) === record) this.flushed.delete(key);
        album.settle();
      },
      (error: unknown) => {
        if (this.flushed.get(key) === record) this.flushed.delete(key);
        album.fail(error);
      },
    );
  }
}
