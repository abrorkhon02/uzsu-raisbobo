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
  const paged = rows.filter((row) => row.bot && row.pageId !== undefined);
  const parts = new Map<number, SummaryRowPart>();
  if (paged.length === 0) return parts;
  let pages: AnswerPage[] = [];
  try {
    pages = await deps.store.listSummaryPages([...new Set(paged.map((row) => row.pageId!))]);
  } catch (error) {
    deps.logger.warn({ event: 'summary_rows_failed', err: errorSummary(error) }, 'summary pages of a history not read');
  }
  const opens = pageOpener(deps, userId);
  const texts = new Map<string, string>();
  await Promise.all(
    pages.map(async (page) => {
      // Asked again after the check, which can take long enough for the page to pass its age.
      if (!pageExpired(page.createdAt, now()) && (await opens(page)) && !pageExpired(page.createdAt, now())) texts.set(page.id, firstPart(page.markdown));
    }),
  );
  const summaries = new Set(pages.map((page) => page.id));
  for (const { messageId, pageId, text } of paged) {
    const shown = texts.get(pageId!);
    if (shown !== undefined) parts.set(messageId, { state: 'open', firstPart: shown });
    else if (summaries.has(pageId!) || isSummaryLine(text)) parts.set(messageId, { state: 'closed' });
  }
  return parts;
}

/** The page rule for one reader and one read, with every lookup shared between the pages. */
function pageOpener({ access, memory }: SummaryRowDeps, userId: number): (page: AnswerPage) => Promise<boolean> {
  const lookups: DecisionLookups = new Map();
  const shared = Object.assign(Object.create(access) as Access, {
    provesRank: (id, rank) => access.provesRank(id, rank, lookups),
    admitTurn: (id, originId) => access.admitTurn(id, originId, lookups),
  } satisfies Partial<Access>);
  const reads: PageReads = {
    readsAll: (id, rank, chatIds) => memory.readsAll(id, rank, chatIds),
    summarisesAll: (id, chatIds) => memory.summarisesAll(id, chatIds, lookups),
  };
  const judged = new Map<string, Promise<boolean>>();
  return (page) => {
    const gate = JSON.stringify([page.chatId, page.askerId, page.requiredTier, page.posted, page.sourceChatIds]);
    const verdict = judged.get(gate) ?? mayOpenPage(shared, userId, page, reads);
    judged.set(gate, verdict);
    return verdict;
  };
}
