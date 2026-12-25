/** How long Telegram may take to say what the bot is allowed; without an answer there is no settings page to open. */
const ANSWER_MS = 250;

/**
 * Telegram's own permission for the microphone, kept per bot: once refused, `getUserMedia` never asks again and only
 * the bot's profile switches it on. `view` is Telegram.WebView. Versions of Telegram that do not know the events stay silent.
 */
export function micAccess(view, granted) {
  view?.onEvent?.('media_access_changed', (_type, data) => data?.microphone === 'granted' && granted());

  return {
    /** Whether the microphone is refused in Telegram and `open` leads to its switch. */
    refused: () =>
      new Promise((resolve) => {
        if (typeof view?.postEvent !== 'function') return resolve(false);
        const answer = (_type, data) => settle(data?.supported === true && data.microphone === 'denied');
        const settle = (result) => {
          globalThis.clearTimeout(timer);
          view.offEvent('media_access_checked', answer);
          resolve(result);
        };
        const timer = globalThis.setTimeout(() => settle(false), ANSWER_MS);
        view.onEvent('media_access_checked', answer);
        view.postEvent('web_app_check_media_access', false, {});
      }),
    /** Opens the bot's profile, where the switch is. Telegram takes it only right after a tap. */
    open: () => view?.postEvent?.('web_app_open_media_access_settings', false, {}),
  };
}
