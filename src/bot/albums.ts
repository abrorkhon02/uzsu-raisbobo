import type { Message } from 'grammy/types';
import type { BotContext } from './context';

/** How long an album must be quiet, with no new part, before it is answered. */
export const ALBUM_QUIET_MS = 1500;
/** Most files of one album handed to the model; the rest are dropped. */
export const ALBUM_MAX_FILES = 5;

/** One message of an album, or the text that joins it, with its words once the bot's own mention is cut (null when not addressed to the bot). */
export interface AlbumPart {
  ctx: BotContext;
  message: Message;
  addressed: string | null;
}

/** What an album came to when it went quiet: its files in arrival order, and the texts that joined it. */
export interface Album {
  parts: AlbumPart[];
  texts: AlbumPart[];
}

interface Pending extends Album {
  groupId: string;
  timer: ReturnType<typeof setTimeout>;
  settle: () => void;
}

export interface AlbumCollectorOptions {
  /** Starts work that outlives the update; the collector keeps one task open per pending album, so the app's idle waits for it. */
  background: (work: () => Promise<void>) => void;
  /** Runs the request of a finished album; its failure is the caller's to log. */
  flush: (album: Album) => Promise<void>;
  quietMs?: number;
  setTimer?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * Gathers the messages of one album, which Telegram delivers one by one, into
 * one request per sender and conversation. The update loop is never held: a
 * part is stored and the update returns; a timer runs the request once the
 * album has been quiet.
 */
export class AlbumCollector {
  private readonly pending = new Map<string, Pending>();
  private readonly quietMs: number;
  private readonly setTimer: NonNullable<AlbumCollectorOptions['setTimer']>;
  private readonly clearTimer: NonNullable<AlbumCollectorOptions['clearTimer']>;

  constructor(private readonly options: AlbumCollectorOptions) {
    this.quietMs = options.quietMs ?? ALBUM_QUIET_MS;
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  }

  /** Adds a file message of album `groupId`; an album of the same sender still pending under another id is run first. */
  addPart(key: string, groupId: string, part: AlbumPart): void {
    const current = this.pending.get(key);
    if (current !== undefined && current.groupId !== groupId) this.run(key, current);
    const album = this.pending.get(key) ?? this.open(key, groupId);
    album.parts.push(part);
    this.clearTimer(album.timer);
    album.timer = this.setTimer(() => this.run(key, album), this.quietMs);
  }

  /** Joins a text of the same sender to the album pending for `key`; false when none is pending. */
  addText(key: string, part: AlbumPart): boolean {
    const album = this.pending.get(key);
    if (album === undefined) return false;
    album.texts.push(part);
    return true;
  }

  private open(key: string, groupId: string): Pending {
    let settle!: () => void;
    const open = new Promise<void>((resolve) => (settle = resolve));
    this.options.background(() => open);
    const album: Pending = { groupId, parts: [], texts: [], timer: undefined as unknown as ReturnType<typeof setTimeout>, settle };
    this.pending.set(key, album);
    return album;
  }

  private run(key: string, album: Pending): void {
    this.clearTimer(album.timer);
    if (this.pending.get(key) === album) this.pending.delete(key);
    void this.options.flush(album).then(album.settle, album.settle);
  }
}
