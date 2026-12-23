import type Anthropic from '@anthropic-ai/sdk';
import { berlinDateTime } from '../clock';
import type { ChatRowCursor } from '../store/types';
import { HISTORY_KEPT_TOKENS, HISTORY_MAX_ROWS, HISTORY_QUIET_MS, HISTORY_WARM_TOKENS } from './constants';
import { contextLine, type ContextLine } from './lines';

// The history of a private conversation as the messages of the request. The next turn sends the same bytes again and
// reads them from the prompt cache, so nothing here depends on the current time, on the state of a card or on a reaction:
// those stand in `stateLines`, beside the question.

/** The history's line for a confirmation card, whose text and state change after it was sent. */
const CARD_STUB = '[card]';
/** What the time and the card stub of an earlier answer look like at the start of a new one that copies them. */
const COPIED_MARK = /^\s*\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\][ \t]*(?:\[card\])?\s*/;
/** The most characters of an answer that names the one a reaction is on. */
const REACTED_MAX_CHARS = 120;

/** Before every message id of the same moment. */
const LOWEST_ID = -2147483648;

/** A cheap estimate of the tokens of a text: 2 characters a token in Cyrillic, 3 in anything else. */
export function estimateTokens(text: string): number {
  const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  return Math.ceil(cyrillic / 2 + (text.length - cyrillic) / 3);
}

/** One row as it stands in the history. A person's carries the sender, one of the bot's only its time: the role says whose it is. */
function historyText(line: ContextLine, askerId?: number): string {
  if (!line.bot) return contextLine(line, askerId).trimEnd();
  return `[${berlinDateTime(line.date)}] ${line.card ? CARD_STUB : line.text.trimEnd()}`;
}

/** The lines beside the question: every card of the history with its text and state by now, and every answer the person reacted to. */
export function stateLines(lines: readonly ContextLine[]): string[] {
  return lines.flatMap((line) => {
    if (line.card) return [contextLine(line)];
    if (line.reaction === undefined) return [];
    return [contextLine({ ...line, text: line.text.length > REACTED_MAX_CHARS ? `${line.text.slice(0, REACTED_MAX_CHARS)}...` : line.text })];
  });
}

/** What one row costs a request: its line in the history and, for a card or a reaction, the one beside the question. */
const rowTokens = (line: ContextLine): number => estimateTokens(historyText(line)) + stateLines([line]).reduce((sum, text) => sum + estimateTokens(text), 0);

export const historyTokens = (lines: readonly ContextLine[]): number => lines.reduce((sum, line) => sum + rowTokens(line), 0);

const cursorOf = (line: ContextLine): ChatRowCursor => ({ date: line.date, messageId: line.messageId });
const isBefore = (line: ContextLine, mark: ChatRowCursor): boolean =>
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
  const tokens = historyTokens(kept);
  const over = tokens > HISTORY_WARM_TOKENS || kept.length > HISTORY_MAX_ROWS || (cold && tokens > HISTORY_KEPT_TOKENS);
  const cut = over ? cutAt(kept) : 0;
  if (cut === 0) return { history: kept, left: lines.slice(0, from), start: mark ?? { date: since, messageId: LOWEST_ID }, moved: false };
  return { history: kept.slice(cut), left: lines.slice(0, from + cut), start: cursorOf(kept[cut]!), moved: true };
}

/**
 * The first row kept by a cut: the earliest message of the person from which the rest fits HISTORY_KEPT_TOKENS, else
 * their last message, so a question never loses its answer. Only when what followed that one passes the warm limit by
 * itself, as months of briefs nobody wrote back to, does it fall on a row of the bot.
 */
function cutAt(kept: readonly ContextLine[]): number {
  let person: number | undefined;
  let any = kept.length - 1;
  let size = 0;
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    const line = kept[index]!;
    size += rowTokens(line);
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
 * which also makes the first message the user's when the first row is the bot's. Nothing for no rows.
 */
export function historyMessages(lines: readonly ContextLine[], intro: string, askerId?: number): HistoryMessage[] {
  if (lines.length === 0) return [];
  const messages: HistoryMessage[] = [{ role: 'user', content: [{ type: 'text', text: intro }] }];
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
 * The history with the blocks of this turn after it, joined to its last message when that is the person's. Its last block
 * carries `mark`, and so does the block the history ended with one question ago: the API finds an earlier cache entry only
 * within 20 blocks of a mark, and briefs, reminders and posts can put more than that between two questions. `unmark`
 * takes the marks off again.
 */
export function withQuestion(history: readonly HistoryMessage[], question: Anthropic.ContentBlockParam[], mark: Anthropic.CacheControlEphemeral): { messages: Anthropic.MessageParam[]; unmark: () => void } {
  const earlier = history.map(({ role, content }) => ({ role, content: content.map((block) => ({ ...block })) }));
  const marked = [previousEnd(earlier), earlier.at(-1)?.content.at(-1)].filter((block) => block !== undefined);
  for (const block of marked) block.cache_control = mark;
  const last = earlier.at(-1);
  return {
    messages: last?.role === 'user' ? [...earlier.slice(0, -1), { role: 'user', content: [...last.content, ...question] }] : [...earlier, { role: 'user', content: question }],
    unmark: () => {
      for (const block of marked) delete block.cache_control;
    },
  };
}

/** The block right before the person's last message, where the history of the turn that answered it ended; none when only the opening line stands there. */
function previousEnd(messages: readonly HistoryMessage[]): Anthropic.TextBlockParam | undefined {
  const index = messages.findLastIndex(({ role }) => role === 'user');
  const before = messages[index]?.content.at(-2);
  if (before !== undefined) return index === 0 && messages[0]!.content.length === 2 ? undefined : before;
  return messages[index - 1]?.content.at(-1);
}

/** An answer without the time or the card stub it copied from the earlier answers. */
export const withoutCopiedMark = (answer: string): string => answer.replace(COPIED_MARK, '');
