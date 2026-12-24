import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type Page, type Reply } from '../helpers/miniApp';

// The Routines page: the real page opens it from the "/" list and calls the routines endpoints.

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const NEXT = '2026-12-25T07:00:00.000Z';
const BRIEF = { on: true, hour: 8, next: NEXT };
const MONDAY = { id: 's1', name: 'monday', days: [1, 2, 3, 4, 5], time: '09:00', next: '2026-12-28T08:00:00.000Z', on: true, paused: false };
const SPONSORS = { id: 's2', name: 'sponsors', days: [1], time: '09:00', next: null, on: false, paused: true };
const HOURS = { id: 'r1', text: 'Submit hours', repeat: 'weekly', next: null, at: '2026-12-25T16:00:00.000Z', on: false };
const lists = (own: { brief?: unknown; skills?: unknown[]; reminders?: unknown[] } = {}) => ({ brief: null, skills: [], reminders: [], ...own });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const field = (page: Page) => page.byId('text');

/** Types "/" in front of what stands in the field and takes the row "Routines" of the list. */
const openRoutines = async (page: Page, draft = ''): Promise<void> => {
  const text = field(page);
  text.focus();
  fire(text, 'focusin');
  text.value = `/${draft}`;
  text.setSelectionRange(1, 1);
  fire(text, 'input');
  await flush();
  await page.click(page.byId('composer').querySelectorAll('.atpanel .opt').find((row) => row.textContent === 'Routines')!);
};

const open = async (body: unknown, own: Record<string, () => Reply | Promise<Reply>> = {}, draft = ''): Promise<Page> => {
  const page = await openPage('index.html', {
    reduced: true,
    finePointer: true,
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [] }),
      '/api/chat/skills': () => ok({ skills: [] }),
      '/api/chat/routines': () => ok(body),
      ...own,
    },
  });
  await openRoutines(page, draft);
  return page;
};

const rows = (page: Page): string[][] =>
  page.doc.body.querySelectorAll('.rrow').map((row) => [page.find('.rname', row).textContent, page.find('.rline', row).textContent, page.find('.swbtn', row).getAttribute('aria-checked')!]);
const toggle = (page: Page) => page.find('.swbtn');
const toast = (page: Page): string => page.byId('toastw').textContent;

describe('the Routines page', () => {
  it('opens from the "/" list and shows the brief, the skills and the reminders, each with its line', async () => {
    const page = await open(lists({ brief: BRIEF, skills: [MONDAY, SPONSORS], reminders: [HOURS] }));

    expect([page.find('.rtpage').hidden, field(page).value]).toEqual([false, '']);
    expect(rows(page)).toEqual([
      ['Daily brief', 'Daily 8:00 · next 25 Dec', 'true'],
      ['/monday', 'Weekdays 09:00 · next 28 Dec', 'true'],
      ['/sponsors', 'Paused after 3 failed runs', 'false'],
      ['Submit hours', 'Fri 17:00 · off', 'false'],
    ]);
  });

  it('answers a switch at once, then goes back and says so when the save fails', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await open(lists({ brief: BRIEF }), { '/api/chat/routine_switch': () => new Promise<Reply>((resolve) => (answer = resolve)) });

    await page.click(toggle(page));
    const pressed = toggle(page).getAttribute('aria-checked');
    answer({ status: 500, body: {} });
    await flush();

    expect([pressed, toggle(page).getAttribute('aria-checked')]).toEqual(['false', 'true']);
    expect(toast(page)).toContain('Couldn’t save. Try again.');
  });

  it('says that a switch was not saved also when the page was closed and opened again before the answer', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await open(lists({ brief: BRIEF }), { '/api/chat/routine_switch': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(toggle(page));
    await page.click(page.find('[data-action="rt-back"]'));
    await openRoutines(page);

    answer({ status: 500, body: {} });
    await flush();

    expect([toast(page).includes('Couldn’t save. Try again.'), rows(page).map(([name]) => name)]).toEqual([true, ['Daily brief']]);
  });

  it('says that the time of a reminder has passed, and lists it no more', async () => {
    let reads = 0;
    const page = await open(null, {
      '/api/chat/routines': () => ok(lists({ brief: BRIEF, reminders: (reads += 1) === 1 ? [HOURS] : [] })),
      '/api/chat/routine_switch': () => ok({ state: 'passed' }),
    });
    await page.click(page.doc.body.querySelectorAll('.swbtn')[1]!);

    expect([rows(page).map(([name]) => name), toast(page).includes('Its time has passed')]).toEqual([['Daily brief'], true]);
  });

  it('takes a reminder that was deleted elsewhere off the list, even when the list cannot be read again', async () => {
    let reads = 0;
    const page = await open(null, {
      '/api/chat/routines': () => ((reads += 1) === 1 ? ok(lists({ brief: BRIEF, reminders: [HOURS] })) : { status: 500, body: {} }),
      '/api/chat/routine_switch': () => ok({ state: 'gone' }),
    });

    await page.click(page.doc.body.querySelectorAll('.swbtn')[1]!);

    expect([rows(page).map(([name]) => name), toast(page).includes('Already deleted')]).toEqual([['Daily brief'], true]);
  });

  it('puts a skill back to off with its words when three routines run already', async () => {
    const page = await open(lists({ skills: [SPONSORS] }), { '/api/chat/routine_switch': () => ok({ state: 'full' }) });

    await page.click(toggle(page));

    expect(toggle(page).getAttribute('aria-checked')).toBe('false');
    expect(toast(page)).toContain('Three routines can run at once');
  });

  it('keeps the page open over a draft when "Daily brief" is pressed, and says why', async () => {
    const page = await open(lists({ brief: BRIEF }), {}, 'Budget is due');

    await page.click(page.find('[data-action="rt-open"]'));

    expect([page.find('.rtpage').inert, field(page).value, toast(page)]).toEqual([false, 'Budget is due', 'Send or clear your message first']);
  });

  it('"New routine" closes the page and starts the sentence in the empty field', async () => {
    const page = await open(lists());

    await page.click(page.find('[data-action="rt-new"]'));

    expect([field(page).value, field(page).selectionStart, page.doc.activeElement === field(page)]).toEqual(['Remind me every ', 16, true]);
    expect(page.find('.rtpage').inert).toBe(true);
  });

  it('"New routine" leaves a draft that stands in the field as it is', async () => {
    const page = await open(lists(), {}, 'Budget is due');

    await page.click(page.find('[data-action="rt-new"]'));

    expect([field(page).value, page.doc.activeElement === field(page)]).toEqual(['Budget is due', true]);
  });

  it('shows the days and times of Berlin, where 23:30 UTC on 24 December is the 25th', async () => {
    const late = '2026-12-24T23:30:00.000Z';
    const once = { id: 'r2', text: 'Call Jena', repeat: 'none', next: late, at: late, on: true };

    const page = await open(lists({ brief: { ...BRIEF, next: late }, reminders: [once] }));

    expect(rows(page).map((row) => row[1])).toEqual(['Daily 8:00 · next 25 Dec', '25 Dec 00:30']);
  });
});
