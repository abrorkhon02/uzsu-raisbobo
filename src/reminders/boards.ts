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
import { withoutMainTasks, type Watched } from './sharedTasks';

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
  /** Brings the parts of tasks for several people up to date and names those a board may not show yet. */
  passOn?: (watched?: Watched) => Promise<ReadonlySet<string>>;
}

/** One line of a board: a task, and who it names. */
interface BoardTask {
  issue: LinearIssue;
  assignee: string;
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
 * that placeOf puts there. A task for several people is one line of a board.
 * The message is edited only when its content changed, never when only the
 * footer's time would.
 */
export class BoardService {
  private chain: Promise<unknown> = Promise.resolve();

  /** Messages whose failed pin was logged; the tries go on without a word. */
  private readonly unpinned = new Set<string>();

  constructor(private readonly options: BoardServiceOptions) {}

  /** Reads the open issues once and brings every board up to date. */
  refreshAll(watched?: Watched): Promise<BoardSummary> {
    return this.serial(() => this.refresh(allPlaces(this.options.config), watched));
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

  private async refresh(places: readonly Place[], watched?: Watched): Promise<BoardSummary> {
    const { linear, logger, clock, config } = this.options;
    const now = clock();
    const today = berlinDate(now);
    const behind = (await this.options.passOn?.(watched)) ?? new Set<string>();
    const all = (await withoutMainTasks(this.options, await listBoardIssues(linear))).filter((issue) => !behind.has(issue.id) && groupOf(config, issue) !== undefined && !isRemoved(issue) && OPEN_STATE_TYPES.includes(issue.state.type));

    // The pages of the main tasks of the tasks for several people, by their ids.
    const mains = new Map((await this.options.store.findSharedTasks([...new Set(all.flatMap((issue) => issue.parentId ?? []))])).map((row) => [row.issueId, row.url]));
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
        const outcome = await this.sync(place, this.tasksOf(byPlace.get(place.key) ?? [], mains), today, now);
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

  /**
   * The tasks of one board. The parts of a task for several people there are one task, which links the main task and
   * names those whose part is not in review yet, or all of them once every part is. It has the due date of the most
   * pressing of these parts, and is in progress once one of them is.
   */
  private tasksOf(issues: readonly LinearIssue[], mains: ReadonlyMap<string, string>): BoardTask[] {
    const { doneStateName, people } = this.options;
    const tasks: BoardTask[] = [];
    const shared = new Map<string, LinearIssue[]>();
    for (const issue of issues) {
      const { parentId } = issue;
      if (parentId == null || !mains.has(parentId)) tasks.push({ issue, assignee: assigneeLabel(issue, people) });
      else shared.set(parentId, [...(shared.get(parentId) ?? []), issue]);
    }
    for (const [mainId, parts] of shared) {
      const open = parts.filter((part) => !isDoneState(part, doneStateName));
      const waiting = orderTasks(open.length > 0 ? open : parts);
      const first = waiting[0]!;
      const names = new Map(waiting.map((part) => [part.assigneeId, assigneeLabel(part, people)]));
      const { state } = waiting.find((part) => part.state.type === 'started') ?? first;
      tasks.push({ issue: { ...first, state, url: mains.get(mainId)! }, assignee: [...names.values()].join(', ') });
    }
    return tasks;
  }

  /** The body of a board (everything but the footer), shortened until it fits one message. */
  private render(place: Place, tasks: readonly BoardTask[], today: string): string {
    const { doneStateName } = this.options;
    const assignees = new Map(tasks.map((task) => [task.issue, task.assignee]));
    const issues = tasks.map((task) => task.issue);
    const toLine = (issue: LinearIssue): BoardLine => ({
      title: issue.title,
      url: issue.url,
      assignee: assignees.get(issue)!,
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

  private async sync(place: Place, tasks: readonly BoardTask[], today: string, now: Date): Promise<BoardOutcome> {
    const { store, api, logger } = this.options;
    const body = this.render(place, tasks, today);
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
