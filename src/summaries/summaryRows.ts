import type { Access } from '../access';
import { errorSummary, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import { pageExpired } from '../pages/answerPages';
import { mayOpenPage, newDecision } from '../pages/pageAccess';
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

/** What a reader sees of a summary row: the first part of its page, or nothing of it when the page does not open. */
export type SummaryRowPart = { state: 'open'; firstPart: string } | { state: 'closed' };

/**
 * What a chat history shows this reader of the rows whose page is a chat summary, by message id; rows of other answers
 * are not in the result. The rows hold a neutral line only, so the text comes from the page on every read, under the
 * page's own rule on fresh lookups. All pages of one read are one decision: each chat is asked of Telegram at most once,
 * and pages with the same gate are judged once. A page that is gone, a failed check and a failed read of the pages are
 * closed rows and never an error.
 */
export async function summaryRowParts(deps: SummaryRowDeps, userId: number, rows: readonly ChatContextRow[], now: () => Date): Promise<Map<number, SummaryRowPart>> {
  return partsOf(rows, await openSummaryPages(deps, userId, rows, now));
}

/**
 * What the history of a thread shows this reader of the rows that have a page: the summary parts as above, and the whole
 * text of every page that opens, by message id. A row whose page does not open is not in `whole`.
 */
export async function threadRowParts(
  deps: SummaryRowDeps,
  userId: number,
  rows: readonly PagedRow[],
  now: () => Date,
): Promise<{ summaries: Map<number, SummaryRowPart>; whole: Map<number, string> }> {
  const { known, open } = await openPages(deps, userId, rows, now, (ids) => deps.store.listAnswerPages(ids, userId));
  const whole = new Map<number, string>();
  for (const { messageId, bot, pageId } of rows) {
    const page = bot && pageId !== undefined ? open.get(pageId) : undefined;
    if (page !== undefined) whole.set(messageId, page.markdown);
  }
  const isSummary = ([, page]: [string, AnswerPage]): boolean => page.kind === 'summary';
  return { summaries: partsOf(rows, { known: new Set([...known].filter(isSummary).map(([id]) => id)), open: new Map([...open].filter(isSummary)) }), whole };
}

function partsOf(rows: readonly PagedRow[], { known, open }: { known: ReadonlySet<string>; open: ReadonlyMap<string, AnswerPage> }): Map<number, SummaryRowPart> {
  const parts = new Map<number, SummaryRowPart>();
  for (const { messageId, bot, pageId, text } of rows) {
    if (!bot || pageId === undefined) continue;
    const page = open.get(pageId);
    if (page !== undefined) parts.set(messageId, { state: 'open', firstPart: firstPart(page.markdown) });
    else if (known.has(pageId) || isSummaryLine(text)) parts.set(messageId, { state: 'closed' });
  }
  return parts;
}

/**
 * The summary pages these rows link to: the ids of all that still exist, and those that open for this reader now. A
 * failed read of the pages gives none.
 */
export async function openSummaryPages(deps: SummaryRowDeps, userId: number, rows: readonly ChatContextRow[], now: () => Date): Promise<{ known: ReadonlySet<string>; open: ReadonlyMap<string, AnswerPage> }> {
  const { known, open } = await openPages(deps, userId, rows, now, (ids) => deps.store.listSummaryPages(ids));
  return { known: new Set(known.keys()), open };
}

/** The pages `read` finds for these rows, and those of them that open for this reader now. */
async function openPages(
  deps: SummaryRowDeps,
  userId: number,
  rows: readonly PagedRow[],
  now: () => Date,
  read: (ids: readonly string[]) => Promise<AnswerPage[]>,
): Promise<{ known: ReadonlyMap<string, AnswerPage>; open: ReadonlyMap<string, AnswerPage> }> {
  const ids = [...new Set(rows.flatMap((row) => (row.bot && row.pageId !== undefined ? [row.pageId] : [])))];
  if (ids.length === 0) return { known: new Map(), open: new Map() };
  let pages: AnswerPage[] = [];
  try {
    pages = await read(ids);
  } catch (error) {
    deps.logger.warn({ event: 'summary_rows_failed', err: errorSummary(error) }, 'pages of a history not read');
  }
  const opens = pageOpener(deps, userId);
  const open = new Map<string, AnswerPage>();
  await Promise.all(
    pages.map(async (page) => {
      // Asked again after the check, which can take long enough for the page to pass its age.
      if (!pageExpired(page, now()) && (await opens(page)) && !pageExpired(page, now())) open.set(page.id, page);
    }),
  );
  return { known: new Map(pages.map((page) => [page.id, page])), open };
}

/** The page rule for one reader and one read, with every lookup shared between the pages. */
function pageOpener(deps: SummaryRowDeps, userId: number): (page: AnswerPage) => Promise<boolean> {
  const { access, reads } = newDecision(deps);
  const judged = new Map<string, Promise<boolean>>();
  return (page) => {
    const gate = JSON.stringify([page.chatId, page.askerId, page.requiredTier, page.posted, page.sourceChatIds, page.originChatId]);
    const verdict = judged.get(gate) ?? mayOpenPage(access, userId, page, reads);
    judged.set(gate, verdict);
    return verdict;
  };
}
