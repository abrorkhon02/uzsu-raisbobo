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
