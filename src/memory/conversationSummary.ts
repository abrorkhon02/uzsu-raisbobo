import { higherRank, rankReaches } from '../access';
import type { Clock } from '../clock';
import { logError, type Logger } from '../logger';
import type { AnswerRank, ChatContextRow, ChatRowCursor, ConversationSummary, Store, SummaryClaim } from '../store/types';
import { isSummaryLine } from '../summaries/summaryPage';
import { truncate } from '../text';
import type { WindowKey } from './chatMemory';
import { SUMMARY_CLAIM_MS, SUMMARY_RETRY_MS, SUMMARY_STEP_CHARS, SUMMARY_STEP_ROWS } from './constants';
import { isBefore } from './history';
import type { ContextLine } from './lines';

// The running summary of a private conversation: what of it stood before the start of the history. `planStep` decides what
// one step takes in and whom the result is for; `ConversationSummaries` claims, has it written, stores and logs.

/** What the writer gave: null when it could not write, and whether its model call was sent at all. */
export interface WrittenSummary {
  text: string | null;
  sent: boolean;
}
/** Writes the running summary anew from the one so far and the messages after it, oldest first. Never rejects. */
export type SummaryWriter = (earlier: string | null, messages: readonly ContextLine[]) => Promise<WrittenSummary>;

/** Whether the summary covers everything before the start of the history. */
export const reachesStart = (summary: ConversationSummary | null, start: ChatRowCursor | null): boolean => start === null || (summary !== null && !isBefore(summary.to, start));

/** A summary holds for a reader who may read all it was made from and for whom nothing was left out of it. */
const summaryFor = (summary: ConversationSummary | null, reader: AnswerRank): ConversationSummary | null =>
  summary !== null && rankReaches(reader, summary.rank) && rankReaches(summary.view, reader) ? summary : null;

/** What the summary may take from a row: nothing of an answer bound to a group but the title line of a summary page. */
const mayCondense = (row: ChatContextRow): boolean => row.groupBound !== true || isSummaryLine(row.text);

/** What one step takes in and what its result is: `rows` for the writer, none when there is nothing to add to the text so far. */
export interface SummaryStep {
  rows: ChatContextRow[];
  /** Up to where the summary reaches after it: the start of the history, or the first row left for the next question. */
  to: ChatRowCursor;
  /** The highest rank of what the summary is then made of. */
  rank: AnswerRank;
  /** The rank the rows were read at. */
  view: AnswerRank;
}

/**
 * Plans one step from `found`, the oldest SUMMARY_STEP_ROWS rows from the end of the summary `earlier` on, as a reader of the
 * rank `view` may read them: those before `start`, at most SUMMARY_STEP_CHARS of them.
 */
export function planStep(earlier: ConversationSummary | null, found: readonly ChatContextRow[], start: ChatRowCursor, view: AnswerRank): SummaryStep {
  const ahead = found.filter((row) => earlier === null || !isBefore(row, earlier.to));
  let size = 0;
  const step = ahead
    .filter((row) => isBefore(row, start))
    .filter((row, index) => {
      size += row.text.length;
      return index === 0 || size <= SUMMARY_STEP_CHARS;
    });
  const rows = step.filter(mayCondense);
  // Rows left over, by the size of the step or by the limit of the read, are for the next question.
  const last = step.at(-1);
  const next = ahead[step.length];
  const more = found.length >= SUMMARY_STEP_ROWS || (next !== undefined && isBefore(next, start));
  return {
    rows,
    to: more && last !== undefined ? { date: last.date, messageId: last.messageId + 1 } : start,
    // An answer from before ranks was readable at this rank, which is all that is known of it.
    rank: rows.reduce<AnswerRank>((highest, row) => (row.bot ? higherRank(highest, row.rank ?? view) : highest), earlier?.rank ?? 'member'),
    view,
  };
}

/** The rows of a conversation as one lookup of the reader's access allows them. */
export interface RowReader {
  /** The highest rank this reader may read. */
  rank: AnswerRank;
  /** The rows dated `since` or later. */
  rows: (since: Date, limit: number) => Promise<ChatContextRow[]>;
}

export interface ConversationSummariesOptions {
  store: Store;
  clock: Clock;
  logger: Logger;
  /** Reads the conversation for a summary, oldest first; null for someone who may read nothing of it. */
  reader: (key: WindowKey) => Promise<RowReader | null>;
  toLines: (rows: readonly ChatContextRow[]) => Promise<ContextLine[]>;
}

const conversationOf = (key: WindowKey): string => `${key.chatId}:${key.conversationId}`;

export class ConversationSummaries {
  /** When a call of the writer that was sent last gave nothing, by conversation; for SUMMARY_RETRY_MS after it the conversation is not tried again. */
  private readonly failures = new Map<string, number>();

  constructor(private readonly options: ConversationSummariesOptions) {}

  /** The stored summary as a reader of this rank may have it, null without one or when it can not be read. Never rejects. */
  async stored(key: WindowKey, rank: AnswerRank): Promise<ConversationSummary | null> {
    const { store, logger } = this.options;
    try {
      return summaryFor(await store.conversationSummary(key.chatId, key.conversationId), rank);
    } catch (error) {
      logError(logger, error, 'conversation_summary_unread');
      return null;
    }
  }

  /**
   * One step of the running summary: takes in the messages between its end and the stored start of the history, at most
   * SUMMARY_STEP_CHARS of them, and stores it. A stored summary this reader may not have, or that left out rows they may
   * read, is thrown away first and made again from the oldest message. The rows are read as for the history, after the
   * claim, so what is forgotten meanwhile ends it. Not written when another question is writing it, the writer fails now or
   * failed within SUMMARY_RETRY_MS, or a message it covers was forgotten. Never rejects.
   */
  async fill(key: WindowKey, write: SummaryWriter): Promise<void> {
    const { store, clock, logger } = this.options;
    const { chatId, conversationId } = key;
    let claim: SummaryClaim | null = null;
    let next: ConversationSummary | null = null;
    let stored = false;
    let taken = 0;
    try {
      if (this.heldBack(key)) return;
      // One lookup decides whom the summary is for and which rows go in.
      const reader = await this.options.reader(key);
      if (reader === null) return;
      const view = reader.rank;
      const before = await store.conversationSummary(chatId, conversationId);
      const at = clock();
      claim = await store.claimSummary(chatId, conversationId, { at, staleBefore: new Date(at.getTime() - SUMMARY_CLAIM_MS), discard: before !== null && summaryFor(before, view) === null });
      if (claim === null) return;
      const { start } = claim;
      const earlier = summaryFor(claim.summary, view);
      if (earlier !== null && reachesStart(earlier, start)) {
        next = earlier;
      } else {
        const { rows, ...result } = planStep(earlier, await reader.rows(earlier?.to.date ?? new Date(0), SUMMARY_STEP_ROWS), start, view);
        taken = rows.length;
        const { text, sent } = await this.written(earlier?.text ?? null, rows, write);
        if (sent && text === null) this.holdBack(key);
        if (rows.length === 0 || text !== null) next = { ...result, text, rank: text === null ? 'member' : result.rank };
      }
    } catch (error) {
      logError(logger, error, 'conversation_summary_not_filled');
      next = null;
    }
    if (claim === null) return;
    try {
      stored = await store.settleSummary(chatId, conversationId, claim.epoch, next);
    } catch (error) {
      logError(logger, error, 'conversation_summary_not_stored');
    }
    logger.info({ event: 'conversation_summary', rows: taken, outcome: next === null ? 'failed' : stored ? 'stored' : 'overtaken' }, 'conversation summary step ended');
  }

  /** The text of the summary with these rows added, the one so far when there are none. */
  private async written(earlier: string | null, rows: readonly ChatContextRow[], write: SummaryWriter): Promise<WrittenSummary> {
    if (rows.length === 0) return { text: earlier, sent: false };
    return write(earlier, await this.options.toLines(rows.map((row) => ({ ...row, text: truncate(row.text, SUMMARY_STEP_CHARS) }))));
  }

  private heldBack(key: WindowKey): boolean {
    const failedAt = this.failures.get(conversationOf(key));
    return failedAt !== undefined && this.options.clock().getTime() - failedAt < SUMMARY_RETRY_MS;
  }

  private holdBack(key: WindowKey): void {
    const now = this.options.clock().getTime();
    for (const [conversation, failedAt] of this.failures) if (now - failedAt >= SUMMARY_RETRY_MS) this.failures.delete(conversation);
    this.failures.set(conversationOf(key), now);
  }
}
