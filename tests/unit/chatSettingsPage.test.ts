import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FakeElement, fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The Settings page: the real page opens it from the person's row in the menu or by /settings, and the pages of its
// rows on top of it, the details form among them; and the My tasks page, opened from its own row in the menu.

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const EXEC = { brief: { on: true, days: EVERY_DAY, time: '09:00' }, routines: 2, reminders: 3, notes: { enabled: true, count: 4 }, skills: 3 };
const MEMBER = { reminders: 1, notes: { enabled: false, count: 0 }, skills: 1 };
const link = (id: string) => `https://linear.app/uzsu/issue/UZ-${id}`;
const task = (id: string, title: string, team: string, due: string | null, late: number, status: string, more: object = {}) =>
  ({ id, title, team, due, late, status, urgent: false, workspace: 'Germany', priority: 0, updatedAt: '2026-12-01T10:00:00.000Z', identifier: `T-${id.slice(3)}`, ...more });
const TASKS = {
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
const NO_TASKS = { state: 'ok', open: 0, late: 0, first: null, groups: [], done: 0, total: 0 };
/** The answer of the call `task` for the first of them. */
const taskRead = (text: string | null, comments: unknown[] = []) => ({
  state: 'ok',
  task: { ...TASKS.groups[0]!.tasks[0], text, url: link('1'), priority: 0, states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }], stateId: 'DE:s1', comments },
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const EXAMPLES = [
  { group: 'uzsu', example: 'What is UzSU?' },
  { group: 'people', example: 'Ping Madina about the poster.' },
  { group: 'changes', example: 'Mark OPS-12 as done.' },
  { group: 'linear', example: 'What is late in my team?' },
  { group: 'knowledge', example: 'Summarise this doc: <link>' },
  { group: 'memory', example: 'Forget this.' },
  { group: 'polls', example: 'Pin this.' },
  { group: 'reminders', example: 'Remind me Friday at 18:00.' },
  { group: 'meetings', example: 'Cancel the planning meeting.' },
  { group: 'mail', example: 'Open that mail and tell me what they ask for.' },
];

type Serve = NonNullable<OpenOptions['serve']>;

const chat = (serve: Serve = {}, feedback = true, options: OpenOptions = {}) =>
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

const fromMenu = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
  return page;
};

/** The My tasks page, from its row in the menu. */
const toTasks = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.tasksrow'));
  return page;
};

const command = async (page: Page, words: string): Promise<void> => {
  await page.type(page.byId('text'), words);
  fire(page.byId('text'), 'keydown', { key: 'Enter' });
  await flush();
};

const settings = (page: Page) => page.find('.stpage');
const row = (page: Page, name: string) => page.find(`[data-action="st-open"][data-id="${name}"]`, settings(page));
/** What stands on the page, top to bottom: each heading, and each row as its label and state. */
const shown = (page: Page): string[] =>
  settings(page)
    .querySelectorAll('.sthead, .strow')
    .map((node) => {
      if (node.classList.contains('sthead')) return `# ${node.textContent}`;
      if (node.classList.contains('stwait')) return 'waiting';
      return [page.find('.stname', node).textContent, page.find('.stval', node).textContent].filter((part) => part !== '').join(': ');
    });
const isOpen = (page: Page, selector: string): boolean => {
  const found = page.doc.body.querySelector(selector);
  return found !== null && !found.hidden && !found.inert;
};
const backName = (page: Page, selector: string): string => page.find('.mback', page.find(selector)).textContent;
/** The My tasks page, top to bottom: the count, the first task's card, each heading and task, or what stands instead. A late day has a mark. */
const listed = (page: Page): string[] =>
  page
    .find('.tkpage')
    .querySelectorAll('.tkcount, .tkfirst, .tkhead, .tkrow, .mcenter p, .mcenter button, .rempty p')
    .map((node) => {
      if (node.classList.contains('tkfirst')) return node.querySelectorAll('.tklabel, .tkpill, .tkbig, .tkstatus, .tkteam').map((part) => part.textContent).join(' | ');
      if (node.classList.contains('tkhead')) return `# ${node.childNodes.map((part) => (part as FakeElement).textContent).join(' ')}`;
      if (!node.classList.contains('tkrow')) return node.textContent;
      const day = node.querySelector('.tkdue');
      return [page.find('.tkname', node).textContent, page.find('.tkteam', node).textContent, ...(day === null ? [] : [`${day.textContent}${day.classList.contains('warn') ? ' !' : ''}`])].join(' | ');
    });

/** Takes what Telegram is asked to open. */
const openedLinks = (): string[] => {
  const opened: string[] = [];
  (globalThis as unknown as { Telegram: { WebApp: { openLink: (url: string) => void } } }).Telegram.WebApp.openLink = (url) => opened.push(url);
  return opened;
};

/** What Rais can do, top to bottom: each heading and each sentence. */
const sentences = (page: Page): string[] =>
  page
    .find('.cdpage')
    .querySelectorAll('.sthead, .strow')
    .map((node) => (node.classList.contains('sthead') ? `# ${node.textContent}` : node.textContent));

describe('the Settings page', () => {
  it('shows the rows everybody has at once and the others with the answer, from the name in the menu', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await chat({ '/api/chat/settings': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(page.byId('menubtn'));
    const menuRow = page.find('.merow').textContent;

    await page.click(page.find('.merow'));
    const before = shown(page);
    answer(ok(EXEC));
    await flush();

    expect({ menuRow, before, after: shown(page) }).toEqual({
      menuRow: 'LLenaSettings',
      before: ['# Runs by itself', 'waiting', 'waiting', 'Reminders', '# About you', 'Memory', 'My details', '# More', 'Skills', 'What Rais can do', 'My feedback', 'Give feedback'],
      after: ['# Runs by itself', 'Morning brief: Daily 9:00', 'Routines: 2 on', 'Reminders: 3', '# About you', 'Memory: 4 notes', 'My details', '# More', 'Skills: 3', 'What Rais can do', 'My feedback', 'Give feedback'],
    });
  });

  it('shows a member only what a member has, opened by /settings', async () => {
    const page = await chat({ '/api/chat/settings': () => ok(MEMBER) }, false);

    await command(page, '/settings');

    expect([isOpen(page, '.stpage'), shown(page)]).toEqual([true, ['# Runs by itself', 'Reminders: 1', '# About you', 'Memory: Off', 'My details', '# More', 'Skills: 1', 'What Rais can do']]);
  });

  it('goes back one step to Settings by the button, Telegram’s Back and Escape, and names it', async () => {
    const page = await fromMenu(await chat());
    const steps: unknown[] = [];
    const ways = [
      ['memory', '.mempage', () => page.click(page.find('[data-action="mem-back"]'))],
      ['reminders', '.rmpage', () => page.back()],
      ['cases', '.fbmine', async () => (fire(page.doc.activeElement, 'keydown', { key: 'Escape' }), flush())],
      ['feedback', '.fbpage', () => page.back()],
      ['skills', '.skpage', () => page.click(page.find('[data-action="sk-back"]', page.find('.skpage')))],
      ['cando', '.cdpage', () => page.back()],
    ] as const;

    for (const [name, selector, back] of ways) {
      await page.click(row(page, name));
      const over = [backName(page, selector), isOpen(page, selector), isOpen(page, '.stpage')];
      await back();
      steps.push([name, ...over, isOpen(page, selector), isOpen(page, '.stpage')]);
    }
    await page.back();

    expect([steps, isOpen(page, '.stpage')]).toEqual([
      [
        ['memory', 'Settings', true, false, false, true],
        ['reminders', 'Settings', true, false, false, true],
        ['cases', 'Settings', true, false, false, true],
        ['feedback', 'Settings', true, false, false, true],
        ['skills', 'Settings', true, false, false, true],
        ['cando', 'Settings', true, false, false, true],
      ],
      false,
    ]);
  });

  it('leaves a page opened by its command for the chat, and names the chat', async () => {
    const page = await fromMenu(await chat());
    await page.click(row(page, 'memory'));
    await page.back();
    await page.back();

    await command(page, '/memory');
    const named = backName(page, '.mempage');
    await page.back();

    expect([named, isOpen(page, '.mempage'), isOpen(page, '.stpage')]).toEqual(['Chat', false, false]);
  });

  it('gives the focus back to the row whose page was left', async () => {
    const page = await fromMenu(await chat());
    const focused: unknown[] = [];

    for (const [name, selector] of [['routines', '.rnpage'], ['memory', '.mempage'], ['feedback', '.fbpage']] as const) {
      await page.click(row(page, name));
      await page.back();
      focused.push([name, page.doc.activeElement === row(page, name), isOpen(page, selector)]);
    }

    expect(focused).toEqual([
      ['routines', true, false],
      ['memory', true, false],
      ['feedback', true, false],
    ]);
  });

  it('gives way with its page to a new reminder, so that the field is there', async () => {
    const page = await fromMenu(await chat());
    await page.click(row(page, 'reminders'));

    await page.click(page.find('[data-action="rt-new"]'));

    expect([isOpen(page, '.rmpage'), isOpen(page, '.stpage'), page.byId('text').value, page.doc.activeElement === page.byId('text')]).toEqual([false, false, 'Remind me every ', true]);
  });

  it('takes no file dropped on the pages over the chat, and takes one once they are gone', async () => {
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        upload = {};
        open() {}
        setRequestHeader() {}
        send() {}
        abort() {}
      },
    );
    const page = await chat();
    const drop = async (): Promise<string[]> => {
      fire(page.byId('msgs'), 'drop', { dataTransfer: { types: ['Files'], files: [{ name: 'report.pdf', type: 'application/pdf', size: 10 }] }, preventDefault: () => {} } as never);
      await flush();
      return page.byId('composer').querySelectorAll('.file-n').map((node) => node.textContent);
    };

    const over: Record<string, string[]> = {};
    for (const name of ['memory', 'reminders'] as const) {
      await command(page, `/${name}`);
      over[name] = await drop();
      await page.back();
    }
    await command(page, '/settings');
    over.settings = await drop();
    await page.back();
    await toTasks(page);
    over.tasks = await drop();
    await page.back();

    expect([over, await drop()]).toEqual([{ memory: [], reminders: [], settings: [], tasks: [] }, ['report.pdf']]);
  });

  it('reads the state again once a page on top has gone', async () => {
    let reminders = 3;
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, reminders }) }));
    await page.click(row(page, 'reminders'));

    reminders = 2;
    await page.back();

    expect(shown(page)[3]).toBe('Reminders: 2');
  });

  it('has Notion pages and below it My tasks in the menu, with the number of open tasks once it is known', async () => {
    let held = (_reply: Reply): void => {};
    let answer = new Promise<Reply>((resolve) => (held = resolve));
    const page = await chat({ '/api/chat/conversations': () => ok({ conversations: [], pages: true, tasks: true }), '/api/chat/tasks': () => answer });
    await page.click(page.byId('menubtn'));
    const rows = () => page.doc.body.querySelectorAll('.pagesrow, .tasksrow').map((node) => node.textContent);
    const seen = [rows()];
    const reopened = async (body: unknown) => {
      answer = Promise.resolve(ok(body));
      await page.back();
      await page.click(page.byId('menubtn'));
      await flush();
      seen.push(rows());
    };

    held(ok(TASKS));
    await flush();
    seen.push(rows());
    await reopened({ ...TASKS, open: 60 });
    await reopened({ state: 'down' });

    expect(seen).toEqual([
      ['Notion pages', 'My tasks'],
      ['Notion pages', 'My tasks5'],
      ['Notion pages', 'My tasks60'],
      ['Notion pages', 'My tasks'],
    ]);
  });

  it('has no My tasks row in the menu for somebody the list does not say is in Linear, and asks for no tasks', async () => {
    const page = await chat({ '/api/chat/conversations': () => ok({ conversations: [] }) });

    await page.click(page.byId('menubtn'));

    expect([page.doc.body.querySelectorAll('.tasksrow').length, page.requests.filter(({ path }) => path === '/api/chat/tasks')]).toEqual([0, []]);
  });

  it('puts no row into a menu that is open, and has it the next time', async () => {
    let listing: Reply = ok({ conversations: [] });
    const page = await chat({ '/api/chat/conversations': () => listing });
    listing = ok({ conversations: [], pages: true, tasks: true });
    const count = () => page.doc.body.querySelectorAll('.pagesrow, .tasksrow').length;

    await page.click(page.byId('menubtn'));
    const open = count();
    await page.back();
    await page.click(page.byId('menubtn'));

    expect([open, count()]).toEqual([0, 2]);
  });

  it('opens My tasks from the menu in place of Settings, and goes back to the chat by the button, Telegram’s Back and Escape', async () => {
    const page = await chat();
    const ways = [
      () => page.click(page.find('[data-action="tk-back"]')),
      () => page.back(),
      async () => (fire(page.doc.activeElement, 'keydown', { key: 'Escape' }), flush()),
    ];
    const steps: unknown[] = [];

    for (const back of ways) {
      await command(page, '/settings');
      await toTasks(page);
      const there = [backName(page, '.tkpage'), isOpen(page, '.tkpage'), isOpen(page, '.stpage')];
      await back();
      steps.push([...there, isOpen(page, '.tkpage'), isOpen(page, '.stpage')]);
    }

    expect(steps).toEqual(Array(3).fill(['Chat', true, false, false, false]));
  });

  it('lists the tasks by status in order, the first one only in its card, with the progress line and no finished day in red', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const page = await toTasks(await chat());

    expect({ listed: listed(page), bar: page.find('.tkbar').children.map((part) => `${part.className} ${(part.style as unknown as { flexGrow: string }).flexGrow}`) }).toEqual({
      listed: [
        '1 of 6 done',
        'First today | 3 days late | Book the room | In progress | Superheroes',
        '# In progress 1',
        'Send the budget | Superheroes | 23 Dec 2025 !',
        '# In review 1',
        'Write the <b>invitation</b> | Superheroes | 27 Dec',
        '# To do 1',
        'Call the venue | Executive Circle | 8 Jan 2027',
        '# Backlog 1',
        'Collect photos | Superheroes',
        '# Done 1',
        'Print the flyers | Superheroes | 20 Dec',
      ],
      bar: ['is-done 1', 'is-review 1', 'is-progress 2', 'is-rest 2'],
    });
  });

  it('shows HTML, a picture and an unsafe link in a task’s text and comment as words or not at all', async () => {
    const written = '<img src="x" onerror="alert(1)"> <script>alert(2)</script> ![poster](https://example.org/p.png) [open](javascript:alert(3))';
    const page = await toTasks(await chat({ '/api/chat/task': () => ok(taskRead(written, [{ id: 'DE:c1', name: 'Madina', at: '2026-12-24T10:00:00.000Z', text: written }])) }));

    await page.click(page.find('.tkfirst'));

    const shownWords = '<img src="x" onerror="alert(1)"> <script>alert(2)</script>  [open](javascript:alert(3))';
    expect({ words: page.find('.tdpage').querySelectorAll('.tdmd').map((node) => node.textContent), elements: page.find('.tdpage').querySelectorAll('img, script, a').filter((node) => node.closest('.tdask') === null).length }).toEqual({
      words: [shownWords, shownWords],
      elements: 0,
    });
  });

  it('says why a task did not load, reads it anew on Try again, opens it in Linear and goes back to the list', async () => {
    const replies: Reply[] = [{ status: 500, body: null }, ok({ state: 'down' }), ok(taskRead('Ask for the big room.'))];
    const page = await toTasks(await chat({ '/api/chat/task': () => replies.shift()! }));
    const opened = openedLinks();
    const words = () => page.find('.tdpage').querySelectorAll('.tdtitle, .mcenter p, .tdmd').map((node) => node.textContent);
    const retry = () => page.click(page.find('[data-action="td-retry"]'));

    await page.click(page.find('.tkfirst'));
    const failed = words();
    await retry();
    const down = words();
    await retry();
    const read = words();
    await page.click(page.find('[data-action="td-open"]'));
    await page.click(page.find('[data-action="td-back"]'));

    expect({ failed, down, read, opened, task: isOpen(page, '.tdpage'), list: isOpen(page, '.tkpage') }).toEqual({
      failed: ['Book the room', 'Couldn’t load the task'],
      down: ['Book the room', 'Linear did not answer'],
      read: ['Book the room', 'Ask for the big room.'],
      opened: ['https://linear.app/uzsu/issue/UZ-1'],
      task: false,
      list: true,
    });
  });

  /** The first task, opened, with two states to move between; `serve` answers the writes. */
  const openedTask = async (serve: Serve): Promise<Page> => {
    const states = [
      { id: 'DE:s1', name: 'In Progress', key: 'progress' },
      { id: 'DE:s2', name: 'Done', key: 'done' },
    ];
    const read = taskRead(null);
    const page = await toTasks(await chat({ '/api/chat/task': () => ok({ ...read, task: { ...read.task, states } }), ...serve }));
    await page.click(page.find('.tkfirst'));
    return page;
  };
  const moveToDone = async (page: Page): Promise<void> => {
    await page.click(page.find('.tdstate'));
    await page.click(page.find('[data-state="DE:s2"]'));
  };
  const sheets = (page: Page): number => page.doc.body.querySelectorAll('.sheet').filter((node) => !node.classList.contains('leaving')).length;
  const writes = (page: Page, path: string): unknown[] => page.requests.filter((request) => request.path === path).map(({ body }) => body);

  it('shows the new status at once and puts the old one back when the move fails', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await openedTask({ '/api/chat/task_state': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    const chip = () => page.find('.tdstate').textContent;

    await moveToDone(page);
    const meanwhile = chip();
    answer(ok({ state: 'down' }));
    await flush();

    expect({ meanwhile, after: chip(), said: page.byId('toastw').textContent, sent: writes(page, '/api/chat/task_state') }).toEqual({
      meanwhile: 'Done',
      after: 'In Progress',
      said: 'Couldn’t move the task',
      sent: [expect.objectContaining({ id: 'DE:1', stateId: 'DE:s2' })],
    });

    await moveToDone(page);
    answer(ok({ state: 'ok' }));
    await flush();

    expect(page.byId('toastw').textContent).toBe('');
  });

  it('takes no second move while one runs', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await openedTask({ '/api/chat/task_state': () => new Promise<Reply>((resolve) => (answer = resolve)) });

    await moveToDone(page);
    await page.click(page.find('.tdstate'));
    const meanwhile = sheets(page);
    answer(ok({ state: 'ok' }));
    await flush();
    await page.click(page.find('.tdstate'));

    expect({ meanwhile, after: sheets(page), sent: writes(page, '/api/chat/task_state').length }).toEqual({ meanwhile: 0, after: 1, sent: 1 });
  });

  it('sends a comment again under the same key after a lost answer', async () => {
    const replies: Reply[] = [{ status: 500, body: null }, ok({ state: 'ok' })];
    const page = await openedTask({ '/api/chat/task_comment': () => replies.shift()! });

    await page.type(page.find('.tdtext'), 'The room is booked.');
    await page.click(page.find('.tdsend'));
    const kept = page.find('.tdtext').value;
    const failed = page.byId('toastw').textContent;
    await page.click(page.find('.tdsend'));
    const then = page.byId('toastw').textContent;

    const [first, second] = writes(page, '/api/chat/task_comment') as { key: string; text: string }[];
    expect({ failed, then, kept, texts: [first!.text, second!.text], sameKey: first!.key === second!.key, left: page.find('.tdtext').value, shown: page.find('.tdpage').querySelectorAll('.tdbubble .tdmd').map((node) => node.textContent) }).toEqual({
      failed: 'Couldn’t confirm the comment',
      then: '',
      kept: 'The room is booked.',
      texts: ['The room is booked.', 'The room is booked.'],
      sameKey: true,
      left: '',
      shown: ['The room is booked.'],
    });
  });

  it('keeps a comment not sent yet while the person is away from the task', async () => {
    const page = await openedTask({});

    await page.type(page.find('.tdtext'), 'Half a thought');
    await page.click(page.find('[data-action="td-back"]'));
    await page.click(page.find('.tkfirst'));

    expect(page.find('.tdtext').value).toBe('Half a thought');
  });

  /** My tasks over a chat that answers the read of each task, and the chips at its field. */
  const tasksChat = async (): Promise<Page> =>
    chat({
      '/api/chat/task': ({ id }) => {
        const read = taskRead(null);
        return ok({ ...read, task: { ...read.task, ...TASKS.groups.flatMap((group) => group.tasks).find((one) => one.id === id) } });
      },
    });
  /** Opens the nth task of the list and presses Ask Rais on it. */
  const askAbout = async (page: Page, nth: number): Promise<void> => {
    await toTasks(page);
    await page.click(page.find('.tkpage').querySelectorAll('[data-action="tk-open"]')[nth]!);
    await page.click(page.find('.tdask'));
  };
  const named = (page: Page): string[] => page.doc.body.querySelectorAll('.chips .chip .t').map((node) => node.textContent);

  it('puts one chip for the task at the field on Ask Rais, beside the words that stood there, and never a second one', async () => {
    const page = await tasksChat();
    await page.type(page.byId('text'), 'Half a thought');

    await askAbout(page, 0);
    const first = { chips: named(page), draft: page.byId('text').value, focus: page.doc.activeElement === page.byId('text'), pages: [isOpen(page, '.tdpage'), isOpen(page, '.tkpage'), isOpen(page, '.stpage')] };
    await askAbout(page, 0);

    expect(first).toEqual({ chips: ['Book the room'], draft: 'Half a thought', focus: true, pages: [false, false, false] });
    expect(named(page)).toEqual(['Book the room']);
  });

  it('says that five are the most when Ask Rais is pressed on a sixth task, and stays on it', async () => {
    const page = await tasksChat();
    for (let nth = 0; nth < 5; nth += 1) await askAbout(page, nth);
    const full = named(page);

    await askAbout(page, 5);

    expect({ full: full.length, after: named(page), said: page.byId('toastw').textContent, task: isOpen(page, '.tdpage') }).toEqual({ full: 5, after: full, said: 'Up to 5 in one message', task: true });
  });

  it('tells a person with no open task from one who is nobody in Linear', async () => {
    let answer: unknown = NO_TASKS;
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(answer) }));
    const none = listed(page);
    await page.back();

    answer = { state: 'none' };
    await toTasks(page);

    expect([none, listed(page)]).toEqual([['No open tasks'], ['Not in Linear']]);
  });

  it('says that Linear did not answer, and reads anew on Try again', async () => {
    let answer: unknown = { state: 'down' };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(answer) }));
    const silent = listed(page);

    answer = NO_TASKS;
    await page.click(page.find('[data-action="tk-retry"]'));

    expect([silent, listed(page)]).toEqual([['Linear did not answer', 'Try again'], ['No open tasks']]);
  });

  it('narrows the tasks by every searched word and by the chosen filters, and sorts them inside their status', async () => {
    // A Friday: the week ends on Sunday the 27th.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const made = (id: string, title: string, workspace: string, team: string, due: string | null, status: string, priority: number, changed: string, identifier: string) =>
      task(id, title, team, due, 0, status, { workspace, priority, updatedAt: `2026-12-${changed}T10:00:00.000Z`, identifier });
    const mine = {
      state: 'ok',
      open: 5,
      late: 1,
      first: 'DE:1',
      groups: [
        { key: 'progress', tasks: [made('DE:1', 'Book the room', 'Germany', 'Website', '2026-12-22', 'progress', 1, '20', 'DEOP-1'), made('DE:2', 'Oʻtkir’s café budget', 'Germany', 'Finance', '2026-12-25', 'progress', 3, '24', 'DEOP-2')] },
        {
          key: 'todo',
          tasks: [
            made('UK:3', 'Call the venue', 'UK', 'Events', '2026-12-27', 'todo', 0, '23', 'UKOP-3'),
            made('UK:4', 'Order badges', 'UK', 'Website', '2026-12-28', 'todo', 2, '19', 'UKOP-4'),
            made('DE:5', 'Collect photos', 'Germany', 'Website', null, 'todo', 4, '25', 'DEOP-5'),
          ],
        },
        { key: 'done', tasks: [made('DE:6', 'Print the flyers', 'Germany', 'Website', '2026-12-20', 'done', 0, '20', 'DEOP-6')] },
      ],
      done: 1,
      total: 6,
    };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(mine) }));
    const all = () => page.doc.body.querySelectorAll('.tkpage .tkbig, .tkpage .tkhead, .tkpage .tkname, .tkpage .rempty p').map((node) => (node.classList.contains('tkbig') ? `First: ${node.textContent}` : node.classList.contains('tkhead') ? `# ${node.childNodes.map((part) => (part as FakeElement).textContent).join(' ')}` : node.textContent));
    const chips = () => page.doc.body.querySelectorAll('.tkchip').map((node) => node.textContent);
    const pills = () => page.doc.body.querySelectorAll('.tkopt');
    const teams = () => page.doc.body.querySelectorAll('.tkfgroup').find((node) => node.getAttribute('aria-label') === 'Team')!.querySelectorAll('.tkopt').map((node) => node.textContent);
    const pick = async (...labels: string[]) => {
      await page.click(page.find('.tkfilterbtn'));
      for (const label of labels) await page.click(pills().find((node) => node.textContent === label)!);
      await page.click(page.find('.tkshow'));
    };
    const reset = async () => {
      await page.click(page.find('.tkfilterbtn'));
      await page.click(page.find('.tkclear'));
      await page.click(page.find('.tkshow'));
    };
    const search = async (words: string) => page.type(page.find('.tksearch').querySelectorAll('input')[0]!, words);
    const seen: Record<string, unknown> = {};

    seen.unfiltered = all();
    await search('OTKIR cafe');
    seen.accentsAndApostrophes = all();
    await search('badges website');
    seen.wordsInTitleAndTeam = all();
    await search('ukop-3');
    seen.identifier = all();
    await search('');
    await pick('Late');
    seen.late = all();
    await reset();
    await pick('This week');
    seen.week = all();
    await pick('This week', 'Later', 'Today');
    seen.laterOrToday = all();
    await reset();
    await pick('UK');
    await page.click(page.find('.tkfilterbtn'));
    seen.teamsOfUk = teams();
    await page.click(pills().find((node) => node.textContent === 'Website')!);
    seen.button = page.find('.tkshow').textContent;
    await page.click(page.find('.tkshow'));
    seen.ukWebsite = [chips(), all(), page.find('.tkfilterbtn').classList.contains('on')];
    await page.click(page.doc.body.querySelectorAll('.tkchip')[0]!);
    seen.workspaceDropped = [chips(), page.find('.tkfilterbtn').classList.contains('on')];
    await pick('Urgent', 'To do');
    seen.nothing = all();
    await page.click(page.find('[data-action="tk-clear"]'));
    seen.cleared = [chips(), all()[0]];
    await pick('Priority');
    seen.byPriority = all().slice(all().indexOf('# To do 3'), all().indexOf('# Done 1'));
    await pick('Last changed');
    seen.byChange = all().slice(all().indexOf('# To do 3'), all().indexOf('# Done 1'));

    const whole = ['First: Book the room', '# In progress 1', 'Oʻtkir’s café budget', '# To do 3', 'Call the venue', 'Order badges', 'Collect photos', '# Done 1', 'Print the flyers'];
    expect(seen).toEqual({
      unfiltered: whole,
      accentsAndApostrophes: ['# In progress 1', 'Oʻtkir’s café budget'],
      wordsInTitleAndTeam: ['# To do 1', 'Order badges'],
      identifier: ['# To do 1', 'Call the venue'],
      late: ['# In progress 1', 'Book the room'],
      week: ['# In progress 1', 'Oʻtkir’s café budget', '# To do 1', 'Call the venue'],
      laterOrToday: ['# In progress 1', 'Oʻtkir’s café budget', '# To do 1', 'Order badges'],
      teamsOfUk: ['Events', 'Website'],
      button: 'Show 1 task',
      ukWebsite: [['UK', 'Website'], ['# To do 1', 'Order badges'], true],
      workspaceDropped: [[], false],
      nothing: ['Nothing found'],
      cleared: [[], 'First: Book the room'],
      byPriority: ['# To do 3', 'Order badges', 'Collect photos', 'Call the venue'],
      byChange: ['# To do 3', 'Collect photos', 'Call the venue', 'Order badges'],
    });
  });

  it('lets the filter panel of a wide window leave by its motion, out of reach, while the next one may open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await toTasks(await chat());
    page.byId('root').setAttribute('data-side', 'open');
    const button = page.find('.tkfilterbtn');
    const panels = () => page.doc.body.querySelectorAll('.tkpoplayer').map((node) => `${node.classList.contains('leaving') ? 'leaving' : 'open'}${node.inert ? ', out of reach' : ''}`);

    await page.click(button);
    const first = page.find('.tkpoplayer');
    Object.assign(first, { animate: () => undefined });
    // A press beside the panel closes it.
    await page.click(first);
    const closed = [panels(), page.doc.activeElement === button, button.getAttribute('aria-expanded')];
    await page.click(button);
    const openedMeanwhile = panels();
    await vi.advanceTimersByTimeAsync(119);
    const almostGone = panels().length;
    await vi.advanceTimersByTimeAsync(1);

    expect({ closed, openedMeanwhile, almostGone, gone: panels() }).toEqual({
      closed: [['leaving, out of reach'], true, 'false'],
      openedMeanwhile: ['leaving, out of reach', 'open'],
      almostGone: 2,
      gone: ['open'],
    });
  });

  it('takes the closed filter panel off at once on a page nobody sees', async () => {
    const page = await toTasks(await chat());
    page.byId('root').setAttribute('data-side', 'open');
    await page.click(page.find('.tkfilterbtn'));
    Object.assign(page.find('.tkpoplayer'), { animate: () => undefined });

    Object.assign(page.doc, { hidden: true });
    fire(page.doc.body, 'keydown', { key: 'Escape' });
    await flush();

    expect(page.doc.body.querySelector('.tkpoplayer')).toBeNull();
  });

  it('shows five of a long group, twenty more on each press with the focus on the first new one, and keeps them open', async () => {
    const tasks = Array.from({ length: 31 }, (_, at) => task(`DE:${at}`, `Task ${at}`, 'Website', null, 0, 'progress'));
    const long = { state: 'ok', open: 31, late: 0, first: 'DE:0', groups: [{ key: 'progress', tasks }], done: 0, total: 31 };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(long), '/api/chat/task': () => ok(taskRead(null)) }));
    const rows = () => page.doc.body.querySelectorAll('.tkpage .tkrow').length;
    const more = () => page.doc.body.querySelectorAll('.tkpage .tkmore').map((node) => node.textContent);
    const press = async () => {
      await page.click(page.find('.tkmore'));
      return [rows(), more(), page.doc.activeElement.querySelector('.tkname')?.textContent];
    };

    const atFirst = [rows(), more()];
    const once = await press();
    await page.click(page.doc.body.querySelectorAll('.tkpage .tkrow')[20]!);
    await page.back();
    const afterTask = rows();
    await page.back();
    await toTasks(page);
    const afterReopen = rows();
    const twice = await press();

    expect({ atFirst, once, afterTask, afterReopen, twice }).toEqual({
      atFirst: [5, ['Show 25 more']],
      once: [25, ['Show 5 more'], 'Task 6'],
      afterTask: 25,
      afterReopen: 25,
      twice: [30, [], 'Task 26'],
    });
  });

  it('goes to My details and back from it to Settings, keeping nothing of an empty field', async () => {
    const from = await fromMenu(await chat());
    await from.click(row(from, 'details'));

    const form = await openPage('details.html', { search: '?from=settings', replies: { '/api/details/get': [ok({ name: 'Lena', email: 'lena@example.org', position: 'Volunteer', saved: true })] } });
    const way = form.find('.mback').textContent;
    await form.click(form.find('.mback'));
    await form.back();
    const escape = async (page: typeof form) => (fire(page.doc.body, 'keydown', { key: 'Escape' }), flush());
    await escape(form);
    const taken = [...form.navigations];
    // Opened any other way, the form has nowhere to step back to.
    const alone = await openPage('details.html', { replies: { '/api/details/get': [ok({ name: 'Lena', email: 'lena@example.org', position: 'Volunteer', saved: true })] } });
    await escape(alone);

    const addresses: string[] = [];
    vi.stubGlobal('history', { state: null, replaceState: (_state: unknown, _title: string, url: string) => addresses.push(url) });
    const again = await chat({}, true, { search: '?open=settings' });

    expect({ there: from.navigations, kept: from.storage.has('rais.draft'), way, back: taken, alone: alone.navigations, shown: isOpen(again, '.stpage'), addresses }).toEqual({
      there: ['/app/details?from=settings#tgWebAppData=TEST'],
      kept: false,
      way: 'Settings',
      back: ['/app?open=settings#tgWebAppData=TEST', '/app?open=settings#tgWebAppData=TEST', '/app?open=settings#tgWebAppData=TEST'],
      alone: [],
      shown: true,
      addresses: ['/#tgWebAppData=TEST'],
    });
  });

  it('has a member’s rows ready when the menu opens, so that no row waits and goes', async () => {
    const held: Array<() => void> = [];
    const later = (body: unknown) => () => new Promise<Reply>((resolve) => held.push(() => resolve(ok(body))));
    const page = await chat({ '/api/chat/settings': later(MEMBER) }, false);
    await page.click(page.byId('menubtn'));
    for (const answer of held.splice(0)) answer();
    await flush();

    await page.click(page.find('.merow'));

    expect(shown(page)).toEqual(['# Runs by itself', 'Reminders: 1', '# About you', 'Memory: Off', 'My details', '# More', 'Skills: 1', 'What Rais can do']);
  });

  it('lists every sentence of What Rais can do under its heading, without the place for a link', async () => {
    const page = await fromMenu(await chat({ '/api/chat/skills': () => ok({ skills: [], examples: EXAMPLES }) }));

    await page.click(row(page, 'cando'));

    expect(sentences(page)).toEqual([
      '# Tasks',
      'What is late in my team?',
      'Mark OPS-12 as done.',
      '# Chats',
      'Forget this.',
      'Pin this.',
      '# Runs by itself',
      'Remind me Friday at 18:00.',
      '# People and pages',
      'Summarise this doc:',
      'Ping Madina about the poster.',
      '# Meetings',
      'Cancel the planning meeting.',
      '# Mail',
      'Open that mail and tell me what they ask for.',
      '# UzSU',
      'What is UzSU?',
    ]);
  });

  it('writes a tapped sentence into the empty field and sends nothing, and leaves a draft as it is', async () => {
    const page = await chat({ '/api/chat/skills': () => ok({ skills: [], examples: EXAMPLES }) });
    const tapped = async (words: string) => {
      await fromMenu(page);
      await page.click(row(page, 'cando'));
      await page.click(page.find('.cdpage').querySelectorAll('.strow').find((node) => node.textContent === words)!);
      return [page.byId('text').value, isOpen(page, '.cdpage'), isOpen(page, '.stpage')];
    };

    const empty = await tapped('Summarise this doc:');
    await page.type(page.byId('text'), 'Ask Lena about the room');
    const draft = await tapped('Pin this.');

    expect({ empty, draft, sent: page.requests.filter(({ path }) => path === '/api/chat/send') }).toEqual({
      empty: ['Summarise this doc: ', false, false],
      draft: ['Ask Lena about the room', false, false],
      sent: [],
    });
  });

  it('makes a skill and changes it from the Skills page, which lists the person’s own with their words', async () => {
    vi.useFakeTimers();
    const own = [{ id: 's1', name: 'monday', text: 'Write my update.' }];
    const page = await fromMenu(
      await chat({
        '/api/chat/skills': () => ok({ skills: [...own, { id: 'recap', name: 'recap', title: 'Recap', line: 'Sum up a chat' }], examples: [] }),
        '/api/chat/skill_save': (body) => {
          const { id, name, text } = body as { id?: string; name: string; text: string };
          const at = own.findIndex((skill) => skill.id === id);
          own.splice(at < 0 ? own.length : at, 1, { id: id ?? 's2', name, text });
          return ok({ state: 'ok' });
        },
      }),
    );
    const rows = () =>
      page
        .find('.skpage')
        .querySelectorAll('.ropen')
        .map((node) => `${page.find('.rname', node).textContent} | ${page.find('.rline', node).textContent}`);
    const save = async () => {
      await page.click(page.find('.sk-save'));
      await vi.advanceTimersByTimeAsync(500);
    };
    await page.click(row(page, 'skills'));
    const before = rows();

    await page.click(page.find('[data-action="sk-new"]'));
    const behindSheet = page.find('.skpage').inert;
    await page.type(page.find('.sk-name input'), 'friday');
    await page.type(page.find('.sk-what textarea'), 'List what is left.');
    await save();
    const made = [rows(), page.byId('text').value];

    await page.click(page.find('.skpage').querySelectorAll('.ropen')[0]!);
    const seeded = page.find('.sk-what textarea').value;
    await page.type(page.find('.sk-what textarea'), 'Write my week.');
    await save();

    expect({ before, behindSheet, made, seeded, changed: rows(), held: page.doc.activeElement.dataset.id, inert: page.find('.skpage').inert }).toEqual({
      before: ['/monday | Write my update.'],
      behindSheet: true,
      made: [['/monday | Write my update.', '/friday | List what is left.'], '/friday '],
      seeded: 'Write my update.',
      changed: ['/monday | Write my week.', '/friday | List what is left.'],
      held: 's1',
      inert: false,
    });
  });
});
