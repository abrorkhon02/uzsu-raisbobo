import type { Access } from '../access';
import { errorSummary, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import { pageExpired } from '../pages/answerPages';
import { judgePage, newDecision, type PageVerdict } from '../pages/pageAccess';
import type { AnswerPage, ChatContextRow, Store } from '../store/types';
import { firstPart, isSummaryLine } from './summaryPage';

export interface SummaryRowDeps {
  access: Access;
  memory: Pick<ChatMemory, 'readsOn'>;
  store: Pick<Store, 'listSummaryPages' | 'listAnswerPages'>;
  logger: Logger;
}

/** What a row says of its page. */
export type PagedRow = Pick<ChatContextRow, 'messageId' | 'bot' | 'pageId' | 'text'>;

/** What a reader sees of a summary row: the first part of its page, or nothing of it when the page does not open or could not be judged. */
export type SummaryRowPart = { state: 'open'; firstPart: string } | { state: 'closed' | 'unknown' };

/** What a read of a history shows of the rows that have a page, by message id. */
export interface RowParts {
  summaries: Map<number, SummaryRowPart>;
  /** The whole text of every page that opens, in a thread only. */
  whole: Map<number, string>;
  /** The rows whose page may be open or closed: a lookup behind it failed just now. */
  unproven: Set<number>;
}

/**
 * What a chat history shows this reader of the rows whose page is a chat summary, by message id; rows of other answers
 * are not in the result. The rows hold a neutral line only, so the text comes from the page on every read, under the
 * page's own rule on fresh lookups. All pages of one read are one decision: each chat is asked of Telegram at most once,
 * and pages with the same gate are judged once. A page that is gone is a closed row; a failed check and a failed read of the
 * pages leave their rows unproven. Neither is an error.
 */
export async function summaryRowParts(deps: SummaryRowDeps, userId: number, rows: readonly PagedRow[], now: () => Date): Promise<RowParts> {
  const pages = await openPages(deps, userId, rows, now, (ids) => deps.store.listSummaryPages(ids));
  const summaries = partsOf(rows, pages);
  // Outside a thread nothing shown of an ordinary answer depends on its page.
  return { summaries, whole: new Map(), unproven: new Set([...summaries].filter(([, part]) => part.state === 'unknown').map(([id]) => id)) };
}

/**
 * What the history of a thread shows this reader of the rows that have a page: the summary parts as above, and the whole
 * text of every page that opens, by message id. A row whose page does not open is not in `whole`.
 */
export async function threadRowParts(deps: SummaryRowDeps, userId: number, rows: readonly PagedRow[], now: () => Date): Promise<RowParts> {
  const pages = await openPages(deps, userId, rows, now, (ids) => deps.store.listAnswerPages(ids, userId));
  const whole = new Map<number, string>();
  const unproven = new Set<number>();
  for (const { messageId, bot, pageId } of rows) {
    const page = bot && pageId !== undefined ? pages.open.get(pageId) : undefined;
    if (page !== undefined) whole.set(messageId, page.markdown);
    if (bot && pageId !== undefined && pages.unproven.has(pageId)) unproven.add(messageId);
  }
  return { summaries: partsOf(rows, pages), whole, unproven };
}

function partsOf(rows: readonly PagedRow[], { known, open, unproven }: ReadPages): Map<number, SummaryRowPart> {
  const parts = new Map<number, SummaryRowPart>();
  for (const { messageId, bot, pageId, text } of rows) {
    if (!bot || pageId === undefined) continue;
    if (known.get(pageId)?.kind !== 'summary' && (known.has(pageId) || !isSummaryLine(text))) continue;
    const page = open.get(pageId);
    parts.set(messageId, page !== undefined ? { state: 'open', firstPart: firstPart(page.markdown) } : { state: unproven.has(pageId) ? 'unknown' : 'closed' });
  }
  return parts;
}

/** The summary pages these rows link to that open for this reader now. A failed read of the pages gives none. */
export async function openSummaryPages(deps: SummaryRowDeps, userId: number, rows: readonly ChatContextRow[], now: () => Date): Promise<{ open: ReadonlyMap<string, AnswerPage> }> {
  return openPages(deps, userId, rows, now, (ids) => deps.store.listSummaryPages(ids));
}

/** The pages of some rows: all that still exist, those that open for the reader now, and the ids that could not be read or judged. */
interface ReadPages {
  known: ReadonlyMap<string, AnswerPage>;
  open: ReadonlyMap<string, AnswerPage>;
  unproven: ReadonlySet<string>;
}

/** What `read` finds of the pages of these rows, judged for this reader now. */
async function openPages(
  deps: SummaryRowDeps,
  userId: number,
  rows: readonly PagedRow[],
  now: () => Date,
  read: (ids: readonly string[]) => Promise<AnswerPage[]>,
): Promise<ReadPages> {
  const ids = [...new Set(rows.flatMap((row) => (row.bot && row.pageId !== undefined ? [row.pageId] : [])))];
  if (ids.length === 0) return { known: new Map(), open: new Map(), unproven: new Set() };
  let pages: AnswerPage[] = [];
  try {
    pages = await read(ids);
  } catch (error) {
    deps.logger.warn({ event: 'summary_rows_failed', err: errorSummary(error) }, 'pages of a history not read');
    return { known: new Map(), open: new Map(), unproven: new Set(ids) };
  }
  const judge = pageJudge(deps, userId);
  const open = new Map<string, AnswerPage>();
  const unproven = new Set<string>();
  await Promise.all(
    pages.map(async (page) => {
      // Asked again after the check, which can take long enough for the page to pass its age.
      if (pageExpired(page, now())) return;
      const verdict = await judge(page);
      if (pageExpired(page, now())) return;
      if (verdict === 'open') open.set(page.id, page);
      else if (verdict === 'unknown') unproven.add(page.id);
    }),
  );
  return { known: new Map(pages.map((page) => [page.id, page])), open, unproven };
}

/** The page rule for one reader and one read, with every lookup shared between the pages. */
function pageJudge(deps: SummaryRowDeps, userId: number): (page: AnswerPage) => Promise<PageVerdict> {
  const { access, reads } = newDecision(deps);
  const judged = new Map<string, Promise<PageVerdict>>();
  return (page) => {
    const gate = JSON.stringify([page.kind, page.chatId, page.askerId, page.requiredTier, page.posted, page.sourceChatIds, page.originChatId]);
    const verdict = judged.get(gate) ?? judgePage(access, userId, page, reads);
    judged.set(gate, verdict);
    return verdict;
  };
}
