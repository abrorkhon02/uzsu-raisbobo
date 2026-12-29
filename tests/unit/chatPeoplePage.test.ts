import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
import { backName, chat, EXEC, isOpen, ok } from '../helpers/tasksPage';

// The People page: the real page opens it from its row of Settings, over a server that answers as its calls do.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const place = (country: string, team: string | null, rank: string, title: string) => ({ country, team, rank, title, since: null });
const person = (key: string, name: string, places: object[], face: object | null = null) => ({ key, name, places, face, mayRemove: false });

const TIMUR = person('tr', 'Timur Rakhimov', [place('DE', null, 'leadership', 'President')]);
const LENA = person('lw', 'Lena Weber', [{ ...place('DE', 'finance-coop', 'executive', 'Finance executive'), since: '2025-09-10' }]);
const MALIKA = person('mk', 'Malika Karimova', [place('DE', 'finance-coop', 'officer', 'Finance officer')]);
const RUSTAM = person('ra', 'Rustam Aliev', [place('DE', 'it', 'officer', 'IT officer'), place('Global', 'it', 'member', 'IT member')]);
const directory = (people: object[] = [TIMUR, LENA, MALIKA, RUSTAM]) => ({
  me: 'mk',
  people,
  teams: [
    { country: 'DE', team: 'finance-coop' },
    { country: 'DE', team: 'it' },
    { country: 'Global', team: 'it' },
  ],
  vacancies: [
    { country: 'DE', team: 'it', rank: 'executive' },
    { country: 'UK', team: null, rank: 'leadership' },
  ],
  may: { invite: [] },
});

type Serve = NonNullable<OpenOptions['serve']>;

const toSettings = async (page: Page): Promise<void> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
};
const peopleRow = (page: Page): FakeElement | null => page.find('.stpage').querySelector('[data-id="people"]');

const app = async (serve: Serve = {}, people: () => Reply = () => ok(directory())): Promise<Page> => {
  const page = await chat({ '/api/chat/settings': () => ok({ ...EXEC, people: true }), '/api/chat/people': people, ...serve });
  await toSettings(page);
  await page.click(peopleRow(page)!);
  return page;
};

const list = (page: Page) => page.find('.ppage');
const personPage = (page: Page) => page.find('.ppperson');
const openOne = (page: Page, key: string) => page.click(page.find(`[data-action="pp-open"][data-id="${key}"]`, list(page)));
const chip = (page: Page, id: string) => page.click(page.find(`.tkopt[data-id="${id}"]`, list(page)));
const reopen = async (page: Page): Promise<void> => {
  await page.click(page.find('.mback', list(page)));
  await page.click(peopleRow(page)!);
};

/** The headings and rows of the list, top to bottom. */
const shown = (page: Page): string[] =>
  list(page)
    .querySelectorAll('.tkhead, .tkrow, .ppnobody')
    .map((node) => {
      if (node.classList.contains('tkhead')) return `# ${node.textContent}`;
      if (node.classList.contains('ppnobody')) return node.textContent;
      return [node.querySelector('.tkname')!.textContent, node.querySelector('.tkline')?.textContent, node.querySelector('.ppyou')?.textContent].filter((part) => part !== undefined).join(' / ');
    });
const names = (page: Page): string[] => list(page).querySelectorAll('.tkname').map((node) => node.textContent);

describe('the People page', () => {
  it('has its row in Settings only when the settings answer says so', async () => {
    const rows: boolean[] = [];
    for (const answer of [EXEC, { ...EXEC, people: true }]) {
      const page = await chat({ '/api/chat/settings': () => ok(answer) });
      await toSettings(page);
      rows.push(peopleRow(page) !== null);
    }

    expect(rows).toEqual([false, true]);
  });

  it('lists the reader’s branch by leadership and team with its empty places, and UzSU by branch', async () => {
    const page = await app();
    const own = shown(page);

    await chip(page, 'UK');
    const empty = shown(page);
    await chip(page, 'all');

    expect({ own, empty, all: shown(page) }).toEqual({
      own: ['# Leadership1', 'Timur Rakhimov / President', '# Finance2', 'Lena Weber / Executive', 'Malika Karimova / Officer / You', '# IT1', 'Vacant / Executive', 'Rustam Aliev / Officer'],
      empty: ['# Leadership', 'Vacant'],
      all: ['# Global1', 'Rustam Aliev / IT member', '# Germany4', 'Timur Rakhimov / President', 'Lena Weber / Finance executive', 'Malika Karimova / Finance officer / You', 'Rustam Aliev / IT officer', '# UK', 'Nobody yet'],
    });
  });

  it('finds a name whatever its case, accents or kind of apostrophe, in every branch', async () => {
    const officer = [place('UK', 'it', 'officer', 'IT officer')];
    const page = await app({}, () => ok(directory([TIMUR, person('a', 'Gulnora O’Tkirova', officer), person('b', 'Zoë Müller', officer), person('c', 'Sardor Toʻxtayev', officer)])));
    const field = page.find('input', list(page));

    const found: string[][] = [];
    for (const words of ["o'tkir", 'ZOE mul', 'to’xta', 'timur', 'nobody']) {
      await page.type(field, words);
      found.push(names(page));
    }

    expect(found).toEqual([['Gulnora O’Tkirova'], ['Zoë Müller'], ['Sardor Toʻxtayev'], ['Timur Rakhimov'], []]);
  });

  it('puts markup in a name or a title on the page as text', async () => {
    const name = '<img src=x onerror=alert(1)>';
    const title = '<b>Boss</b>';
    const page = await app({}, () => ok(directory([person('x', name, [place('DE', null, 'leadership', title)])])));
    const row = page.find('[data-id="x"]', list(page));
    const inList = [page.find('.tkname', row).textContent, page.find('.tkline', row).textContent, row.querySelectorAll('img, b').length];

    await openOne(page, 'x');
    const profile = page.find('.ppprofile');

    expect([inList, page.find('h1', profile).textContent, page.find('p', profile).textContent, profile.querySelectorAll('img, b').length]).toEqual([[name, title, 0], name, title, 0]);
  });

  it('offers Message only for another person who has a username, and opens that chat', async () => {
    const usernames: Record<string, string | null> = { lw: 'lena_w', tr: null, mk: 'malika_k' };
    const page = await app({ '/api/chat/people_person': (body) => ok({ username: usernames[body.person as string] }) });
    const opened: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => opened.push(url) });

    const offered: string[] = [];
    for (const key of ['tr', 'mk', 'lw']) {
      await openOne(page, key);
      offered.push(page.find('.ppfoot').textContent);
      if (key !== 'lw') await page.click(page.find('.mback', personPage(page)));
    }
    await page.click(page.find('[data-action="pp-message"]'));

    expect([offered, opened]).toEqual([['', 'Change picture', 'Message'], ['https://t.me/lena_w']]);
  });

  it('shows initials where a face or a photo fails to draw', async () => {
    const page = await app(
      {
        '/api/chat/people_faces': () => ok({ faces: [{ person: 'lw', type: 'image/jpeg', data: 'AAAA' }] }),
        '/api/chat/people_person': () => ok({ username: null }),
      },
      () => ok(directory([{ ...LENA, face: { photo: 1 } }, { ...MALIKA, face: { avatar: 'tulip' } }])),
    );
    const server = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => (url === '/api/chat/people_photo' ? Promise.resolve({ status: 200, blob: () => Promise.resolve(new Blob(['x'])) }) : server(url, init)));
    const circle = (within: FakeElement) => (within.querySelector('img') === null ? within.textContent : 'picture');
    const fail = (within: FakeElement) => fire(page.find('img', within), 'error');
    const rowFace = (key: string) => page.find('.ppface', page.find(`[data-action="pp-open"][data-id="${key}"]`));

    fail(rowFace('lw'));
    fail(rowFace('mk'));
    await openOne(page, 'lw');
    await flush();
    fail(page.find('.ppbig'));

    expect([circle(rowFace('lw')), circle(rowFace('mk')), circle(page.find('.ppbig'))]).toEqual(['LW', 'MK', 'LW']);
  });

  it('shows only the failure on a first read that fails, and keeps the last list when a later one does', async () => {
    let up = false;
    const page = await app({}, () => (up ? ok(directory([TIMUR])) : { status: 500, body: null }));
    const state = () => ({
      said: list(page).querySelectorAll('[role="alert"]').map((node) => node.textContent),
      retry: list(page).querySelector('[data-action="pp-retry"]')?.getAttribute('aria-label'),
      names: names(page),
      controls: [!page.find('.tkchips', list(page)).hidden, !page.find('.search', list(page)).hidden],
    });
    const first = state();

    up = true;
    await page.click(page.find('[data-action="pp-retry"]', list(page)));
    up = false;
    await reopen(page);

    expect([first, state()]).toEqual([
      { said: ['Couldn’t load'], retry: 'Try again', names: [], controls: [false, false] },
      { said: ['Couldn’t load'], retry: 'Try again', names: ['Timur Rakhimov'], controls: [true, true] },
    ]);
  });

  it('uses only the answer to the newest question for a username', async () => {
    const answers: Array<(username: string) => void> = [];
    const page = await app({ '/api/chat/people_person': () => new Promise<Reply>((resolve) => answers.push((username) => resolve(ok({ username })))) });
    const opened: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => opened.push(url) });
    await openOne(page, 'lw');
    await page.back();
    await openOne(page, 'lw');

    answers[1]!('lena_w');
    await flush();
    answers[0]!('somebody_else');
    await flush();
    await page.click(page.find('[data-action="pp-message"]'));

    expect(opened).toEqual(['https://t.me/lena_w']);
  });

  it('takes every name off the page, and keeps none for the next opening, once the server refuses the reader', async () => {
    let reads = 0;
    // The first read answers, the second refuses, and the third never comes.
    const page = await app({ '/api/chat/people_person': () => ({ status: 403, body: null }) }, () => {
      reads += 1;
      return reads === 1 ? ok(directory()) : reads === 2 ? { status: 403, body: null } : (new Promise<Reply>(() => {}) as unknown as Reply);
    });

    await openOne(page, 'lw');
    const refused = [isOpen(page, '.ppperson'), personPage(page).textContent.includes('Lena'), names(page), list(page).textContent.includes('Not available')];
    await reopen(page);

    expect([refused, names(page)]).toEqual([[false, false, [], true], []]);
  });

  it('keeps nothing about people on the device', async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
    const page = await app({ '/api/chat/people_person': () => ok({ username: 'lena_w' }) });

    await openOne(page, 'lw');
    await page.back();
    await page.type(page.find('input', list(page)), 'Lena');
    await page.back();

    expect([...kept, ...page.storage].filter((entry) => /lena|timur|malika|rustam/i.test(entry.join(' ')))).toEqual([]);
  });

  it('goes back from a person to the list and from the list to Settings', async () => {
    const page = await app({ '/api/chat/people_person': () => ok({ username: null }) });
    await openOne(page, 'lw');
    const named = [backName(page, '.ppperson'), backName(page, '.ppage')];
    const where = () => [isOpen(page, '.ppperson'), isOpen(page, '.ppage'), isOpen(page, '.stpage')];

    const steps = [where()];
    await page.back();
    steps.push(where());
    const focused = page.doc.activeElement.getAttribute('data-id');
    await page.back();
    steps.push(where());

    expect([named, steps, focused]).toEqual([
      ['People', 'Settings'],
      [
        [true, false, false],
        [false, true, false],
        [false, false, true],
      ],
      'lw',
    ]);
  });
});

describe('somebody who leaves, from their page', () => {
  const CARD = '22222222-3333-4444-8555-666666666666';
  const view = (over: Record<string, unknown> = {}) => ({
    name: 'Lena Weber',
    place: 'Finance executive · Germany',
    pill: 'Left UzSU',
    alarm: true,
    facts: [{ label: 'Ends', items: ['Position'], as: 'ends' }],
    note: null,
    buttons: [{ press: 'remove', label: 'Remove Lena' }, { press: 'cancel', label: 'Cancel' }],
    going: false,
    does: 'remove',
    ...over,
  });
  const DONE = { id: CARD, messageId: 9, state: 'done', view: view({ facts: [], buttons: [{ press: 'back', label: 'Take back' }] }) };
  const sent = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);
  const sheet = (page: Page): FakeElement | null => page.doc.body.querySelector('.leavesheet');
  const line = (page: Page): FakeElement | null => personPage(page).querySelector('.ppleft');
  const press = (page: Page, action: string) => page.click(page.find(`[data-action="${action}"]`, sheet(page)!));
  const leaveOf = (...countries: [string, string][]) => ok({ username: null, leave: countries.map(([country, label]) => ({ country, label })) });

  it('has the red line only where the server offers it, and sends nothing until the red button', async () => {
    let gone = false;
    // The way back stops once.
    let stopped = false;
    const page = await app(
      {
        '/api/chat/people_person': (body) => (body.person === 'lw' ? leaveOf(['DE', 'Left UzSU']) : ok({ username: null })),
        '/api/chat/leaving_card': () => ok({ state: 'ok', leaving: view() }),
        '/api/chat/leaving_press': () => {
          gone = true;
          return ok({ state: 'ok', card: DONE });
        },
        '/api/chat/leaving_act': () => {
          gone = false;
          stopped = !stopped;
          return ok({ state: 'done' });
        },
        '/api/chat/leaving_view': () => ok({ state: 'ok', card: { ...DONE, view: view({ pill: stopped ? 'Stopped' : 'Back', facts: [], buttons: stopped ? [{ press: 'again_back', label: 'Try again' }] : [] }) } }),
      },
      () => ok(directory(gone ? [TIMUR, MALIKA] : [TIMUR, LENA, MALIKA])),
    );
    await openOne(page, 'tr');
    const without = line(page);
    await page.back();
    await openOne(page, 'lw');
    const offered = line(page)!.textContent;
    await page.click(line(page)!);
    const before = [sent(page, '/api/chat/leaving_press').length, sheet(page)!.querySelectorAll('.pbtns button').map((button) => button.textContent)];
    await press(page, 'leave-remove');

    expect([without, offered, before]).toEqual([null, 'Left UzSU', [0, ['Remove Lena', 'Cancel']]]);
    expect(sent(page, '/api/chat/leaving_press')).toEqual([{ initData: 'query_id=TEST', person: 'lw', country: 'DE', does: 'remove' }]);
    expect([names(page), sheet(page)!.querySelectorAll('.pbtns button').map((button) => button.textContent)]).toEqual([['Timur Rakhimov', 'Malika Karimova', 'Vacant'], ['Take back']]);
    await press(page, 'leave-back');
    await press(page, 'leave-again_back');
    expect(sent(page, '/api/chat/leaving_act')).toEqual(['back', 'again_back'].map((choice) => ({ initData: 'query_id=TEST', id: CARD, choice })));
    expect([names(page), sheet(page)!.querySelector('.lpill')!.textContent]).toEqual([['Timur Rakhimov', 'Lena Weber', 'Malika Karimova', 'Vacant'], 'Back']);
    // Their page was closed with them, so closing the sheet lands on their row, back in the list.
    await page.back();
    expect([page.doc.activeElement?.dataset.action, page.doc.activeElement?.dataset.id]).toEqual(['pp-open', 'lw']);
  });

  it('asks which branch where two are in reach, and Back closes the sheet onto the line', async () => {
    const page = await app({
      '/api/chat/people_person': () => leaveOf(['DE', 'Left Germany'], ['Global', 'Left Global']),
      '/api/chat/leaving_card': () => ok({ state: 'ok', leaving: view({ pill: 'Left Global' }) }),
    });
    await openOne(page, 'lw');
    const offered = line(page)!.textContent;
    await page.click(line(page)!);
    const asked = [sheet(page)!.querySelectorAll('[data-action="lv-place"]').map((button) => button.textContent), sent(page, '/api/chat/leaving_card').length];
    await page.click(page.find('[data-action="lv-place"][data-id="Global"]', sheet(page)!));
    const drawn = sheet(page)!.querySelector('.lpill')!.textContent;
    // The sheet frame gives this class to a sheet on its way out.
    const open = sheet(page)!.classList.contains('leaving');
    await page.back();

    expect([offered, asked, drawn]).toEqual(['Left a branch', [['Left Germany', 'Left Global'], 0], 'Left Global']);
    expect(sent(page, '/api/chat/leaving_card')).toEqual([{ initData: 'query_id=TEST', person: 'lw', country: 'Global' }]);
    expect([open, sheet(page)!.classList.contains('leaving'), isOpen(page, '.ppperson'), page.doc.activeElement === line(page)]).toEqual([false, true, true, true]);
  });
});
