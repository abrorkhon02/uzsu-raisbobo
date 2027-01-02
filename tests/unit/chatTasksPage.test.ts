import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FakeElement, fire } from '../helpers/fakeDom';
import { flush, type Page, type Reply } from '../helpers/miniApp';
import { link, ok, task, TASKS, NO_TASKS, taskRead, chat, toTasks, command, isOpen, backName, type Serve } from '../helpers/tasksPage';

// The My tasks page, opened from its own row in the menu: the list, one task, and what is changed from either.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The My tasks page, top to bottom: the count, the first task's tile, each heading and task, or what stands instead. A late day has a mark. */
const listed = (page: Page): string[] =>
  page
    .find('.tkpage')
    .querySelectorAll('.tkcount, .tkfirst, .tkhead, .tkrow, .mcenter p, .mcenter button, .rempty p')
    .map((node) => {
      if (node.classList.contains('tkfirst')) return node.querySelectorAll('.tkpill, .tkbig, .tkstatus, .tkteam').map((part) => part.textContent).join(' | ');
      if (node.classList.contains('tkhead')) return `# ${node.childNodes.map((part) => (part as FakeElement).textContent).join(' ')}`;
      if (!node.classList.contains('tkrow')) return node.getAttribute('aria-label') ?? node.textContent;
      const day = node.querySelector('.tkdue');
      return [page.find('.tkname', node).textContent, ...(day === null || day.textContent === '' ? [] : [`${day.textContent}${day.classList.contains('warn') ? ' !' : ''}`])].join(' | ');
    });

/** Takes what Telegram is asked to open. */
const openedLinks = (): string[] => {
  const opened: string[] = [];
  (globalThis as unknown as { Telegram: { WebApp: { openLink: (url: string) => void } } }).Telegram.WebApp.openLink = (url) => opened.push(url);
  return opened;
};

/**
 * Gives the page what Mosh is made of, his places as the file has them. `asked` lists what was requested of him, and
 * `drawn` the movements drawn, each once per run of it.
 */
const mosh = (page: Page) => {
  const asked: string[] = [];
  const drawn: string[] = [];
  const nameOf = (url: string) => /pet-mosh([\w-]*)\./.exec(url)![1]!.slice(1) || 'places';
  const real = fetch;
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (!url.includes('pet-mosh')) return real(url, init);
    asked.push(nameOf(url));
    const places = readFileSync(path.resolve(__dirname, '../../site/chat/assets/pet-mosh.json'), 'utf8');
    return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(places)) });
  });
  vi.stubGlobal(
    'Image',
    class {
      name = '';
      set src(url: string) {
        this.name = nameOf(url);
        asked.push(this.name);
      }
      decode = () => Promise.resolve();
    },
  );
  page.doc.canvas = {
    clearRect: () => {},
    drawImage: ({ name }: { name: string }) => {
      if (drawn.at(-1) !== name) drawn.push(name);
    },
  };
  return { asked, drawn };
};

describe('the My tasks page', () => {
  it('has My tasks and below it Notion pages in the menu, with the number of open tasks once it is known', async () => {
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
      ['My tasks', 'Notion pages'],
      ['My tasks5', 'Notion pages'],
      ['My tasks60', 'Notion pages'],
      ['My tasks', 'Notion pages'],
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

  it('lists the tasks by when they are due, the most urgent one only in its tile, with the progress line and no finished day in red', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const page = await toTasks(await chat());

    expect({ listed: listed(page), bar: page.find('.tkbar').children.map((part) => `${part.className} ${(part.style as unknown as { flexGrow: string }).flexGrow}`) }).toEqual({
      listed: [
        '1 of 6 done',
        '3 days late | Book the room | In progress | Superheroes',
        '# Late 1',
        'Send the budget | 23 Dec !',
        '# Next 7 days 1',
        'Write the <b>invitation</b> | Sun',
        '# Later 2',
        'Call the venue | 8 Jan 2027',
        'Collect photos',
        '# Done 1',
        'Print the flyers | 20 Dec',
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
    await page.click(page.find('.tdmore'));
    await page.click(page.doc.body.querySelectorAll('[data-run]').find((node) => node.textContent === 'Open in Linear')!);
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

  const STATES = [
    { id: 'DE:s1', name: 'In Progress', key: 'progress' },
    { id: 'DE:s2', name: 'Done', key: 'done' },
  ];
  /** The first task, opened, with two states to move between; `serve` answers the writes. */
  const openedTask = async (serve: Serve): Promise<Page> => {
    const read = taskRead(null);
    const choices = { state: 'ok', states: STATES, labels: [], members: [], present: { stateId: 'DE:s1', priority: 0, due: '2026-12-22', assigneeId: null, labels: [] } };
    const page = await toTasks(await chat({ '/api/chat/task': () => ok({ ...read, task: { ...read.task, states: STATES } }), '/api/chat/task_choices': () => ok(choices), ...serve }));
    await page.click(page.find('.tkfirst'));
    return page;
  };
  const moveTo = async (page: Page, state: string): Promise<void> => {
    await page.click(page.find('.tdstate'));
    await page.click(page.find(`[data-value="${state}"]`));
  };
  const writes = (page: Page, path: string): unknown[] => page.requests.filter((request) => request.path === path).map(({ body }) => body);

  it('shows the new status at once and puts the old one back when the move fails', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await openedTask({ '/api/chat/task_change': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    const chip = () => page.find('.tdstate').textContent;

    await moveTo(page, 'DE:s2');
    const meanwhile = chip();
    answer(ok({ state: 'down' }));
    await flush();

    expect({ meanwhile, after: chip(), said: page.byId('toastw').textContent, sent: writes(page, '/api/chat/task_change') }).toEqual({
      meanwhile: 'Done',
      after: 'In progress',
      said: 'Couldn’t move the task',
      sent: [expect.objectContaining({ id: 'DE:1', stateId: 'DE:s2' })],
    });

    await moveTo(page, 'DE:s2');
    answer(ok({ state: 'ok' }));
    await flush();

    expect(page.byId('toastw').textContent).toBe('');
  });

  it('sends one change of a task at a time, and of the choices made meanwhile only the last', async () => {
    const answers: Array<(reply: Reply) => void> = [];
    const page = await openedTask({ '/api/chat/task_change': () => new Promise<Reply>((resolve) => answers.push(resolve)) });
    const priority = async (value: number) => {
      await page.click(page.find('.ta-chip[data-kind="priority"]'));
      await page.click(page.find(`[data-value="${value}"]`));
    };
    const sent = () => writes(page, '/api/chat/task_change').map((body) => (body as { priority: number }).priority);

    await priority(1);
    await priority(4);
    await priority(2);
    const meanwhile = { sent: sent(), chip: page.find('.ta-chip[data-kind="priority"]').textContent };
    answers[0]!(ok({ state: 'ok' }));
    await flush();

    expect({ meanwhile, sent: sent(), chip: page.find('.ta-chip[data-kind="priority"]').textContent }).toEqual({ meanwhile: { sent: [1], chip: 'High' }, sent: [1, 2], chip: 'High' });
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

  /** What may be chosen for a task of the list. */
  const CHOICES = {
    state: 'ok',
    states: [
      { id: 'DE:s1', name: 'In Progress', key: 'progress' },
      { id: 'DE:s4', name: 'Todo', key: 'todo' },
      { id: 'DE:s5', name: 'Blocked', key: 'progress' },
      { id: 'DE:s2', name: 'Done', key: 'done' },
    ],
    labels: [],
    members: [
      { id: 'DE:u1', name: 'Lena' },
      { id: 'DE:u2', name: 'Mara Lind' },
    ],
    present: { stateId: 'DE:s1', priority: 0, due: null, assigneeId: 'DE:u1', labels: [] },
  };
  const rowNamed = (page: Page, name: string): FakeElement => page.find('.tkpage').querySelectorAll('.tkrow').find((node) => node.textContent.startsWith(name))!;
  /** The menu of a row, by a right click, then one of its entries and a value in it. */
  const fromRow = async (page: Page, name: string, kind: string, value: string): Promise<void> => {
    fire(rowNamed(page, name), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    await page.click(page.find(`.ta-sheet [data-kind="${kind}"]`));
    await page.click(page.find(`.ta-sheet [data-value="${value}"]`));
  };

  /** The menu of a row in a wide window, at the pointer; `onto` brings the mouse to one of its entries and rests it there. */
  const menuAtPointer = async () => {
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok({ ...CHOICES, states: [...CHOICES.states, { id: 'DE:s9', name: 'Cancelled', key: 'canceled' }] }) }));
    page.byId('root').setAttribute('data-side', 'open');
    fire(rowNamed(page, 'Call the venue'), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    const entry = (kind: string) => page.find(`.ta-menu [data-kind="${kind}"]`);
    const onto = async (kind: string, x: number, y: number, ms: number) => {
      fire(entry(kind), 'pointermove', { pointerType: 'mouse', clientX: x, clientY: y });
      await vi.advanceTimersByTimeAsync(ms);
    };
    const windows = () => page.doc.body.querySelectorAll('.ta-sub');
    const shown = () => windows()[0]!.querySelectorAll('.ta-item').map((node) => node.textContent);
    return { page, entry, onto, windows, shown };
  };

  it('shows the choice of the next entry in the same window, beside the same entries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { entry, onto, windows, shown } = await menuAtPointer();

    await onto('state', 100, 20, 120);
    const first = { window: windows()[0]!, entries: [entry('state'), entry('priority')], shown: shown() };
    await onto('priority', 100, 56, 120);

    expect({
      first: first.shown,
      then: shown(),
      sameWindow: windows().length === 1 && windows()[0] === first.window,
      sameEntries: [entry('state') === first.entries[0], entry('priority') === first.entries[1]],
      expanded: [entry('state').getAttribute('aria-expanded'), entry('priority').getAttribute('aria-expanded')],
    }).toEqual({
      // The app's words where Linear's differ only in spelling, and a team's own name as it is.
      first: ['In progress', 'To do', 'Blocked', 'Done', 'Canceled'],
      then: ['No priority', 'Urgent', 'High', 'Medium', 'Low'],
      sameWindow: true,
      sameEntries: [true, true],
      expanded: ['false', 'true'],
    });
  });

  it('keeps the choice for a pointer on its way to the window, until it rests on an entry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { entry, onto, windows } = await menuAtPointer();
    await onto('state', 100, 20, 120);
    // The window stands to the right of the menu.
    Object.assign(windows()[0]!, { getBoundingClientRect: () => ({ left: 270, right: 542, top: 0, bottom: 200 }) });
    const open = () => ['state', 'priority', 'assignee'].find((kind) => entry(kind).getAttribute('aria-expanded') === 'true');

    await onto('priority', 140, 40, 150);
    await onto('assignee', 180, 60, 199);
    const onTheWay = open();
    await vi.advanceTimersByTimeAsync(1);
    const rested = open();
    // Straight down the menu leads nowhere near the window.
    for (const [x, y] of [[180, 300], [180, 340], [180, 380], [180, 420]] as const) await onto('priority', x, y, 0);
    await vi.advanceTimersByTimeAsync(120);

    expect({ onTheWay, rested, down: open() }).toEqual({ onTheWay: 'state', rested: 'assignee', down: 'priority' });
  });

  it('keeps the choice under its chip when the chips are drawn anew', async () => {
    let answer = (_reply: Reply): void => {};
    const teams = () => ok({ state: 'ok', teams: [{ id: 'DE:team', name: 'Events', workspace: 'Germany' }] });
    const page = await toTasks(await chat({ '/api/chat/task_teams': teams, '/api/chat/task_choices': () => new Promise<Reply>((resolve) => (answer = resolve)) }));
    page.byId('root').setAttribute('data-side', 'open');
    const at = (left: number, top: number, width: number, height: number) => () => ({ left, top, width, height, right: left + width, bottom: top + height });
    Object.assign(page.byId('root'), { getBoundingClientRect: at(0, 0, 1440, 900) });
    await page.click(page.find('.tkaddbtn'));
    const chip = page.find('.ta-form .ta-chip[data-kind="assignee"]');
    // As in a browser, a node that has left the page has no box.
    Object.assign(chip, { getBoundingClientRect: () => (chip.isConnected ? at(500, 300, 120, 36) : at(0, 0, 0, 0))() });
    await page.click(chip);
    const window = page.find('.ta-sub');
    const place = () => [window.style.left, window.style.top];
    const before = place();

    answer(ok(CHOICES));
    await flush();

    expect({ drawnAnew: !chip.isConnected, before, after: place() }).toEqual({ drawnAnew: true, before: ['500px', '342px'], after: ['500px', '342px'] });
  });

  it('moves a row at once on a choice from its menu, and puts it back with a line when Linear does not take it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    let answer = (_reply: Reply): void => {};
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok(CHOICES), '/api/chat/task_change': () => new Promise<Reply>((resolve) => (answer = resolve)) }));
    const before = listed(page);

    await fromRow(page, 'Call the venue', 'state', 'DE:s2');
    const meanwhile = listed(page);
    answer(ok({ state: 'down' }));
    await flush();

    expect({ count: meanwhile[0], meanwhile: meanwhile.slice(-5), after: listed(page), said: page.byId('toastw').textContent }).toEqual({
      count: '2 of 6 done',
      meanwhile: ['# Later 1', 'Collect photos', '# Done 2', 'Call the venue | 8 Jan 2027', 'Print the flyers | 20 Dec'],
      after: before,
      said: 'Couldn’t move the task',
    });
  });

  it('gives the tile to the next most urgent task, and no late day to the one just marked done', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok(CHOICES), '/api/chat/task_change': () => ok({ state: 'ok' }) }));

    fire(page.find('.tkfirst'), 'keydown', { key: 'ContextMenu' });
    await flush();
    await page.click(page.find('.ta-sheet [data-kind="state"]'));
    await page.click(page.find('.ta-sheet [data-value="DE:s2"]'));

    expect(listed(page)).toEqual([
      '2 of 6 done',
      '2 days late | Send the budget | In progress | Superheroes',
      '# Next 7 days 1',
      'Write the <b>invitation</b> | Sun',
      '# Later 2',
      'Call the venue | 8 Jan 2027',
      'Collect photos',
      '# Done 2',
      'Book the room | 22 Dec',
      'Print the flyers | 20 Dec',
    ]);
  });

  it('drops the labels ticked while a change of them went unconfirmed, and shows the ones Linear holds', async () => {
    const both = [
      { id: 'DE:l1', name: 'Design' },
      { id: 'DE:l2', name: 'Event' },
    ];
    let held = both;
    let answer = (_reply: Reply): void => {};
    let changes = 0;
    const page = await toTasks(
      await chat({
        '/api/chat/task_choices': () => ok({ ...CHOICES, labels: both, present: { ...CHOICES.present, labels: held } }),
        // The first answer is waited for; a second request would be taken.
        '/api/chat/task_change': () => ((changes += 1), changes === 1 ? new Promise<Reply>((resolve) => (answer = resolve)) : ok({ state: 'ok' })),
      }),
    );
    const ticked = () => page.doc.body.querySelectorAll('.ta-sheet [data-value]').filter((node) => node.getAttribute('aria-checked') === 'true').map((node) => node.textContent);

    await fromRow(page, 'Call the venue', 'labels', 'DE:l1');
    await page.click(page.find('.ta-sheet [data-value="DE:l2"]'));
    const meanwhile = ticked();
    // Linear took the first one off; the answer was lost.
    held = [both[1]!];
    answer(ok({ state: 'unsure' }));
    await flush();

    expect({ meanwhile, after: ticked(), said: page.byId('toastw').textContent, sent: writes(page, '/api/chat/task_change') }).toEqual({
      meanwhile: [],
      after: ['Event'],
      said: 'Couldn’t confirm the change',
      sent: [{ initData: 'query_id=TEST', id: 'DE:4', labels: { added: [], removed: ['DE:l1'] } }],
    });
  });

  it('keeps Undo within reach: again after one that failed, past a success note and past a newer one', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
    const listing = { ...TASKS, groups: TASKS.groups.map((group) => ({ ...group, tasks: group.tasks.map((one) => ({ ...one, url: link(one.id.slice(3)) })) })) };
    const undos: Reply[] = [ok({ state: 'ok' }), ok({ state: 'down' }), ok({ state: 'ok' })];
    const page = await toTasks(
      await chat(
        {
          '/api/chat/tasks': () => ok(listing),
          '/api/chat/task_choices': () => ok({ ...CHOICES, states: [...CHOICES.states, { id: 'DE:s9', name: 'Canceled', key: 'canceled' }] }),
          '/api/chat/task_change': (body) => ok({ state: 'ok', undo: `undo-${(body as { id: string }).id}` }),
          '/api/chat/task_undo': () => undos.shift()!,
        },
        true,
        { navigator: { clipboard: { writeText: () => Promise.resolve() } } },
      ),
    );
    /** The words of the note that stands, and whether it offers Undo. */
    const note = () =>
      page.doc.body
        .querySelectorAll('.toast')
        .filter((node) => !node.classList.contains('leaving'))
        .map((node) => [node.querySelectorAll('span')[0]!.textContent, node.querySelector('[data-nav="undo"]') !== null]);
    const wait = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    };
    const undo = async () => {
      await page.click(page.find('.toast [data-nav="undo"]'));
      await wait(500);
    };

    await fromRow(page, 'Send the budget', 'assignee', 'DE:u2');
    await wait(2000);
    await fromRow(page, 'Collect photos', 'state', 'DE:s9');
    await wait(500);
    const newer = note();

    fire(rowNamed(page, 'Call the venue'), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').find((node) => node.textContent === 'Copy link')!);
    await wait(500);
    const copied = note();

    // The newer one is taken: the first comes back for the time it had left.
    await undo();
    const older = note();
    await undo();
    const offeredAgain = note();
    await undo();

    expect({ newer, copied, older, offeredAgain, after: note(), tokens: writes(page, '/api/chat/task_undo').map((body) => (body as { undo: string }).undo) }).toEqual({
      newer: [['Task canceled', true]],
      copied: [['Task canceled', true]],
      older: [['Given to Mara Lind', true]],
      offeredAgain: [['Couldn’t undo', true]],
      after: [],
      tokens: ['undo-DE:5', 'undo-DE:2', 'undo-DE:2'],
    });
  });

  it('takes a task given away off the list, and on Undo has it back where it stood before the server answers', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    let given = false;
    let undone = (_reply: Reply): void => {};
    const without = { ...TASKS, open: 4, total: 5, groups: TASKS.groups.map((group) => ({ ...group, tasks: group.tasks.filter((one) => one.id !== 'DE:2') })) };
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(given ? without : TASKS),
        '/api/chat/task_choices': () => ok(CHOICES),
        '/api/chat/task_change': () => ((given = true), ok({ state: 'ok', undo: 'u-1' })),
        '/api/chat/task_undo': () => new Promise<Reply>((resolve) => (undone = resolve)),
      }),
    );
    const before = listed(page);

    await fromRow(page, 'Send the budget', 'assignee', 'DE:u2');
    const away = { listed: listed(page).filter((line) => line.startsWith('Send') || line.endsWith('done')), said: page.find('.toast').querySelectorAll('span')[0]!.textContent };
    await page.click(page.find('.toast [data-nav="undo"]'));
    const meanwhile = listed(page);
    given = false;
    undone(ok({ state: 'ok' }));
    await flush();

    expect({ away, meanwhile, after: listed(page), sent: writes(page, '/api/chat/task_change'), undo: writes(page, '/api/chat/task_undo') }).toEqual({
      away: { listed: ['1 of 5 done'], said: 'Given to Mara Lind' },
      meanwhile: before,
      after: before,
      sent: [expect.objectContaining({ id: 'DE:2', assignee: 'DE:u2' })],
      undo: [expect.objectContaining({ undo: 'u-1' })],
    });
  });

  /** The list as a leader reads it: every task is one of their own that may be deleted. */
  const OWN = { ...TASKS, groups: TASKS.groups.map((group) => ({ ...group, tasks: group.tasks.map((one) => ({ ...one, mayDelete: true })) })) };
  /** The questions before a delete that stand, not the ones on their way out. */
  const questions = (page: Page) => page.doc.body.querySelectorAll('.ta-question').filter((node) => !node.classList.contains('leaving'));
  /** An icon button by its name. */
  const nameOf = (node: FakeElement): string => node.getAttribute('aria-label') ?? node.textContent;
  /** What the question says and offers; null while none stands. */
  const asked = (page: Page) => {
    const sheet = questions(page)[0];
    if (sheet === undefined) return null;
    const buttons = sheet.querySelectorAll('.ta-actions button').filter((node) => !node.hidden);
    return { title: page.find('h2', sheet).textContent, line: page.find('.ta-too', sheet).textContent, buttons: buttons.map((node) => `${nameOf(node)}${node.disabled ? ' (not yet)' : ''}`) };
  };
  const answerIt = (page: Page, words: 'Delete' | 'Cancel' | 'Try again'): FakeElement => questions(page)[0]!.querySelectorAll('.ta-actions button').find((node) => nameOf(node) === words)!;
  /** The menu of a row, by a right click, and its Delete. */
  const askDelete = async (page: Page, name: string): Promise<void> => {
    fire(rowNamed(page, name), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    // The last one: a menu opened before may still be on its way out.
    await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').findLast((node) => node.textContent === 'Delete')!);
  };
  const noteShown = (page: Page) =>
    page.doc.body
      .querySelectorAll('.toast')
      .filter((node) => !node.classList.contains('leaving'))
      .map((node) => [node.querySelectorAll('span')[0]!.textContent, node.querySelector('[data-nav="undo"]') !== null]);

  it('offers Delete, last and apart, only for a task the server says may be deleted', async () => {
    const own = { ...TASKS, groups: TASKS.groups.map((group) => ({ ...group, tasks: group.tasks.map((one) => (one.id === 'DE:4' ? { ...one, mayDelete: true } : one)) })) };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(own), '/api/chat/task_choices': () => ok(CHOICES) }));
    /** The last two things in the menu of a row: a line, or the words of an entry. */
    const end = async (name: string) => {
      fire(rowNamed(page, name), 'contextmenu', { clientX: 10, clientY: 10 });
      await flush();
      const sheet = page.doc.body.querySelectorAll('.ta-sheet').find((node) => !node.classList.contains('leaving'))!;
      const nodes = page.find('.ta-list', sheet).childNodes as FakeElement[];
      const last = nodes.slice(-2).map((node) => (node.classList.contains('ta-sep') ? '-' : node.textContent));
      await page.back();
      return last;
    };

    expect([await end('Call the venue'), await end('Collect photos')]).toEqual([
      ['-', 'Delete'],
      ['Edit', 'Ask Rais'],
    ]);
  });

  it('asks one question that names the task and how many sub-tasks go with it, and deletes nothing on Cancel', async () => {
    let read = (_reply: Reply): void => {};
    const counts: Record<string, number> = { 'DE:5': 0, 'DE:2': 1 };
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(OWN),
        '/api/chat/task_choices': (body) => {
          const { id } = body as { id: string };
          return id === 'DE:4' ? new Promise<Reply>((resolve) => (read = resolve)) : ok({ ...CHOICES, subTasks: counts[id] });
        },
      }),
    );
    const cancel = async () => {
      await page.click(answerIt(page, 'Cancel'));
      return asked(page);
    };

    await askDelete(page, 'Call the venue');
    const unread = asked(page);
    const focused = page.doc.activeElement === answerIt(page, 'Cancel');
    read(ok({ ...CHOICES, subTasks: 3 }));
    await flush();
    const three = asked(page);
    const closed = await cancel();
    const back = page.doc.activeElement === rowNamed(page, 'Call the venue');
    await askDelete(page, 'Collect photos');
    const none = asked(page);
    await cancel();
    await askDelete(page, 'Send the budget');

    expect({ unread, focused, three, closed, back, none, one: asked(page)?.line, sent: writes(page, '/api/chat/task_delete') }).toEqual({
      unread: { title: 'Delete “Call the venue”?', line: '', buttons: ['Cancel', 'Delete (not yet)'] },
      focused: true,
      three: { title: 'Delete “Call the venue”?', line: 'Its 3 sub-tasks go too.', buttons: ['Cancel', 'Delete'] },
      closed: null,
      back: true,
      none: { title: 'Delete “Collect photos”?', line: '', buttons: ['Cancel', 'Delete'] },
      one: 'Its sub-task goes too.',
      sent: [],
    });
  });

  it('says in the words of the server that a task is not deleted here, with nothing to press but Close', async () => {
    const refusal = 'This task has parts you cannot see, so it cannot be deleted here.';
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(OWN), '/api/chat/task_choices': () => ok({ ...CHOICES, refusal }) }));

    await askDelete(page, 'Call the venue');

    expect(asked(page)).toEqual({ title: 'Delete “Call the venue”?', line: 'This task has parts you cannot see, so it cannot be deleted here.', buttons: ['Close'] });
  });

  it('names whose parts go with a task for several people', async () => {
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(OWN), '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 2, parts: ['Malika', 'Rustam'] }) }));

    await askDelete(page, 'Call the venue');

    expect(asked(page)).toEqual({ title: 'Delete “Call the venue”?', line: '2 parts: Malika, Rustam.', buttons: ['Cancel', 'Delete'] });
  });


  /** The first task as a part Lena has of a task for three people, one of whom is done. */
  const SHARED = {
    list: { ...TASKS, groups: [{ key: 'progress', tasks: [{ ...TASKS.groups[0]!.tasks[0]!, shared: { others: 1, total: 3, rest: true } }] }] },
    read: {
      state: 'ok',
      task: {
        ...taskRead(null).task,
        states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }, { id: 'DE:s3', name: 'Done', key: 'done' }],
        askedBy: 'Dilnoza',
        people: [{ name: 'Lena', done: false, mine: true, rest: true }, { name: 'Rustam', done: true }, { name: 'Timur', done: false }],
      },
    },
  };
  /** The count of the row, the count of People and what each person's row ends with. */
  const counted = (page: Page): string[] => [
    page.find('.tkparts').textContent,
    page.find('span', page.find('.tkhead', page.find('.tdpage'))).textContent,
    ...page.find('.tdpeople').querySelectorAll('.tddone, .tdmark').map((node) => node.getAttribute('aria-label') ?? node.textContent),
  ];

  it('marks the reader done from their own row at once, with the counts of the task and of the list', async () => {
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(SHARED.list), '/api/chat/task': () => ok(SHARED.read), '/api/chat/task_change': () => new Promise<Reply>(() => {}) }));
    await page.click(page.find('.tkfirst'));
    expect(counted(page)).toEqual(['1 of 3 done', '1 of 3 done', 'Mark your part done', 'Rustam, done', 'Timur, open']);

    await page.click(page.find('.tddone'));

    expect(counted(page)).toEqual(['2 of 3 done', '2 of 3 done', 'Lena, done', 'Rustam, done', 'Timur, open']);
    expect(writes(page, '/api/chat/task_change')).toMatchObject([{ id: 'DE:1', stateId: 'DE:s3' }]);
  });

  it('takes the reader’s Done back, button and counts, when Linear does not take it', async () => {
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(SHARED.list), '/api/chat/task': () => ok(SHARED.read), '/api/chat/task_change': () => ok({ state: 'down' }) }));
    await page.click(page.find('.tkfirst'));

    await page.click(page.find('.tddone'));

    expect(counted(page)).toEqual(['1 of 3 done', '1 of 3 done', 'Mark your part done', 'Rustam, done', 'Timur, open']);
    expect(page.find('.toast').textContent).toContain('Couldn’t move the task');
  });

  it('shows the text of the task on a part that holds only the line on who asked', async () => {
    const read = { state: 'ok', task: { ...SHARED.read.task, text: 'Requested by Dilnoza through RaisBobo.', sharedText: 'Chairs and sound.' } };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(SHARED.list), '/api/chat/task': () => ok(read) }));

    await page.click(page.find('.tkfirst'));

    expect(page.find('.tdmd', page.find('.tdpage')).textContent).toBe('Chairs and sound.');
  });

  it('shows the main task to whoever asked with nothing to change and Delete as the whole menu', async () => {
    const read = { state: 'ok', task: { ...SHARED.read.task, readOnly: true, askedBy: 'you', mayDelete: true, people: [{ name: 'Rustam', done: true }, { name: 'Timur', done: false }] } };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(SHARED.list), '/api/chat/task': () => ok(read), '/api/chat/task_choices': () => ok({ state: 'ok', subTasks: 2, parts: ['Rustam', 'Timur'] }) }));
    await page.click(page.find('.tkfirst'));
    const task = page.find('.tdpage');

    expect([page.find('.tdby', task).textContent, task.querySelectorAll('button.ta-chip, .tddone').length, page.find('.tddock', task).hidden]).toEqual(['Asked by you', 0, true]);
    await page.click(page.find('.tdmore', task));

    expect(page.doc.body.querySelectorAll('.ta-item').map((node) => node.textContent)).toEqual(['Delete']);
  });
  it('takes a deleted task off the list at once, and on Undo has it back where it stood', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    let deleted = (_reply: Reply): void => {};
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(OWN),
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }),
        '/api/chat/task_delete': () => new Promise<Reply>((resolve) => (deleted = resolve)),
        '/api/chat/task_undo': () => ok({ state: 'ok' }),
      }),
    );
    const before = listed(page);

    await askDelete(page, 'Send the budget');
    await page.click(answerIt(page, 'Delete'));
    const meanwhile = listed(page).filter((line) => line.startsWith('Send') || line.endsWith('done'));
    deleted(ok({ state: 'ok', undo: 'u-9' }));
    await flush();
    const note = noteShown(page);
    await page.click(page.find('.toast [data-nav="undo"]'));

    expect({ meanwhile, note, after: listed(page), sent: writes(page, '/api/chat/task_delete'), undo: writes(page, '/api/chat/task_undo') }).toEqual({
      meanwhile: ['1 of 5 done'],
      note: [['Deleted', true]],
      after: before,
      sent: [{ initData: 'query_id=TEST', id: 'DE:2', subTasks: 0 }],
      undo: [{ initData: 'query_id=TEST', undo: 'u-9' }],
    });
  });

  /** A finger or the mouse on a control: the press, then its click. */
  const tap = async (control: FakeElement): Promise<void> => {
    fire(control, 'pointerdown');
    fire(control, 'click', { detail: 1 });
    await flush();
  };

  it('sends one delete for two presses, and lets the second tap of a double tap land on nothing under the sheet', async () => {
    vi.useFakeTimers();
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(OWN), '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }), '/api/chat/task_delete': () => ok({ state: 'ok', undo: 'u-9' }), '/api/chat/task': () => ok(taskRead(null)) }));
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const taskShown = () => isOpen(page, '.tdpage');

    await askDelete(page, 'Call the venue');
    await wait(400);
    const button = answerIt(page, 'Delete');
    await tap(button);
    fire(button, 'click');
    await wait(349);
    await tap(page.find('.toast [data-nav="dismiss"]'));
    await tap(rowNamed(page, 'Collect photos'));
    const second = { note: noteShown(page), task: taskShown() };
    await wait(1);
    await tap(rowNamed(page, 'Collect photos'));

    expect({ second, after: taskShown(), sent: writes(page, '/api/chat/task_delete') }).toEqual({
      second: { note: [['Deleted', true]], task: false },
      after: true,
      sent: [{ initData: 'query_id=TEST', id: 'DE:4', subTasks: 0 }],
    });
  });

  it.each([
    ['is refused', { status: 403, body: { state: 'not_available' } }, 'Couldn’t delete the task'],
    ['is refused for a part they cannot see', ok({ state: 'hidden', line: 'This task has parts you cannot see, so it cannot be deleted here.' }), 'This task has parts you cannot see, so it cannot be deleted here.'],
    ['would be the eleventh of the day', ok({ state: 'limit' }), 'That was the 10th today. More tomorrow.'],
    ['could not be confirmed', ok({ state: 'unsure' }), 'Couldn’t confirm the delete'],
  ])('brings the row back and says why when a delete %s', async (_name, reply, words) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    let reads = 0;
    const page = await toTasks(
      await chat({
        // A read after the first one is never answered, so that only the page can have brought the row back.
        '/api/chat/tasks': () => ((reads += 1), reads === 1 ? ok(OWN) : new Promise<Reply>(() => {})),
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }),
        '/api/chat/task_delete': () => reply,
      }),
    );
    const before = listed(page);

    await askDelete(page, 'Call the venue');
    await page.click(answerIt(page, 'Delete'));

    expect({ rows: listed(page), note: noteShown(page) }).toEqual({ rows: before, note: [[words, false]] });
  });

  it('keeps the row of a task that somebody else deleted away, and says so', async () => {
    let reads = 0;
    const page = await toTasks(
      await chat({
        // The read after the answer never comes, so that the page alone keeps the row away.
        '/api/chat/tasks': () => ((reads += 1), reads === 1 ? ok(OWN) : new Promise<Reply>(() => {})),
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }),
        '/api/chat/task_delete': () => ok({ state: 'gone' }),
      }),
    );

    await askDelete(page, 'Call the venue');
    await page.click(answerIt(page, 'Delete'));

    expect({ row: rowNamed(page, 'Call the venue'), note: noteShown(page), reads }).toEqual({ row: undefined, note: [['Somebody already deleted it.', false]], reads: 2 });
  });

  it('says that a task deleted elsewhere is not there when its choices are refused, and reads the list so that the row goes', async () => {
    let gone: string[] = [];
    const listing = () => ({ ...OWN, groups: OWN.groups.map((group) => ({ ...group, tasks: group.tasks.filter((one) => !gone.includes(one.id)) })) });
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(listing()), '/api/chat/task_choices': () => ({ status: 403, body: { state: 'not_available' } }) }));

    gone = ['DE:4'];
    await askDelete(page, 'Call the venue');
    const question = { asked: asked(page), row: rowNamed(page, 'Call the venue') };
    await page.click(questions(page)[0]!.querySelector('.ta-actions .sec')!);
    gone = ['DE:4', 'DE:5'];
    fire(rowNamed(page, 'Collect photos'), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    const sheet = () => page.doc.body.querySelectorAll('.ta-sheet').find((node) => !node.classList.contains('leaving'));
    const choice: Record<string, unknown> = {};
    for (const kind of ['state', 'due']) {
      await page.click(page.find(`[data-kind="${kind}"]`, sheet()));
      choice[kind] = [page.find('.ta-opts', sheet()).querySelectorAll('p, button').map((node) => node.textContent)];
      await page.click(page.find('.ta-way', sheet()));
    }
    await page.click(page.find('[data-kind="state"]', sheet()));
    await page.click(page.find('[data-close]', sheet()));

    expect({ question, choice, closed: sheet() === undefined, row: rowNamed(page, 'Collect photos') }).toEqual({
      question: { asked: { title: 'Delete “Call the venue”?', line: 'This task is not there any more.', buttons: ['Close'] }, row: undefined },
      choice: { state: [['This task is not there any more.', 'Close']], due: [['This task is not there any more.', 'Close']] },
      closed: true,
      row: undefined,
    });
  });

  it.each<[string, Reply]>([
    ['was not read', ok({ state: 'down' })],
    ['is missing from the choices', ok(CHOICES)],
  ])('offers no Delete while the number of sub-tasks %s, and reads it again on Try again', async (_name, first) => {
    const replies = [first, ok({ ...CHOICES, subTasks: 2 })];
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(OWN), '/api/chat/task_choices': () => replies.shift()! }));

    await askDelete(page, 'Call the venue');
    const unread = asked(page);
    await page.click(answerIt(page, 'Try again'));

    expect({ unread, read: asked(page) }).toEqual({
      unread: { title: 'Delete “Call the venue”?', line: 'Linear did not answer', buttons: ['Cancel', 'Try again'] },
      read: { title: 'Delete “Call the venue”?', line: 'Its 2 sub-tasks go too.', buttons: ['Cancel', 'Delete'] },
    });
  });

  it.each<[string, Reply, Reply, unknown[]]>([
    ['went through', ok({ state: 'ok' }), ok(taskRead(null)), []],
    ['is refused as the task is back already', { status: 403, body: { state: 'not_available' } }, ok(taskRead(null)), []],
    ['is refused and the task is not there', { status: 403, body: { state: 'not_available' } }, { status: 403, body: { state: 'not_available' } }, [['Couldn’t undo', false]]],
  ])('offers Undo again while the server holds it after an unconfirmed one, and says nothing wrong unless the task stays away: the second %s', async (_name, second, read, note) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const replies = [ok({ state: 'unsure' }), second];
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(OWN),
        '/api/chat/task': () => read,
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }),
        '/api/chat/task_delete': () => ok({ state: 'ok', undo: 'u-9' }),
        '/api/chat/task_undo': () => replies.shift()!,
      }),
    );

    await askDelete(page, 'Call the venue');
    await page.click(answerIt(page, 'Delete'));
    await page.click(page.find('.toast [data-nav="undo"]'));
    const unsure = noteShown(page);
    await page.click(page.doc.body.querySelectorAll('.toast').find((node) => !node.classList.contains('leaving'))!.querySelector('[data-nav="undo"]')!);

    expect({ unsure, undo: writes(page, '/api/chat/task_undo').map((body) => (body as { undo: string }).undo), after: noteShown(page) }).toEqual({
      unsure: [['Couldn’t confirm the undo', true]],
      undo: ['u-9', 'u-9'],
      after: note,
    });
  });

  it.each<[string, string, number, unknown[]]>([
    ['40 seconds later', '40.000', 20_000, [['Deleted', true]]],
    // The server still holds it, but not long enough for a press.
    ['57 seconds later', '57.000', 3000, []],
  ])('takes the note of a delete away 55 seconds after the first press, also under a pointer: found by a press %s, after an unconfirmed answer', async (_when, second, left, shown) => {
    vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
    const replies = [ok({ state: 'unsure' }), ok({ state: 'ok', undo: 'u-9', left })];
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(OWN), '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }), '/api/chat/task_delete': () => replies.shift()! }));
    const press = async () => {
      await askDelete(page, 'Call the venue');
      await page.click(answerIt(page, 'Delete'));
    };
    const waitTo = async (at: string) => {
      await vi.advanceTimersByTimeAsync(Date.parse(`2026-12-25T10:00:${at}Z`) - Date.now());
      await flush();
    };

    await press();
    await waitTo(second);
    await press();
    const found = noteShown(page);
    if (found.length > 0) fire(page.find('.toast'), 'pointerenter');
    await waitTo(second < '54.999' ? '54.999' : second);
    const before = noteShown(page);
    await waitTo(second < '55.000' ? '55.000' : second);

    expect({ found, before, after: noteShown(page) }).toEqual({ found: shown, before: shown, after: [] });
  });

  it('leads the keyboard to Undo after a choice made with it, back to the row, and on to the row in its place', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(OWN),
        '/api/chat/task_choices': () => ok({ ...CHOICES, states: [...CHOICES.states, { id: 'DE:s9', name: 'Canceled', key: 'canceled' }], subTasks: 0 }),
        '/api/chat/task_delete': () => ok({ state: 'ok', undo: 'u-9' }),
        '/api/chat/task_change': () => ok({ state: 'ok', undo: 'u-10' }),
        '/api/chat/task_undo': () => ok({ state: 'ok' }),
      }),
    );
    const key = async (control: FakeElement) => {
      fire(control, 'click', { detail: 0 });
      await flush();
    };
    /** The row, or the name of the control, that the focus is on. */
    const at = () => {
      const focused = page.doc.activeElement;
      return focused.classList.contains('tkrow') ? page.find('.tkname', focused).textContent : focused.getAttribute('aria-label');
    };
    const deletes = async () => {
      await askDelete(page, 'Call the venue');
      await key(answerIt(page, 'Delete'));
    };
    const cancels = async () => {
      fire(rowNamed(page, 'Call the venue'), 'contextmenu', { clientX: 10, clientY: 10 });
      await flush();
      // The last ones: a menu chosen from before may still be on its way out.
      await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-kind="state"]').at(-1)!);
      await key(page.doc.body.querySelectorAll('.ta-sheet [data-value="DE:s9"]').at(-1)!);
    };
    const path = async (choose: () => Promise<void>) => {
      await choose();
      const chosen = at();
      await key(page.find('.toast [data-nav="undo"]'));
      const undone = at();
      await choose();
      await vi.advanceTimersByTimeAsync(55_000);
      await flush();
      return [chosen, undone, at()];
    };

    const deleted = await path(deletes);
    // Back again for the second way, as a new read would have it.
    await page.telegram('activated');

    expect(deleted).toEqual(['Undo', 'Call the venue', 'Collect photos']);
    expect(await path(cancels)).toEqual(['Undo', 'Call the venue', 'Collect photos']);
  });

  it('asks again with the new number when the sub-tasks are others by now, and deletes with that number', async () => {
    const replies: Reply[] = [ok({ state: 'subtasks', count: 4 }), ok({ state: 'ok', undo: 'u-9' })];
    const without = { ...OWN, groups: OWN.groups.filter((group) => group.key !== 'todo') };
    const page = await toTasks(
      await chat({
        // Once deleted it is no longer listed, as in Linear.
        '/api/chat/tasks': () => ok(replies.length === 0 ? without : OWN),
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 3 }),
        '/api/chat/task_delete': () => replies.shift()!,
      }),
    );

    await askDelete(page, 'Call the venue');
    await page.click(answerIt(page, 'Delete'));
    const stands = () => rowNamed(page, 'Call the venue') !== undefined;
    const again = { question: asked(page), row: stands(), note: noteShown(page) };
    await page.click(answerIt(page, 'Delete'));

    expect({ again, sent: writes(page, '/api/chat/task_delete').map((body) => (body as { subTasks: number }).subTasks), row: stands() }).toEqual({
      again: { question: { title: 'Delete “Call the venue”?', line: 'Its 4 sub-tasks go too.', buttons: ['Cancel', 'Delete'] }, row: true, note: [] },
      sent: [3, 4],
      row: false,
    });
  });

  it('keeps a task opened from the chat until the delete is answered, asking again over it', async () => {
    const replies: Array<(reply: Reply) => void> = [];
    const read = taskRead(null);
    const page = await chat(
      {
        '/api/chat/link_target': () => ok({ state: 'ok', kind: 'task', id: 'DE:1', title: 'Book the room', line: 'UZ-1', status: 'progress' }),
        '/api/chat/task': () => ok({ ...read, task: { ...read.task, mayDelete: true } }),
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }),
        '/api/chat/task_delete': () => new Promise<Reply>((resolve) => replies.push(resolve)),
      },
      true,
      { startParam: 't_uzsu_UZ-1', authDate: '1781000000' },
    );
    const remove = async () => {
      await page.click(page.find('.tdmore'));
      await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').find((node) => node.textContent === 'Delete')!);
      await page.click(answerIt(page, 'Delete'));
    };

    await remove();
    const waiting = isOpen(page, '.tdpage');
    replies[0]!(ok({ state: 'subtasks', count: 2 }));
    await flush();
    const again = { line: asked(page)?.line, task: page.doc.body.querySelector('.tdpage')!.hidden };
    await page.click(answerIt(page, 'Delete'));
    replies[1]!(ok({ state: 'ok', undo: 'u-9' }));
    await flush();

    expect({ waiting, again, task: isOpen(page, '.tdpage'), note: noteShown(page) }).toEqual({ waiting: true, again: { line: 'Its 2 sub-tasks go too.', task: false }, task: false, note: [['Deleted', true]] });
  });

  it('does not ask again over another task, nor over the list for a task opened from the chat', async () => {
    const replies: Array<(reply: Reply) => void> = [];
    const read = taskRead(null);
    const page = await chat(
      {
        '/api/chat/link_target': () => ok({ state: 'ok', kind: 'task', id: 'DE:1', title: 'Book the room', line: 'UZ-1', status: 'progress' }),
        '/api/chat/tasks': () => ok(OWN),
        '/api/chat/task': () => ok({ ...read, task: { ...read.task, mayDelete: true } }),
        '/api/chat/task_choices': () => ok({ ...CHOICES, subTasks: 0 }),
        '/api/chat/task_delete': () => new Promise<Reply>((resolve) => replies.push(resolve)),
      },
      true,
      { startParam: 't_uzsu_UZ-1', authDate: '1781000000' },
    );
    await page.click(page.find('.tdmore'));
    await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').find((node) => node.textContent === 'Delete')!);
    await page.click(answerIt(page, 'Delete'));
    await page.back();
    await toTasks(page);
    replies[0]!(ok({ state: 'subtasks', count: 2 }));
    await flush();
    const list = { asked: asked(page), note: noteShown(page) };

    await askDelete(page, 'Call the venue');
    await page.click(answerIt(page, 'Delete'));
    await page.click(rowNamed(page, 'Collect photos'));
    replies[1]!(ok({ state: 'subtasks', count: 2 }));
    await flush();

    const failed = { asked: null, note: [['Couldn’t delete the task', false]] };
    expect({ list, task: isOpen(page, '.tdpage'), other: { asked: asked(page), note: noteShown(page) } }).toEqual({ list: failed, task: true, other: failed });
  });

  it.each<[string, number]>([['the mouse', 1], ['the keyboard', 0]])('closes the menu at the pointer on Tab and puts the focus back on the dots, opened by %s', async (_how, detail) => {
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok(CHOICES) }));
    // A wide window, where the menu stands at the pointer.
    page.byId('root').setAttribute('data-side', 'open');
    const dots = page.find('[aria-label="More for Call the venue"]');
    const menus = () => page.doc.body.querySelectorAll('.ta-layer').filter((node) => !node.classList.contains('leaving')).length;

    fire(dots, 'click', { detail });
    await flush();
    const open = menus();
    fire(page.doc.activeElement, 'keydown', { key: 'Tab' });
    await flush();

    expect([open, menus(), page.doc.activeElement.getAttribute('aria-label')]).toEqual([1, 0, 'More for Call the venue']);
  });

  it('opens a task’s menu after a long press or by its dots without opening the task, and not when the finger moves away', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok(CHOICES), '/api/chat/task': () => ok(taskRead(null)) }));
    const press = (name: string) => fire(rowNamed(page, name), 'pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 10, clientY: 100 });
    const sheets = () => page.doc.body.querySelectorAll('.ta-sheet').filter((node) => !node.classList.contains('leaving'));
    const menus = () => sheets().length;

    press('Call the venue');
    fire(rowNamed(page, 'Call the venue'), 'pointermove', { clientX: 10, clientY: 60 });
    await vi.advanceTimersByTimeAsync(600);
    const scrolled = menus();

    press('Call the venue');
    await vi.advanceTimersByTimeAsync(449);
    const early = menus();
    await vi.advanceTimersByTimeAsync(1);
    fire(rowNamed(page, 'Call the venue'), 'pointerup', { pointerType: 'touch' });
    await page.click(rowNamed(page, 'Call the venue'));

    const pressed = { scrolled, early, menu: menus(), task: isOpen(page, '.tdpage'), title: page.find('.ta-sheet h2').textContent };
    const tapped: unknown[] = [];
    for (const name of ['Call the venue', 'Book the room']) {
      await page.back();
      const dots = page.find(`[aria-label="More for ${name}"]`);
      await page.click(dots);
      const open = { menu: menus(), task: isOpen(page, '.tdpage'), title: page.find('h2', sheets()[0]).textContent };
      await page.back();
      tapped.push({ ...open, after: menus(), focus: page.doc.activeElement === dots });
    }

    expect({ pressed, tapped }).toEqual({
      pressed: { scrolled: 0, early: 0, menu: 1, task: false, title: 'Call the venue' },
      tapped: [
        { menu: 1, task: false, title: 'Call the venue', after: 0, focus: true },
        { menu: 1, task: false, title: 'Book the room', after: 0, focus: true },
      ],
    });
  });

  it('leaves the list where it is when a task’s menu opens and closes, on the first task, a middle one and the last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok(CHOICES) }, true, { finePointer: false }));
    // A sheet that is high enough to lie over every row.
    page.doc.layout = (node) => (node.classList.contains('sheet') ? 400 : undefined);
    const list = page.find('.tkpage .mbody');
    Object.assign(list, { scrollHeight: 2000, clientHeight: 600 });
    list.scrollTop = 120;
    const opener = (name: string) => page.find('.tkpage').querySelectorAll('[data-action="tk-open"]').find((node) => node.textContent.includes(name))!;
    const ways: Record<string, (name: string) => Promise<unknown>> = {
      hold: async (name) => {
        fire(opener(name), 'pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 10, clientY: 100 });
        await vi.advanceTimersByTimeAsync(450);
        fire(opener(name), 'pointerup', { pointerType: 'touch' });
        // The click that ends a long press, which does nothing.
        await page.click(opener(name));
      },
      dots: (name) => page.click(page.find(`[aria-label="More for ${name}"]`)),
      keyboard: async (name) => (fire(opener(name), 'keydown', { key: 'ContextMenu' }), flush()),
    };
    const moved: unknown[] = [];

    for (const name of ['Book the room', 'Call the venue', 'Print the flyers']) {
      for (const [way, press] of Object.entries(ways)) {
        await press(name);
        const opened = [page.find('.ta-sheet h2').textContent, list.scrollTop];
        await page.back();
        // A closed sheet takes the presses that fall right after it.
        await vi.advanceTimersByTimeAsync(1000);
        moved.push([way, ...opened, list.scrollTop]);
      }
    }

    expect(moved).toEqual(['Book the room', 'Call the venue', 'Print the flyers'].flatMap((name) => ['hold', 'dots', 'keyboard'].map((way) => [way, name, 120, 120])));
  });

  it('writes a day without its year when it is of this year or of the last twelve months', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T10:00:00Z') });
    const days = ['2020-05-05', '2026-01-01', '2026-01-02', '2026-10-30', '2027-12-31', '2028-01-01'];
    const tasks = days.map((due, at) => task(`DE:${at + 1}`, `Task ${at + 1}`, 'Superheroes', due, due < '2027-01-02' ? 1 : 0, 'todo'));
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok({ state: 'ok', open: 6, late: 4, first: 'DE:1', groups: [{ key: 'todo', tasks }], done: 0, total: 6 }) }));

    expect(listed(page).filter((line) => line.startsWith('Task '))).toEqual(['Task 2 | 1 Jan 2026 !', 'Task 3 | 2 Jan !', 'Task 4 | 30 Oct !', 'Task 5 | 31 Dec', 'Task 6 | 1 Jan 2028']);
  });

  const EVENTS = { state: 'ok', teams: [{ id: 'DE:team', name: 'Events', workspace: 'Germany' }] };
  const taskRow = async (page: Page): Promise<FakeElement> => {
    await page.click(page.byId('add'));
    return page.find('[data-action="task-new"]', page.byId('attach'));
  };

  it.each([
    ['somebody with New task on My tasks', EVENTS, true, false],
    ['somebody with no team to make one in', { state: 'ok', teams: [] }, true, true],
    ['somebody without My tasks', EVENTS, false, true],
  ])('offers Task in the plus or not to %s', async (_, teams, tasks, hidden) => {
    const page = await chat({ '/api/chat/task_teams': () => ok(teams), '/api/chat/conversations': () => ok({ conversations: [], tasks }) });

    expect((await taskRow(page)).hidden).toBe(hidden);
  });

  it('makes a task from the plus over the chat, stays there and offers the way to it', async () => {
    const page = await chat({
      '/api/chat/task_teams': () => ok(EVENTS),
      '/api/chat/task_choices': () => ok(CHOICES),
      '/api/chat/task_create': () => ok({ state: 'ok', id: 'DE:new' }),
      '/api/chat/task': () => ok(taskRead(null)),
    });
    await page.type(page.byId('text'), 'half a thought');

    await page.click(await taskRow(page));
    const over = [page.find('.sheet h2').textContent, isOpen(page, '.tkpage')];
    await page.type(page.find('.ta-form input'), 'Order the stage lights');
    fire(page.find('.ta-form'), 'submit');
    await flush();
    const after = { toast: page.byId('toastw').textContent, list: isOpen(page, '.tkpage'), field: page.byId('text').value, focused: page.doc.activeElement === page.byId('add') };
    await page.click(page.find('.toast .onward'));

    expect({ over, after, opened: writes(page, '/api/chat/task').map((body) => (body as { id: string }).id) }).toEqual({
      over: ['New task', false],
      after: { toast: 'Task createdOpen', list: false, field: 'half a thought', focused: true },
      opened: ['DE:new'],
    });
  });

  it('makes one task from two presses, keeps the words when it fails and sends the same id again', async () => {
    const answers: Array<(reply: Reply) => void> = [];
    let listing: unknown = TASKS;
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(listing),
        '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:team', name: 'Events', workspace: 'Germany' }] }),
        '/api/chat/task_choices': () => ok(CHOICES),
        '/api/chat/task_create': () => new Promise<Reply>((resolve) => answers.push(resolve)),
      }),
    );
    const press = async () => {
      fire(page.doc.body.querySelectorAll('.ta-form').at(-1)!, 'submit');
      await flush();
    };

    /** The open form: whether its field is read only and how many of its six chips are out of use. */
    const locked = () => {
      const form = page.doc.body.querySelectorAll('.ta-form').at(-1)!;
      return [(page.find('input', form) as unknown as { readOnly: boolean }).readOnly, form.querySelectorAll('.ta-chip').filter((chip) => chip.disabled).length];
    };
    await page.click(page.find('.tkaddbtn'));
    await page.type(page.find('.ta-form input'), 'Order the stage lights');
    await press();
    await press();
    const sent = writes(page, '/api/chat/task_create').length;
    const sending = locked();
    // Left and opened again while the send is under way.
    await page.back();
    await page.click(page.find('.tkaddbtn'));
    fire(page.doc.body.querySelectorAll('.ta-form').at(-1)!, 'submit');
    await flush();
    const again = [locked(), writes(page, '/api/chat/task_create').length];
    answers[0]!(ok({ state: 'down' }));
    await flush();
    const failed = { line: page.doc.body.querySelectorAll('.ta-form .sk-line').at(-1)!.textContent, words: page.doc.body.querySelectorAll('.ta-form input').at(-1)!.value, locked: locked() };
    await press();
    // The server's list has the new task from now on.
    listing = { ...TASKS, open: 6, total: 7, groups: [...TASKS.groups, { key: 'todo', tasks: [task('DE:new', 'Order the stage lights', 'Events', null, 0, 'todo')] }] };
    answers[1]!(ok({ state: 'ok', id: 'DE:new' }));
    await flush();

    const [first, second] = writes(page, '/api/chat/task_create') as { id: string; team: string; title: string }[];
    expect({ sent, sending, again, failed, sameId: first!.id === second!.id, second: [second!.team, second!.title], shown: page.find('.tkpage').querySelectorAll('.tkrow').filter((node) => node.textContent.startsWith('Order the stage lights')).length, focused: page.doc.activeElement === rowNamed(page, 'Order the stage lights') }).toEqual({
      sent: 1,
      sending: [true, 6],
      again: [[true, 6], 1],
      failed: { line: 'Linear did not answer', words: 'Order the stage lights', locked: [false, 0] },
      sameId: true,
      second: ['DE:team', 'Order the stage lights'],
      shown: 1,
      focused: true,
    });
  });

  it('keeps what was typed for a text changed in Linear meanwhile, and saves over that only when asked again', async () => {
    let now = { text: 'As it was.', version: 'v1' };
    const page = await toTasks(
      await chat({
        '/api/chat/task': () => ok({ ...taskRead(null), task: { ...taskRead(null).task, ...now } }),
        '/api/chat/task_change': (body) => ok({ state: (body as { version: string }).version === now.version ? 'ok' : 'changed' }),
      }),
    );
    const text = () => page.find('.ta-editform textarea');
    const save = async () => {
      await page.click(page.find('.ta-editform .sk-save'));
      await flush();
    };
    fire(rowNamed(page, 'Call the venue'), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').find((node) => node.textContent === 'Edit')!);
    await page.type(text(), 'My words.');

    now = { text: 'Their words.', version: 'v2' };
    await save();
    const asked = { sent: writes(page, '/api/chat/task_change').length, line: page.find('.ta-editform .sk-line').textContent, words: text().value };
    await save();

    expect({ asked, sent: writes(page, '/api/chat/task_change').map((body) => [(body as { version: string }).version, (body as { text: string }).text]), open: page.doc.body.querySelectorAll('.ta-editform').filter((node) => node.closest('.leaving') === null && !node.closest('.sk-layer')!.inert).length }).toEqual({
      asked: { sent: 1, line: 'Changed in Linear meanwhile', words: 'My words.' },
      sent: [
        ['v1', 'My words.'],
        ['v2', 'My words.'],
      ],
      open: 0,
    });
  });

  it('has a text too long for the app read only from the start, keeps what was typed before it grew and changes only the title', async () => {
    const long = 'Long words. '.repeat(20);
    let now: object = { text: 'As it was.', version: 'v1' };
    const page = await toTasks(
      await chat({
        '/api/chat/task': () => ok({ ...taskRead(null), task: { ...taskRead(null).task, ...now } }),
        '/api/chat/task_change': (body) => ok({ state: (body as { version: string }).version === (now as { version: string }).version ? 'ok' : 'changed' }),
      }),
    );
    const form = () => page.doc.body.querySelectorAll('.ta-editform').at(-1)!;
    const title = () => page.find('input', form());
    const text = () => page.find('textarea', form()) as unknown as FakeElement & { readOnly: boolean };
    const edit = async (name = 'New title') => {
      fire(rowNamed(page, name), 'contextmenu', { clientX: 10, clientY: 10 });
      await flush();
      await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').find((node) => node.textContent === 'Edit')!);
    };
    const save = async () => {
      await page.click(page.find('.sk-save', form()));
      await flush();
    };

    await edit('Call the venue');
    await page.type(text(), 'My words.');
    // Grown past what the app takes, somewhere else.
    now = { text: long, long: true, version: 'v2' };
    await save();
    const told = [text().readOnly, text().value];
    await page.type(title(), 'New title');
    await save();
    now = { title: 'New title', text: long, long: true, version: 'v3' };
    await edit();
    const kept = [text().readOnly, text().value, page.find('.sk-line', form()).textContent];
    // Given up by the person, it is the task's own text again, read only from the start.
    await page.click(page.doc.body.querySelectorAll('.ta-editform .mb').filter((node) => node.textContent === 'Load theirs').at(-1)!);
    await page.back();
    await edit();

    expect({ told, kept, then: [text().readOnly, text().value === long, page.find('.sk-line', form()).textContent], sent: writes(page, '/api/chat/task_change').map((body) => [(body as { title: string }).title, (body as { text: string }).text]) }).toEqual({
      told: [true, 'My words.'],
      kept: [true, 'My words.', 'This text is too long to change here'],
      then: [true, true, 'This text is too long to change here'],
      sent: [
        ['Book the room', 'My words.'],
        ['New title', long],
      ],
    });
  });

  it('shows what Linear holds after a change it could not confirm, and says so in one line', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    let listing: unknown = TASKS;
    // Done was chosen; Linear holds the task in progress.
    const held = {
      ...TASKS,
      groups: TASKS.groups.flatMap((group) => (group.key === 'todo' ? [] : [group.key === 'progress' ? { ...group, tasks: [...group.tasks, task('DE:4', 'Call the venue', 'Executive Circle', '2027-01-08', 0, 'progress')] } : group])),
    };
    const page = await toTasks(
      await chat({
        '/api/chat/tasks': () => ok(listing),
        '/api/chat/task_choices': () => ok(CHOICES),
        '/api/chat/task_change': () => ((listing = held), ok({ state: 'unsure' })),
      }),
    );

    await fromRow(page, 'Call the venue', 'state', 'DE:s2');

    expect({ rows: listed(page).slice(2, 6), said: page.byId('toastw').textContent }).toEqual({
      rows: ['# Late 1', 'Send the budget | 23 Dec !', '# Next 7 days 1', 'Write the <b>invitation</b> | Sun'],
      said: 'Couldn’t confirm the move',
    });
  });

  it('changes ten times in a row without reading the list again, and reads it when the app is shown again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => ok(CHOICES), '/api/chat/task_change': () => ok({ state: 'ok' }) }));
    const reads = (): number => writes(page, '/api/chat/tasks').length;
    const before = reads();

    for (let n = 0; n < 10; n += 1) {
      await fromRow(page, 'Call the venue', 'priority', n % 2 === 0 ? '1' : '4');
      // The menu that was chosen from leaves before the next one is opened.
      await vi.advanceTimersByTimeAsync(1000);
    }
    const after = reads();
    await page.telegram('activated');

    expect({ sent: writes(page, '/api/chat/task_change').length, again: after - before, shown: reads() - after }).toEqual({ sent: 10, again: 0, shown: 1 });
  });

  it('says that the limit refused a choice or a change, and not that Linear did not answer', async () => {
    const limited: Reply = { status: 429, body: { state: 'rate_limited', notice: 'limit' } };
    const choices: Reply[] = [limited, limited, ok(CHOICES)];
    const page = await toTasks(await chat({ '/api/chat/task_choices': () => choices.shift() ?? ok(CHOICES), '/api/chat/task_change': () => limited }));

    fire(rowNamed(page, 'Call the venue'), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    await page.click(page.find('.ta-sheet [data-kind="assignee"]'));
    const choice = page.find('.ta-sheet .ta-fail p').textContent;
    page.find('.ta-sheet [data-retry]').focus();
    await page.click(page.find('.ta-sheet [data-retry]'));
    // Failed once more: the keys stay on the button.
    const stayed = page.doc.activeElement.getAttribute('data-retry');
    await page.click(page.find('.ta-sheet [data-retry]'));
    await page.click(page.find('.ta-sheet [data-value="DE:u2"]'));

    expect({ choice, stayed, change: page.byId('toastw').textContent }).toEqual({ choice: 'Too many at once, try later', stayed: '', change: 'Too many at once, try later' });
  });

  it('puts what was typed into the edit form of a task that an earlier send made under another title', async () => {
    const page = await toTasks(
      await chat({
        '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:team', name: 'Events', workspace: 'Germany' }] }),
        '/api/chat/task_choices': () => ok(CHOICES),
        '/api/chat/task_create': () => ok({ state: 'exists', id: 'DE:new' }),
        '/api/chat/task': () => ok({ ...taskRead(null), task: { ...taskRead(null).task, id: 'DE:new', title: 'Order the lights', text: 'For the stage.', version: 'v1' } }),
        '/api/chat/task_change': () => ok({ state: 'ok' }),
      }),
    );
    await page.click(page.find('.tkaddbtn'));
    await page.type(page.find('.ta-form input'), 'Order the stage lights');
    fire(page.find('.ta-form'), 'submit');
    await flush();

    const form = () => page.find('.ta-editform');
    const opened = { title: page.find('input', form()).value, text: page.find('textarea', form()).value, line: page.find('.sk-line', form()).textContent };
    await page.click(page.find('.sk-save', form()));

    expect({ opened, sent: writes(page, '/api/chat/task_change') }).toEqual({
      opened: { title: 'Order the stage lights', text: 'For the stage.', line: 'Already created' },
      sent: [expect.objectContaining({ id: 'DE:new', title: 'Order the stage lights', text: 'For the stage.', version: 'v1' })],
    });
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

  it('asks for Mosh only on an own list that holds no open task and is not searched', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
    const venue = TASKS.groups[2]!;
    const flyers = TASKS.groups[4]!;
    const one = { ...TASKS, open: 1, late: 0, first: null, groups: [venue, flyers], done: 1, total: 2 };
    let answer: unknown = TASKS;
    const page = await chat({
      '/api/chat/tasks': () => ok(answer),
      '/api/chat/task_choices': () => ok({ ...CHOICES, states: [...CHOICES.states, { id: 'DE:s9', name: 'Canceled', key: 'canceled' }] }),
      '/api/chat/task_change': () => ok({ state: 'ok', undo: 'u-4' }),
      '/api/chat/task_undo': () => ok({ state: 'ok' }),
    });
    const { asked } = mosh(page);
    const search = () => page.find('.tksearch').querySelectorAll('input')[0]!;
    const seen: unknown[] = [];
    const look = async () => {
      await vi.dynamicImportSettled();
      await flush();
      seen.push([listed(page).at(-1), [...asked].sort()]);
    };
    const read = async (next: unknown) => {
      answer = next;
      await page.telegram('activated');
    };

    await toTasks(page);
    await look();
    await page.type(search(), 'zzz');
    await look();
    await read(NO_TASKS);
    await look();
    await read(TASKS);
    await page.type(search(), '');
    await read(NO_TASKS);
    await look();

    expect(seen).toEqual([
      ['Print the flyers | 20 Dec', []],
      ['Nothing found', []],
      ['No open tasks', []],
      ['No open tasks', ['enough', 'lean', 'places', 'sleep', 'wake']],
    ]);

    // The last open task leaves a list that holds a finished one, and comes back with Undo.
    const shown: unknown[] = [];
    const see = async () => {
      await vi.dynamicImportSettled();
      await flush();
      shown.push([listed(page), page.doc.body.querySelectorAll('.tkpetbtn').length]);
    };
    await read(one);
    await see();
    answer = { ...one, open: 0, groups: [flyers], total: 1 };
    // The only open task stands in the tile, whose menu opens as a row's does.
    fire(page.find('.tkfirst'), 'contextmenu', { clientX: 10, clientY: 10 });
    await flush();
    await page.click(page.find('.ta-sheet [data-kind="state"]'));
    await page.click(page.find('.ta-sheet [data-value="DE:s9"]'));
    await see();
    answer = one;
    await page.click(page.find('.toast [data-nav="undo"]'));
    await see();

    const open = ['1 of 2 done', 'Due 8 Jan 2027 | Call the venue | To do | Executive Circle', '# Done 1', 'Print the flyers | 20 Dec'];
    expect(shown).toEqual([
      [open, 0],
      [['1 of 1 done', 'No open tasks', '# Done 1', 'Print the flyers | 20 Dec'], 1],
      [open, 0],
    ]);
  });

  it('plays how Mosh is petted at a press, and a press while he is awake sends him back to sleep', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const page = await chat({ '/api/chat/tasks': () => ok(NO_TASKS) }, true, { reduced: false });
    const { drawn } = mosh(page);
    await toTasks(page);
    await vi.dynamicImportSettled();
    await flush();
    const button = page.find('.tkpetbtn');
    vi.advanceTimersByTime(1000);
    const before = [...drawn];

    fire(button, 'click');
    vi.advanceTimersByTime(12_000);
    const played = drawn.splice(0);
    fire(button, 'click');
    vi.advanceTimersByTime(2000);
    fire(button, 'click');
    vi.advanceTimersByTime(3000);

    expect({ name: button.getAttribute('aria-label'), before, played, ended: drawn }).toEqual({
      name: 'Pet Mosh',
      before: ['sleep'],
      played: ['sleep', 'wake', 'lean', 'enough', 'sleep'],
      ended: ['wake', 'lean', 'wake', 'sleep'],
    });
  });

  it('says that Linear did not answer, and reads anew on Try again', async () => {
    let answer: unknown = { state: 'down' };
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok(answer) }));
    const silent = listed(page);

    answer = NO_TASKS;
    await page.click(page.find('[data-action="tk-retry"]'));

    expect([silent, listed(page)]).toEqual([['Linear did not answer', 'Try again'], ['No open tasks']]);
  });

  it('narrows the tasks by every searched word and by the chosen filters, and sorts them inside their group, the first one following the list', async () => {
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
            made('UK:3', 'Call the venue', 'UK', 'Events', '2026-12-27', 'todo', 4, '26', 'UKOP-3'),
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
      const somethingSet = page.find('.tkclear').disabled;
      page.find('.tkclear').focus();
      await page.click(page.find('.tkclear'));
      seen.clear = [nothingSet, somethingSet, page.find('.tkclear').disabled, page.doc.activeElement.classList.contains('tkfilter')];
      await page.click(page.find('.tkshow'));
    };
    const search = async (words: string) => page.type(page.find('.tksearch').querySelectorAll('input')[0]!, words);
    const seen: Record<string, unknown> = {};

    seen.unfiltered = all();
    // Clear is there only while something is set.
    await page.click(page.find('.tkfilterbtn'));
    const nothingSet = page.find('.tkclear').disabled;
    await page.click(page.find('.tkshow'));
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
    const week = () => all().slice(all().indexOf('# Next 7 days 3') + 1, all().indexOf('# Later 1'));
    await pick('Priority');
    seen.byPriority = [all()[0], ...week()];
    await pick('Last changed');
    seen.byChange = [all()[0], ...week()];

    const whole = ['First: Book the room', '# Next 7 days 3', 'Oʻtkir’s café budget', 'Call the venue', 'Order badges', '# Later 1', 'Collect photos', '# Done 1', 'Print the flyers'];
    expect(seen).toEqual({
      unfiltered: whole,
      clear: [true, false, true, true],
      accentsAndApostrophes: ['First: Oʻtkir’s café budget'],
      wordsInTitleAndTeam: ['First: Order badges'],
      identifier: ['First: Call the venue'],
      late: ['First: Book the room'],
      week: ['First: Oʻtkir’s café budget', '# Next 7 days 1', 'Call the venue'],
      laterOrToday: ['First: Oʻtkir’s café budget', '# Next 7 days 1', 'Order badges'],
      teamsOfUk: ['Events', 'Website'],
      button: 'Show 1 task',
      ukWebsite: [['UK', 'Website'], ['First: Order badges'], true],
      workspaceDropped: [[], false],
      nothing: ['Nothing found'],
      cleared: [[], 'First: Book the room'],
      byPriority: ['First: Book the room', 'Order badges', 'Oʻtkir’s café budget', 'Call the venue'],
      byChange: ['First: Book the room', 'Call the venue', 'Oʻtkir’s café budget', 'Order badges'],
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

  it('takes off the note with Undo on Escape before it closes the page, and closes the page on Telegram’s Back', async () => {
    const page = await toTasks(await chat({ '/api/chat/tasks': () => ok({ ...TASKS, groups: TASKS.groups.map((group) => ({ ...group, tasks: group.tasks.map((one) => ({ ...one, mayDelete: true })) })) }), '/api/chat/task_choices': () => ok({ state: 'ok', states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }, { id: 'DE:s2', name: 'Done', key: 'done' }], labels: [], members: [], present: { stateId: 'DE:s1', priority: 0, due: null, assigneeId: null, labels: [] }, subTasks: 0 }), '/api/chat/task_delete': () => ok({ state: 'ok', undo: 'u-9' }) }));
    const remove = async () => {
      fire(page.find('.tkpage').querySelector('.tkrow')!, 'contextmenu', { clientX: 10, clientY: 10 });
      await flush();
      await page.click(page.doc.body.querySelectorAll('.ta-sheet [data-run]').findLast((node) => node.textContent === 'Delete')!);
      await page.click(page.doc.body.querySelectorAll('.ta-ask button').findLast((node) => node.textContent === 'Delete')!);
    };
    const shown = () => [page.doc.body.querySelectorAll('.toast').filter((node) => !node.classList.contains('leaving')).length, isOpen(page, '.tkpage')];

    await remove();
    const offered = shown();
    fire(page.doc.body, 'keydown', { key: 'Escape' });
    await flush();
    const first = shown();
    await remove();
    await page.back();

    expect({ offered, first, back: shown() }).toEqual({ offered: [1, true], first: [0, true], back: [1, false] });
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
});

describe('a team’s board in Tasks', () => {
  const card = (id: string, title: string, stateId: string) => ({ id, ref: id.replace('DE:', 'IT-'), title, stateId, assignee: null, due: null, priority: 0, labels: [], updatedAt: '2026-12-30T10:00:00.000Z' });
  const BOARD = {
    state: 'ok',
    team: { id: 'DE:it', name: 'Germany IT' },
    at: '2026-12-30T10:00:00.000Z',
    me: 'u-lena',
    columns: [
      { id: 'DE:s1', name: 'In Progress', type: 'started' },
      { id: 'DE:s2', name: 'Done', type: 'completed' },
    ],
    tasks: [card('DE:7', 'Scan the hall keys', 'DE:s1')],
    done: { more: false },
    open: 1,
    late: 0,
    nobody: 1,
  };
  const TEAMS = { state: 'ok', teams: [{ id: 'DE:it', name: 'Germany IT' }, { id: 'DE:pr', name: 'Germany PR' }] };
  const serve = (more: Serve = {}): Serve => ({ '/api/chat/board_teams': () => ok(TEAMS), '/api/chat/board': () => ok(BOARD), '/api/chat/task_choices': () => ok({ state: 'ok', states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }, { id: 'DE:s2', name: 'Done', key: 'done' }], labels: [], members: [], present: { stateId: 'DE:s1', priority: 0, due: null, assigneeId: null, labels: [] } }), ...more });

  /** Tasks, its title and there the team. */
  const toBoard = async (page: Page): Promise<Page> => {
    await toTasks(page);
    await page.click(page.find('.bd-titlebtn', page.find('.tkpage')));
    await page.click(page.doc.body.querySelectorAll('.ta-item').find((node) => node.textContent.includes('Germany IT'))!);
    return page;
  };
  const cards = (page: Page) => page.find('.bdpage').querySelectorAll('.bd-name').map((node) => node.textContent);
  const asked = (page: Page, call: string) => page.requests.filter((request) => request.path === `/api/chat/${call}`).map((request) => request.body);

  /** The device's storage, which outlives the page. */
  const device = () => {
    const held = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => held.set(key, value), removeItem: (key: string) => held.delete(key) });
    return held;
  };

  it('shows the copy on the device to its person alone, and deletes it for another and for a team no longer theirs', async () => {
    const held = device();
    const waiting = () => new Promise<Reply>(() => {});
    await toBoard(await chat(serve()));
    const again = cards(await toBoard(await chat(serve({ '/api/chat/board': waiting }))));
    const kept = held.get('rais.board');
    const other = cards(await toBoard(await chat(serve({ '/api/chat/board': waiting }), true, { userId: 8 })));
    const afterOther = held.has('rais.board');
    held.set('rais.board', kept!);
    await toTasks(await chat(serve({ '/api/chat/board_teams': () => ok({ state: 'ok', teams: [TEAMS.teams[1]] }) })));

    expect({ again, other, afterOther, afterTeamLeft: held.has('rais.board') }).toEqual({ again: ['Scan the hall keys'], other: [], afterOther: false, afterTeamLeft: false });
  });

  it('sets a new task of a phone to the column in sight each time, and keeps a status picked by hand', async () => {
    device();
    const board = { ...BOARD, tasks: [card('DE:7', 'Scan the hall keys', 'DE:s1'), card('DE:8', 'Print the badges', 'DE:s2')] };
    const states = [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }, { id: 'DE:s2', name: 'Done', key: 'done' }];
    const present = { stateId: 'DE:s1', priority: 0, due: null, assigneeId: null, labels: [] };
    const page = await toBoard(
      await chat(serve({ '/api/chat/board': () => ok(board), '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:it', name: 'Germany IT', workspace: 'Germany' }] }), '/api/chat/task_choices': () => ok({ state: 'ok', states, labels: [], members: [], present }) })),
    );
    const sheet = () => page.doc.body.querySelectorAll('.ta-form').at(-1)!;
    const status = () => page.find('.ta-chip[data-kind="state"]', sheet()).textContent;
    const open = async (column: string) => {
      await page.click(page.find(`[data-do="go"][data-col="${column}"]`));
      await page.click(page.find('.bdpage').querySelectorAll('[data-do="new"]').at(-1)!);
      await flush();
      return status();
    };

    const seen = [await open('DE:s2')];
    await page.back();
    seen.push(await open('DE:s1'));
    await page.click(page.find('.ta-chip[data-kind="state"]', sheet()));
    await page.click(page.doc.body.querySelectorAll('.ta-item').filter((node) => node.getAttribute('data-value') === 'DE:s2').at(-1)!);
    await page.back();
    seen.push(await open('DE:s1'));

    expect(seen).toEqual(['Done', 'In progress', 'Done']);
  });

  it('sends a status chosen twice once, and takes a refused one back with a word', async () => {
    device();
    const answers: Array<(reply: Reply) => void> = [];
    const page = await toBoard(await chat(serve({ '/api/chat/task_change': () => new Promise<Reply>((resolve) => answers.push(resolve)) })));
    const column = () => page.find('.bdpage').querySelectorAll('.bd-page').find((node) => node.querySelector('.bd-card') !== null)?.getAttribute('aria-label');
    const choose = async (name: string) => {
      await page.click(page.find('.bd-st', page.find('.bdpage')));
      await page.click(page.doc.body.querySelectorAll('.ta-item').filter((node) => node.textContent === name).at(-1)!);
    };
    const sent = () => (asked(page, 'task_change') as Array<{ id: string; stateId: string }>).map(({ id, stateId }) => [id, stateId]);

    await choose('Done');
    await choose('Done');
    answers[0]!(ok({ state: 'ok' }));
    await flush();
    const once = sent();
    await choose('In progress');
    const moved = column();
    answers.at(-1)!(ok({ state: 'down' }));
    await flush();

    expect({ once, moved, back: column(), said: page.find('#toastw').textContent }).toEqual({ once: [['DE:7', 'DE:s2']], moved: 'In progress', back: 'Done', said: 'Couldn’t move the task' });

    // Undo while a newer change of the status is on its way asks nothing, and the newer one stays.
    await choose('In progress');
    answers.at(-1)!(ok({ state: 'ok', undo: 'u1' }));
    await flush();
    await choose('Done');
    await page.click(page.find('.undo', page.find('#toastw')));

    expect({ undone: asked(page, 'task_undo'), stands: column() }).toEqual({ undone: [], stands: 'Done' });
  });

  /** A window with room for the columns side by side. */
  const wide = () => vi.stubGlobal('innerWidth', 1280);
  const nodeOf = (page: Page, id: string) => page.find('.bdpage').querySelectorAll('.bd-open').find((node) => node.dataset.id === id)!;
  const THREE = { ...BOARD, tasks: [card('DE:7', 'Scan the hall keys', 'DE:s1'), card('DE:8', 'Print the badges', 'DE:s1'), card('DE:9', 'Order the chairs', 'DE:s1')] };
  const PEOPLE = { state: 'ok', states: [], labels: [], members: [{ id: 'u-aziz', name: 'Aziz' }, { id: 'u-lena', name: 'Lena' }], present: { stateId: 'DE:s1', priority: 0, due: null, assigneeId: null, labels: [] } };

  it('gives several tasks to one person as one change: one note once all have answered, with what was refused, and Undo for these alone', async () => {
    device();
    wide();
    const answers: Array<(reply: Reply) => void> = [];
    const page = await toBoard(
      await chat(serve({ '/api/chat/board': () => ok(THREE), '/api/chat/task_choices': () => ok(PEOPLE), '/api/chat/task_change': () => new Promise<Reply>((resolve) => answers.push(resolve)), '/api/chat/task_undo': () => ok({ state: 'ok' }) })),
    );
    const give = async (ids: string[], person: string) => {
      for (const id of ids) fire(nodeOf(page, id), 'click', { ctrlKey: true } as never);
      await page.click(page.find('[data-do="bulk"][data-kind="assignee"]'));
      await page.click(page.doc.body.querySelectorAll('.ta-item').find((node) => node.getAttribute('data-value') === person)!);
      await page.click(page.find('[data-do="nosel"]'));
    };
    const sent = () => (asked(page, 'task_change') as Array<{ id: string; assignee: string }>).map(({ id, assignee }) => `${id} ${assignee}`);
    const undone = () => (asked(page, 'task_undo') as Array<{ undo: string }>).map(({ undo }) => undo);
    const said = () => page.find('#toastw').textContent;
    const answer = async (at: number, reply: Reply) => (answers[at]!(reply), flush());

    await give(['DE:7', 'DE:8', 'DE:9'], 'u-aziz');
    // A second batch while the first is on its way: its change of a task waits for the first one's answer.
    await give(['DE:7', 'DE:8'], 'u-lena');
    await answer(0, ok({ state: 'ok', undo: 'a7' }));
    await answer(1, { status: 403, body: null });
    const early = said();
    await answer(2, ok({ state: 'ok', undo: 'a9' }));
    const first = said();
    await answer(3, ok({ state: 'ok', undo: 'b7' }));
    await answer(4, ok({ state: 'ok', undo: 'b8' }));
    const second = said();
    await page.click(page.find('.undo', page.find('#toastw')));
    const ofSecond = undone();

    expect({ sent: sent(), early, first, second, ofSecond }).toEqual({
      sent: ['DE:7 u-aziz', 'DE:8 u-aziz', 'DE:9 u-aziz', 'DE:7 u-lena', 'DE:8 u-lena'],
      early: '',
      first: 'Given to Aziz, 2 tasks, 1 refused',
      second: 'Assigned to you, 2 tasks',
      ofSecond: ['b7', 'b8'],
    });

    // A status that is no column, and a label of a group that takes one: both are known from the first task's choices.
    const sized = (id: string, name: string) => ({ id, name, group: { id: 'g-size', name: 'Size', single: true } });
    const choices = { ...PEOPLE, states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }, { id: 'DE:s9', name: 'Canceled', key: 'canceled' }], labels: [sized('l-small', 'Small'), sized('l-big', 'Big')] };
    const labelled = { ...THREE, tasks: THREE.tasks.map((each) => (each.id === 'DE:8' ? { ...each, labels: [{ id: 'l-small', name: 'Small' }] } : each)) };
    const several = await toBoard(await chat(serve({ '/api/chat/board': () => ok(labelled), '/api/chat/task_choices': () => ok(choices), '/api/chat/task_change': () => ok({ state: 'ok', undo: 'u' }) })));
    const chosen = () => several.doc.body.querySelectorAll('.bd-selbar .c').map((node) => node.textContent);
    const choose = (ids: string[]) => ids.forEach((id) => fire(nodeOf(several, id), 'click', { ctrlKey: true } as never));
    const bulk = async (kind: string, value: string) => {
      await several.click(several.find(`[data-do="bulk"][data-kind="${kind}"]`));
      await several.click(several.doc.body.querySelectorAll('.ta-item').filter((node) => node.getAttribute('data-value') === value).at(-1)!);
    };
    const changes = () => asked(several, 'task_change') as Array<{ id: string; stateId?: string; labels?: unknown }>;
    choose(['DE:7', 'DE:8']);
    await bulk('labels', 'l-big');
    const relabelled = changes().map(({ id, labels }) => [id, labels]);
    await several.back();

    // What the search or a folded column takes out of sight is chosen no more.
    await several.type(several.find('.bd-search input'), 'Print');
    const searched = chosen();
    await several.type(several.find('.bd-search input'), '');
    await several.click(several.find('[data-do="foldcol"][data-col="DE:s1"]'));
    const folded = chosen();
    await several.click(several.find('[data-do="unfold"][data-col="DE:s1"]'));

    choose(['DE:7', 'DE:9']);
    await bulk('state', 'DE:s9');
    await flush();

    expect({ relabelled, searched, folded, canceled: changes().slice(2).map(({ id, stateId }) => [id, stateId]), said: several.find('#toastw').textContent }).toEqual({
      relabelled: [
        ['DE:7', { added: ['l-big'], removed: [] }],
        ['DE:8', { added: ['l-big'], removed: ['l-small'] }],
      ],
      searched: ['1 selected'],
      folded: [],
      canceled: [
        ['DE:7', 'DE:s9'],
        ['DE:9', 'DE:s9'],
      ],
      said: 'Task canceled, 2 tasks',
    });
  });

  /** From the title of the board to another team. */
  const toTeam = async (page: Page, name: string) => {
    await page.click(page.find('.bd-titlebtn', page.find('.bdpage')));
    await page.click(page.doc.body.querySelectorAll('.ta-item').filter((node) => node.textContent === name).at(-1)!);
  };
  const standing = (page: Page, selector: string) => page.doc.body.querySelectorAll(selector).some((node) => !node.classList.contains('leaving') && !node.hidden);
  const OTHER = { ...BOARD, team: { id: 'DE:pr', name: 'Germany PR' }, tasks: [] };

  it('takes the open task and its menu away with the team, also a team that is lost, and says so of a task that left the board', async () => {
    device();
    wide();
    let answer: Reply = ok(BOARD);
    const page = await toBoard(await chat(serve({ '/api/chat/board': ({ teamId }) => (teamId === 'DE:pr' ? ok(OTHER) : answer), '/api/chat/task': () => ok({ ...taskRead(null), task: { ...taskRead(null).task, id: 'DE:7', mine: false, assignee: null } }) })));
    const over = () => [standing(page, '.bd-drawer'), standing(page, '.ta-sheet')];
    const openIt = () => page.click(nodeOf(page, 'DE:7'));
    await openIt();
    await toTeam(page, 'Germany PR');
    const changed = over();
    await toTeam(page, 'Germany IT');
    await openIt();
    await page.click(page.find('.tdmore'));
    const before = over();
    answer = { status: 403, body: null };
    await page.telegram('activated');
    const lost = [...over(), isOpen(page, '.tkpage')];
    answer = ok(BOARD);
    const again = await toBoard(await chat(serve({ '/api/chat/board': () => answer, '/api/chat/task': () => ok({ ...taskRead(null), task: { ...taskRead(null).task, id: 'DE:7', mine: false, assignee: null } }) })));
    await again.click(nodeOf(again, 'DE:7'));
    answer = ok({ ...BOARD, at: '2026-12-30T10:01:00.000Z', tasks: [card('DE:8', 'Print the badges', 'DE:s1')] });
    await again.telegram('activated');
    await again.click(again.find('.take'));

    expect({ changed, before, lost, said: again.find('#toastw').textContent, sent: asked(again, 'task_change') }).toEqual({ changed: [false, false], before: [true, true], lost: [false, false, true], said: 'This task is not there any more.', sent: [] });

    // Somebody else takes tasks away while a menu, a list or a chip of them is up.
    wide();
    let read = 0;
    let board: unknown = THREE;
    const later = async (of: Page, ...ids: string[]) => {
      read += 1;
      board = { ...THREE, at: `2026-12-30T11:0${read}:00.000Z`, tasks: THREE.tasks.filter((task) => !ids.includes(task.id)) };
      await of.telegram('activated');
    };
    const states = { ...PEOPLE, states: [{ id: 'DE:s1', name: 'In Progress', key: 'progress' }, { id: 'DE:s2', name: 'Done', key: 'done' }] };
    const fresh = await toBoard(await chat(serve({ '/api/chat/board': () => ok(board), '/api/chat/task_choices': () => ok(states), '/api/chat/task_change': () => ok({ state: 'ok' }), '/api/chat/task': () => ok({ ...taskRead(null), task: { ...taskRead(null).task, id: 'DE:9' } }) })));
    const line = () => fresh.find('#toastw').textContent;
    const pick = (value: string) => fresh.click(fresh.doc.body.querySelectorAll('.ta-item').filter((node) => node.getAttribute('data-value') === value).at(-1)!);
    fire(nodeOf(fresh, 'DE:7'), 'contextmenu', { clientX: 5, clientY: 5 });
    await flush();
    await later(fresh, 'DE:7');
    const menu = { up: standing(fresh, '.ta-menu, .ta-sheet, .ta-layer'), said: line() };
    for (const id of ['DE:8', 'DE:9']) fire(nodeOf(fresh, id), 'click', { ctrlKey: true } as never);
    await fresh.click(fresh.find('[data-do="bulk"][data-kind="state"]'));
    await later(fresh, 'DE:7', 'DE:8');
    await pick('DE:s2');
    const several = { said: line(), sent: (asked(fresh, 'task_change') as Array<{ id: string }>).map(({ id }) => id) };
    await fresh.click(fresh.find('[data-do="nosel"]'));
    await fresh.click(nodeOf(fresh, 'DE:9'));
    await later(fresh, 'DE:7', 'DE:8', 'DE:9');
    await fresh.click(fresh.find('.ta-chip[data-kind="priority"]'));
    await pick('1');

    expect({ menu, several, chip: line(), sent: asked(fresh, 'task_change').length }).toEqual({
      menu: { up: false, said: 'This task is not there any more.' },
      several: { said: 'This task is not there any more.', sent: ['DE:9'] },
      chip: 'This task is not there any more.',
      sent: 1,
    });
  });

  it('acts by key on the card under the pointer, and on the focused one only after the keyboard moved the focus', async () => {
    device();
    wide();
    const page = await toBoard(await chat(serve({ '/api/chat/board': () => ok(THREE), '/api/chat/task_change': () => ok({ state: 'ok' }) })));
    const sent = () => (asked(page, 'task_change') as Array<{ id: string }>).map(({ id }) => id);
    const point = (id: string) => {
      fire(nodeOf(page, id), 'pointerover', { pointerType: 'mouse' });
      fire(nodeOf(page, id), 'pointermove', { pointerType: 'mouse', movementX: 1 } as never);
    };
    const focus = (id: string) => (nodeOf(page, id).focus(), fire(nodeOf(page, id), 'focusin'));
    const key = async (name: string) => (fire(page.doc.activeElement, 'keydown', { key: name }), flush());

    point('DE:7');
    await key('Tab');
    focus('DE:8');
    await key('m');
    const byKeyboard = sent();
    // A click leaves the focus on its card, and the pointer goes on to another.
    fire(nodeOf(page, 'DE:9'), 'pointerdown', { pointerType: 'mouse' });
    focus('DE:9');
    fire(page.doc.body, 'pointerup', { pointerType: 'mouse' });
    point('DE:7');
    await key('m');

    expect({ byKeyboard, afterClick: sent() }).toEqual({ byKeyboard: ['DE:8'], afterClick: ['DE:8', 'DE:7'] });
  });

  it('keeps a new task that was refused in its column as not sent, also while another team is open, and sends it again under one id', async () => {
    device();
    wide();
    const replies: Reply[] = [{ status: 403, body: null }, { status: 0, body: null }, ok({ state: 'ok', id: 'DE:made' })];
    const page = await toBoard(await chat(serve({ '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:it', name: 'Germany IT', workspace: 'Germany' }] }), '/api/chat/board': ({ teamId }) => ok(teamId === 'DE:pr' ? OTHER : BOARD), '/api/chat/task_create': () => replies.shift()! })));
    const write = async (words: string) => {
      await page.click(page.find('[data-do="add"]'));
      await page.type(page.find('.bd-new textarea'), words);
      await page.click(page.find('.bd-new .pri'));
    };
    const local = () => page.find('.bdpage').querySelectorAll('.bd-card').filter((node) => node.querySelector('.bd-unsent') !== null).map((node) => [node.closest('.bd-col')?.getAttribute('aria-label'), page.find('.bd-name', node).textContent, page.find('.bd-notsent', node).textContent]);
    await write('Ask about chairs');
    await write('Ask about tables');
    await toTeam(page, 'Germany PR');
    const elsewhere = local();
    await toTeam(page, 'Germany IT');
    const back = local();
    await page.click(page.find('[data-do="again"]'));
    const sentAgain = local();
    await page.click(page.find('[data-do="discard"]'));
    const ids = (asked(page, 'task_create') as Array<{ id: string; title: string }>).map(({ id, title }) => `${title} ${id}`);

    expect({ elsewhere, back, sentAgain, left: local(), names: cards(page).sort(), sameId: ids[0] === ids[2], other: ids[1] === ids[0] }).toEqual({
      elsewhere: [],
      back: [['In progress', 'Ask about chairs', 'Not sent'], ['In progress', 'Ask about tables', 'Not sent']],
      sentAgain: [['In progress', 'Ask about tables', 'Not sent']],
      left: [],
      names: ['Ask about chairs', 'Scan the hall keys'],
      sameId: true,
      other: false,
    });

    // A column with more than is shown at first, where a task without a deadline sorts last.
    const long = Array.from({ length: 22 }, (_, at) => ({ ...card(`DE:${100 + at}`, `Task ${at}`, 'DE:s1'), due: '2027-01-05' }));
    let tasks: unknown[] = long;
    let read = 0;
    const full = await toBoard(
      await chat(
        serve({
          '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:it', name: 'Germany IT', workspace: 'Germany' }] }),
          '/api/chat/board': ({ teamId }) => ok(teamId === 'DE:pr' ? OTHER : { ...BOARD, at: `2026-12-30T12:0${(read += 1)}:00.000Z`, tasks }),
          '/api/chat/task_create': ({ title }) => ((tasks = [...long, card('DE:new', title as string, 'DE:s1')]), ok({ state: 'ok', id: 'DE:new' })),
        }),
      ),
    );
    await full.click(full.find('[data-do="add"]'));
    await full.type(full.find('.bd-new textarea'), 'Hang the flags');
    await full.click(full.find('.bd-new .pri'));
    await full.telegram('activated');
    const here = cards(full)[0];
    await toTeam(full, 'Germany PR');
    await toTeam(full, 'Germany IT');

    expect({ here, nextVisit: cards(full).includes('Hang the flags') }).toEqual({ here: 'Hang the flags', nextVisit: false });
  });

  it('draws an answer that comes while a card is held only once it is let go, by the finger that holds it and by no other', async () => {
    device();
    let answer: unknown = BOARD;
    const page = await toBoard(await chat(serve({ '/api/chat/board': () => ok(answer) })));
    const finger = (type: string, pointerId: number) => fire(type === 'pointerdown' ? nodeOf(page, 'DE:7') : page.doc.body, type, { pointerType: 'touch', pointerId, isPrimary: pointerId === 1, clientX: 40, clientY: 40 } as never);
    const held = () => [standing(page, '.bd-tag'), cards(page)];
    // The list of teams takes the tap that follows its closing.
    await new Promise((resolve) => setTimeout(resolve, 400));
    finger('pointerdown', 1);
    await new Promise((resolve) => setTimeout(resolve, 420));
    answer = { ...BOARD, at: '2026-12-30T10:01:00.000Z', tasks: [card('DE:7', 'Scan every key', 'DE:s1')] };
    await page.telegram('activated');
    const meanwhile = held();
    finger('pointerdown', 2);
    finger('pointerup', 2);
    await flush();
    const second = held();
    finger('pointercancel', 1);
    await flush();

    expect({ meanwhile, second, then: held() }).toEqual({ meanwhile: [true, ['Scan the hall keys']], second: [true, ['Scan the hall keys']], then: [false, ['Scan every key']] });

    // A mouse button let go outside the window ends the drag, and nothing moves.
    wide();
    const heard = new Map<string, () => void>();
    vi.stubGlobal('addEventListener', (type: string, listener: () => void) => type === 'blur' && heard.set(`blur ${heard.size}`, listener));
    const mouse = await toBoard(await chat(serve()));
    const at = (type: string, x: number, buttons: number) => fire(type === 'pointerdown' ? nodeOf(mouse, 'DE:7') : mouse.doc.body, type, { pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, buttons, clientX: x, clientY: 40 } as never);
    const carried = () => standing(mouse, '.bd-ghost');
    const drag = async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      at('pointerdown', 40, 1);
      at('pointermove', 90, 1);
      return carried();
    };
    const first = await drag();
    for (const blur of heard.values()) blur();
    const blurred = carried();
    const second_ = await drag();
    at('pointermove', 120, 0);

    expect({ first, blurred, second: second_, released: carried(), sent: asked(mouse, 'task_change') }).toEqual({ first: true, blurred: false, second: true, released: false, sent: [] });
  });

  it('opens a link in the look at a task as in the open task, never in place of the app', async () => {
    device();
    wide();
    const page = await toBoard(await chat(serve({ '/api/chat/task': () => ok(taskRead('The [plan](https://linear.app/uzsu/issue/IT-9) stands.')) })));
    const opened = openedLinks();
    let kept = 0;
    nodeOf(page, 'DE:7').focus();
    fire(page.doc.activeElement, 'keydown', { key: ' ' });
    await flush();
    fire(page.find('.bd-look a'), 'click', { preventDefault: () => (kept += 1) });
    await flush();

    expect({ opened, kept }).toEqual({ opened: ['https://linear.app/uzsu/issue/IT-9'], kept: 1 });
  });

  it('names Triage in the menu and the open task, and offers no new task in it', async () => {
    device();
    wide();
    const triage = { ...BOARD, columns: [{ id: 'DE:s0', name: 'Triage', type: 'triage' }, ...BOARD.columns], tasks: [card('DE:7', 'Scan the hall keys', 'DE:s0'), card('DE:8', 'Print the badges', 'DE:s1')] };
    const read = taskRead(null);
    const page = await toBoard(await chat(serve({ '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:it', name: 'Germany IT', workspace: 'Germany' }] }), '/api/chat/board': () => ok(triage), '/api/chat/task': () => ok({ ...read, task: { ...read.task, id: 'DE:7', status: 'backlog', stateId: 'DE:s0', mine: false, assignee: null } }) })));
    fire(nodeOf(page, 'DE:7'), 'contextmenu', { clientX: 5, clientY: 5 });
    await flush();
    const menu = page.find('.ta-item[data-kind="state"] .ta-val').textContent;
    await page.back();
    await page.click(nodeOf(page, 'DE:7'));

    expect({ menu, chip: page.find('.tdstate').textContent, offered: page.doc.body.querySelectorAll('[data-do="add"]').map((node) => node.getAttribute('aria-label')) }).toEqual({ menu: 'Triage', chip: 'Triage', offered: ['New task in In progress'] });
  });

  it('assigns a free task from the open task in one press, and from its card out of a list with the reader first', async () => {
    device();
    const read = taskRead(null);
    const choices = { state: 'ok', states: [], labels: [], members: [{ id: 'u-aziz', name: 'Aziz' }, { id: 'u-lena', name: 'Lena' }], present: { stateId: 'DE:s1', priority: 0, due: null, assigneeId: null, labels: [] } };
    const page = await toBoard(
      await chat(serve({ '/api/chat/task': () => ok({ ...read, task: { ...read.task, id: 'DE:7', mine: false, assignee: null } }), '/api/chat/task_choices': () => ok(choices), '/api/chat/task_change': () => ok({ state: 'ok', undo: 'u1' }), '/api/chat/task_undo': () => ok({ state: 'ok' }) })),
    );
    const sent = () => (asked(page, 'task_change') as Array<{ id: string; assignee: string }>).map(({ id, assignee }) => [id, assignee]);

    await page.click(page.find('.bd-open', page.find('.bdpage')));
    await page.click(page.find('.take'));
    const fromTask = { sent: sent(), said: page.find('#toastw').textContent };
    await page.click(page.find('.undo', page.find('#toastw')));
    const card = page.find('.bd-take', page.find('.bdpage'));
    const named = card.getAttribute('aria-label');
    await page.click(card);
    const people = page.doc.body.querySelectorAll('.ta-item').filter((node) => node.getAttribute('data-value') !== null).map((node) => node.getAttribute('title') + (node.textContent.endsWith('Me') ? ', Me' : ''));

    expect({ fromTask, named, people, sent: sent().length }).toEqual({ fromTask: { sent: [['DE:7', 'u-lena']], said: 'Assigned to you' }, named: 'Assign Scan the hall keys', people: ['Lena, Me', 'Aziz'], sent: 1 });
  });

  it('keeps a change over the same copy read again, and shows the copy calmly with its age when the server has no read', async () => {
    device();
    let answer: unknown = BOARD;
    const page = await toBoard(await chat(serve({ '/api/chat/board': () => ok(answer), '/api/chat/task_change': () => ok({ state: 'ok' }) })));
    const column = () => page.find('.bdpage').querySelectorAll('.bd-page').find((node) => node.querySelector('.bd-card') !== null)?.getAttribute('aria-label');
    await page.click(page.find('.bd-st', page.find('.bdpage')));
    await page.click(page.doc.body.querySelectorAll('.ta-item').filter((node) => node.textContent === 'Done').at(-1)!);
    await page.telegram('activated');
    const readAgain = column();
    answer = { state: 'down' };
    await page.telegram('activated');
    const line = page.find('.bd-status', page.find('.bdpage'));

    expect({ readAgain, after: column(), line: /^Copy from 30 Dec, \d\d:\d\dTry again$/.test(line.textContent), red: line.classList.contains('down') }).toEqual({ readAgain: 'Done', after: 'Done', line: true, red: false });

    // Reads answer in any order: one older than the last asked for its team changes nothing, also after another team,
    // and what is asked while one is out is read once more after it, past the server's copy.
    wide();
    const out: Array<{ teamId: unknown; fresh: unknown; answer: (reply: Reply) => void }> = [];
    const slow = await toBoard(await chat(serve({ '/api/chat/board': ({ teamId, fresh }) => new Promise<Reply>((answer) => out.push({ teamId, fresh, answer })), '/api/chat/task_teams': () => ok({ state: 'ok', teams: [{ id: 'DE:it', name: 'Germany IT', workspace: 'Germany' }] }), '/api/chat/task_create': () => ok({ state: 'ok', id: 'DE:new' }) })));
    const to = async (name: string) => {
      await slow.click(slow.find('.bd-titlebtn', slow.find('.bdpage')));
      await slow.click(slow.doc.body.querySelectorAll('.ta-item').filter((node) => node.textContent === name).at(-1)!);
    };
    const read = async (at: number, minute: number, title: string) => {
      out[at]!.answer(ok({ ...BOARD, at: `2026-12-30T12:0${minute}:00.000Z`, tasks: [card('DE:7', title, 'DE:s1')] }));
      await flush();
    };
    await to('Germany PR');
    await to('Germany IT');
    await read(2, 2, 'The newer read');
    await read(0, 1, 'The older read');
    const inOrder = cards(slow);
    await slow.telegram('activated');
    await slow.click(slow.find('[data-do="add"]'));
    await slow.type(slow.find('.bd-new textarea'), 'Hang the flags');
    await slow.click(slow.find('.bd-new .pri'));
    const before = out.length;
    await read(3, 3, 'Read before the task');

    expect({ inOrder, before, then: out.slice(before).map(({ teamId, fresh }) => [teamId, fresh]) }).toEqual({ inOrder: ['The newer read'], before: 4, then: [['DE:it', true]] });
  });

  it('closes on Back one layer at a time: the menu, the task, then Tasks', async () => {
    device();
    const page = await toBoard(await chat(serve({ '/api/chat/task': () => ok(taskRead(null)) })));
    await page.click(page.find('.bd-open', page.find('.bdpage')));
    await page.click(page.find('.tdmore'));
    /** Whether the menu, the drawer and the board are up; one on its way out is not. */
    const up = (selector: string) => page.doc.body.querySelectorAll(selector).some((node) => !node.classList.contains('leaving') && !node.hidden);
    const open = () => [up('.ta-sheet'), up('.bd-drawer'), up('.bdpage')];
    const seen = [open()];

    for (let at = 0; at < 3; at += 1) {
      vi.useFakeTimers();
      await page.back();
      await vi.advanceTimersByTimeAsync(1000);
      vi.useRealTimers();
      seen.push(open());
    }

    expect(seen).toEqual([
      [true, true, true],
      [false, true, true],
      [false, false, true],
      [false, false, false],
    ]);
  });
});
