import { randomUUID } from 'node:crypto';
import { InlineKeyboard, type Api } from 'grammy';
import type { Access } from '../access';
import type { Clock } from '../clock';
import { CANCEL_BUTTON, DO_IT_BUTTON, toast } from '../copy';
import type { LinearClient } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { PendingAction, Store } from '../store/types';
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
/** Any action older than this is deleted, whatever its state (for example one stuck in running). */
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

  constructor(private readonly options: ActionServiceOptions) {
    this.newId = options.newId ?? randomUUID;
  }

  /** Stores the action and posts its card. False when the card could not be posted (nothing is kept then). */
  async propose(payload: ActionPayload, telegramUserId: number, placement: Placement): Promise<boolean> {
    const { store, api, clock, logger } = this.options;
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

  /** Handles a press on a card; returns the toast to show, if any. */
  async press(input: PressInput): Promise<string | undefined> {
    const { store, access, clock } = this.options;
    const row = await store.getPending(input.id);
    if (!row || row.chatId !== input.chatId || row.cardMessageId !== input.messageId) return toast.stale;
    const payload = parsePayload(row.payload);
    if (row.telegramUserId !== input.fromId) {
      await this.log(input.fromId, row, payload, 'refused');
      return toast.notYours;
    }
    // The asker must still be allowed; otherwise the press is answered silently.
    if (!(await access.allowedPerson(input.fromId))) return undefined;
    if (row.state !== 'pending') return row.state === 'expired' ? toast.expired : toast.handled;
    if (!payload) return toast.stale;

    const now = clock();
    if (input.choice === 'no') {
      if (!(await store.cancelPending(row.id, now))) return this.notPending(row.id, payload);
      await this.editCard(row, payload, 'cancelled');
      await this.log(row.telegramUserId, row, payload, 'cancelled');
      return undefined;
    }
    if (!(await store.claimPending(row.id, now))) return this.notPending(row.id, payload);
    return this.run(row, payload);
  }

  private async run(row: PendingAction, payload: ActionPayload): Promise<string | undefined> {
    const { store, linear, clock, logger } = this.options;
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
    await store.finishPending(row.id, outcome, clock());
    await this.editCard(row, payload, outcome, url);
    await this.log(row.telegramUserId, row, payload, outcome, identifier);
    logger.info({ event: `action_${outcome}`, kind: payload.kind }, `action ${outcome}`);
    return undefined;
  }

  /** The claim failed: the card expired, or the action was already handled. */
  private async notPending(id: string, payload: ActionPayload): Promise<string> {
    const { store, clock } = this.options;
    const row = await store.getPending(id);
    if (!row) return toast.stale;
    const now = clock();
    if (row.state === 'pending' && row.expiresAt <= now) {
      if (await store.expirePending(row.id, now)) {
        await this.editCard(row, payload, 'expired');
        await this.log(row.telegramUserId, row, payload, 'expired');
      }
      return toast.expired;
    }
    return row.state === 'expired' ? toast.expired : toast.handled;
  }

  /** Expires unanswered cards and deletes old rows. Run by the minute timer. */
  async sweep(): Promise<void> {
    const { store, clock, logger } = this.options;
    const now = clock();
    let expired = 0;
    for (const row of await store.duePendingExpiries(now)) {
      if (!(await store.expirePending(row.id, now))) continue;
      expired += 1;
      const payload = parsePayload(row.payload);
      if (payload) {
        await this.editCard(row, payload, 'expired');
        await this.log(row.telegramUserId, row, payload, 'expired');
      }
    }
    const purged = await store.purgePending(
      new Date(now.getTime() - RESOLVED_RETENTION_MS),
      new Date(now.getTime() - MAX_ACTION_AGE_MS),
    );
    if (expired > 0 || purged > 0) logger.info({ event: 'sweep', expired, purged }, 'sweep');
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
    outcome: 'done' | 'failed' | 'cancelled' | 'expired' | 'refused',
    identifier: string | null = payload ? payloadIdentifier(payload) : null,
  ): Promise<void> {
    try {
      await this.options.store.logAction({ at: this.options.clock(), telegramUserId, kind: row.kind, linearIdentifier: identifier, outcome });
    } catch (error) {
      logError(this.options.logger, error, 'action_log_failed');
    }
  }
}
