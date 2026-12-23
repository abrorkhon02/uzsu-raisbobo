import { parseAnswer, wholeText, type AnswerParts, type AnswerSource, type AnswerTier } from '../format/answer';
import { filterMarkdownLinks, type LinkPolicy } from '../format/links';
import { storedSources } from '../format/sources';
import { errorSummary, type Logger } from '../logger';
import type { AnswerRow, ChatMemory } from '../memory/chatMemory';
import type { PageButton } from '../format/deliver';
import { needsPage, newPageId, pastPageLength } from '../pages/answerPages';
import { isLong } from '../pages/wholeAnswers';
import type { AnswerRank, PageOrigin, Store, StoredSource } from '../store/types';
import { firstPart } from '../summaries/summaryPage';
import { truncate } from '../text';

// The one owner of what is kept of an answer: the page a long answer is stored
// as, and the bot's answer rows with their rank and page id. Telegram (private
// chats and groups), the web chat and a post into a group all go through it.
// It also owns the rule of a chat summary, and of an answer drawn from one:
// the text stands on its page only, and its row holds a neutral line.

/** The longest question stored with a page. */
const PAGE_QUESTION_CHARS = 300;

export interface KeepDeps {
  store: Pick<Store, 'createAnswerPage'>;
  /** Absent keeps no rows: a post into a group leaves no copy in that group's memory. */
  memory?: Pick<ChatMemory, 'recordAnswer'>;
  logger: Logger;
  clock: () => Date;
}

/** Where and for whom a long answer is stored as a page. */
export interface KeepPage {
  /** The whole model answer; the link rule runs on it before anything is stored. */
  markdown: string;
  links: LinkPolicy;
  chatId: number;
  askerId: number;
  threadId: number | null;
  /** The conversation the answer is given in; absent for the main chat and groups. */
  conversationId?: string;
  /**
   * Set for an answer given in the Mini App outside a thread. A row there holds what its reader sees, so that Rais
   * remembers it: a separate chat shows every answer whole and stores no page, the main chat stores one only for an
   * answer it shows in part. An answer drawn from other chats or from the page of a group is the exception in both: what
   * is long of it stands on a page, which closes with them, and never in the row.
   */
  app?: 'main' | 'chat';
  /** Set when `markdown` is the text of a row that holds an answer whole: `firstPart` stands for it, as in the Mini App. */
  unsplit?: true;
  /** True only for the page Post to chat makes: it opens for the target group, not only its asker. */
  posted: boolean;
  question: string;
  /** The sources of a posted page, which has no row of its own to hold them; judged at every read. */
  sources?: readonly StoredSource[];
  /** The button for a page id, or null when none can be made, which stores no page. Absent: the page needs no button (the web chat). */
  link?: (id: string) => PageButton | null;
}

/** Marks a chat summary, or an answer drawn from a summary page. */
export interface KeepSummary {
  /** The neutral line its row holds in place of the text. */
  line: string;
  /** The summarised chats: the page opens only while its asker may summarise them all. */
  sourceChatIds: readonly number[];
}

/** Where the bot's answer rows go and which exchange they belong to. */
export type KeepRow = Pick<AnswerRow, 'chatId' | 'conversationId' | 'threadId' | 'chatTitle' | 'replyTo' | 'askerId'>;

export interface KeepInput {
  tier: AnswerTier;
  /** The access rank of the answer: the rank of every row and the tier a page requires. */
  rank: AnswerRank;
  /** The group whose page the answer was drawn from: its page and its rows are bound to it. */
  originChatId?: number;
  /** The chats whose files the answer was drawn from: its page and every row of it open only while their reader may read them all. A summary names its own. */
  sourceChatIds?: readonly number[];
  /** Null stores no page: a fixed line, a code answer, or pages turned off. */
  page: KeepPage | null;
  /** Always a page of its own, however short, and never a row with its text: without a page there is no row. */
  summary?: KeepSummary;
  /** The sources the answer may list (`chosenSources`), web results too when the sent text links them; kept with its last row, never with a summary's. Their marks are placed in the Markdown the answer is shown as (`placedMarks`). */
  sources?: readonly AnswerSource[];
  /** The rows hold that Markdown, so their text has marks too; a Telegram row holds plain text and has none. */
  markdownRows?: true;
  /** Null records no rows. */
  row: KeepRow | null;
}

export interface KeptPage {
  id: string;
  /** The summary to show in place of the whole answer, after the link rule for text outside Telegram. */
  summary: string;
  /** The same summary as the model wrote it, for Telegram, where the delivery applies Telegram's own link rule. */
  telegramSummary: string;
  button?: PageButton;
}

/** What one message of an answer carried besides its text. */
export interface RowCarries {
  /** The page button. */
  page: boolean;
  /** The answer's sources, which stand under its last message. */
  sources: boolean;
}

export interface KeptAnswer {
  /** The stored page, or null when the answer stays whole: it is short, no link can be made, or the store failed. */
  page: KeptPage | null;
  /**
   * Records one message the answer was sent as, with the answer's rank, and the page id and the sources when that message
   * `carries` them. Rows hold only the text shown, never the page's details, so the page's deletion stays a
   * deletion. Of a summary only the message that carries the page gets a row, and the row holds its neutral line whatever
   * `text` is. Never throws.
   */
  record(messageId: number, text: string, carries: RowCarries): Promise<void>;
  /** Whether the message that carries the page gets a row from `record`. */
  rowKept: boolean;
}

/**
 * Stores a long answer as a page, after the link rule, and returns the summary to show and the recorder of the
 * answer's rows. A page that cannot be linked or stored leaves the answer whole. Logs the page id, never the
 * question or the answer.
 */
export async function keepAnswer(deps: KeepDeps, input: KeepInput): Promise<KeptAnswer> {
  const page = input.page === null ? null : await storePage(deps, input.page, input);
  const { row, summary, originChatId } = input;
  const sourceChatIds = summary?.sourceChatIds ?? input.sourceChatIds ?? [];
  return {
    page,
    rowKept: row !== null && deps.memory !== undefined && (summary === undefined || page !== null),
    record: async (messageId, text, carries) => {
      if (row === null || deps.memory === undefined) return;
      if (summary !== undefined && (page === null || !carries.page)) return;
      await deps.memory.recordAnswer({
        ...row,
        messageId,
        text: summary === undefined ? text : summary.line,
        tier: input.tier,
        rank: input.rank,
        ...(carries.page && page !== null ? { pageId: page.id } : {}),
        ...(originChatId === undefined ? {} : { originChatId }),
        ...(sourceChatIds.length === 0 ? {} : { sourceChatIds }),
        ...(carries.sources && summary === undefined && input.sources !== undefined && input.sources.length > 0 ? { sources: storedSources(input.sources, { row: input.markdownRows === true ? text : undefined, page: carries.page && page !== null }) } : {}),
      });
    },
  };
}

/** Whether an answer that is no summary is stored as a page; `closes` when what it was drawn from can close to its reader. */
function getsPage(app: KeepPage['app'], closes: boolean, { summary, details }: AnswerParts, markdown: string): boolean {
  if (app === undefined) return needsPage(summary, details);
  if (closes) return needsPage(summary, details) || (details !== null && isLong(markdown));
  return app === 'main' && pastPageLength(summary, details) && isLong(markdown);
}

async function storePage(deps: KeepDeps, page: KeepPage, { tier, rank, summary, originChatId, sourceChatIds = [] }: KeepInput): Promise<KeptPage | null> {
  const filtered = filterMarkdownLinks(page.markdown, page.links);
  const full = parseAnswer(filtered, tier, Infinity);
  const markdown = wholeText(full);
  const closes = originChatId !== undefined || sourceChatIds.length > 0;
  if (summary === undefined ? !getsPage(page.app, closes, full, markdown) : summary.sourceChatIds.length === 0) return null;
  const origin: PageOrigin =
    summary !== undefined ? { kind: 'summary', sourceChatIds: summary.sourceChatIds } : sourceChatIds.length === 0 ? {} : { sourceChatIds };
  const id = newPageId();
  const button = page.link?.(id);
  if (button === null) {
    deps.logger.info({ event: 'answer_page_fallback', reason: 'no_link' }, 'answer page not linked, answer sent whole');
    return null;
  }
  try {
    await deps.store.createAnswerPage({
      id,
      chatId: page.chatId,
      askerId: page.askerId,
      threadId: page.threadId,
      ...(page.conversationId === undefined ? {} : { conversationId: page.conversationId }),
      requiredTier: rank,
      posted: page.posted,
      question: truncate(page.question, PAGE_QUESTION_CHARS),
      markdown,
      ...(page.sources === undefined || page.sources.length === 0 ? {} : { sources: page.sources }),
      ...origin,
      ...(originChatId === undefined ? {} : { originChatId }),
      createdAt: deps.clock(),
    });
  } catch (error) {
    deps.logger.warn({ event: 'answer_page_fallback', reason: 'store_failed', err: errorSummary(error) }, 'answer page not stored, answer sent whole');
    return null;
  }
  deps.logger.info({ event: 'answer_page_created', pageId: id }, 'answer page created');
  // A chat summary and an unsplit answer are shown by the first part of the whole text; Telegram gets its links by its own rule when it is sent.
  const shown = (answer: AnswerParts, text: string): string => (summary !== undefined ? firstPart(wholeText(answer)) : page.unsplit === true ? firstPart(text) : answer.summary);
  return { id, summary: shown(full, filtered), telegramSummary: shown(parseAnswer(page.markdown, tier, Infinity), page.markdown), ...(button === undefined ? {} : { button }) };
}
