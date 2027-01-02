import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, type Page, type Reply, formOpen } from '../helpers/miniApp';
import { slides } from '../helpers/slides';
import { ok, EXEC, MEMBER, chat, toTasks, command, isOpen, backName } from '../helpers/tasksPage';

// My profile, the Settings page: the real page opens it from the person's row in the menu or by /settings, and the pages
// of its rows on top of it, the details form among them.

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

const fromMenu = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
  return page;
};

const settings = (page: Page) => page.find('.stpage');
const row = (page: Page, name: string) => page.find(`[data-action="st-open"][data-id="${name}"]`, settings(page));
/** What stands on the page, top to bottom: each tile and row as its label and state. */
const shown = (page: Page): string[] =>
  settings(page)
    .querySelectorAll('.sttile, .strow')
    .map((node) => {
      if (node.classList.contains('stwait')) return 'waiting';
      return [page.find('.stname', node).textContent, node.querySelector('.stval')?.textContent ?? ''].filter((part) => part !== '').join(': ');
    });
/** A Friday, 10:00 in Berlin. */
const onFriday = (): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-01T09:00:00.000Z'));
};
const TODAY_AT_SIX = '2027-01-01T17:00:00.000Z';
const A_MEMBER = { ...MEMBER, nextReminder: TODAY_AT_SIX };
/** What Rais can do, as it stands on the Skills page: each heading and each sentence. */
const sentences = (page: Page): string[] =>
  page
    .find('.skpage')
    .querySelectorAll('.sthead, .strow')
    .map((node) => (node.classList.contains('sthead') ? `# ${node.textContent}` : node.textContent));

describe('the Settings page', () => {
  it('shows the tiles everybody has at once and the others with the answer, from the name in the menu', async () => {
    onFriday();
    let answer = (_reply: Reply): void => {};
    const page = await chat({ '/api/chat/settings': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(page.byId('menubtn'));
    const menuRow = page.find('.merow').textContent;

    await page.click(page.find('.merow'));
    const before = shown(page);
    answer(ok({ ...EXEC, nextReminder: TODAY_AT_SIX, stickers: true }));
    await flush();

    expect({ menuRow, before, after: shown(page) }).toEqual({
      menuRow: 'LLenaMy profile',
      before: ['My details', 'waiting', 'Reminders', 'Memory', 'Skills', 'waiting', 'Feedback', 'What’s new'],
      after: ['My details', 'Routines: 3 on', 'Reminders: Next 18:00', 'Memory: 4 notes', 'Skills: 3', 'Stickers from Rais', 'Feedback', 'What’s new'],
    });
  });

  it.each([
    ['the time of one that comes later today', { nextReminder: TODAY_AT_SIX }, 'Reminders: Next 18:00'],
    ['the time of one the clock of the phone has already left behind', { nextReminder: '2026-12-31T22:58:00.000Z' }, 'Reminders: Next 23:58'],
    ['the day of one just past midnight in Berlin', { nextReminder: '2027-01-01T23:30:00.000Z' }, 'Reminders: Next Sat'],
    ['the day of one six days on', { nextReminder: '2027-01-07T08:00:00.000Z' }, 'Reminders: Next Thu'],
    ['the date of one a week on, whose weekday is today’s', { nextReminder: '2027-01-08T08:00:00.000Z' }, 'Reminders: Next 8 Jan'],
    ['Due now where the active ones are all past due', { reminders: 1 }, 'Reminders: Due now'],
    ['an invitation without an active one', { reminders: 0 }, 'Reminders: Add one'],
  ])('says on the tile Reminders %s', async (_, answered, said) => {
    onFriday();
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, ...answered }) }));

    expect(shown(page)[2]).toBe(said);
  });

  it('leaves the morning brief out of the count on the tile Routines while it is off', async () => {
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, brief: { ...EXEC.brief, on: false } }) }));

    expect(shown(page)[1]).toBe('Routines: 2 on');
  });

  it('invites on a tile with nothing to count, and names the tile by the invitation', async () => {
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, brief: undefined, routines: 0, reminders: 0, notes: { enabled: true, count: 0 }, skills: 0 }) }));

    const tiles = ['routines', 'reminders', 'memory', 'skills'].map((name) => row(page, name));
    expect({ shown: shown(page).slice(1, 5), named: tiles.map((tile) => tile.getAttribute('aria-label')) }).toEqual({
      shown: ['Routines: Set one up', 'Reminders: Add one', 'Memory: Tell Rais something', 'Skills: Add one'],
      named: ['Routines, set one up', 'Reminders, add one', 'Memory, tell Rais something', 'Skills, add one'],
    });
  });

  it.each([
    ['the morning brief is switched off and there is no other', { brief: { ...EXEC.brief, on: false }, routines: 0 }, []],
    ['a routine of one’s own is switched off, without a morning brief', { brief: undefined, routines: 0 }, [{ id: 'r1' }]],
  ])('says All off on the tile Routines where %s', async (_, answered, stored) => {
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, ...answered }), '/api/chat/routines': () => ok({ routines: stored, mayPlan: true }) }));

    expect([shown(page)[1], row(page, 'routines').getAttribute('aria-label')]).toEqual(['Routines: All off', null]);
  });

  it.each([
    ['Chairperson of UzSU Global, Global', 'Chairperson of UzSU Global'],
    ['Head of IT, Germany', 'Head of IT, Germany'],
  ])('says the position "%s" under the name as "%s"', async (role, said) => {
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, me: { key: 'p1', role, face: null } }) }));

    expect(page.find('.metop p', settings(page)).textContent).toBe(said);
  });

  it.each([
    ['with memory on, a button that writes the start of a sentence in the main chat', true, ['Nothing remembered yet', 'Tell Rais something']],
    ['with memory off, no button', false, ['Nothing remembered yet']],
  ])('says on the empty Memory page, %s', async (_, enabled, said) => {
    const page = await fromMenu(await chat({ '/api/chat/notes': () => ok({ enabled, notes: [] }) }));
    await page.click(row(page, 'memory'));
    const words = page.find('.mempage .rempty').children.map((node) => node.textContent);

    const button = page.find('.mempage').querySelector('[data-action="mem-tell"]');
    if (button !== null) await page.click(button);

    const field = page.byId('text');
    expect({ words, field: field.value, caret: button === null ? null : [page.doc.activeElement === field, field.selectionStart], memory: isOpen(page, '.mempage'), profile: isOpen(page, '.stpage'), sent: page.requests.filter(({ path }) => path === '/api/chat/send') }).toEqual({
      words: said,
      field: enabled ? 'Remember that ' : '',
      caret: enabled ? [true, 'Remember that '.length] : null,
      memory: !enabled,
      // Left for the chat, or out of reach under the Memory page.
      profile: false,
      sent: [],
    });
  });

  it('is reached from the own row at the bottom of the menu, under People, My tasks, Notion pages, Questions and Main chat', async () => {
    const page = await chat({ '/api/chat/settings': () => ok({ ...EXEC, people: true }), '/api/chat/conversations': () => ok({ conversations: [], pages: true, tasks: true, questions: true }) });

    await page.click(page.byId('menubtn'));

    expect(page.byId('drawer').children.map((node) => node.className.replace(/^pltile pl-\w+ /, ''))).toEqual(['searchslot', 'peoplerow', 'tasksrow', 'pagesrow', 'questionsrow', 'mainrow on', 'dlist', 'merow']);
  });

  it('shows a member only what a member has, opened by /settings', async () => {
    onFriday();
    const page = await chat({ '/api/chat/settings': () => ok(A_MEMBER) }, false);

    await command(page, '/settings');

    // Feedback is off here, so its row is not there either.
    expect([isOpen(page, '.stpage'), shown(page)]).toEqual([true, ['My details', 'Reminders: Next 18:00', 'Memory: Off', 'Skills: 1', 'What’s new']]);
  });

  it('goes back one step to My profile by the button, Telegram’s Back and Escape, and names it', async () => {
    const page = await fromMenu(await chat());
    const steps: unknown[] = [];
    const ways = [
      ['memory', '.mempage', () => page.click(page.find('[data-action="mem-back"]'))],
      ['reminders', '.rmpage', () => page.back()],
      ['feedback', '.fbmine', async () => (fire(page.doc.activeElement, 'keydown', { key: 'Escape' }), flush())],
      ['skills', '.skpage', () => page.click(page.find('[data-action="sk-back"]', page.find('.skpage')))],
      ['news', '.nwpage', () => page.back()],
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
        ['memory', 'My profile', true, false, false, true],
        ['reminders', 'My profile', true, false, false, true],
        ['feedback', 'My profile', true, false, false, true],
        ['skills', 'My profile', true, false, false, true],
        ['news', 'My profile', true, false, false, true],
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

  it('gives the focus back to the tile whose page was left', async () => {
    const page = await fromMenu(await chat());
    const focused: unknown[] = [];

    for (const [name, selector] of [['routines', '.rnpage'], ['memory', '.mempage'], ['feedback', '.fbmine'], ['news', '.nwpage']] as const) {
      await page.click(row(page, name));
      await page.back();
      focused.push([name, page.doc.activeElement === row(page, name), isOpen(page, selector)]);
    }

    expect(focused).toEqual([
      ['routines', true, false],
      ['memory', true, false],
      ['feedback', true, false],
      ['news', true, false],
    ]);
  });

  it('gives way with its page to a new reminder, so that the field is there', async () => {
    const page = await fromMenu(await chat());
    await page.click(row(page, 'reminders'));

    await page.click(page.find('[data-action="rt-new"]'));

    expect([isOpen(page, '.rmpage'), isOpen(page, '.stpage'), page.byId('text').value, page.doc.activeElement === page.byId('text')]).toEqual([false, false, 'Remind me ', true]);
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
    let routines = 2;
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, routines }) }));
    await page.click(row(page, 'reminders'));

    routines = 3;
    await page.back();

    expect(shown(page)[1]).toBe('Routines: 4 on');
  });

  it.each(['its button', 'Telegram’s Back', 'Escape'])('opens My details over My profile and goes back to it by %s, without a load', async (way) => {
    const page = await fromMenu(await chat({ '/api/details/get': () => ok({ name: 'Lena', email: 'lena@example.org', position: 'Volunteer', saved: true }) }));
    await page.type(page.byId('text'), 'half a thought');
    const pressed = row(page, 'details');
    await page.click(pressed);
    const form = page.find('.dtpage');
    const there = [formOpen(page), page.find('.mback', form).textContent, page.find('#name', form).value];

    if (way === 'its button') await page.click(page.find('.mback', form));
    else if (way === 'Telegram’s Back') await page.back();
    else {
      fire(page.doc.body, 'keydown', { key: 'Escape' });
      await flush();
    }

    expect({
      there,
      open: formOpen(page),
      settings: isOpen(page, '.stpage'),
      focused: page.doc.activeElement === pressed,
      field: page.byId('text').value,
      kept: page.storage.has('rais.draft'),
      loads: page.navigations,
    }).toEqual({ there: [true, 'My profile', 'Lena'], open: false, settings: true, focused: true, field: 'half a thought', kept: false, loads: [] });
  });

  it('opens My details anew each time, and leaves nothing listening behind', async () => {
    const page = await fromMenu(await chat({ '/api/details/get': () => ok({ name: 'Lena', email: 'lena@example.org', position: 'Volunteer', saved: true }) }));
    const before = page.listening();
    for (let i = 0; i < 10; i += 1) {
      await page.click(row(page, 'details'));
      await page.back();
    }
    const after = page.listening();
    await page.click(row(page, 'details'));

    expect([after - before, page.doc.body.querySelectorAll('.dtpage').length, page.find('#name').value]).toEqual([0, 1, 'Lena']);
  });

  it('has a member’s tiles ready when the menu opens, so that no tile waits and goes', async () => {
    onFriday();
    const held: Array<() => void> = [];
    const later = (body: unknown) => () => new Promise<Reply>((resolve) => held.push(() => resolve(ok(body))));
    const page = await chat({ '/api/chat/settings': later(A_MEMBER) }, false);
    await page.click(page.byId('menubtn'));
    for (const answer of held.splice(0)) answer();
    await flush();

    await page.click(page.find('.merow'));

    expect(shown(page)).toEqual(['My details', 'Reminders: Next 18:00', 'Memory: Off', 'Skills: 1', 'What’s new']);
  });

  it('lists every sentence of what Rais can do on the Skills page under its heading, without the place for a link', async () => {
    const page = await fromMenu(await chat({ '/api/chat/skills': () => ok({ skills: [], examples: EXAMPLES }) }));

    await page.click(row(page, 'skills'));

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

  it('stands the person’s own skills above what Rais can do', async () => {
    const page = await fromMenu(await chat({ '/api/chat/skills': () => ok({ skills: [{ id: 's1', name: 'monday', text: 'Write my update.' }], examples: EXAMPLES.slice(0, 1) }) }));

    await page.click(row(page, 'skills'));

    expect(page.find('.skpage').querySelectorAll('.rname, .sthead, .stex').map((node) => node.textContent)).toEqual(['/monday', 'UzSU', 'What is UzSU?']);
  });

  it('lists the release notes on What’s new, the newest on its tile and the older under their day, each with the picture of its place', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T10:00:00Z') });
    const notes = [
      { version: '0.3', date: '2 Jan 2027', day: '2027-01-02', place: 'tasks', title: 'Third', items: ['One thing.', 'Another thing.'] },
      { version: '0.2', date: '1 Jan 2027', day: '2027-01-01', place: 'nowhere', title: 'Second', items: ['A step.'] },
      { version: '0.1', date: '30 Dec 2026', day: '2026-12-30', title: 'First', items: ['A start.'] },
    ];
    const page = await fromMenu(await chat({ '/api/chat/news': () => ok({ notes }) }));

    await page.click(row(page, 'news'));

    const shown = page.find('.nwpage');
    expect({ words: shown.querySelectorAll('h1, h2, h3, p, li').map((node) => node.textContent), pictures: shown.querySelectorAll('.art').map((node) => node.className) }).toEqual({
      words: ['What’s new', 'Today · 0.3', 'Third', 'One thing.', 'Another thing.', 'Yesterday', 'Second', 'A step.', 'Wednesday 30 December', 'First', 'A start.'],
      pictures: ['art art-tasks', 'art art-news art-sm', 'art art-news art-sm'],
    });
  });

  it('says that What’s new could not be read, and reads it at a press on Try again', async () => {
    let online = false;
    const page = await fromMenu(await chat({ '/api/chat/news': () => (online ? ok({ notes: [{ version: '0.1', date: '1 Jan 2027', day: '2027-01-01', title: 'First', items: [] }] }) : { status: 0, body: null }) }));
    await page.click(row(page, 'news'));
    const offline = page.find('.nwpage .plbig').textContent;

    online = true;
    await page.click(page.find('[data-action="sk-retry"]', page.find('.nwpage')));

    expect([offline, page.find('.nwpage .nwbig').textContent]).toEqual(['Couldn’t load what’s new', 'First']);
  });

  it('writes a tapped sentence into the empty field and sends nothing, and leaves a draft as it is', async () => {
    const page = await chat({ '/api/chat/skills': () => ok({ skills: [], examples: EXAMPLES }) });
    const tapped = async (words: string) => {
      await fromMenu(page);
      await page.click(row(page, 'skills'));
      await page.click(page.find('.skpage').querySelectorAll('.strow').find((node) => node.textContent === words)!);
      return [page.byId('text').value, isOpen(page, '.skpage'), isOpen(page, '.stpage')];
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

describe('the switch Stickers from Rais', () => {
  const toggle = (page: Page) => page.find('[data-action="st-switch"]', settings(page));
  const checked = (page: Page) => page.find('[data-action="st-switch"]', settings(page)).getAttribute('aria-checked');

  it('stands where a pack is configured, turns at a tap and tells the server', async () => {
    const sent: unknown[] = [];
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...MEMBER, stickers: true }), '/api/chat/stickerswitch': (body) => (sent.push(body.on), ok({ on: body.on })) }));
    const before = [page.find('.stname', toggle(page)).textContent, checked(page)];

    await page.click(toggle(page));

    expect({ before, after: checked(page), sent }).toEqual({ before: ['Stickers from Rais', 'true'], after: 'false', sent: [false] });
  });

  it('goes back when the server does not take the change', async () => {
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...MEMBER, stickers: true }), '/api/chat/stickerswitch': () => ({ status: 503, body: { state: 'busy' } }) }));

    await page.click(toggle(page));

    expect(checked(page)).toBe('true');
  });
});

describe('My profile and its pages while they slide in', () => {
  const SAVED = { name: 'Lena Weber', email: 'lena@example.org', position: 'Volunteer', saved: true, place: { country: 'DE', team: 'it', position: 'member', title: '' } };
  const within = (page: Page, selector: string, what: string) => page.find(what, page.find(selector));
  /** Each page with its way back, one thing to press on it, and what that press changes. */
  const PAGES: Array<[string, string | null, string, string, string, (page: Page) => unknown]> = [
    ['My profile', null, '.stpage', '[data-action="st-back"]', '[data-id="memory"]', (page) => isOpen(page, '.mempage')],
    ['My details', 'details', '.dtpage', '.mback', '[data-value="officer"]', (page) => within(page, '.dtpage', '[data-value="officer"]').getAttribute('aria-checked') === 'true'],
    ['Routines', 'routines', '.rnpage', '[data-action="rt-back"]', '[data-action="rt-new"]', (page) => page.doc.body.querySelector('.sk-form') !== null],
    ['Reminders', 'reminders', '.rmpage', '[data-action="rt-back"]', '[data-action="rt-new"]', (page) => !isOpen(page, '.rmpage')],
    ['Memory', 'memory', '.mempage', '[data-action="mem-back"]', '[data-action="mem-pop"]', (page) => !page.find('.mempop').hidden],
    ['Skills', 'skills', '.skpage', '[data-action="sk-back"]', '[data-action="sk-new"]', (page) => page.doc.body.querySelector('.sk-form') !== null],
    ['What Rais can do', 'skills', '.skpage', '[data-action="sk-back"]', '.strow', (page) => !isOpen(page, '.skpage')],
    ['What’s new', 'news', '.nwpage', '[data-action="sk-back"]', '[data-action="sk-retry"]', (page) => page.requests.filter(({ path }) => path === '/api/chat/news').length > 2],
    ['Feedback', 'feedback', '.fbmine', '[data-action="fbc-back"]', '[data-action="fbc-key"]', (page) => within(page, '.fbmine', 'h2').textContent !== 'Feedback'],
  ];

  it.each(PAGES)('%s takes no press but Back until it has arrived, and holds the focus itself', async (_, tile, selector, back, control, changed) => {
    const moving = slides();
    const page = await chat({
      '/api/details/get': () => ok(SAVED),
      '/api/chat/notes': () => ok({ enabled: true, notes: [{ id: 'n1', text: 'Answers in Uzbek', at: '2026-12-01T10:00:00.000Z' }] }),
      '/api/chat/skills': () => ok({ skills: [], examples: EXAMPLES }),
    });
    const enter = async (): Promise<void> => {
      if (tile === null) {
        await page.click(page.byId('menubtn'));
        await page.click(page.find('.merow'));
        return;
      }
      await page.click(row(page, tile));
    };
    if (tile !== null) {
      await page.click(page.byId('menubtn'));
      await page.click(page.find('.merow'));
      await moving.arrive();
    }

    await enter();
    await page.click(within(page, selector, back));
    const left = !isOpen(page, selector) || page.find(selector).inert === true;
    await moving.arrive();

    await enter();
    const focused = page.doc.activeElement === page.find(selector);
    await page.click(within(page, selector, control));
    const early = changed(page);
    await moving.arrive();
    await page.click(within(page, selector, control));

    expect({ left, focused, early, late: changed(page) }).toEqual({ left: true, focused: true, early: false, late: true });
  });
});
