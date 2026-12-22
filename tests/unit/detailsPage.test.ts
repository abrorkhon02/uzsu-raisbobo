import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The "Your details" page booted from its real shell and driven the way a person does. The 2 s return runs on fake
// timers. Everyone here is invented.

const PERSON = { name: 'Madina Rashidova', email: 'madina.rashidova@example.org', position: 'Events coordinator' };
const stored = (values: Partial<typeof PERSON> = {}, saved = false): Reply => ({ status: 200, body: { ...PERSON, ...values, saved } });
const savedReply = (waiting: boolean): Reply => ({ status: 200, body: { state: 'saved', waiting } });
const NOT_AVAILABLE: Reply = { status: 403, body: { state: 'not_available' } };
const BROKEN: Reply = { status: 500, body: { state: 'error' } };

const open = (get: Reply[], save: Reply[] = [savedReply(false)], options: OpenOptions = {}): Promise<Page> =>
  openPage('details.html', { ...options, replies: { '/api/details/get': get, '/api/details/save': save } });

const submit = (page: Page): Promise<void> => page.click(page.byId('submit'));
const values = (page: Page): string[] => ['name', 'email', 'position'].map((key) => page.byId(key).value);
const errorOf = (page: Page, key: string): string => page.byId(`${key}-e`).textContent;
const saves = (page: Page): unknown[] => page.requests.filter((request) => request.path === '/api/details/save').map((request) => request.body);
const shown = (page: Page): string[] => ['form', 'answering', 'done', 'gate'].filter((id) => !page.byId(id).hidden);
/** The heading and the buttons of the screen that is up. */
const screen = (page: Page, id: string): string[] => [page.find(id === 'gate' ? 'h2' : 'h1', page.byId(id)).textContent, ...page.byId(id).querySelectorAll('button').map((button) => button.textContent)];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('details page: loading', () => {
  it('asks for the stored values with the launch data and shows them with Continue', async () => {
    const page = await open([stored()]);

    expect(page.requests).toEqual([{ path: '/api/details/get', body: { initData: 'query_id=TEST' } }]);
    expect(values(page)).toEqual(['Madina Rashidova', 'madina.rashidova@example.org', 'Events coordinator']);
    expect(page.byId('submit').textContent).toBe('Continue');
    expect(page.byId('submit').disabled).toBe(false);
  });

  it('says Save to a person who saved the form before', async () => {
    const page = await open([stored({}, true)]);

    expect(page.byId('submit').textContent).toBe('Save');
  });

  it('offers a retry after a failed load and shows the form once it succeeds', async () => {
    const page = await open([BROKEN, stored()]);
    expect(shown(page)).toEqual(['gate']);
    expect(screen(page, 'gate')).toEqual(['Couldn’t load your details', 'Try again']);

    await page.click(page.find('button', page.byId('gate')));

    expect(shown(page)).toEqual(['form']);
    expect(values(page)).toEqual(['Madina Rashidova', 'madina.rashidova@example.org', 'Events coordinator']);
  });

  it('offers a retry when the load is refused by something in front of the API', async () => {
    const page = await open([{ status: 403, body: null }, stored()]);
    expect(screen(page, 'gate')).toEqual(['Couldn’t load your details', 'Try again']);

    await page.click(page.find('button', page.byId('gate')));

    expect(shown(page)).toEqual(['form']);
  });

  it('shows the refusal, with nothing to press, when the load answers 403', async () => {
    const page = await open([NOT_AVAILABLE]);

    expect(shown(page)).toEqual(['gate']);
    expect(screen(page, 'gate')).toEqual(['This chat isn’t available to you.']);
  });
});

describe('details page: saving', () => {
  it('sends the values trimmed, with the launch data', async () => {
    const page = await open([stored()]);
    await page.type(page.byId('name'), '  Timur Saidov ');
    await page.type(page.byId('email'), ' timur.saidov@example.org  ');
    await page.type(page.byId('position'), ' Treasurer ');

    await submit(page);

    expect(saves(page)).toEqual([{ initData: 'query_id=TEST', name: 'Timur Saidov', email: 'timur.saidov@example.org', position: 'Treasurer' }]);
  });

  it('returns to the chat two seconds after a save that answers a waiting question', async () => {
    const page = await open([stored()], [savedReply(true)]);

    await submit(page);

    expect(shown(page)).toEqual(['answering']);
    expect(screen(page, 'answering')).toEqual(['Rais is answering your question', 'Back to chat']);
    await vi.advanceTimersByTimeAsync(1999);
    expect(page.closes()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.closes()).toBe(1);
  });

  it('closes at once on Back to chat and not a second time', async () => {
    const page = await open([stored()], [savedReply(true)]);
    await submit(page);

    await page.click(page.find('button', page.byId('answering')));
    expect(page.closes()).toBe(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(page.closes()).toBe(1);
  });

  it('offers the chat after a first save with nothing waiting and opens it on Open chat', async () => {
    const page = await open([stored()]);

    await submit(page);

    expect(shown(page)).toEqual(['done']);
    expect(screen(page, 'done')).toEqual(['You’re in', 'Open chat']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.closes()).toBe(0);

    await page.click(page.find('button', page.byId('done')));
    expect(page.navigations).toEqual(['/app#tgWebAppData=TEST']);
  });

  it('offers the chat instead of closing while a typed message waits as a draft', async () => {
    const page = await open([stored()], [savedReply(true)], { storage: new Map([['rais.draft', 'When is the next meeting?']]) });

    await submit(page);

    expect(shown(page)).toEqual(['done']);
    expect(screen(page, 'done')).toEqual(['You’re in', 'Open chat']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.closes()).toBe(0);
  });

  it('offers the chat after an edit too while a typed message waits as a draft', async () => {
    const page = await open([stored({}, true)], [savedReply(false)], { storage: new Map([['rais.draft', 'When is the next meeting?']]) });

    await submit(page);

    expect(shown(page)).toEqual(['done']);
  });

  it('keeps the form after an edit and shows Saved for a short while', async () => {
    const page = await open([stored({}, true)]);

    await submit(page);

    expect(shown(page)).toEqual(['form']);
    expect(page.byId('note').hidden).toBe(false);
    expect(page.byId('note').textContent).toBe('Saved');
    await vi.advanceTimersByTimeAsync(2659);
    expect(page.byId('note').hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.byId('note').hidden).toBe(true);
  });

  it('keeps the values and says so when a save fails', async () => {
    const page = await open([stored()], [BROKEN]);
    await page.type(page.byId('position'), 'Treasurer');

    await submit(page);

    expect(shown(page)).toEqual(['form']);
    expect(page.byId('msg').textContent).toBe('Not saved. Try again');
    expect(values(page)).toEqual(['Madina Rashidova', 'madina.rashidova@example.org', 'Treasurer']);
    expect(page.byId('submit').disabled).toBe(false);
  });

  it('gives the keyboard focus back to the button when a save fails', async () => {
    const page = await open([stored()], [BROKEN]);
    page.byId('submit').focus();

    await submit(page);

    expect(page.doc.activeElement).toBe(page.byId('submit'));
  });

  it('marks the field the server refused until it is changed', async () => {
    const page = await open([stored()], [{ status: 422, body: { fields: ['email'] } }]);

    await submit(page);

    expect(errorOf(page, 'email')).toBe('Check this email address');
    expect(page.byId('email').getAttribute('aria-invalid')).toBe('true');
    expect(page.doc.activeElement).toBe(page.byId('email'));
    expect(errorOf(page, 'name')).toBe('');
    page.leave(page.byId('email'));
    expect(errorOf(page, 'email')).toBe('Check this email address');

    await page.type(page.byId('email'), 'madina@example.org');
    expect(errorOf(page, 'email')).toBe('');
    expect(page.byId('email').getAttribute('aria-invalid')).toBe(null);
  });

  it('counts a 403 from in front of the API as a failed save', async () => {
    const page = await open([stored()], [{ status: 403, body: null }, savedReply(false)]);

    await submit(page);

    expect(shown(page)).toEqual(['form']);
    expect(page.byId('msg').textContent).toBe('Not saved. Try again');
    expect(values(page)).toEqual(['Madina Rashidova', 'madina.rashidova@example.org', 'Events coordinator']);
    await submit(page);
    expect(shown(page)).toEqual(['done']);
  });

  it('shows the refusal when a save answers 403', async () => {
    const page = await open([stored()], [NOT_AVAILABLE]);

    await submit(page);

    expect(shown(page)).toEqual(['gate']);
    expect(screen(page, 'gate')).toEqual(['This chat isn’t available to you.']);
  });
});

describe('details page: validation', () => {
  /** An address of exactly `length` characters. */
  const address = (length: number): string => `${'a'.repeat(length - '@example.org'.length)}@example.org`;

  it.each([
    ['a name of 2 characters', 'name', 'Al'],
    ['a name of 64 characters', 'name', 'a'.repeat(64)],
    ['a position of 2 characters', 'position', 'IT'],
    ['a position of 64 characters', 'position', 'p'.repeat(64)],
    ['an email of 254 characters', 'email', address(254)],
  ])('saves %s', async (_label, key, value) => {
    const page = await open([stored()]);
    await page.type(page.byId(key), value);

    await submit(page);

    expect(saves(page)).toEqual([{ initData: 'query_id=TEST', ...PERSON, [key]: value }]);
  });

  it.each([
    ['an empty name', 'name', '   ', 'Enter your full name'],
    ['an empty email', 'email', '', 'Enter your email'],
    ['an empty position', 'position', '', 'Enter your position'],
    ['a name of 1 character', 'name', 'A', 'Check your name'],
    ['a name of 65 characters', 'name', 'a'.repeat(65), 'At most 64 characters'],
    ['a position of 1 character', 'position', 'P', 'Check your position'],
    ['a position of 65 characters', 'position', 'p'.repeat(65), 'At most 64 characters'],
    ['an @ in the name', 'name', 'Madina @madina', 'Check your name'],
    ['a control character in the position', 'position', 'Events\u0007coordinator', 'Check your position'],
    ['an email without a domain', 'email', 'madina.rashidova@', 'Check this email address'],
    ['an email of 255 characters', 'email', address(255), 'Check this email address'],
  ])('refuses %s', async (_label, key, value, message) => {
    const page = await open([stored()]);
    await page.type(page.byId(key), value);

    await submit(page);

    expect(errorOf(page, key)).toBe(message);
    expect(saves(page)).toEqual([]);
  });

  it('leaves an empty field passed over unmarked until the button is pressed', async () => {
    const page = await open([stored({ position: '' })]);
    await page.type(page.byId('position'), '');

    page.leave(page.byId('position'));
    expect(errorOf(page, 'position')).toBe('');

    await submit(page);
    expect(errorOf(page, 'position')).toBe('Enter your position');
  });
});

describe('details page: screen', () => {
  it('puts the caret in the first empty field for a mouse', async () => {
    const page = await open([stored({ email: '', position: '' })], [], { finePointer: true });

    expect(page.doc.activeElement).toBe(page.byId('email'));
  });

  it('focuses nothing on a touch screen, so no keyboard covers the page', async () => {
    const page = await open([stored({ email: '', position: '' })], [], { finePointer: false });

    expect(page.doc.activeElement).toBe(page.doc.body);
  });

  it.each([
    ['the visual viewport', 461, 700, '461px', true],
    ['the height Telegram reports', 700, 500, '500px', true],
    ['a height 120 px under the layout without taking it for a keyboard', 632, 752, '632px', false],
    ['a height 121 px under the layout as a keyboard', 631, 752, '631px', true],
  ])('is as tall as what is visible: %s', async (_label, viewport, telegram, height, keyboard) => {
    const page = await open([stored()], [], { viewport: { height: viewport }, telegramHeight: telegram, layoutHeight: 752 });

    expect(page.byId('page').style.getPropertyValue('--page-h')).toBe(height);
    expect(page.byId('page').classList.contains('kb')).toBe(keyboard);
  });

  it('keeps its full height while the page is pinch zoomed', async () => {
    const page = await open([stored()], [], { viewport: { height: 376, scale: 2 }, telegramHeight: 752 });

    expect(page.byId('page').style.getPropertyValue('--page-h')).toBe('');
    expect(page.byId('page').classList.contains('kb')).toBe(false);
  });
});
