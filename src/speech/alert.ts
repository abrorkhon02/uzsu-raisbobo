import { berlinDate, type Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { Store } from '../store/types';

export const VOICE_OUTAGE_TEXT = '⚠️ Voice messages: the speech engine failed or could not keep up, or the speech service refused the key or its credits. Some may not be heard. See the logs.';

export interface OutageAlertDeps {
  store: Pick<Store, 'claimJobRun' | 'finishJobRun' | 'failJobRun' | 'retryJobRun'>;
  clock: Clock;
  logger: Logger;
  /** Sends to the chat of the operating alerts; rejects when Telegram did not take it. */
  send: (html: string) => Promise<void>;
}

/** Tells the operator that voice is in trouble, at most once a Berlin day, also across restarts. Never throws. */
export function voiceOutageAlert({ store, clock, logger, send }: OutageAlertDeps): () => Promise<void> {
  return async () => {
    try {
      const at = clock();
      const key = `voice-outage:${berlinDate(at)}`;
      if (!(await store.claimJobRun(key, at)) && !(await store.retryJobRun(key, at))) return;
      try {
        await send(VOICE_OUTAGE_TEXT);
      } catch (error) {
        await store.failJobRun(key);
        throw error;
      }
      await store.finishJobRun(key, at);
    } catch (error) {
      logError(logger, error, 'voice_outage_alert_failed');
    }
  };
}
