import type { ConversationId } from '../store/types';

/** The most notes of one person. */
export const NOTES_MAX = 50;

export type NoteVerb = 'remembered' | 'updated' | 'forgot';

export interface Note {
  id: string;
  text: string;
  version: number;
  at: Date;
  /** The chat it came from, `id: null` for the main chat; absent once that chat is gone for good. */
  source?: { conversation: ConversationId; title: string | null };
}

/** What was done to one note. */
export interface NoteChange {
  id: string;
  verb: NoteVerb;
  text: string;
}

/** A change as the line under its answer shows it. */
export interface ShownNoteChange extends NoteChange {
  undoable: boolean;
}

export type RememberResult =
  | { state: 'done'; change: NoteChange }
  /** A note says the same already. */
  | { state: 'same' }
  | { state: 'full' | 'off' }
  /** The note to replace is not there. */
  | { state: 'gone' }
  /** The chat it was said in is deleted, a thread, or not this person's. */
  | { state: 'closed' };

/** `text` is the note as the undo left it: the one no longer kept, or the one kept again. */
export type UndoResult = { state: 'undone'; verb: NoteVerb; text: string; noteId: string } | { state: 'gone' | 'full' };

/**
 * The notes Rais keeps about each person. Every call reaches the notes of the given person only, and answers for another
 * person's id as for one that does not exist. A note whose conversation is deleted is in no read until that conversation
 * is back.
 */
export interface NoteStore {
  /** Newest first. */
  list(userId: number): Promise<{ enabled: boolean; notes: Note[] }>;
  /** Adds a note, or puts the text in the place of the note `replaces`, with its new source and date. */
  remember(userId: number, note: { text: string; replaces?: string; conversationId: ConversationId; now: Date }): Promise<RememberResult>;
  /** Forgets the notes with these ids, or all that show; each can be brought back for UNDO_MS. */
  forget(userId: number, which: readonly string[] | 'all', now: Date): Promise<NoteChange[]>;
  /** Changes the text of the version the person saw. */
  edit(userId: number, id: string, version: number, text: string, now: Date): Promise<Note | 'changed' | 'gone'>;
  /** Takes back one change, only while its note is as that change left it. */
  undo(userId: number, change: string, now: Date): Promise<UndoResult>;
  /**
   * Puts the notes that these changes of one turn touched back as they were in `before`, each as read right before the turn
   * changed it, and drops the changes, so that no word of the turn is kept. A note the turn forgot stays forgotten, and one
   * the person changed on the Memory page since stays as they left it.
   */
  revert(userId: number, changes: readonly string[], before: readonly Note[]): Promise<void>;
  /** Brings back all the notes these changes forgot, or none when they do not all fit; what cannot come back any more is left out. */
  undoForgotten(userId: number, changes: readonly string[], now: Date): Promise<{ state: 'undone'; count: number } | { state: 'gone' | 'full' }>;
  /** Brings back a note forgotten less than UNDO_MS ago. */
  restore(userId: number, id: string, now: Date): Promise<UndoResult>;
  /** Removes every note and every trace of one, hidden ones included. */
  clear(userId: number): Promise<number>;
  setEnabled(userId: number, enabled: boolean): Promise<void>;
  /** Puts the changes of a turn under the message of its answer. */
  placeChanges(userId: number, changes: readonly string[], messageId: number): Promise<void>;
  /** What the answers with these message ids did, by message id, in the order it was done; nothing undone or gone. */
  changesOf(userId: number, messageIds: readonly number[], now: Date): Promise<Map<number, ShownNoteChange[]>>;
  /** The changes that stand under the same answer as this one, itself included. */
  besideChange(userId: number, change: string, now: Date): Promise<ShownNoteChange[]>;
  /** Clears the text of what was forgotten UNDO_MS ago or longer, and drops changes older than the messages they stand under. Returns how many. */
  sweep(now: Date): Promise<number>;
}
