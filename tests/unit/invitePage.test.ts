import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FakeElement } from '../helpers/fakeDom';
import { flush, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
import { chat, EXEC, ok } from '../helpers/tasksPage';

// Inviting from the People page: the real page over a server that answers as the calls of the invites do. Everyone here
// is invented.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Place = { country: string; team: string | null; rank: string };
const place = (country: string, team: string | null, rank: string): Place => ({ country, team, rank });
/** What a Finance executive of Germany may offer: two ranks of the own team. */
const OWN_TEAM = [place('DE', 'finance-coop', 'officer'), place('DE', 'finance-coop', 'member')];
/** Two teams with their executives, and the leadership. */
const BRANCH = [place('DE', null, 'leadership'), ...['finance-coop', 'it'].flatMap((team) => ['executive', 'officer', 'member'].map((rank) => place('DE', team, rank)))];

const LENA = { key: 'lw', name: 'Lena Weber', places: [{ country: 'DE', team: 'finance-coop', rank: 'executive', title: 'Finance executive', since: null }], face: null, mayRemove: false };
const invite = (id: string, firstName: string) => ({ id, firstName, words: 'Finance officer · Germany', place: { country: 'DE', team: 'finance-coop', position: 'officer', title: null }, sent: '2026-12-28T10:00:00.000Z', ends: '2027-01-04T10:00:00.000Z' });
const BEKZOD = invite('i1', 'Bekzod');
const made = (one: object): Reply => ok({ state: 'made', invite: one, link: 'https://t.me/RaisBot?start=code', text: 'Join UzSU Germany', share: 'https://t.me/share/url?url=code' });

interface World {
  may?: Place[];
  invites?: object[];
}
type Serve = NonNullable<OpenOptions['serve']>;

interface Opened {
  page: Page;
  /** The addresses given to Telegram. */
  telegram: string[];
  world: Required<World>;
}

const app = async ({ may = BRANCH, invites = [] }: World = {}, serve: Serve = {}, options: OpenOptions = {}): Promise<Opened> => {
  const world = { may, invites };
  const directory = () =>
    ok({
      me: 'lw',
      people: [LENA],
      teams: [{ country: 'DE', team: 'finance-coop' }, { country: 'DE', team: 'it' }],
      vacancies: [{ country: 'DE', team: 'it', rank: 'executive' }],
      may: { invite: world.may },
      invites: world.invites,
    });
  const page = await chat({ '/api/chat/settings': () => ok({ ...EXEC, people: true }), '/api/chat/people': directory, ...serve }, true, options);
  const telegram: string[] = [];
  Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, { openTelegramLink: (url: string) => telegram.push(url) });
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
  await page.click(page.find('.stpage').querySelector('[data-id="people"]')!);
  return { page, telegram, world };
};

const list = (page: Page) => page.find('.ppage');
const headButton = (page: Page) => page.find('.ppinvite-head');
/** The sheets of a kind that are up; one on its way out is not. */
const up = (page: Page, selector: string): FakeElement[] => page.doc.body.querySelectorAll(selector).filter((node) => !node.classList.contains('leaving'));
const sheet = (page: Page): FakeElement | null => up(page, '.sheet.invite')[0] ?? null;
const inSheet = (page: Page, selector: string) => page.find(selector, sheet(page)!);
const share = (page: Page) => page.click(inSheet(page, '.primary'));
const firstName = (page: Page) => inSheet(page, '#iv-name');
const line = (page: Page) => inSheet(page, '.iv-line').textContent;
/** A list as it stands: its words where there is one entry, else the words and the entries it offers. */
const offeredBy = async (page: Page, key: string): Promise<string | string[]> => {
  const field = inSheet(page, `#iv-${key}`);
  if (field.hidden) return inSheet(page, `#iv-${key}-f .iv-fixed`).textContent;
  await page.click(field);
  const entries = page.doc.body.querySelectorAll('#iv-menu .opt').map((option) => option.textContent);
  await page.click(field);
  return entries;
};
const pick = async (page: Page, key: string, words: string) => {
  await page.click(inSheet(page, `#iv-${key}`));
  await page.click(page.doc.body.querySelectorAll('#iv-menu .opt').find((option) => option.textContent === words)!);
};
const rows = (page: Page): string[] =>
  list(page)
    .querySelectorAll('.tkhead, .tkrow')
    .map((node) => (node.classList.contains('tkhead') ? `# ${node.textContent}` : [node.querySelector('.tkname')!.textContent, node.querySelector('.tkline')?.textContent, node.querySelector('.ppsent')?.textContent].filter(Boolean).join(' / ')));
const calls = (page: Page, path: string): unknown[] => page.requests.filter((request) => request.path === `/api/chat/${path}`).map((request) => request.body);

describe('inviting: who may, and where', () => {
  it('shows nothing of an invite to somebody who may offer no place', async () => {
    const { page } = await app({ may: [] });
    const controls = () => [headButton(page).hidden, page.doc.body.querySelectorAll('.ppfill').length];
    const asList = controls();

    await page.click(page.find('[data-action="pp-view"][data-id="map"]'));

    expect([asList, controls(), page.doc.body.querySelectorAll('.pmlayer [data-action="pp-invite"]').length]).toEqual([[true, 0], [true, 0], 0]);
  });

  it('offers only the places the server named, and words where a list has one entry', async () => {
    const { page } = await app({ may: OWN_TEAM });

    await page.click(headButton(page));

    expect([await offeredBy(page, 'country'), await offeredBy(page, 'team'), await offeredBy(page, 'position')]).toEqual(['Germany', 'Finance', ['Officer', 'Member', 'Something else']]);
  });

  it.each(['list', 'map'])('opens the sheet filled in from an empty place of the %s', async (view) => {
    const { page } = await app();
    await page.click(page.find(`[data-action="pp-view"][data-id="${view}"]`));

    await page.click(page.find('[data-action="pp-invite"][data-id="DE_it"]'));

    expect(['country', 'team', 'position'].map((key) => inSheet(page, `#iv-${key} span`).textContent)).toEqual(['Germany', 'IT', 'Executive']);
  });
});

describe('inviting: the sheet', () => {
  it('leaves Team to be chosen where there is more than one, and says so at the field instead of sending', async () => {
    const { page } = await app({}, { '/api/chat/invite_make': () => made(BEKZOD) });
    await page.click(headButton(page));
    await page.type(firstName(page), 'Bekzod');

    await share(page);
    const asked = [inSheet(page, '#iv-team span').textContent, inSheet(page, '#iv-position span').textContent, inSheet(page, '#iv-team-e span').textContent, calls(page, 'invite_make').length];
    await pick(page, 'team', 'IT');
    await share(page);

    expect([asked, calls(page, 'invite_make')]).toEqual([
      ['Choose a team', 'Officer', 'Choose a team', 0],
      [{ initData: 'query_id=TEST', firstName: 'Bekzod', email: '', country: 'DE', team: 'it', position: 'officer' }],
    ]);
  });

  it('sends once however often the button is pressed, shares the answered address and lists the invite', async () => {
    let answer = (_reply: Reply): void => {};
    const { page, telegram, world } = await app({ may: OWN_TEAM }, { '/api/chat/invite_make': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(headButton(page));
    await page.type(firstName(page), ' Bekzod ');

    await share(page);
    await share(page);
    world.invites = [BEKZOD];
    answer(made(BEKZOD));
    await flush();

    expect({ sent: calls(page, 'invite_make'), telegram, open: sheet(page) !== null, rows: rows(page) }).toEqual({
      sent: [{ initData: 'query_id=TEST', firstName: 'Bekzod', email: '', country: 'DE', team: 'finance-coop', position: 'officer' }],
      telegram: ['https://t.me/share/url?url=code'],
      open: false,
      rows: ['# Finance1', 'Lena Weber / Executive', 'Bekzod / Finance officer / Invited', '# IT', 'Vacant / Executive'],
    });
  });

  it.each([
    ['a full list', ok({ state: 'full' }), '20 invites are open. Withdraw one first.'],
    ['a refusal', ok({ state: 'refused' }), 'You can’t invite for this position'],
    ['a failure', { status: 500, body: null }, 'Not shared. Try again'],
  ])('keeps what was typed after %s and says it', async (_way, reply, words) => {
    const { page, telegram } = await app({ may: OWN_TEAM }, { '/api/chat/invite_make': () => reply });
    await page.click(headButton(page));
    await page.type(firstName(page), 'Bekzod');
    await page.type(inSheet(page, '#iv-email'), 'bekzod@example.org');

    await share(page);

    expect([firstName(page).value, inSheet(page, '#iv-email').value, line(page), telegram]).toEqual(['Bekzod', 'bekzod@example.org', words, []]);
  });

  it('asks for a press of its own when the answer came too late for Telegram to open the link', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let answer = (_reply: Reply): void => {};
    const { page, telegram } = await app({ may: OWN_TEAM }, { '/api/chat/invite_make': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await page.click(headButton(page));
    await page.type(firstName(page), 'Bekzod');
    await share(page);
    vi.setSystemTime(Date.now() + 8001);
    answer(made(BEKZOD));
    await flush();
    const late = [inSheet(page, 'h2').textContent, [...telegram]];

    await share(page);

    expect([late, telegram, calls(page, 'invite_make').length]).toEqual([['Link ready', []], ['https://t.me/share/url?url=code'], 1]);
  });

  it('copies the link and says so outside Telegram without a share sheet', async () => {
    const copied: string[] = [];
    const { page } = await app({ may: OWN_TEAM }, { '/api/chat/invite_make': () => made(BEKZOD) }, { navigator: { clipboard: { writeText: (words: string) => Promise.resolve(void copied.push(words)) } } });
    (globalThis as unknown as { Telegram: { WebApp: { platform: string } } }).Telegram.WebApp.platform = 'unknown';
    await page.click(headButton(page));
    await page.type(firstName(page), 'Bekzod');

    await share(page);

    expect([copied, page.doc.body.textContent.includes('Link copied')]).toEqual([['https://t.me/RaisBot?start=code'], true]);
  });
});

describe('inviting: an open invite', () => {
  it('stands grey in its team, counts as nobody and is found by the search', async () => {
    const { page } = await app({ invites: [BEKZOD] });
    const listed = rows(page);

    await page.type(page.find('input', list(page)), 'bek');

    expect([listed, rows(page)]).toEqual([
      ['# Finance1', 'Lena Weber / Executive', 'Bekzod / Finance officer / Invited', '# IT', 'Vacant / Executive'],
      ['Bekzod / Finance officer · Germany / Invited'],
    ]);
  });

  it('withdraws after one question, which Keep answers with nothing', async () => {
    const { page, world } = await app(
      { invites: [BEKZOD] },
      {
        '/api/chat/invite_withdraw': () => {
          world.invites = [];
          return ok({ state: 'withdrawn' });
        },
      },
    );
    const press = async (selector: string) => page.click(page.find(selector));
    const answer = async (selector: string) => page.click(page.find(selector, up(page, '.ta-question')[0]));
    const question = () => up(page, '.ta-question').map((node) => node.querySelector('h2')!.textContent);

    await press('[data-action="pp-invited"]');
    await press('.ivp-del');
    const asked = question();
    await answer('.mb.sec');
    const kept = calls(page, 'invite_withdraw').length;
    await press('.ivp-del');
    await answer('.mb.dang');

    expect([asked, kept, calls(page, 'invite_withdraw'), question(), page.find('.ppinvite').inert, rows(page).join()]).toEqual([
      ['Withdraw Bekzod’s invite?'],
      0,
      [{ initData: 'query_id=TEST', id: 'i1' }],
      [],
      true,
      '# Finance1,Lena Weber / Executive,# IT,Vacant / Executive',
    ]);
  });

  it.each([
    ['refused', 403],
    ['failed', 500],
  ])('says in passing that a withdrawal %s after its page was left, and leaves what is open', async (_way, status) => {
    let answer = (_reply: Reply): void => {};
    const { page } = await app({ invites: [BEKZOD, invite('i2', 'Dilnoza')] }, { '/api/chat/invite_withdraw': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    const press = async (selector: string) => page.click(page.find(selector));
    await press('[data-action="pp-invited"][data-id="i1"]');
    await press('.ivp-del');
    await page.click(page.find('.mb.dang', up(page, '.ta-question')[0]));
    await page.back();
    await page.back();
    await press('[data-action="pp-invited"][data-id="i2"]');

    answer({ status, body: null });
    await flush();

    expect([page.find('.ppinvite').inert, page.find('.ppname', page.find('.ppinvite')).textContent, page.doc.body.textContent.includes('Not withdrawn')]).toEqual([false, 'Dilnoza', true]);
  });

  it('makes a new link once per press and puts the new invite in the old one’s place', async () => {
    let answer = (_reply: Reply): void => {};
    const { page, telegram, world } = await app({ invites: [BEKZOD] }, { '/api/chat/invite_share': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    const again = () => page.click(page.find('.primary', page.find('.ppinvite')));
    await page.click(page.find('[data-action="pp-invited"]'));

    await again();
    await again();
    world.invites = [invite('i2', 'Bekzod')];
    answer(made(invite('i2', 'Bekzod')));
    await flush();

    expect([calls(page, 'invite_share'), telegram, list(page).querySelectorAll('[data-action="pp-invited"]').map((row) => row.getAttribute('data-id'))]).toEqual([
      [{ initData: 'query_id=TEST', id: 'i1' }],
      ['https://t.me/share/url?url=code'],
      ['i2'],
    ]);
  });
});
