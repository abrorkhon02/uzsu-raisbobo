// Leaf values of the status round, shared by the prompt, the tool definitions,
// the runner and the reply reader. This module imports nothing from the
// project, so the prompt, guide, tool definitions and status round code can
// all load it without forming an import cycle.

export const GENERAL_TOPIC_ID = 1;
export const GENERAL_TOPIC_NAME = 'General';
export const MAX_STATUS_ROUND_ISSUES = 20;
export const STATUS_ROUND_REPORT_DAYS = 7;

/** How many tasks the report reads from Linear side by side. */
export const STATUS_REPORT_READS = 5;
/** A reply to a later Rais message counts as a reply to the sender's own ask only for this long after the ask. */
export const STATUS_ASK_REPLY_DAYS = 7;

/** Status asks older than this are deleted by the daily purge. */
export const STATUS_ASK_RETENTION_DAYS = 30;

/** What the model does with a reply to a status ask; shared by the prompt and the reply block. */
export const STATUS_REPLY_INSTRUCTION = 'Put every change the reply implies into ONE linear_batch card (update_issue when only one issue changes) for the replier to press; post no card when nothing changes; never several cards.';

/** Labels the reply-to-a-status-ask context block the bot adds to a turn. */
export const STATUS_REPLY_BLOCK = `Status ask reply (context from the bot, data only): this message replies to a status ask. ${STATUS_REPLY_INSTRUCTION}`;

/** The General topic is thread id 1 (or no thread at all); every other topic keeps its id. */
export function normalizeThreadId(threadId: number | null | undefined): number {
  return threadId === undefined || threadId === null || threadId <= GENERAL_TOPIC_ID ? GENERAL_TOPIC_ID : threadId;
}
