import { createHash } from 'node:crypto';
import type { Api } from 'grammy';
import { berlinDate, berlinDayStart, type Clock, type IsoDate } from '../clock';
import { groupMessageUrl } from '../format/links';
import type { Logger } from '../logger';
import { syncPinnedBoard } from '../pinnedBoard';
import { daysBetween } from '../reminders/dates';
import type { Store } from '../store/types';
import { escapeHtml, singleLine, truncate } from '../text';
import { boardLines, KIND_LABELS, STATE_LABELS } from './copy';
import { codeOf } from './errorCode';
import type { Board, BoardCase, CaseStore } from './types';

/** How often a board is looked at when no card changed: for its ages, and for a person concerned who joined the group. */
export const BOARD_CHECK_MS = 10 * 60 * 1000;
const LINES_MAX = 30;
const AUTHOR_MAX = 32;

export interface FeedbackBoardsOptions {
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'pinChatMessage'>;
  cases: Pick<CaseStore, 'boardOf'>;
  store: Pick<Store, 'getBoard' | 'saveBoard'>;
  places: readonly { chatId: number; topicId: number | null }[];
  clock: Clock;
  logger: Logger;
}

/** The pinned list of open cases in each group that has cards. */
export class FeedbackBoards {
  private stale = true;
  private checkedAt = 0;
  /** The text each group shows, as far as this process knows; a refused pin is tried again only with the next text. */
  private readonly shown = new Map<number, string>();
  /** The last failure of each group, so that it is logged once. */
  private readonly failed = new Map<number, string>();

  constructor(private readonly options: FeedbackBoardsOptions) {}

  /** Cards were sent or edited, so the next tick looks at the boards. */
  changed(): void {
    this.stale = true;
  }

  /** Never rejects. */
  async tick(): Promise<void> {
    const now = this.options.clock();
    if (!this.stale && now.getTime() - this.checkedAt < BOARD_CHECK_MS) return;
    this.stale = false;
    this.checkedAt = now.getTime();
    for (const place of this.options.places) {
      try {
        await this.sync(place, berlinDate(now));
        this.failed.delete(place.chatId);
      } catch (error) {
        const code = codeOf(error);
        if (this.failed.get(place.chatId) !== code) this.options.logger.error({ event: 'feedback_board_failed', code }, 'a feedback board is not up to date');
        this.failed.set(place.chatId, code);
      }
    }
  }

  private async sync({ chatId, topicId }: { chatId: number; topicId: number | null }, today: IsoDate): Promise<void> {
    const { api, cases, store } = this.options;
    const key = `feedback:${chatId}`;
    const board = await cases.boardOf(chatId);
    const text = boardText(board, chatId, today);
    if (this.shown.get(chatId) === text) return;
    // The first board comes with the first case it can show.
    if ((board === null || (board.open.length === 0 && Object.values(board.closed).every((count) => count === 0))) && (await store.getBoard(key)) === null) return;
    const contentHash = createHash('sha256').update(text).digest('hex');
    // Stored with the day alone: the time of the last change can be that of an anonymous case.
    await syncPinnedBoard({ api, store }, { key, chatId, topicId, text, contentHash }, berlinDayStart(today));
    this.shown.set(chatId, text);
  }
}

function boardText(board: Board | null, chatId: number, today: IsoDate): string {
  if (board === null) return boardLines.unread;
  const { open, closed } = board;
  const line = ({ reference, kind, status, submittedOn, author, messageId, threadId }: BoardCase): string => {
    const url = groupMessageUrl(chatId, threadId, messageId);
    const by = author === null ? boardLines.anonymous : escapeHtml(truncate(singleLine(author), AUTHOR_MAX));
    return [url === null ? reference : `<a href="${url}">${reference}</a>`, KIND_LABELS[kind], STATE_LABELS[status], boardLines.age(daysBetween(submittedOn, today)), by].join(' · ');
  };
  const list =
    open.length === 0
      ? [boardLines.none]
      : [`<b>${boardLines.open(open.length)}</b>`, ...open.slice(0, LINES_MAX).map(line), ...(open.length > LINES_MAX ? [boardLines.more(open.length - LINES_MAX)] : [])];
  return `${list.join('\n')}\n\n${boardLines.closedTitle} ${boardLines.closed(closed)}`;
}
