import type Anthropic from '@anthropic-ai/sdk';
import { berlinDateTime } from '../clock';
import type { ChatRowCursor } from '../store/types';
import { truncate } from '../text';
import { CARD_TOLD_MS, HISTORY_KEPT_TOKENS, HISTORY_MAX_ROWS, HISTORY_QUIET_MS, HISTORY_WARM_TOKENS } from './constants';
import { contextLine, type ContextLine } from './lines';

// The history of a private conversation as the messages of the request. The next turn sends the same bytes again and
// reads them from the prompt cache, so nothing here depends on the current time, on the state of a card or on a reaction:
// those stand in `stateLines`, beside the question.

/** The history's line for a confirmation card, whose text and state change after it was sent. */
const CARD_STUB = '[card]';
/** A time at the start of an answer, as an earlier answer carries it. One followed by a bracket is the text of a link. */
const LEADING_TIME = /^\s*\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\](?![([])\s*/;
const LEADING_CARD_STUB = /^\s*\[card\](?![([])\s*/;
/** The most characters of an answer that names the one a reaction is on. */
const REACTED_MAX_CHARS = 120;

/** Before every message id of the same moment. */
const LOWEST_ID = -2147483648;

/** A cheap estimate of the tokens of a text: 2 characters a token in Cyrillic, 3 in anything else. */
export function estimateTokens(text: string): number {
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  return Math.ceil(cyrillic / 2 + (text.length - cyrillic) / 3);
}

/**
 * One row as it stands in the history. A person's carries the sender, one of the bot's only its time: the role says whose
 * it is. A person's ends with a line break, since the API joins the blocks of a message without one and a row must start at the margin.
 */
function historyText(line: ContextLine, askerId?: number): string {
  if (!line.bot) return `${contextLine(line, askerId).trimEnd()}\n`;
  return `[${berlinDateTime(line.date)}] ${line.card ? CARD_STUB : line.text.trimEnd()}`;
}

/** Whether a card is still told beside the question: it waits, runs, or ended within CARD_TOLD_MS. An older one is only its stub. */
const cardTold = (line: ContextLine, now: Date): boolean =>
  line.cardState === 'pending' || line.cardState === 'running' || (line.cardEndedAt !== undefined && now.getTime() - line.cardEndedAt.getTime() <= CARD_TOLD_MS);

/** The lines beside the question: the open and the lately ended cards of the history with their text and state, and every answer the person reacted to. */
export function stateLines(lines: readonly ContextLine[], now: Date): string[] {
  return lines.flatMap((line) => {
    if (line.card) return cardTold(line, now) ? [contextLine(line)] : [];
    if (line.reaction === undefined) return [];
    return [contextLine({ ...line, text: truncate(line.text, REACTED_MAX_CHARS) })];
  });
}

/** What one row costs a request: its line in the history and, for a card or a reaction, the one beside the question. */
const rowTokens = (line: ContextLine, now: Date): number => estimateTokens(historyText(line)) + stateLines([line], now).reduce((sum, text) => sum + estimateTokens(text), 0);

export const historyTokens = (lines: readonly ContextLine[], now: Date): number => lines.reduce((sum, line) => sum + rowTokens(line, now), 0);

const cursorOf = (line: ContextLine): ChatRowCursor => ({ date: line.date, messageId: line.messageId });
/** Whether a message stands before a place in the order of the chat. */
export const isBefore = (line: ChatRowCursor, mark: ChatRowCursor): boolean =>
  line.date.getTime() < mark.date.getTime() || (line.date.getTime() === mark.date.getTime() && line.messageId < mark.messageId);

export interface HistoryCut {
  /** The rows sent word for word, oldest first. */
  history: ContextLine[];
  /** The rows before them, oldest first. */
  left: ContextLine[];
  /** Where the history starts; null while there is no row. A place, so it holds when its message is deleted. */
  start: ChatRowCursor | null;
  /** The history was cut in this turn. */
  moved: boolean;
}

/**
 * Splits the rows of a conversation, oldest first, at its start mark. The mark moves only when the history from it passes
 * HISTORY_WARM_TOKENS, or holds more than HISTORY_KEPT_TOKENS when nothing of it can be in the cache any more: the
 * person wrote nothing for HISTORY_QUIET_MS, or there is no mark yet. The bot's own messages in between, such as a
 * reminder, keep no cache alive. A first start that cuts nothing is the place `since` the rows were read from, not the first of
 * them: the message being answered is not among the rows and may be older than they are.
 */
export function cutHistory(lines: readonly ContextLine[], mark: ChatRowCursor | null, now: Date, since: Date): HistoryCut {
  const from = mark === null ? 0 : lines.filter((line) => isBefore(line, mark)).length;
  const kept = lines.slice(from);
  if (kept.length === 0) return { history: [], left: lines.slice(), start: mark, moved: false };
  const lastWritten = kept.findLast((line) => !line.bot);
  const cold = mark === null || lastWritten === undefined || now.getTime() - lastWritten.date.getTime() > HISTORY_QUIET_MS;
  const tokens = historyTokens(kept, now);
  const over = tokens > HISTORY_WARM_TOKENS || kept.length > HISTORY_MAX_ROWS || (cold && tokens > HISTORY_KEPT_TOKENS);
  const cut = over ? cutAt(kept, now) : 0;
  if (cut === 0) return { history: kept, left: lines.slice(0, from), start: mark ?? { date: since, messageId: LOWEST_ID }, moved: false };
  return { history: kept.slice(cut), left: lines.slice(0, from + cut), start: cursorOf(kept[cut]!), moved: true };
}

/** How many of the oldest rows a turn that can not read the cache leaves out. */
export const uncachedCut = (history: readonly ContextLine[], now: Date): number => (historyTokens(history, now) > HISTORY_KEPT_TOKENS ? cutAt(history, now) : 0);

/**
 * The first row kept by a cut: the earliest message of the person from which the rest fits HISTORY_KEPT_TOKENS, else
 * their last message, so a question never loses its answer. Only when what followed that one passes the warm limit by
 * itself, as months of briefs nobody wrote back to, does it fall on a row of the bot.
 */
function cutAt(kept: readonly ContextLine[], now: Date): number {
  let person: number | undefined;
  let any = kept.length - 1;
  let size = 0;
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    const line = kept[index]!;
    size += rowTokens(line, now);
    if (size <= HISTORY_KEPT_TOKENS) any = index;
    else if (person !== undefined) break;
    if (line.bot) continue;
    if (size <= HISTORY_KEPT_TOKENS) person = index;
    else if (size <= HISTORY_WARM_TOKENS && kept.length - index <= HISTORY_MAX_ROWS) return index;
    else break;
  }
  return person ?? any;
}

/** One message of the history, a text block a row. */
export interface HistoryMessage {
  role: 'user' | 'assistant';
  content: Anthropic.TextBlockParam[];
}

/**
 * The history as messages of the request, oldest first: the person's rows as the user, the bot's as the assistant, one
 * text block a row and neighbours of one role in one message, so a later row only ever adds blocks. `intro` opens it,
 * which also makes the first message the user's when the first row is the bot's. Every block of the user ends with a line break.
 * `earlier`, the summary of what stood before the rows, comes ahead of `intro`. Nothing for no rows and no summary.
 */
export function historyMessages(lines: readonly ContextLine[], intro: string, askerId?: number, earlier: string | null = null): HistoryMessage[] {
  const opening = [...(earlier === null ? [] : [earlier]), ...(lines.length === 0 ? [] : [intro])];
  if (opening.length === 0) return [];
  const messages: HistoryMessage[] = [{ role: 'user', content: opening.map((text) => ({ type: 'text', text: `${text}\n` })) }];
  for (const line of lines) {
    const role = line.bot ? 'assistant' : 'user';
    const block: Anthropic.TextBlockParam = { type: 'text', text: historyText(line, askerId) };
    const last = messages.at(-1)!;
    if (last.role === role) last.content.push(block);
    else messages.push({ role, content: [block] });
  }
  return messages;
}

/**
 * The messages of one request: the history, the blocks of this turn's `question`, joined to the history's last message when that is
 * the person's, and the `rounds` of the turn so far. With a `mark` the last block of the history carries it, and so does the block
 * the history ended with one question ago: the API finds an earlier cache entry only within 20 blocks of a mark, and
 * briefs, reminders and posts can put more than that between two questions. The history itself is never changed.
 */
export function requestMessages(
  history: readonly HistoryMessage[],
  question: readonly Anthropic.ContentBlockParam[],
  rounds: readonly Anthropic.MessageParam[],
  mark: Anthropic.CacheControlEphemeral | null,
): Anthropic.MessageParam[] {
  const marked = new Set(mark === null ? [] : [previousEnd(history), history.at(-1)?.content.at(-1)]);
  const earlier = history.map(({ role, content }) => ({ role, content: content.map((block) => (marked.has(block) ? { ...block, cache_control: mark } : block)) }));
  const last = earlier.at(-1);
  const asked: Anthropic.MessageParam[] =
    last?.role === 'user' ? [...earlier.slice(0, -1), { role: 'user', content: [...last.content, ...question] }] : [...earlier, { role: 'user', content: [...question] }];
  return [...asked, ...rounds];
}

/**
 * The block before the person's last run of messages, where the history of the turn that answered the run ended; none when
 * only the opening line stands there. Not the block before the last message: a run can be longer than the 20 blocks.
 */
const previousEnd = (messages: readonly HistoryMessage[]): Anthropic.TextBlockParam | undefined => messages[messages.findLastIndex(({ role }) => role === 'user') - 1]?.content.at(-1);

/**
 * An answer without the time or the bare card stub it copied from the earlier answers. Only a time the model was given
 * as that of a message, one of `times`, is a copy; any other is the answer's own.
 */
export function withoutCopiedMark(answer: string, times: ReadonlySet<string>): string {
  const time = LEADING_TIME.exec(answer);
  const rest = time !== null && times.has(time[1]!) ? answer.slice(time[0].length) : answer;
  return rest.replace(LEADING_CARD_STUB, '');
}
