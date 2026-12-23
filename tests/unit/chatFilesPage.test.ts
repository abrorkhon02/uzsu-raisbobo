import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
import { PACKAGE_FORMATS, REFUSED_ENDINGS, TEXT_FORMATS } from '../../src/files/names';

// Files on the chat page: the real shell and module, driven through the pickers, paste and drop. Uploads run on a
// stand-in XMLHttpRequest, which a test answers when it wants to.

const MB = 1024 * 1024;

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onabort?: () => void;
  onerror?: () => void;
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

/** The connection of the upload at `at` breaks. */
async function lose(at: number): Promise<void> {
  FakeXhr.sent[at]!.onerror!();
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

const UNLOADED = ok({ state: 'unloaded' });

/** The first unload is the one the page makes on load. */
async function open({ send = [], rows = ROWS, unload = [UNLOADED], ...options }: OpenOptions & { send?: Array<Reply | Promise<Reply>>; unload?: Array<Reply | Promise<Reply>>; rows?: unknown[] } = {}): Promise<Page> {
  return openPage('index.html', {
    replies: { '/api/chat/history': [ok({ rows })], '/api/chat/send': send, '/api/chat/unload': unload },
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
  let named = 0;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  // The page's own file ids, in the order the files were chosen.
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => `id-${(named += 1) - 1}` as `${string}-${string}-${string}-${string}-${string}`);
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
    ['a touch device', true, ['Photo', 'File', 'Camera', 'Skills', 'Add a page']],
    ['a mouse', false, ['Photo', 'File', 'Skills', 'Add a page']],
  ])('offers its choices on %s', async (_name, coarsePointer, expected) => {
    const page = await open({ coarsePointer });

    await press(page, 'Add files and photos');

    expect([page.byId('attach').hidden, items(page).map((node) => node.textContent.trim())]).toEqual([false, expected]);
  });

  it.each([
    ['Photo', 'pick-photo', false],
    ['File', 'pick-file', true],
    ['Camera', 'pick-camera', false],
  ])('opens the picker of %s', async (label, id, takesDocuments) => {
    const page = await open({ coarsePointer: true });
    let opened = 0;
    Object.assign(page.byId(id), { click: () => (opened += 1) });
    await press(page, 'Add files and photos');

    await page.click(items(page).find((node) => node.textContent.trim() === label)!);

    const accepts = page.byId(id).getAttribute('accept')!.split(',');
    expect([opened, accepts.includes('image/webp'), accepts.includes('application/pdf'), accepts.includes('.xlsx')]).toEqual([1, true, takesDocuments, takesDocuments]);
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

  it.each([
    ['an item', false],
    ['the plus', true],
  ])('closes on Tab from %s at once, with the focus on the plus for the browser to move on from', async (_name, onPlus) => {
    const page = await open();
    const plus = page.byId('add');
    await page.click(plus);
    if (onPlus) plus.focus();

    fire(page.doc.activeElement, 'keydown', { key: 'Tab' });

    expect([plus.getAttribute('aria-expanded'), page.doc.activeElement === plus]).toEqual(['false', true]);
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

describe('chat files: files read into text', () => {
  const chosen = (name: string, type = ''): Chosen => ({ name, type, size: 240 * 1024 });

  const serverRead = [...TEXT_FORMATS, ...PACKAGE_FORMATS];

  it('knows the endings the server reads, each as the same format', async () => {
    const module = '../../site/chat/assets/files.js';
    const onPage = (await import(module)) as { TEXT_FORMATS: Map<string, string> };

    expect(Object.fromEntries(onPage.TEXT_FORMATS)).toEqual(Object.fromEntries(serverRead));
  });

  it('offers HEIC and exactly the endings the server reads into text in the file picker', async () => {
    const page = await open();

    const endings = page.byId('pick-file').getAttribute('accept')!.split(',').filter((entry) => entry.startsWith('.'));

    expect(endings.sort()).toEqual(['.heic', '.heif', ...serverRead.map(([ending]) => `.${ending}`)].sort());
  });

  const LINES: Record<string, string> = {
    type: 'Can’t read this kind of file',
    old_office: 'Old or locked. Save as a PDF',
    apple: 'Export it as a PDF',
    macros: 'Has macros. Save as a PDF',
    secret: 'Key files are never read',
  };
  /** Refused by the server as of no readable type; the page has a line of its own for them. */
  const ARCHIVES = ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'dmg', 'jar'];

  it.each([...REFUSED_ENDINGS])('keeps a .%s file on the device, as the server never reads it', async (ending, reason) => {
    const page = await open();

    await choose(page, chosen(`a.${ending}`));

    expect([chips(page), FakeXhr.sent.length]).toEqual([[[`a.${ending}`, ARCHIVES.includes(ending) ? 'Can’t open archives' : LINES[reason]!]], 0]);
  });

  it.each([
    ['a workbook', chosen('members.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'XLSX · 0.2 MB'],
    ['a CSV that the browser takes for Excel', chosen('list.csv', 'application/vnd.ms-excel'), 'CSV · 0.2 MB'],
    ['a document without a type', chosen('PLAN.DOCX'), 'DOCX · 0.2 MB'],
    ['a page with the short ending', chosen('page.htm', 'text/html'), 'HTML · 0.2 MB'],
  ])('takes %s by its ending and shows it as a PDF is shown', async (_name, file, line) => {
    const page = await open();

    await choose(page, file, pdf());

    expect(chips(page)[0]).toEqual([file.name, line]);
    expect(FakeXhr.sent[0]!.headers['x-file-name']).toBe(file.name);
    await answer(0, 200, { fileId: 'id-0', kind: 'text', name: file.name, bytes: 1 });
    await took(1, { kind: 'pdf' });
    const [icon, pdfIcon] = chipNodes(page).map((node) => node.querySelector('use')!.getAttribute('href'));
    expect(icon).toBe(pdfIcon);
  });

  it('shows the format the server found', async () => {
    const page = await open();
    await choose(page, chosen('notes.rtf'));

    await answer(0, 200, { fileId: 'id-0', kind: 'text', name: 'notes.rtf', bytes: 1, format: 'TXT' });

    expect(chips(page)).toEqual([['notes.rtf', 'TXT · 0.2 MB']]);
  });

  it.each([
    ['report.doc', 'application/msword', 'Old or locked. Save as a PDF'],
    ['budget.xlsm', '', 'Has macros. Save as a PDF'],
    ['plan.pages', '', 'Export it as a PDF'],
    ['talk.key', 'application/vnd.apple.keynote', 'Export it as a PDF'],
    ['server.key', '', 'Key files are never read'],
    ['.env.txt', 'text/plain', 'Key files are never read'],
    ['photos.zip', 'application/zip', 'Can’t open archives'],
    ['setup.exe', '', 'Can’t read this kind of file'],
    ['clip.avif', 'image/avif', 'Can’t read this kind of file'],
  ])('refuses %s of type "%s" without sending it', async (name, type, line) => {
    const page = await open();

    await choose(page, chosen(name, type));

    expect([chips(page), FakeXhr.sent.length]).toEqual([[[name, line]], 0]);
  });
});

describe('chat files: HEIC photos', () => {
  const heic = (name = 'IMG_1.HEIC', type = 'image/heic', size = 3 * MB): Chosen => ({ name, type, size });
  /** Whether this browser draws HEIC; called once per photo it is asked about, with what decides it. */
  function browser(decode: () => Promise<void>): void {
    vi.stubGlobal('Image', class {
      src = '';
      decode = decode;
    });
  }
  const pictures = (page: Page) => page.byId('tray').querySelectorAll('img').map((node) => node.getAttribute('src'));

  it.each([
    ['with its type', heic()],
    ['without a type, as many browsers give it', heic('IMG_1.HEIC', '')],
    ['with the longer ending', heic('IMG_1.heif', 'image/heif')],
  ])('go up %s and stay a tile where the browser cannot draw them', async (_name, file) => {
    browser(() => Promise.reject(new Error('cannot be decoded')));
    const page = await open();

    await choose(page, file);

    expect([chips(page), FakeXhr.sent.length, pictures(page), released]).toEqual([[[file.name, 'HEIC · 3 MB']], 1, [], ['blob:test/1']]);
  });

  it('are shown as a picture where the browser draws them', async () => {
    browser(() => Promise.resolve());
    const page = await open();

    await choose(page, heic());

    expect([chips(page), pictures(page), released]).toEqual([[['IMG_1.HEIC', 'HEIC · 3 MB']], ['blob:test/1'], []]);
  });

  it('are shown in the bubble of a question that was sent before the browser had drawn them', async () => {
    let drawn = (): void => undefined;
    browser(() => new Promise((resolve) => (drawn = resolve)));
    const page = await open({ send: [new Promise(() => undefined)] });
    const shots = () => lastMine(page).querySelectorAll('img').map((node) => node.getAttribute('src'));
    await choose(page, heic());
    await took(0);
    await submit(page, 'What is it?');
    const before = [tiles(lastMine(page)), shots()];

    drawn();
    await flush();

    expect([before, tiles(lastMine(page)), shots(), released]).toEqual([[[['IMG_1.HEIC', 'HEIC · 3 MB']], []], [], ['blob:test/1'], []]);
  });

  it('do not come back when they were removed before the browser had drawn them', async () => {
    let drawn = (): void => undefined;
    browser(() => new Promise((resolve) => (drawn = resolve)));
    const page = await open();
    await choose(page, heic());
    await press(page, 'Cancel upload of IMG_1.HEIC');

    drawn();
    await flush();

    expect([chips(page), released]).toEqual([[], ['blob:test/1']]);
  });

  it('let go of the picture when the server refused them before the browser had drawn them', async () => {
    let drawn = (): void => undefined;
    browser(() => new Promise((resolve) => (drawn = resolve)));
    const page = await open();
    await choose(page, heic());
    await answer(0, 422, { state: 'file_refused', reason: 'type', bytes: 1 });

    drawn();
    await flush();

    expect([chips(page), pictures(page), released]).toEqual([[['IMG_1.HEIC', 'Can’t read this kind of file']], [], ['blob:test/1']]);
  });

  it('may have exactly 20 MB, and one of a byte more stays on the device', async () => {
    browser(() => Promise.reject(new Error('cannot be decoded')));
    const page = await open();

    await choose(page, heic('a.heic', 'image/heic', 20 * MB));
    await press(page, 'Cancel upload of a.heic');
    await choose(page, heic('b.heic', 'image/heic', 20 * MB + 1));

    expect([FakeXhr.sent.length, chips(page)]).toEqual([1, [['b.heic', '20.1 MB · limit 20 MB']]]);
  });

  it('are taken when they are pasted or dropped', async () => {
    browser(() => Promise.reject(new Error('cannot be decoded')));
    const page = await open();

    fire(page.byId('text'), 'paste', { clipboardData: { files: [heic('a.heic')], getData: () => '' } } as never);
    await flush();
    fire(list(page), 'drop', { dataTransfer: { types: ['Files'], files: [heic('b.heic')] } } as never);
    await flush();

    expect(chips(page)).toEqual([['a.heic', 'HEIC · 3 MB'], ['b.heic', 'HEIC · 3 MB']]);
  });

  it('are offered by the file picker and not by the photo picker or the camera, where the phone converts them', async () => {
    const page = await open();

    const offers = ['pick-file', 'pick-photo', 'pick-camera'].map((id) => page.byId(id).getAttribute('accept')!.includes('heic'));

    expect(offers).toEqual([true, false, false]);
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
      { 'content-type': 'application/octet-stream', 'x-init-data': 'query_id=TEST', 'x-file-id': 'id-0', 'x-file-name': 'Plan%202026.pdf' },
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

  it('aborts and unloads an upload that is cancelled and drops its chip', async () => {
    const page = await open();
    await choose(page, png());

    await press(page, 'Cancel upload of a.png');

    expect([FakeXhr.sent[0]!.aborted, chips(page), unloaded(page)]).toEqual([true, [], [undefined, 'id-0']]);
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

describe('chat files: room on the server', () => {
  /** A reply that comes when the test wants it to. */
  const later = () => {
    let give: (reply: Reply) => void = () => undefined;
    const reply = new Promise<Reply>((done) => (give = done));
    return { reply, give: async (value: Reply) => (give(value), flush()) };
  };

  it.each<[string, () => Promise<void>]>([
    ['whose connection broke', () => lose(0)],
    ['answered with something else than JSON', () => answer(0, 502, '<html>')],
  ])('unloads an upload %s, and the same file goes up again under a new id once that is done', async (_name, end) => {
    const freed = later();
    const page = await open({ unload: [UNLOADED, freed.reply] });
    await choose(page, png());

    await end();

    expect([chips(page), unloaded(page)]).toEqual([[['a.png', 'Couldn’t upload']], [undefined, 'id-0']]);
    await choose(page, png());
    expect(FakeXhr.sent).toHaveLength(1);
    await freed.give(UNLOADED);
    expect(FakeXhr.sent.map((request) => request.headers['x-file-id'])).toEqual(['id-0', 'id-1']);
  });

  it('leaves an upload alone that the server refused with an answer', async () => {
    const page = await open();
    await choose(page, png());

    await answer(0, 503, { state: 'busy' });

    expect(unloaded(page)).toEqual([undefined]);
  });

  it('unloads again before the next upload when the first unload failed too', async () => {
    const second = later();
    const page = await open({ unload: [UNLOADED, { status: 0, body: null }, second.reply] });
    await choose(page, png());
    await lose(0);
    expect(unloaded(page)).toEqual([undefined, 'id-0']);

    await choose(page, png('b.png'), png('c.png'));

    expect([unloaded(page), FakeXhr.sent.length]).toEqual([[undefined, 'id-0', 'id-0'], 1]);
    await second.give(UNLOADED);
    expect(FakeXhr.sent).toHaveLength(3);
    await took(1);
    await choose(page, png('d.png'));
    expect(unloaded(page)).toEqual([undefined, 'id-0', 'id-0']);
  });

  it('starts the next upload only once a removed file is gone from the server', async () => {
    const freed = later();
    const page = await open({ unload: [UNLOADED, freed.reply] });
    await choose(page, pdf('a.pdf', 20 * MB));
    await took(0, { kind: 'pdf' });
    await press(page, 'Remove a.pdf');

    await choose(page, pdf('b.pdf', 20 * MB));

    expect(FakeXhr.sent).toHaveLength(1);
    await freed.give(UNLOADED);
    expect(FakeXhr.sent).toHaveLength(2);
  });
});

describe('chat files: an unload that gets no answer', () => {
  it('lets the next upload start after five seconds, and after five more for the second try', async () => {
    const page = await open({ unload: [UNLOADED, new Promise<Reply>(() => undefined)] });
    await choose(page, png('a.png'));
    await took(0);
    await press(page, 'Remove a.png');
    await choose(page, png('b.png'));

    await vi.advanceTimersByTimeAsync(4999);
    expect(unloaded(page)).toEqual([undefined, 'id-0']);
    await vi.advanceTimersByTimeAsync(1);
    expect([unloaded(page), FakeXhr.sent.length]).toEqual([[undefined, 'id-0', 'id-0'], 1]);
    await vi.advanceTimersByTimeAsync(5000);

    expect(FakeXhr.sent).toHaveLength(2);
  });
});

describe('chat files: a webview without randomUUID', () => {
  it('names an upload with a version 4 UUID built from random bytes', async () => {
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(0xff) });
    const page = await open();

    await choose(page, png());

    expect(FakeXhr.sent[0]!.headers['x-file-id']).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });
});

describe('chat files: a question that waits for its files', () => {
  const draft = (page: Page) => (page.storage.has('rais.draft') ? (JSON.parse(page.storage.get('rais.draft')!) as unknown) : null);
  const waits = async (value: string, files: Chosen[], options: Parameters<typeof open>[0] = {}) => {
    const page = await open(options);
    await choose(page, ...files);
    await submit(page, value);
    return page;
  };

  it('is kept as the draft with its reply, and a reload of the chat has it in the field', async () => {
    const page = await open({ send: [new Promise<Reply>(() => undefined)] });
    await page.click(page.find('[data-action="reply"]', list(page)));
    await choose(page, png());
    await submit(page, 'What is this?');

    const reply = { messageId: 2, quote: 'Your line manager approves it.' };
    expect(draft(page)).toMatchObject({ text: 'What is this?', reply, pageId: null });
    const again = await open({ storage: new Map(page.storage) });
    expect([again.byId('text').value, again.byId('reply').textContent.includes('Your line manager approves it.')]).toEqual(['What is this?', true]);
  });

  it('is no draft any more once its send starts', async () => {
    const page = await waits('What is this?', [png()], { send: [new Promise<Reply>(() => undefined)] });
    expect(draft(page)).toMatchObject({ text: 'What is this?' });

    await took(0);

    expect([sends(page).length, draft(page)]).toEqual([1, null]);
  });

  it('comes back with its files when one is refused, the refused one with its line', async () => {
    const page = await waits('Compare these', [png('a.png'), pdf('b.pdf')]);
    await took(0);

    await answer(1, 422, { state: 'file_refused', reason: 'pages', limit: 30, pages: 31 });

    expect([mine(page).length, page.byId('text').value, chips(page), sends(page), draft(page)]).toEqual([
      1,
      'Compare these',
      [
        ['a.png', 'PNG · 1 MB'],
        ['b.pdf', 'More than 30 pages'],
      ],
      [],
      null,
    ]);
  });

  it('goes to the details form with its text when its upload answers 409', async () => {
    const page = await waits('Compare these', [png()]);

    await answer(0, 409, { state: 'details' });

    expect([page.navigations, draft(page), sends(page)]).toEqual([['/app/details#tgWebAppData=TEST'], { text: 'Compare these', reply: null, pageId: null }, []]);
  });

  it('keeps its text beside the typed one when the upload of a later file answers 409', async () => {
    const page = await waits('Compare these', [png('a.png')]);
    await choose(page, png('b.png'));
    await page.type(page.byId('text'), 'And one more');

    await answer(1, 409, { state: 'details' });

    expect([page.navigations, draft(page)]).toEqual([['/app/details#tgWebAppData=TEST'], { text: 'Compare these\nAnd one more', reply: null, pageId: null }]);
  });

  // 4000 characters are the most a question holds, the line break between the two texts included.
  it.each([
    [3995, 'comes back to the field', [1, 4000], []],
    [3996, 'stays as a failed message', [2, 3996], ['Summ']],
  ])('with %i characters typed since %s when its file is refused', async (typed, _name, expected, failed) => {
    const page = await waits('Summ', [png('a.png'), png('b.png')], { send: [answered()] });
    await page.type(page.byId('text'), 'x'.repeat(typed));
    await took(0);

    await answer(1, 422, { state: 'file_refused', reason: 'type' });

    expect([mine(page).length, page.byId('text').value.length]).toEqual(expected);
    expect(list(page).querySelectorAll('.mw').map((node) => words(node))).toEqual(failed);
    expect(chips(page).map((chip) => chip[0])).toEqual(['a.png', 'b.png']);
  });

  it('is sent with the files of the tray when it stayed as a failed message and is tried again', async () => {
    const page = await waits('Summ', [png('a.png'), png('b.png')], { send: [answered()] });
    await page.type(page.byId('text'), 'x'.repeat(4000));
    await took(0);
    await answer(1, 422, { state: 'file_refused', reason: 'type' });

    await page.click(page.find('[data-action="retry"]'));

    expect([sends(page).map((body) => [body.text, body.files]), page.byId('text').value.length, chips(page).map((chip) => chip[0])]).toEqual([[['Summ', ['id-0']]], 4000, ['b.png']]);
  });

  /** "Summ" stands unsent with a.png in the tray, below a field that had no room for its text. */
  const besideText = async (send: Reply[]) => {
    const page = await waits('Summ', [png('a.png'), png('b.png')], { send });
    await page.type(page.byId('text'), 'x'.repeat(4000));
    await took(0);
    await answer(1, 422, { state: 'file_refused', reason: 'type' });
    return page;
  };

  it('keeps its files from the next question, and sends them by Try again', async () => {
    const page = await besideText([answered(), answered()]);

    await submit(page, 'Something else');
    const between = chips(page).map((chip) => chip[0]);
    await page.click(page.find('[data-action="retry"]'));

    expect(sends(page).map((body) => [body.text, body.files])).toEqual([['Something else', undefined], ['Summ', ['id-0']]]);
    expect([between, chips(page)]).toEqual([['a.png'], []]);
  });

  it('leaves Send off beside an empty field when all files of the tray are its own', async () => {
    const page = await besideText([answered()]);
    const on = () => page.byId('go').classList.contains('on');
    const typed = on();

    await page.type(page.byId('text'), '');

    expect([typed, on()]).toEqual([true, false]);
  });

  it('stays as a failed message at today’s limit when the field has no room for it', async () => {
    let limit: (reply: Reply) => void = () => undefined;
    const page = await waits('Summ', [png()], { send: [new Promise<Reply>((done) => (limit = done))] });
    await took(0);
    await page.type(page.byId('text'), 'x'.repeat(4000));

    limit(ok({ notice: 'limit' }));
    await flush();

    expect([list(page).querySelectorAll('.mw').map((node) => words(node)), chips(page).map((chip) => chip[0]), page.byId('text').value.length]).toEqual([['Summ'], ['a.png'], 4000]);
  });
});

describe('chat files: focus on a question that waits for its files', () => {
  const field = (page: Page) => page.doc.activeElement === page.byId('text');
  const cancel = async (page: Page, name: string) => {
    const button = page.find(`[aria-label="Cancel upload of ${name}"]`, list(page));
    button.focus();
    await page.click(button);
  };

  it.each([
    ['its bubble', () => undefined],
    ['its cancel button', (page: Page) => page.find('[data-action="file-cancel"]', list(page))],
  ])('goes to the field when the question is withdrawn with the focus on %s', async (_name, inside) => {
    const page = await open();
    await choose(page, png());
    await submit(page, 'Look');
    (inside(page) ?? lastMine(page)).focus();
    expect(field(page)).toBe(false);

    await answer(0, 422, { state: 'file_refused', reason: 'type' });

    expect([mine(page).length, field(page)]).toEqual([1, true]);
  });

  it('goes to the field when cancelling the only file takes the question away', async () => {
    const page = await open();
    await choose(page, png());
    await submit(page);

    await cancel(page, 'a.png');

    expect([mine(page).length, field(page)]).toEqual([1, true]);
  });

  it.each([
    ['still goes up', false],
    ['has arrived', true],
  ])('goes to the bubble when one of two files is cancelled and the other %s, and stays there after the answer', async (_name, arrived) => {
    let reply: (value: Reply) => void = () => undefined;
    const page = await open({ send: [new Promise<Reply>((done) => (reply = done))] });
    await choose(page, png('a.png'), png('b.png'));
    await submit(page, 'Look');
    if (arrived) await took(1);

    await cancel(page, 'a.png');
    const during = page.doc.activeElement === lastMine(page);
    if (!arrived) await took(1);
    reply(answered());
    await flush();

    expect([during, page.doc.activeElement === lastMine(page), lastMine(page).dataset.id]).toEqual([true, true, '20']);
  });

  it('goes to Retry when the question fails', async () => {
    const page = await open({ send: [{ status: 500, body: null }] });
    await choose(page, png('a.png'), png('b.png'));
    await submit(page, 'Look');
    await took(1);

    await cancel(page, 'a.png');

    expect(page.doc.activeElement.dataset.action).toBe('retry');
  });

  it('goes to the newest question left when today’s limit locks the field', async () => {
    const newer = [
      { id: 3, role: 'user', at: '2026-03-10T09:20:00.000Z', markdown: 'What about sick days?' },
      { id: 4, role: 'rais', at: '2026-03-10T09:20:30.000Z', markdown: 'Tell your line manager.' },
    ];
    const page = await open({ rows: [...ROWS, ...newer], send: [ok({ notice: 'limit' })] });
    await choose(page, png('a.png'), png('b.png'));
    await submit(page, 'Look');
    await took(1);

    await cancel(page, 'a.png');

    expect([page.byId('text').disabled, page.doc.activeElement === lastMine(page), words(lastMine(page))]).toEqual([true, true, 'What about sick days?']);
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
    ['another type', [{ name: 'a.zip', type: 'application/zip', size: 10 }], ['Can’t open archives'], 0],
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
    [{ reason: 'type' }, 'Can’t read this kind of file'],
    [{ reason: 'empty' }, 'Empty file'],
    [{ reason: 'empty', bytes: 3 }, 'No text in it'],
    [{ reason: 'old_office', bytes: 9 }, 'Old or locked. Save as a PDF'],
    [{ reason: 'macros', bytes: 9 }, 'Has macros. Save as a PDF'],
    [{ reason: 'apple', bytes: 9 }, 'Export it as a PDF'],
    [{ reason: 'secret', bytes: 9 }, 'Key files are never read'],
    [{ reason: 'broken', bytes: 9 }, 'Damaged. Save it again'],
    [{ reason: 'too_big', bytes: 9 }, 'Too big once unpacked'],
    [{ reason: 'timeout', bytes: 9 }, 'Couldn’t read it. Try again'],
    [{ reason: 'busy', bytes: 9 }, 'Couldn’t read it. Try again'],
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

describe('chat files: the files of a question count towards the limits', () => {
  const four = [png('a.png'), png('b.png'), png('c.png'), png('d.png')];
  const addTwo = async (page: Page) => {
    await choose(page, png('e.png'), png('f.png'));
    return chips(page);
  };
  const FIFTH_ONLY = [
    ['e.png', 'PNG · 1 MB'],
    ['f.png', 'Up to 5 files at once'],
  ];

  it('while it waits for its answer', async () => {
    const page = await open({ send: [new Promise<Reply>(() => undefined)] });
    await choose(page, ...four);
    await submit(page, 'Compare');

    expect(await addTwo(page)).toEqual(FIFTH_ONLY);
  });

  it('after it failed', async () => {
    const page = await open({ send: [{ status: 503, body: { state: 'busy' } }] });
    await choose(page, ...four);
    for (const at of four.keys()) await took(at);
    await submit(page, 'Compare');
    expect(chips(page)).toEqual([]);

    expect(await addTwo(page)).toEqual(FIFTH_ONLY);
  });

  it('not any more once it is answered', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, ...four);
    for (const at of four.keys()) await took(at);
    await submit(page, 'Compare');

    expect((await addTwo(page)).map((chip) => chip[1])).toEqual(['PNG · 1 MB', 'PNG · 1 MB']);
  });
});

describe('chat files: a chat deleted while a file goes up', () => {
  it('is whole again after Undo when the server refused the file', async () => {
    const budget = { id: 'c1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:00:00.000Z' };
    const page = await open({
      replies: {
        '/api/chat/history': [ok({ rows: ROWS })],
        '/api/chat/unload': [UNLOADED],
        '/api/chat/conversations': [ok({ conversations: [budget] })],
        '/api/chat/delete': [ok()],
        '/api/chat/restore': [ok()],
      },
    });
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="open"]', page.find('.trow', page.byId('drawer'))));
    await choose(page, png('plan.png'));
    await page.click(page.find('[data-nav="titlemenu"]', page.byId('chattl')));
    await page.click(page.find('[data-nav="delete"]', page.byId('navpop')));

    await answer(0, 403, { state: 'not_available' });
    await page.click(page.find('[data-nav="undo"]', page.byId('toastw')));

    expect(page.byId('chattl').textContent).toBe('Budget');
    expect([mine(page).length, page.byId('text').disabled]).toEqual([1, false]);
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

  it('keeps a failed message with its files when a new message goes out, and sends both by Try again', async () => {
    const page = await ready([{ status: 503, body: { state: 'busy' } }, answered()]);

    await submit(page, 'Something else');
    const kept = chips(page);
    await page.click(page.byId('msgs').querySelector('[data-action="retry"]')!);

    expect([sends(page).map((body) => [body.text, body.files]), kept]).toEqual([
      [
        ['Read it', ['id-0']],
        ['Something else', undefined],
        ['Read it', ['id-0']],
      ],
      [],
    ]);
  });

  it('sends a question that was not sent once with its file by Try again, after a second one was not sent either', async () => {
    const page = await ready([{ status: 503, body: { state: 'busy' } }, { status: 500, body: null }, answered()]);
    await submit(page, 'Something else');
    const waiting = mine(page).slice(1).map((node) => [words(node), tiles(node).map((tile) => tile[0])]);

    await page.click(list(page).querySelector('[data-action="retry"]')!);

    expect(waiting).toEqual([['Read it', ['report.pdf']], ['Something else', []]]);
    expect(sends(page).map((body) => [body.text, body.files])).toEqual([['Read it', ['id-0']], ['Something else', undefined], ['Read it', ['id-0']]]);
    expect(mine(page).slice(1).map((node) => [words(node), tiles(node).map((tile) => tile[0])])).toEqual([['Read it', ['report.pdf']], ['Something else', []]]);
    expect(list(page).querySelectorAll('[data-action="retry"]')).toHaveLength(1);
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

describe('questions not sent at today’s limit', () => {
  const REFUSED: Reply = { status: 503, body: { state: 'busy' } };
  const LIMIT = ok({ notice: 'limit' });
  const reply = (page: Page, id: number) => page.click(page.find(`[data-action="reply"][data-id="${id}"]`));
  const quote = (page: Page) => page.byId('reply').querySelector('.rb-t')?.textContent ?? null;

  it('leaves the second one waiting, with no Try again, once the first one came back to the field', async () => {
    const page = await open({ send: [REFUSED, REFUSED, LIMIT, LIMIT] });
    await submit(page, 'First');
    await submit(page, 'Second');
    await page.click(page.find('[data-action="retry"]'));

    const left = page.find('[data-action="retry"]');
    await page.click(left);

    expect([page.byId('text').value, left.hasAttribute('disabled'), sends(page).length]).toEqual(['First', true, 3]);
    expect(mine(page).slice(1).map(words)).toEqual(['Second']);
  });

  it('keeps one with a quote in the chat while the composer holds another quote', async () => {
    const more = [
      { id: 3, role: 'user', at: '2026-03-10T09:20:00.000Z', markdown: 'What about sick days?' },
      { id: 4, role: 'rais', at: '2026-03-10T09:20:30.000Z', markdown: 'Tell your line manager.' },
    ];
    let limit!: (value: Reply) => void;
    const page = await open({ rows: [...ROWS, ...more], send: [new Promise<Reply>((done) => (limit = done))] });
    await reply(page, 2);
    await submit(page, 'Always?');
    await reply(page, 4);

    limit(LIMIT);
    await flush();

    expect([page.byId('text').value, quote(page)]).toEqual(['', 'Tell your line manager.']);
    expect([lastMine(page).querySelector('.q-t')?.textContent, lastMine(page).querySelectorAll('p').at(-1)!.textContent]).toEqual(['Your line manager approves it.', 'Always?']);
    expect(list(page).querySelectorAll('[data-action="retry"]')).toHaveLength(1);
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

  it.each([
    ['[file: members.xlsx]', 'members.xlsx', 'XLSX'],
    ['[file: page.htm]', 'page.htm', 'HTML'],
    ['[file: a name cut before its endi…]', 'a name cut before its endi…', 'File'],
  ])('draws %s as a tile with its format', async (markdown, name, format) => {
    const page = await open({ rows: stored(markdown) });

    expect(tiles(mine(page)[0]!)).toEqual([[name, format]]);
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

describe('chat files: a new chat left unused', () => {
  it('lets go of the file that was going into it', async () => {
    const page = await open();
    await page.click(page.byId('newchat'));
    fire(page.byId('text'), 'paste', { clipboardData: { files: [{ name: 'plan.pdf', type: 'application/pdf', size: 10 }], getData: () => '' }, preventDefault: () => {} } as never);
    await flush();
    expect(FakeXhr.sent.map((request) => request.aborted)).toEqual([false]);

    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));

    expect(FakeXhr.sent.map((request) => request.aborted)).toEqual([true]);
  });
});

describe('chat files: a new chat whose first question is under way', () => {
  const born = (): Reply => answered({ conversation: { id: 'c1', kind: 'chat', title: 'Who has the keys?' } });
  /** A new chat whose first question waits for the reply that names it. */
  async function asked(): Promise<{ page: Page; reply: (value: Reply) => Promise<void> }> {
    let release: (value: Reply) => void = () => {};
    const page = await open({ send: [new Promise<Reply>((resolve) => (release = resolve))] });
    await page.click(page.byId('newchat'));
    await submit(page, 'Who has the keys?');
    return {
      page,
      reply: async (value) => {
        release(value);
        await flush();
      },
    };
  }
  const dropped = (page: Page) => fire(list(page), 'drop', { dataTransfer: { types: ['Files'], files: [pdf()] }, preventDefault: () => {} } as never);
  const pasted = (page: Page) => fire(page.byId('text'), 'paste', { clipboardData: { files: [png()], getData: () => '' }, preventDefault: () => {} } as never);

  it('has its plus disabled until the chat has its id', async () => {
    const { page, reply } = await asked();
    const during = page.byId('add').disabled;

    await reply(born());

    expect([during, page.byId('add').disabled]).toEqual([true, false]);
  });

  it.each([
    ['dropped', dropped],
    ['pasted', pasted],
    ['chosen in a picker', (page: Page) => void choose(page, pdf())],
  ])('takes no file %s until the chat has its id', async (_name, add) => {
    const { page, reply } = await asked();
    add(page);
    await flush();
    const during = [chips(page).length, FakeXhr.sent.length];

    await reply(born());
    add(page);
    await flush();

    expect([during, chips(page).length, FakeXhr.sent.length]).toEqual([[0, 0], 1, 1]);
  });

  it('takes no file while that first question stands unsent', async () => {
    const { page, reply } = await asked();

    await reply({ status: 500, body: null });
    dropped(page);
    await flush();

    expect([page.byId('add').disabled, chips(page).length]).toEqual([true, 0]);
  });
});
