import { randomUUID } from 'node:crypto';
import { InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import type { Clock } from '../clock';
import { CANCEL_BUTTON, DO_IT_BUTTON, toast } from '../copy';
import type { LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { ActionOutcome, PendingAction, Store } from '../store/types';
import {
  cardText,
  executeAction,
  parsePayload,
  payloadIdentifier,
  type ActionPayload,
  type CardState,
} from '../tools/actions';

/** A pending action can be confirmed for this long. */
export const PENDING_TTL_MS = 10 * 60 * 1000;
/** Resolved actions, and their payload, are deleted this long after they resolve. */
export const RESOLVED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** An action running this long was left behind by a stopped process. */
export const STRANDED_AFTER_MS = 5 * 60 * 1000;
/** Any action older than this is deleted, whatever its state. */
export const MAX_ACTION_AGE_MS = 48 * 60 * 60 * 1000;

const CALLBACK_PATTERN = /^act:(do|no):([0-9a-f-]{36})$/;

export type PressChoice = 'do' | 'no';

export function callbackData(choice: PressChoice, id: string): string {
  return `act:${choice}:${id}`;
}

export function parseCallbackData(data: string): { choice: PressChoice; id: string } | null {
  const match = CALLBACK_PATTERN.exec(data);
  return match ? { choice: match[1] as PressChoice, id: match[2]! } : null;
}

/** Where a message goes: the chat, the forum topic and the message it answers. */
export interface Placement {
  chatId: number;
  threadId?: number;
  replyTo?: number;
}

export function placementOptions(placement: Placement): {
  message_thread_id?: number;
  reply_parameters?: { message_id: number; allow_sending_without_reply: boolean };
} {
  return {
    ...(placement.threadId === undefined ? {} : { message_thread_id: placement.threadId }),
    ...(placement.replyTo === undefined
      ? {}
      : { reply_parameters: { message_id: placement.replyTo, allow_sending_without_reply: true } }),
  };
}

export interface PressInput {
  fromId: number;
  chatId: number;
  messageId: number;
  choice: PressChoice;
  id: string;
}

/** The toast for a press, and the work that follows once the press is answered. */
export interface PressResult {
  toast?: string;
  after?: () => Promise<void>;
}

export interface ActionServiceOptions {
  store: Store;
  linear: LinearClient;
  api: Api;
  access: Access;
  clock: Clock;
  logger: Logger;
  newId?: () => string;
}

/**
 * Confirmation cards. A write tool proposes an action; the asker's "Do it"
 * runs it once, "Cancel" drops it, and the minute sweep expires what nobody
 * answered. Every transition is a conditional update in the store.
 */
export class ActionService {
  private readonly newId: () => string;
  /** Actions claimed by this process whose run has not ended; recovery leaves them alone. */
  private readonly inFlight = new Set<string>();

  constructor(private readonly options: ActionServiceOptions) {
    this.newId = options.newId ?? randomUUID;
  }

  /**
   * Stores the action and posts its card. False when the asker is no longer
   * allowed or the card could not be posted; nothing is kept then.
   */
  async propose(payload: ActionPayload, telegramUserId: number, placement: Placement): Promise<boolean> {
    const { store, api, clock, logger, access } = this.options;
    if (!(await access.allowedPerson(telegramUserId))) return false;
    const now = clock();
    const id = this.newId();
    await store.createPending({
      id,
      telegramUserId,
      chatId: placement.chatId,
      kind: payload.kind,
      payload,
      createdAt: now,
      expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
    });
    const keyboard = new InlineKeyboard().text(DO_IT_BUTTON, callbackData('do', id)).text(CANCEL_BUTTON, callbackData('no', id));
    try {
      const sent = await api.sendMessage(placement.chatId, cardText(payload, 'pending'), {
        ...placementOptions(placement),
        reply_markup: keyboard,
        link_preview_options: { is_disabled: true },
      });
      await store.setCardMessage(id, sent.message_id);
      logger.info({ event: 'action_proposed', kind: payload.kind }, 'action proposed');
      return true;
    } catch (error) {
      logError(logger, error, 'card_post_failed');
      await store.deletePending(id).catch((e: unknown) => logError(logger, e, 'pending_delete_failed'));
      return false;
    }
  }

  /**
   * Decides a press on a card: the checks and the state change happen here,
   * so the toast can be shown at once. The slow part (the Linear call and
   * the card edit) comes back as `after`, for the caller to run once the
   * press is answered.
   */
  async press(input: PressInput): Promise<PressResult> {
    const { store, access } = this.options;
    // Nobody outside the allowlist and the group learns anything, and leaves no trace.
    if (!(await access.allowedPerson(input.fromId))) return {};
    const row = await store.getPending(input.id);
    if (!row || row.chatId !== input.chatId || row.cardMessageId !== input.messageId) return { toast: toast.stale };
    const payload = parsePayload(row.payload);
    if (row.telegramUserId !== input.fromId) {
      await this.log(input.fromId, row, payload, 'refused');
      return { toast: toast.notYours };
    }
    if (row.state !== 'pending') return { toast: row.state === 'expired' ? toast.expired : toast.handled };
    if (!payload) return { toast: toast.stale };

    const { clock } = this.options;
    const now = clock();
    if (input.choice === 'no') {
      if (!(await store.cancelPending(row.id, now))) return this.notPending(row.id, payload);
      return {
        after: async () => {
          await this.editCard(row, payload, 'cancelled');
          await this.log(row.telegramUserId, row, payload, 'cancelled');
        },
      };
    }
    if (!(await store.claimPending(row.id, now))) return this.notPending(row.id, payload);
    this.inFlight.add(row.id);
    return {
      after: async () => {
        try {
          await this.run(row, payload);
        } finally {
          this.inFlight.delete(row.id);
        }
      },
    };
  }

  /**
   * Runs a claimed action. The asker is checked once more first: one who
   * lost access meanwhile gets nothing run and nothing shown, and the action
   * ends as cancelled. Right before the Linear call the row is read again,
   * and nothing runs unless it is still running with its payload: recovery
   * may have interrupted it. Otherwise the card always shows the outcome,
   * even when the store fails afterwards.
   */
  private async run(row: PendingAction, payload: ActionPayload): Promise<void> {
    const { store, linear, clock, logger, access } = this.options;
    if (!(await access.allowedPerson(row.telegramUserId))) {
      await this.quietly('pending_finish_failed', () => store.finishPending(row.id, 'cancelled', clock()));
      await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
      await this.log(row.telegramUserId, row, payload, 'cancelled');
      logger.info({ event: 'action_dropped_access_lost', kind: payload.kind }, 'action dropped, access lost');
      return;
    }
    if (!(await this.stillRunning(row.id))) {
      logger.info({ event: 'action_dropped_not_running', kind: payload.kind }, 'action dropped, no longer running');
      return;
    }
    let outcome: 'done' | 'failed' = 'done';
    let url: string | undefined;
    let identifier = payloadIdentifier(payload);
    try {
      const result = await executeAction(linear, payload);
      identifier = result.identifier;
      url = result.url;
    } catch (error) {
      outcome = 'failed';
      logError(logger, error, 'action_failed');
    }
    try {
      await store.finishPending(row.id, outcome, clock());
    } catch (error) {
      logError(logger, error, 'pending_finish_failed');
    } finally {
      await this.editCard(row, payload, outcome, url);
    }
    await this.quietly('payload_clear_failed', () => store.clearPayload(row.id));
    await this.log(row.telegramUserId, row, payload, outcome, identifier);
    logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
  }

  /** True when the stored row is still running with a payload; false when it cannot be read. */
  private async stillRunning(id: string): Promise<boolean> {
    try {
      const current = await this.options.store.getPending(id);
      return current?.state === 'running' && parsePayload(current.payload) !== null;
    } catch (error) {
      logError(this.options.logger, error, 'pending_read_failed');
      return false;
    }
  }

  /** The claim failed: the card expired, or the action was already handled. */
  private async notPending(id: string, payload: ActionPayload): Promise<PressResult> {
    const { store, clock } = this.options;
    const row = await store.getPending(id);
    if (!row) return { toast: toast.stale };
    const now = clock();
    if (row.state === 'pending' && row.expiresAt <= now) {
      if (!(await store.expirePending(row.id, now))) return { toast: toast.expired };
      return {
        toast: toast.expired,
        after: async () => {
          await this.editCard(row, payload, 'expired');
          await this.log(row.telegramUserId, row, payload, 'expired');
        },
      };
    }
    return { toast: row.state === 'expired' ? toast.expired : toast.handled };
  }

  /**
   * Expires unanswered cards, ends actions stranded in running, and deletes
   * old rows. Run by the minute timer. A card is edited only while its owner
   * is still allowed; otherwise the change happens silently.
   */
  async sweep(): Promise<void> {
    const { store, clock, logger } = this.options;
    const now = clock();
    let expired = 0;
    for (const row of await store.duePendingExpiries(now)) {
      if (!(await store.expirePending(row.id, now))) continue;
      expired += 1;
      const payload = parsePayload(row.payload);
      if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'expired');
      await this.log(row.telegramUserId, row, payload, 'expired');
    }
    const interrupted = await this.interruptStranded(new Date(now.getTime() - STRANDED_AFTER_MS));
    const purged = await store.purgePending(
      new Date(now.getTime() - RESOLVED_RETENTION_MS),
      new Date(now.getTime() - MAX_ACTION_AGE_MS),
    );
    if (expired > 0 || interrupted > 0 || purged > 0) logger.info({ event: 'sweep', expired, interrupted, purged }, 'sweep');
  }

  /**
   * Ends every action still running that was claimed at or before `cutoff`,
   * or has no claim time: its process stopped before the outcome was
   * stored. Actions this process is still running are skipped. At startup
   * the cutoff is now, since nothing can be running yet. Returns the count.
   */
  async interruptStranded(cutoff: Date): Promise<number> {
    const { store, clock } = this.options;
    let count = 0;
    for (const row of await store.runningClaimedBefore(cutoff)) {
      if (this.inFlight.has(row.id)) continue;
      if (!(await store.interruptPending(row.id, clock()))) continue;
      count += 1;
      // A cleared payload means the run got as far as editing the card with its real outcome.
      const payload = parsePayload(row.payload);
      if (payload && (await this.ownerAllowed(row))) await this.editCard(row, payload, 'interrupted');
      await this.log(row.telegramUserId, row, payload, 'interrupted');
    }
    return count;
  }

  private async ownerAllowed(row: PendingAction): Promise<boolean> {
    return (await this.options.access.allowedPerson(row.telegramUserId)) !== null;
  }

  private async quietly(event: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      logError(this.options.logger, error, event);
    }
  }

  private async editCard(row: PendingAction, payload: ActionPayload, state: CardState, extra?: string): Promise<void> {
    if (row.cardMessageId === null) return;
    try {
      await this.options.api.editMessageText(row.chatId, row.cardMessageId, cardText(payload, state, extra), {
        link_preview_options: { is_disabled: true },
      });
    } catch (error) {
      logError(this.options.logger, error, 'card_edit_failed');
    }
  }

  private async log(
    telegramUserId: number,
    row: PendingAction,
    payload: ActionPayload | null,
    outcome: ActionOutcome,
    identifier: string | null = payload ? payloadIdentifier(payload) : null,
  ): Promise<void> {
    try {
      await this.options.store.logAction({ at: this.options.clock(), telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome });
    } catch (error) {
      logError(this.options.logger, error, 'action_log_failed');
    }
  }
}
