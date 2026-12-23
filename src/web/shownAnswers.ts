import type { Tier } from '../access';
import { parseAnswer } from '../format/answer';
import type { ChatMemory } from '../memory/chatMemory';
import type { Decision } from '../pages/pageAccess';
import { answerShapes, isOfferable, type AnswerShape } from '../pages/wholeAnswers';
import type { ChatContextRow, ConversationId, Store } from '../store/types';
import { pagedRowParts, type PagedRow, type RowParts, type SummaryRowDeps } from '../summaries/summaryRows';
import { LIST_MAX } from './conversations';

// How the answers of one read show in the Mini App. The history and the reply to a send both ask here, so an answer
// looks the same the moment it is given and in every later read.

export interface ShownAnswersDeps extends SummaryRowDeps {
  memory: SummaryRowDeps['memory'] & Pick<ChatMemory, 'dmHistory'>;
  store: SummaryRowDeps['store'] & Pick<Store, 'listConversations'>;
}

/** Who reads which conversation. `tier` is asked only when the rows before the read are needed. */
export interface AnswerReader {
  userId: number;
  conversationId: ConversationId;
  tier: () => Tier['kind'] | Promise<Tier['kind']>;
}

type AnswerRowShown = PagedRow & Pick<ChatContextRow, 'date' | 'card'>;

/** What the page is told of one answer besides its row. */
export interface ShownAnswer {
  /** The text of its page, where that is shown whole. */
  whole?: string;
  /** The part to show of a row that holds a long answer whole; absent when that cannot be cut. */
  firstPart?: string;
  thread?: NonNullable<AnswerShape['thread']>;
}

/** How these rows of one conversation, oldest first, show to their reader now, as one decision. */
export async function shownAnswers(
  deps: ShownAnswersDeps,
  reader: AnswerReader,
  rows: readonly AnswerRowShown[],
  decision: Decision,
  now: () => Date,
): Promise<Pick<RowParts, 'summaries' | 'unproven'> & { shown: Map<number, ShownAnswer> }> {
  const all = [...(await offerLead(deps, reader, rows)), ...rows];
  const { summaries, whole, unproven } = await pagedRowParts(deps, reader.userId, all, now, decision);
  const main = reader.conversationId === null;
  const answers = all
    .filter((row) => row.bot && !row.card)
    .map(({ messageId, date, pageId, text }) => ({ id: messageId, at: date, pageId, text: pageId === undefined ? text : whole.get(messageId) }));
  const mayOffer = main && answers.some(({ text }) => text !== undefined && isOfferable(text));
  const threads = mayOffer ? (await deps.store.listConversations(reader.userId, LIST_MAX)).filter((row) => row.kind === 'thread') : [];
  const shapes = answerShapes(
    answers.map(({ pageId, ...read }) => {
      const dates = threads.flatMap((row) => ((row.parentConversationId === null && row.originMessageId === read.id) || (pageId !== undefined && row.originPageId === pageId) ? [row.createdAt.getTime()] : []));
      return { ...read, threadAt: dates.length === 0 ? undefined : new Date(Math.min(...dates)) };
    }),
    main,
  );
  const shown = new Map(
    answers.map(({ id, pageId, text }): [number, ShownAnswer] => {
      const { whole: isWhole, thread } = shapes.get(id)!;
      const part = pageId === undefined && !isWhole && text !== undefined ? firstPartOf(text) : undefined;
      return [id, { ...(pageId !== undefined && isWhole && text !== undefined ? { whole: text } : {}), ...(part === undefined ? {} : { firstPart: part }), ...(thread === undefined ? {} : { thread }) }];
    }),
  );
  return { summaries, unproven, shown };
}

/** The first part of a stored answer, cut as the summary of a page is; undefined when it has no details to leave out. */
function firstPartOf(text: string): string | undefined {
  const { summary, details } = parseAnswer(text, 'exec', Infinity);
  return details === null ? undefined : summary;
}

/** The rows before `rows` in the main chat, when the first answer among these may be offered a thread: whether it is depends on the answer before it. */
async function offerLead(deps: ShownAnswersDeps, { userId, conversationId, tier }: AnswerReader, rows: readonly AnswerRowShown[]): Promise<ChatContextRow[]> {
  const [oldest] = rows;
  const first = rows.find((row) => row.bot && !row.card);
  if (conversationId !== null || oldest === undefined || first === undefined || (first.pageId === undefined && !isOfferable(first.text))) return [];
  const kind = await tier();
  return kind === 'none' ? [] : deps.memory.dmHistory(userId, null, kind, { date: oldest.date, messageId: oldest.messageId });
}
