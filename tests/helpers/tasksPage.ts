import { fire } from './fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from './miniApp';

// The chat with its side menu as the Settings tests and the My tasks tests open it, and a person's tasks as the server
// lists them.

export const ok = (body: unknown = {}): Reply => ({ status: 200, body });
export const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
export const EXEC = { brief: { on: true, days: EVERY_DAY, time: '09:00' }, routines: 2, reminders: 3, notes: { enabled: true, count: 4 }, skills: 3 };
export const MEMBER = { reminders: 1, notes: { enabled: false, count: 0 }, skills: 1 };
export const link = (id: string) => `https://linear.app/uzsu/issue/UZ-${id}`;
export const task = (id: string, title: string, team: string, due: string | null, late: number, status: string, more: object = {}) =>
  ({ id, title, team, due, late, status, urgent: false, workspace: 'Germany', priority: 0, updatedAt: '2026-12-01T10:00:00.000Z', identifier: `T-${id.slice(3)}`, ...more });
export const TASKS = {
  state: 'ok',
  open: 5,
  late: 2,
  first: 'DE:1',
  groups: [
    { key: 'progress', tasks: [task('DE:1', 'Book the room', 'Superheroes', '2026-12-22', 3, 'progress'), task('DE:2', 'Send the budget', 'Superheroes', '2025-12-23', 367, 'progress')] },
    { key: 'review', tasks: [task('DE:3', 'Write the <b>invitation</b>', 'Superheroes', '2026-12-27', 0, 'review')] },
    { key: 'todo', tasks: [task('DE:4', 'Call the venue', 'Executive Circle', '2027-01-08', 0, 'todo')] },
    { key: 'backlog', tasks: [task('DE:5', 'Collect photos', 'Superheroes', null, 0, 'backlog')] },
    { key: 'done', tasks: [task('DE:6', 'Print the flyers', 'Superheroes', '2026-12-20', 5, 'done')] },
  ],
  done: 1,
  total: 6,
};
export const NO_TASKS = { state: 'ok', open: 0, late: 0, first: null, groups: [], done: 0, total: 0 };
/** The answer of the call `task` for the first of them. */
export const taskRead = (text: string | null, comments: unknown[] = []) => ({
  state: 'ok',
  task: { ...TASKS.groups[0]!.tasks[0], text, url: link('1'), priority: 0, states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }], stateId: 'DE:s1', comments },
});

export type Serve = NonNullable<OpenOptions['serve']>;

export const chat = (serve: Serve = {}, feedback = true, options: OpenOptions = {}) =>
  openPage('index.html', {
    reduced: true,
    finePointer: true,
    userId: 7,
    userName: 'Lena',
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [], feedback, tasks: true }),
      '/api/chat/skills': () => ok({ skills: [] }),
      '/api/chat/settings': () => ok(EXEC),
      '/api/chat/tasks': () => ok(TASKS),
      '/api/chat/routines': () => ok({ routines: [], mayPlan: true }),
      '/api/chat/reminders': () => ok({ reminders: [] }),
      '/api/chat/notes': () => ok({ enabled: true, notes: [] }),
      ...serve,
    },
    ...options,
  });

/** The People page, from its row in the menu. */
export const toPeople = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.peoplerow'));
  return page;
};

/** The My tasks page, from its row in the menu. */
export const toTasks = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.tasksrow'));
  return page;
};

export const command = async (page: Page, words: string): Promise<void> => {
  await page.type(page.byId('text'), words);
  fire(page.byId('text'), 'keydown', { key: 'Enter' });
  await flush();
};

export const isOpen = (page: Page, selector: string): boolean => {
  const found = page.doc.body.querySelector(selector);
  return found !== null && !found.hidden && !found.inert;
};
export const backName = (page: Page, selector: string): string => page.find('.mback', page.find(selector)).textContent;
