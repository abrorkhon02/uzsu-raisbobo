import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// Files on the chat page: the real shell and module, driven through the pickers, paste and drop. Uploads run on a
// stand-in XMLHttpRequest, which a test answers when it wants to.

const MB = 1024 * 1024;

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onabort?: () => void;
  status = 0;
  responseText = '';
  request = '';
  headers: Record<string, string> = {};
  body: unknown;
  aborted = false;
  open(method: string, url: string): void {
    this.request = `${method} ${url}`;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(body: unknown): void {
    this.body = body;
    FakeXhr.sent.push(this);
  }
  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }
}

/** The answer of the upload at `at`, as text when it is not a JSON value. */
async function answer(at: number, status: number, body: unknown): Promise<void> {
  const request = FakeXhr.sent[at]!;
  request.status = status;
  request.responseText = typeof body === 'string' ? body : JSON.stringify(body);
  request.onload!();
  await flush();
}

const took = (at: number, extra: Record<string, unknown> = {}) => answer(at, 200, { fileId: `id-${at}`, kind: 'image', name: 'x', bytes: 1, ...extra });

interface Chosen {
  name: string;
  type: string;
  size: number;
}

const png = (name = 'a.png', size = MB): Chosen => ({ name, type: 'image/png', size });
const pdf = (name = 'report.pdf', size = MB): Chosen => ({ name, type: 'application/pdf', size });

const ROWS = [
  { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' },
];

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const answered = (more: Record<string, unknown> = {}): Reply =>
  ok({ question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Noted.' }, ...more });

let released: string[] = [];

async function open({ send = [], rows = ROWS, ...options }: OpenOptions & { send?: Array<Reply | Promise<Reply>>; rows?: unknown[] } = {}): Promise<Page> {
  return openPage('index.html', {
    replies: { '/api/chat/history': [ok({ rows })], '/api/chat/send': send, '/api/chat/unload': [ok({ state: 'unloaded' })] },
    ...options,
  });
}

async function choose(page: Page, ...files: Chosen[]): Promise<void> {
  const input = page.byId('pick-file');
  Object.assign(input, { files });
  fire(input, 'change');
  await flush();
}

const slotOpen = (page: Page) => page.byId('trayslot').classList.contains('on');
const chipNodes = (page: Page) => (slotOpen(page) ? page.byId('tray').querySelectorAll('.pend') : []);
/** Each chip of the tray as its name and the line under it. */
const chips = (page: Page) => chipNodes(page).map((node) => [node.querySelector('.file-n')!.textContent, node.querySelector('.file-m')!.textContent]);
const list = (page: Page): FakeElement => page.byId('msgs');
const mine = (page: Page) => list(page).querySelectorAll('.me');
const lastMine = (page: Page) => mine(page).at(-1)!;
const tiles = (node: FakeElement) => node.querySelectorAll('.fchip').map((tile) => [tile.querySelector('.file-n')!.textContent, tile.querySelector('.file-m')!.textContent]);
const words = (node: FakeElement) => node.querySelector('p')?.textContent ?? null;
const calls = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);
const sends = (page: Page) => calls(page, '/api/chat/send');
const unloaded = (page: Page) => calls(page, '/api/chat/unload').map((body) => body.fileId);
const note = (page: Page): string | null => (page.byId('note').hidden ? null : page.byId('note').textContent);
const press = (page: Page, label: string) => page.click(page.find(`[aria-label="${label}"]`));
const submit = async (page: Page, value = '') => {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
};
const thinking = (page: Page) => list(page).querySelector('.think') !== null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
  FakeXhr.sent = [];
  released = [];
  let made = 0;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${(made += 1)}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void released.push(url));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('chat files: the plus menu, paste and drop', () => {
  const items = (page: Page) => page.byId('attach').querySelectorAll('button').filter((node) => !node.hidden);

  it.each([
    ['a touch device', true, ['Photo', 'File', 'Camera']],
    ['a mouse', false, ['Photo', 'File']],
  ])('offers its choices on %s', async (_name, coarsePointer, expected) => {
    const page = await open({ coarsePointer });

    await press(page, 'Add files and photos');

    expect([page.byId('attach').hidden, items(page).map((node) => node.textContent.trim())]).toEqual([false, expected]);
  });

  it.each([
    ['Photo', 'pick-photo', false],
    ['File', 'pick-file', true],
    ['Camera', 'pick-camera', false],
  ])('opens the picker of %s', async (label, id, takesPdf) => {
    const page = await open({ coarsePointer: true });
    let opened = 0;
    Object.assign(page.byId(id), { click: () => (opened += 1) });
    await press(page, 'Add files and photos');

    await page.click(items(page).find((node) => node.textContent.trim() === label)!);

    const accepts = page.byId(id).getAttribute('accept')!.split(',');
    expect([opened, accepts.includes('image/webp'), accepts.includes('application/pdf')]).toEqual([1, true, takesPdf]);
  });

  it('moves in the menu with the arrows and closes it on Escape, back on the plus', async () => {
    const page = await open();
    const plus = page.byId('add');
    await page.click(plus);
    const first = page.doc.activeElement.textContent.trim();
    fire(page.doc.activeElement, 'keydown', { key: 'ArrowDown' });
    const second = page.doc.activeElement.textContent.trim();

    fire(page.doc.activeElement, 'keydown', { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(200);

    expect([first, second, page.byId('attach').hidden, plus.getAttribute('aria-expanded'), page.doc.activeElement === plus]).toEqual(['Photo', 'File', true, 'false', true]);
  });

  const paste = (page: Page, files: Chosen[], text: string): boolean => {
    let taken = false;
    fire(page.byId('text'), 'paste', { clipboardData: { files, getData: () => text }, preventDefault: () => (taken = true) } as never);
    return taken;
  };

  it('takes a pasted picture as an unnamed photo', async () => {
    const page = await open();

    const taken = paste(page, [png('image.png', 2 * MB)], '');
    await flush();

    expect([taken, chips(page), FakeXhr.sent[0]!.headers['x-file-name']]).toEqual([true, [['Pasted image', 'PNG · 2 MB']], '']);
  });

  it('leaves copied text that comes with a picture of itself to the field', async () => {
    const page = await open();

    const taken = paste(page, [png('image.png')], 'Quarterly numbers');
    await flush();

    expect([taken, chips(page), FakeXhr.sent.length]).toEqual([false, [], 0]);
  });

  it('takes dropped files and keeps the browser from opening them', async () => {
    const page = await open();
    const held: string[] = [];
    const drag = (type: string) => fire(list(page), type, { dataTransfer: { types: ['Files'], files: [pdf()] }, preventDefault: () => held.push(type) } as never);

    drag('dragover');
    drag('drop');
    await flush();

    expect([held, chips(page)]).toEqual([['dragover', 'drop'], [['report.pdf', 'PDF · 1 MB']]]);
  });
});

describe('chat files: the tray', () => {
  it('shows a chosen file at once with its ring and sends its bytes, then its pages and the remove button', async () => {
    const page = await open();
    const file = pdf('Plan 2026.pdf', 3.4 * MB);

    await choose(page, file);

    const request = FakeXhr.sent[0]!;
    expect([chips(page), request.request, request.body === file, request.headers]).toEqual([
      [['Plan 2026.pdf', 'PDF · 3.4 MB']],
      'POST /api/chat/upload',
      true,
      { 'content-type': 'application/octet-stream', 'x-init-data': 'query_id=TEST', 'x-file-name': 'Plan%202026.pdf' },
    ]);
    request.upload.onprogress!({ lengthComputable: true, loaded: 31, total: 50 });
    expect(page.find('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('62');

    await took(0, { kind: 'pdf', pages: 12 });

    expect([chips(page), chipNodes(page)[0]!.querySelectorAll('button').map((node) => node.getAttribute('aria-label'))]).toEqual([[['Plan 2026.pdf', 'PDF · 3.4 MB · 12 pages']], ['Remove Plan 2026.pdf']]);
  });

  it('draws a picture as a thumbnail', async () => {
    const page = await open();

    await choose(page, png());

    expect(page.find('img', page.byId('tray')).getAttribute('src')).toBe('blob:test/1');
  });

  it('aborts an upload that is cancelled and drops its chip', async () => {
    const page = await open();
    await choose(page, png());

    await press(page, 'Cancel upload of a.png');

    expect([FakeXhr.sent[0]!.aborted, chips(page), unloaded(page)]).toEqual([true, [], [undefined]]);
  });

  it('unloads a removed file by its id', async () => {
    const page = await open();
    await choose(page, png());
    await took(0);

    await press(page, 'Remove a.png');

    expect([chips(page), unloaded(page)]).toEqual([[], [undefined, 'id-0']]);
  });

  it('announces the start and the end of the uploads once each', async () => {
    const page = await open();
    const said: string[] = [];
    Object.defineProperty(page.byId('announce'), 'textContent', { set: (value: string) => said.push(value), get: () => said.at(-1) ?? '' });
    await choose(page, png('a.png'), png('b.png'));
    FakeXhr.sent[0]!.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 2 });
    await took(0);

    await took(1);

    expect([page.byId('tray').getAttribute('role'), page.byId('tray').getAttribute('aria-label'), said]).toEqual(['list', 'Files', ['Uploading 2 files', 'Upload finished']]);
  });
});

describe('chat files: sending while a file goes up', () => {
  it('shows the bubble with its ring and asks once every file has arrived, in the chosen order', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, png('a.png'), pdf('b.pdf'));

    await submit(page, 'Compare these');

    expect([sends(page), thinking(page), words(lastMine(page)), lastMine(page).querySelectorAll('[data-action="file-cancel"]').length, chips(page)]).toEqual([[], false, 'Compare these', 2, []]);
    await took(1, { kind: 'pdf' });
    expect(sends(page)).toEqual([]);
    await took(0);
    expect(sends(page).map((body) => [body.text, body.files])).toEqual([['Compare these', ['id-0', 'id-1']]]);
  });

  it('cancels the whole question when its only file is cancelled and it has no text', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, png());
    await submit(page);
    expect(mine(page)).toHaveLength(2);

    await press(page, 'Cancel upload of a.png');

    expect([mine(page).length, sends(page), FakeXhr.sent[0]!.aborted]).toEqual([1, [], true]);
  });

  it('keeps the question and sends the other file when one of two is cancelled', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, png('a.png'), png('b.png'));
    await submit(page);

    await press(page, 'Cancel upload of a.png');
    await took(1);

    expect(sends(page).map((body) => body.files)).toEqual([['id-1']]);
  });
});

describe('chat files: limits', () => {
  const rows = (page: Page) => page.byId('tray').querySelectorAll('.err').filter((node) => node.classList.contains('pend')).map((node) => node.querySelector('.file-m')!.textContent);

  it.each<[string, Chosen[], string[], number]>([
    ['an image of 5 MB', [png('a.png', 5 * MB)], [], 1],
    ['an image one byte over 5 MB', [png('a.png', 5 * MB + 1)], ['5.1 MB · limit 5 MB'], 0],
    ['a PDF of 20 MB', [pdf('a.pdf', 20 * MB)], [], 1],
    ['a PDF of 24.6 MB', [pdf('a.pdf', 24.6 * MB)], ['24.6 MB · limit 20 MB'], 0],
    ['two files of 20 MB together', [pdf('a.pdf', 15 * MB), pdf('b.pdf', 5 * MB)], [], 2],
    ['two files one byte over 20 MB together', [pdf('a.pdf', 15 * MB), pdf('b.pdf', 5 * MB + 1)], ['20.1 MB together · limit 20 MB'], 1],
    ['a sixth file', [1, 2, 3, 4, 5, 6].map((n) => png(`${n}.png`, 1024)), ['Up to 5 files at once'], 5],
    ['another type', [{ name: 'a.zip', type: 'application/zip', size: 10 }], ['Not an image or PDF'], 0],
    ['an empty file', [png('a.png', 0)], ['Empty file'], 0],
  ])('answers %s before uploading what is refused', async (_name, files, expected, uploads) => {
    const page = await open();
    expect(rows(page)).toEqual([]);

    await choose(page, ...files);

    expect([rows(page), FakeXhr.sent.length]).toEqual([expected, uploads]);
  });

  it.each([
    [{ reason: 'pages', limit: 30, pages: 31 }, 'More than 30 pages'],
    [{ reason: 'pages_unknown' }, 'Page count unreadable'],
    [{ reason: 'type' }, 'Not an image or PDF'],
    [{ reason: 'empty' }, 'Empty file'],
    [{ reason: 'count', limit: 5 }, 'Up to 5 files at once'],
    [{ reason: 'size', limit: 20 * MB, bytes: 24 * MB }, '24 MB together · limit 20 MB'],
  ])('shows the server’s refusal %o in the same row, which can be removed', async (refusal, line) => {
    const page = await open();
    await choose(page, pdf());

    await answer(0, 422, { state: 'file_refused', ...refusal });

    expect(rows(page)).toEqual([line]);
    await press(page, 'Remove report.pdf');
    expect(chips(page)).toEqual([]);
  });

  it.each([
    ['nginx’s 413 page', 413, '<html>413 Request Entity Too Large</html>', 'Couldn’t upload'],
    ['a 200 that is not JSON', 200, '<html>', 'Couldn’t upload'],
    ['no room', 503, { state: 'busy' }, 'No room right now. Try again soon'],
    ['too many uploads', 429, { state: 'rate_limited', notice: 'limit' }, 'Too many uploads. Try again later'],
  ])('shows one line for %s', async (_name, status, body, line) => {
    const page = await open();
    await choose(page, png());

    await answer(0, status, body);

    expect(rows(page)).toEqual([line]);
  });

  it('gives the question back with its files when the pages of all of them are too many', async () => {
    const page = await open({ send: [{ status: 422, body: { state: 'file_refused', reason: 'pages', limit: 30 } }] });
    await choose(page, pdf('a.pdf'), pdf('b.pdf'));
    await took(0, { kind: 'pdf' });
    await took(1, { kind: 'pdf' });

    await submit(page, 'Summarise');

    expect([mine(page).length, page.byId('text').value, chips(page).map((chip) => chip[0]), rows(page)]).toEqual([1, 'Summarise', ['a.pdf', 'b.pdf', 'These PDFs'], ['More than 30 pages']]);
  });
});

describe('chat files: after the send', () => {
  const ready = async (send: Reply[], text = 'Read it') => {
    const page = await open({ send });
    await choose(page, pdf());
    await took(0, { kind: 'pdf', pages: 2 });
    await submit(page, text);
    return page;
  };

  it('empties the tray after an answer and keeps the file on the sent bubble', async () => {
    const page = await ready([answered()]);

    expect([chips(page), tiles(lastMine(page)), words(lastMine(page))]).toEqual([[], [['report.pdf', 'PDF · 1 MB · 2 pages']], 'Read it']);
  });

  it('keeps the files on a failed message and sends them again with the same client id', async () => {
    const page = await ready([{ status: 503, body: { state: 'busy' } }, answered()]);
    expect([tiles(lastMine(page)).map((tile) => tile[0]), chips(page)]).toEqual([['report.pdf'], []]);

    await page.click(page.find('[data-action="retry"]'));

    const [first, second] = sends(page);
    expect([second!.clientId === first!.clientId, second!.files]).toEqual([true, ['id-0']]);
  });

  it('puts the files back after a fixed line and asks again with a new client id', async () => {
    const page = await ready([answered({ filesKept: true }), answered()]);
    expect(chips(page).map((chip) => chip[0])).toEqual(['report.pdf']);

    await submit(page, 'Read it');

    const [first, second] = sends(page);
    expect([second!.clientId === first!.clientId, second!.files, chips(page)]).toEqual([false, ['id-0'], []]);
  });

  it('gives the text and the files back at today’s limit', async () => {
    const page = await ready([ok({ notice: 'limit' })]);

    expect([mine(page).length, page.byId('text').value, chips(page).map((chip) => chip[0])]).toEqual([1, 'Read it', ['report.pdf']]);
  });

  it('says once that the files have to be added again when they are gone, and keeps the text', async () => {
    const page = await ready([{ status: 410, body: { state: 'files_gone' } }]);

    expect([note(page), page.byId('text').value, chips(page), mine(page).length]).toEqual(['Add your files again.', 'Read it', [], 1]);
  });

  it('goes to the details form on a 409 of the send, with the text', async () => {
    const page = await ready([{ status: 409, body: { state: 'details' } }]);

    expect([page.navigations, page.storage.get('rais.draft')?.includes('Read it')]).toEqual([['/app/details#tgWebAppData=TEST'], true]);
  });

  it.each([
    [409, { state: 'details' }, ['/app/details#tgWebAppData=TEST']],
    [403, { state: 'not_available' }, []],
  ])('handles a %i of an upload as the chat does', async (status, body, navigations) => {
    const page = await open();
    await choose(page, png());

    await answer(0, status, body);

    expect([page.navigations, page.byId('composer').hidden]).toEqual([navigations, status === 403]);
  });
});

describe('chat files: uploads of an earlier visit', () => {
  it('clears them on load, before the first upload of this one starts', async () => {
    let clear: (reply: Reply) => void = () => undefined;
    const page = await openPage('index.html', {
      replies: { '/api/chat/history': [ok({ rows: ROWS })], '/api/chat/unload': [new Promise<Reply>((done) => (clear = done))] },
    });
    await choose(page, png());
    expect([calls(page, '/api/chat/unload'), FakeXhr.sent.length]).toEqual([[{ initData: 'query_id=TEST' }], 0]);

    clear(ok());
    await flush();

    expect(FakeXhr.sent).toHaveLength(1);
  });

  it('drops a chip whose upload was cleared elsewhere', async () => {
    const page = await open();
    await choose(page, png());

    await answer(0, 410, { state: 'files_gone' });

    expect([chips(page), note(page)]).toEqual([[], null]);
  });

  it('gives a waiting question back when its upload was cleared elsewhere', async () => {
    const page = await open();
    await choose(page, png());
    await submit(page, 'Look');

    await answer(0, 410, { state: 'files_gone' });

    expect([mine(page).length, page.byId('text').value, note(page), sends(page)]).toEqual([1, 'Look', 'Add your files again.', []]);
  });
});

describe('chat files: the sent question', () => {
  const stored = (markdown: string) => [{ id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown }, ROWS[1]];

  it.each<[string, string, string[], string | null]>([
    ['lines in front of the text', '[PDF: plan.pdf]\n[image: map.png]\n[photo]\nWhat is this?', ['plan.pdf', 'map.png', 'Photo'], 'What is this?'],
    ['a line after the caption', 'My receipt\n[photo]', ['Photo'], 'My receipt'],
    ['a line between others', 'one\n[photo]\ntwo', [], 'one[photo]two'],
    ['a marker inside a line', 'see [photo] there', [], 'see [photo] there'],
    ['markup in a name', '[PDF: <b>x</b>.pdf]', ['<b>x</b>.pdf'], null],
  ])('draws %s of a stored message', async (_name, markdown, names, text) => {
    const page = await open({ rows: stored(markdown) });

    expect([tiles(mine(page)[0]!).map((tile) => tile[0]), words(mine(page)[0]!)]).toEqual([names, text]);
  });

  it('gives a message of files alone no toolbar', async () => {
    const page = await open({ rows: stored('[PDF: plan.pdf]') });

    await page.click(mine(page)[0]!);

    expect(mine(page)[0]!.querySelector('[role="toolbar"]')).toBe(null);
  });

  it('shows a sent photo with its caption', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, png());
    await took(0);

    await submit(page, 'Our stand');

    const shot = page.find('.shot', lastMine(page));
    expect([shot.getAttribute('src'), shot.getAttribute('alt'), words(lastMine(page))]).toEqual(['blob:test/1', 'a.png', 'Our stand']);
  });
});

describe('chat files: a follow-up to an answer page', () => {
  it('has no plus and takes no pasted files', async () => {
    const storage = new Map([['rais.draft', JSON.stringify({ text: 'And then?', pageId: 'abcdefgh1234', reply: null })]]);
    const page = await open({ storage });

    fire(page.byId('text'), 'paste', { clipboardData: { files: [png()], getData: () => '' } } as never);
    await flush();

    expect([page.byId('add').hidden, chips(page), FakeXhr.sent.length]).toEqual([true, [], 0]);
  });
});

describe('chat files: object URLs', () => {
  it.each<[string, (page: Page) => Promise<unknown>]>([
    ['a cancelled upload', (page) => press(page, 'Cancel upload of a.png')],
    ['a refused upload', () => answer(0, 422, { state: 'file_refused', reason: 'type' })],
    [
      'a removed file',
      async (page) => {
        await took(0);
        await press(page, 'Remove a.png');
      },
    ],
  ])('releases the picture of %s', async (_name, leave) => {
    const page = await open();
    await choose(page, png());
    expect(released).toEqual([]);

    await leave(page);

    expect(released).toEqual(['blob:test/1']);
  });

  it('keeps the picture while a sent bubble shows it', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, png());
    await took(0);

    await submit(page);

    expect(released).toEqual([]);
  });
});
