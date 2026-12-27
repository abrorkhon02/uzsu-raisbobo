import type { AnswerTurnDeps } from '../bot/answerTurn';
import { berlinDate, type IsoDate } from '../clock';
import type { LinearIssue } from '../linear/types';
import { logError } from '../logger';
import { notionPageOnWeb } from '../notion/link';
import type { PageReader } from '../notion/view';
import { formatDueDate } from '../reminders/dates';
import { snapshotOf } from '../reminders/issues';
import { ownTask, taskOwner } from '../reminders/ownTask';
import type { ChatOutcome } from './chat';
import { admitted } from './noteCalls';
import { REFUSED, statusOfState } from './taskCalls';

export const LINK_ACTIONS = ['link_target'] as const;
export type LinkAction = (typeof LINK_ACTIONS)[number];
export const isLinkAction = (action: string): action is LinkAction => (LINK_ACTIONS as readonly string[]).includes(action);

const ADDRESS_MAX = 2048;
/** The path of one Linear task: the workspace, `issue`, the identifier and maybe the title written out. */
const TASK_PATH = /^\/([^/]+)\/issue\/([A-Za-z0-9]+-\d+)(?:\/[^/]*)?\/?$/;

type Address = { kind: 'task'; workspace: string; identifier: string } | { kind: 'page'; id: string };

/** What the address of a link may stand for in the app; null for anything else. */
function addressOf(value: unknown): Address | null {
  if (typeof value !== 'string' || value.length > ADDRESS_MAX || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return null;
  if (url.hostname === 'linear.app') {
    const task = TASK_PATH.exec(url.pathname);
    return task === null ? null : { kind: 'task', workspace: task[1]!.toLowerCase(), identifier: task[2]!.toUpperCase() };
  }
  const id = notionPageOnWeb(value);
  return id === undefined || id === 'unknown' ? null : { kind: 'page', id };
}

/** The workspace a task stands in, as its own address names it. */
const workspaceOf = ({ url }: LinearIssue): string => new URL(url).pathname.split('/')[1]?.toLowerCase() ?? '';

function dueWords(due: IsoDate | null, today: IsoDate): string[] {
  if (due === null) return [];
  return [due === today ? 'due today' : `due ${formatDueDate(due)}`];
}

export interface LinkCallDeps {
  answer: Pick<AnswerTurnDeps, 'store' | 'access' | 'logger' | 'clock' | 'tasks' | 'notionView'>;
  /** Counts one call by this person; false over the limit. */
  mayCall: (userId: number) => boolean;
}

/**
 * Whether the app can show what a link leads to, and as what. It decides by the rules of the task and of the page
 * themselves (`ownTask`, `NotionView`). Everything it cannot show gets the one refusal, which says nothing of why.
 */
export function linkCalls({ answer, mayCall }: LinkCallDeps): Record<LinkAction, (userId: number, body: Record<string, unknown>) => Promise<ChatOutcome>> {
  const { access, logger, clock, notionView } = answer;

  const task = async (userId: number, { workspace, identifier }: Address & { kind: 'task' }): Promise<ChatOutcome> => {
    const owner = await taskOwner(answer, userId);
    // Two workspaces may share a team key, so each is asked by its name and the task's own address picks the one meant.
    const labels = answer.tasks.linear.workspaceLabels?.() ?? [];
    const ids = labels.length === 0 ? [identifier] : labels.map((label) => `${label}:${identifier}`);
    const found = await Promise.all(ids.map((id) => ownTask(answer, userId, id, () => Promise.resolve(owner))));
    const issue = found.find((each) => each !== null && workspaceOf(each.issue) === workspace)?.issue;
    if (issue === undefined) return REFUSED;
    const status = statusOfState(issue.state, answer.tasks.doneStateName);
    // The page of a task shows no canceled one.
    if (status === null) return REFUSED;
    const line = [issue.identifier, ...dueWords(issue.dueDate, berlinDate(clock()))].join(', ');
    return { kind: 'ok', body: { state: 'ok', kind: 'task', id: issue.id, title: snapshotOf(issue).title, line, status } };
  };

  const page = async (reader: PageReader, id: string): Promise<ChatOutcome> => {
    const found = (await notionView?.opens(reader, id)) ?? 'closed';
    if (found === 'closed') return REFUSED;
    if (found.state === 'down') return { kind: 'ok', body: found };
    return { kind: 'ok', body: { state: 'ok', kind: 'page', id: found.page.id, title: found.page.title, line: 'Notion page' } };
  };

  return {
    link_target: (userId, { url }) =>
      admitted(access, userId, async (rank) => {
        if (!mayCall(userId)) return { kind: 'limited' };
        const address = addressOf(url);
        if (address === null) return REFUSED;
        try {
          return address.kind === 'task' ? await task(userId, address) : await page({ userId, rank }, address.id);
        } catch (error) {
          logError(logger, error, 'link_target_failed');
          return { kind: 'ok', body: { state: 'down' } };
        }
      }),
  };
}
