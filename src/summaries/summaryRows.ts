import type { Access, DecisionLookups } from '../access';
import { errorSummary, type Logger } from '../logger';
import type { ChatMemory } from '../memory/chatMemory';
import { pageExpired } from '../pages/answerPages';
import { mayOpenPage, type PageReads } from '../pages/pageAccess';
import type { AnswerPage, ChatContextRow, Store } from '../store/types';
import { firstPart, isSummaryLine } from './summaryPage';

export interface SummaryRowDeps {
  access: Access;
  memory: Pick<ChatMemory, 'readsAll' | 'summarisesAll'>;
  store: Pick<Store, 'listSummaryPages'>;
  logger: Logger;
}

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
  const parts = new Map<number, SummaryRowPart>();
  const { known, open } = await openSummaryPages(deps, userId, rows, now);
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
  const ids = [...new Set(rows.flatMap((row) => (row.bot && row.pageId !== undefined ? [row.pageId] : [])))];
  if (ids.length === 0) return { known: new Set(), open: new Map() };
  let pages: AnswerPage[] = [];
  try {
    pages = await deps.store.listSummaryPages(ids);
  } catch (error) {
    deps.logger.warn({ event: 'summary_rows_failed', err: errorSummary(error) }, 'summary pages of a history not read');
  }
  const opens = pageOpener(deps, userId);
  const open = new Map<string, AnswerPage>();
  await Promise.all(
    pages.map(async (page) => {
      // Asked again after the check, which can take long enough for the page to pass its age.
      if (!pageExpired(page, now()) && (await opens(page)) && !pageExpired(page, now())) open.set(page.id, page);
    }),
  );
  return { known: new Set(pages.map((page) => page.id)), open };
}

/** The page rule for one reader and one read, with every lookup shared between the pages. */
function pageOpener({ access, memory }: SummaryRowDeps, userId: number): (page: AnswerPage) => Promise<boolean> {
  const lookups: DecisionLookups = new Map();
  const shared = Object.assign(Object.create(access) as Access, {
    provesRank: (id, rank, _lookups, log) => access.provesRank(id, rank, lookups, log),
    admitTurn: (id, originId, _lookups, log) => access.admitTurn(id, originId, lookups, log),
  } satisfies Partial<Access>);
  const reads: PageReads = {
    readsAll: (id, rank, chatIds, log) => memory.readsAll(id, rank, chatIds, log),
    summarisesAll: (id, chatIds, log) => memory.summarisesAll(id, chatIds, log, lookups),
  };
  const judged = new Map<string, Promise<boolean>>();
  return (page) => {
    const gate = JSON.stringify([page.chatId, page.askerId, page.requiredTier, page.posted, page.sourceChatIds]);
    const verdict = judged.get(gate) ?? mayOpenPage(shared, userId, page, reads);
    judged.set(gate, verdict);
    return verdict;
  };
}
