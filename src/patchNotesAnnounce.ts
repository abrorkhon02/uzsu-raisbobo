import { logError, type Logger } from './logger';
import { PATCH_NOTES, type PatchNote } from './patchNotes';
import { patchNoteMessage } from './copy';
import { PATCH_NOTE_PREFIX, type Store } from './store/types';

type JobStore = Pick<Store, 'claimJobRun' | 'retryJobRun' | 'finishJobRun' | 'finishJobRuns' | 'failJobRun' | 'jobRunStatus'>;

export interface AnnounceOptions {
  store: JobStore;
  logger: Logger;
  clock: () => Date;
  /** The owner's private chat; null when no owner is configured, which announces nothing. */
  recipient: number | null;
  /** Sends one Telegram HTML message to the owner; rejects when Telegram did not take it. */
  send: (html: string) => Promise<void>;
  notes?: readonly PatchNote[];
}

/** The claim key of one note. */
export const patchNoteKey = (id: string): string => `${PATCH_NOTE_PREFIX}${id}`;

/**
 * Announces each note not yet announced, oldest first, one message each. The
 * job-run row of `patch-note:<id>` is the once-only guarantee: a send that
 * Telegram definitely refused moves it to `failed`, which the next start
 * retries. A row left `running` (a stop or a store error after the send)
 * counts as announced and is never sent again, and never holds back a later
 * note. A later note is not sent before an earlier failed one. On the very
 * first run (no note has a row) the older notes are marked announced in one
 * atomic store call and only the newest is sent. A failure is logged and
 * never thrown.
 */
export async function announcePatchNotes(options: AnnounceOptions): Promise<void> {
  const { store, logger, recipient } = options;
  const notes = (options.notes ?? PATCH_NOTES).filter((note) => note.backfilled !== true);
  if (recipient === null || notes.length === 0) return;
  try {
    const statuses = await Promise.all(notes.map((note) => store.jobRunStatus(patchNoteKey(note.id))));
    if (statuses.every((status) => status === null)) {
      await store.finishJobRuns(notes.slice(0, -1).map((note) => patchNoteKey(note.id)), options.clock());
    }
    for (const note of notes) {
      const key = patchNoteKey(note.id);
      const at = options.clock();
      if (!(await store.claimJobRun(key, at)) && !(await store.retryJobRun(key, at))) continue;
      try {
        await options.send(patchNoteMessage(note));
      } catch (error) {
        await store.failJobRun(key).catch((failError: unknown) => logError(logger, failError, 'patch_note_failed'));
        logError(logger, error, 'patch_note_failed');
        return;
      }
      await store.finishJobRun(key, at);
      logger.info({ event: 'patch_note_sent', id: note.id }, 'patch note sent');
    }
  } catch (error) {
    logError(logger, error, 'patch_note_failed');
  }
}
