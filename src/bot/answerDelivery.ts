import { GrammyError, InlineKeyboard, type Api } from 'grammy';
import { TIER_RANK, type Access, type DecisionLookups } from '../access';
import type { Clock } from '../clock';
import type { AnswerSource } from '../format/answer';
import { plainPieces, rejectedHtml, renderAnswer, type AnswerRender, type PageButton } from '../format/deliver';
import { htmlToPlain } from '../format/html';
import { logError, type Logger } from '../logger';
import type { AnswerRank, Store } from '../store/types';
import { judgeOrigins, type PageReads } from '../pages/pageAccess';
import { summaryEvidence } from '../summaries/summaryAccess';
import { splitMessage, TELEGRAM_MAX_TEXT, truncate, visibleLength, type Sleep } from '../text';
import type { NoteTail } from './noteLines';
import { MAX_RETRY_ATTEMPTS, MAX_RETRY_DELAY_SECONDS, withoutRetry } from './rateLimitRetry';

/** One person in their private chat with the bot, answered at `rank`. `sourceChats`: chats whose files the answer was drawn from, which the person must be able to read. `originChatId`: the group the answer is bound to, which they must be in. */
export type PrivateAudience = { kind: 'private'; userId: number; rank: AnswerRank; sourceChats?: readonly number[]; originChatId?: number };
/**
 * The chat a Telegram turn came from, answered at the rank the turn was admitted under; the asker must still be admitted
 * there at that rank or higher.
 */
export type OriginAudience = { kind: 'origin'; askerId: number; chatId: number; rank: AnswerRank };
/** A group a poster sends one of their own answers into; `sourceEndsAt` is the end of the answer's page, if it has one, `originChatId` the group the answer is bound to. */
export type PostAudience = { kind: 'post'; posterId: number; targetId: number; rank: AnswerRank; sourceEndsAt: Date | null; sourceChats?: readonly number[]; originChatId?: number };
/** A summary of `targetIds` asked in `originId`; it goes to the origin when private or about the origin alone, else to the asker privately. */
export type SummaryAudience = { kind: 'summary'; askerId: number; originId: number; targetIds: readonly number[]; rank: AnswerRank };

/** Who an answer is for. The destination chat follows from it alone. */
export type Audience = PrivateAudience | OriginAudience | PostAudience | SummaryAudience;

/** Topic and reply of the first message; never the chat, which the audience decides. */
export interface DeliveryPlacement {
  threadId?: number;
  replyTo?: number;
}

/**
 * `notes`: the lines about the asker's notes and their buttons, which go out at the end of the last message when they fit
 * into it, else in a message after it. They are the asker's alone and in no text the delivery reports as sent.
 */
export type AnswerPayload = AnswerRender & { kind: 'answer'; text: string; sources: readonly AnswerSource[]; notes?: NoteTail };
/** Plain text, cut at Telegram's limit. */
export type TextPayload = { kind: 'text'; text: string };
/** One HTML message; when Telegram refuses the markup, `plain` (or the text the HTML shows) goes out in plain pieces. */
export type HtmlPayload = { kind: 'html'; html: string; plain?: string; keyboard?: () => InlineKeyboard | undefined };
/** A new text for a message already sent. */
export type EditPayload = { kind: 'edit'; messageId: number; html: string; plain?: string; keyboard?: () => InlineKeyboard | undefined };
/** A chat summary that has no page, plain text; one with a page is an `AnswerPayload`. */
export type SummaryPayload = { kind: 'summary'; text: string };

export type DeliveryRequest =
  | {
      audience: PrivateAudience | OriginAudience | PostAudience;
      payload: AnswerPayload | TextPayload | HtmlPayload;
      placement?: DeliveryPlacement;
    }
  | { audience: PrivateAudience | OriginAudience | PostAudience; payload: EditPayload; placement?: DeliveryPlacement }
  | { audience: SummaryAudience; payload: SummaryPayload | AnswerPayload; placement?: DeliveryPlacement };

/** What became of the message carrying the page button: `unknown` when its send failed without an answer from Telegram. */
export type ButtonOutcome = { state: 'undelivered' } | { state: 'sent'; messageId: number } | { state: 'unknown' };

export interface DeliveryResult {
  /**
   * `refused`: stopped by the audience check before anything went out; `partial`: stopped by it after some messages went
   * out; `failed`: Telegram refused a message; `unknown`: a send failed without an answer, so it may have gone out.
   */
  state: 'complete' | 'refused' | 'partial' | 'failed' | 'unknown';
  /** Every message Telegram confirmed, in order, with the plain text it shows. */
  acknowledged: readonly { messageId: number; text: string }[];
  button: ButtonOutcome;
  error?: unknown;
}

export interface AnswerDeliveryDeps {
  api: Pick<Api, 'sendMessage' | 'editMessageText'>;
  access: Access;
  /** The check of an answer's source chats; without it an answer that has any is refused. */
  reads?: PageReads;
  store: Store;
  clock: Clock;
  logger: Logger;
  sleep: Sleep;
  /** The button that opens the app at what an address leads to (`AnswerRender.appButton`), by whether the chat is private. */
  appButton?: (address: string, isPrivate: boolean) => PageButton | null;
}

/** One message to send: its HTML when it has any, the plain pieces sent instead, and the keyboard of its last piece. */
interface Outgoing {
  html: string | null;
  plain: string;
  pieces: readonly string[];
  keyboard?: () => InlineKeyboard | undefined;
  button: boolean;
}

/** The outcome of one gated send, its 429 waits included. */
type Gated<T> = { kind: 'sent'; value: T } | { kind: 'refused' } | { kind: 'rejected'; error: GrammyError } | { kind: 'unknown'; error: unknown };

/** The abort signal type grammY's methods take. */
type Signal = NonNullable<Parameters<Api['sendMessage']>[3]>;

/** A send prepared in full: calling it hands the request to Telegram at once. */
type Dispatch<T> = (signal: Signal) => Promise<T>;

/** Seconds Telegram asks to wait for a 429, or null for any other error. */
function retryAfter(error: GrammyError): number | null {
  return error.error_code === 429 ? (error.parameters.retry_after ?? null) : null;
}

/** The signal of one attempt: the transport never retries it, so every retry passes the audience check again here. */
function attemptSignal(): Signal {
  return withoutRetry(new AbortController().signal) as unknown as Signal;
}

/**
 * The only path that delivers answer content. Every Telegram attempt (the first, every plain piece of a refused HTML
 * message, every retry after a 429) is prepared in full, then the audience is authorized on fresh lookups made for that
 * attempt alone, the decision is taken after the last of them on a clock read taken then, and the attempt goes out at
 * once, with nothing awaited in between.
 */
export class AnswerDelivery {
  constructor(private readonly deps: AnswerDeliveryDeps) {}

  async deliver(request: DeliveryRequest): Promise<DeliveryResult> {
    const { audience, payload } = request;
    const chatId = destinationOf(audience);
    const placement = request.placement ?? {};
    const acknowledged: { messageId: number; text: string }[] = [];
    let button: ButtonOutcome = { state: 'undelivered' };
    let result: Omit<DeliveryResult, 'acknowledged' | 'button'>;
    try {
      if (payload.kind === 'edit') {
        result = await this.edit(audience, chatId, payload, acknowledged);
      } else {
        const { appButton } = this.deps;
        const messages = outgoingOf(payload.kind === 'answer' && appButton !== undefined ? { ...payload, appButton: (address) => appButton(address, chatId > 0) } : payload);
        if (messages.withheld) this.deps.logger.info({ event: 'answer_output_withheld' }, 'answer withheld by its output screen');
        const notes = payload.kind === 'answer' && audience.kind === 'private' ? payload.notes : undefined;
        result = await this.send(audience, chatId, placement, messages.messages, notes, acknowledged, (outcome) => {
          button = outcome;
        });
      }
    } finally {
      const page = payload.kind === 'answer' ? payload.paged?.newGroupPage : undefined;
      if (page !== undefined && chatId < 0 && button.state === 'undelivered') await this.dropPage(page);
    }
    if (result.state === 'refused' && acknowledged.length > 0) result = { state: 'partial' };
    if (result.state !== 'complete') {
      this.deps.logger.info(
        { event: 'answer_delivery_stopped', audience: audience.kind, state: result.state, acknowledged: acknowledged.length },
        'answer delivery stopped',
      );
    }
    return { ...result, acknowledged, button };
  }

  private async send(
    audience: Audience,
    chatId: number,
    placement: DeliveryPlacement,
    messages: readonly Outgoing[],
    notes: NoteTail | undefined,
    acknowledged: { messageId: number; text: string }[],
    onButton: (outcome: ButtonOutcome) => void,
  ): Promise<Omit<DeliveryResult, 'acknowledged' | 'button'>> {
    const { api, logger } = this.deps;
    const thread = placement.threadId === undefined ? {} : { message_thread_id: placement.threadId };
    const reply = (first: boolean) =>
      first && placement.replyTo !== undefined ? { reply_parameters: { message_id: placement.replyTo, allow_sending_without_reply: true } } : {};
    const markup = (keyboard: InlineKeyboard | undefined) => (keyboard === undefined ? {} : { reply_markup: keyboard });
    let notesShown = notes === undefined;
    for (const [index, message] of messages.entries()) {
      const firstMessage = index === 0;
      if (message.html !== null) {
        const tail = index === messages.length - 1 && notes !== undefined && visibleLength(message.html) + 2 + notes.widest <= TELEGRAM_MAX_TEXT ? notes : undefined;
        const html = tail === undefined ? message.html : `${message.html}\n\n${tail.html}`;
        const outcome = await this.gated(audience, () => {
          const keyboard = message.keyboard?.();
          const other = { ...thread, ...reply(firstMessage), ...markup(tail === undefined ? keyboard : withNotes(tail, keyboard)), parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };
          return (signal) => api.sendMessage(chatId, html, other, signal);
        });
        if (outcome.kind === 'sent') {
          if (tail !== undefined) notesShown = true;
          acknowledged.push({ messageId: outcome.value.message_id, text: message.plain });
          if (message.button) onButton({ state: 'sent', messageId: outcome.value.message_id });
          continue;
        }
        if (outcome.kind === 'refused') return { state: 'refused' };
        if (outcome.kind === 'unknown') {
          if (message.button) onButton({ state: 'unknown' });
          return { state: 'unknown', error: outcome.error };
        }
        if (!rejectedHtml(outcome.error)) return { state: 'failed', error: outcome.error };
        logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
      }
      for (const [pieceIndex, piece] of message.pieces.entries()) {
        const lastPiece = pieceIndex === message.pieces.length - 1;
        const outcome = await this.gated(audience, () => {
          const other = {
            ...thread,
            ...reply(firstMessage && pieceIndex === 0),
            ...markup(lastPiece ? message.keyboard?.() : undefined),
            link_preview_options: { is_disabled: true },
          };
          return (signal) => api.sendMessage(chatId, piece, other, signal);
        });
        const carriesButton = message.button && lastPiece;
        if (outcome.kind === 'sent') {
          acknowledged.push({ messageId: outcome.value.message_id, text: piece });
          if (carriesButton) onButton({ state: 'sent', messageId: outcome.value.message_id });
          continue;
        }
        if (outcome.kind === 'refused') return { state: 'refused' };
        if (outcome.kind === 'unknown') {
          if (carriesButton) onButton({ state: 'unknown' });
          return { state: 'unknown', error: outcome.error };
        }
        return { state: 'failed', error: outcome.error };
      }
    }
    // The answer is out already: what becomes of this message changes nothing about it.
    if (notes !== undefined && !notesShown) {
      const outcome = await this.gated(audience, () => {
        const other = { ...thread, ...markup(withNotes(notes, undefined)), parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };
        return (signal) => api.sendMessage(chatId, notes.html, other, signal);
      });
      if (outcome.kind !== 'sent') logger.warn({ event: 'note_lines_unsent', outcome: outcome.kind }, 'lines about the notes not sent');
    }
    return { state: 'complete' };
  }

  /** An edit in HTML; when Telegram refuses the markup, the plain text (cut at the limit) as a second, separately gated edit. */
  private async edit(
    audience: Audience,
    chatId: number,
    payload: EditPayload,
    acknowledged: { messageId: number; text: string }[],
  ): Promise<Omit<DeliveryResult, 'acknowledged' | 'button'>> {
    const { api, logger } = this.deps;
    const plain = payload.plain ?? htmlToPlain(payload.html);
    const attempts: { text: string; html: boolean }[] = [
      { text: payload.html, html: true },
      { text: truncate(plain, TELEGRAM_MAX_TEXT), html: false },
    ];
    for (const attempt of attempts) {
      const outcome = await this.gated(audience, () => {
        const keyboard = payload.keyboard?.();
        const other = {
          ...(attempt.html ? { parse_mode: 'HTML' as const } : {}),
          link_preview_options: { is_disabled: true },
          ...(keyboard === undefined ? {} : { reply_markup: keyboard }),
        };
        return (signal) => api.editMessageText(chatId, payload.messageId, attempt.text, other, signal);
      });
      if (outcome.kind === 'sent') {
        acknowledged.push({ messageId: payload.messageId, text: attempt.html ? plain : attempt.text });
        return { state: 'complete' };
      }
      if (outcome.kind === 'refused') return { state: 'refused' };
      if (outcome.kind === 'unknown') return { state: 'unknown', error: outcome.error };
      if (!attempt.html || !rejectedHtml(outcome.error)) return { state: 'failed', error: outcome.error };
      logger.warn({ event: 'answer_html_rejected' }, 'telegram rejected the answer markup, sent as plain text');
    }
    return { state: 'complete' };
  }

  /**
   * One message through the gate. Each attempt is prepared in full first; then the audience is authorized on fresh
   * lookups, the decision is taken on a clock read after them, and the prepared send goes out with no await between. A
   * 429 is waited out here, at most `MAX_RETRY_ATTEMPTS` times and for at most `MAX_RETRY_DELAY_SECONDS`, and the next
   * attempt is authorized from scratch. A failure without an answer from Telegram is never retried: it may have gone out.
   */
  private async gated<T>(audience: Audience, prepare: () => Dispatch<T>): Promise<Gated<T>> {
    for (let waits = 0; ; waits += 1) {
      const dispatch = prepare();
      const signal = attemptSignal();
      let decide: (now: Date) => boolean;
      try {
        decide = await this.authorize(audience, new Map());
      } catch (error) {
        logError(this.deps.logger, error, 'answer_authorize_failed');
        return { kind: 'refused' };
      }
      if (!decide(this.deps.clock())) return { kind: 'refused' };
      try {
        return { kind: 'sent', value: await dispatch(signal) };
      } catch (error) {
        if (!(error instanceof GrammyError)) return { kind: 'unknown', error };
        const wait = retryAfter(error);
        if (wait === null || wait > MAX_RETRY_DELAY_SECONDS || waits >= MAX_RETRY_ATTEMPTS) return { kind: 'rejected', error };
        await this.deps.sleep(wait * 1000);
      }
    }
  }

  /**
   * Gathers the evidence of one decision, every lookup fresh and made at most once (`lookups`), and returns the decision
   * itself: synchronous, judged on the clock read it is given.
   */
  private async authorize(audience: Audience, lookups: DecisionLookups): Promise<(now: Date) => boolean> {
    const { access } = this.deps;
    const holds = (kind: keyof typeof TIER_RANK): boolean => TIER_RANK[kind] >= TIER_RANK[audience.rank];
    switch (audience.kind) {
      case 'private': {
        const [proven, open] = await Promise.all([access.provesRank(audience.userId, audience.rank, lookups), this.originsOpen(audience.userId, audience, lookups)]);
        return () => proven && open;
      }
      case 'origin':
        return this.standing(audience.askerId, audience.chatId, audience.rank, lookups);
      case 'summary': {
        // Scope and standing are read concurrently; the decision is taken once both have settled.
        const [scope, standing] = await Promise.all([
          summaryEvidence(this.deps, audience.askerId, audience.targetIds, lookups),
          this.standing(audience.askerId, audience.originId, audience.rank, lookups),
        ]);
        return (now) => standing(now) && scope();
      }
      case 'post': {
        const { posterId, targetId, rank, sourceEndsAt } = audience;
        const [tier, inTarget, open] = await Promise.all([
          access.tier(posterId, { fresh: true, conclusive: true, lookups }),
          access.inGroup(posterId, targetId, { fresh: true, lookups }),
          this.originsOpen(posterId, audience, lookups),
        ]);
        return (now) => {
          const target = access.group(targetId);
          if (target === undefined || !inTarget || !open || tier.kind === 'none' || !holds(tier.kind)) return false;
          // Only a plain member's member answer goes into a members group; everything else only into exec groups.
          if (target.kind !== (rank !== 'member' || tier.kind !== 'member' ? 'exec' : 'members')) return false;
          return sourceEndsAt === null || now <= sourceEndsAt;
        };
      }
    }
  }

  /** Whether the chats and the group the answer was drawn from are open to this person, on fresh evidence. */
  private async originsOpen(personId: number, { rank, sourceChats, originChatId }: PrivateAudience | PostAudience, lookups: DecisionLookups): Promise<boolean> {
    const origins = { rank, ...(sourceChats === undefined ? {} : { sourceChatIds: sourceChats }), ...(originChatId === undefined ? {} : { originChatId }) };
    return (await judgeOrigins(this.deps.access, personId, origins, this.deps.reads, lookups)) === 'open';
  }

  /** Whether a summary's scope holds now, on fresh evidence; for a caller that holds the asker's standing itself. */
  async summaryAllowed(audience: SummaryAudience): Promise<boolean> {
    const decide = await summaryEvidence(this.deps, audience.askerId, audience.targetIds, new Map());
    return decide();
  }

  /**
   * The asker's standing for an answer of `rank` in the chat a turn came from: in their private chat, fresh proof of that
   * rank; in a group, a fresh admission there, judged against `rank` by the returned decision.
   */
  private async standing(askerId: number, originId: number, rank: AnswerRank, lookups: DecisionLookups): Promise<(now: Date) => boolean> {
    if (originId > 0) {
      const proven = originId === askerId && (await this.deps.access.provesRank(askerId, rank, lookups));
      return () => proven;
    }
    const tier = await this.deps.access.admitTurn(askerId, originId, lookups);
    return () => TIER_RANK[tier.kind] >= TIER_RANK[rank];
  }

  /** Deletes a group page whose button never went out; a failure is logged with the page id only. */
  private async dropPage(id: string): Promise<void> {
    try {
      await this.deps.store.deleteAnswerPage(id);
      this.deps.logger.info({ event: 'answer_page_dropped', pageId: id }, 'answer page of an undelivered answer deleted');
    } catch {
      this.deps.logger.warn({ event: 'answer_page_drop_failed', pageId: id }, 'answer page of an undelivered answer not deleted');
    }
  }
}

/** The keyboard of a message that ends with the lines about the notes: their buttons stand next to them, on top. */
function withNotes(notes: NoteTail, keyboard: InlineKeyboard | undefined): InlineKeyboard | undefined {
  const rows = [...notes.rows, ...(keyboard?.inline_keyboard ?? [])];
  return rows.length === 0 ? undefined : new InlineKeyboard(rows);
}

/** The chat an audience is answered in. */
function destinationOf(audience: Audience): number {
  switch (audience.kind) {
    case 'private':
      return audience.userId;
    case 'origin':
      return audience.chatId;
    case 'post':
      return audience.targetId;
    case 'summary': {
      const [only, ...others] = audience.targetIds;
      const here = audience.originId > 0 || (only === audience.originId && others.length === 0);
      return here ? audience.originId : audience.askerId;
    }
  }
}

/** The messages of a payload; `withheld` when an answer's output screen refused it and only its withheld line goes out. */
function outgoingOf(payload: AnswerPayload | TextPayload | HtmlPayload | SummaryPayload): { messages: readonly Outgoing[]; withheld: boolean } {
  switch (payload.kind) {
    case 'answer':
      return renderAnswer(payload, payload.text, payload.sources);
    case 'html': {
      const plain = payload.plain ?? htmlToPlain(payload.html);
      return { messages: [{ html: payload.html, plain, pieces: plainPieces(plain), ...(payload.keyboard === undefined ? {} : { keyboard: payload.keyboard }), button: false }], withheld: false };
    }
    case 'text':
    case 'summary': {
      const pieces = splitMessage(payload.text);
      return { messages: [{ html: null, plain: payload.text, pieces: pieces.length === 0 ? [payload.text] : pieces, button: false }], withheld: false };
    }
  }
}
