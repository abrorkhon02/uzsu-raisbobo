// What a file sent by a person turns into, and the limits that keep one file from hurting the server.

/** Why a file was not read. The caller chooses the words. */
export type FileRefusal =
  /** Not a kind that is read, whatever its name says. */
  | 'type'
  /** Old DOC, XLS or PPT, or locked with a password: both look the same from outside. */
  | 'old_office'
  /** Pages, Numbers or Keynote. */
  | 'apple'
  | 'macros'
  /** A key or environment file, or text with a private key in it. */
  | 'secret'
  | 'broken'
  /** Unpacks to more than the limits allow. */
  | 'too_big'
  | 'timeout'
  /** Readable, but without any text. */
  | 'empty'
  /** Too many files are waiting already. */
  | 'busy';

export type FileText = { ok: true; format: string; text: string; truncated: boolean } | { ok: false; reason: FileRefusal };

export interface FileInput {
  bytes: Uint8Array;
  /** The name the sender gave; only its ending and a few known names are looked at. */
  name: string;
}

/** Most characters taken out of one file. */
export const MAX_TEXT_CHARS = 100_000;
/** Most bytes one file may have after unpacking, counted while they come out. */
export const MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
/** Most entries of one ZIP package. */
export const MAX_ENTRIES = 2_000;

/** Ends the reading of a file with the reason the caller gets. */
export class Refusal extends Error {
  constructor(readonly reason: FileRefusal) {
    super(reason);
    this.name = 'Refusal';
  }
}
