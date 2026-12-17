import { logError, type Logger } from './logger';
import { PATCH_NOTES, type PatchNote } from './patchNotes';
import { patchNoteMessage } from './copy';
import type { Store } from './store/types';

type JobStore = Pick<Store, 'claimJobRun' | 'retryJobRun' | 'finishJobRun' | 'failJobRun' | 'jobRunStatus'>;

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
export const patchNoteKey = (id: string): string => `patch-note:${id}`;

/**
 * The owner of the alerts: ALERT_TELEGRAM_ID when set, else the owner of
 * config/access.json, as the stop alert resolves it.
 */
export function alertRecipient(env: Record<string, string | undefined>, owner: number | undefined): number | null {
  const configured = env.ALERT_TELEGRAM_ID?.trim();
  if (configured !== undefined && configured !== '') {
    const id = Number(configured);
    return Number.isSafeInteger(id) ? id : null;
  }
  return owner ?? null;
}

/**
 * Announces each note not yet announced, oldest first, one message each. The
 * job-run row of `patch-note:<id>` is the once-only guarantee: a failed send
 * moves it to `failed`, which the next start retries, and a later note is not
 * sent before an earlier one. On the very first run (no note has a row) only
 * the newest is sent; the older ones are marked announced. A failure is
 * logged and never thrown.
 */
export async function announcePatchNotes(options: AnnounceOptions): Promise<void> {
  const { store, logger, recipient } = options;
  const notes = options.notes ?? PATCH_NOTES;
  if (recipient === null || notes.length === 0) return;
  try {
    const statuses = await Promise.all(notes.map((note) => store.jobRunStatus(patchNoteKey(note.id))));
    const first = statuses.every((status) => status === null);
    for (const [index, note] of notes.entries()) {
      const key = patchNoteKey(note.id);
      const at = options.clock();
      if (!(await store.claimJobRun(key, at)) && !(await store.retryJobRun(key, at))) continue;
      if (first && index < notes.length - 1) {
        await store.finishJobRun(key, at);
        continue;
      }
      try {
        await options.send(patchNoteMessage(note));
      } catch (error) {
        await store.failJobRun(key);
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
