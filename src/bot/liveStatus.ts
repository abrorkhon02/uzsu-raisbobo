import type { Api } from 'grammy';
import { statusIntro, statusStep } from '../copy';
import { logError, type Logger } from '../logger';
import { placementOptions, type Placement } from '../services/actions';
import type { Pick } from '../text';

/** How often the typing indicator is sent again; Telegram shows it for about five seconds. */
export const TYPING_EVERY_MS = 4500;
/** How long an answer may take before a status message appears. */
export const STATUS_AFTER_MS = 4000;
/** The least time between two edits of the status message. */
export const STATUS_EDIT_GAP_MS = 2000;

/** What the model loop reports while it works: the start of a model call and each tool it runs. */
export interface LiveStatus {
  /** Starts the typing keep-alive and the status timer on the first call; later calls do nothing. */
  begin(): Promise<void>;
  /** A tool is about to run. Never throws. */
  step(tool: string): void;
}

export interface LiveStatusHandle extends LiveStatus {
  /** Stops typing and removes the status message. Never throws; safe to call twice. */
  stop(): Promise<void>;
}

export interface LiveStatusOptions {
  api: ApiSubset;
  logger: Logger;
  placement: Placement;
  pick: Pick;
}

type ApiSubset = { [K in 'sendChatAction' | 'sendMessage' | 'editMessageText' | 'deleteMessage']: Api[K] };

/**
 * The live state of one answer: the typing indicator kept alive until the turn
 * ends, and, once the answer is slow, one status message edited in place with
 * the current step. The status text is never stored and never logged; failures
 * of any call are logged by event name and never reach the answer.
 */
export function createLiveStatus(options: LiveStatusOptions): LiveStatusHandle {
  const { api, logger, placement } = options;
  let started = false;
  let stopped = false;
  let typingTimer: ReturnType<typeof setInterval> | undefined;
  let postTimer: ReturnType<typeof setTimeout> | undefined;
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let messageId: number | undefined;
  let posted = false;
  let shown = '';
  let wanted: string | null = null;
  let lastWriteAt = 0;
  let chain: Promise<void> = Promise.resolve();

  const queue = (work: () => Promise<void>): void => {
    chain = chain.then(work).catch(() => undefined);
  };

  const typing = (): Promise<void> =>
    api
      .sendChatAction(placement.chatId, 'typing', placement.threadId === undefined ? {} : { message_thread_id: placement.threadId })
      .then(() => undefined, (error: unknown) => logError(logger, error, 'typing_failed'));

  const edit = (): void => {
    editTimer = undefined;
    if (stopped || messageId === undefined || wanted === null || wanted === shown) return;
    const text = wanted;
    shown = text;
    lastWriteAt = Date.now();
    queue(async () => {
      if (stopped || messageId === undefined) return;
      try {
        await api.editMessageText(placement.chatId, messageId, text);
      } catch (error) {
        logError(logger, error, 'status_edit_failed');
      }
    });
  };

  const scheduleEdit = (): void => {
    if (!posted || editTimer !== undefined || wanted === null || wanted === shown) return;
    const wait = Math.max(0, lastWriteAt + STATUS_EDIT_GAP_MS - Date.now());
    editTimer = setTimeout(edit, wait);
  };

  const post = (): void => {
    postTimer = undefined;
    if (stopped) return;
    const text = wanted ?? options.pick(statusIntro);
    shown = text;
    wanted = text;
    posted = true;
    lastWriteAt = Date.now();
    queue(async () => {
      if (stopped) return;
      try {
        const sent = await api.sendMessage(placement.chatId, text, { ...placementOptions(placement), link_preview_options: { is_disabled: true } });
        messageId = sent.message_id;
        logger.info({ event: 'status_posted' }, 'status posted');
      } catch (error) {
        logError(logger, error, 'status_post_failed');
      }
      scheduleEdit();
    });
  };

  return {
    begin() {
      if (started || stopped) return Promise.resolve();
      started = true;
      typingTimer = setInterval(() => void typing(), TYPING_EVERY_MS);
      postTimer = setTimeout(post, STATUS_AFTER_MS);
      return typing();
    },
    step(tool) {
      if (stopped) return;
      wanted = statusStep(tool);
      scheduleEdit();
    },
    async stop() {
      stopped = true;
      clearInterval(typingTimer);
      clearTimeout(postTimer);
      clearTimeout(editTimer);
      await chain;
      if (messageId === undefined) return;
      const id = messageId;
      messageId = undefined;
      try {
        await api.deleteMessage(placement.chatId, id);
      } catch (error) {
        logError(logger, error, 'status_delete_failed');
      }
    },
  };
}
