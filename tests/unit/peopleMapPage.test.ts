import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement, type FakeEvent } from '../helpers/fakeDom';
import type { OpenOptions, Page } from '../helpers/miniApp';
import { backName, chat, EXEC, isOpen, ok } from '../helpers/tasksPage';

// The map of the People page: the real page, switched to it from the list, over a server that answers as its calls do.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const place = (country: string, team: string | null, rank: string, title: string) => ({ country, team, rank, title, since: null });
const person = (key: string, name: string, places: object[]) => ({ key, name, places, face: null, mayRemove: false });

const TIMUR = person('tr', 'Timur Rakhimov', [place('DE', null, 'leadership', 'President')]);
const LENA = person('lw', 'Lena Weber', [place('DE', 'finance-coop', 'executive', 'Finance executive')]);
const MALIKA = person('mk', 'Malika Karimova', [place('DE', 'finance-coop', 'officer', 'Finance officer')]);
const SARA = person('sn', 'Sara Nazarova', [place('DE', 'finance-coop', 'member', 'Finance member')]);
const RUSTAM = person('ra', 'Rustam Aliev', [place('DE', 'it', 'officer', 'IT officer'), place('Global', 'it', 'member', 'IT member')]);
const directory = (people: object[] = [TIMUR, LENA, MALIKA, SARA, RUSTAM]) => ({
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

const app = async (data: object = directory(), options: OpenOptions = {}): Promise<Page> => {
  const page = await chat(
    { '/api/chat/settings': () => ok({ ...EXEC, people: true }), '/api/chat/people': () => ok(data), '/api/chat/people_person': () => ok({ username: 'lena_w' }) },
    true,
    options,
  );
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
  await page.click(page.find('.stpage').querySelector('[data-id="people"]')!);
  return page;
};

const list = (page: Page) => page.find('.ppage');
const layer = (page: Page) => page.find('.pmlayer');
const to = (page: Page, view: 'list' | 'map') => page.click(page.find(`.ppseg [data-id="${view}"]`, list(page)));
const onMap = async (data?: object, options?: OpenOptions): Promise<Page> => {
  const page = await app(data, options);
  await to(page, 'map');
  return page;
};
const teamButton = (page: Page, id: string) => page.find(`.pmteambtn[data-id="${id}"]`, layer(page));
const openTeams = async (page: Page, ...ids: string[]) => {
  for (const id of ids) await page.click(teamButton(page, id));
};
const chip = (page: Page, id: string) => page.click(page.find(`.tkopt[data-id="${id}"]`, list(page)));
/** The full names of the people who are buttons on the map, in the order of the page. */
const mapNames = (page: Page): string[] => layer(page).querySelectorAll('[data-action="pp-open"]').map((node) => node.getAttribute('aria-label')!);
const listNames = (page: Page): string[] => list(page).querySelectorAll('[data-action="pp-open"] .tkname').map((node) => node.textContent);
const pointer = (target: FakeElement, type: string, pointerId: number, clientX: number, clientY: number) => fire(target, type, { pointerId, clientX, clientY } as Partial<FakeEvent>);
const drag = (target: FakeElement, from: [number, number], by: [number, number]) => {
  pointer(target, 'pointerdown', 1, ...from);
  pointer(target, 'pointermove', 1, from[0] + by[0], from[1] + by[1]);
  pointer(target, 'pointerup', 1, from[0] + by[0], from[1] + by[1]);
};
const stands = (page: Page) => layer(page).style.transform;

describe('the map of the People page', () => {
  it('opens as the list each time, and draws the map from the switch', async () => {
    const page = await app();
    const shownAs = () => [list(page).querySelectorAll('.tkrow').length > 0, list(page).querySelector('.pmlayer') !== null];
    const first = shownAs();

    await to(page, 'map');
    const switched = shownAs();
    await page.back();
    await page.back();
    await page.click(page.find('.stpage').querySelector('[data-id="people"]')!);

    expect([first, switched, shownAs()]).toEqual([
      [true, false],
      [false, true],
      [true, false],
    ]);
  });

  it('shows on a branch’s map the people its list shows', async () => {
    const page = await app();
    const inList = listNames(page);

    await to(page, 'map');
    await openTeams(page, 'DE_finance-coop', 'DE_it');

    const expected = ['Lena Weber', 'Malika Karimova', 'Rustam Aliev', 'Sara Nazarova', 'Timur Rakhimov'];
    expect([inList.sort(), mapNames(page).sort()]).toEqual([expected, expected]);
  });

  it('draws an empty place only where the server names a vacancy', async () => {
    // Global's IT has no executive either, and the answer names no vacancy for it.
    const page = await onMap();
    const places = () => ({
      vacant: layer(page)
        .querySelectorAll('.pmteam, .pmleads li')
        .filter((node) => node.textContent.includes('Vacant'))
        .map((node) => node.textContent),
      empty: layer(page).querySelectorAll('.ppempty').length,
    });

    const germany = places();
    await chip(page, 'UK');
    const uk = places();
    await chip(page, 'Global');

    expect([germany, uk, places()]).toEqual([
      { vacant: ['ITVacant1'], empty: 1 },
      { vacant: ['Vacant'], empty: 1 },
      // One place for the leadership nobody holds and one for the team's head, neither said to be vacant.
      { vacant: [], empty: 2 },
    ]);
  });

  it('opens a team in place and folds it again, leaving the other folded', async () => {
    const page = await onMap();
    const state = () => [teamButton(page, 'DE_finance-coop').getAttribute('aria-expanded'), teamButton(page, 'DE_it').getAttribute('aria-expanded'), mapNames(page)];

    const folded = state();
    drag(page.find('.pmview'), [100, 300], [0, -40]);
    fire(page.find('.pmview'), 'click');
    await openTeams(page, 'DE_finance-coop');
    const opened = state();
    const kept = stands(page);
    await openTeams(page, 'DE_finance-coop');

    expect([folded, opened, kept, state()]).toEqual([
      ['false', 'false', ['Timur Rakhimov', 'Lena Weber']],
      ['true', 'false', ['Timur Rakhimov', 'Lena Weber', 'Malika Karimova', 'Sara Nazarova']],
      // The map stays where the finger left it.
      'translate(0px, -40px) scale(1)',
      ['false', 'false', ['Timur Rakhimov', 'Lena Weber']],
    ]);
  });

  it('draws no member of a folded team, with 200 people', async () => {
    const teams = ['operations', 'infocom', 'finance-coop', 'it', 'strategy'];
    const many = teams.flatMap((team) => Array.from({ length: 40 }, (_, at) => person(`${team}-${at}`, `Person ${team} ${at}`, [place('DE', team, at === 0 ? 'executive' : 'member', 'Title')])));
    const page = await onMap({ me: 'it-3', people: many, teams: teams.map((team) => ({ country: 'DE', team })), vacancies: [], may: { invite: [] } });
    const drawn = () => [layer(page).querySelectorAll('.pmmem').length, mapNames(page).length];
    const folded = drawn();

    await openTeams(page, 'DE_it');

    expect([folded, drawn()]).toEqual([
      [0, 5],
      [39, 44],
    ]);
  });

  it('has every person and team as a button in the order of the list', async () => {
    const page = await onMap();

    await openTeams(page, 'DE_finance-coop', 'DE_it');

    const buttons = layer(page)
      .querySelectorAll('button')
      .map((node) => node.getAttribute('aria-label')!.split(',')[0]);
    expect(buttons).toEqual(['Timur Rakhimov', 'Finance', 'Lena Weber', 'Malika Karimova', 'Sara Nazarova', 'IT', 'Rustam Aliev']);
  });

  it('puts markup in a name on the map as text', async () => {
    const lead = '<img/src=x/onerror=alert(1)>';
    const member = '<b>Boss</b>';
    const page = await onMap(directory([person('x', lead, [place('DE', null, 'leadership', 'President')]), LENA, person('y', member, [place('DE', 'finance-coop', 'member', 'Finance member')])]));

    // The reader is not on this list, so the page opens on the whole of UzSU.
    await chip(page, 'DE');
    await openTeams(page, 'DE_finance-coop');

    expect([layer(page).querySelectorAll('.pmlabel').map((node) => node.textContent), mapNames(page), layer(page).querySelectorAll('img').length]).toEqual([
      [lead, 'Lena', member, 'Vacant'],
      [lead, 'Lena Weber', member],
      0,
    ]);
  });

  it('opens the same page for a person as the list does, and comes back to the same place on the map', async () => {
    const page = await onMap();
    await openTeams(page, 'DE_finance-coop');
    drag(page.find('.pmview'), [100, 300], [0, -120]);
    fire(page.find('.pmview'), 'click');

    await page.click(page.find('.pmhead[data-id="lw"]', layer(page)));
    const person = page.find('.ppperson');
    const seen = [isOpen(page, '.ppperson'), page.find('h1', person).textContent, page.find('.ppfoot', person).textContent, backName(page, '.ppperson')];
    await page.back();

    expect([seen, isOpen(page, '.ppperson'), stands(page), teamButton(page, 'DE_finance-coop').getAttribute('aria-expanded'), page.doc.activeElement.getAttribute('aria-label')]).toEqual([
      [true, 'Lena Weber', 'Message', 'People'],
      false,
      'translate(0px, -120px) scale(1)',
      'true',
      'Lena Weber',
    ]);
  });

  it('leads Back from a branch of the map to the whole of UzSU, and from there out', async () => {
    const page = await onMap();
    const where = () => [backName(page, '.ppage'), list(page).querySelector('.pmbranch') !== null, list(page).querySelector('.pmall') !== null];

    const branch = where();
    await page.click(page.find('.mback', list(page)));
    const all = where();
    await page.click(page.find('.pmcard[data-id="Global"]'));
    const global = where();
    await page.back();
    const again = where();
    await page.back();

    expect([branch, all, global, again, isOpen(page, '.ppage')]).toEqual([['UzSU', true, false], ['Settings', false, true], ['UzSU', true, false], ['Settings', false, true], false]);
  });

  it('moves only the one layer of the map by a drag, two fingers, the wheel, the buttons and the keys', async () => {
    const page = await onMap();
    const view = page.find('.pmview');
    const key = (name: string, times = 1) => {
      for (let at = 0; at < times; at += 1) fire(page.doc.body, 'keydown', { key: name });
      return stands(page);
    };
    const all = (node: FakeElement): FakeElement[] => [node, ...node.children.flatMap(all)];
    const moved = () =>
      all(list(page))
        .filter((node) => node.style.transform !== '')
        .map((node) => node.className);

    // A drag that starts on a person moves the map and opens nobody.
    const lena = page.find('.pmhead[data-id="lw"]', layer(page));
    drag(lena, [100, 300], [30, -50]);
    await page.click(lena);
    const dragged = [stands(page), isOpen(page, '.ppperson'), moved()];

    key('0');
    pointer(view, 'pointerdown', 1, 100, 100);
    pointer(view, 'pointerdown', 2, 200, 100);
    pointer(view, 'pointermove', 1, 50, 100);
    pointer(view, 'pointermove', 2, 250, 100);
    pointer(view, 'pointerup', 1, 50, 100);
    pointer(view, 'pointerup', 2, 250, 100);
    const pinched = stands(page);

    key('0');
    fire(view, 'wheel', { clientX: 100, clientY: 100, deltaY: -100, ctrlKey: true } as Partial<FakeEvent>);
    const zoomedByWheel = stands(page);
    key('0');
    fire(view, 'wheel', { deltaX: 10, deltaY: 40 } as Partial<FakeEvent>);
    const panned = stands(page);

    const keys = [key('0'), key('+'), key('+', 5), key('-', 10), key('0')];
    await page.click(page.find('.pmzoom [data-id="in"]'));
    const button = stands(page);

    expect({ dragged, pinched, zoomedByWheel, panned, keys, button, moved: moved() }).toEqual({
      dragged: ['translate(30px, -50px) scale(1)', false, ['pmlayer']],
      pinched: 'translate(-150px, -100px) scale(2)',
      zoomedByWheel: 'translate(-100px, -100px) scale(2)',
      panned: 'translate(-10px, -40px) scale(1)',
      keys: ['translate(0px, 0px) scale(1)', 'translate(0px, 0px) scale(1.25)', 'translate(0px, 0px) scale(2)', 'translate(0px, 0px) scale(0.5)', 'translate(0px, 0px) scale(1)'],
      button: 'translate(0px, 0px) scale(1.25)',
      moved: ['pmlayer'],
    });
  });

  it('keeps Telegram’s pull down to itself only while the map is shown', async () => {
    const page = await app();
    const told: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { disableVerticalSwipes: () => told.push('held'), enableVerticalSwipes: () => told.push('free') });
    const said = () => told.splice(0);

    const steps = [said()];
    await to(page, 'map');
    steps.push(said());
    await to(page, 'list');
    steps.push(said());
    await to(page, 'map');
    said();
    await page.back();
    await page.back();
    steps.push(said());

    expect(steps).toEqual([[], ['held'], ['free'], ['free']]);
  });

  it('zooms without a slide where motion is reduced', async () => {
    const slides: boolean[] = [];
    for (const reduced of [false, true]) {
      const page = await onMap(directory(), { reduced });
      await page.click(page.find('.pmzoom [data-id="in"]'));
      slides.push(layer(page).classList.contains('ease'));
    }

    expect(slides).toEqual([true, false]);
  });

  it('stands every picture of a team’s column on the line’s axis and starts every name at one edge', async () => {
    const page = await app();
    Object.assign(list(page), { clientWidth: 1200 });
    await to(page, 'map');
    const px = (value: string | undefined) => Number.parseFloat(value ?? '');
    const lines = layer(page)
      .querySelectorAll('.pmline')
      .filter((line) => px(line.style.top) === 152);

    const columns = layer(page)
      .querySelector('[aria-label="Teams"]')!
      .children.map((column, at) => {
        const pictures: number[] = [];
        const names: number[] = [];
        for (const button of column.querySelectorAll('button')) {
          for (const node of button.children) {
            const from = px(button.style.left) + px(node.style.left);
            if (node.classList.contains('ppface')) pictures.push(from + px((node.style as { width?: string }).width) / 2);
            else names.push(from);
          }
        }
        return { line: px(lines[at]!.style.left) + 0.75, pictures, names };
      });

    // Finance has a head and two under them; IT has a vacant head and one.
    expect(columns).toEqual([
      { line: 26, pictures: [26, 26, 26], names: [54, 54, 54, 54] },
      { line: 174, pictures: [174, 174], names: [202, 202, 202] },
    ]);
  });

  it('on a wide page shows every name of the branch and gives the map the whole width until a person stands beside it', async () => {
    const page = await app();
    Object.assign(list(page), { clientWidth: 1200 });
    // The style sheet takes the person's room off the map only while the list says somebody stands beside it.
    const view = () => page.find('.pmview');
    await to(page, 'map');
    let left = 340;
    const room = () => (list(page).classList.contains('ppbeside') ? left : 600);
    Object.defineProperty(view(), 'clientWidth', { get: room });
    await to(page, 'list');
    await to(page, 'map');
    const names = mapNames(page);
    const row = (id: string) => page.find(`.pmrow[data-id="${id}"]`, layer(page));
    const alone = stands(page);

    await page.click(row('sn'));
    const beside = [isOpen(page, '.ppperson'), page.find('.ppperson').classList.contains('ppaside'), list(page).inert, page.find('h1', page.find('.ppperson')).textContent, row('sn').classList.contains('pmpicked'), stands(page)];
    await page.back();
    const closed = [isOpen(page, '.ppperson'), isOpen(page, '.ppage'), page.doc.activeElement.getAttribute('data-id'), stands(page)];

    // Room for less than the whole tree at a readable size: the names of 13 px stay at 11, and the map is panned.
    left = 220;
    await page.click(row('sn'));
    const drawnAt = Number(stands(page).match(/scale\(([\d.]+)\)/)![1]);
    const namePx = Math.round(13 * drawnAt * 1000) / 1000;
    await page.back();
    left = 340;

    // Zoomed in, the last column stands where the person's room comes. The tree of this branch is 292 wide.
    for (let at = 0; at < 4; at += 1) await page.click(page.find('.pmzoom [data-id="in"]'));
    const zoomed = stands(page);
    const drawn = () => stands(page).match(/-?[\d.]+/g)!.map(Number) as [number, number, number];
    const across = (from: number, width: number) => ({ left: from, right: from + width, top: 100, bottom: 164, width, height: 64 });
    view().getBoundingClientRect = () => ({ ...across(0, room()), top: 0, bottom: 700 });
    layer(page).getBoundingClientRect = () => across(drawn()[0], 292 * drawn()[2]);
    const last = row('ra');
    last.getBoundingClientRect = () => across(drawn()[0] + 148 * drawn()[2], 144 * drawn()[2]);
    await page.click(last);

    expect({ names, alone, beside, closed, namePx, zoomed, kept: stands(page) }).toEqual({
      // The head of a team is one button under the team's name.
      names: ['Timur Rakhimov', 'Finance, Lena Weber', 'Malika Karimova', 'Sara Nazarova', 'Rustam Aliev'],
      // In the middle of the whole width, then of what the person leaves.
      alone: 'translate(154px, 0px) scale(1)',
      beside: [true, true, false, 'Sara Nazarova', true, 'translate(24px, 0px) scale(1)'],
      closed: [false, true, 'sn', 'translate(154px, 0px) scale(1)'],
      namePx: 11,
      zoomed: 'translate(8px, 0px) scale(2)',
      // Moved until the one picked ends 8 before the edge of the 340 left.
      kept: 'translate(-252px, 0px) scale(2)',
    });
  });
});
