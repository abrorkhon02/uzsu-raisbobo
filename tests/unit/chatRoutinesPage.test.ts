import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The Routines page, its form and the Reminders page: the real page opens them from the "/" list and calls the app.

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
const routine = (own: Record<string, unknown>) => ({ id: 'o1', kind: 'own', title: 'Late tasks', text: 'List what is late in my team', skill: null, days: [1, 2, 3, 4, 5], time: '09:00', next: '2026-12-28T08:00:00.000Z', on: true, paused: false, quiet: false, ...own });
const BRIEF = routine({ id: 'brief', kind: 'brief', title: null, text: null, days: EVERY_DAY, time: '08:00', next: '2026-12-25T07:00:00.000Z' });
const LATE = routine({});
const MONDAY = routine({ id: 'k1', kind: 'skill', title: null, text: null, skill: { id: 's1', name: 'monday' }, days: [1], next: null, on: false, paused: true });
const WEEKEND = routine({ id: 'o2', title: 'Weekend plan', days: [6, 7], time: '10:00', next: null, on: false });
const HOURS = { id: 'r1', text: 'Submit hours', repeat: 'weekly', next: null, at: '2026-12-25T16:00:00.000Z', on: false };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const field = (page: Page) => page.byId('text');
const listRows = (page: Page) => page.byId('composer').querySelectorAll('.atpanel').find((panel) => !panel.classList.contains('leaving'))!.querySelectorAll('.opt');

/** Types "/" in front of what stands in the field and takes a row of the list. */
const openFromList = async (page: Page, name: 'Routines' | 'Reminders', draft = ''): Promise<void> => {
  const text = field(page);
  text.focus();
  fire(text, 'focusin');
  text.value = `/${draft}`;
  text.setSelectionRange(1, 1);
  fire(text, 'input');
  await flush();
  await page.click(listRows(page).find((row) => row.textContent === name)!);
};

type Serve = NonNullable<OpenOptions['serve']>;

const chat = (serve: Serve = {}) =>
  openPage('index.html', {
    reduced: true,
    finePointer: true,
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [] }),
      '/api/chat/skills': () => ok({ skills: [] }),
      '/api/chat/routines': () => ok({ routines: [], mayPlan: true }),
      '/api/chat/reminders': () => ok({ reminders: [] }),
      ...serve,
    },
  });

/** The chat with the Routines page open over these routines. */
const openRoutines = async (routines: unknown[], serve: Serve = {}): Promise<Page> => {
  const page = await chat({ '/api/chat/routines': () => ok({ routines, mayPlan: true }), ...serve });
  await openFromList(page, 'Routines');
  return page;
};

/** The chat with the Reminders page open over these reminders. */
const openReminders = async (reminders: unknown[], serve: Serve = {}, draft = ''): Promise<Page> => {
  const page = await chat({ '/api/chat/reminders': () => ok({ reminders }), ...serve });
  await openFromList(page, 'Reminders', draft);
  return page;
};

const routinesPage = (page: Page) => page.find('.rnpage');
const remindersPage = (page: Page) => page.find('.rmpage');
const rows = (page: Page, within = routinesPage(page)): string[][] =>
  within.querySelectorAll('.rrow').map((row) => [page.find('.rname', row).textContent, page.find('.rline', row).textContent, page.find('.swbtn', row).getAttribute('aria-checked')!]);
const names = (page: Page, within = routinesPage(page)): string[] => rows(page, within).map(([name]) => name!);
const toast = (page: Page): string => page.byId('toastw').textContent;
/** The bodies of the calls to `action`, without the sign-in they all carry. */
const sent = (page: Page, action: string) => page.requests.filter((request) => request.path === `/api/chat/${action}`).map(({ body }) => ({ ...(body as object), initData: undefined }));
/** Lets a sheet that closes leave the page. */
const settle = () => vi.advanceTimersByTimeAsync(500);

const sheet = (page: Page) => page.doc.body.querySelector('.sheet.routine');
const words = (page: Page) => page.find('.sk-what textarea');
const saveButton = (page: Page) => page.find('.sk-save');
const day = (page: Page, number: number) => page.find('.rs-days').querySelectorAll('.rs-day')[number - 1]!;
const newRoutine = (page: Page) => page.click(page.find('[data-action="rt-new"]', routinesPage(page)));
const tapRow = (page: Page, id: string) => page.click(page.find(`[data-action="rt-open"][data-id="${id}"]`));
const save = async (page: Page): Promise<void> => {
  await page.click(saveButton(page));
  await settle();
};

describe('the Routines page', () => {
  it('opens from the "/" list and shows the brief first, then the routines, each with its line', async () => {
    const page = await openRoutines([BRIEF, LATE, MONDAY, WEEKEND]);

    expect([routinesPage(page).hidden, field(page).value]).toEqual([false, '']);
    expect(rows(page)).toEqual([
      ['Morning brief', 'Daily 8:00 · next 25 Dec', 'true'],
      ['Late tasks', 'Weekdays 9:00 · next 28 Dec', 'true'],
      ['/monday', 'Mon 9:00 · paused', 'false'],
      ['Weekend plan', 'Sat, Sun 10:00 · off', 'false'],
    ]);
  });

  it('answers a switch at once, then goes back and says so when the save fails', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await openRoutines([BRIEF], { '/api/chat/routine_switch': () => new Promise<Reply>((resolve) => (answer = resolve)) });

    await page.click(page.find('.swbtn'));
    const pressed = page.find('.swbtn').getAttribute('aria-checked');
    answer({ status: 500, body: {} });
    await flush();

    expect(sent(page, 'routine_switch')).toEqual([{ id: 'brief', on: false }]);
    expect([pressed, page.find('.swbtn').getAttribute('aria-checked')]).toEqual(['false', 'true']);
    expect(toast(page)).toContain('Couldn’t save. Try again.');
  });

  it('says that a switch was not saved also when the page was closed and opened again before the answer', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await openRoutines([BRIEF], { '/api/chat/routine_switch': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(page.find('.swbtn'));
    await page.click(page.find('[data-action="rt-back"]', routinesPage(page)));
    await openFromList(page, 'Routines');

    answer({ status: 500, body: {} });
    await flush();

    expect([toast(page).includes('Couldn’t save. Try again.'), names(page)]).toEqual([true, ['Morning brief']]);
  });

  it('takes a routine that was deleted elsewhere off the list, even when the list cannot be read again', async () => {
    let gone = false;
    const page = await openRoutines([], {
      '/api/chat/routines': () => (gone ? { status: 500, body: {} } : ok({ routines: [BRIEF, LATE], mayPlan: true })),
      '/api/chat/routine_switch': () => ((gone = true), ok({ state: 'gone' })),
    });

    await page.click(page.find('.swbtn[data-id="o1"]'));

    expect([names(page), toast(page).includes('Already deleted')]).toEqual([['Morning brief'], true]);
  });

  it('puts a routine back to off with its words when five run already', async () => {
    const page = await openRoutines([WEEKEND], { '/api/chat/routine_switch': () => ok({ state: 'full' }) });

    await page.click(page.find('.swbtn'));

    expect(page.find('.swbtn').getAttribute('aria-checked')).toBe('false');
    expect(toast(page)).toContain('Five routines can run at once');
  });

  it('offers who plans no routines neither the row of the list nor a new one', async () => {
    const page = await chat({ '/api/chat/routines': () => ok({ routines: [], mayPlan: false }) });
    await page.type(field(page), '/');
    await flush();
    const offered = listRows(page).map((row) => row.textContent);

    // The command still opens the page for who types it.
    await page.type(field(page), '/routines');
    await page.click(page.byId('go'));

    expect([offered.includes('Routines'), offered.includes('Reminders')]).toEqual([false, true]);
    expect([routinesPage(page).hidden, page.find('.rempty', routinesPage(page)).textContent]).toEqual([false, 'No routines yet']);
    expect(routinesPage(page).querySelector('[data-action="rt-new"]')).toBeNull();
  });
});

describe('the form of a routine', () => {
  const made = routine({ id: 'o3', title: 'Boats', text: 'Sum up the boats', days: EVERY_DAY });

  it('saves a new routine once with its words, days, time and whether only when it matters, and lists it', async () => {
    let answer: (reply: Reply) => void = () => {};
    let saved = false;
    const page = await openRoutines([], {
      '/api/chat/routines': () => ok({ routines: saved ? [made] : [], mayPlan: true }),
      '/api/chat/routine_create': () => new Promise<Reply>((resolve) => (answer = resolve)),
    });
    await newRoutine(page);
    await page.type(words(page), ' Sum up the boats ');
    await page.click(day(page, 7));
    await page.click(page.find('.rs-quiet'));

    await page.click(saveButton(page));
    const busy = [saveButton(page).textContent, saveButton(page).getAttribute('aria-busy'), saveButton(page).disabled];
    // The keyboard can send the form again, past the disabled button.
    fire(page.find('.sk-form'), 'submit');
    await flush();
    saved = true;
    answer(ok({ state: 'ok', routine: made }));
    await flush();
    await settle();

    expect(busy).toEqual(['Save', 'true', true]);
    expect(sent(page, 'routine_create')).toEqual([{ id: expect.stringMatching(UUID) as string, text: 'Sum up the boats', days: [1, 2, 3, 4, 5, 6], time: '09:00', quiet: true }]);
    expect([sheet(page), names(page)]).toEqual([null, ['Boats']]);
  });

  it('can be saved only with words and at least one day', async () => {
    const page = await openRoutines([]);
    await newRoutine(page);
    const off = () => saveButton(page).disabled;
    const empty = off();
    await page.type(words(page), '   ');
    const blank = off();
    await page.type(words(page), 'Sum up the boats');
    const filled = off();
    for (const number of EVERY_DAY) await page.click(day(page, number));
    const noDay = off();
    await page.click(day(page, 3));

    expect([empty, blank, filled, noDay, off()]).toEqual([true, true, false, true, false]);
  });

  it('offers ideas that fill the box only while it is empty', async () => {
    const page = await openRoutines([]);
    await newRoutine(page);
    const ideas = () => page.doc.body.querySelectorAll('.rs-idea');

    await page.click(ideas()[2]!);
    const taken = words(page).value;
    await page.click(ideas()[0]!);
    const kept = words(page).value;
    await page.type(words(page), '');
    await page.click(ideas()[0]!);

    expect([taken, kept, words(page).value]).toEqual(['List what is late in my team', 'List what is late in my team', 'Brief me on my tasks for the day']);
  });

  it.each([
    ['full', 'Five routines can run at once'],
    ['kept_full', '20 routines is the limit'],
  ])('keeps the words and says why when the new one is answered with %s', async (state, line) => {
    const page = await openRoutines([], { '/api/chat/routine_create': () => ok({ state }) });
    await newRoutine(page);
    await page.type(words(page), 'Sum up the boats');

    await save(page);

    expect([page.find('.sk-line').textContent, words(page).value, saveButton(page).disabled]).toEqual([line, 'Sum up the boats', false]);
  });

  it('keeps the words of a new routine that was closed unsaved', async () => {
    const page = await openRoutines([]);
    await newRoutine(page);
    await page.type(words(page), 'Sum up the boats');
    await page.click(page.find('.sh-x'));
    await settle();

    await newRoutine(page);

    expect(words(page).value).toBe('Sum up the boats');
  });

  it('says that a save failed also when the form was closed before the answer', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await openRoutines([LATE], { '/api/chat/routine_change': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await tapRow(page, 'o1');
    await save(page);
    await page.click(page.find('.sheet.routine [aria-label="Close"]'));
    await settle();
    const silent = toast(page).includes('Couldn’t save. Try again.');

    answer({ status: 500, body: {} });
    await flush();

    expect([sheet(page), silent, toast(page).includes('Couldn’t save. Try again.')]).toEqual([null, false, true]);
  });

  it('sends a new routine under one id until it is saved or its words are emptied', async () => {
    const replies: Reply[] = [{ status: 500, body: {} }, { status: 500, body: {} }, ok({ state: 'ok', routine: made }), ok({ state: 'ok', routine: made }), { status: 500, body: {} }, ok({ state: 'ok', routine: made })];
    const page = await openRoutines([], { '/api/chat/routine_create': () => replies.shift()! });
    const write = async (said: string): Promise<void> => {
      if (sheet(page) === null) await newRoutine(page);
      await page.type(words(page), said);
      await save(page);
    };

    // The answer is lost twice, and the sheet is closed and opened again before the third try.
    await write('Sum up the boats');
    await write('Sum up the boats');
    await page.click(page.find('.sh-x'));
    await settle();
    await newRoutine(page);
    await save(page);
    await write('List what is late');
    await write('Count the flags');
    await page.type(words(page), '');
    await write('Count the badges');

    const ids = sent(page, 'routine_create').map((body) => (body as unknown as { id: string }).id);
    // Which of the calls went under the id of which: three tries of the first, then each routine under its own.
    expect(ids.map((id) => ids.indexOf(id))).toEqual([0, 0, 0, 3, 4, 5]);
  });

  it('opens a routine filled and saves the change under its id', async () => {
    const page = await openRoutines([LATE], { '/api/chat/routine_change': () => ok({ state: 'ok', routine: LATE }) });
    await tapRow(page, 'o1');
    const filled = [words(page).value, page.find('.rs-time input').value, page.doc.body.querySelectorAll('.rs-day').map((button) => button.getAttribute('aria-pressed'))];
    await page.type(words(page), 'List what is late');
    await page.type(page.find('.rs-time input'), '17:30');

    await save(page);

    expect(filled).toEqual(['List what is late in my team', '09:00', ['true', 'true', 'true', 'true', 'true', 'false', 'false']]);
    expect(sent(page, 'routine_change')).toEqual([{ id: 'o1', text: 'List what is late', days: [1, 2, 3, 4, 5], time: '17:30', quiet: false }]);
  });

  it('closes the form and says so when the routine was changed elsewhere after its card was made', async () => {
    const page = await openRoutines([BRIEF], { '/api/chat/routine_change': () => ok({ state: 'changed' }) });
    await tapRow(page, 'brief');
    await page.click(day(page, 6));

    await save(page);

    expect([toast(page).includes('Changed in the meantime'), page.doc.body.querySelector('.sheet.routine')]).toEqual([true, null]);
  });

  it('changes the brief by days and time alone, with nothing to write or delete', async () => {
    const page = await openRoutines([BRIEF], { '/api/chat/routine_change': () => ok({ state: 'ok', routine: BRIEF }) });
    await tapRow(page, 'brief');
    const parts = ['.sk-what', '.rs-quiet', '.sk-trash'].map((selector) => page.doc.body.querySelector(selector));
    await page.click(day(page, 6));

    await save(page);

    expect(parts).toEqual([null, null, null]);
    expect(sent(page, 'routine_change')).toEqual([{ id: 'brief', days: [1, 2, 3, 4, 5, 7], time: '08:00' }]);
  });

  it('names the skill of its routine instead of a box, and sends no words', async () => {
    const page = await openRoutines([MONDAY], { '/api/chat/routine_change': () => ok({ state: 'ok', routine: MONDAY }) });
    await tapRow(page, 'k1');
    const shown = [page.doc.body.querySelector('.sk-what'), page.find('.rs-skill').textContent];

    await save(page);

    expect(shown).toEqual([null, '/monday']);
    expect(sent(page, 'routine_change')).toEqual([{ id: 'k1', days: [1], time: '09:00', quiet: false }]);
  });

  it('deletes a routine, and Undo sends it back exactly as the delete returned it', async () => {
    let listed = [LATE];
    const deleted = { ...LATE, days: [2], time: '07:45' };
    const page = await openRoutines([], {
      '/api/chat/routines': () => ok({ routines: listed, mayPlan: true }),
      '/api/chat/routine_delete': () => ((listed = []), ok({ state: 'ok', routine: deleted })),
      '/api/chat/routine_restore': () => ((listed = [LATE]), ok({ state: 'ok', routine: deleted })),
    });
    await tapRow(page, 'o1');

    await page.click(page.find('.sk-trash'));
    await settle();
    const after = [sheet(page), names(page), toast(page).includes('Routine deleted')];
    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    await settle();

    expect(after).toEqual([null, [], true]);
    expect(sent(page, 'routine_delete')).toEqual([{ id: 'o1' }]);
    expect(sent(page, 'routine_restore')).toEqual([{ routine: deleted }]);
    expect(names(page)).toEqual(['Late tasks']);
  });
});

describe('the card of a routine', () => {
  const CARD = '0a8c2c56-8a0f-4d6b-9c3e-6f0d5b1a2e37';
  /** The chat with this routine on a waiting card; the server has not ended it yet when the page asks again. */
  const withCard = (asked: Record<string, unknown>, serve: Serve = {}): Promise<Page> => {
    const { id, kind, title, text, skill, days, time, quiet } = asked;
    const item = { step: 1, what: 'Save a routine', title: 'Boats', text: 'Sum up the boats', facts: [{ label: 'When', value: 'Daily 8:00' }] };
    const card = { id: CARD, messageId: 102, state: 'waiting', kind: 'save_routine', title: 'Boats', lines: [], doAll: false, items: [item], routine: { id, kind, title, text, skill, days, time, quiet } };
    const rows = [{ id: 101, role: 'user', at: '2026-12-24T11:00:00.000Z', markdown: 'Sum up the boats every day' }, { id: 102, role: 'rais', at: '2026-12-24T11:00:01.000Z', markdown: 'Boats', card: true }];
    return chat({ '/api/chat/history': () => ok({ rows, cards: [card], mark: 'm', answering: false }), ...serve });
  };
  const press = (page: Page, name: string) => page.click(page.find('.kard').querySelectorAll('.btns button').find((button) => button.textContent === name)!);
  /** The one line a card gives way to, once it has shown its end. */
  const line = async (page: Page): Promise<string> => {
    await vi.waitFor(() => page.find('.kard .sum'), { timeout: 5000, interval: 100 });
    return page.find('.kard .sum').textContent;
  };

  it.each([
    ['routine_create', routine({ id: null, title: 'Boats', text: 'Sum up the boats', days: EVERY_DAY, time: '08:00' }), { id: CARD, card: CARD, text: 'Sum up the boats', days: EVERY_DAY, time: '07:30', quiet: false }],
    ['routine_change', { ...LATE, on: false }, { id: 'o1', card: CARD, on: true, text: 'List what is late in my team', days: [1, 2, 3, 4, 5], time: '07:30', quiet: false }],
    ['routine_change', BRIEF, { id: 'brief', card: CARD, on: true, days: EVERY_DAY, time: '07:30' }],
  ])('sends one %s that names the card when the form behind Edit is saved, and reads as saved', async (action, asked, body) => {
    const page = await withCard(asked, { [`/api/chat/${action}`]: () => ok({ state: 'ok', routine: LATE }) });

    await press(page, 'Edit');
    await page.type(page.find('.rs-time input'), '07:30');
    await save(page);

    expect([sent(page, 'routine_create'), sent(page, 'routine_change')].flat()).toEqual([body]);
    expect(sent(page, 'confirm')).toEqual([]);
    expect([sheet(page), await line(page)]).toEqual([null, 'Routine saved']);
  });

  it('reads as closed once it was cancelled', async () => {
    const page = await withCard(LATE, { '/api/chat/confirm': () => ok({ cards: [{ id: CARD, messageId: 102, state: 'skipped', ended: true }] }) });

    await press(page, 'Cancel');

    expect(sent(page, 'confirm')).toEqual([{ skip: [CARD] }]);
    expect(await line(page)).toBe('Closed');
  });

  it('gives the focus back to Edit of the card when the form behind it closes', async () => {
    const page = await withCard(LATE);
    await press(page, 'Edit');
    const edit = () => page.find('.kard').querySelector('.edit')!;

    await page.click(page.find('.sheet.routine [aria-label="Close"]'));
    await settle();

    expect([sheet(page), page.doc.activeElement === edit()]).toEqual([null, true]);
  });
});

describe('a delete on either page', () => {
  it.each([
    ['Routines', '.sk-trash', 'o1'],
    ['Reminders', '.rs-del', 'r1'],
  ] as const)('of the %s leaves the focus on Undo when asked by key, and not after a tap', async (name, bin, id) => {
    const focused: Array<string | null | undefined> = [];
    for (const detail of [0, 1]) {
      const serve = { '/api/chat/routine_delete': () => ok({ state: 'ok', routine: LATE }) };
      const page = name === 'Routines' ? await openRoutines([LATE], serve) : await openReminders([HOURS]);
      await tapRow(page, id);
      fire(page.find(bin), 'click', { detail });
      await flush();
      focused.push(page.doc.activeElement?.getAttribute('aria-label'));
    }

    expect([focused[0] === 'Undo', focused[1] === 'Undo']).toEqual([true, false]);
  });

  it.each([
    ['Routines', '.sk-trash', 'o1'],
    ['Reminders', '.rs-del', 'r1'],
  ] as const)('of the %s gives the focus back to the restored row after Undo by key', async (name, bin, id) => {
    let listed = [LATE];
    const routines = {
      '/api/chat/routines': () => ok({ routines: listed, mayPlan: true }),
      '/api/chat/routine_delete': () => ((listed = []), ok({ state: 'ok', routine: LATE })),
      '/api/chat/routine_restore': () => ((listed = [LATE]), ok({ state: 'ok', routine: LATE })),
    };
    const page = name === 'Routines' ? await openRoutines([LATE], routines) : await openReminders([HOURS]);
    await tapRow(page, id);
    fire(page.find(bin), 'click', { detail: 0 });
    await flush();

    fire(page.find('[data-nav="undo"]', page.byId('toastw')), 'click', { detail: 0 });
    await flush();
    await settle();

    const root = name === 'Routines' ? routinesPage(page) : remindersPage(page);
    expect(page.doc.activeElement === page.find(`[data-action="rt-open"][data-id="${id}"]`, root)).toBe(true);
  });
});

describe('the Reminders page', () => {
  const once = (own: Record<string, unknown>) => ({ id: 'r2', text: 'Call Jena', repeat: 'none', next: '2026-12-24T23:30:00.000Z', at: '2026-12-24T23:30:00.000Z', on: true, ...own });

  it('opens for /reminders typed, with one marked line and no new skill', async () => {
    const skill = { id: 'reminders', name: 'reminders', title: 'My reminders', line: 'Your reminders', run: 'What are my reminders?' };
    const page = await chat({ '/api/chat/skills': () => ok({ skills: [skill] }), '/api/chat/reminders': () => ok({ reminders: [HOURS] }) });
    const text = field(page);
    text.focus();
    fire(text, 'focusin');
    text.value = '/reminders';
    text.setSelectionRange(10, 10);
    fire(text, 'input');
    await flush();
    const rows = [...listRows(page)].map((row) => row.textContent);
    const marked = [...page.byId('composer').querySelectorAll('.atfoot [aria-selected="true"]')].map((row) => row.textContent);

    fire(text, 'keydown', { key: 'Enter' });
    await flush();

    expect([rows, marked, remindersPage(page).hidden, sent(page, 'send')]).toEqual([['Reminders'], ['Reminders'], false, []]);
  });

  it('opens from the "/" list and shows the reminders with the days and times of Berlin', async () => {
    const page = await openReminders([HOURS, once({})]);

    expect([remindersPage(page).hidden, field(page).value]).toEqual([false, '']);
    // 23:30 UTC on 24 December is the 25th in Berlin.
    expect(rows(page, remindersPage(page))).toEqual([
      ['Submit hours', 'Fri 17:00 · off', 'false'],
      ['Call Jena', '25 Dec 0:30', 'true'],
    ]);
  });

  it('says that the time of a reminder has passed, and lists it no more', async () => {
    let passed = false;
    const page = await openReminders([], {
      '/api/chat/reminders': () => ok({ reminders: passed ? [] : [HOURS] }),
      '/api/chat/reminder_switch': () => ((passed = true), ok({ state: 'passed' })),
    });

    await page.click(page.find('.swbtn', remindersPage(page)));

    expect(sent(page, 'reminder_switch')).toEqual([{ id: 'r1', on: true }]);
    expect([names(page, remindersPage(page)), toast(page).includes('Its time has passed')]).toEqual([[], true]);
  });

  /** Opens "Submit hours" and presses Delete in its sheet. */
  const deleteHours = async (): Promise<Page> => {
    const page = await openReminders([HOURS, once({})], { '/api/chat/reminder_delete': () => ok({ state: 'ok' }) });
    await page.click(page.find('[data-action="rt-open"][data-id="r1"]'));
    await page.click(page.find('.rs-del'));
    await settle();
    return page;
  };

  it('asks the server to delete a reminder only once the offer to undo it has run out', async () => {
    const page = await deleteHours();
    const offered = [names(page, remindersPage(page)), toast(page).includes('Reminder deleted'), sent(page, 'reminder_delete')];

    await vi.advanceTimersByTimeAsync(6000);

    expect(offered).toEqual([['Call Jena'], true, []]);
    expect(sent(page, 'reminder_delete')).toEqual([{ id: 'r1' }]);
  });

  it('keeps a reminder whose delete was taken back', async () => {
    const page = await deleteHours();

    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(names(page, remindersPage(page))).toEqual(['Submit hours', 'Call Jena']);
    expect(sent(page, 'reminder_delete')).toEqual([]);
  });

  it('"New reminder" closes the page and starts the sentence in the empty field', async () => {
    const page = await openReminders([]);

    await page.click(page.find('[data-action="rt-new"]', remindersPage(page)));

    expect([field(page).value, field(page).selectionStart, page.doc.activeElement === field(page)]).toEqual(['Remind me ', 10, true]);
    expect(remindersPage(page).inert).toBe(true);
  });

  it.each([
    ['an empty field', '', 'Remind me ', 10],
    ['typed words, which stay behind it', 'call Madina on Friday', 'Remind me call Madina on Friday', 10],
    ['words that already begin so', 'Remind me at nine', 'Remind me at nine', 10],
    ['a command, which is left as it is since behind other words it would go to the chat', '/feedback the door', '/feedback the door', 18],
  ])('Reminder in the plus writes "Remind me " into %s', async (_, typed, value, caret) => {
    const page = await chat();
    await page.type(field(page), typed);
    field(page).setSelectionRange(typed.length, typed.length);

    await page.click(page.byId('add'));
    await page.click(page.find('[data-action="remind-me"]', page.byId('attach')));

    expect([field(page).value, field(page).selectionStart, page.doc.activeElement === field(page)]).toEqual([value, caret, true]);
  });

  it('"New reminder" keeps a draft behind the words it writes', async () => {
    const page = await openReminders([], {}, 'Budget is due');

    await page.click(page.find('[data-action="rt-new"]', remindersPage(page)));

    expect([field(page).value, field(page).selectionStart, page.doc.activeElement === field(page)]).toEqual(['Remind me Budget is due', 10, true]);
  });
});
