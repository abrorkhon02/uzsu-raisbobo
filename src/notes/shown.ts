import type { NoteVerb, ShownNoteChange } from './types';

/** The most forgotten notes an answer lists one by one. */
export const FORGOTTEN_LISTED_MAX = 3;

/** One line under an answer: a change of one note, or everything the answer forgot when that is too much to list. */
export type ShownNoteLine = { change: string; verb: NoteVerb; text: string; undoable: boolean } | { verb: 'forgot'; count: number; changes: string[] };

/** What an answer did to the notes, line by line, in the order it was done. */
export function noteLines(changes: readonly ShownNoteChange[]): ShownNoteLine[] {
  const forgotten = changes.filter(({ verb }) => verb === 'forgot').map(({ id }) => id);
  const together = forgotten.length > FORGOTTEN_LISTED_MAX;
  return changes.flatMap(({ id, verb, text, undoable }): ShownNoteLine[] => {
    if (!together || verb !== 'forgot') return [{ change: id, verb, text, undoable }];
    return id === forgotten[0] ? [{ verb, count: forgotten.length, changes: forgotten }] : [];
  });
}
