import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply, formOpen } from '../helpers/miniApp';

// The cards about positions and the page that adjusts a claim: the real shell and modules over a server that answers
// as the calls of the positions do. Invented people.

const ID = '11111111-2222-4333-8444-555555555555';
const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const ADDRESS = 'malika@example.org';

const de = (team: string, rank: string) => ({ country: 'DE', team, rank });
const PLACES = [de('finance-coop', 'officer'), de('finance-coop', 'member'), de('it', 'officer')];
const OPEN = {
  id: ID,
  state: 'open',
  version: 1,
  name: 'Malika Karimova',
  username: 'malika_k' as string | null,
  place: 'Finance officer · Germany',
  country: 'DE',
  team: 'finance-coop',
  rank: 'officer',
  title: null as string | null,
  groups: ['Superheroes', 'Finance DE'],
  email: ADDRESS,
  linear: 'Found',
  linearName: null as string | null,
  places: PLACES,
};
const CLOSED = { id: ID, state: 'closed', name: 'Malika Karimova', username: 'malika_k', place: 'Finance officer · Germany', country: 'DE', team: 'finance-coop', rank: 'officer', title: null, status: 'Confirmed', by: 'Lena Weber', at: '2026-03-10T13:06:00.000Z', linear: 'Linked' };
const LENA = { name: 'Lena Weber', role: 'Finance executive' };

const shown = (over: Record<string, unknown> = {}) => ({ own: null, cards: [], ask: false, ...over });

const app = (serve: NonNullable<OpenOptions['serve']>, options: OpenOptions = {}): Promise<Page> => {
  vi.stubGlobal('history', { state: null, replaceState: () => {} });
  return openPage('index.html', {
    reduced: true,
    finePointer: true,
    userId: 7,
    userName: 'Lena',
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [] }),
      '/api/chat/unload': () => ok({ state: 'unloaded' }),
      ...serve,
    },
    ...options,
  });
};

const fromTelegram = { search: `?target=position-${ID}`, authDate: '1796000000' };
const texts = (within: FakeElement, selector: string): string[] => within.querySelectorAll(selector).map((node) => node.textContent);
const card = (page: Page): FakeElement => page.find('.poscard');
const cards = (page: Page): FakeElement[] => page.doc.body.querySelectorAll('.poscard');
const buttons = (page: Page): string[] => texts(card(page), 'button');
const toast = (page: Page): string => page.byId('toastw').textContent;
const calls = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);
const press = (page: Page, action: string) => page.click(page.find(`[data-action="${action}"]`));
const adjustPage = (page: Page): FakeElement => page.find('.pospage');
/** What each list of the Adjust page offers, the chosen entry first. */
const lists = (page: Page): string[][] => adjustPage(page).querySelectorAll('select').map((select) => [select.value, ...texts(select, 'option')]);
const choose = async (page: Page, key: string, value: string): Promise<void> => {
  const select = page.find(`#pos-${key}`);
  select.value = value;
  fire(select, 'change');
  await flush();
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the card of a claim', () => {
  it('opens the Adjust page from the button of the Telegram message, also when the app was closed', async () => {
    const page = await app({ '/api/chat/positions': () => ok(shown({ cards: [OPEN] })) }, fromTelegram);

    expect(adjustPage(page).hidden).toBe(false);
    expect(texts(adjustPage(page), '.ph-head b, .ph-head .sub, .primary')).toEqual(['Malika Karimova', '@malika_k', 'Save and confirm']);
    expect(adjustPage(page).querySelectorAll('.f').flatMap((field) => (field.hidden ? [] : texts(field, 'label')))).toEqual(['Country', 'Team', 'Position']);
    expect(lists(page).map(([chosen]) => chosen)).toEqual(['DE', 'finance-coop', 'officer']);
  });

  it('offers on the Adjust page only the places the server sent', async () => {
    const page = await app({ '/api/chat/positions': () => ok(shown({ cards: [OPEN] })) }, fromTelegram);

    expect(lists(page)).toEqual([
      ['DE', 'Germany'],
      ['finance-coop', 'Finance', 'IT'],
      ['officer', 'Officer', 'Member', 'Something else'],
    ]);
    await choose(page, 'team', 'it');
    expect(lists(page)[2]).toEqual(['officer', 'Officer']);
  });

  it('confirms the place chosen on the Adjust page, with the title typed for Something else', async () => {
    const page = await app(
      {
        '/api/chat/positions': () => ok(shown({ cards: [OPEN] })),
        '/api/chat/position_decide': () => ok({ state: 'confirmed', card: { ...CLOSED, place: 'Finance member, Photographer · Germany' } }),
      },
      fromTelegram,
    );
    await choose(page, 'position', 'other');
    await page.click(page.find('.primary', adjustPage(page)));
    expect([texts(adjustPage(page), '.ferr'), calls(page, '/api/chat/position_decide')]).toEqual([['Enter a title'], []]);
    await page.type(page.find('#pos-title'), ' Photographer ');

    await page.click(page.find('.primary', adjustPage(page)));

    expect(calls(page, '/api/chat/position_decide')).toEqual([{ initData: 'query_id=TEST', id: ID, version: 1, choice: 'adjust', country: 'DE', team: 'finance-coop', rank: 'member', title: 'Photographer' }]);
    expect(texts(card(page), '.ph-head .sub')).toEqual(['Finance member, Photographer · Germany']);
  });

  it('sends one call for one press, however often the buttons are pressed while it runs', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await app({
      '/api/chat/positions': () => ok(shown({ cards: [OPEN] })),
      '/api/chat/position_decide': () => new Promise<Reply>((resolve) => (answer = resolve)),
    });

    await press(page, 'pos-confirm');
    for (const action of ['pos-confirm', 'pos-decline', 'pos-adjust']) await press(page, action);

    expect(calls(page, '/api/chat/position_decide')).toEqual([{ initData: 'query_id=TEST', id: ID, version: 1, choice: 'confirm' }]);
    expect(card(page).querySelectorAll('button').map((button) => [button.textContent, button.disabled, button.getAttribute('aria-busy')])).toEqual([
      ['Confirm', true, 'true'],
      ['Adjust', true, null],
      ['Not right', true, null],
    ]);
    answer(ok({ state: 'confirmed', card: CLOSED }));
    await flush();
  });

  it('draws a claim that changed as the server now has it, with the server’s words', async () => {
    const changed = { ...OPEN, version: 2, place: 'IT officer · Germany', team: 'it' };
    const page = await app({
      '/api/chat/positions': () => ok(shown({ cards: [OPEN] })),
      '/api/chat/position_decide': ({ version }) =>
        ok(version === 1 ? { state: 'changed', text: 'This changed. Look again.', card: changed } : { state: 'gone', text: 'Already decided', card: { ...CLOSED, status: 'Not confirmed' } }),
    });

    await press(page, 'pos-confirm');
    // Said on the card: a toast would lie over its buttons.
    expect([texts(card(page), '.ph-head .sub'), texts(card(page), '.pnote'), toast(page)]).toEqual([['IT officer · Germany'], ['This changed. Look again.'], '']);
    await press(page, 'pos-confirm');

    expect(calls(page, '/api/chat/position_decide').map(({ version }) => version)).toEqual([1, 2]);
    // The time is worded by the zone and day of the device.
    expect([texts(card(page), 'dd').at(-1), toast(page)]).toEqual([expect.stringMatching(/^Not confirmedLena Weber · /), 'Already decided']);
  });

  it('leaves no button on a closed card', async () => {
    const page = await app({
      '/api/chat/positions': () => ok(shown({ cards: [OPEN] })),
      '/api/chat/position_decide': () => ok({ state: 'confirmed', card: CLOSED }),
    });

    await press(page, 'pos-confirm');

    expect(buttons(page)).toEqual([]);
    expect(texts(card(page), 'dt, dd')).toEqual(['Telegram', '@malika_k', 'Groups', 'Superheroes, Finance DE', 'Linear', 'Linked', 'Status', expect.stringMatching(/^ConfirmedLena Weber · /)]);
    expect(card(page).textContent).not.toContain(ADDRESS);
  });

  it('takes the card away, saying so, from somebody who may not decide it any more', async () => {
    let allowed = true;
    const page = await app({
      '/api/chat/positions': () => ok(shown({ cards: allowed ? [OPEN] : [] })),
      '/api/chat/position_decide': () => {
        allowed = false;
        return { status: 403, body: { state: 'not_available' } };
      },
    });

    await press(page, 'pos-confirm');

    expect([cards(page).length, toast(page)]).toEqual([0, 'You can’t confirm this']);
  });

  it('keeps the card with its buttons when the call failed', async () => {
    const page = await app({ '/api/chat/positions': () => ok(shown({ cards: [OPEN] })), '/api/chat/position_decide': () => ({ status: 500, body: null }) });

    await press(page, 'pos-decline');

    expect([texts(card(page), '.pnote'), toast(page)]).toEqual([['Try again'], '']);
    expect(card(page).querySelectorAll('button').map((button) => [button.textContent, button.disabled])).toEqual([
      ['Confirm', false],
      ['Adjust', false],
      ['Not right', false],
    ]);
  });

  it('drops an open card that somebody else decided, on the way back to the app', async () => {
    let open = [OPEN];
    const page = await app({ '/api/chat/positions': () => ok(shown({ cards: open })) });
    expect(cards(page)).toHaveLength(1);
    open = [];

    await page.telegram('activated');

    expect(cards(page)).toHaveLength(0);
  });

  it('stands after what was said when it arrived, and before what is said later', async () => {
    const rows = [{ id: 1, role: 'user', at: '2026-03-10T09:00:00.000Z', markdown: 'When do we meet?' }];
    const page = await app({
      '/api/chat/history': () => ok({ rows, mark: 'm', answering: false }),
      '/api/chat/positions': () => ok(shown({ cards: [OPEN] })),
      '/api/chat/send': () => ok({ question: { id: 2, at: '2026-03-10T09:05:00.000Z' }, answer: { id: 3, at: '2026-03-10T09:05:01.000Z', markdown: 'Friday.' } }),
    });
    const order = () => page.byId('msgs').querySelectorAll('.me, .ai, .poscard').map((node) => (node.classList.contains('poscard') ? 'card' : node.classList.contains('me') ? 'asked' : 'answered'));
    expect(order()).toEqual(['asked', 'card']);

    await page.type(page.byId('text'), 'Which day?');
    await page.click(page.byId('go'));

    expect(order()).toEqual(['asked', 'card', 'asked', 'answered']);
  });

  it('writes a name, a title and a group to the page as text only', async () => {
    const markup = '<img src=x onerror=alert(1)>';
    const page = await app({ '/api/chat/positions': () => ok(shown({ cards: [{ ...OPEN, name: markup, place: `Finance member, ${markup} · Germany`, groups: [markup] }] })) });

    expect(texts(card(page), '.ph-head b, .ph-head .sub, dd').slice(0, 4)).toEqual([markup, `Finance member, ${markup} · Germany`, '@malika_k', markup]);
    expect(card(page).querySelectorAll('img')).toEqual([]);
  });

  it('keeps nothing about a claim on the device', async () => {
    const storage = new Map<string, string>();
    const lasting = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => lasting.get(key) ?? null, setItem: (key: string, value: string) => lasting.set(key, value), removeItem: (key: string) => lasting.delete(key) });
    const page = await app(
      { '/api/chat/positions': () => ok(shown({ cards: [OPEN] })), '/api/chat/position_decide': () => ok({ state: 'confirmed', card: CLOSED }) },
      { ...fromTelegram, storage },
    );

    await page.click(page.find('.primary', adjustPage(page)));

    expect(calls(page, '/api/chat/position_decide')).toHaveLength(1);
    const kept = JSON.stringify([...storage, ...lasting]);
    for (const secret of [ID, 'Malika', 'malika', 'Finance']) expect(kept).not.toContain(secret);
  });
});

describe('Message and the Telegram link', () => {
  it('writes to the person straight in Telegram', async () => {
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    const page = await app({ '/api/chat/positions': () => ok(shown({ cards: [OPEN] })) });

    await page.click(page.find('.plink', card(page)));

    expect(opened.mock.calls).toEqual([['https://t.me/malika_k', '_blank', 'noopener,noreferrer']]);
  });

  it('offers to write only where there is a username', async () => {
    const declined = { state: 'declined', place: 'Finance officer · Germany', by: LENA, at: '2026-03-10T09:00:00.000Z' };
    const withName = await app({ '/api/chat/positions': () => ok(shown({ own: { ...declined, username: 'lena_w' } })) });
    expect(buttons(withName)).toEqual(['Change position', 'Message']);

    const without = await app({ '/api/chat/positions': () => ok(shown({ own: { ...declined, username: null }, cards: [{ ...OPEN, username: null }] })) });
    const [own, theirs] = cards(without);

    expect([texts(own!, 'button'), texts(theirs!, 'dd')[0], theirs!.querySelectorAll('a')]).toEqual([['Change position'], 'No username', []]);
  });
});

describe('the claimant’s own card', () => {
  it('says the state and who confirms, never the check of the address', async () => {
    const own = { state: 'claimed', place: 'Finance officer · Germany', by: [LENA], text: 'Lena confirms', email: ADDRESS, linear: 'Found' };
    const page = await app({ '/api/chat/positions': () => ok(shown({ own })) });

    expect(card(page).textContent).toBe('Lena confirmsFinance officer · GermanyLWLena WeberFinance executive');
  });

  it('says that a place was confirmed for a day, and no longer', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-11T09:00:00.000Z') });
    const confirmed = { state: 'confirmed', place: 'Finance officer · Germany', by: LENA, adjusted: false };
    const seen = async (at: string | null): Promise<string[]> => {
      const page = await app({ '/api/chat/positions': () => ok(shown({ own: { ...confirmed, at } })) });
      return cards(page).flatMap((one) => texts(one, '.ktitle, .pplace'));
    };

    expect(await seen('2026-03-10T09:00:00.001Z')).toEqual(['Confirmed', 'Finance officer · Germany']);
    expect(await seen('2026-03-10T09:00:00.000Z')).toEqual([]);
    // Read in from the files: no day of confirming.
    expect(await seen(null)).toEqual([]);
  });

  it('says that a place was confirmed in one opening of the app, and keeps only the moment of it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-11T09:00:00.000Z') });
    const lasting = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => lasting.get(key) ?? null, setItem: (key: string, value: string) => lasting.set(key, value), removeItem: (key: string) => lasting.delete(key) });
    const open = async (at: string): Promise<string[]> => {
      const own = { state: 'confirmed', place: 'Finance officer · Germany', by: LENA, adjusted: false, at };
      const page = await app({ '/api/chat/positions': () => ok(shown({ own })) });
      // Read and drawn once more: it stays while the app is open.
      await page.telegram('activated');
      expect(calls(page, '/api/chat/positions').length).toBeGreaterThan(1);
      return cards(page).flatMap((one) => texts(one, '.ktitle'));
    };

    expect(await open('2026-03-11T08:00:00.000Z')).toEqual(['Confirmed']);
    expect(await open('2026-03-11T08:00:00.000Z')).toEqual([]);
    expect(await open('2026-03-11T08:30:00.000Z')).toEqual(['Confirmed']);
    // An earlier one that stands again, once the later position has ended, was news already.
    expect(await open('2026-03-11T08:00:00.000Z')).toEqual([]);
    expect([...lasting]).toEqual([['rais.position.seen', '2026-03-11T08:30:00.000Z']]);
  });

  it('asks for a position with a button that opens the form, and keeps asking while the app is open', async () => {
    let ask = true;
    const page = await app({ '/api/chat/positions': () => ok(shown({ ask })) });
    ask = false;
    await page.telegram('activated');
    expect(card(page).textContent).toBe('Add your position so it can be confirmed.Add your position');

    await press(page, 'pos-add');

    expect([page.navigations, formOpen(page)]).toEqual([[], true]);
    // The way back is to the chat, with the card still there.
    await page.back();
    expect([page.navigations, formOpen(page), card(page).textContent]).toEqual([[], false, 'Add your position so it can be confirmed.Add your position']);
  });
});

describe('the card of a leaving', () => {
  const CARD_ID = '22222222-3333-4444-8555-666666666666';
  const rows = [
    { id: 1, role: 'user', at: '2026-03-10T13:00:00.000Z', markdown: 'Farida has left' },
    { id: 2, role: 'rais', at: '2026-03-10T13:00:01.000Z', markdown: 'Left UzSU Farida Weber' },
  ];
  const view = (over: Record<string, unknown> = {}) => ({
    name: 'Farida Weber',
    place: 'Finance executive · Germany',
    pill: 'Left UzSU',
    alarm: true,
    facts: [{ label: 'Ends', items: ['Position', 'reminders'], as: 'ends' }, { label: 'Undo', items: ['24 hours.'], as: 'undo' }],
    note: null,
    buttons: [{ press: 'remove', label: 'Remove Farida' }, { press: 'cancel', label: 'Cancel' }],
    going: false,
    ...over,
  });
  const gone = (over: Record<string, unknown> = {}) => view({ facts: [{ label: 'Position', items: ['Ended'] }], buttons: [{ press: 'back', label: 'Take back' }], ...over });
  const listed = (state: string, shown: unknown) => ({ rows, mark: 'm', answering: false, leavings: [{ id: CARD_ID, messageId: 2, state, view: shown }] });
  const leave = (page: Page): FakeElement => page.find('.leaverow');
  const labels = (page: Page): unknown[] => leave(page).querySelectorAll('button').map((button) => [button.textContent, button.disabled, button.getAttribute('aria-busy')]);

  it('stands where its message is, and sends one call for the red button however often it is pressed', async () => {
    const page = await app({
      '/api/chat/history': () => ok(listed('waiting', view())),
      '/api/chat/confirm': () => new Promise<Reply>(() => {}),
    });

    expect(texts(leave(page), '.ph-head b, .lpill, h4, li, .lundo')).toEqual(['Farida Weber', 'Left UzSU', 'Ends', 'Position', 'reminders', 'Undo 24 hours.']);
    expect(page.find('#msgs').textContent).not.toContain('Left UzSU Farida Weber');
    await press(page, 'leave-remove');
    await press(page, 'leave-remove');
    await press(page, 'leave-cancel');

    expect(calls(page, '/api/chat/confirm')).toEqual([{ initData: 'query_id=TEST', own: CARD_ID }]);
    expect(labels(page)).toEqual([['Remove Farida', true, 'true'], ['Cancel', true, null]]);
  });

  it('leaves a press the server never started to be pressed again', async () => {
    const page = await app({
      '/api/chat/history': () => ok(listed('waiting', view())),
      '/api/chat/confirm': () => ok({ cards: [{ id: CARD_ID, state: 'failed', again: true }] }),
    });

    await press(page, 'leave-remove');

    expect([texts(leave(page), '.pnote'), labels(page)]).toEqual([['Try again'], [['Remove Farida', false, null], ['Cancel', false, null]]]);
  });

  it('takes back, and shows why the server did nothing', async () => {
    const page = await app({
      '/api/chat/history': () => ok(listed('done', gone())),
      '/api/chat/leaving_act': () => ok({ state: 'refused', text: 'Only somebody above can do this', leaving: gone() }),
    });

    await press(page, 'leave-back');

    expect(calls(page, '/api/chat/leaving_act')).toEqual([{ initData: 'query_id=TEST', id: CARD_ID, choice: 'back' }]);
    expect([texts(leave(page), '.pnote'), labels(page)]).toEqual([['Only somebody above can do this'], [['Take back', false, null]]]);
  });

  it('tries again what stopped, and shows the card as the answer has it', async () => {
    const page = await app({
      '/api/chat/history': () => ok(listed('done', gone({ pill: 'Stopped', buttons: [{ press: 'again', label: 'Try again' }, { press: 'back', label: 'Take back' }] }))),
      '/api/chat/leaving_act': () => ok({ state: 'done', leaving: gone() }),
    });

    await press(page, 'leave-again');

    expect(calls(page, '/api/chat/leaving_act')).toEqual([{ initData: 'query_id=TEST', id: CARD_ID, choice: 'again' }]);
    expect([texts(leave(page), '.lpill'), labels(page)]).toEqual([['Left UzSU'], [['Take back', false, null]]]);
  });

  const PEOPLE = [{ key: 'm', name: 'Malika Karimova' }, { key: 'n', name: 'Nodir Aliev' }];
  const TASKS = [
    { id: 'T1', title: 'Count the cash', due: null, late: 0, status: 'todo', can: ['m', 'n'] },
    { id: 'T2', title: 'Send the report', due: null, late: 0, status: 'progress', can: ['m'] },
  ];
  const HAND = gone({ buttons: [{ press: 'back', label: 'Take back' }, { press: 'hand', label: 'Hand over 2 tasks' }] });
  const sheet = (page: Page): FakeElement => page.find('.handsheet');
  const picks = (page: Page): string[] => texts(sheet(page), '.pick');
  const choose = async (page: Page, field: string, name: string): Promise<void> => {
    await page.click(page.find(`#${field}`, sheet(page)));
    await page.click(page.doc.body.querySelectorAll('#lv-menu .opt').find((option) => option.textContent === name)!);
  };
  const send = async (page: Page): Promise<void> => {
    fire(page.find('form', sheet(page)), 'submit');
    await flush();
  };

  it('opens the list of their tasks without a press, hands over the chosen and shows how each ended', async () => {
    let tries = 0;
    const page = await app({
      '/api/chat/history': () => ok(listed('done', HAND)),
      '/api/chat/leaving_tasks': () => ok({ state: 'ok', tasks: TASKS, people: PEOPLE }),
      '/api/chat/leaving_hand': () => {
        tries += 1;
        return ok({
          state: 'ok',
          results: tries === 1 ? [{ id: 'T1', state: 'done', words: 'Handed to Nodir' }, { id: 'T2', state: 'failed', words: 'Not done' }] : [{ id: 'T2', state: 'done', words: 'Handed to Malika' }],
        });
      },
    });
    await press(page, 'leave-hand');
    const opened = [texts(sheet(page), '.tkname'), picks(page), calls(page, '/api/chat/confirm').length, calls(page, '/api/chat/leaving_act').length];
    // Nodir is offered for the first task alone, so the second stays without anybody.
    await choose(page, 'lv-all', 'Nodir Aliev');
    const forAll = picks(page);
    await choose(page, 'lv-1', 'Malika Karimova');
    await send(page);
    const after = [texts(sheet(page), '.lvres span'), sheet(page).querySelector('.primary')!.textContent];
    await send(page);

    expect(opened).toEqual([['Count the cash', 'Send the report'], ['Choose', 'Choose', 'Choose'], 0, 0]);
    expect(forAll).toEqual(['Choose', 'Nodir Aliev', 'Choose']);
    expect(after).toEqual([['Handed to Nodir', 'Not done'], 'Try again']);
    expect(calls(page, '/api/chat/leaving_hand').map(({ picks: sent }) => sent)).toEqual([[{ task: 'T1', to: 'n' }, { task: 'T2', to: 'm' }], [{ task: 'T2', to: 'm' }]]);
    expect([texts(sheet(page), '.lvres span'), sheet(page).querySelector('.primary')!.textContent]).toEqual([['Handed to Nodir', 'Handed to Malika'], 'Done']);
  });

  it('says that the list did not load, and reads it again at the button', async () => {
    let up = false;
    const page = await app({
      '/api/chat/history': () => ok(listed('done', HAND)),
      '/api/chat/leaving_tasks': () => (up ? ok({ state: 'ok', tasks: [], people: [] }) : { status: 500, body: null }),
    });
    await press(page, 'leave-hand');
    const failed = [sheet(page).querySelector('[role="alert"]')!.textContent, sheet(page).querySelector('.reload')!.getAttribute('aria-label')];
    up = true;
    await page.click(page.find('[data-action="lv-retry"]', sheet(page)));

    expect([failed, sheet(page).querySelector('.rempty')!.textContent]).toEqual([['Couldn’t load', 'Try again'], 'No open tasks']);
  });

  it('opens the list from the button of the Telegram message', async () => {
    const page = await app(
      { '/api/chat/leaving_tasks': () => ok({ state: 'ok', tasks: TASKS, people: PEOPLE }) },
      { search: `?target=hand-${CARD_ID}`, authDate: '1796000000' },
    );
    await flush();

    expect([calls(page, '/api/chat/leaving_tasks'), texts(sheet(page), '.tkname')]).toEqual([[{ initData: 'query_id=TEST', id: CARD_ID }], ['Count the cash', 'Send the report']]);
  });
});
