import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire, pressDown, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply, formOpen } from '../helpers/miniApp';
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

  it('takes the focus into the menu by touch, so that the keyboard goes, and leaves it on the plus after a choice', async () => {
    const page = await open({ coarsePointer: true });
    Object.assign(page.byId('pick-photo'), { click: () => {} });
    page.byId('text').focus();

    pressDown(page.byId('add'));
    await page.click(page.byId('add'));
    const opened = page.doc.activeElement.textContent.trim();
    pressDown(items(page)[0]!);
    await page.click(items(page)[0]!);

    expect([opened, page.doc.activeElement.id]).toEqual(['Photo', 'add']);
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

  it('closes on Tab at once, with the focus on the plus for the browser to move on from', async () => {
    const page = await open();
    const plus = page.byId('add');
    await page.click(plus);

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

  // Telegram for Android puts the address of a copied picture beside it, and one picture may come without a name.
  it.each([
    ['the address of the picture in the phone', 'image.png', 'content://media/external/images/media/1000012345'],
    ['its place as a file', 'shot.png', 'file:///storage/emulated/0/Pictures/Screenshot_1.png'],
    ['its web address', 'image.png', 'https://example.org/a%20b.png'],
    ['an address, itself without a name', '', 'content://org.telegram.messenger.web.provider/media/7'],
    ['its name', 'shot.png', 'Pictures/shot.png'],
  ])('takes a pasted picture with %s beside it', async (_name, file, beside) => {
    const page = await open();

    const taken = paste(page, [png(file)], beside);
    await flush();

    expect([taken, chips(page).length, FakeXhr.sent.length]).toEqual([true, 1, 1]);
  });

  it.each([
    ['words beside a nameless picture', '', 'Quarterly numbers'],
    ['an address inside words', 'image.png', 'see https://example.org/a.png'],
  ])('leaves %s to the field', async (_name, file, beside) => {
    const page = await open();

    const taken = paste(page, [png(file)], beside);
    await flush();

    expect([taken, chips(page)]).toEqual([false, []]);
  });

  it('takes a pasted picture that the clipboard lists as an item only', async () => {
    const page = await open();
    const items = [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => png('') }];

    fire(page.byId('text'), 'paste', { clipboardData: { files: [], items, getData: () => '' } } as never);
    await flush();

    expect(chips(page)).toEqual([['Pasted image', 'PNG · 1 MB']]);
  });

  it.each(['beforeinput', 'input'])('takes a picture a keyboard puts in with %s', async (type) => {
    const page = await open();

    fire(page.byId('text'), type, { inputType: 'insertFromPaste', dataTransfer: { files: [png('image.png')], getData: () => '' } } as never);
    await flush();

    expect(chips(page)).toEqual([['Pasted image', 'PNG · 1 MB']]);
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
  ])('takes %s by its ending', async (_name, file, line) => {
    const page = await open();

    await choose(page, file);

    expect([chips(page), FakeXhr.sent[0]!.headers['x-file-name']]).toEqual([[[file.name, line]], file.name]);
  });

  it.each([
    ['talk.key', 'application/vnd.apple.keynote', 'Export it as a PDF'],
    ['server.key', '', 'Key files are never read'],
    ['.env.txt', 'text/plain', 'Key files are never read'],
  ])('refuses %s of type "%s" without sending it', async (name, type, line) => {
    const page = await open();

    await choose(page, chosen(name, type));

    expect([chips(page), FakeXhr.sent.length]).toEqual([[[name, line]], 0]);
  });
});

describe('chat files: HEIC photos', () => {
  const heic = (name = 'IMG_1.HEIC', type = 'image/heic', size = 3 * MB): Chosen => ({ name, type, size });
  /** Whether this browser draws HEIC. */
  function browser(decode: () => Promise<void>): void {
    vi.stubGlobal('Image', class {
      src = '';
      decode = decode;
    });
  }
  const pictures = (page: Page) => page.byId('tray').querySelectorAll('img').map((node) => node.getAttribute('src'));

  it('go up without a type, as many browsers give it, and stay a tile where the browser cannot draw them', async () => {
    browser(() => Promise.reject(new Error('cannot be decoded')));
    const page = await open();

    await choose(page, heic('IMG_1.HEIC', ''));

    expect([chips(page), FakeXhr.sent.length, pictures(page), released]).toEqual([[['IMG_1.HEIC', 'HEIC · 3 MB']], 1, [], ['blob:test/1']]);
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

  it('aborts and unloads an upload that is cancelled and drops its chip', async () => {
    const page = await open();
    await choose(page, png());

    await press(page, 'Cancel upload of a.png');

    expect([FakeXhr.sent[0]!.aborted, chips(page), unloaded(page)]).toEqual([true, [], [undefined, 'id-0']]);
    expect(released).toEqual(['blob:test/1']);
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

  it('unloads an upload whose connection broke, and the same file goes up again under a new id once that is done', async () => {
    const freed = later();
    const page = await open({ unload: [UNLOADED, freed.reply] });
    await choose(page, png());

    await lose(0);

    expect([chips(page), unloaded(page)]).toEqual([[['a.png', 'Couldn’t upload']], [undefined, 'id-0']]);
    await choose(page, png());
    expect(FakeXhr.sent).toHaveLength(1);
    await freed.give(UNLOADED);
    expect(FakeXhr.sent.map((request) => request.headers['x-file-id'])).toEqual(['id-0', 'id-1']);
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

  it('goes to the details form with its text when its upload answers 409, and a file sent behind it is back in the tray once they are saved', async () => {
    const page = await waits('Compare these', [png()], {
      serve: {
        '/api/details/get': () => ok({ name: 'Timur Saidov', email: 'timur.saidov@example.org', position: 'Treasurer', saved: false, place: { country: 'DE', team: 'finance-coop', position: 'officer', title: '' } }),
        '/api/details/save': () => ok({ state: 'saved', waiting: false }),
      },
    });
    await choose(page, png('b.png'));
    await page.click(page.byId('go'));

    await answer(0, 409, { state: 'details' });

    expect([page.navigations, formOpen(page), draft(page), sends(page)]).toEqual([[], true, { text: 'Compare these', reply: null, pageId: null }, []]);

    await page.click(page.byId('submit'));
    await page.click(page.find('button', page.byId('done')));

    expect([page.byId('text').value, chips(page).map((chip) => chip[0]), page.byId('waiting').querySelectorAll('.wf').length]).toEqual(['Compare these', ['b.png'], 0]);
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



  it('keeps its text beside the typed one when the upload of a later file answers 409', async () => {
    const page = await waits('Compare these', [png('a.png')]);
    await choose(page, png('b.png'));
    await page.type(page.byId('text'), 'And one more');

    await answer(1, 409, { state: 'details' });

    expect([page.navigations, formOpen(page), draft(page)]).toEqual([[], true, { text: 'Compare these\nAnd one more', reply: null, pageId: null }]);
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
});

describe('chat files: focus on a question that waits for its files', () => {
  const field = (page: Page) => page.doc.activeElement === page.byId('text');
  const cancel = async (page: Page, name: string) => {
    const button = page.find(`[aria-label="Cancel upload of ${name}"]`, list(page));
    button.focus();
    await page.click(button);
  };

  it('goes to the field when cancelling the only file takes the question away', async () => {
    const page = await open();
    await choose(page, png());
    await submit(page);

    await cancel(page, 'a.png');

    expect([mine(page).length, field(page)]).toEqual([1, true]);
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
    ['a PDF one byte over 20 MB', [pdf('a.pdf', 20 * MB + 1)], ['20.1 MB · limit 20 MB'], 0],
    ['two files of 20 MB together', [pdf('a.pdf', 15 * MB), pdf('b.pdf', 5 * MB)], [], 2],
    ['two files one byte over 20 MB together', [pdf('a.pdf', 15 * MB), pdf('b.pdf', 5 * MB + 1)], ['20.1 MB together · limit 20 MB'], 1],
    ['a sixth file', [1, 2, 3, 4, 5, 6].map((n) => png(`${n}.png`, 1024)), ['Up to 5 files at once'], 5],
    ['a HEIC photo of 20 MB', [{ name: 'a.heic', type: 'image/heic', size: 20 * MB }], [], 1],
    ['a HEIC photo one byte over 20 MB', [{ name: 'a.heic', type: 'image/heic', size: 20 * MB + 1 }], ['20.1 MB · limit 20 MB'], 0],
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
    [{ reason: 'empty' }, 'Empty file'],
    [{ reason: 'empty', bytes: 3 }, 'No text in it'],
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

  it('not any more once it is answered', async () => {
    const page = await open({ send: [answered()] });
    await choose(page, ...four);
    for (const at of four.keys()) await took(at);
    await submit(page, 'Compare');

    expect((await addTwo(page)).map((chip) => chip[1])).toEqual(['PNG · 1 MB', 'PNG · 1 MB']);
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
    const again = answered({ question: { id: 30, at: '2026-03-10T10:01:00.000Z' }, answer: { id: 31, at: '2026-03-10T10:01:01.000Z', markdown: 'Read.' } });
    const page = await ready([{ status: 503, body: { state: 'busy' } }, answered(), again]);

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
    expect(mine(page).slice(1).map((node) => [words(node), tiles(node).map((tile) => tile[0])])).toEqual([['Something else', []], ['Read it', ['report.pdf']]]);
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

    expect([page.navigations, formOpen(page), page.storage.get('rais.draft')?.includes('Read it')]).toEqual([[], true, true]);
  });

  it('takes the composer away on a 403 of an upload, as the chat does', async () => {
    const page = await open();
    await choose(page, png());

    await answer(0, 403, { state: 'not_available' });

    expect([page.navigations, page.byId('composer').hidden]).toEqual([[], true]);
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
    ['a line between others', 'one\n[photo]\ntwo', [], 'one[photo]two'],
    ['markup in a name', '[PDF: <b>x</b>.pdf]', ['<b>x</b>.pdf'], null],
  ])('draws %s of a stored message', async (_name, markdown, names, text) => {
    const page = await open({ rows: stored(markdown) });

    expect([tiles(mine(page)[0]!).map((tile) => tile[0]), words(mine(page)[0]!)]).toEqual([names, text]);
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
});

describe('chat files: a picture in full', () => {
  const dialog = (page: Page) => page.doc.body.querySelector('.pv');
  const shown = (page: Page) => {
    const image = dialog(page)?.querySelector('.pv-img');
    return image === undefined || image === null ? null : [image.getAttribute('src'), image.getAttribute('alt'), dialog(page)!.querySelector('.pv-n')?.textContent ?? null];
  };
  const thumbs = (node: FakeElement) => node.querySelectorAll('[data-action="photo-open"]');
  const image = (page: Page) => dialog(page)!.querySelector('.pv-img')!;
  const stage = (page: Page) => dialog(page)!.querySelector('.pv-stage')!;
  const key = async (page: Page, name: string) => {
    fire(page.doc.body, 'keydown', { key: name });
    await flush();
  };
  const pointer = (node: FakeElement, type: string, pointerId: number, clientX: number, clientY = 100) => fire(node, type, { pointerId, clientX, clientY } as never);

  /** A sent message with two pictures. */
  async function sent(): Promise<Page> {
    const page = await open({ send: [answered()] });
    await choose(page, png('one.png'), png('two.png'));
    await took(0);
    await took(1);
    await submit(page, 'look');
    return page;
  }

  /** The second of them opened. */
  async function viewing(): Promise<Page> {
    const page = await sent();
    await page.click(thumbs(lastMine(page))[1]!);
    return page;
  }

  it('opens on a tap with the focus inside, and the arrow keys go through the pictures of the message', async () => {
    const page = await viewing();
    const opened = [shown(page), page.doc.activeElement.getAttribute('aria-label'), page.byId('composer').inert];

    await key(page, 'ArrowLeft');
    const left = shown(page);
    await key(page, 'ArrowRight');
    await key(page, 'ArrowRight');

    expect(opened).toEqual([['blob:test/2', 'two.png', '2 of 2'], 'Close picture', true]);
    expect([left, shown(page)]).toEqual([['blob:test/1', 'one.png', '1 of 2'], ['blob:test/1', 'one.png', '1 of 2']]);
  });

  it.each([
    ['its close button', async (page: Page) => page.click(dialog(page)!.querySelector('.pv-x')!)],
    ['a tap beside the picture', async (page: Page) => page.click(stage(page))],
    ['Telegram’s Back', async (page: Page) => page.back()],
    ['Escape', async (page: Page) => key(page, 'Escape')],
  ])('closes by %s, back on the picture it came from', async (_name, close) => {
    const page = await viewing();

    await close(page);

    expect([dialog(page), page.doc.activeElement === thumbs(lastMine(page))[1], page.byId('composer').inert]).toEqual([null, true, false]);
  });

  it('zooms on a double tap and back on the next one, and one tap on the picture does nothing', async () => {
    const page = await viewing();
    const zoom = () => image(page).style.transform;

    await page.click(image(page));
    const one = [zoom(), shown(page) !== null];
    await page.click(image(page));
    const two = zoom();
    await vi.advanceTimersByTimeAsync(400);
    await page.click(image(page));
    await page.click(image(page));

    expect([one, two, zoom()]).toEqual([['', true], 'translate(0px, 0px) scale(2.5)', '']);
  });

  it('zooms with two fingers, and the tap that ends it does not close', async () => {
    const page = await viewing();

    pointer(image(page), 'pointerdown', 1, 100);
    pointer(image(page), 'pointerdown', 2, 200);
    pointer(image(page), 'pointermove', 2, 300);
    pointer(image(page), 'pointerup', 2, 300);
    pointer(image(page), 'pointerup', 1, 100);
    await page.click(stage(page));

    expect(image(page).style.transform).toContain('scale(2)');
  });

  it('lets go of a zoomed picture when the mouse moves with no button down', async () => {
    const page = await viewing();
    Object.assign(image(page), { offsetWidth: 400, offsetHeight: 400 });
    Object.assign(stage(page), { clientWidth: 400, clientHeight: 400 });
    await page.click(image(page));
    await page.click(image(page));
    const mouse = (type: string, buttons: number, clientX: number) => fire(image(page), type, { pointerId: 1, pointerType: 'mouse', button: 0, buttons, clientX, clientY: 100 } as never);

    mouse('pointerdown', 1, 100);
    mouse('pointermove', 1, 160);
    const dragged = image(page).style.transform;
    // The button came up outside the window, so no pointerup arrived.
    mouse('pointermove', 0, 220);
    mouse('pointermove', 0, 250);

    expect([dragged, image(page).style.transform]).toEqual(['translate(60px, 0px) scale(2.5)', 'translate(60px, 0px) scale(2.5)']);
  });

  it.each([
    [-60, '1 of 2'],
    [-40, '2 of 2'],
  ])('goes on by a swipe of %i px: %s', async (across, count) => {
    const page = await viewing();

    pointer(image(page), 'pointerdown', 1, 200);
    pointer(image(page), 'pointermove', 1, 200 + across);
    pointer(image(page), 'pointerup', 1, 200 + across);
    await page.click(stage(page));

    expect(shown(page)![2]).toBe(count);
  });

  it('opens a picture of the tray with the others there, and leaves the focus on it', async () => {
    const page = await open();
    await choose(page, png('one.png'), pdf(), png('two.png'));
    const thumb = thumbs(page.byId('tray'))[0]!;

    await page.click(thumb);
    const opened = shown(page);
    await key(page, 'Escape');

    expect([opened, page.doc.activeElement === thumbs(page.byId('tray'))[0]]).toEqual([['blob:test/1', 'one.png', '1 of 2'], true]);
  });
});
