import { InlineKeyboard } from 'grammy';
import { button } from './copy';
import { safeUrl } from './html';

/**
 * Callback data is limited to 64 bytes: a prefix and the issue id of the
 * composite Linear client (a workspace label of at most 20 characters, a
 * colon and Linear's 36-character UUID) fit with room to spare.
 */
export const DONE_PREFIX = 'd:';
export const STOP_PREFIX = 'm:';
export const GOT_IT_PREFIX = 'g:';
export const SNOOZE_PREFIX = 'z:';

/** Go through the tasks of a message, from the task at this place on. */
export const WALK_PREFIX = 'w:';
/** Back from one task to the whole list. */
export const LIST_DATA = 'l:';

export const doneData = (issueId: string): string => `${DONE_PREFIX}${issueId}`;
export const stopData = (issueId: string): string => `${STOP_PREFIX}${issueId}`;
export const gotItData = (issueId: string): string => `${GOT_IT_PREFIX}${issueId}`;
export const snoozeData = (issueId: string): string => `${SNOOZE_PREFIX}${issueId}`;

/** The four buttons under a reminder or a new-task message, in two rows, and an Open in Linear button when the task has an https link. */
export function reminderKeyboard(issueId: string, issueUrl?: string): InlineKeyboard {
  const keyboard = new InlineKeyboard()
    .text(button.done, doneData(issueId))
    .text(button.gotIt, gotItData(issueId))
    .row()
    .text(button.tomorrow, snoozeData(issueId))
    .text(button.stop, stopData(issueId));
  const url = issueUrl === undefined ? null : safeUrl(issueUrl);
  if (url !== null) keyboard.row().url(button.openInLinear, url);
  return keyboard;
}

/** The one button of the private message about one new task that is posted in its group. */
export const postKeyboard = (postUrl: string): InlineKeyboard => new InlineKeyboard().url(button.openInGroup, postUrl);

export const walkData = (from: number): string => `${WALK_PREFIX}${from}`;

/** Under a message that lists several tasks. */
export const listKeyboard = (): InlineKeyboard => new InlineKeyboard().text(button.walk, walkData(0));

/** The way on from one task of a list: Next while there are more, and Back to the list. */
export function walkKeyboard(next: number | null, task?: { issueId: string; url: string }): InlineKeyboard {
  const keyboard = task === undefined ? new InlineKeyboard() : reminderKeyboard(task.issueId, task.url).row();
  if (next !== null) keyboard.text(button.next, walkData(next));
  return keyboard.text(button.backToList, LIST_DATA);
}

/** At most this many tasks get a URL button under the /tasks answer. */
export const TASKS_KEYBOARD_LIMIT = 8;
/** Buttons per row in the /tasks keyboard. */
export const TASKS_KEYBOARD_ROW = 4;

/** One URL button per shown task, labelled with its identifier, at most eight in rows of four. Undefined when none has a safe link. */
export function tasksKeyboard(tasks: readonly { identifier: string; url: string }[]): InlineKeyboard | undefined {
  const entries: { label: string; url: string }[] = [];
  for (const task of tasks) {
    const url = safeUrl(task.url);
    if (url === null) continue;
    entries.push({ label: `Open ${task.identifier}`, url });
    if (entries.length === TASKS_KEYBOARD_LIMIT) break;
  }
  if (entries.length === 0) return undefined;
  const keyboard = new InlineKeyboard();
  for (const [index, entry] of entries.entries()) {
    keyboard.url(entry.label, entry.url);
    if ((index + 1) % TASKS_KEYBOARD_ROW === 0 && index < entries.length - 1) keyboard.row();
  }
  return keyboard;
}
