import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, windowOf, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
import { slides } from '../helpers/slides';
import { chat, EXEC, isOpen, ok, toPeople } from '../helpers/tasksPage';

// The People page: the real page opens it from its row in the menu, over a server that answers as its calls do.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const place = (country: string, team: string | null, level: string, title: string, more: object = {}) => {
  const rank = { chairperson: 'leadership', 'branch-leadership': 'leadership', executive: 'executive', 'head-of-office': 'officer', officer: 'officer', member: 'member' }[level];
  return { country, team, rank, level, title, region: null, since: null, ...more };
};
const person = (key: string, name: string, places: object[], face: object | null = null) => ({ key, name, places, face, mayRemove: false });
const named = (name: string, known: boolean, ...places: object[]) => ({ name, known, places });
const coordinator = (region: string) => place('DE', 'operations', 'officer', 'Regional Coordinator', { region });

const TIMUR = person('tr', 'Timur Rakhimov', [place('DE', null, 'chairperson', 'President')]);
const KAMOLA = person('ky', 'Kamola Yusupova', [place('DE', 'operations', 'executive', 'Operations executive')]);
const DILNOZA = person('da', 'Dilnoza Aliyeva', [coordinator('Hessen')]);
const LENA = person('lw', 'Lena Weber', [place('DE', 'finance-coop', 'executive', 'Finance executive', { since: '2025-09-10' })]);
const MALIKA = person('mk', 'Malika Karimova', [place('DE', 'finance-coop', 'officer', 'Finance officer')]);
const RUSTAM = person('ra', 'Rustam Aliev', [place('DE', 'it', 'officer', 'IT officer'), place('Global', 'it', 'member', 'IT member')]);
/** Named on the Structure pages alone; Aziza's row is tied to an account. */
const OTHERS = [
  named('Bekzod Rahmatov', false, place('DE', 'operations', 'head-of-office', 'Head of Office')),
  named('Umid Toshev', false, place('DE', 'operations', 'officer', 'Officer')),
  named('Aziza Nur', true, coordinator('Bavaria')),
  named('Sherzod Mukhamedov', false, coordinator('Hessen')),
  named('Nodira Sobirova', false, place('DE', null, 'officer', 'Adviser')),
  named('Anvar Xoʻjayev', false, place('UK', 'it', 'executive', 'IT executive')),
];
const directory = (more: Record<string, unknown> = {}) => ({
  me: 'mk',
  people: [TIMUR, KAMOLA, DILNOZA, LENA, MALIKA, RUSTAM],
  others: OTHERS,
  teams: [
    { country: 'DE', team: 'operations' },
    { country: 'DE', team: 'infocom' },
    { country: 'DE', team: 'finance-coop' },
    { country: 'DE', team: 'it' },
    { country: 'Global', team: 'it' },
    { country: 'UK', team: 'it' },
  ],
  vacancies: [
    { country: 'DE', team: 'infocom', rank: 'executive' },
    { country: 'DE', team: 'it', rank: 'executive' },
    { country: 'Global', team: null, rank: 'leadership' },
    { country: 'UK', team: null, rank: 'leadership' },
  ],
  may: { invite: [] },
  structure: true,
  ...more,
});

type Serve = NonNullable<OpenOptions['serve']>;

const app = async (serve: Serve = {}, people: () => Reply = () => ok(directory())): Promise<Page> => {
  const page = await chat({ '/api/chat/settings': () => ok({ ...EXEC, people: true }), '/api/chat/people': people, ...serve });
  return toPeople(page);
};

/** The page on top: the one that takes presses. */
const top = (page: Page): FakeElement => page.doc.body.querySelectorAll('.ppage').filter((node) => !node.hidden && !node.inert).at(-1)!;
/** The button that invites somebody named; its name has a comma, which the fake page's selectors do not take. */
const inviteOf = (page: Page, name: string): FakeElement => top(page).querySelectorAll('[data-action="pp-invite"]').find((button) => button.getAttribute('aria-label') === `Invite ${name}, not on Rais yet`)!;
const press = (page: Page, action: string, id?: string) => page.click(page.find(id === undefined ? `[data-action="${action}"]` : `[data-action="${action}"][data-id="${id}"]`, top(page)));
const toTeam = async (page: Page, country: string, team: string): Promise<void> => {
  await press(page, 'pp-country', country);
  await press(page, 'pp-team', `${country}_${team}`);
};
const openOne = async (page: Page, team: string, key: string): Promise<void> => {
  await toTeam(page, 'DE', team);
  await press(page, 'pp-person', key);
};
const reopen = async (page: Page): Promise<void> => {
  while (isOpen(page, '.ppage')) await page.back();
  await toPeople(page);
};

const texts = (within: FakeElement, selector: string): string[] => within.querySelectorAll(selector).map((node) => node.textContent);
const words = (node: FakeElement, ...selectors: string[]): string => selectors.flatMap((selector) => texts(node, selector)).join(' / ');
/** The branch tiles of the start. */
const branches = (page: Page): string[] => top(page).querySelectorAll('.ppbranch').map((tile) => words(tile, 'b', 'small'));
/** The free circles of a page: `+` where the reader may invite to it. */
const free = (within: FakeElement): string[] => within.querySelectorAll('.ppf.ppempty').map((circle) => (circle.querySelector('use') === null ? '' : '+'));
/**
 * The tiles of a country, the leadership first: what it shows or says, and a team by its spoken name, since it shows no
 * name, with `+` at a free place the reader may invite to.
 */
const tiles = (page: Page): string[] => [
  ...top(page).querySelectorAll('.ppleads').map((tile) => words(tile, '.pph span', '.pph i', '.ppnm', '.pprole', '.ppsr')),
  ...top(page).querySelectorAll('.ppteams .ppcell').map((cell) => [page.find('.ppteam', cell).getAttribute('aria-label'), ...free(cell).filter((mark) => mark !== '')].join(' / ')),
];
/** The band of a team's page, then whoever stands first in its tree. */
const heroOf = (page: Page): string => [words(page.find('.ppband', top(page)), '.ppbandname', '.ppbandsum'), words(page.find('.pprow', top(page)), '.ppnm', '.pprole', '.ppquiet')].join(' / ');
/** What a row says, and where the row is the button that invites, its name as a button. */
const withInvite = (row: FakeElement, shown: string): string => [shown, ...row.querySelectorAll('[data-action="pp-invite"]').map((button) => button.getAttribute('aria-label'))].join(' / ');
const said = (row: FakeElement): string => withInvite(row, words(row, '.ppnm', '.pprole', '.ppquiet', '.ppyou'));
/** A team's tree from top to bottom, with its region labels. */
const rows = (page: Page): string[] =>
  page
    .find('.ppchart', top(page))
    .querySelectorAll('.pptag, .pprow')
    .map((node) => (node.classList.contains('pptag') ? `# ${node.querySelector('span')!.textContent}` : said(node)));
/** A list of the tree: each row or label, followed by the list under it. */
const outline = (list: FakeElement): unknown[] =>
  list.children.map((item) => {
    const [head, below] = item.children as [FakeElement, FakeElement?];
    const line = head.classList.contains('pptag') ? words(head, 'span', 'i') : said(head);
    return below === undefined ? line : [line, outline(below)];
  });
const found = (page: Page): string[] => top(page).querySelectorAll('.pprow').map((node) => words(node, '.ppnm', '.pprole', '.ppquiet'));
/** The device's storage for the next page opened. */
const device = (kept = new Map<string, string>()): Map<string, string> => {
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
  return kept;
};
/** The departments that stand open on the map, by their headings. */
const opened = (page: Page): string[] => texts(top(page), '.ppmtitle span');
/** Germany as a map, reached from UzSU by the tile and the sign in the head. */
const toMap = async (page: Page, country = 'DE'): Promise<void> => {
  await press(page, 'pp-country', country);
  await press(page, 'pp-view');
};
/** Whoever a panel or a department page lists, by full name, in its order. */
const listed = (within: FakeElement): string[] => within.querySelectorAll('.pprow').map((row) => withInvite(row, words(row, '.ppnm', '.pprole', '.ppquiet').replace(/ You(?= \/|$)/, '')));

const search = async (page: Page, typed: string): Promise<string[]> => {
  await page.type(page.find('input', top(page)), typed);
  return found(page);
};

describe('the People page', () => {
  it('has its row in the menu only when the settings answer says so', async () => {
    const shown: boolean[] = [];
    for (const answer of [EXEC, { ...EXEC, people: true }]) {
      const page = await chat({ '/api/chat/settings': () => ok(answer) });
      await page.click(page.byId('menubtn'));
      shown.push(page.doc.body.querySelector('.peoplerow') !== null);
    }

    expect(shown).toEqual([false, true]);
  });

  it('opens at UzSU every time, each branch and the whole counting a person once', async () => {
    const page = await app();
    const first = [words(top(page), '.pptitle h1', '.pptitle .ppcount'), branches(page)];

    await toTeam(page, 'DE', 'it');
    await reopen(page);

    expect([first, [words(top(page), '.pptitle h1', '.pptitle .ppcount'), branches(page)]]).toEqual(Array(2).fill(['UzSU / 12', ['Global / 1', 'Germany / 11', 'UK / 1']]));
  });

  it('shows a country as its leadership, then a tile a team with its executive or the vacancy, and Other last', async () => {
    const page = await app();

    await press(page, 'pp-country', 'DE');
    const germany = tiles(page);
    await page.back();
    await press(page, 'pp-country', 'UK');

    expect([germany, tiles(page)]).toEqual([
      [
        'Leadership / 1 / Timur Rakhimov / President',
        'Operations, 6 people, Kamola Yusupova, Operations executive',
        'InfoCom, 0 people, Vacant',
        'Finance, 2 people, Lena Weber, Finance executive',
        'IT, 1 person, Vacant',
        'Other, 1 person',
      ],
      ['Leadership / 0 / Vacant', 'IT, 1 person, Anvar Xoʻjayev, IT executive, Not on Rais yet'],
    ]);
  });

  it('shows faces and no name on a tile: three of a country and the number of the rest, up to three beside a team’s executive and from four on two, with and without a picture in turn', async () => {
    const officer = (key: string, name: string, team: string, face: object | null = null) => person(key, name, [place('DE', team, 'officer', 'Officer')], face);
    // By name the two without a picture come first.
    const four = (team: string) => ['Aziz Nur', 'Bek Olim', 'Dil Rano', 'Eli Sobir'].map((name, at) => officer(`${team}${at}`, name, team, at < 2 ? null : { photo: 1 }));
    const people = [
      // A leader comes first on the country's tile; a bracket is no initial.
      person('lk', 'Lola (Karimova)', [place('DE', null, 'branch-leadership', 'Deputy')]),
      KAMOLA,
      // Three beside the executive, one of them not on Rais.
      DILNOZA,
      officer('mk', 'Malika Karimova', 'operations', { photo: 1 }),
      LENA,
      ...four('finance-coop'),
      ...four('infocom'),
      ...four('it'),
    ];
    const others = [named('Umid Toshev', false, place('DE', 'operations', 'officer', 'Officer'))];
    const page = await app({}, () => ok(directory({ people, others, may: { invite: [{ country: 'DE', team: 'it', rank: 'executive' }] } })));
    const branchFaces = texts(top(page), '.ppbranch .ppfaces');

    await press(page, 'pp-country', 'DE');

    expect(branchFaces).toEqual(['', 'LKKYDA+15', '']);
    expect(texts(top(page), '.ppteams .ppteam')).toEqual([
      'Operations4KYMKDAUT',
      // A vacant place is nobody: four others are four.
      'InfoCom4DRAN+2',
      'Finance5LWDRAN+2',
      'IT4DRAN+2',
    ]);
  });

  it('shows each team’s own picture on its tile and its page, as decoration, and none for Other or for one that fails to load', async () => {
    const withStrategy = directory({
      teams: [...directory().teams, { country: 'UK', team: 'strategy' }],
      vacancies: [...directory().vacancies, { country: 'UK', team: 'strategy', rank: 'executive' }],
    });
    const page = await app({}, () => ok(withStrategy));
    const pictures = (tile: string): string[] =>
      top(page)
        .querySelectorAll(tile)
        .map((node) => [words(node, '.pph span', '.ppbandname'), ...node.querySelectorAll('.ppobj').map((image) => `${/[^/]+\.webp/.exec(image.getAttribute('src') ?? '')?.[0]} alt="${image.getAttribute('alt')}"`)].join(' '));

    await press(page, 'pp-country', 'DE');
    const germany = pictures('.pptile');
    await press(page, 'pp-team', 'DE_infocom');
    const vacant = pictures('.ppband');
    await page.back();
    await press(page, 'pp-team', 'DE_operations');
    const led = pictures('.ppband');
    await page.back();
    await page.back();
    await press(page, 'pp-country', 'UK');
    const britain = pictures('.pptile');
    for (const slot of ['leadership', 'strategy']) fire(page.find(`.ppobj-${slot}`, top(page)), 'error');

    expect([germany, vacant, led, britain, pictures('.pptile')]).toEqual([
      [
        'Leadership team-leadership.webp alt=""',
        'Operations team-operations.webp alt=""',
        'InfoCom team-infocom.webp alt=""',
        'Finance team-finance-coop.webp alt=""',
        'IT team-it.webp alt=""',
        'Other',
      ],
      ['InfoCom team-infocom.webp alt=""'],
      ['Operations team-operations.webp alt=""'],
      ['Leadership team-leadership.webp alt=""', 'IT team-it.webp alt=""', 'Strategy team-strategy.webp alt=""'],
      ['Leadership', 'IT team-it.webp alt=""', 'Strategy'],
    ]);
  });

  it('opens a team with its executive, then the Head of Office, whoever has no region and each region by name, said once', async () => {
    const page = await app();

    await toTeam(page, 'DE', 'operations');

    expect([heroOf(page), rows(page)]).toEqual([
      'Operations / 6 people / Kamola Yusupova / Executive',
      [
        'Kamola Yusupova / Executive',
        'Bekzod Rahmatov / Head of Office / Not on Rais yet',
        'Umid Toshev / Officer / Not on Rais yet',
        '# Bavaria',
        'Aziza Nur / Regional Coordinator',
        '# Hessen',
        'Dilnoza Aliyeva / Regional Coordinator',
        'Sherzod Mukhamedov / Regional Coordinator / Not on Rais yet',
      ],
    ]);
  });

  it('draws a team as nested lists: the Head of Office under the executive, then officers and each region with its number', async () => {
    const page = await app();

    await toTeam(page, 'DE', 'operations');
    const tree = page.find('.pptree', top(page));

    expect([outline(tree), tree.querySelectorAll('.ppleaves').map((list) => list.getAttribute('aria-label'))]).toEqual([
      [
        [
          'Kamola Yusupova / Executive',
          [
            [
              'Bekzod Rahmatov / Head of Office / Not on Rais yet',
              [
                'Umid Toshev / Officer / Not on Rais yet',
                ['Bavaria / 1', ['Aziza Nur / Regional Coordinator']],
                ['Hessen / 2', ['Dilnoza Aliyeva / Regional Coordinator', 'Sherzod Mukhamedov / Regional Coordinator / Not on Rais yet']],
              ],
            ],
          ],
        ],
      ],
      ['Bavaria, 1 person', 'Hessen, 2 people'],
    ]);
  });

  it('hangs officers and further leaders under whoever is first where there is no Head of Office, and under nobody where no one leads', async () => {
    const deputy = named('Bek Umarov', false, place('DE', null, 'branch-leadership', 'Deputy Secretary General'));
    const page = await app({}, () => ok(directory({ others: [...OTHERS, deputy] })));
    const trees: unknown[] = [];
    for (const [country, team] of [['DE', 'finance-coop'], ['DE', 'leadership'], ['Global', 'it']] as const) {
      await toTeam(page, country, team);
      trees.push(outline(page.find('.pptree', top(page))));
      await reopen(page);
    }

    expect(trees).toEqual([
      [['Lena Weber / Executive', ['Malika Karimova / Officer / You']]],
      [['Timur Rakhimov / President', ['Bek Umarov / Deputy Secretary General / Not on Rais yet']]],
      ['Rustam Aliev / Member'],
    ]);
  });

  it('keeps the region in the role of somebody found and on their page, where no heading says it', async () => {
    const page = await app();

    const results = await search(page, 'dilnoza');
    await press(page, 'pp-person', 'da');

    expect([results, words(top(page), '.ppplace .pprole')]).toEqual([['Dilnoza Aliyeva / Regional Coordinator, Hessen\u00a0· Germany'], 'Regional Coordinator, Hessen']);
  });

  it('opens no page and offers no Message for somebody a Structure page alone names', async () => {
    const page = await app({ '/api/chat/people_person': () => ok({ username: 'anybody' }) });
    await toTeam(page, 'DE', 'operations');

    const pressable = top(page)
      .querySelectorAll('.pptree button')
      .map((button) => words(button, '.ppnm'));

    expect([pressable, top(page).querySelectorAll('[data-action="pp-message"]').length]).toEqual([['Kamola Yusupova', 'Dilnoza Aliyeva'], 0]);
  });

  it('makes a free place and a name the button that invites for the places the server named, and nothing of it for none', async () => {
    const seen: unknown[] = [];
    const may = [
      { country: 'DE', team: 'operations', rank: 'officer' },
      { country: 'DE', team: 'infocom', rank: 'executive' },
    ];
    for (const invite of [may, []]) {
      const page = await app({}, () => ok(directory({ may: { invite } })));
      await press(page, 'pp-country', 'DE');
      const atHead = !page.find('.ppinvite-head', top(page)).hidden;
      const onTiles = tiles(page).filter((tile) => tile.endsWith('+'));
      await press(page, 'pp-team', 'DE_operations');
      const absent = rows(page).filter((row) => /not on rais/i.test(row));
      await page.back();
      await press(page, 'pp-team', 'DE_infocom');
      seen.push([atHead, onTiles, absent, rows(page), texts(top(page), '.ppfoot .primary'), top(page).querySelectorAll('.ppnobody').length]);
    }

    expect(seen).toEqual([
      [
        true,
        ['InfoCom, 0 people, Vacant / +'],
        [
          'Bekzod Rahmatov / Head of Office / Invite Bekzod Rahmatov, not on Rais yet',
          'Umid Toshev / Officer / Invite Umid Toshev, not on Rais yet',
          'Sherzod Mukhamedov / Regional Coordinator / Invite Sherzod Mukhamedov, not on Rais yet',
        ],
        // The page of an empty team has the one button at its foot.
        ['InfoCom Executive / Vacant'],
        ['Invite'],
        0,
      ],
      [
        false,
        [],
        ['Bekzod Rahmatov / Head of Office / Not on Rais yet', 'Umid Toshev / Officer / Not on Rais yet', 'Sherzod Mukhamedov / Regional Coordinator / Not on Rais yet'],
        ['InfoCom Executive / Vacant'],
        [],
        0,
      ],
    ]);
  });

  it('shows somebody of two countries in both, as one page with a tile a place', async () => {
    const page = await app();
    const listed: string[][] = [];
    const places: string[][] = [];
    for (const country of ['DE', 'Global']) {
      await toTeam(page, country, 'it');
      listed.push(rows(page));
      await press(page, 'pp-person', 'ra');
      places.push(top(page).querySelectorAll('.ppplace').map((tile) => words(tile, 'b', 'small', '.pprole')));
      while (words(top(page), '.pptitle h1') !== 'UzSU') await page.back();
    }

    expect([listed, places]).toEqual([
      [['IT Executive / Vacant', 'Rustam Aliev / Officer'], ['Rustam Aliev / Member']],
      Array(2).fill(['IT / Germany / Officer', 'IT / Global / Member']),
    ]);
  });

  it('goes to the team of a place from a person, and a step back from there to the person', async () => {
    const page = await app();
    await openOne(page, 'it', 'ra');

    await press(page, 'pp-team', 'Global_it');
    const there = words(top(page), '.ppsr');
    const named = page.find('.mback', top(page)).textContent;
    await page.back();

    expect([there, named, words(top(page), '.ppname'), page.find('.mback', top(page)).textContent]).toEqual(['IT, Global', 'Rustam Aliev', 'Rustam Aliev', 'IT']);
  });

  it('goes one step back at a time, each way back named after where it leads, onto what was pressed', async () => {
    const page = await app();
    const back = () => page.find('.mback', top(page)).textContent;
    await openOne(page, 'operations', 'da');
    const steps = [back()];
    const landed: (string | undefined)[] = [];

    // Telegram's Back, Escape, then the button.
    await page.back();
    landed.push(page.doc.activeElement.dataset.id);
    steps.push(back());
    fire(page.doc.activeElement, 'keydown', { key: 'Escape' });
    await flush();
    landed.push(page.doc.activeElement.dataset.id);
    steps.push(back());
    await page.click(page.find('.mback', top(page)));
    landed.push(page.doc.activeElement.dataset.id);
    steps.push(back());
    await page.click(page.find('.mback', top(page)));

    expect([steps, landed, isOpen(page, '.ppage')]).toEqual([['Operations', 'Germany', 'UzSU', 'Chat'], ['da', 'DE_operations', 'DE'], false]);
  });

  it('keeps the search field focused while a word is typed letter by letter', async () => {
    const page = await app();
    const field = page.find('input', top(page));
    field.focus();
    const held: boolean[] = [];
    for (const typed of ['l', 'le']) {
      field.value = typed;
      fire(field, 'input');
      await flush();
      held.push(page.doc.activeElement === field);
    }

    expect(held).toEqual([true, true]);
  });

  it('says Vacant only where the answer names a vacancy', async () => {
    const page = await app({}, () => ok(directory({ vacancies: [{ country: 'DE', team: 'infocom', rank: 'executive' }] })));
    await press(page, 'pp-country', 'DE');
    const germany = tiles(page);
    await press(page, 'pp-team', 'DE_it');
    const it = heroOf(page);
    while (words(top(page), '.pptitle h1') !== 'UzSU') await page.back();
    await press(page, 'pp-country', 'UK');

    expect([germany.slice(2, 5), it, tiles(page)[0]]).toEqual([['InfoCom, 0 people, Vacant', 'Finance, 2 people, Lena Weber, Finance executive', 'IT, 1 person'], 'IT / 1 person / Rustam Aliev / Officer', 'Leadership / 0']);
  });

  it('invites a leader who is not on Rais to the leadership, from the team they head too', async () => {
    const leaders = [
      named('Aziz Rashidov', false, place('DE', 'strategy', 'branch-leadership', 'Head of Strategy and Development')),
      named('Bek Umarov', false, place('DE', null, 'branch-leadership', 'Deputy Secretary General')),
      named('Dil Karimov', false, place('DE', null, 'branch-leadership', 'Treasurer')),
      // A chairperson is none of the titles, by their level or by their words.
      named('Eli Nazarov', false, place('DE', null, 'chairperson', 'President of the Union')),
      named('Fay Saidov', false, place('DE', null, 'branch-leadership', 'Chair of the Board')),
    ];
    const may = [{ country: 'DE', team: null, rank: 'leadership' }];
    const page = await app({}, () => ok(directory({ others: leaders, may: { invite: may } })));
    await press(page, 'pp-country', 'DE');
    const filled: string[][] = [];
    const typed: string[][] = [];
    for (const [team, name] of [['strategy', 'Aziz Rashidov'], ['leadership', 'Bek Umarov'], ['leadership', 'Dil Karimov'], ['leadership', 'Eli Nazarov'], ['leadership', 'Fay Saidov']] as const) {
      await press(page, 'pp-team', `DE_${team}`);
      await page.click(inviteOf(page, name));
      // A sheet on its way out may still stand before the open one.
      const sheet = page.doc.body.querySelectorAll('.invite').at(-1)!;
      filled.push(['iv-team-l', 'iv-position-l'].map((label) => sheet.querySelectorAll(`[aria-labelledby="${label}"]`).find((node) => !node.hidden)!.textContent));
      typed.push(['#iv-name', '#iv-title'].map((field) => sheet.querySelector(field)!.value));
      await page.back();
      await page.back();
    }

    expect(filled).toEqual([
      ['Leadership', 'Head of Strategy'],
      ['Leadership', 'Deputy'],
      ['Leadership', 'Something else'],
      ['Leadership', 'Something else'],
      ['Leadership', 'Something else'],
    ]);
    expect(typed).toEqual([
      ['Aziz', ''],
      ['Bek', ''],
      ['Dil', 'Treasurer'],
      ['Eli', 'President of the Union'],
      ['Fay', 'Chair of the Board'],
    ]);
  });

  it('sends the first name as it was changed, and says Invited on the row from then on, where the focus lands', async () => {
    const place = { country: 'DE', team: 'operations', position: 'officer', title: null };
    const made = { id: 'i9', firstName: 'Umid', words: 'Operations officer · Germany', place, sent: '2026-12-28T10:00:00.000Z', ends: '2027-01-04T10:00:00.000Z' };
    const sent: unknown[] = [];
    let open: object[] = [];
    const page = await app(
      {
        '/api/chat/invite_make': (body) => {
          sent.push(body.firstName);
          open = [made];
          return ok({ state: 'made', invite: made, link: 'https://t.me/RaisBot?start=code', text: 'Join', share: 'https://t.me/share/url?url=code' });
        },
      },
      () => ok(directory({ may: { invite: [{ country: 'DE', team: 'operations', rank: 'officer' }] }, invites: open })),
    );
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: () => {} });
    await toTeam(page, 'DE', 'operations');

    await page.click(inviteOf(page, 'Umid Toshev'));
    const sheet = page.doc.body.querySelectorAll('.invite').at(-1)!;
    const filled = sheet.querySelector('#iv-name')!.value;
    await page.type(sheet.querySelector('#iv-name')!, 'Umidjon');
    await page.click(sheet.querySelector('.primary')!);
    const focused = page.doc.activeElement;

    const ends = top(page)
      .querySelectorAll('.pptree .pprow')
      .slice(1, 3)
      .map((node) => withInvite(node, words(node, '.ppnm', '.ppsent')));

    expect([filled, sent, ends, [focused.dataset.action, focused.dataset.id]]).toEqual(['Umid', ['Umidjon'], ['Bekzod Rahmatov / Invite Bekzod Rahmatov, not on Rais yet', 'Umid Toshev / Invited'], ['pp-invited', 'i9']]);
  });

  it('finds people of every country by name, whatever its case or apostrophe, those not on Rais too', async () => {
    const page = await app();

    const results = [await search(page, 'ANVAR xo’ja'), await search(page, 'alie'), await search(page, 'nobody at all')];

    expect(results).toEqual([
      ['Anvar Xoʻjayev / IT executive\u00a0· UK / Not on Rais yet'],
      ['Rustam Aliev / IT officer\u00a0· Germany'],
      [],
    ]);
  });

  it('opens the team of somebody found who is not on Rais, and comes back to the words', async () => {
    const page = await app();
    await search(page, 'anvar');

    await press(page, 'pp-team', 'UK_it');
    const there = heroOf(page);
    await page.back();

    expect([there, found(page), page.find('input', top(page)).value]).toEqual(['IT / 1 person / Anvar Xoʻjayev / Executive / Not on Rais yet', ['Anvar Xoʻjayev / IT executive\u00a0· UK / Not on Rais yet'], 'anvar']);
  });

  it('puts markup in a name or a title on the page as text', async () => {
    const name = '<img src=x onerror=alert(1)>';
    const title = '<b>Boss</b>';
    const page = await app({}, () => ok(directory({ people: [person('x', name, [place('DE', null, 'chairperson', title)])], others: [] })));
    await press(page, 'pp-country', 'DE');
    await press(page, 'pp-team', 'DE_leadership');
    const chief = page.find('.pprow', top(page));
    const onTeam = [words(chief, '.ppnm'), words(chief, '.pprole'), chief.querySelectorAll('img, .pprole b').length];

    await press(page, 'pp-person', 'x');

    expect([onTeam, words(top(page), '.ppname'), words(top(page), '.ppplace .pprole'), top(page).querySelectorAll('img, .pprole b').length]).toEqual([[name, title, 0], name, title, 0]);
  });

  it('offers Message only for another person who has a username, and opens that chat', async () => {
    const usernames: Record<string, string | null> = { lw: 'lena_w', da: null, mk: 'malika_k' };
    const page = await app({ '/api/chat/people_person': (body) => ok({ username: usernames[body.person as string] }) });
    const opened: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => opened.push(url) });

    const offered: string[] = [];
    for (const [team, key] of [['operations', 'da'], ['finance-coop', 'mk'], ['finance-coop', 'lw']] as const) {
      await openOne(page, team, key);
      offered.push(page.find('.ppfoot', top(page)).textContent);
      if (key !== 'lw') while (words(top(page), '.pptitle h1') !== 'UzSU') await page.back();
    }
    await press(page, 'pp-message');

    expect([offered, opened]).toEqual([['', 'Change picture', 'Message'], ['https://t.me/lena_w']]);
  });

  it('shows initials where a face or a photo fails to draw', async () => {
    const page = await app(
      {
        '/api/chat/people_faces': () => ok({ faces: [{ person: 'lw', type: 'image/jpeg', data: 'AAAA' }] }),
        '/api/chat/people_person': () => ok({ username: null }),
      },
      () => ok(directory({ people: [{ ...LENA, face: { photo: 1 } }, { ...MALIKA, face: { avatar: 'tulip' } }] })),
    );
    const server = globalThis.fetch;
    // The large photo never comes while the row is looked at.
    let arrive = () => {};
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url === '/api/chat/people_photo' ? new Promise((resolve) => (arrive = () => resolve({ status: 200, blob: () => Promise.resolve(new Blob(['x'])) }))) : server(url, init),
    );
    const circle = (node: FakeElement) => (node.querySelector('img') === null ? node.textContent : 'picture');
    const fail = (node: FakeElement) => fire(page.find('img', node), 'error');
    await toTeam(page, 'DE', 'finance-coop');
    const row = page.find('[data-action="pp-person"][data-id="mk"] .ppf', top(page));

    fail(row);
    await press(page, 'pp-person', 'lw');
    const portrait = page.find('.ppportrait .ppf', top(page));
    arrive();
    await flush();
    fail(portrait);

    expect([circle(row), circle(portrait), page.find('.ppzoom', top(page)).disabled]).toEqual(['MK', 'LW', true]);
  });

  it('shows only the failure on a first read that fails, and keeps the last answer when a later one does', async () => {
    let up = false;
    const page = await app({}, () => (up ? ok(directory()) : { status: 500, body: null }));
    const state = () => ({
      said: top(page)
        .querySelectorAll('[role="alert"]')
        .map((node) => node.textContent),
      retry: top(page).querySelector('[data-action="pp-retry"]')?.getAttribute('aria-label'),
      branches: branches(page).length,
      search: !page.find('.search', top(page)).hidden,
    });
    const first = state();

    up = true;
    await press(page, 'pp-retry');
    up = false;
    await reopen(page);

    expect([first, state()]).toEqual([
      { said: ['Couldn’t load'], retry: 'Try again', branches: 0, search: false },
      { said: ['Couldn’t load'], retry: 'Try again', branches: 3, search: true },
    ]);
  });

  it('uses only the answer to the newest question for a username', async () => {
    const answers: Array<(username: string) => void> = [];
    const page = await app({ '/api/chat/people_person': () => new Promise<Reply>((resolve) => answers.push((username) => resolve(ok({ username })))) });
    const opened: string[] = [];
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => opened.push(url) });
    await openOne(page, 'finance-coop', 'lw');
    await page.back();
    await press(page, 'pp-person', 'lw');

    answers[1]!('lena_w');
    await flush();
    answers[0]!('somebody_else');
    await flush();
    await press(page, 'pp-message');

    expect(opened).toEqual(['https://t.me/lena_w']);
  });

  it.each(['tiles', 'map'])('takes every name off the page, and keeps none for the next opening, once the server refuses the reader, from the %s', async (view) => {
    device(new Map(view === 'map' ? [['pp-view', 'map']] : []));
    let reads = 0;
    // The first read answers, the second refuses, and the third never comes.
    const page = await app({ '/api/chat/people_person': () => ({ status: 403, body: null }) }, () => {
      reads += 1;
      return reads === 1 ? ok(directory()) : reads === 2 ? { status: 403, body: null } : (new Promise<Reply>(() => {}) as unknown as Reply);
    });
    const onPage = () =>
      page.doc.body
        .querySelectorAll('.ppage')
        .map((node) => node.textContent)
        .join(' ');

    await press(page, 'pp-country', 'DE');
    await press(page, view === 'map' ? 'pp-open' : 'pp-team', 'DE_finance-coop');
    await press(page, 'pp-person', 'lw');
    const refused = [onPage().includes('Lena'), top(page).textContent.includes('Not available'), isOpen(page, '.ppv-person')];
    await reopen(page);
    const afterwards = [await search(page, 'lena'), onPage().includes('Lena')];

    expect([refused, afterwards]).toEqual([[false, true, false], [[], false]]);
  });

  it('keeps nothing about people on the device', async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
    const page = await app({ '/api/chat/people_person': () => ok({ username: 'lena_w' }) });

    await openOne(page, 'finance-coop', 'lw');
    await reopen(page);
    await search(page, 'Lena');
    await page.back();

    expect([...kept, ...page.storage].filter((entry) => /lena|timur|malika|rustam/i.test(entry.join(' ')))).toEqual([]);
  });
});

describe('a country as a map', () => {
  it('lists under each circle who the department’s page lists, without a rank that says nothing, and invites from the same rows', async () => {
    const may = [
      { country: 'DE', team: 'operations', rank: 'officer' },
      { country: 'DE', team: 'infocom', rank: 'executive' },
    ];
    const departments = ['leadership', 'operations', 'infocom', 'finance-coop', 'it', 'other'];
    const seen: unknown[] = [];
    for (const invite of [may, []]) {
      const page = await app({}, () => ok(directory({ may: { invite } })));
      await toMap(page);
      const plusAtCircles = top(page)
        .querySelectorAll('.ppmnode')
        .filter((node) => node.querySelector('.ppmedge use') !== null)
        .map((node) => node.dataset.id);
      const onMap: string[][] = [];
      for (const slot of departments) {
        await press(page, 'pp-open', `DE_${slot}`);
        onMap.push(listed(page.find('.ppmpanel', top(page))));
      }
      await press(page, 'pp-view');
      const onPages: string[][] = [];
      for (const slot of departments) {
        await press(page, 'pp-team', `DE_${slot}`);
        // A page with nobody on it has its Invite in the foot.
        onPages.push([...listed(page.find('.ppchart', top(page))), ...texts(top(page), '.ppfoot .primary')]);
        await page.back();
      }
      seen.push([plusAtCircles, onMap, onPages]);
    }

    // The map says no "Not on Rais yet", no rank alone and, under a region's heading, no "Regional Coordinator".
    const asked = (name: string, invite: boolean) => (invite ? ` / Invite ${name}, not on Rais yet` : '');
    const onMap = (invite: boolean) => [
      ['Timur Rakhimov / President'],
      [
        'Kamola Yusupova / Executive',
        `Bekzod Rahmatov / Head of Office${asked('Bekzod Rahmatov', invite)}`,
        `Umid Toshev${asked('Umid Toshev', invite)}`,
        'Aziza Nur',
        'Dilnoza Aliyeva',
        `Sherzod Mukhamedov${asked('Sherzod Mukhamedov', invite)}`,
      ],
      [invite ? 'InfoCom Executive / Invite / Invite InfoCom executive, Germany' : 'InfoCom Executive / Vacant'],
      ['Lena Weber / Executive', 'Malika Karimova'],
      ['IT Executive / Vacant', 'Rustam Aliev'],
      ['Nodira Sobirova / Adviser'],
    ];
    const onPages = (invite: boolean) => {
      const absent = (name: string) => (invite ? asked(name, true) : ' / Not on Rais yet');
      return [
        ['Timur Rakhimov / President'],
        [
          'Kamola Yusupova / Executive',
          `Bekzod Rahmatov / Head of Office${absent('Bekzod Rahmatov')}`,
          `Umid Toshev / Officer${absent('Umid Toshev')}`,
          'Aziza Nur / Regional Coordinator',
          'Dilnoza Aliyeva / Regional Coordinator',
          `Sherzod Mukhamedov / Regional Coordinator${absent('Sherzod Mukhamedov')}`,
        ],
        ['InfoCom Executive / Vacant', ...(invite ? ['Invite'] : [])],
        ['Lena Weber / Executive', 'Malika Karimova / Officer'],
        ['IT Executive / Vacant', 'Rustam Aliev / Officer'],
        ['Nodira Sobirova / Adviser / Not on Rais yet'],
      ];
    };
    expect(seen).toEqual([
      [['DE_infocom'], onMap(true), onPages(true)],
      [[], onMap(false), onPages(false)],
    ]);
  });

  it('leaves the department’s own name out of a role under its heading, and shows a role’s first part on the map', async () => {
    const officer = (key: string, name: string, team: string, title: string) => person(key, name, [place('DE', team, 'officer', title)]);
    const people = [
      officer('f1', 'Aziz Nur', 'finance-coop', 'Finance & Cooperation Officer'),
      person('f2', 'Bek Olim', [place('DE', 'finance-coop', 'head-of-office', 'Head of Office, Finance & Cooperation')]),
      officer('f3', 'Dil Rano', 'finance-coop', 'Law and Cooperation Officer'),
      officer('f4', 'Eli Sobir', 'finance-coop', 'Strategic Development and Cooperation Officer'),
      officer('i1', 'Farruh Ali', 'it', 'IT Department Officer'),
      person('i2', 'Guli Nor', [place('DE', 'it', 'head-of-office', 'Head of Office, IT')]),
      officer('c1', 'Hasan Umar', 'infocom', 'Creative Lead / Senior Content Creator'),
      officer('c2', 'Iroda Said', 'infocom', 'Correspondent and content maker, also Regional Coordinator'),
    ];
    const answer = () => ok(directory({ people, others: [], vacancies: [] }));
    const page = await app({}, answer);
    await toMap(page);
    const seen: string[][] = [];
    const heard: string[][] = [];
    for (const slot of ['finance-coop', 'it', 'infocom']) {
      await press(page, 'pp-open', `DE_${slot}`);
      const panel = page.find('.ppmpanel', top(page));
      // What is seen of a role: all of it but what is only spoken.
      seen.push(
        panel.querySelectorAll('.pprow').map((row) => {
          const role = row.querySelector('.pprole');
          return role === null ? '' : role.textContent.slice(0, role.textContent.length - (role.querySelector('.ppsr')?.textContent.length ?? 0));
        }),
      );
      heard.push(texts(panel, '.pprole'));
    }
    await press(page, 'pp-team', 'DE_infocom');
    const onPage = texts(top(page), '.pptree .pprole');

    expect(seen).toEqual([
      ['Head of Office', '', 'Law and Cooperation Officer', 'Strategic Development and Cooperation Officer'],
      ['Head of Office', ''],
      ['Creative Lead', 'Correspondent and content maker'],
    ]);
    expect([heard[2], onPage]).toEqual(Array(2).fill(['Creative Lead / Senior Content Creator', 'Correspondent and content maker, also Regional Coordinator']));
    // The search and the person's page keep the whole of it.
    const found = await app({}, answer);
    const results = await search(found, 'farruh');
    await press(found, 'pp-person', 'i1');
    expect([results, words(top(found), '.ppplace .pprole')]).toEqual([['Farruh Ali / IT Department Officer\u00a0· Germany'], 'IT Department Officer']);
  });

  it('stands a team in two columns under first names only where every name and role fits one', async () => {
    const officer = (key: string, name: string, team: string, title: string) => person(key, name, [place('DE', team, 'officer', title)]);
    const people = [
      officer('i1', 'Farruh Aliyev', 'it', 'IT officer'),
      officer('i2', 'Gulnora Nazarova', 'it', 'IT officer'),
      officer('c1', 'Hasan Umarov', 'infocom', 'Video Content Creator'),
      officer('c2', 'Iroda Saidova', 'infocom', 'Content & Copywriting'),
    ];
    const page = await app({}, () => ok(directory({ people, others: [], vacancies: [] })));
    await toMap(page);
    const seen: unknown[] = [];
    for (const slot of ['it', 'infocom']) {
      await press(page, 'pp-open', `DE_${slot}`);
      const panel = page.find('.ppmpanel', top(page));
      // The names as they are seen: a first name with the rest only spoken, or the whole of it.
      const names = panel.querySelectorAll('.ppnm').map((name) => name.textContent.slice(0, name.textContent.length - (name.querySelector('.ppsr')?.textContent.length ?? 0)));
      seen.push([panel.querySelector('.ppmtwo') !== null, names]);
    }

    expect(seen).toEqual([
      [true, ['Farruh', 'Gulnora']],
      [false, ['Hasan Umarov', 'Iroda Saidova']],
    ]);
  });

  it('never doubles a department pressed while another is still moving', async () => {
    const moving = slides();
    const page = await app();
    await moving.arrive();
    await press(page, 'pp-country', 'DE');
    await moving.arrive();
    await press(page, 'pp-view');
    // The tiles fade out, then the map comes.
    await moving.arrive();
    await moving.arrive();

    await press(page, 'pp-open', 'DE_operations');
    await press(page, 'pp-open', 'DE_it');
    // The one that goes is still seen, and takes no press.
    const during = [opened(page), top(page).querySelectorAll('.ppmghost [data-action]').length];
    await press(page, 'pp-open', 'DE_finance-coop');
    const interrupted = opened(page);
    await moving.arrive();

    expect([during, interrupted, opened(page)]).toEqual([[['IT', 'Operations'], 0], ['Finance', 'IT'], ['Finance']]);
  });

  it('starts closed, has one department open at a time on a phone and several from a computer’s width', async () => {
    const seen: unknown[] = [];
    const size = windowOf(390, 800);
    for (const width of [390, 1280]) {
      await size.resize(width, 800);
      const page = await app();
      await toMap(page);
      const steps = [opened(page)];
      for (const slot of ['operations', 'it', 'it']) {
        await press(page, 'pp-open', `DE_${slot}`);
        steps.push(opened(page));
      }
      seen.push(steps);
    }

    expect(seen).toEqual([
      [[], ['Operations'], ['IT'], []],
      [[], ['Operations'], ['Operations', 'IT'], ['Operations']],
    ]);
  });

  it('keeps a department open over a person’s card, its own page and a look at the tiles, with the focus on what was pressed', async () => {
    const page = await app();
    await toMap(page);
    await press(page, 'pp-open', 'DE_operations');
    const steps: unknown[] = [];

    await press(page, 'pp-person', 'da');
    const card = words(top(page), '.ppname');
    await page.back();
    steps.push([card, opened(page), page.doc.activeElement.dataset.id]);
    await press(page, 'pp-team', 'DE_operations');
    const band = words(page.find('.ppband', top(page)), '.ppbandname');
    const way = page.find('.mback', top(page)).textContent;
    await page.back();
    steps.push([band, way, opened(page), page.doc.activeElement.dataset.action]);
    // The tiles and back draw the map anew.
    await press(page, 'pp-view');
    await press(page, 'pp-view');
    steps.push(opened(page));

    expect(steps).toEqual([
      ['Dilnoza Aliyeva', ['Operations'], 'da'],
      ['Operations', 'Germany', ['Operations'], 'pp-team'],
      ['Operations'],
    ]);
  });

  it('opens Global by the globe over a country and comes back to it, Global’s own map having no globe over it', async () => {
    const page = await app();
    await toMap(page);
    const where = () => [words(top(page), '.pptitle h1'), top(page).querySelectorAll('.ppmglobe').length, top(page).querySelectorAll('.pptitle .ppmland').length];
    const germany = where();

    await press(page, 'pp-country', 'Global');
    const global = [...where(), page.find('.mback', top(page)).textContent];
    await page.back();

    expect([germany, global, where()[0], page.doc.activeElement.dataset.id]).toEqual([['Germany', 1, 1], ['Global', 0, 1, 'Germany'], 'Germany', 'Global']);
  });

  it('is what a country shows next time once chosen, until the tiles are chosen again', async () => {
    const kept = device();
    const shown = (page: Page) => [top(page).querySelectorAll('.ppmap').length, top(page).querySelectorAll('.ppteams').length, page.find('[data-action="pp-view"]', top(page)).getAttribute('aria-label'), kept.get('pp-view') ?? null];
    const seen: unknown[] = [];

    await toMap(await app());
    const again = await app();
    await press(again, 'pp-country', 'UK');
    seen.push(shown(again));
    await press(again, 'pp-view');
    seen.push(shown(again));
    const last = await app();
    await press(last, 'pp-country', 'DE');
    seen.push(shown(last));

    expect(seen).toEqual([
      [1, 0, 'Show as tiles', 'map'],
      [0, 1, 'Show as map', null],
      [0, 1, 'Show as map', null],
    ]);
  });
});

describe('somebody named who has an open invite', () => {
  const invite = (id: string, firstName: string, country: string, team: string, position: string, title: string | null = null) => ({
    id,
    firstName,
    words: `${position} · ${country}`,
    place: { country, team, position, title },
    sent: '2026-12-28T10:00:00.000Z',
    ends: '2027-01-04T10:00:00.000Z',
  });
  const may = [
    { country: 'DE', team: 'operations', rank: 'officer' },
    { country: 'DE', team: null, rank: 'leadership' },
    { country: 'UK', team: 'it', rank: 'executive' },
  ];
  /** The rows of a team, each with what stands at its end. */
  const ends = (page: Page): string[] =>
    top(page)
      .querySelectorAll('.pprow')
      .map((node) => withInvite(node, words(node, '.ppnm', '.ppsent')));

  it('says Invited on the row of that place and first name and opens that invite, other invites standing as before', async () => {
    const invites = [
      invite('i1', 'bekzod', 'DE', 'operations', 'officer'),
      // The same first name for another place.
      invite('i2', 'Umid', 'DE', 'operations', 'member'),
      invite('i3', 'Jasur', 'DE', 'operations', 'officer'),
    ];
    const page = await app({}, () => ok(directory({ may: { invite: may }, invites })));
    await toTeam(page, 'DE', 'operations');
    const listed = ends(page);

    await page.click(page.find('[data-action="pp-invited"][data-id="i1"]', top(page)));

    expect([listed, page.find('.ppname', top(page)).textContent]).toEqual([
      [
        'Kamola Yusupova',
        'Bekzod Rahmatov / Invited',
        'Umid Toshev / Invite Umid Toshev, not on Rais yet',
        'Aziza Nur',
        'Dilnoza Aliyeva',
        'Sherzod Mukhamedov / Invite Sherzod Mukhamedov, not on Rais yet',
        'Umid / Invited',
        'Jasur / Invited',
      ],
      'bekzod',
    ]);
  });

  it('says Invited beside each head and leader for their own invite, and lists none of those a second time in the country', async () => {
    const leader = (name: string, title: string) => named(name, false, place('DE', null, 'branch-leadership', title));
    const others = [
      named('Anvar Xoʻjayev', false, place('UK', 'it', 'executive', 'IT executive')),
      leader('Bek Umarov', 'Deputy Secretary General'),
      // One first name and three roles in their own words.
      leader('Aziz Karimov', 'Treasurer'),
      leader('Aziz Saidov', 'Auditor'),
      leader('Aziz Umarov', 'Webmaster'),
      named('Sana Aliyeva', false, place('DE', 'strategy', 'branch-leadership', 'Head of Strategy')),
    ];
    const invites = [
      invite('i4', 'Anvar', 'UK', 'it', 'executive'),
      invite('i5', 'Bek', 'DE', 'leadership', 'Deputy'),
      invite('i6', 'Aziz', 'DE', 'leadership', 'other', 'Auditor'),
      invite('i7', 'Aziz', 'DE', 'leadership', 'other', 'Treasurer'),
      invite('i8', 'Sana', 'DE', 'leadership', 'Head of Strategy'),
    ];
    const page = await app({}, () => ok(directory({ others, may: { invite: may }, invites })));
    const seen: unknown[] = [];
    for (const [country, team] of [['UK', 'it'], ['DE', 'leadership'], ['DE', 'strategy']] as const) {
      await toTeam(page, country, team);
      seen.push(top(page).querySelectorAll('.pprow').map((row) => [withInvite(row, words(row, '.ppnm', '.ppsent')), row.querySelector('button')?.dataset.id]));
      await reopen(page);
    }

    expect(seen).toEqual([
      [['Anvar Xoʻjayev / Invited', 'i4']],
      [
        ['Timur Rakhimov', 'tr'],
        ['Bek Umarov / Invited', 'i5'],
        ['Aziz Karimov / Invited', 'i7'],
        ['Aziz Saidov / Invited', 'i6'],
        ['Aziz Umarov / Invite Aziz Umarov, not on Rais yet', 'DE_leadership_-1_4'],
      ],
      [['Sana Aliyeva / Invited', 'i8']],
    ]);
  });
});

describe('a free place', () => {
  it('is a dashed circle on a tile and a page, with a plus only for who may invite there, and a deputy below it and not in it', async () => {
    const deputies = [
      named('Bek Umarov', false, place('UK', null, 'branch-leadership', 'Deputy Secretary General')),
      named('Dil Karimov', false, place('UK', 'strategy', 'branch-leadership', 'Deputy Head of Strategy')),
    ];
    const vacancies = [...directory().vacancies, { country: 'UK', team: 'strategy', rank: 'executive' }];
    const may = {
      invite: [
        { country: 'DE', team: 'infocom', rank: 'executive' },
        { country: 'UK', team: 'strategy', rank: 'executive' },
      ],
    };
    const page = await app({}, () => ok(directory({ others: [...OTHERS, ...deputies], vacancies, may })));
    const marks = () => free(top(page));
    const below: unknown[] = [];

    await press(page, 'pp-country', 'DE');
    // InfoCom with its Invite, then IT without one.
    const germany = marks();
    await press(page, 'pp-team', 'DE_infocom');
    const asking = marks();
    await page.back();
    await press(page, 'pp-team', 'DE_it');
    const head = marks();
    await reopen(page);
    await press(page, 'pp-country', 'UK');
    const britain = [marks(), tiles(page), texts(top(page), '.ppleads .ppf'), texts(top(page), '.ppteam[data-id="UK_strategy"] .ppf')];
    for (const team of ['leadership', 'strategy']) {
      await press(page, 'pp-team', `UK_${team}`);
      below.push([words(page.find('.ppband', top(page)), '.ppbandsum'), outline(page.find('.pptree', top(page)))]);
      if (team === 'leadership') await page.back();
    }
    const offered = top(page).querySelector('.ppvacant button')?.getAttribute('aria-label');

    // InfoCom's own page has its button in the foot.
    expect([germany, asking, head]).toEqual([['+', ''], [''], ['']]);
    expect(britain).toEqual([
      ['', '+'],
      [
        'Leadership / 1 / Bek Umarov / Deputy Secretary General / Vacant / Not on Rais yet',
        'IT, 1 person, Anvar Xoʻjayev, IT executive, Not on Rais yet',
        'Strategy, 1 person, Vacant / +',
      ],
      ['', 'BU'],
      ['', 'DK'],
    ]);
    expect([below, offered]).toEqual([
      [
        ['1 person', [['Secretary General / Vacant', ['Bek Umarov / Deputy Secretary General / Not on Rais yet']]]],
        ['1 person', [['Strategy Executive / Invite / Invite Strategy executive, UK', ['Dil Karimov / Deputy Head of Strategy / Not on Rais yet']]]],
      ],
      'Invite Strategy executive, UK',
    ]);
  });
});

describe('Escape in the search', () => {
  it('clears its words and stays, the next one leaving, while Telegram’s Back leaves at once', async () => {
    const page = await app();
    const field = () => page.find('input', top(page));
    const escape = async () => {
      fire(page.doc.activeElement, 'keydown', { key: 'Escape' });
      await flush();
    };
    await search(page, 'lena');

    await escape();
    const first = [isOpen(page, '.ppage'), field().value, branches(page).length, page.doc.activeElement === field()];
    await escape();
    const second = isOpen(page, '.ppage');
    await toPeople(page);
    await search(page, 'lena');
    await page.back();

    expect([first, second, isOpen(page, '.ppage')]).toEqual([[true, '', 3, true], false, false]);
  });
});

describe('a page still sliding in', () => {
  /** What is on top: the name of the page. */
  const where = (page: Page): string => (top(page).querySelector('.ppsr') ?? top(page).querySelector('h1'))!.textContent;

  it('takes no press at any depth until it has arrived, and answers at once then', async () => {
    const moving = slides();
    const page = await app();
    const seen: string[] = [];
    const tap = async (action: string, id: string) => {
      await press(page, action, id);
      seen.push(where(page));
    };

    await tap('pp-country', 'DE');
    await moving.arrive();
    await tap('pp-country', 'DE');
    await tap('pp-team', 'DE_it');
    await moving.arrive();
    await tap('pp-team', 'DE_it');
    await tap('pp-person', 'ra');
    await moving.arrive();
    await tap('pp-person', 'ra');
    await tap('pp-team', 'Global_it');
    await moving.arrive();
    await tap('pp-team', 'Global_it');

    expect(seen).toEqual(['UzSU', 'Germany', 'Germany', 'IT, Germany', 'IT, Germany', 'Rustam Aliev', 'Rustam Aliev', 'IT, Global']);
  });

  it('never swallows Back: the button, Escape and Telegram’s own', async () => {
    const moving = slides();
    const page = await app();
    await moving.arrive();
    const ways = [
      () => page.click(page.find('.mback', top(page))),
      async () => {
        fire(page.doc.activeElement, 'keydown', { key: 'Escape' });
        await flush();
      },
      () => page.back(),
    ];
    const seen: string[][] = [];

    for (const back of ways) {
      await press(page, 'pp-country', 'DE');
      const there = where(page);
      await back();
      seen.push([there, where(page)]);
    }

    expect(seen).toEqual(Array(3).fill(['Germany', 'UzSU']));
  });

  it('holds the focus itself until it has arrived, so that a second Enter presses nothing', async () => {
    const moving = slides();
    const page = await app();
    await moving.arrive();

    await press(page, 'pp-country', 'DE');
    const sliding = page.doc.activeElement === top(page);
    await moving.arrive();

    expect([sliding, page.doc.activeElement === page.find('.mback', top(page))]).toEqual([true, true]);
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
  const line = (page: Page): FakeElement | null => page.find('.ppv-person').querySelector('.ppleft');
  const inSheet = (page: Page, action: string) => page.click(page.find(`[data-action="${action}"]`, sheet(page)!));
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
      () => ok(directory({ people: gone ? [TIMUR, MALIKA] : [TIMUR, LENA, MALIKA], others: [], vacancies: [...directory().vacancies, ...(gone ? [{ country: 'DE', team: 'finance-coop', rank: 'executive' }] : [])] })),
    );
    await openOne(page, 'leadership', 'tr');
    const without = line(page);
    await page.back();
    await page.back();
    await press(page, 'pp-team', 'DE_finance-coop');
    await press(page, 'pp-person', 'lw');
    const offered = line(page)!.textContent;
    await page.click(line(page)!);
    const before = [sent(page, '/api/chat/leaving_press').length, sheet(page)!.querySelectorAll('.pbtns button').map((button) => button.textContent)];
    await inSheet(page, 'leave-remove');

    expect([without, offered, before]).toEqual([null, 'Left UzSU', [0, ['Remove Lena', 'Cancel']]]);
    expect(sent(page, '/api/chat/leaving_press')).toEqual([{ initData: 'query_id=TEST', person: 'lw', country: 'DE', does: 'remove' }]);
    expect([heroOf(page), rows(page), sheet(page)!.querySelectorAll('.pbtns button').map((button) => button.textContent)]).toEqual(['Finance / 1 person / Finance Executive / Vacant', ['Finance Executive / Vacant', 'Malika Karimova / Officer / You'], ['Take back']]);
    await inSheet(page, 'leave-back');
    await inSheet(page, 'leave-again_back');
    expect(sent(page, '/api/chat/leaving_act')).toEqual(['back', 'again_back'].map((choice) => ({ initData: 'query_id=TEST', id: CARD, choice })));
    expect([heroOf(page), sheet(page)!.querySelector('.lpill')!.textContent]).toEqual(['Finance / 2 people / Lena Weber / Executive', 'Back']);
    // Their page was closed with them, so closing the sheet lands on their row, back in the list.
    await page.back();
    expect([page.doc.activeElement?.dataset.action, page.doc.activeElement?.dataset.id]).toEqual(['pp-person', 'lw']);
  });

  it('asks which branch where two are in reach, and Back closes the sheet onto the line', async () => {
    const page = await app({
      '/api/chat/people_person': () => leaveOf(['DE', 'Left Germany'], ['Global', 'Left Global']),
      '/api/chat/leaving_card': () => ok({ state: 'ok', leaving: view({ pill: 'Left Global' }) }),
    });
    await openOne(page, 'finance-coop', 'lw');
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
    expect([open, sheet(page)!.classList.contains('leaving'), isOpen(page, '.ppv-person'), page.doc.activeElement === line(page)]).toEqual([false, true, true, true]);
  });
});
