// Whether Rais may write to the reader. Somebody who opened the app from a group and never started the bot has not
// allowed it, and private reminders would not reach them.

export const WRITE_ASKED_KEY = 'rais.writeAsked';
/** The first version of Telegram's app interface that can ask. */
const SINCE = '6.9';

/**
 * Shows Telegram's own question whether Rais may write, once on this device: a no is not asked about again. Does
 * nothing when Rais may write already, when Telegram named no person, or in a client that cannot ask.
 */
export function askToWrite(webApp, storage) {
  const user = webApp?.initDataUnsafe?.user;
  if (user === undefined || user.allows_write_to_pm === true) return;
  if (webApp.isVersionAtLeast?.(SINCE) !== true) return;
  try {
    if (storage === undefined || storage.getItem(WRITE_ASKED_KEY) !== null) return;
    storage.setItem(WRITE_ASKED_KEY, '1');
    webApp.requestWriteAccess();
  } catch {
    // Without storage the question would come back at every launch, so it is not asked; the chat works either way.
  }
}
