import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The "Your details" page booted from its real shell and driven the way a person does. The 2 s return runs on fake
// timers. Everyone here is invented.

const PERSON = { name: 'Madina Rashidova', email: 'madina.rashidova@example.org' };
const PLACE = { country: 'DE', team: 'finance-coop', position: 'officer' };
type Stored = Partial<typeof PERSON> & { place?: Record<string, string | null> | null };
const stored = ({ place = { ...PLACE, title: null }, ...values }: Stored = {}, saved = false): Reply => ({ status: 200, body: { ...PERSON, ...values, position: 'Finance officer · Germany', saved, ...(place === null ? {} : { place }) } });
/** A stored place with a title of the person's own. */
const titled = (title: string): Stored => ({ place: { ...PLACE, position: 'other', title } });
const savedReply = (waiting: boolean, claim: Record<string, unknown> | null = null): Reply => ({ status: 200, body: { state: 'saved', waiting, claim } });
const LENA = { name: 'Lena Weber', role: 'Finance executive' };
const WAITING = { state: 'waiting', by: [LENA], text: 'Lena confirms' };
const HELD = { state: 'held', text: 'Already your position' };
const NOT_AVAILABLE: Reply = { status: 403, body: { state: 'not_available' } };
const BROKEN: Reply = { status: 500, body: { state: 'error' } };

const open = (get: Reply[], save: Array<Reply | Promise<Reply>> = [savedReply(false)], options: OpenOptions = {}): Promise<Page> =>
  openPage('details.html', { ...options, replies: { '/api/details/get': get, '/api/details/save': save } });

const submit = (page: Page): Promise<void> => page.click(page.byId('submit'));
/** The radios of a field that are on the page. */
const radios = (page: Page, key: string): FakeElement[] => page.byId(key).querySelectorAll('[role="radio"]').filter((node) => !node.hidden);
const chosen = (page: Page, key: string): string => radios(page, key).find((node) => node.getAttribute('aria-checked') === 'true')?.textContent ?? '';
const values = (page: Page): string[] => [page.byId('name').value, page.byId('email').value, chosen(page, 'country'), chosen(page, 'team'), chosen(page, 'position')];
const PREFILLED = ['Madina Rashidova', 'madina.rashidova@example.org', 'Germany', 'Finance', 'Officer'];
const names = (page: Page, key: string): string[] => radios(page, key).map((node) => node.textContent);
const radio = (page: Page, key: string, name: string): FakeElement => {
  const found = radios(page, key).find((node) => node.textContent === name);
  if (found === undefined) throw new Error(`no choice ${name}`);
  return found;
};
const pick = (page: Page, key: string, name: string): Promise<void> => page.click(radio(page, key, name));
/** What the card says: the name, the line under it and the letters in its circle. */
const living = (page: Page): string[] => ['card-name', 'card-line', 'card-face'].map((id) => page.byId(id).textContent);
const press = (element: FakeElement, key: string): void => fire(element, 'keydown', { key });
const errorOf = (page: Page, key: string): string => page.byId(`${key}-e`).textContent;
const saves = (page: Page): unknown[] => page.requests.filter((request) => request.path === '/api/details/save').map((request) => request.body);
const shown = (page: Page): string[] => ['form', 'answering', 'sent', 'done', 'gate'].filter((id) => !page.byId(id).hidden);
/** The heading and the buttons of the screen that is up; an icon button by its name. */
const screen = (page: Page, id: string): string[] => [page.find(id === 'gate' ? 'h2' : 'h1', page.byId(id)).textContent, ...page.byId(id).querySelectorAll('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)];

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
    expect(values(page)).toEqual(PREFILLED);
    expect(page.byId('title-f').hidden).toBe(true);
    expect(page.byId('change').hidden).toBe(true);
    expect(page.byId('submit').textContent).toBe('Continue');
    expect(page.byId('submit').disabled).toBe(false);
  });

  it.each([
    ['holds the place of the position while it loads, so that nothing below jumps', {}, ['name', 'email', 'country', 'team', 'position']],
    ['keeps an invite to its two fields while it loads', { hash: `#invite=${'A'.repeat(43)}` }, ['name', 'email']],
  ])('%s', async (_, options, fields) => {
    const page = await open([new Promise<Reply>(() => {}) as never], [], options);

    expect(['name', 'email', 'country', 'team', 'position', 'title'].filter((key) => !page.byId(`${key}-f`).hidden)).toEqual(fields);
  });

  it('keeps the words of the button as they are while a typed field is left, so that the press on it lands', async () => {
    const page = await open([stored(titled('Budget lead'), true)]);
    const words = page.byId('label').childNodes[0];

    await page.type(page.byId('name'), 'Madina Karimova');
    page.leave(page.byId('name'));
    await page.type(page.byId('title'), 'Treasurer');
    page.leave(page.byId('title'));

    expect(page.byId('label').childNodes[0]).toBe(words);
  });

  it('says Save to a person who saved the form before', async () => {
    const page = await open([stored({}, true)]);

    expect(page.byId('submit').textContent).toBe('Save');
  });

  it('opens a place with a title of its own on Something else, with the title filled in', async () => {
    const page = await open([stored(titled('Budget lead'), true)]);

    expect(chosen(page, 'position')).toBe('Something else');
    expect(page.byId('title-f').hidden).toBe(false);
    expect(page.byId('title').value).toBe('Budget lead');
  });

  it('offers a retry after a failed load and shows the form once it succeeds', async () => {
    const page = await open([BROKEN, stored()]);
    expect(shown(page)).toEqual(['gate']);
    expect(screen(page, 'gate')).toEqual(['Couldn’t load your details', 'Try again']);

    await page.click(page.find('button', page.byId('gate')));

    expect(shown(page)).toEqual(['form']);
    expect(values(page)).toEqual(PREFILLED);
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

describe('details page: choices', () => {
  it('offers the choices in the order of the design', async () => {
    const page = await open([stored()]);

    expect([names(page, 'country'), names(page, 'team'), names(page, 'position')]).toEqual([
      ['Global', 'Germany', 'UK'],
      ['Operations', 'InfoCom', 'Finance', 'IT', 'Strategy', 'Leadership', 'No team'],
      ['Executive', 'Officer', 'Member', 'Something else'],
    ]);
  });

  it('shows the object of its team on each team choice, as decoration, and none on No team', async () => {
    const page = await open([stored()]);

    expect(radios(page, 'team').map((node) => [node.textContent, node.querySelectorAll('img').map((img) => [img.getAttribute('src')!.split('?')[0], img.getAttribute('alt')])])).toEqual([
      ['Operations', [['/app/assets/team-operations.webp', '']]],
      ['InfoCom', [['/app/assets/team-infocom.webp', '']]],
      ['Finance', [['/app/assets/team-finance-coop.webp', '']]],
      ['IT', [['/app/assets/team-it.webp', '']]],
      ['Strategy', [['/app/assets/team-strategy.webp', '']]],
      ['Leadership', [['/app/assets/team-leadership.webp', '']]],
      ['No team', []],
    ]);
  });

  it('brings the positions only once there is a team', async () => {
    const page = await open([stored({ place: null })]);
    const before = [page.byId('position-f').hidden, chosen(page, 'country'), chosen(page, 'team')];

    await pick(page, 'team', 'IT');

    expect([before, page.byId('position-f').hidden, names(page, 'position')]).toEqual([[true, '', ''], false, ['Executive', 'Officer', 'Member', 'Something else']]);
  });

  it('follows the team with the positions, keeping only one the new team has', async () => {
    const page = await open([stored()]);

    await pick(page, 'team', 'IT');
    expect(chosen(page, 'position')).toBe('Officer');

    await pick(page, 'team', 'Leadership');
    expect(chosen(page, 'position')).toBe('');
    await submit(page);
    expect(errorOf(page, 'position')).toBe('Choose a position');
    expect(saves(page)).toEqual([]);
    expect(names(page, 'position')).toEqual(['Secretary General', 'Deputy', 'Head of Strategy', 'Something else']);
  });

  it('asks for a title only for Something else, and sends it', async () => {
    const page = await open([stored()]);
    expect(page.byId('title-f').hidden).toBe(true);

    await pick(page, 'position', 'Something else');
    expect(page.byId('title-f').hidden).toBe(false);
    await page.type(page.byId('title'), ' Budget lead ');
    await submit(page);

    expect(saves(page)).toEqual([{ initData: 'query_id=TEST', ...PERSON, ...PLACE, position: 'other', title: 'Budget lead' }]);
  });

  it('hides the position without a team and sends none', async () => {
    const page = await open([stored(titled('Budget lead'))]);

    await pick(page, 'team', 'No team');
    expect([page.byId('position-f').hidden, page.byId('title-f').hidden]).toEqual([true, true]);
    await submit(page);

    expect(saves(page)).toEqual([{ initData: 'query_id=TEST', ...PERSON, country: 'DE', team: 'none' }]);
  });

  it('chooses with the arrows, round the ends, and leaves one radio of a field for Tab', async () => {
    const page = await open([stored()]);
    const state = (): unknown[] => [chosen(page, 'team'), page.doc.activeElement.textContent, radios(page, 'team').filter((node) => node.getAttribute('tabindex') === '0').map((node) => node.textContent)];
    const steps: unknown[] = [];
    radio(page, 'team', 'Finance').focus();

    for (const key of ['ArrowRight', 'ArrowDown', 'End', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowUp']) {
      press(page.doc.activeElement, key);
      await flush();
      steps.push(state());
    }

    expect(steps).toEqual(['IT', 'Strategy', 'No team', 'Operations', 'No team', 'Operations', 'No team'].map((name) => [name, name, [name]]));
    expect(page.byId('team').getAttribute('role')).toBe('radiogroup');
  });

  it('names each field to a screen reader and lets Tab reach the first choice where none is made', async () => {
    const page = await open([stored({ place: null })]);

    expect(['country', 'team'].map((key) => [page.byId(page.byId(key).getAttribute('aria-labelledby')!).textContent, radios(page, key).map((node) => node.getAttribute('tabindex'))])).toEqual([
      ['Country', ['0', '-1', '-1']],
      ['Team', ['0', '-1', '-1', '-1', '-1', '-1', '-1']],
    ]);
  });
});

describe('details page: the card', () => {
  it('fills in while the person types and chooses', async () => {
    const page = await open([stored({ name: '', place: null })]);
    const cards = [living(page)];
    const grounds = [page.byId('card').className];
    const look = (): void => {
      cards.push(living(page));
      grounds.push(page.byId('card').className);
    };

    await page.type(page.byId('name'), 'Madina Rashidova');
    look();
    await pick(page, 'country', 'Germany');
    look();
    await pick(page, 'team', 'Operations');
    look();
    await pick(page, 'position', 'Officer');
    look();

    expect([cards, grounds]).toEqual([
      [
        ['Your name', '', ''],
        ['Madina Rashidova', '', 'MR'],
        ['Madina Rashidova', 'Germany', 'MR'],
        ['Madina Rashidova', 'Operations, Germany', 'MR'],
        ['Madina Rashidova', 'Officer, Operations, Germany', 'MR'],
      ],
      ['idc', 'idc', 'idc', 'idc on ppg-green', 'idc on ppg-green'],
    ]);
  });

  it('names no team beside a position of the leadership, uses the title of Something else and stands plain without a team', async () => {
    const page = await open([stored()]);
    const said: string[] = [];
    const look = (): void => void said.push(`${page.byId('card-line').textContent} | ${page.byId('card').className}`);

    await pick(page, 'team', 'Leadership');
    await pick(page, 'position', 'Deputy');
    look();
    await pick(page, 'team', 'Finance');
    await pick(page, 'position', 'Something else');
    await page.type(page.byId('title'), 'Budget lead');
    look();
    await pick(page, 'team', 'No team');
    look();

    expect(said).toEqual(['Deputy, Germany | idc on ppg-sand', 'Budget lead, Finance, Germany | idc on ppg-ochre', 'Germany | idc']);
  });

  it('has no picture button on /app/details, where there is no sheet of pictures', async () => {
    const page = await open([stored()]);

    expect([page.byId('picture').hidden, page.byId('card-face').textContent]).toEqual([true, 'MR']);
  });
});

describe('details page: saving', () => {
  it('sends the values trimmed and the choices, with the launch data', async () => {
    const page = await open([stored({ place: null })]);
    await page.type(page.byId('name'), '  Timur Saidov ');
    await page.type(page.byId('email'), ' timur.saidov@example.org  ');
    await pick(page, 'country', 'UK');
    await pick(page, 'team', 'Leadership');
    await pick(page, 'position', 'Head of Strategy');

    await submit(page);

    expect(saves(page)).toEqual([{ initData: 'query_id=TEST', name: 'Timur Saidov', email: 'timur.saidov@example.org', country: 'UK', team: 'leadership', position: 'Head of Strategy' }]);
  });

  it('sends once when the button is pressed twice', async () => {
    const page = await open([stored()], [new Promise<Reply>(() => {})]);

    await submit(page);
    expect(page.byId('submit').disabled).toBe(true);
    fire(page.byId('form'), 'submit');
    await pick(page, 'team', 'IT');

    expect([saves(page).length, chosen(page, 'team')]).toEqual([1, 'Finance']);
  });

  it('names who confirms after a save that claims a position', async () => {
    const timur = { name: 'Timur Saidov', role: null };
    const page = await open([stored()], [savedReply(false, { ...WAITING, by: [LENA, timur], text: 'Lena or Timur confirms' })]);

    await submit(page);

    expect(shown(page)).toEqual(['sent']);
    expect(screen(page, 'sent')).toEqual(['Lena or Timur confirms', 'Open chat']);
    expect(page.byId('deciders').querySelectorAll('li').map((row) => row.querySelectorAll('span').map((part) => part.textContent))).toEqual([
      ['LW', 'Lena WeberFinance executive', 'Finance executive'],
      ['TS', 'Timur Saidov'],
    ]);
    expect(page.doc.activeElement.textContent).toBe('Lena or Timur confirms');
    await page.click(page.find('button', page.byId('sent')));
    expect(page.navigations).toEqual(['/app#tgWebAppData=TEST']);
  });

  it('puts who confirms in one line beside a waiting question', async () => {
    const page = await open([stored()], [savedReply(true, WAITING)]);

    await submit(page);

    expect(shown(page)).toEqual(['answering']);
    expect([page.byId('waits').hidden, page.byId('waits').textContent]).toEqual([false, 'Lena confirms']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(page.closes()).toBe(1);
  });

  it.each([
    ['held', HELD],
    ['often', { state: 'often', text: 'Too many changes. Try again later.' }],
    ['declined', { state: 'declined', text: 'Lena said no to this. Message Lena.', username: 'lena' }],
  ])('shows the server’s own text for a claim that is %s', async (_state, claim) => {
    const page = await open([stored()], [savedReply(false, claim)]);

    await submit(page);

    expect(shown(page)).toEqual(['sent']);
    expect(screen(page, 'sent')).toEqual([claim.text, 'Open chat']);
    expect(page.byId('deciders').hidden).toBe(true);
  });

  it('says Saved, not Already your position, when a later save leaves the held place', async () => {
    const page = await open([stored({}, true)], [savedReply(false, HELD)]);
    await page.type(page.byId('email'), 'madina@example.org');

    await submit(page);

    expect(shown(page)).toEqual(['form']);
    expect(page.byId('savednote').textContent).toBe('Saved');
  });

  it('says Already your position when a later save chose another place', async () => {
    const page = await open([stored({}, true)], [savedReply(false, HELD)]);
    await pick(page, 'position', 'Member');

    await submit(page);

    expect(screen(page, 'sent')).toEqual(['Already your position', 'Open chat']);
  });

  it('puts names, titles and roles on the page as text only', async () => {
    const markup = '<img src=x onerror=alert(1)>';
    const page = await open([stored({ name: markup, ...titled(markup) })], [savedReply(false, { ...WAITING, by: [{ name: markup, role: markup }], text: `${markup} confirms` })]);
    expect([page.byId('name').value, page.byId('title').value]).toEqual([markup, markup]);

    await submit(page);

    expect(page.byId('sent').querySelectorAll('img')).toEqual([]);
    expect(page.find('b', page.byId('deciders')).textContent).toBe(markup);
    expect(page.byId('sent-text').textContent).toBe(`${markup} confirms`);
  });

  it('returns to the chat two seconds after a save that answers a waiting question', async () => {
    const page = await open([stored()], [savedReply(true)]);

    await submit(page);

    expect(shown(page)).toEqual(['answering']);
    expect(page.byId('head').classList.contains('thinking')).toBe(true);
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
    expect(page.byId('savednote').hidden).toBe(false);
    expect(page.byId('savednote').textContent).toBe('Saved');
    await vi.advanceTimersByTimeAsync(2659);
    expect(page.byId('savednote').hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.byId('savednote').hidden).toBe(true);
  });

  it('keeps what was typed and chosen and says so when a save fails', async () => {
    const page = await open([stored()], [BROKEN]);
    await page.type(page.byId('name'), 'Madina Saidova');
    await pick(page, 'team', 'IT');

    await submit(page);

    expect(shown(page)).toEqual(['form']);
    expect(page.byId('msg').textContent).toBe('Not saved. Try again');
    expect(values(page)).toEqual(['Madina Saidova', 'madina.rashidova@example.org', 'Germany', 'IT', 'Officer']);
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

  it('marks a refused choice until another is made', async () => {
    const page = await open([stored()], [{ status: 422, body: { fields: ['position'] } }]);

    await submit(page);
    expect(errorOf(page, 'position')).toBe('Choose a position');
    expect(page.doc.activeElement === radio(page, 'position', 'Officer')).toBe(true);

    await pick(page, 'position', 'Member');
    expect(errorOf(page, 'position')).toBe('');
    expect(page.byId('position').getAttribute('aria-invalid')).toBe(null);
  });

  it('counts a 403 from in front of the API as a failed save', async () => {
    const page = await open([stored()], [{ status: 403, body: null }, savedReply(false)]);

    await submit(page);

    expect(shown(page)).toEqual(['form']);
    expect(page.byId('msg').textContent).toBe('Not saved. Try again');
    expect(values(page)).toEqual(PREFILLED);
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
    ['a title of 2 characters', 'title', 'IT'],
    ['a title of 64 characters', 'title', 'p'.repeat(64)],
    ['an email of 254 characters', 'email', address(254)],
  ])('saves %s', async (_label, key, value) => {
    const page = await open([stored(titled('Budget lead'))]);
    await page.type(page.byId(key), value);

    await submit(page);

    expect(saves(page)).toEqual([{ initData: 'query_id=TEST', ...PERSON, ...PLACE, position: 'other', title: 'Budget lead', [key]: value }]);
  });

  it.each([
    ['an empty name', 'name', '   ', 'Enter your full name'],
    ['an empty email', 'email', '', 'Enter your email'],
    ['an empty title', 'title', '', 'Enter your title'],
    ['a name of 1 character', 'name', 'A', 'Check your name'],
    ['a name of 65 characters', 'name', 'a'.repeat(65), 'At most 64 characters'],
    ['a title of 1 character', 'title', 'P', 'Check your title'],
    ['a title of 65 characters', 'title', 'p'.repeat(65), 'At most 64 characters'],
    ['an @ in the name', 'name', 'Madina @madina', 'Check your name'],
    ['a control character in the title', 'title', 'Events\u0007coordinator', 'Check your title'],
    ['an email without a domain', 'email', 'madina.rashidova@', 'Check this email address'],
    ['an email of 255 characters', 'email', address(255), 'Check this email address'],
  ])('refuses %s', async (_label, key, value, message) => {
    const page = await open([stored(titled('Budget lead'))]);
    await page.type(page.byId(key), value);

    await submit(page);

    expect(errorOf(page, key)).toBe(message);
    expect(saves(page)).toEqual([]);
  });

  it('stands each missing answer at its field, with the focus on the first', async () => {
    const page = await open([stored({ name: '', email: '', place: null })]);

    await submit(page);

    expect(['name', 'email', 'country', 'team'].map((key) => errorOf(page, key))).toEqual(['Enter your full name', 'Enter your email', 'Choose a country', 'Choose a team']);
    expect(['country', 'team'].map((key) => [page.byId(key).getAttribute('aria-invalid'), page.byId(key).getAttribute('aria-describedby')])).toEqual([['true', 'country-e'], ['true', 'team-e']]);
    expect(page.doc.activeElement).toBe(page.byId('name'));

    await pick(page, 'team', 'IT');
    await submit(page);

    expect([errorOf(page, 'position'), page.byId('position').getAttribute('aria-describedby'), saves(page)]).toEqual(['Choose a position', 'position-e', []]);
  });

  it('puts the focus on the radio Tab reaches where a choice is the first thing missing', async () => {
    const page = await open([stored({ place: null })]);

    await submit(page);

    expect(page.doc.activeElement === radio(page, 'country', 'Global')).toBe(true);
    const unasked = [errorOf(page, 'country'), errorOf(page, 'team'), page.byId('position-f').hidden];

    await pick(page, 'country', 'Germany');
    await pick(page, 'team', 'IT');
    const asked = page.byId('position-f').hidden;
    await submit(page);

    expect([unasked, asked, errorOf(page, 'position'), page.doc.activeElement === radio(page, 'position', 'Executive')]).toEqual([['Choose a country', 'Choose a team', true], false, 'Choose a position', true]);
  });

  it('leaves an empty field passed over unmarked until the button is pressed', async () => {
    const page = await open([stored({ name: '' })]);
    await page.type(page.byId('name'), '');

    page.leave(page.byId('name'));
    expect(errorOf(page, 'name')).toBe('');

    await submit(page);
    expect(errorOf(page, 'name')).toBe('Enter your full name');
  });
});

describe('details page: screen', () => {
  it('puts the caret in the first empty field for a mouse', async () => {
    const page = await open([stored({ email: '', place: null })], [], { finePointer: true });

    expect(page.doc.activeElement).toBe(page.byId('email'));
  });

  it('focuses nothing on a touch screen, so no keyboard covers the page', async () => {
    const page = await open([stored({ email: '', place: null })], [], { finePointer: false });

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

describe('details form: in a page of a host', () => {
  it('leaves no listener and no timer once stopped, and works when mounted again', async () => {
    const page = await openPage('host', {
      replies: { '/api/details/get': [stored({}, true), stored(), stored({}, true)], '/api/details/save': [savedReply(false), savedReply(true), savedReply(false)] },
      viewport: { height: 700 },
      telegramHeight: 700,
    });
    const { detailsForm } = await import('../../site/chat/assets/details.js');
    const call = async (path: string, values: object = {}) => {
      const reply = await fetch(path, { method: 'POST', body: JSON.stringify({ initData: 'query_id=TEST', ...values }) });
      return { status: reply.status, body: await reply.json() };
    };
    /** One form in a page of its own, as the app mounts it. */
    const mountForm = () => {
      const box = page.doc.createElement('div');
      box.className = 'ui vp';
      const head = page.doc.createElement('header');
      box.append(head);
      page.doc.body.replaceChildren(box);
      const form = detailsForm(box, {
        api: { get: () => call('/api/details/get'), save: (values) => call('/api/details/save', values) },
        head,
        say: () => {},
        openChat: () => {},
        closeApp: () => {},
        webApp: (globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp,
      });
      return { form, box };
    };
    /** Listeners outside the form and on its page, and timers. */
    const left = (box: FakeElement) => [page.listening(), [...box.listeners.values()].flat().length, vi.getTimerCount()];
    const NOTHING = [0, 0, 0];

    // Stopped while "Saved" stands.
    const saved = mountForm();
    await flush();
    await submit(page);
    const during = left(saved.box);
    saved.form.stop();
    expect([during, left(saved.box)]).toEqual([[3, 1, 1], NOTHING]);

    // Stopped while the return to the chat is counting down.
    const answering = mountForm();
    await flush();
    await submit(page);
    const counting = vi.getTimerCount();
    answering.form.stop();
    expect([counting, left(answering.box)]).toEqual([1, NOTHING]);

    mountForm();
    await flush();
    const filled = values(page);
    await pick(page, 'country', 'UK');
    await submit(page);
    expect([filled, saves(page).at(-1), page.byId('savednote').textContent]).toEqual([PREFILLED, { initData: 'query_id=TEST', name: 'Madina Rashidova', email: 'madina.rashidova@example.org', country: 'UK', team: 'finance-coop', position: 'officer' }, 'Saved']);
  });
});

describe('details page: an invite', () => {
  const CODE = 'k7Qm2xRb9cTfA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p';
  const PLACE_IT = { country: 'DE', team: 'it', position: 'officer', title: null };
  type Met = { name?: string; email?: string; saved?: boolean };
  const met = ({ name = '', email = '', saved = false }: Met = {}): Reply => ({ status: 200, body: { state: 'invite', firstName: 'Bekzod', words: 'IT officer · Germany', place: PLACE_IT, name, email, saved } });
  const KNOWN = { name: 'Bekzod Rahimov', email: 'bekzod.rahimov@example.org', saved: true };
  const JOINED: Reply = { status: 200, body: { state: 'joined', text: 'You’re in. IT officer · Germany.', group: null } };
  /** As Telegram opens it: its own data behind the code. */
  const invited = (get: Reply[], save: Array<Reply | Promise<Reply>> = [JOINED], options: OpenOptions = {}): Promise<Page> => open(get, save, { hash: `#invite=${CODE}&tgWebAppData=TEST`, ...options });
  const card = (page: Page): string[] => ['card-name', 'card-line', 'card-email'].filter((id) => !page.byId(id).hidden).map((id) => page.byId(id).textContent);
  const fields = (page: Page): string[] => ['name', 'email', 'country', 'team', 'position', 'title'].filter((key) => !page.byId(`${key}-f`).hidden);
  const join = async (page: Page): Promise<void> => {
    await page.type(page.byId('name'), 'Bekzod Rahimov');
    await page.type(page.byId('email'), 'bekzod.rahimov@example.org');
    await submit(page);
  };
  const telegram = (): string[] => {
    const opened: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => opened.push(url) });
    return opened;
  };

  it('takes the code out of the address and out of what Telegram stored, and sends it with its calls alone', async () => {
    const storage = new Map([['__telegram__initParams', JSON.stringify({ invite: CODE, tgWebAppData: 'TEST', _path: `/app/details?invite=${CODE}` })]]);
    // The address can hold the code twice: as the link had it and as Telegram added it.
    const page = await invited([met()], [JOINED], { storage, hash: `#invite=${CODE}&tgWebAppData=TEST&invite=${CODE}` });

    await join(page);

    expect([(globalThis as unknown as { location: { hash: string } }).location.hash, [...storage], page.requests.map((request) => (request.body as { invite?: string }).invite)]).toEqual([
      '#tgWebAppData=TEST',
      [['__telegram__initParams', '{"tgWebAppData":"TEST"}']],
      [CODE, CODE],
    ]);
  });

  it('shows somebody new the card and two fields, and joins with the place as offered', async () => {
    const page = await invited([met()]);
    const opened = [card(page), fields(page), page.byId('submit').textContent];

    await join(page);

    expect([opened, saves(page), screen(page, 'done')]).toEqual([
      [['Bekzod', 'IT officer · Germany'], ['name', 'email'], 'Join'],
      [{ initData: 'query_id=TEST', invite: CODE, name: 'Bekzod Rahimov', email: 'bekzod.rahimov@example.org' }],
      ['You’re in', 'Open chat'],
    ]);
  });

  it('says who adds somebody the chat is not open to yet, and closes on the button', async () => {
    const page = await invited([met()], [{ status: 200, body: { state: 'joined', text: 'You’re in. IT officer · Germany.', group: null, adds: 'Lena adds you to the IT group' } }]);

    await join(page);
    const said = [screen(page, 'done'), page.byId('adds').hidden, page.byId('adds').textContent];
    await page.click(page.find('button', page.byId('done')));

    expect([said, page.closes()]).toEqual([[['You’re in', 'Close'], false, 'Lena adds you to the IT group'], 1]);
  });

  it('opens the three choices on Change, without "No team", and sends the place chosen there', async () => {
    const page = await invited([met()]);

    await page.click(page.byId('change'));
    const opened = [page.byId('change').hidden, fields(page), page.doc.activeElement.parentElement?.id, page.doc.activeElement.textContent];
    const teams = names(page, 'team');
    await pick(page, 'team', 'Finance');
    await join(page);

    expect([opened, teams, saves(page)]).toEqual([
      [true, ['name', 'email', 'country', 'team', 'position'], 'country', 'Germany'],
      ['Operations', 'InfoCom', 'Finance', 'IT', 'Strategy', 'Leadership'],
      [{ initData: 'query_id=TEST', invite: CODE, country: 'DE', team: 'finance-coop', position: 'officer', name: 'Bekzod Rahimov', email: 'bekzod.rahimov@example.org' }],
    ]);
  });

  it('writes the name of an invited person on the card as they type it, and the chosen place after Change', async () => {
    const page = await invited([met()]);
    await page.type(page.byId('name'), 'Bekzod Rahimov');
    const typed = card(page);

    await page.click(page.byId('change'));
    await pick(page, 'team', 'Finance');

    expect([typed, card(page)]).toEqual([
      ['Bekzod Rahimov', 'IT officer · Germany'],
      ['Bekzod Rahimov', 'Officer, Finance, Germany'],
    ]);
  });

  it('joins somebody with saved details by one press, and lets them correct first', async () => {
    const one = await invited([met(KNOWN)]);
    const shownFirst = [card(one), fields(one)];
    await submit(one);
    const once = saves(one);

    const other = await invited([met(KNOWN)]);
    await other.click(other.byId('change'));
    await other.type(other.byId('name'), 'Bekzod Karimov');
    await submit(other);

    expect([shownFirst, once, saves(other)]).toEqual([
      [['Bekzod Rahimov', 'IT officer · Germany', 'bekzod.rahimov@example.org'], []],
      [{ initData: 'query_id=TEST', invite: CODE, known: true }],
      [{ initData: 'query_id=TEST', invite: CODE, country: 'DE', team: 'it', position: 'officer', name: 'Bekzod Karimov', email: 'bekzod.rahimov@example.org' }],
    ]);
  });

  it.each([
    ['waiting', { state: 'waiting', by: [LENA], text: 'Lena confirms', chat: true }, 'sent', ['Lena confirms', 'Open chat']],
    ['waiting with the chat not open yet', { state: 'waiting', by: [LENA], text: 'Lena confirms', chat: false }, 'sent', ['Lena confirms', 'Close']],
    ['held', HELD, 'sent', ['Already your position', 'Open chat']],
    ['held with the chat not open yet', { ...HELD, chat: false }, 'sent', ['Already your position', 'Close']],
    ['joined with the chat not open yet', { state: 'joined', text: 'You’re in. IT officer · Germany.', group: null, adds: null, chat: false }, 'done', ['You’re in', 'Close']],
    ['too many tries', { state: 'often', text: 'Too many tries. Try again in ten minutes.' }, 'sent', ['Too many tries. Try again in ten minutes.', 'Close']],
    ['a link that ended, with nobody to write to', { state: 'gone', text: 'This invite link no longer works.', inviter: null }, 'sent', ['This invite link no longer works.', 'Close']],
  ])('says %s in place of the form', async (_way, body, id, expected) => {
    const page = await invited([{ status: 200, body }]);

    expect([shown(page), screen(page, id)]).toEqual([[id], expected]);
  });

  it.each([
    ['into the group after joining', { state: 'joined', text: 'You’re in.', group: { text: 'Join the IT group', url: 'https://t.me/+abc' } }, 'done', ['You’re in', 'Join the IT group'], 'https://t.me/+abc'],
    ['to the inviter from a link that ended', { state: 'gone', text: 'This invite link no longer works.', inviter: { name: 'Lena', username: 'lena_w' } }, 'sent', ['This invite link no longer works.', 'Write to Lena'], 'https://t.me/lena_w'],
  ])('leads %s', async (_way, body, id, expected, url) => {
    const page = await invited([met()], [{ status: 200, body }]);
    const opened = telegram();
    await join(page);
    const said = screen(page, id);

    await page.click(page.find('button', page.byId(id)));

    expect([said, opened]).toEqual([expected, [url]]);
  });

  it('keeps what was typed after a save that fails, and sends once while it is on its way', async () => {
    let answer = (_reply: Reply): void => {};
    const page = await invited([met()], [new Promise<Reply>((resolve) => (answer = resolve))]);
    await join(page);
    fire(page.byId('form'), 'submit');
    answer(BROKEN);
    await flush();

    expect([saves(page).length, shown(page), page.byId('name').value, page.byId('email').value, page.byId('msg').textContent]).toEqual([1, ['form'], 'Bekzod Rahimov', 'bekzod.rahimov@example.org', 'Not saved. Try again']);
  });
});
