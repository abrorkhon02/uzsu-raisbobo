import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat } from '../../site/chat/assets/chat.js';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// Voice messages on the chat page: the real shell and module, with stand-ins for the recorder, the microphone, the
// player and the upload request. The clock is faked, so a recording lasts as long as a test lets it.

class FakeTrack {
  stopped = false;
  enabled = true;
  muted = false;
  readyState = 'live';
  private readonly listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
  stop(): void {
    this.stopped = true;
    this.readyState = 'ended';
  }
}

class FakeRecorder {
  static types: string[] = [];
  static made: FakeRecorder[] = [];
  /** While true a stopped recorder gives its data only on `deliver`. */
  static slow = false;
  static silent = false;
  static isTypeSupported = (type: string): boolean => FakeRecorder.types.includes(type);
  state = 'inactive';
  mimeType: string;
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  onerror?: () => void;
  constructor(_stream: unknown, options: { mimeType: string }) {
    this.mimeType = options.mimeType;
    FakeRecorder.made.push(this);
  }
  start(): void {
    this.state = 'recording';
  }
  stop(): void {
    this.state = 'inactive';
    if (!FakeRecorder.slow) void Promise.resolve().then(() => this.deliver());
  }
  deliver(): void {
    if (!FakeRecorder.silent) this.ondataavailable!({ data: new Blob(['spoken']) });
    this.onstop!();
  }
}

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = {};
  onload?: () => void;
  onerror?: () => void;
  ontimeout?: () => void;
  timeout = 0;
  status = 0;
  responseText = '';
  request = '';
  headers: Record<string, string> = {};
  body: unknown;
  open(method: string, url: string): void {
    this.request = `${method} ${url}`;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  onabort?: () => void;
  send(body: unknown): void {
    this.body = body;
    FakeXhr.sent.push(this);
  }
  abort(): void {
    this.onabort?.();
  }
}

class FakeAudio {
  static made: FakeAudio[] = [];
  src = '';
  paused = true;
  currentTime = 0;
  private readonly listeners = new Map<string, () => void>();
  constructor() {
    FakeAudio.made.push(this);
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }
  emit(type: string): void {
    this.listeners.get(type)?.();
  }
  play(): Promise<void> {
    this.paused = false;
    this.listeners.get('play')?.();
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(): void {
    this.src = '';
  }
}

const ROWS = [
  { id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown: 'Who approves leave?' },
  { id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' },
];

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const answered = (more: Record<string, unknown> = {}): Reply =>
  ok({ question: { id: 20, at: '2026-03-10T10:00:01.000Z' }, answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Noted.' }, ...more });

let tracks: FakeTrack[] = [];
let asked = 0;
let copied: string[] = [];

const navigatorStub = {
  mediaDevices: {
    getUserMedia: () => {
      asked += 1;
      const track = new FakeTrack();
      tracks.push(track);
      return Promise.resolve({ getTracks: () => [track] });
    },
  },
  clipboard: { writeText: (value: string) => Promise.resolve(void copied.push(value)) },
};

async function open({ send = [], rows = ROWS, history, ...options }: OpenOptions & { send?: Array<Reply | Promise<Reply>>; rows?: unknown[]; history?: Record<string, unknown> } = {}): Promise<Page> {
  return openPage('index.html', {
    replies: { '/api/chat/history': [ok({ rows, ...history })], '/api/chat/send': send, '/api/chat/unload': [ok({ state: 'unloaded' })] },
    navigator: navigatorStub,
    ...options,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
  FakeRecorder.types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];
  FakeRecorder.made = [];
  FakeRecorder.slow = false;
  FakeRecorder.silent = false;
  FakeXhr.sent = [];
  FakeAudio.made = [];
  tracks = [];
  asked = 0;
  copied = [];
  let made = 0;
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('Audio', FakeAudio);
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${(made += 1)}`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const sends = (page: Page) => page.requests.filter((request) => request.path === '/api/chat/send').map((request) => request.body as Record<string, unknown>);
const list = (page: Page) => page.byId('msgs');
const bubbles = (page: Page) => list(page).querySelectorAll('.me.voice');
const transcripts = (page: Page) => list(page).querySelectorAll('.tr').map((line) => line.textContent);
const retries = (page: Page) => list(page).querySelectorAll('[data-action="retry"]').filter((node) => node.tagName === 'BUTTON').length;
/** Each line of the tray that refuses something, as its name and the text under it. */
const chips = (page: Page) => (page.byId('trayslot').classList.contains('on') ? page.byId('tray').querySelectorAll('.pend') : []).map((node) => [node.querySelector('.file-n')!.textContent, node.querySelector('.file-m')!.textContent]);
const micShown = (page: Page) => !page.byId('mic').hidden;
const recording = (page: Page) => !page.byId('rec').hidden;
const field = (page: Page) => page.byId('text').value;

/** A tap on the microphone, and the frame that puts the pill on screen before the microphone is asked for. */
async function tapMic(page: Page): Promise<void> {
  await page.click(page.byId('mic'));
  await vi.advanceTimersByTimeAsync(17);
}

async function record(page: Page, ms = 2000): Promise<void> {
  await tapMic(page);
  await vi.advanceTimersByTimeAsync(ms);
}

async function speak(page: Page, ms = 2000): Promise<void> {
  await record(page, ms);
  await page.click(page.byId('rsend'));
}

async function answer(at: number, status: number, body: unknown): Promise<void> {
  const request = FakeXhr.sent[at]!;
  request.status = status;
  request.responseText = JSON.stringify(body);
  request.onload!();
  await flush();
}

const heard = (at = 0, transcript = 'where is the ladder?') => answer(at, 200, { state: 'heard', transcript });
const submit = async (page: Page, value: string) => {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
};

describe('voice messages: the microphone button', () => {
  it('is there while the composer holds no words, with a waiting file too, and not beside typed text', async () => {
    const page = await open();
    const seen = [micShown(page)];

    await page.type(page.byId('text'), 'hi');
    seen.push(micShown(page));
    await page.type(page.byId('text'), '');
    seen.push(micShown(page));
    Object.assign(page.byId('pick-file'), { files: [{ name: 'a.pdf', type: 'application/pdf', size: 10 }] });
    fire(page.byId('pick-file'), 'change');
    await flush();
    seen.push(micShown(page));

    expect(seen).toEqual([true, false, true, true]);
  });

  it.each([
    ['MP4', ['audio/mp4'], true],
    ['none of the types', ['audio/wav'], false],
  ])('follows what the browser records: %s', async (_name, types, shown) => {
    FakeRecorder.types = types;

    expect(micShown(await open())).toBe(shown);
  });
});

describe('voice messages: the upload and the send', () => {
  it('uploads the recording with its headers, then sends it without text or files', async () => {
    const page = await open({ send: [answered()] });

    await speak(page);
    const upload = FakeXhr.sent[0]!;
    await heard();

    const clientId = upload.headers['x-client-id']!;
    expect([upload.request, upload.headers, await (upload.body as Blob).text(), clientId.length]).toEqual([
      'POST /api/chat/voice',
      { 'content-type': 'application/octet-stream', 'x-init-data': 'query_id=TEST', 'x-client-id': clientId, 'x-voice-type': 'audio/webm;codecs=opus' },
      'spoken',
      32,
    ]);
    expect(sends(page)).toEqual([{ initData: 'query_id=TEST', voice: true, clientId }]);
  });

  it('shows the bubble at once and its transcript line once Rais has heard it', async () => {
    const page = await open({ send: [new Promise<Reply>(() => {})] });

    await speak(page);
    const before = [bubbles(page).length, transcripts(page)];
    await heard();

    expect([before, transcripts(page)]).toEqual([[1, []], ['Transcript where is the ladder?']]);
  });

  it.each([
    ['too_long', 'Over 5 minutes', false],
    ['capped', 'Up to 10 voice messages a day', false],
    ['language', 'Can’t hear that language now. Type it', false],
    ['failed', 'Couldn’t listen to it', true],
  ])('shows the line of the refusal %s, with Retry only when another try can pass', async (reason, line, retry) => {
    const page = await open();

    await speak(page);
    await answer(0, 422, { state: 'voice_refused', reason });

    expect([chips(page), retries(page), bubbles(page).length, sends(page)]).toEqual([[['Voice message', line]], retry ? 1 : 0, retry ? 1 : 0, []]);
  });

  it('sends the recording again once when the transcript is gone, and then gives up', async () => {
    const gone: Reply = { status: 409, body: { state: 'voice_gone' } };
    const page = await open({ send: [gone, gone, answered()] });

    await speak(page);
    await heard(0);
    await heard(1);

    expect([FakeXhr.sent.length, FakeXhr.sent[1]!.body === FakeXhr.sent[0]!.body, sends(page).length, retries(page)]).toEqual([2, true, 2, 1]);
  });

  it('retries under the same client id', async () => {
    const page = await open({ send: [answered()] });
    await speak(page);
    FakeXhr.sent[0]!.onerror!();
    await flush();

    await page.click(page.find('[data-action="retry"]', list(page)));
    await heard(1);

    const first = FakeXhr.sent[0]!.headers['x-client-id'];
    expect([FakeXhr.sent[1]!.headers['x-client-id'], sends(page).map((body) => body.clientId)]).toEqual([first, [first]]);
  });
});

describe('voice messages: the end of a recording', () => {
  it('keeps the menu away from a finger at the left edge until the recording is dropped', async () => {
    const page = await open();
    const pull = async () => {
      for (const [type, x, at] of [['pointerdown', 10, 0], ['pointermove', 210, 300], ['pointerup', 210, 900]] as const) fire(list(page), type, { pointerType: 'touch', clientX: x, clientY: 400, timeStamp: at });
      await flush();
    };
    await record(page);
    await pull();
    expect([recording(page), page.byId('drawer').hidden]).toEqual([true, true]);

    await page.click(page.find('[data-action="voice-cancel"]'));
    await pull();
    expect(page.byId('drawer').hidden).toBe(false);
  });

  it('drops a cancelled recording and releases the microphone', async () => {
    const page = await open();
    await record(page);

    await page.click(page.find('[data-action="voice-cancel"]'));

    expect([recording(page), tracks[0]!.stopped, FakeXhr.sent.length, bubbles(page).length]).toEqual([false, true, 0, 0]);
  });

  it.each([
    [999, 0],
    [1000, 1],
  ])('sends a recording of %i ms %i times', async (ms, times) => {
    const page = await open();

    await speak(page, ms);

    expect([recording(page), tracks[0]!.stopped, FakeXhr.sent.length]).toEqual([false, true, times]);
  });

  it.each([
    [294_900, false, '4:54'],
    [295_000, true, '4:55'],
  ])('at %i ms has stopped: %s', async (ms, stopped, clock) => {
    const page = await open();

    await record(page, ms);

    expect([FakeRecorder.made[0]!.state === 'inactive', tracks[0]!.stopped, page.byId('rtime').textContent]).toEqual([stopped, stopped, clock]);
  });

  it.each(['ios', 'android'])('stops when the page is hidden and keeps what it has, on %s', async (platform) => {
    const page = await open({ platform });
    await record(page);

    Object.assign(page.doc, { visibilityState: 'hidden' });
    fire(page.doc.body, 'visibilitychange');
    await flush();
    const ended = [FakeRecorder.made[0]!.state, tracks[0]!.stopped, recording(page)];
    await page.click(page.byId('rsend'));

    expect([ended, FakeXhr.sent.length]).toEqual([['inactive', true, true], 1]);
  });

  it.each([
    [999, 'unmute', 'recording'],
    [1000, 'none', 'inactive'],
  ])('after a mute of %i ms ended by %s the recorder is %s', async (ms, end, state) => {
    const page = await open();
    await record(page);

    tracks[0]!.emit('mute');
    await vi.advanceTimersByTimeAsync(ms);
    if (end === 'unmute') tracks[0]!.emit('unmute');
    await vi.advanceTimersByTimeAsync(5);

    expect([FakeRecorder.made[0]!.state, tracks[0]!.stopped]).toEqual([state, state === 'inactive']);
  });
});

describe('voice messages: playing and stored rows', () => {
  it('plays one recording at a time', async () => {
    const page = await open({ send: [answered(), answered({ question: { id: 30, at: '2026-03-10T10:01:00.000Z' }, answer: { id: 31, at: '2026-03-10T10:01:01.000Z', markdown: 'Yes.' } })] });
    await speak(page);
    await heard(0);
    await speak(page);
    await heard(1);
    const buttons = () => list(page).querySelectorAll('[data-action="voice-play"]');
    const labels = () => buttons().map((button) => button.getAttribute('aria-label'));

    await page.click(buttons()[0]!);
    const first = [labels(), FakeAudio.made.length, FakeAudio.made[0]!.src];
    await page.click(buttons()[1]!);

    expect([first, labels(), FakeAudio.made.length, FakeAudio.made[0]!.src]).toEqual([
      [['Pause voice message', 'Play voice message'], 1, 'blob:test/1'],
      ['Play voice message', 'Pause voice message'],
      1,
      'blob:test/2',
    ]);
  });

  const stored = (markdown: string) => [{ id: 1, role: 'user', at: '2026-03-10T09:12:00.000Z', markdown }, ROWS[1]];
  const shown = (bubble: FakeElement) => [bubble.querySelector('.vname')?.textContent ?? null, bubble.querySelector('p')?.textContent ?? null];

  it.each([
    ['a plain voice message', '[voice message] where is it?', ['Voice message', null], ['Transcript where is it?']],
    ['a forwarded one', '[forwarded from Aziza]\n[voice message] where is it?', [null, '[forwarded from Aziza][voice message] where is it?'], []],
  ])('shows %s from history', async (_name, markdown, bubble, lines) => {
    const page = await open({ rows: stored(markdown) });

    expect([shown(list(page).querySelector('.me')!), transcripts(page)]).toEqual([bubble, lines]);
  });

  it('copies the words of a voice message, without its marker', async () => {
    const page = await open({ rows: stored('[voice message] where is it?') });

    await page.click(list(page).querySelector('.me')!);
    await page.click(page.find('[data-action="copy"][data-id="1"]', list(page)));

    expect(copied).toEqual(['where is it?']);
  });
});

describe('voice messages: Rais could not answer', () => {
  const unanswered = answered({ wordsKept: true });

  it('puts the words into the empty field, and sends them as a typed question under a new id', async () => {
    const page = await open({ send: [unanswered, answered()] });
    await speak(page);

    await heard();
    const kept = [field(page), bubbles(page).length];
    await page.click(page.byId('go'));

    const [spoken, typed] = sends(page);
    expect([kept, typed!.text, 'voice' in typed!, typed!.clientId === spoken!.clientId]).toEqual([['where is the ladder?', 1], 'where is the ladder?', false, false]);
  });

  it('leaves a field with typed text as it is', async () => {
    let release!: (reply: Reply) => void;
    const page = await open({ send: [new Promise<Reply>((resolve) => (release = resolve))] });
    await speak(page);
    await heard();
    await page.type(page.byId('text'), 'next one');

    release(unanswered);
    await flush();

    expect(field(page)).toBe('next one');
  });

  it('keeps the words out of the composer of an answer page that is open', async () => {
    let release!: (reply: Reply) => void;
    const chat = createChat({
      api: {
        history: () => Promise.resolve(ok({ rows: [] })),
        voice: () => Promise.resolve(ok({ state: 'heard', transcript: 'where is the ladder?' })),
        sendVoice: () => new Promise<Reply>((resolve) => (release = resolve)),
      } as never,
      newId: () => 'client-1',
      now: () => new Date(),
    });
    await chat.load();
    void chat.sendVoice({ blob: new Blob(['spoken']), type: 'audio/mp4', seconds: 2, bars: [1] });
    await flush();
    chat.keep({ reply: null, pageId: 'page-1' });

    release(unanswered);
    await flush();

    expect(chat.state.draft).toBeNull();
  });
});

describe('voice messages: a person who owes the details form', () => {
  it('goes to the form on a tap, without the microphone being asked', async () => {
    const page = await open({ history: { details: true } });

    await tapMic(page);

    expect([page.navigations, asked, recording(page)]).toEqual([['/app/details#tgWebAppData=TEST'], 0, false]);
  });
});

describe('voice messages: Telegram Back during a recording', () => {
  const way = (page: Page) => page.byId('chattl').querySelector('.way');

  it('leaves the thread and its recording as they are, and leaves the thread once the recording is gone', async () => {
    const page = await open();
    await page.click(list(page).querySelector('[data-action="more"][data-id="2"]')!);
    await page.click(list(page).querySelector('[data-action="thread-start"][data-id="2"]')!);
    await record(page);

    await page.back();
    const during = [recording(page), way(page) !== null];
    await page.click(page.find('[data-action="voice-cancel"]', page.byId('rec')));
    await page.back();

    expect([during, way(page) !== null]).toEqual([[true, true], false]);
  });
});

describe('voice messages: after a typed question that was not sent', () => {
  it('sends a recording that was not sent once by Try again, after a typed question was not sent either', async () => {
    const page = await open({ send: [{ status: 500, body: null }, { status: 500, body: null }, answered()] });
    await speak(page);
    await heard();
    await submit(page, 'Who books the hall?');
    const waiting = [bubbles(page).length, retries(page)];

    await page.click(list(page).querySelector('[data-action="retry"]')!);

    expect(waiting).toEqual([1, 2]);
    expect(sends(page).map((body) => [body.voice ?? false, body.text ?? null])).toEqual([[true, null], [false, 'Who books the hall?'], [true, null]]);
    expect(sends(page)[2]!.clientId).toBe(sends(page)[0]!.clientId);
    expect([bubbles(page).length, retries(page), FakeXhr.sent.length]).toEqual([1, 1, 1]);
  });
});

describe('voice messages: between the send and the finished recording', () => {
  it('starts no typed question, keeps the text, and then sends the recording', async () => {
    const page = await open({ send: [answered()] });
    FakeRecorder.slow = true;
    await speak(page);

    await submit(page, 'typed meanwhile');
    const between = [sends(page), field(page)];
    FakeRecorder.made[0]!.deliver();
    await flush();
    await heard();

    expect([between, bubbles(page).length, sends(page).map((body) => body.voice), field(page)]).toEqual([[[], 'typed meanwhile'], 1, [true], 'typed meanwhile']);
  });

  it('takes no Try again while a recording is being finished, and takes it again after', async () => {
    const page = await open({ send: [{ status: 500, body: null }] });
    await submit(page, 'first');
    FakeRecorder.slow = true;
    FakeRecorder.silent = true;
    const locked = () => page.find('[data-action="retry"]', list(page)).hasAttribute('disabled');
    const before = locked();
    await speak(page);

    const during = locked();
    FakeRecorder.made[0]!.deliver();
    await flush();

    expect([before, during, locked()]).toEqual([false, true, false]);
  });

  it('says so when nothing was recorded, and takes the next question', async () => {
    const page = await open({ send: [answered()] });
    FakeRecorder.silent = true;

    await speak(page);
    const line = chips(page);
    await submit(page, 'typed');

    expect([line, FakeXhr.sent.length, sends(page).map((body) => body.text)]).toEqual([[['Microphone', 'Nothing recorded']], 0, ['typed']]);
  });
});

const press = async (page: Page, target: FakeElement, key: string) => {
  fire(target, 'keydown', { key });
  await flush();
};
const playButton = (page: Page) => page.find('[data-action="voice-play"]', list(page));
const wave = (page: Page) => page.find('[data-action="voice-seek"]', list(page));
const position = (page: Page) => wave(page).getAttribute('aria-valuenow');
const label = (page: Page) => playButton(page).getAttribute('aria-label');
const cancelButton = (page: Page) => page.find('[data-action="voice-cancel"]');
/** Waits for the permission question: the answer lets the microphone be used. */
function permission() {
  const track = new FakeTrack();
  let allow!: () => void;
  let taps = 0;
  const stream = new Promise((resolve) => (allow = () => resolve({ getTracks: () => [track] })));
  return { track, allow: () => allow(), taps: () => taps, navigator: { mediaDevices: { getUserMedia: () => ((taps += 1), stream) } } };
}
/** The page's own events, such as pagehide and the return from the back cache. */
function pageEvents(): (type: string, extra?: Record<string, unknown>) => Promise<void> {
  const target = new EventTarget();
  vi.stubGlobal('addEventListener', target.addEventListener.bind(target));
  vi.stubGlobal('removeEventListener', target.removeEventListener.bind(target));
  return async (type, extra = {}) => {
    target.dispatchEvent(Object.assign(new Event(type), extra));
    await flush();
  };
}

describe('voice messages: keys', () => {
  it('lets a recording go on when Escape is pressed', async () => {
    const page = await open();
    await record(page);

    await press(page, page.doc.body, 'Escape');

    expect([recording(page), tracks[0]!.stopped, FakeXhr.sent.length]).toEqual([true, false, 0]);
  });

  it('seeks by two seconds with the arrow keys', async () => {
    const page = await open();
    await speak(page, 9000);
    await heard();

    await press(page, wave(page), 'ArrowRight');
    await press(page, wave(page), 'ArrowRight');
    const forward = position(page);
    await press(page, wave(page), 'ArrowLeft');

    expect([forward, position(page)]).toEqual(['4', '2']);
  });
});

describe('voice messages: a microphone that cannot be used', () => {
  it('says that it is not allowed, and asks again on the next tap', async () => {
    let taps = 0;
    const refuse = () => ((taps += 1), Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })));
    const page = await open({ navigator: { mediaDevices: { getUserMedia: refuse } } });

    await tapMic(page);
    // This Telegram does not know the question about its own permission.
    await vi.advanceTimersByTimeAsync(250);
    const line = [chips(page), page.byId('tray').querySelector('[data-action="mic-allow"]')];
    await tapMic(page);

    expect([line, taps, recording(page)]).toEqual([[[['Microphone', 'Not allowed']], null], 2, false]);
  });

  it('offers Telegram\'s own switch where Telegram says it holds the microphone back, and goes once it is on', async () => {
    const refuse = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    const page = await open({ navigator: { mediaDevices: { getUserMedia: refuse } }, webView: { web_app_check_media_access: ['media_access_checked', { supported: true, microphone: 'denied' }] } });

    await tapMic(page);
    const allow = page.byId('tray').querySelector('[data-action="mic-allow"]')!;
    fire(allow, 'click');
    const before = [chips(page), allow.textContent, page.posted];
    page.emitView('media_access_changed', { microphone: 'granted' });
    await flush();

    expect([before, chips(page)]).toEqual([[[['Microphone', 'Not allowed']], 'Allow', ['web_app_check_media_access', 'web_app_open_media_access_settings']], []]);
  });

  it('releases a microphone the recorder cannot start on', async () => {
    vi.spyOn(FakeRecorder.prototype, 'start').mockImplementation(() => {
      throw new Error('busy');
    });
    const page = await open();

    await tapMic(page);

    expect([chips(page), tracks[0]!.stopped, recording(page)]).toEqual([[['Microphone', 'Couldn’t start']], true, false]);
  });
});

describe('voice messages: the permission question', () => {
  it('is asked once for a second tap while it is open', async () => {
    const asking = permission();
    const page = await open({ navigator: asking.navigator });

    await tapMic(page);
    await tapMic(page);
    asking.allow();
    await flush();

    expect([asking.taps(), recording(page)]).toEqual([1, true]);
  });

  it('silences what was played while it was open before the recording starts', async () => {
    const asking = permission();
    const first = { getTracks: () => [new FakeTrack()] };
    let asked = 0;
    const page = await open({
      navigator: { mediaDevices: { getUserMedia: () => ((asked += 1) === 1 ? Promise.resolve(first) : asking.navigator.mediaDevices.getUserMedia()) } },
      send: [answered()],
    });
    await speak(page);
    await heard();
    await tapMic(page);
    await page.click(playButton(page));
    const during = FakeAudio.made[0]!.paused;

    asking.allow();
    await flush();

    expect([during, recording(page), FakeAudio.made[0]!.paused]).toEqual([false, true, true]);
  });

  it('records nothing for a chat that locked while it was open', async () => {
    const asking = permission();
    let release!: (reply: Reply) => void;
    const page = await open({ navigator: asking.navigator, send: [new Promise<Reply>((resolve) => (release = resolve))] });
    await submit(page, 'first');
    await tapMic(page);

    release(ok({ question: null, answer: null, notice: 'limit' }));
    await flush();
    asking.allow();
    await flush();

    expect([recording(page), asking.track.stopped]).toEqual([false, true]);
  });
});

describe('voice messages: what goes with a recording', () => {
  it('takes the quoted reply along', async () => {
    const page = await open({ send: [answered()] });
    await page.click(page.find('[data-action="more"]', list(page)));
    await page.click(page.find('[data-action="reply"]', list(page)));

    await speak(page);
    await heard();

    expect(sends(page)[0]!.reply).toEqual({ messageId: 2, quote: 'Your line manager approves it.' });
  });

  it('cannot be sent while another message waits for the answer', async () => {
    const page = await open({ send: [new Promise<Reply>(() => {})] });
    await submit(page, 'first');
    await submit(page, 'second');

    await record(page);
    const disabled = page.byId('rsend').disabled;
    await page.click(page.byId('rsend'));

    expect([disabled, recording(page), FakeXhr.sent.length]).toEqual([true, true, 0]);
  });
});

describe('voice messages: what else ends a recording', () => {
  it.each([
    ['the page is left', 'pagehide'],
    ['the system ends the track', 'ended'],
  ])('stops and releases the microphone when %s', async (_name, event) => {
    const leave = pageEvents();
    const page = await open();
    await record(page);

    if (event === 'ended') tracks[0]!.emit('ended');
    else await leave(event);

    expect([FakeRecorder.made[0]!.state, tracks[0]!.stopped]).toEqual(['inactive', true]);
  });
});

describe('voice messages: a recorder that does not finish', () => {
  const stuck = async () => {
    const page = await open({ send: [answered()] });
    FakeRecorder.slow = true;
    await record(page);
    FakeRecorder.made[0]!.ondataavailable!({ data: new Blob(['first part']) });
    await page.click(page.byId('rsend'));
    return page;
  };

  it('is waited for 3 seconds, then its parts are sent', async () => {
    await stuck();

    await vi.advanceTimersByTimeAsync(2999);
    const early = FakeXhr.sent.length;
    await vi.advanceTimersByTimeAsync(1);

    expect([early, FakeXhr.sent.length, await (FakeXhr.sent[0]!.body as Blob).text()]).toEqual([0, 1, 'first part']);
  });

  it('gives the send back and says that nothing was recorded when finishing fails', async () => {
    const page = await open({ send: [answered()] });
    await record(page);
    Object.defineProperty(FakeRecorder.made[0]!, 'mimeType', {
      get: () => {
        throw new Error('gone');
      },
    });

    await page.click(page.byId('rsend'));
    const line = chips(page);
    await submit(page, 'typed');

    expect([line, sends(page).map((body) => body.text)]).toEqual([[['Microphone', 'Nothing recorded']], ['typed']]);
  });
});

describe('voice messages: the details form flag', () => {
  it('is cleared once a send is answered', async () => {
    const page = await open({ history: { details: true }, send: [answered()] });
    await submit(page, 'typed');

    await tapMic(page);

    expect([recording(page), page.navigations]).toEqual([true, []]);
  });

  it('keeps the words of a heard recording for the form', async () => {
    const page = await open({ send: [{ status: 409, body: { state: 'details' } }] });

    await speak(page);
    await heard();

    expect([page.navigations, [...page.storage.values()].map((value) => (JSON.parse(value) as { text: string }).text)]).toEqual([['/app/details#tgWebAppData=TEST'], ['where is the ladder?']]);
  });
});

describe('voice messages: playing and the focus around a recording', () => {
  it('plays and moves nothing while a recording runs', async () => {
    const page = await open({ send: [answered()] });
    await speak(page);
    await heard();
    await record(page);

    await page.click(playButton(page));
    await press(page, wave(page), 'ArrowRight');

    expect([FakeAudio.made.length, label(page)]).toEqual([0, 'Play voice message']);
  });
});

describe('voice messages: an upload that fails', () => {
  it('is given up after 160 seconds, as a lost connection', async () => {
    vi.spyOn(FakeXhr.prototype, 'send').mockImplementation(function (this: FakeXhr) {
      FakeXhr.sent.push(this);
      if (this.timeout > 0) setTimeout(() => this.ontimeout?.(), this.timeout);
    });
    const page = await open();
    await speak(page);

    await vi.advanceTimersByTimeAsync(159_999);
    const early = retries(page);
    await vi.advanceTimersByTimeAsync(1);

    expect([early, retries(page)]).toEqual([0, 1]);
  });
});

describe('voice in a new chat that has no id yet', () => {
  const newChat = (page: Page) => page.click(page.byId('newchat'));
  it('has the microphone disabled, and starts no recording, while the first question is under way', async () => {
    const page = await open({ send: [new Promise<Reply>(() => {})] });
    await newChat(page);
    await submit(page, 'Where is the ladder?');

    await tapMic(page);

    expect([page.byId('mic').disabled, asked, recording(page)]).toEqual([true, 0, false]);
  });
});

describe('voice messages: the pill before the microphone runs', () => {
  it('releases the microphone allowed after a cancel', async () => {
    const asking = permission();
    const page = await open({ navigator: asking.navigator });
    await tapMic(page);

    await page.click(cancelButton(page));
    asking.allow();
    await flush();

    expect([asking.track.stopped, recording(page)]).toEqual([true, false]);
  });

  it('drops the first microphone when a new tap follows a cancel during its question', async () => {
    const first = permission();
    const second = permission();
    let taps = 0;
    const page = await open({ navigator: { mediaDevices: { getUserMedia: () => ((taps += 1) === 1 ? first : second).navigator.mediaDevices.getUserMedia() } } });
    await tapMic(page);
    await page.click(cancelButton(page));
    await tapMic(page);

    first.allow();
    await flush();
    second.allow();
    await flush();

    expect([first.track.stopped, second.track.stopped, recording(page)]).toEqual([true, false, true]);
  });

  it('moves the focus on to send once the microphone runs', async () => {
    const asking = permission();
    const page = await open({ navigator: asking.navigator });
    await tapMic(page);

    asking.allow();
    await flush();

    expect(page.doc.activeElement === page.byId('rsend')).toBe(true);
  });

  it('gives the composer and the microphone button back when the start fails', async () => {
    const page = await open({ navigator: { mediaDevices: { getUserMedia: () => Promise.reject(new Error('busy')) } } });

    await tapMic(page);

    expect([page.byId('pill').hidden, page.byId('mic').hidden, recording(page)]).toEqual([false, false, false]);
  });
});

const PICTURE = { name: 'shot.png', type: 'image/png', size: 1024 };

/** Chooses a picture for the tray; its upload is the next request, which `uploaded` answers. */
async function attach(page: Page): Promise<void> {
  const input = page.byId('pick-file');
  Object.assign(input, { files: [PICTURE] });
  fire(input, 'change');
  await flush();
}
const fileId = (at: number) => FakeXhr.sent[at]!.headers['x-file-id'];
const uploaded = (at: number) => answer(at, 200, { fileId: fileId(at), kind: 'image', name: PICTURE.name, bytes: PICTURE.size });
const requested = () => FakeXhr.sent.map((request) => request.request.replace('POST /api/chat/', ''));
const trayNames = (page: Page) => (page.byId('trayslot').classList.contains('on') ? page.byId('tray').querySelectorAll('.file-n').map((node) => node.textContent) : []);
const pictures = (page: Page) => bubbles(page).flatMap((bubble) => bubble.querySelectorAll('.shot').map((shot) => shot.getAttribute('alt')));

describe('voice messages: with files in the tray', () => {
  it('stands beside send, waits for the upload and goes as one message with the file and the quoted reply', async () => {
    const page = await open({ send: [answered()] });
    await page.click(page.find('[data-action="more"]', list(page)));
    await page.click(page.find('[data-action="reply"]', list(page)));
    await attach(page);
    const composer = [micShown(page), page.byId('go').classList.contains('on'), page.byId('pill').classList.contains('both')];

    await speak(page);
    const waiting = [requested(), pictures(page), trayNames(page)];
    await uploaded(0);
    await heard(1);

    expect(composer).toEqual([true, true, true]);
    expect(waiting).toEqual([['upload'], ['shot.png'], []]);
    expect(sends(page)).toEqual([{ initData: 'query_id=TEST', voice: true, clientId: FakeXhr.sent[1]!.headers['x-client-id'], reply: { messageId: 2, quote: 'Your line manager approves it.' }, files: [fileId(0)] }]);
    expect([pictures(page), transcripts(page), page.byId('pill').classList.contains('both')]).toEqual([['shot.png'], ['Transcript where is the ladder?'], false]);
  });

  it('keeps the recording and its file when it could not be heard, and Try again leaves a picture attached since in the tray', async () => {
    const page = await open({ send: [answered()] });
    await attach(page);
    await uploaded(0);
    await speak(page);

    await answer(1, 422, { state: 'voice_refused', reason: 'failed' });
    const kept = [bubbles(page).length, pictures(page), retries(page)];
    await attach(page);
    await uploaded(2);
    await page.click(page.find('[data-action="retry"]', list(page)));
    await heard(3);

    expect(kept).toEqual([1, ['shot.png'], 1]);
    expect([sends(page).map((body) => body.files), trayNames(page)]).toEqual([[[fileId(0)]], ['shot.png']]);
  });

  it('gives the file back to the tray when the recording is refused for good', async () => {
    const page = await open();
    await attach(page);
    await uploaded(0);
    await speak(page);

    await answer(1, 422, { state: 'voice_refused', reason: 'capped' });

    expect([bubbles(page).length, trayNames(page), sends(page)]).toEqual([0, ['shot.png', 'Voice message'], []]);
  });

  it('keeps the recording when its file fails to upload, and Try again sends it alone', async () => {
    const page = await open({ send: [answered()] });
    await attach(page);
    await speak(page);

    await answer(0, 422, { state: 'file_refused', reason: 'broken' });
    const kept = [bubbles(page).length, retries(page), trayNames(page)];
    await page.click(page.find('[data-action="retry"]', list(page)));
    await heard(1);

    expect(kept).toEqual([1, 1, ['shot.png']]);
    expect([sends(page).map((body) => [body.voice, body.files]), trayNames(page)]).toEqual([[[true, undefined]], []]);
  });

  it('takes the picture attached again by Try again, and waits until it is up', async () => {
    const page = await open({ send: [answered()] });
    await attach(page);
    await speak(page);
    await answer(0, 422, { state: 'file_refused', reason: 'broken' });

    await attach(page);
    await page.click(page.find('[data-action="retry"]', list(page)));
    const waiting = [requested(), pictures(page), trayNames(page)];
    await uploaded(1);
    await heard(2);

    expect(waiting).toEqual([['upload', 'upload'], ['shot.png'], []]);
    expect([sends(page).map((body) => [body.voice, body.files]), pictures(page), trayNames(page)]).toEqual([[[true, [fileId(1)]]], ['shot.png'], []]);
  });

  it('takes a picture attached after a try that failed before the recording was heard', async () => {
    const page = await open({ send: [answered()] });
    await attach(page);
    await speak(page);
    await answer(0, 422, { state: 'file_refused', reason: 'broken' });
    await page.click(page.find('[data-action="retry"]', list(page)));
    // The connection is gone: nothing of the recording reached the server.
    FakeXhr.sent[1]!.onerror!();
    await flush();

    await attach(page);
    await uploaded(2);
    await page.click(page.find('[data-action="retry"]', list(page)));
    await heard(3);

    expect(sends(page).map((body) => body.files)).toEqual([[fileId(2)]]);
  });

  it('leaves a picture in the tray when the recording may already be stored as it was sent', async () => {
    const page = await open({ send: [{ status: 0, body: null }, answered()] });
    await attach(page);
    await speak(page);
    await answer(0, 422, { state: 'file_refused', reason: 'broken' });
    await page.click(page.find('[data-action="retry"]', list(page)));
    await heard(1);

    await attach(page);
    await uploaded(2);
    await page.click(page.find('[data-action="retry"]', list(page)));
    await flush();

    expect([sends(page).map((body) => body.files), trayNames(page)]).toEqual([[undefined, undefined], ['shot.png']]);
  });

  it('sends the recording alone when its only file is cancelled on the way', async () => {
    const page = await open({ send: [answered()] });
    await attach(page);
    await speak(page);

    await page.click(page.find('[data-action="file-cancel"]', list(page)));
    await heard(1);

    expect([sends(page).map((body) => [body.voice, body.files]), bubbles(page).length, pictures(page)]).toEqual([[[true, undefined]], 1, []]);
  });

  it.each([
    ['gone on the server, with the file added again', { status: 410, body: { state: 'files_gone' } }, [], true],
    ['refused together for their pages', { status: 422, body: { state: 'file_refused', reason: 'pages', limit: 30 } }, ['shot.png', 'These PDFs'], false],
  ])('keeps a heard recording whose files are %s, to be sent again without a second hearing', async (_name, reply, tray, readded) => {
    const page = await open({ send: [reply, answered()] });
    await attach(page);
    await uploaded(0);
    await speak(page);
    await heard(1);

    const kept = [bubbles(page).length, retries(page), trayNames(page)];
    if (readded) {
      await attach(page);
      await uploaded(2);
    }
    await page.click(page.find('[data-action="retry"]', list(page)));
    await flush();

    expect(kept).toEqual([1, 1, tray]);
    expect([requested().filter((path) => path === 'voice').length, sends(page)[1]!.files, sends(page)[1]!.clientId === sends(page)[0]!.clientId]).toEqual([1, [fileId(readded ? 2 : 0)], true]);
  });

  it('waits with its file while Rais answers, and goes by itself after the answer', async () => {
    let release!: (reply: Reply) => void;
    const first = new Promise<Reply>((resolve) => (release = resolve));
    const page = await open({ send: [first, answered()] });
    await submit(page, 'first');
    await attach(page);
    await uploaded(0);

    await speak(page);
    const row = page.byId('waiting').textContent;
    release(answered({ question: { id: 10, at: '2026-03-10T10:00:00.500Z' }, answer: { id: 11, at: '2026-03-10T10:00:00.800Z', markdown: 'First.' } }));
    // It goes once the answer is on the page in full.
    await vi.advanceTimersByTimeAsync(3000);
    await heard(1);

    expect([row.includes('Voice message, 0:02'), row.includes('shot.png'), trayNames(page)]).toEqual([true, true, []]);
    expect(sends(page).map((body) => [body.voice, body.files])).toEqual([[undefined, undefined], [true, [fileId(0)]]]);
    expect([page.byId('waiting').textContent, pictures(page)]).toEqual(['', ['shot.png']]);
  });

  it('draws a stored recording with its files as a tile that opens nothing', async () => {
    const rows = [{ id: 5, role: 'user', at: '2026-03-10T09:00:00.000Z', markdown: '[image: shot.png]\n[voice message] where is the ladder?' }];
    const page = await open({ rows });
    const bubble = bubbles(page)[0]!;

    expect([bubble.querySelector('.fchip .file-n')!.textContent, bubble.querySelector('.vname')!.textContent, transcripts(page), bubble.querySelectorAll('[data-action="photo-open"]').length]).toEqual(['shot.png', 'Voice message', ['Transcript where is the ladder?'], 0]);
  });
});

describe('voice messages: the microphone in Telegram for Android', () => {
  const drop = (page: Page) => page.click(page.find('[data-action="voice-cancel"]'));
  async function once(page: Page): Promise<void> {
    await record(page);
    await drop(page);
  }

  it('is asked for once: between two recordings it is kept and hears nothing', async () => {
    const page = await open({ platform: 'android' });
    await once(page);
    const between = [tracks[0]!.enabled, tracks[0]!.stopped];

    await record(page);

    expect([between, asked, tracks[0]!.enabled, recording(page)]).toEqual([[false, false], 1, true, true]);
  });

  it('is stopped at once on the iPhone, which remembers the answer itself', async () => {
    const page = await open({ platform: 'ios' });

    await once(page);
    const stopped = tracks[0]!.stopped;
    await once(page);

    expect([stopped, asked]).toEqual([true, 2]);
  });

  it('is let go after 10 minutes without a recording, not a moment before', async () => {
    const page = await open({ platform: 'android' });
    await once(page);

    await vi.advanceTimersByTimeAsync(599_999);
    const before = tracks[0]!.stopped;
    await vi.advanceTimersByTimeAsync(1);
    const after = tracks[0]!.stopped;
    await once(page);

    expect([before, after, asked]).toEqual([false, true, 2]);
  });

  it.each([
    ['the page is hidden', (page: Page) => {
      Object.assign(page.doc, { visibilityState: 'hidden' });
      fire(page.doc.body, 'visibilitychange');
      Object.assign(page.doc, { visibilityState: 'visible' });
      return Promise.resolve();
    }],
    ['Telegram minimises the app', (page: Page) => page.telegram('deactivated')],
    ['the system ends it', () => Promise.resolve(tracks[0]!.emit('ended'))],
    ['it stays muted', async () => {
      tracks[0]!.emit('mute');
      await vi.advanceTimersByTimeAsync(1000);
    }],
  ])('is let go once %s', async (_name, happen) => {
    const page = await open({ platform: 'android' });
    await once(page);

    await happen(page);
    const stopped = tracks[0]!.stopped;
    await once(page);

    expect([stopped, asked]).toEqual([true, 2]);
  });

  it('is asked for once more when the kept one turns out dead', async () => {
    const page = await open({ platform: 'android' });
    await once(page);
    vi.spyOn(FakeRecorder.prototype, 'start').mockImplementationOnce(() => {
      throw new Error('dead');
    });

    await record(page);

    expect([asked, tracks[0]!.stopped, tracks[1]!.stopped, recording(page), chips(page)]).toEqual([2, true, false, true, []]);
  });
});
