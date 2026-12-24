import { createHash } from 'node:crypto';
import type { Api } from 'grammy';
import type { Clock } from '../clock';
import type { LinearClient, LinearIssue } from '../linear/types';
import { logError, type Logger } from '../logger';
import type { People } from '../people';
import { syncPinnedBoard, type BoardOutcome } from '../pinnedBoard';
import type { Store } from '../store/types';
import { boardBody, boardFooter, board as boardCopy, type BoardLine, type BoardSection } from './copy';
import { berlinDate, berlinTime } from './dates';
import { allPlaces, groupOf, placeOf, type DepartmentsConfig, type Place } from './departments';
import { visibleLength } from './html';
import { assigneeLabel, isDoneState, isRemoved, listBoardIssues, OPEN_STATE_TYPES, orderTasks } from './issues';

/** Lines shown per section, tried in turn until the message fits Telegram's limit. */
export const SECTION_CAPS = [12, 10, 8, 6, 4, 3, 2, 1];
/** Visible characters a board may use; Telegram allows 4096. */
const BOARD_LIMIT = 4000;

export interface BoardServiceOptions {
  store: Store;
  linear: LinearClient;
  api: Pick<Api, 'sendMessage' | 'editMessageText' | 'pinChatMessage'>;
  config: DepartmentsConfig;
  people: People;
  doneStateName: string;
  logger: Logger;
  clock: Clock;
}

/** What one refresh did, in counts only. */
export interface BoardSummary {
  /** The pinned boards, one per place. */
  departments: number;
  /** Open issues of the configured Linear boards. */
  issues: number;
  /** Open issues with no assignee. */
  unassigned: number;
  /** Open issues with an assignee and no place in a group. */
  outsiders: number;
  posted: number;
  edited: number;
  /** Boards pinned during this refresh (new boards and retries). */
  pinned: number;
  failures: number;
}

/**
 * One message per place: the topic of each department and each leadership
 * group. Three sections of open tasks (to do, in progress, in review), those
 * that placeOf puts there.
 * The message is edited only when its content changed, never when only the
 * footer's time would.
 */
export class BoardService {
  private chain: Promise<unknown> = Promise.resolve();

  /** Messages whose failed pin was logged; the tries go on without a word. */
  private readonly unpinned = new Set<string>();

  constructor(private readonly options: BoardServiceOptions) {}

  /** Reads the open issues once and brings every board up to date. */
  refreshAll(): Promise<BoardSummary> {
    return this.serial(() => this.refresh(allPlaces(this.options.config)));
  }

  /** The same for one place, for /board. */
  refreshPlace(key: string): Promise<BoardSummary> {
    return this.serial(() => this.refresh(allPlaces(this.options.config).filter((place) => place.key === key)));
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.chain.then(work, work);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private async refresh(places: readonly Place[]): Promise<BoardSummary> {
    const { linear, logger, clock, config } = this.options;
    const now = clock();
    const today = berlinDate(now);
    const all = (await listBoardIssues(linear)).filter((issue) => groupOf(config, issue) !== undefined && !isRemoved(issue) && OPEN_STATE_TYPES.includes(issue.state.type));

    const byPlace = new Map<string, LinearIssue[]>();
    const summary: BoardSummary = {
      departments: places.length,
      issues: all.length,
      unassigned: 0,
      outsiders: 0,
      posted: 0,
      edited: 0,
      pinned: 0,
      failures: 0,
    };
    for (const issue of all) {
      if (issue.assigneeId === null) {
        summary.unassigned += 1;
        continue;
      }
      const place = placeOf(config, issue);
      if (place === null) {
        summary.outsiders += 1;
        continue;
      }
      byPlace.set(place.key, [...(byPlace.get(place.key) ?? []), issue]);
    }

    // Sequential, so the edits stay inside Telegram's flood limits.
    for (const place of places) {
      try {
        const outcome = await this.sync(place, byPlace.get(place.key) ?? [], today, now);
        if (outcome.result === 'posted') summary.posted += 1;
        if (outcome.result === 'edited') summary.edited += 1;
        if (outcome.pinned) summary.pinned += 1;
      } catch (error) {
        logError(logger, error, 'board_sync_failed');
        summary.failures += 1;
      }
    }
    logger.info({ event: 'board_poll', ...summary }, 'board poll finished');
    return summary;
  }

  /** The body of a board (everything but the footer), shortened until it fits one message. */
  private render(place: Place, issues: readonly LinearIssue[], today: string): string {
    const { doneStateName, people } = this.options;
    const toLine = (issue: LinearIssue): BoardLine => ({
      title: issue.title,
      url: issue.url,
      assignee: assigneeLabel(issue, people),
      dueDate: issue.dueDate,
    });
    const isReview = (issue: LinearIssue): boolean => isDoneState(issue, doneStateName);
    const groups: { heading: BoardSection['heading']; issues: LinearIssue[] }[] = [
      { heading: boardCopy.inProgress, issues: orderTasks(issues.filter((i) => !isReview(i) && i.state.type === 'started')) },
      { heading: boardCopy.inReview, issues: orderTasks(issues.filter(isReview)) },
      { heading: boardCopy.todo, issues: orderTasks(issues.filter((i) => !isReview(i) && i.state.type === 'unstarted')) },
    ];
    let body = '';
    for (const cap of SECTION_CAPS) {
      const sections: BoardSection[] = groups.map((group) => ({
        heading: group.heading,
        lines: group.issues.slice(0, cap).map(toLine),
        total: group.issues.length,
      }));
      body = boardBody(place, sections, today);
      if (visibleLength(body) <= BOARD_LIMIT) break;
    }
    return body;
  }

  private async sync(place: Place, issues: LinearIssue[], today: string, now: Date): Promise<BoardOutcome> {
    const { store, api, logger } = this.options;
    const body = this.render(place, issues, today);
    const text = `${body}\n\n${boardFooter(berlinTime(now))}`;
    const contentHash = createHash('sha256').update(body).digest('hex');
    const { key, chatId } = place;
    return syncPinnedBoard(
      {
        store,
        api,
        onGone: () => logger.info({ event: 'board_message_gone' }, 'board message is gone, posting a new one'),
        onPinRefused: (error, messageId) => {
          const message = `${chatId}:${messageId}`;
          if (!this.unpinned.has(message)) logError(logger, error, 'board_pin_failed');
          this.unpinned.add(message);
        },
      },
      { key, chatId, topicId: place.topicId ?? null, text, contentHash },
      now,
    );
  }
}
