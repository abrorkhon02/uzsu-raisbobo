import type { Access } from '../access';
import { errorSummary, type Logger } from '../logger';
import { rowOrigins, type ChatMemory } from '../memory/chatMemory';
import { pageExpired } from '../pages/answerPages';
import { judgePage, newDecision, originsJudge, type Decision, type PageVerdict } from '../pages/pageAccess';
import type { AnswerPage, ChatContextRow, Store } from '../store/types';
import { firstPart, isSummaryLine } from './summaryPage';

export interface SummaryRowDeps {
  access: Access;
  memory: Pick<ChatMemory, 'readsOn'>;
  store: Pick<Store, 'listSummaryPages' | 'listAnswerPages'>;
  logger: Logger;
}

/** What a row says of its page and of the chats its answer was drawn from. */
export type PagedRow = Pick<ChatContextRow, 'messageId' | 'bot' | 'pageId' | 'text' | 'rank' | 'originChatId' | 'sourceChatIds' | 'quoted'>;

/** What a reader sees of a summary row: the first part of its page, or nothing of it when the page does not open or could not be judged. */
export type SummaryRowPart = { state: 'open'; firstPart: string } | { state: 'closed' | 'unknown' };

/** What a read of a history shows of the rows that have a page, by message id. */
export interface RowParts {
  summaries: Map<number, SummaryRowPart>;
  /** The whole text of every page that opens; how much of it a row shows is decided by `answerShapes`. */
  whole: Map<number, string>;
  /** The rows whose page or own text may be open or closed: a lookup behind it failed just now. */
  unproven: Set<number>;
  /**
   * The rows, a summary's aside, whose answer was drawn from chats that are not proven open to this reader now: neither
   * their text nor anything made of it is shown.
   */
  shut: Map<number, 'closed' | 'unknown'>;
  /** The questions whose quote is of an answer that is not proven open to this reader now. */
  shutQuotes: Set<number>;
}

/**
 * What a history shows this reader of the rows that have a page or were drawn from other chats, by message id: the first part of every chat summary,
 * whose row holds a neutral line only, and the whole text of every page that opens. The text comes from the page on every
 * read, under the page's own rule on fresh lookups. All pages of one read are one decision, the caller's own when
 * it gives one: each chat is asked of Telegram at most once, and pages with the same gate are judged once. A page that is gone gives nothing; a failed check
 * and a failed read of the pages leave their rows unproven. Neither is an error. The text of a row and a quote of it go by the chats of the row itself, page or not.
 */
export async function pagedRowParts(deps: SummaryRowDeps, userId: number, rows: readonly PagedRow[], now: () => Date, decision: Decision = newDecision(deps)): Promise<RowParts> {
  const pages = await openPages(deps, userId, rows, now, (ids) => deps.store.listAnswerPages(ids, userId), decision);
  const whole = new Map<number, string>();
  const unproven = new Set<number>();
  for (const { messageId, bot, pageId } of rows) {
    const page = bot && pageId !== undefined ? pages.open.get(pageId) : undefined;
    if (page !== undefined) whole.set(messageId, page.markdown);
    if (bot && pageId !== undefined && pages.unproven.has(pageId)) unproven.add(messageId);
  }
  const summaries = partsOf(rows, pages);
  const judge = originsJudge(() => decision, userId);
  const shut = new Map<number, 'closed' | 'unknown'>();
  const shutQuotes = new Set<number>();
  await Promise.all(
    rows.map(async (row) => {
      const { messageId, bot, quoted } = row;
      // The row of a summary holds a neutral line, and its page has judged it already.
      const verdict = bot && !summaries.has(messageId) ? await judge(rowOrigins(row)) : 'open';
      if (verdict !== 'open') {
        shut.set(messageId, verdict);
        whole.delete(messageId);
      }
      const quote = quoted === undefined ? 'open' : await judge(rowOrigins(quoted));
      if (quote !== 'open') shutQuotes.add(messageId);
      if (verdict === 'unknown' || quote === 'unknown') unproven.add(messageId);
      else if (verdict === 'closed') unproven.delete(messageId);
    }),
  );
  return { summaries, whole, unproven, shut, shutQuotes };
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
  decision: Decision = newDecision(deps),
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
  const judge = pageJudge(decision, userId);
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
function pageJudge({ access, reads }: Decision, userId: number): (page: AnswerPage) => Promise<PageVerdict> {
  const judged = new Map<string, Promise<PageVerdict>>();
  return (page) => {
    const gate = JSON.stringify([page.kind, page.chatId, page.askerId, page.requiredTier, page.posted, page.sourceChatIds, page.originChatId]);
    const verdict = judged.get(gate) ?? judgePage(access, userId, page, reads);
    judged.set(gate, verdict);
    return verdict;
  };
}
