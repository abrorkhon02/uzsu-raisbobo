import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The Settings page: the real page opens it from the person's row in the menu or by /settings, and the pages of its
// rows on top of it.

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const EXEC = { brief: { on: true, days: EVERY_DAY, time: '09:00' }, routines: 2, reminders: 3, notes: { enabled: true, count: 4 }, skills: 3 };
const MEMBER = { reminders: 1, notes: { enabled: false, count: 0 }, skills: 1 };

afterEach(() => vi.unstubAllGlobals());

type Serve = NonNullable<OpenOptions['serve']>;

const chat = (serve: Serve = {}, feedback = true) =>
  openPage('index.html', {
    reduced: true,
    finePointer: true,
    userId: 7,
    userName: 'Lena',
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [], feedback }),
      '/api/chat/skills': () => ok({ skills: [] }),
      '/api/chat/settings': () => ok(EXEC),
      '/api/chat/routines': () => ok({ routines: [], mayPlan: true }),
      '/api/chat/reminders': () => ok({ reminders: [] }),
      '/api/chat/notes': () => ok({ enabled: true, notes: [] }),
      ...serve,
    },
  });

const fromMenu = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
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
      before: ['# Runs by itself', 'waiting', 'waiting', 'Reminders', '# About you', 'Memory', 'My details', '# More', 'My feedback', 'Give feedback'],
      after: ['# Runs by itself', 'Morning brief: Daily 9:00', 'Routines: 2 on', 'Reminders: 3', '# About you', 'Memory: 4 notes', 'My details', '# More', 'My feedback', 'Give feedback'],
    });
  });

  it('shows a member only what a member has, opened by /settings', async () => {
    const page = await chat({ '/api/chat/settings': () => ok(MEMBER) }, false);

    await command(page, '/settings');

    expect([isOpen(page, '.stpage'), shown(page)]).toEqual([true, ['# Runs by itself', 'Reminders: 1', '# About you', 'Memory: Off', 'My details']]);
  });

  it('goes back one step to Settings by the button, Telegram’s Back and Escape, and names it', async () => {
    const page = await fromMenu(await chat());
    const steps: unknown[] = [];
    const ways = [
      ['memory', '.mempage', () => page.click(page.find('[data-action="mem-back"]'))],
      ['reminders', '.rmpage', () => page.back()],
      ['cases', '.fbmine', async () => (fire(page.doc.activeElement, 'keydown', { key: 'Escape' }), flush())],
      ['feedback', '.fbpage', () => page.back()],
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

  it('takes no file dropped on it into the chat underneath', async () => {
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
    const page = await fromMenu(await chat());
    const drop = async (): Promise<string[]> => {
      fire(page.byId('msgs'), 'drop', { dataTransfer: { types: ['Files'], files: [{ name: 'report.pdf', type: 'application/pdf', size: 10 }] }, preventDefault: () => {} } as never);
      await flush();
      return page.byId('composer').querySelectorAll('.file-n').map((node) => node.textContent);
    };

    const over = await drop();
    await page.back();

    expect([over, await drop()]).toEqual([[], ['report.pdf']]);
  });

  it('reads the state again once a page on top has gone', async () => {
    let reminders = 3;
    const page = await fromMenu(await chat({ '/api/chat/settings': () => ok({ ...EXEC, reminders }) }));
    await page.click(row(page, 'reminders'));

    reminders = 2;
    await page.back();

    expect(shown(page)[3]).toBe('Reminders: 2');
  });
});
