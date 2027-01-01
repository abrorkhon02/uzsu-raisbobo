import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement, type FakeEvent } from '../helpers/fakeDom';
import { flush, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
import { chat, EXEC, ok, toPeople } from '../helpers/tasksPage';

// The picture sheet of the People page: the real page over a server that answers as the picture calls do, with a canvas
// and an image decoder that stand in for the browser's. Invented people.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const person = (key: string, name: string, face: object | null, mayRemove = false) => ({ key, name, places: [{ country: 'DE', team: 'it', rank: 'officer', title: 'IT officer', since: null }], face, mayRemove });

/** The people call of a server whose faces the picture calls change. */
function server(faces: Record<string, object | null> = {}) {
  const held: Record<string, object | null> = { mk: null, lw: { avatar: 'tulip' }, ra: { avatar: 'melon' }, ...faces };
  const directory = () =>
    ok({ me: 'mk', people: [person('mk', 'Malika Karimova', held.mk!), person('lw', 'Lena Weber', held.lw!, true), person('ra', 'Rustam Aliev', held.ra!)], teams: [{ country: 'DE', team: 'it' }], vacancies: [], may: { invite: [] } });
  return { held, directory };
}

type Serve = NonNullable<OpenOptions['serve']>;

const app = async (serve: Serve = {}, world = server()): Promise<Page> => {
  return toPeople(await opened(serve, world));
};

/** The chat of Malika, who has a position, over that server. */
const opened = (serve: Serve = {}, world = server()): Promise<Page> =>
  chat({
    '/api/chat/settings': () => ok({ ...EXEC, people: true, me: { key: 'mk', role: 'IT officer, Germany', face: world.held.mk } }),
    '/api/chat/people': world.directory,
    '/api/chat/people_person': () => ok({ username: null }),
    ...serve,
  });
const toProfile = async (page: Page): Promise<Page> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
  return page;
};
/** The pictures drawn into this circle arrive and have faded in, as a browser tells. */
const landed = async (node: FakeElement): Promise<void> => {
  const image = node.querySelectorAll('img').at(-1);
  if (image === undefined) return;
  fire(image, 'load');
  fire(image, 'animationend');
  await flush();
};
const ownRow = (page: Page) => page.find('.pic', page.find('.merow'));
const ownFace = (page: Page) => page.find('.mepic', page.find('.stpage'));

/** One person's page: from UzSU through their branch and team, or from the team's page where that is open. */
const openOne = async (page: Page, key: string): Promise<void> => {
  const team = page.doc.body.querySelector('.ppv-team');
  if (team === null || team.hidden) {
    await page.click(page.find('[data-action="pp-country"][data-id="DE"]'));
    await page.click(page.find('[data-action="pp-team"][data-id="DE_it"]'));
  }
  await page.click(page.find(`[data-action="pp-person"][data-id="${key}"]`, page.find('.ppv-team')));
};
const openSheet = async (page: Page): Promise<void> => {
  await openOne(page, 'mk');
  await page.click(page.find('[data-action="pp-picture"]'));
};
const sheetOpen = (page: Page): boolean => page.doc.body.querySelectorAll('.sheet.pics').some((node) => !node.classList.contains('leaving'));
const option = (page: Page, key: string) => page.find(`.popt[data-id="${key}"]`);
const chosen = (page: Page): string[] => page.doc.body.querySelectorAll('.popt[aria-checked="true"]').map((node) => node.getAttribute('aria-label')!);
const save = (page: Page) => page.find('.primary', page.find('.sheet.pics'));
const sent = (page: Page, path: string) =>
  page.requests
    .filter((request) => request.path === path)
    .map((request) => {
      const { initData: _initData, ...fields } = request.body as Record<string, unknown>;
      return fields;
    });
/** What a circle shows: the file of its picture, or its initials. */
const circle = (node: FakeElement): string => /face-([a-z0-9-]+)\.webp/.exec(node.querySelector('img')?.getAttribute('src') ?? '')?.[1] ?? node.textContent;
/** The own picture in the list and on the own page. */
const listed = (page: Page): string => circle(page.find('.ppf', page.find('[data-action="pp-person"][data-id="mk"]', page.find('.ppv-team'))));
const portrait = (page: Page): string => circle(page.find('.ppf', page.find('.ppportrait')));
const own = (page: Page): string[] => [listed(page), portrait(page)];

interface Camera {
  /** The types the canvas writes; it answers a PNG for any other, as a browser does. */
  writes?: string[];
  /** How many bytes a file of this width weighs at this quality; without it the file names what it is. */
  weighs?: (width: number, quality: number) => number;
  width?: number;
  height?: number;
}

/** A canvas and a decoder for the chosen photo; `squares` collects what was drawn into each large picture. */
function camera(page: Page, { writes = ['image/webp', 'image/jpeg'], weighs, width = 1000, height = 500 }: Camera = {}) {
  const squares: number[][] = [];
  const made = page.doc.createElement.bind(page.doc);
  page.doc.createElement = (tag: string): FakeElement => {
    const node = made(tag);
    if (tag !== 'canvas') return node;
    const canvas = node as FakeElement & { width: number };
    return Object.assign(canvas, {
      getContext: () => ({
        fillRect: () => {},
        drawImage: (_source: unknown, ...box: number[]) => {
          if (canvas.width === 512) squares.push(box.slice(0, 4));
        },
      }),
      toBlob: (done: (blob: Blob) => void, type: string, quality: number) => {
        const wrote = writes.includes(type) ? type : 'image/png';
        done(new Blob([weighs === undefined ? `${wrote} ${canvas.width};` : new Uint8Array(weighs(canvas.width, quality))], { type: wrote }));
      },
    });
  };
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = width;
      naturalHeight = height;
      onload = (): void => {};
      set src(_address: string) {
        queueMicrotask(() => this.onload());
      }
    },
  );
  return { squares };
}

/** The upload of an own photo, which goes out as bytes and not as a call with fields. */
function uploads(reply: () => Reply | Promise<Reply>) {
  const taken: { headers: Record<string, string>; body: Blob }[] = [];
  const answered = globalThis.fetch;
  vi.stubGlobal('fetch', (url: string, init: { headers: Record<string, string>; body: unknown }) => {
    if (url !== '/api/chat/picture') return answered(url, init as RequestInit);
    taken.push({ headers: init.headers, body: init.body as Blob });
    return Promise.resolve(reply()).then(({ status, body }) => ({ status, json: () => Promise.resolve(body) }));
  });
  return taken;
}

const pick = async (page: Page): Promise<void> => {
  const input = page.find('.pfile');
  Object.assign(input, { files: [new Blob(['photo'])] });
  fire(input, 'change');
  await flush();
};
const savePhoto = async (page: Page): Promise<void> => {
  await page.click(page.find('.primary', page.find('.pcrop')));
  await flush();
};

describe('the own picture on My profile and in the menu', () => {
  it('shows a changed picture at once on My profile, in the own row and under People', async () => {
    const world = server();
    let asked = 0;
    const page = await opened(
      {
        // The read on the second opening gets no answer, so that only what the page already holds can show.
        '/api/chat/people': () => ((asked += 1) === 1 ? world.directory() : new Promise<Reply>(() => {})),
        '/api/chat/picture_avatar': (body) => ok({ state: 'saved', face: { avatar: body.avatar as string } }),
      },
      world,
    );
    await toPeople(page);
    await page.click(page.find('.mback', page.find('.ppage')));
    await toProfile(page);

    await page.click(page.find('.mechange'));
    fire(page.find('img', option(page, 'teapot')), 'load');
    await page.click(option(page, 'teapot'));
    await page.click(save(page));
    await landed(ownRow(page));
    await landed(ownFace(page));
    const here = [circle(ownRow(page)), circle(ownFace(page))];
    await page.back();
    await toPeople(page);
    await page.click(page.find('[data-action="pp-country"][data-id="DE"]'));
    await page.click(page.find('[data-action="pp-team"][data-id="DE_it"]'));

    expect([here, listed(page)]).toEqual([['teapot', 'teapot'], 'teapot']);
  });

  it('reads an own photo by the own key alone, the initials standing until it is there', async () => {
    const page = await opened({ '/api/chat/people_faces': () => ok({ faces: [{ person: 'mk', type: 'image/webp', data: btoa('small') }] }) }, server({ mk: { photo: 3 } }));
    const answered = globalThis.fetch;
    const large: unknown[] = [];
    vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
      if (url !== '/api/chat/people_photo') return answered(url, init);
      large.push((JSON.parse(init.body) as { person: string }).person);
      return Promise.resolve({ status: 200, blob: () => Promise.resolve(new Blob(['large'])) });
    });
    await flush();

    await page.click(page.byId('menubtn'));
    const before = [ownRow(page).textContent, ownRow(page).querySelectorAll('img.in').length];
    await landed(ownRow(page));
    const after = [ownRow(page).textContent, ownRow(page).querySelectorAll('img.in').length];
    await page.click(page.find('.merow'));
    await flush();

    expect({ before, after, small: sent(page, '/api/chat/people_faces'), large }).toEqual({ before: ['L', 0], after: ['', 1], small: [{ people: ['mk'] }], large: ['mk'] });
  });

  it('keeps the large photo on My profile when it fades in together with the small one', async () => {
    const page = await opened({ '/api/chat/people_faces': () => ok({ faces: [{ person: 'mk', type: 'image/webp', data: btoa('small') }] }) }, server({ mk: { photo: 3 } }));
    const answered = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: { body: string }) => (url === '/api/chat/people_photo' ? Promise.resolve({ status: 200, blob: () => Promise.resolve(new Blob(['large'])) }) : answered(url, init)));
    await flush();
    await toProfile(page);
    await flush();
    const [small, large] = ownFace(page).querySelectorAll('img');

    // Both arrive before either fade has ended, and the two ends are told in the order the fades began.
    fire(small!, 'load');
    fire(large!, 'load');
    fire(small!, 'animationend');
    fire(large!, 'animationend');

    expect([ownFace(page).querySelectorAll('img').map((image) => image === large), ownFace(page).textContent]).toEqual([[true], '']);
  });

  const SMALL = () => ok({ faces: [{ person: 'mk', type: 'image/webp', data: btoa('small') }] });

  it('asks once for a photo that is still on its way, also when My profile opens', async () => {
    const page = await opened({ '/api/chat/people_faces': () => new Promise<Reply>(() => {}) }, server({ mk: { photo: 3 } }));
    await flush();

    await toProfile(page);

    expect(sent(page, '/api/chat/people_faces')).toEqual([{ people: ['mk'] }]);
  });

  it('asks again at the next opening of the menu for a photo that did not come', async () => {
    let up = false;
    const page = await opened({ '/api/chat/people_faces': () => (up ? SMALL() : { status: 0, body: null }) }, server({ mk: { photo: 3 } }));
    await flush();
    up = true;

    await page.click(page.byId('menubtn'));
    await flush();
    await landed(ownRow(page));

    expect([ownRow(page).textContent, ownRow(page).querySelectorAll('img').length]).toEqual(['', 1]);
  });

  it('draws again a picture that did not load, at the next opening of the menu', async () => {
    const page = await opened({ '/api/chat/people_faces': SMALL }, server({ mk: { photo: 3 } }));
    await flush();
    await page.click(page.byId('menubtn'));
    fire(page.find('img', ownRow(page)), 'error');
    await page.click(page.byId('navscrim'));

    await page.click(page.byId('menubtn'));

    expect(ownRow(page).querySelectorAll('img').length).toBe(1);
  });

  it('releases the addresses of a photo once another picture took its place', async () => {
    const released: string[] = [];
    let made = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${(made += 1)}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void released.push(url));
    const world = server({ mk: { photo: 3 } });
    const page = await opened({ '/api/chat/people_faces': SMALL, '/api/chat/picture_avatar': () => ok({ state: 'saved', face: { avatar: 'teapot' } }) }, world);
    await flush();
    await toProfile(page);
    const before = [...released];

    await page.click(page.find('.mechange'));
    await page.click(option(page, 'teapot'));
    await page.click(save(page));

    expect([before, released]).toEqual([[], ['blob:test/1']]);
    vi.restoreAllMocks();
  });

  it('gives somebody without a position no camera button and an empty line that keeps its room, and asks for no picture', async () => {
    const page = await opened({ '/api/chat/settings': () => ok(EXEC) });

    await toProfile(page);

    expect({
      head: page.find('.metop').children.filter((node) => !node.hidden).map((node) => node.textContent),
      camera: page.doc.body.querySelectorAll('[aria-label="Change picture"]').length,
      asked: page.requests.filter(({ path }) => /people|picture/.test(path)),
    }).toEqual({ head: ['L', 'Lena', ''], camera: 0, asked: [] });
  });
});

describe('the picture sheet', () => {
  it('saves the chosen avatar by its key and shows it in the list and on the own page', async () => {
    const world = server();
    const page = await app(
      {
        '/api/chat/picture_avatar': (body) => {
          world.held.mk = { avatar: body.avatar as string };
          return ok({ state: 'saved', face: world.held.mk });
        },
      },
      world,
    );
    await openSheet(page);
    fire(page.find('img', option(page, 'teapot')), 'load');

    await page.click(option(page, 'teapot'));
    await page.click(save(page));
    await landed(ownRow(page));

    expect([sent(page, '/api/chat/picture_avatar'), own(page), circle(ownRow(page)), sheetOpen(page)]).toEqual([[{ avatar: 'teapot' }], ['teapot', 'teapot'], 'teapot', false]);
  });

  it('keeps the chosen avatar after a save that failed and sends it again', async () => {
    let up = false;
    const page = await app({ '/api/chat/picture_avatar': () => (up ? ok({ state: 'saved', face: { avatar: 'teapot' } }) : { status: 0, body: null }) });
    await openSheet(page);
    await page.click(option(page, 'teapot'));

    await page.click(save(page));
    const failed = [sheetOpen(page), chosen(page), page.find('.pline').textContent];
    up = true;
    await page.click(save(page));

    expect([failed, sent(page, '/api/chat/picture_avatar'), sheetOpen(page)]).toEqual([[true, ['Teapot'], 'Couldn’t save. Try again'], [{ avatar: 'teapot' }, { avatar: 'teapot' }], false]);
  });

  /** The page after `reply` came to a call whose sheet was closed meanwhile, with a newer sheet open. */
  const reopened = async (what: string, reply: Reply) => {
    let answer = (): void => {};
    const late = () => new Promise<Reply>((resolve) => (answer = () => resolve(reply)));
    const page = await app({ '/api/chat/picture_avatar': late, '/api/chat/picture_remove': late }, server({ mk: { avatar: 'bread' } }));
    camera(page);
    uploads(late);
    await openSheet(page);
    if (what === 'a photo') {
      await pick(page);
      await savePhoto(page);
      await page.back();
    } else if (what === 'an avatar') {
      await page.click(option(page, 'teapot'));
      await page.click(save(page));
    } else await page.click(page.find('.premove'));
    await page.back();
    await page.click(page.find('[data-action="pp-picture"]'));

    answer();
    await flush();
    return { page, newer: () => page.doc.body.querySelectorAll('.sheet.pics').find((node) => !node.classList.contains('leaving'))! };
  };

  it.each([
    ['an avatar', 'Couldn’t save. Try again'],
    ['a photo', 'Couldn’t save. Try again'],
    ['a removal', 'Couldn’t remove. Try again'],
  ])('says the late failure of %s on the page, not in the sheet opened since', async (what, words) => {
    const { page, newer } = await reopened(what, { status: 0, body: null });

    expect([page.find('.pline', newer()).textContent, page.byId('toastw').textContent]).toEqual(['', words]);
  });

  it.each([
    ['a photo', { state: 'saved', face: { photo: 2 } }],
    ['an avatar', { state: 'saved', face: { avatar: 'teapot' } }],
    ['the removal', { state: 'removed' }],
  ])('leaves the sheet opened since open after the late success of %s', async (what, body) => {
    const { page, newer } = await reopened(what, ok(body));

    expect([sheetOpen(page), newer()?.querySelector('.pline')?.textContent]).toEqual([true, '']);
  });

  it('sends one save however often Save is pressed while it is on its way', async () => {
    const page = await app({ '/api/chat/picture_avatar': () => new Promise<Reply>(() => {}) });
    await openSheet(page);
    await page.click(option(page, 'teapot'));

    // As two presses that both got through, before the button was disabled.
    fire(save(page), 'click');
    fire(save(page), 'click');
    await flush();

    expect(sent(page, '/api/chat/picture_avatar')).toEqual([{ avatar: 'teapot' }]);
  });

  it('removes the own picture at once, naming nobody', async () => {
    const world = server({ mk: { avatar: 'bread' } });
    const page = await app(
      {
        '/api/chat/picture_remove': () => {
          world.held.mk = null;
          return ok({ state: 'removed' });
        },
      },
      world,
    );
    await openSheet(page);

    await page.click(page.find('.premove'));

    expect([sent(page, '/api/chat/picture_remove'), own(page), sheetOpen(page)]).toEqual([[{}], ['MK', 'MK'], false]);
  });

  it('removes another person’s picture by their key, only where the page may and only after the question, on their own page', async () => {
    const world = server();
    const page = await app(
      {
        '/api/chat/picture_remove': () => {
          world.held.lw = null;
          return ok({ state: 'removed' });
        },
      },
      world,
    );
    await openOne(page, 'ra');
    const offeredForRustam = page.doc.body.querySelector('[data-action="pp-remove"]') !== null;
    await page.back();
    await openOne(page, 'lw');
    const button = (words: string) => page.doc.body.querySelectorAll('.ta-ask .mb').filter((node) => node.textContent === words).at(-1)!;

    await page.click(page.find('[data-action="pp-remove"]'));
    await page.click(button('Keep'));
    const afterKeep = sent(page, '/api/chat/picture_remove');
    await page.click(page.find('[data-action="pp-remove"]'));
    await page.click(button('Remove'));

    // The button that asked is gone with the picture; the focus stays with the person, on the way back.
    const focus = page.doc.activeElement.textContent;
    expect([offeredForRustam, afterKeep, sent(page, '/api/chat/picture_remove'), portrait(page), focus]).toEqual([false, [], [{ person: 'lw' }], 'LW', 'IT']);
  });

  it('sends JPEG where the canvas writes no WebP', async () => {
    const page = await app();
    camera(page, { writes: ['image/jpeg'] });
    const taken = uploads(() => ok({ state: 'saved', face: { photo: 1 } }));
    await openSheet(page);
    await pick(page);

    await savePhoto(page);

    expect([await taken[0]!.body.text(), taken[0]!.headers['x-thumb-bytes']]).toEqual(['image/jpeg 512;image/jpeg 128;', '15']);
  });

  it('steps the quality down until the photo holds 200 KB and the small one 20 KB', async () => {
    const page = await app();
    // At 0.65 the large one first fits, at 0.45 the small one.
    camera(page, { weighs: (width, quality) => Math.round(quality * (width === 512 ? 300_000 : 40_000)) });
    const taken = uploads(() => ok({ state: 'saved', face: { photo: 1 } }));
    await openSheet(page);
    await pick(page);

    await savePhoto(page);

    expect([taken[0]!.body.size, taken[0]!.headers['x-thumb-bytes']]).toEqual([195_000 + 18_000, '18000']);
  });

  it('never saves an empty edge, however far the photo is dragged or zoomed out', async () => {
    const page = await app();
    const { squares } = camera(page, { width: 1000, height: 500 });
    // Refused each time, so that the photo stays for the next move.
    uploads(() => ({ status: 500, body: null }));
    await openSheet(page);
    await pick(page);
    page.find('.pcrop-hole').offsetWidth = 200;
    const stage = page.find('.pcrop-stage');
    const pointer = (type: string, at: number) => fire(stage, type, { pointerId: 1, clientX: at, clientY: at } as Partial<FakeEvent>);
    const drag = (by: number) => {
      pointer('pointerdown', 0);
      pointer('pointermove', by);
      pointer('pointerup', by);
    };
    const saved = async (): Promise<number[]> => {
      await savePhoto(page);
      return squares.at(-1)!;
    };

    drag(5000);
    const rightAndDown = await saved();
    drag(-5000);
    const leftAndUp = await saved();
    fire(stage, 'wheel', { deltaY: 5000, clientX: 0, clientY: 0 });
    const wheeledOut = await saved();
    const slider = page.find('input[type="range"]', page.find('.pcrop'));
    slider.value = '2';
    fire(slider, 'input');
    drag(-5000);
    const zoomedInTheCorner = await saved();
    for (let press = 0; press < 5; press += 1) await page.click(page.find('[aria-label="Smaller"]'));

    expect([rightAndDown, leftAndUp, wheeledOut, zoomedInTheCorner, await saved()]).toEqual([
      [0, 0, 500, 500],
      [500, 0, 500, 500],
      [500, 0, 500, 500],
      [750, 250, 250, 250],
      [500, 0, 500, 500],
    ]);
  });
});
