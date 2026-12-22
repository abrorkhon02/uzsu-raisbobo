import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChat } from '../../site/chat/assets/chat.js';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// Voice messages on the chat page: the real shell and module, with stand-ins for the recorder, the microphone, the
// player and the upload request. The clock is faked, so a recording lasts as long as a test lets it.

class FakeTrack {
  stopped = false;
  private readonly listeners = new Map<string, () => void>();
  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }
  emit(type: string): void {
    this.listeners.get(type)?.();
  }
  stop(): void {
    this.stopped = true;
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
  send(body: unknown): void {
    this.body = body;
    FakeXhr.sent.push(this);
  }
  abort(): void {}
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
let released: string[] = [];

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
  released = [];
  let made = 0;
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  vi.stubGlobal('Audio', FakeAudio);
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${(made += 1)}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void released.push(url));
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

async function record(page: Page, ms = 2000): Promise<void> {
  await page.click(page.byId('mic'));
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
  it('is there while the composer is empty, and not beside typed text or a waiting file', async () => {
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

    expect(seen).toEqual([true, false, true, false]);
  });

  it.each([
    ['WebM', ['audio/webm;codecs=opus'], true],
    ['MP4', ['audio/mp4'], true],
    ['Ogg', ['audio/ogg;codecs=opus'], true],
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
    ['off', 'Rais can’t listen yet', false],
    ['too_big', 'Too large to send', false],
    ['too_long', 'Over 5 minutes', false],
    ['capped', 'Up to 10 voice messages a day', false],
    ['budget', 'Can’t listen right now', false],
    ['empty', 'No speech in it', false],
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

  it('stops when the page is hidden and keeps what it has', async () => {
    const page = await open();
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
    ['one with a caption', 'For the office\n[voice message] where is it?', ['Voice message', 'For the office'], ['Transcript where is it?']],
    ['a forwarded one', '[forwarded from Aziza]\n[voice message] where is it?', [null, '[forwarded from Aziza][voice message] where is it?'], []],
    ['a marker further down', 'One\nTwo\n[voice message] where is it?', [null, 'OneTwo[voice message] where is it?'], []],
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

  it('releases the recording once its bubble is gone', async () => {
    const page = await open();
    await speak(page);
    const held = [...released];

    await answer(0, 422, { state: 'voice_refused', reason: 'empty' });

    expect([held, released]).toEqual([[], ['blob:test/1']]);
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

  it.each([
    [null, { text: 'where is the ladder?' }],
    ['page-1', null],
  ])('with the answer page %s open gives the composer %o', async (pageId, draft) => {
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
    if (pageId !== null) chat.keep({ reply: null, pageId });

    release(unanswered);
    await flush();

    expect(chat.state.draft).toEqual(draft);
  });
});

describe('voice messages: a person who owes the details form', () => {
  it('goes to the form on a tap, without the microphone being asked', async () => {
    const page = await open({ history: { details: true } });

    await page.click(page.byId('mic'));

    expect([page.navigations, asked, recording(page)]).toEqual([['/app/details#tgWebAppData=TEST'], 0, false]);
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

  it('starts no retry of a failed question either', async () => {
    const page = await open({ send: [{ status: 500, body: null }] });
    await submit(page, 'first');
    FakeRecorder.slow = true;
    await speak(page);

    await page.click(page.find('[data-action="retry"]', list(page)));
    const between = sends(page).length;
    FakeRecorder.made[0]!.deliver();
    await flush();

    expect([between, FakeXhr.sent.length, bubbles(page).length]).toEqual([1, 1, 1]);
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
