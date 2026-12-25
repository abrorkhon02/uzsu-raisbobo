import type { AnswerTurnDeps } from '../bot/answerTurn';
import type { Closed, PageReader } from '../notion/view';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';

export const PAGE_ACTIONS = ['pages', 'pages_group', 'pages_search', 'notion_page'] as const;
export type PageAction = (typeof PAGE_ACTIONS)[number];
export const isPageAction = (action: string): action is PageAction => (PAGE_ACTIONS as readonly string[]).includes(action);

const QUERY_MAX = 100;
const ID_MAX = 100;
/** Pages one person may be reading at once. */
const READS_AT_ONCE = 2;
const REFUSED: ChatOutcome = { kind: 'refused' };

export interface PageCallDeps {
  answer: Pick<AnswerTurnDeps, 'access' | 'notionView'>;
  /** Counts one call of this kind by this person; false over the limit. */
  mayCall: (action: PageAction, userId: number) => boolean;
}

const answered = (body: { state: string } | Closed, count?: number): ChatOutcome => (body === 'closed' ? REFUSED : { kind: 'ok', body, ...(count === undefined ? {} : { count }) });
const isPageId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= ID_MAX;

/** The calls of the Pages part. Who reads which page is decided in `NotionView`; without Notion nobody has a branch. */
export function pageCalls({ answer, mayCall }: PageCallDeps): Record<PageAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, notionView: view } = answer;
  const reading = new Map<number, number>();

  const allowed = (action: PageAction, userId: number, work: (reader: PageReader) => Promise<ChatOutcome>): Promise<ChatOutcome> =>
    admitted(access, userId, (rank) => (mayCall(action, userId) ? work({ userId, rank }) : Promise.resolve({ kind: 'limited' })));

  return {
    pages: (userId) => allowed('pages', userId, async (reader) => {
        const body = (await view?.pages(reader)) ?? { state: 'none' as const };
        return answered(body, body.state === 'ok' ? body.branches.reduce((sum, { groups, pages }) => sum + groups.length + pages.length, 0) : undefined);
      }),

    pages_group: (userId, { id }) => allowed('pages_group', userId, async (reader) => (isPageId(id) ? answered((await view?.group(reader, id)) ?? 'closed') : REFUSED)),

    pages_search: (userId, { query }) =>
      allowed('pages_search', userId, async (reader) => {
        const words = typeof query === 'string' ? query.trim() : '';
        if (words.length === 0 || words.length > QUERY_MAX) return { kind: 'bad_request' };
        const body = (await view?.search(reader, words)) ?? { state: 'none' as const };
        return answered(body, body.state === 'ok' ? body.items.length : undefined);
      }),

    notion_page: (userId, { id }) =>
      allowed('notion_page', userId, async (reader) => {
        if (!isPageId(id)) return REFUSED;
        const running = reading.get(userId) ?? 0;
        if (running >= READS_AT_ONCE) return { kind: 'limited' };
        reading.set(userId, running + 1);
        try {
          return answered((await view?.page(reader, id)) ?? 'closed');
        } finally {
          const left = reading.get(userId)! - 1;
          if (left === 0) reading.delete(userId);
          else reading.set(userId, left);
        }
      }),
  };
}
