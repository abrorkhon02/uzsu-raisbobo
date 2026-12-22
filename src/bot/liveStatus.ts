import type { Api } from 'grammy';
import { statusIntro, statusToolVerbs, statusVerbs } from '../copy';
import { logError, type Logger } from '../logger';
import { placementOptions, type Placement } from '../services/actions';
import type { Pick } from '../text';
import { withoutRetry } from './rateLimitRetry';

/** How often the typing indicator is sent again; Telegram shows it for about five seconds. */
export const TYPING_EVERY_MS = 4500;
/** How long an answer may take before a status message appears. */
export const STATUS_AFTER_MS = 4000;
/** The least time between two writes to the status message, counted from dispatch. */
export const STATUS_EDIT_GAP_MS = 2000;
/** The longest the answer waits for the status message to be removed. */
export const STATUS_STOP_WAIT_MS = 1500;
/** How often the posted status gets its next verb. */
export const STATUS_ROTATE_MS = 4000;
/** How long after the post the status keeps rotating; the last line stays after that. */
export const STATUS_ROTATE_FOR_MS = 90000;

/** What the model loop reports while it works: the start of a model call and each tool it runs. */
export interface LiveStatus {
  /** Starts the typing keep-alive and the status timer on the first call; a later call marks a new model call, so the pending status text is replaced by a general verb. Never waits for Telegram. */
  begin(): void;
  /** The model asked for these tools, in this order; none has run yet. Never throws. */
  plan(calls: readonly { id: string; tool: string }[]): void;
  /** A tool is about to run; `id` is its call. Never throws. */
  step(tool: string, id: string): void;
  /** The call is over, or will not run. A call that was not planned is ignored. Never throws. */
  end(id: string, end: StepEnd): void;
}

/** How a tool call ended: `waiting_for_you` when it posted a card to press, `not_run` when it was left out. */
export type StepEnd = 'done' | 'failed' | 'waiting_for_you' | 'not_run';

export interface LiveStatusHandle extends LiveStatus {
  /** Stops typing and removes the status message, waiting at most STATUS_STOP_WAIT_MS. Never throws; safe to call twice. */
  stop(): Promise<void>;
}

type ApiSignal = Parameters<Api['sendChatAction']>[3];
type ApiSubset = { [K in 'sendChatAction' | 'sendMessage' | 'editMessageText' | 'deleteMessage']: Api[K] };

export interface LiveStatusOptions {
  api: ApiSubset;
  logger: Logger;
  placement: Placement;
  pick: Pick;
}

/**
 * The live state of one answer: the typing indicator kept alive until the turn
 * ends, and, once the answer is slow, one status message edited in place with
 * the current step. Every call is best effort: none is retried after a flood
 * limit, none is awaited by the model loop, and the answer waits for the
 * cleanup for a bounded time only. The status text is never stored and never
 * logged; failures are logged by event name and never reach the answer.
 */
export function createLiveStatus(options: LiveStatusOptions): LiveStatusHandle {
  const { api, logger, placement } = options;
  const typingAbort = new AbortController();
  // grammY types its signal with the abort-controller package; the runtime object is the platform's.
  const typingSignal = withoutRetry(typingAbort.signal) as unknown as ApiSignal;
  const callSignal = withoutRetry(new AbortController().signal) as unknown as ApiSignal;
  let started = false;
  let stopped = false;
  let typingTimer: ReturnType<typeof setInterval> | undefined;
  let postTimer: ReturnType<typeof setTimeout> | undefined;
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let rotateTimer: ReturnType<typeof setInterval> | undefined;
  let rotations = 0;
  let verb: string | undefined;
  let verbs: readonly string[] = statusVerbs;
  let editQueued = false;
  let floodLimited = false;
  let posted = false;
  let messageId: number | undefined;
  let shown = '';
  let wanted: string | null = null;
  let lastWriteAt = 0;
  let chain: Promise<void> = Promise.resolve();

  const queue = (work: () => Promise<void>): void => {
    chain = chain.then(work).catch(() => undefined);
  };

  const nextVerb = (): string => {
    const fresh = verbs.filter((candidate) => candidate !== verb);
    verb = options.pick(fresh.length > 0 ? fresh : verbs);
    return verb;
  };

  const compose = (): string => nextVerb();

  const rotate = (): void => {
    if (stopped || floodLimited) return;
    rotations += 1;
    if (rotations >= Math.floor(STATUS_ROTATE_FOR_MS / STATUS_ROTATE_MS)) {
      clearInterval(rotateTimer);
      rotateTimer = undefined;
    }
    wanted = compose();
    scheduleEdit();
  };

  const typing = (): void => {
    if (stopped) return;
    api
      .sendChatAction(placement.chatId, 'typing', placement.threadId === undefined ? {} : { message_thread_id: placement.threadId }, typingSignal)
      .then(
        () => undefined,
        (error: unknown) => {
          if (!stopped) logError(logger, error, 'typing_failed');
        },
      );
  };

  const scheduleEdit = (): void => {
    if (stopped || floodLimited || !posted || editTimer !== undefined || editQueued || wanted === null || wanted === shown) return;
    const wait = Math.max(0, lastWriteAt + STATUS_EDIT_GAP_MS - Date.now());
    editTimer = setTimeout(() => {
      editTimer = undefined;
      if (stopped) return;
      editQueued = true;
      queue(dispatchEdit);
    }, wait);
  };

  const dispatchEdit = async (): Promise<void> => {
    editQueued = false;
    const text = wanted;
    if (stopped || floodLimited || messageId === undefined || text === null || text === shown) return;
    shown = text;
    lastWriteAt = Date.now();
    try {
      await api.editMessageText(placement.chatId, messageId, text, undefined, callSignal);
    } catch (error) {
      logError(logger, error, 'status_edit_failed');
      if ((error as { error_code?: unknown } | null)?.error_code === 429) {
        floodLimited = true;
        clearInterval(rotateTimer);
        clearTimeout(editTimer);
        rotateTimer = editTimer = undefined;
      }
    }
    scheduleEdit();
  };

  const dispatchPost = async (): Promise<void> => {
    if (stopped) return;
    const text = wanted ?? options.pick(statusIntro);
    wanted = text;
    shown = text;
    lastWriteAt = Date.now();
    try {
      const sent = await api.sendMessage(
        placement.chatId,
        text,
        { ...placementOptions(placement), link_preview_options: { is_disabled: true } },
        callSignal,
      );
      messageId = sent.message_id;
      logger.info({ event: 'status_posted' }, 'status posted');
      if (!stopped) rotateTimer = setInterval(rotate, STATUS_ROTATE_MS);
    } catch (error) {
      logError(logger, error, 'status_post_failed');
    }
    scheduleEdit();
  };

  const remove = async (): Promise<void> => {
    if (messageId === undefined) return;
    const id = messageId;
    messageId = undefined;
    try {
      await api.deleteMessage(placement.chatId, id, callSignal);
    } catch (error) {
      logError(logger, error, 'status_delete_failed');
    }
  };

  return {
    begin() {
      if (stopped) return;
      if (started) {
        verbs = statusVerbs;
        verb = undefined;
        wanted = compose();
        scheduleEdit();
        return;
      }
      started = true;
      typing();
      typingTimer = setInterval(typing, TYPING_EVERY_MS);
      postTimer = setTimeout(() => {
        postTimer = undefined;
        if (stopped) return;
        posted = true;
        queue(dispatchPost);
      }, STATUS_AFTER_MS);
    },
    step(tool) {
      if (stopped) return;
      verbs = statusToolVerbs(tool);
      verb = undefined;
      wanted = compose();
      scheduleEdit();
    },
    // The status message names the tool at work and lists no steps.
    plan: () => undefined,
    end: () => undefined,
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(typingTimer);
      clearTimeout(postTimer);
      clearTimeout(editTimer);
      clearInterval(rotateTimer);
      typingTimer = postTimer = editTimer = rotateTimer = undefined;
      typingAbort.abort();
      if (posted) logger.info({ event: 'status_cleanup' }, 'status cleanup');
      // The delete follows any post or edit in flight; the answer waits for it only up to the bound.
      queue(remove);
      let bound: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        chain,
        new Promise<void>((resolve) => {
          bound = setTimeout(resolve, STATUS_STOP_WAIT_MS);
        }),
      ]);
      clearTimeout(bound);
    },
  };
}
