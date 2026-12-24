import type { NoteStore } from '../../src/notes/types';

const inDatabaseOnly = (): Promise<never> => Promise.reject(new Error('notes are tested against the database only'));

/** No notes: what is kept, hidden and undone is tested in tests/db, never against a copy of it. */
export const noNotes: NoteStore = {
  list: () => Promise.resolve({ enabled: true, notes: [] }),
  changesOf: () => Promise.resolve(new Map()),
  besideChange: () => Promise.resolve([]),
  placeChanges: () => Promise.resolve(),
  sweep: () => Promise.resolve(0),
  remember: inDatabaseOnly,
  forget: inDatabaseOnly,
  edit: inDatabaseOnly,
  undo: inDatabaseOnly,
  revert: inDatabaseOnly,
  undoForgotten: inDatabaseOnly,
  restore: inDatabaseOnly,
  clear: inDatabaseOnly,
  setEnabled: inDatabaseOnly,
};
