import { parseAnswer, type AnswerTier } from '../format/answer';
import { filterMarkdownLinks, type LinkPolicy } from '../format/links';
import { errorSummary, type Logger } from '../logger';
import type { AnswerRow, ChatMemory } from '../memory/chatMemory';
import type { PageButton } from '../format/deliver';
import { needsPage, newPageId } from '../pages/answerPages';
import type { AnswerRank, Store } from '../store/types';
import { truncate } from '../text';

// The one owner of what is kept of an answer: the page a long answer is stored
// as, and the bot's answer rows with their rank and page id. Telegram (private
// chats and groups), the web chat and a post into a group all go through it.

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
  /** True only for the page Post to chat makes: it opens for the target group, not only its asker. */
  posted: boolean;
  question: string;
  /** The chats whose files the answer was drawn from: the page opens only while its reader may read them all. */
  sourceChatIds?: readonly number[];
  /** The button for a page id, or null when none can be made, which stores no page. Absent: the page needs no button (the web chat). */
  link?: (id: string) => PageButton | null;
}

/** Where the bot's answer rows go and which exchange they belong to. */
export type KeepRow = Pick<AnswerRow, 'chatId' | 'conversationId' | 'threadId' | 'chatTitle' | 'replyTo' | 'askerId'>;

export interface KeepInput {
  tier: AnswerTier;
  /** The access rank of the answer: the rank of every row and the tier a page requires. */
  rank: AnswerRank;
  /** Null stores no page: a fixed line, a code answer, or pages turned off. */
  page: KeepPage | null;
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

export interface KeptAnswer {
  /** The stored page, or null when the answer stays whole: it is short, no link can be made, or the store failed. */
  page: KeptPage | null;
  /**
   * Records one message the answer was sent as, with the answer's rank; the message that carried the page button also
   * carries the page id. Rows hold only the text shown, never the page's details, so the page's deletion stays a
   * deletion. Never throws.
   */
  record(messageId: number, text: string, carriesPage: boolean): Promise<void>;
}

/**
 * Stores a long answer as a page, after the link rule, and returns the summary to show and the recorder of the
 * answer's rows. A page that cannot be linked or stored leaves the answer whole. Logs the page id, never the
 * question or the answer.
 */
export async function keepAnswer(deps: KeepDeps, input: KeepInput): Promise<KeptAnswer> {
  const page = input.page === null ? null : await storePage(deps, input.page, input.tier, input.rank);
  const { row } = input;
  return {
    page,
    record: async (messageId, text, carriesPage) => {
      if (row === null || deps.memory === undefined) return;
      await deps.memory.recordAnswer({
        ...row,
        messageId,
        text,
        tier: input.tier,
        rank: input.rank,
        ...(carriesPage && page !== null ? { pageId: page.id } : {}),
      });
    },
  };
}

async function storePage(deps: KeepDeps, page: KeepPage, tier: AnswerTier, rank: AnswerRank): Promise<KeptPage | null> {
  const full = parseAnswer(filterMarkdownLinks(page.markdown, page.links), tier, Infinity);
  if (full.details === null || !needsPage(full.summary, full.details)) return null;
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
      markdown: `${full.summary}\n\n${full.details}`,
      ...(page.sourceChatIds === undefined || page.sourceChatIds.length === 0 ? {} : { sourceChatIds: page.sourceChatIds }),
      createdAt: deps.clock(),
    });
  } catch (error) {
    deps.logger.warn({ event: 'answer_page_fallback', reason: 'store_failed', err: errorSummary(error) }, 'answer page not stored, answer sent whole');
    return null;
  }
  deps.logger.info({ event: 'answer_page_created', pageId: id }, 'answer page created');
  return { id, summary: full.summary, telegramSummary: parseAnswer(page.markdown, tier, Infinity).summary, ...(button === undefined ? {} : { button }) };
}
