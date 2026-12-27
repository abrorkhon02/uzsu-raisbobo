import { notionPageOnWeb } from '../notion/link';

// The addresses of a Linear task and of a Notion page, which the app may be able to show: what one stands for, and how a
// button under a Telegram message names it in the value the app is started with.

const ADDRESS_MAX = 2048;
/** The path of one Linear task: the workspace, `issue`, the identifier and maybe the title written out. */
const TASK_PATH = /^\/([^/]+)\/issue\/([A-Za-z0-9]+-\d+)(?:\/[^/]*)?\/?$/;
/** A task's start value. The workspace is the word of its Linear address; the app reads it back by the same form. */
const TASK_START = /^t_[a-z0-9-]+_[A-Z0-9]+-\d+$/;
/** What Telegram takes as a `startapp` value is longer; the app reads no longer one. */
const START_MAX = 64;

export type AppAddress = { kind: 'task'; workspace: string; identifier: string } | { kind: 'page'; id: string };

/** What the address of a link may stand for in the app; null for anything else. */
export function appAddress(value: unknown): AppAddress | null {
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

/** The value that starts the app at what an address leads to: `n_<page id>` or `t_<workspace>_<KEY-n>`; null when it has none. */
export function startValue(address: string): string | null {
  const found = appAddress(address);
  if (found === null) return null;
  if (found.kind === 'page') return `n_${found.id.replaceAll('-', '')}`;
  const value = `t_${found.workspace}_${found.identifier}`;
  return value.length <= START_MAX && TASK_START.test(value) ? value : null;
}
