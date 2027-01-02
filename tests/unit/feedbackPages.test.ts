import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply, formOpen } from '../helpers/miniApp';

// The feedback form and "My cases": the real page offers them from the composer and calls the feedback endpoint.

const ok = (body: unknown): Reply => ({ status: 200, body });
const READERS = ok({ readers: ['Anna Weber', 'Bek Aliev'], named: true, shown: 'shown-1' });
const START = ok({ country: 'DE', kinds: ['IDEA', 'FEEDBACK', 'PERSON', 'COMPLIANCE'], textMax: 1200, subjectsMax: 5 });
const KEY = 'K7QM-2XPA-9RTD-4HWE';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The server's word on a typed message that holds these keys, with their places in it. */
const refusedFor = (message: string, ...keys: string[]): Reply => ok({ state: 'access_key', keys: keys.map((key) => [message.indexOf(key), message.indexOf(key) + key.length]) });

type Answer = (body: Record<string, unknown>) => Reply | Promise<Reply>;

let local = new Map<string, string>();
let clipboard: string[] = [];

beforeEach(() => {
  local = new Map();
  clipboard = [];
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The chat with feedback switched on; `ops` answers the feedback call by its `op`, `serve` any other path. */
async function open(ops: Record<string, Answer> = {}, serve: Record<string, Answer> = {}, launch: Partial<OpenOptions> = {}): Promise<Page> {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
    removeItem: (key: string) => void local.delete(key),
  });
  const answers: Record<string, Answer> = { start: () => START, readers: () => READERS, ...ops };
  const page = await openPage('index.html', {
    ...launch,
    navigator: { clipboard: { writeText: (text: string) => Promise.resolve(void clipboard.push(text)) } },
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [], feedback: true }),
      '/api/chat/feedback': (body) => answers[body.op as string]?.(body) ?? { status: 500, body: null },
      ...serve,
    },
  });
  // The page announces a cleared composer with an event of its own, which the stand-in DOM cannot dispatch.
  const composer = page.byId('text');
  Object.assign(composer, { dispatchEvent: (event: Event) => fire(composer, event.type) });
  return page;
}

const press = (page: Page, selector: string): Promise<void> => page.click(page.find(selector));
const act = (page: Page, action: string): Promise<void> => press(page, `[data-action="${action}"]`);
const said = (page: Page, selector: string): string => page.find(selector).textContent;

/** The form or the page Feedback over the chat, by its typed command, which leaves the field empty. */
async function fromChat(page: Page, to: 'form' | 'list'): Promise<void> {
  await sendText(page, to === 'form' ? '/feedback' : '/my_feedback');
}

const write = (page: Page, text: string): Promise<void> => page.type(page.find('.fbta'), text);

async function pick(page: Page, row: string, choice: string, id: string): Promise<void> {
  await act(page, row);
  await press(page, `[data-action="${choice}"][data-id="${id}"]`);
}

async function sendText(page: Page, value: string): Promise<void> {
  await page.type(page.byId('text'), value);
  await page.click(page.byId('go'));
}

const calls = (page: Page, op: string): Record<string, unknown>[] =>
  page.requests
    .filter((request) => request.path === '/api/chat/feedback')
    .map((request) => request.body as Record<string, unknown>)
    .filter((body) => body.op === op);

/** Everything the page holds in words: what is drawn, what stands in a field, and what either storage keeps. */
const kept = (page: Page): string =>
  JSON.stringify([
    page.doc.body.textContent,
    page.doc.body.querySelectorAll('input, textarea').map((node) => node.value),
    [...page.storage],
    [...local],
  ]);

describe('the feedback pages', () => {
  it('sends a named report, says Sent, and opens My feedback from there', async () => {
    const page = await open({
      people: () => ok({ people: [] }),
      send: () => ok({ state: 'sent', reference: 'F-12' }),
      cases: () => ok({ cases: [{ reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10' }] }),
    });
    await fromChat(page, 'form');
    await pick(page, 'fb-kind', 'fb-set-kind', 'IDEA');
    await act(page, 'fb-about');
    await page.type(page.find('.fbfind'), 'Dilnoza');
    await vi.advanceTimersByTimeAsync(300);
    await act(page, 'fb-written');
    await press(page, '.fbclose');
    await write(page, 'A shared calendar');

    await act(page, 'fb-send');

    expect(calls(page, 'send')).toEqual([
      {
        initData: 'query_id=TEST',
        op: 'send',
        kind: 'IDEA',
        country: 'DE',
        globalOnly: false,
        persons: [{ name: 'Dilnoza' }],
        request: expect.stringMatching(UUID) as string,
        text: 'A shared calendar',
        anonymous: false,
        shown: 'shown-1',
      },
    ]);
    expect([said(page, '.toast span'), page.find('.fbpage').hidden]).toEqual(['Sent', true]);

    await press(page, '.toast .onward');

    expect([page.find('.fbmine').hidden, said(page, '.fbmine h2'), said(page, '.fbch')]).toEqual([false, 'Feedback', 'A shared calendar']);
  });

  it('says Sent after an anonymous report, offers the key, closes on Done without asking, and keeps neither the key nor the text', async () => {
    const page = await open({ send: () => ok({ state: 'sent', key: KEY }) });
    const held = telegramHolds();
    await fromChat(page, 'form');
    await act(page, 'fb-anon');
    await write(page, 'The treasurer signs alone');
    await act(page, 'fb-send');
    expect([said(page, '.fbkey h3'), said(page, '#fbwant'), said(page, '.fbcode'), said(page, '#fbonce'), calls(page, 'send')[0]?.anonymous]).toEqual([
      'Sent',
      'Want to read replies? Keep this key.',
      'K7QM-2XPA-9RTD-4HWE',
      'It is shown once.',
      true,
    ]);
    expect(held).toEqual({ closing: false, swipes: true });
    await act(page, 'fb-copy');
    expect(clipboard).toEqual(['K7QM-2XPA-9RTD-4HWE']);

    // A second tap meant for Send, in whose place Done now stands.
    await act(page, 'fb-done');
    expect(page.find('.fbpage').hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    await act(page, 'fb-done');

    expect([page.find('.fbpage').hidden, page.doc.body.querySelector('#fbasktitle')]).toEqual([true, null]);
    expect(kept(page)).not.toContain('K7QM');
    expect(kept(page)).not.toContain('treasurer');
  });

  it.each([
    ['brings no keyboard up on a phone', { coarsePointer: true }, false],
    ['may go back to the field with a mouse', { finePointer: true }, true],
  ])('after a report opened by /feedback is sent or left, the page %s', async (_name, pointer, focused) => {
    const page = await open({ send: () => ok({ state: 'sent', reference: 'F-14' }) }, {}, pointer);
    const after = async (leave: () => Promise<void>): Promise<boolean[]> => {
      await sendText(page, '/feedback');
      await write(page, 'The lift is stuck');
      await leave();
      return [page.find('.fbpage').hidden, page.doc.activeElement === page.byId('text')];
    };

    expect(await after(() => act(page, 'fb-send'))).toEqual([true, focused]);
    expect(await after(() => page.back())).toEqual([true, focused]);
  });

  it('keeps the focus on Seen by when asking again who reads fails once more', async () => {
    const page = await open({ readers: () => ({ status: 500, body: null }) });
    await fromChat(page, 'form');
    const again = page.find('[data-action="fb-reload"]');
    again.focus();

    await page.click(again);

    expect(page.doc.activeElement?.dataset.action).toBe('fb-reload');
  });

  it('turns the Anonymous switch where it stands, so that it moves rather than jumps', async () => {
    const page = await open();
    await fromChat(page, 'form');
    const standing = page.find('[data-action="fb-anon"]');

    await act(page, 'fb-anon');

    expect([page.find('[data-action="fb-anon"]') === standing, standing.getAttribute('aria-checked')]).toEqual([true, 'true']);
  });

  it('shows the new readers when they changed, and sends again only on a second press', async () => {
    const replies = [ok({ state: 'readers_changed', readers: ['Cara Diaz'], named: true, shown: 'shown-2' }), ok({ state: 'sent', reference: 'F-13' })];
    const page = await open({ send: () => replies.shift()! });
    await fromChat(page, 'form');
    await write(page, 'The room is double booked');

    await act(page, 'fb-send');

    expect([said(page, '[data-action="fb-seen"] .tx'), said(page, '.fbform [role="alert"]')]).toEqual(['Cara', 'The readers have changed']);
    expect([page.find('.fbpage').hidden, page.find('.fbta').value, page.doc.body.querySelector('.toast'), calls(page, 'send').length]).toEqual([
      false,
      'The room is double booked',
      null,
      1,
    ]);

    await act(page, 'fb-send');

    expect(calls(page, 'send').map(({ shown }) => shown)).toEqual(['shown-1', 'shown-2']);
    expect(said(page, '.toast span')).toBe('Sent');

    // The word about the last report does not stand over the next one.
    await fromChat(page, 'form');
    expect([page.find('.fbpage').hidden, page.doc.body.querySelectorAll('.toast').filter((node) => !node.classList.contains('leaving')).length]).toEqual([false, 0]);
  });

  it('repeats the request id after a lost answer, and takes a new one once the text is edited', async () => {
    const page = await open({ send: () => Promise.reject(new Error('offline')) });
    await fromChat(page, 'form');
    await write(page, 'The heating is off');

    await act(page, 'fb-send');
    expect(said(page, '.fbfoot [role="alert"]')).toBe('Not sent. Try again.');
    await act(page, 'fb-send');
    await write(page, 'The heating is off again');
    await act(page, 'fb-send');

    const [first, second, third] = calls(page, 'send').map(({ request }) => request as string);
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    expect(third).toMatch(UUID);
    expect(third).not.toBe(first);
  });

  it('keeps the readers of the later choice when those of an earlier one arrive late', async () => {
    let release: (reply: Reply) => void = () => {};
    const slow = new Promise<Reply>((resolve) => {
      release = resolve;
    });
    const page = await open({
      readers: ({ kind }) => (kind === 'IDEA' ? slow : kind === 'COMPLIANCE' ? ok({ readers: ['Cara Diaz'], named: true, shown: 'shown-3' }) : READERS),
    });
    await fromChat(page, 'form');
    await pick(page, 'fb-kind', 'fb-set-kind', 'IDEA');
    // The names before only fade out: nobody is told them as the readers of the new choice.
    expect(page.find('[data-action="fb-seen"] .fbgone').getAttribute('aria-hidden')).toBe('true');
    expect(page.find('[data-action="fb-seen"]').getAttribute('aria-label')).toBeNull();
    await pick(page, 'fb-kind', 'fb-set-kind', 'COMPLIANCE');

    release(ok({ readers: ['Emil Faber'], named: true, shown: 'shown-2' }));
    await vi.advanceTimersByTimeAsync(0);

    expect(said(page, '[data-action="fb-seen"] .tx')).toBe('Cara');
  });

  it('opens a case by its key, adds details and withdraws it after asking', async () => {
    const report = { reference: 'F-7', kind: 'COMPLIANCE', country: 'DE', anonymous: true, status: 'SEEN', result: null, text: 'A receipt is missing', day: '2026-03-02', entries: [] };
    const added = { ...report, entries: [{ by: 'you', text: 'It was on Friday', day: '2026-03-10' }] };
    const page = await open({
      cases: () => ok({ cases: [] }),
      case: () => ok({ state: 'done', case: report }),
      details: () => ok({ state: 'done', case: added }),
      withdraw: () => ok({ state: 'done', case: { ...added, status: 'WITHDRAWN' } }),
    });
    await fromChat(page, 'list');
    await act(page, 'fbc-key');
    await page.type(page.find('.fbkeyf'), KEY);

    await act(page, 'fbc-open');
    expect([said(page, '.fbchip'), said(page, '.fbtext')]).toEqual(['Seen', 'A receipt is missing']);

    await page.type(page.find('.fbans input'), 'It was on Friday');
    await act(page, 'fbc-more');
    expect([said(page, '.fbq'), page.find('.fbans input').value]).toEqual(['It was on Friday', '']);

    await act(page, 'fbc-ask');
    expect([said(page, '#fbcasktitle'), calls(page, 'withdraw')]).toEqual(['Withdraw this report?', []]);
    await press(page, '.row2 [data-action="fbc-withdraw"]');

    expect(calls(page, 'case')).toEqual([{ initData: 'query_id=TEST', op: 'case', key: 'K7QM-2XPA-9RTD-4HWE' }]);
    expect(calls(page, 'details')).toEqual([{ initData: 'query_id=TEST', op: 'details', key: 'K7QM-2XPA-9RTD-4HWE', text: 'It was on Friday' }]);
    expect(calls(page, 'withdraw')).toEqual([{ initData: 'query_id=TEST', op: 'withdraw', key: 'K7QM-2XPA-9RTD-4HWE' }]);
    expect([said(page, '.fbchip'), page.find('.fbmine .fbfoot').hidden]).toEqual(['Withdrawn', true]);
  });

  it('takes the feedback command and a message with an access key out of the chat and into their pages', async () => {
    const command = await open();
    await sendText(command, '/feedback some words');
    expect([command.find('.fbpage').hidden, command.find('.fbta').value, command.byId('text').value]).toEqual([false, 'some words', '']);
    expect(command.requests.filter((request) => request.path === '/api/chat/send')).toEqual([]);

    const message = `what about ${KEY}`;
    const direct = await open({}, { '/api/chat/send': () => refusedFor(message, KEY) });
    await sendText(direct, message);
    expect([said(direct, '.fbmine h2'), direct.find('.fbkeyf').value]).toEqual(['Open with a key', 'K7QM-2XPA-9RTD-4HWE']);
    expect(said(direct, '#msgs')).not.toContain('K7QM');
    expect(JSON.stringify([[...direct.storage], [...local]])).not.toContain('K7QM');

    let release: (reply: Reply) => void = () => {};
    const running = new Promise<Reply>((resolve) => {
      release = resolve;
    });
    const behind = await open({}, { '/api/chat/send': (body) => (body.text === 'how do I join' ? running : refusedFor(message, KEY)) });
    await sendText(behind, 'how do I join');
    await sendText(behind, message);
    expect(behind.requests.filter((request) => request.path === '/api/chat/send')).toHaveLength(1);
    expect(JSON.stringify([[...behind.storage], [...local]])).not.toContain('K7QM');

    release(ok({ question: { id: 1, role: 'user', at: '2026-03-10T12:00:00.000Z', markdown: 'how do I join' }, answer: { id: 2, role: 'rais', at: '2026-03-10T12:00:01.000Z', markdown: 'Ask your branch.' } }));
    // The waiting message goes once the answer before it has come into view.
    await vi.advanceTimersByTimeAsync(5000);

    expect([said(behind, '.fbmine h2'), behind.find('.fbkeyf').value]).toEqual(['Open with a key', 'K7QM-2XPA-9RTD-4HWE']);
    expect(said(behind, '#msgs')).not.toContain('K7QM');
    expect(JSON.stringify([[...behind.storage], [...local]])).not.toContain('K7QM');
  });

  it('offers the row Feedback of My profile, and nothing of it in the plus, only while the server says feedback is on', async () => {
    const offered = async (page: Page): Promise<number[]> => {
      await sendText(page, '/settings');
      return [page.find('.stpage').querySelectorAll('[data-id="feedback"]').length, page.byId('attach').querySelectorAll('button').filter((node) => /feedback/i.test(node.textContent)).length];
    };

    expect(await offered(await open())).toEqual([1, 0]);
    expect(await offered(await open({}, { '/api/chat/conversations': () => ok({ conversations: [] }) }))).toEqual([0, 0]);
  });

  it('lays the form over the page Feedback and goes back to it, where what was sent is listed', async () => {
    const cases: unknown[] = [];
    const page = await open({
      cases: () => ok({ cases }),
      send: () => {
        cases.push({ reference: 'F-15', kind: 'IDEA', status: 'RECEIVED', text: 'A quiet room', day: '2026-03-10' });
        return ok({ state: 'sent', reference: 'F-15' });
      },
    });
    const standing = () => [page.find('.fbpage').hidden, page.find('.fbmine').hidden, page.find('.fbmine').inert, said(page, '.fbmine h2')];
    await sendText(page, '/settings');
    await act(page, 'st-open"][data-id="feedback');

    await act(page, 'fbc-give');
    const over = [...standing(), said(page, '.fbpage .mback')];
    await page.back();
    const returned = standing();
    await act(page, 'fbc-give');
    await write(page, 'A quiet room');
    await act(page, 'fb-send');

    expect({ over, returned, sent: standing(), listed: said(page, '.fbch'), toast: [said(page, '.toast span'), page.doc.body.querySelector('.toast .onward')] }).toEqual({
      over: [false, false, true, 'Feedback', 'Feedback'],
      returned: [true, false, false, 'Feedback'],
      sent: [true, false, false, 'Feedback'],
      listed: 'A quiet room',
      toast: ['Sent', null],
    });
  });

  it('leaves words of the command in the chat while the form holds others, and sends new words on their own', async () => {
    const replies: Reply[] = [{ status: 500, body: null }, ok({ state: 'sent', reference: 'F-14' })];
    const page = await open({ send: () => replies.shift()! });
    await fromChat(page, 'form');
    await write(page, 'The heating');
    await act(page, 'fb-send');
    await act(page, 'fb-back');

    await sendText(page, '/feedback The lights');
    expect([page.find('.fbpage').hidden, page.find('.fbta').value, page.byId('text').value]).toEqual([false, 'The heating', '/feedback The lights']);
    await write(page, 'The lights');
    await act(page, 'fb-send');

    const [first, second] = calls(page, 'send');
    expect([first!.text, second!.text]).toEqual(['The heating', 'The lights']);
    expect(second!.request).not.toBe(first!.request);
  });

  it.each([
    ['what about K7QM-2XPA-9RTD-4HWE', ['K7QM-2XPA-9RTD-4HWE'], 'what about', 'K7QM-2XPA-9RTD-4HWE'],
    ['K7QM-2XPA-9RTD-4HWE!', ['K7QM-2XPA-9RTD-4HWE'], '', 'K7QM-2XPA-9RTD-4HWE'],
    ['Open it with K, 7, Q, M, 2, X, P, A, 9, R, T, D, 4, H, W, E please', ['K, 7, Q, M, 2, X, P, A, 9, R, T, D, 4, H, W, E'], 'Open it with please', 'K 7 Q M 2 X P A 9 R T D 4 H W E'],
    ['Open from 10am till 12pm, my key is K7QM 2XPA 9RTD 4HWE', ['K7QM 2XPA 9RTD 4HWE'], 'Open from 10am till 12pm, my key is', 'K7QM 2XPA 9RTD 4HWE'],
    ['K7QM 2XPA 9RTD 4HWE or ABCD 2XPA 9RTD 4HWE', ['K7QM 2XPA 9RTD 4HWE', 'ABCD 2XPA 9RTD 4HWE'], 'or', 'K7QM 2XPA 9RTD 4HWE'],
  ])('gives back what was written beside an access key: %s', async (message, keys, left, key) => {
    const page = await open({}, { '/api/chat/send': () => refusedFor(message, ...keys) });

    await sendText(page, message);

    expect([page.byId('text').value, page.find('.fbkeyf').value]).toEqual([left, key]);
  });

  it('leaves no access key in the thread when the field has no room for the words beside it', async () => {
    const message = `what about ${KEY}`;
    let answer: (reply: Reply) => void = () => {};
    const page = await open({}, { '/api/chat/send': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await sendText(page, message);
    page.byId('text').value = 'm'.repeat(3996);

    answer(refusedFor(message, KEY));
    await flush();

    expect(page.find('.fbkeyf').value).toBe('K7QM-2XPA-9RTD-4HWE');
    expect(said(page, '#msgs')).toContain('what about');
    expect(said(page, '#msgs')).not.toContain('K7QM');
  });

  /** Telegram's own ways out as the page holds them, last call first. */
  const telegramHolds = (): { closing: boolean; swipes: boolean } => {
    const held = { closing: false, swipes: true };
    Object.assign((globalThis as unknown as { Telegram: { WebApp: object } }).Telegram.WebApp, {
      enableClosingConfirmation: () => (held.closing = true),
      disableClosingConfirmation: () => (held.closing = false),
      disableVerticalSwipes: () => (held.swipes = false),
      enableVerticalSwipes: () => (held.swipes = true),
    });
    return held;
  };

  it('asks before unsent words are left behind but not before a key or while a send runs, and holds Telegram meanwhile', async () => {
    let release: (reply: Reply) => void = () => {};
    const heldBack = (): Promise<Reply> =>
      new Promise((resolve) => {
        release = resolve;
      });
    const sends: Array<() => Reply | Promise<Reply>> = [() => ok({ state: 'sent', key: KEY }), heldBack];
    const page = await open({
      send: () => sends.shift()!(),
      details: heldBack,
      cases: () => ok({ cases: [{ reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10' }] }),
      case: () => ok({ state: 'done', case: { reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10', entries: [] } }),
    });
    const held = telegramHolds();
    const question = (id: string): string | null => (page.find(`#${id}`)?.closest('.fbdlg')?.hidden === false ? said(page, `#${id}`) : null);
    await fromChat(page, 'form');
    await act(page, 'fb-anon');
    await write(page, 'The door');
    expect(held).toEqual({ closing: true, swipes: false });

    await page.back();
    expect(question('fbasktitle')).toBe('Discard this report?');
    await press(page, '.mb[data-action="fb-stay"]');
    expect([page.find('.fbpage').hidden, page.find('.fbta').value]).toEqual([false, 'The door']);
    await act(page, 'fb-back');
    await act(page, 'fb-discard');
    expect([page.find('.fbpage').hidden, page.find('.fbta').value, held]).toEqual([true, '', { closing: false, swipes: true }]);

    await fromChat(page, 'form');
    await act(page, 'fb-anon');
    await write(page, 'The window');
    await act(page, 'fb-send');
    expect(held).toEqual({ closing: false, swipes: true });
    await page.back();
    expect([page.find('.fbpage').hidden, question('fbasktitle')]).toEqual([true, null]);

    await fromChat(page, 'list');
    await press(page, '[data-action="fbc-case"]');
    await page.type(page.find('.fbans input'), 'It is broken again');
    expect(held).toEqual({ closing: true, swipes: false });
    await page.back();
    expect(question('fbcasktitle')).toBe('Discard your words?');
    await press(page, '.mb[data-action="fbc-stay"]');
    await press(page, '#newchat');
    expect([question('fbcasktitle'), page.find('.fbmine').hidden]).toEqual(['Discard your words?', false]);
    await act(page, 'fbc-discard');
    expect([page.find('.fbmine').hidden, held]).toEqual([true, { closing: false, swipes: true }]);

    await fromChat(page, 'form');
    await act(page, 'fb-anon');
    await write(page, 'The roof');
    await act(page, 'fb-send');
    await page.back();
    expect([page.find('.fbpage').hidden, question('fbasktitle'), held.closing]).toEqual([true, null, true]);
    release(ok({ state: 'sent', key: KEY }));
    await flush();
    expect([page.find('.fbpage').hidden, said(page, '.fbcode'), held.closing]).toEqual([false, 'K7QM-2XPA-9RTD-4HWE', false]);
    await vi.advanceTimersByTimeAsync(600);
    await act(page, 'fb-done');

    await fromChat(page, 'list');
    await press(page, '[data-action="fbc-case"]');
    await page.type(page.find('.fbans input'), 'Still broken');
    await act(page, 'fbc-more');
    await page.back();
    expect([question('fbcasktitle'), held.closing]).toEqual([null, true]);
    release(ok({ state: 'done', case: { reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10', entries: [] } }));
    await flush();
    expect(held).toEqual({ closing: false, swipes: true });

    await press(page, '[data-action="fbc-case"]');
    await page.type(page.find('.fbans input'), 'Still broken');
    await act(page, 'fbc-more');
    await page.back();
    release({ status: 500, body: null });
    await flush();
    expect(page.doc.body.querySelectorAll('.toast span').map((node) => node.textContent)).toContain('Not sent. Try again.');
  });

  it('holds Telegram for a key that came while another page held words, until the key has been on the page', async () => {
    let release: (reply: Reply) => void = () => {};
    const mine = { reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10' };
    const page = await open({
      send: () => new Promise((resolve) => (release = resolve)),
      cases: () => ok({ cases: [mine] }),
      case: () => ok({ state: 'done', case: { ...mine, entries: [] } }),
    });
    const held = telegramHolds();
    await fromChat(page, 'form');
    await act(page, 'fb-anon');
    await write(page, 'The roof');
    await act(page, 'fb-send');
    await page.back();
    await fromChat(page, 'list');
    await press(page, '[data-action="fbc-case"]');
    await page.type(page.find('.fbans input'), 'It is broken again');
    release(ok({ state: 'sent', key: KEY }));
    await flush();
    const covered = page.find('.fbpage').hidden;
    await page.type(page.find('.fbans input'), '');
    expect([covered, held.closing]).toEqual([true, true]);

    await press(page, '.toast .onward');

    expect([said(page, '.fbcode'), held.closing]).toEqual(['K7QM-2XPA-9RTD-4HWE', false]);
  });

  it('keeps what came back from a refusal with no key to cut out of it in the page only, until the field is emptied or sent', async () => {
    const message = 'The key of my report, so that you can look it up: K7QM / 2XPA / 9RTD / 4HWE';
    const details: Reply = { status: 409, body: { state: 'details' } };
    const replies: Reply[] = [ok({ state: 'access_key' }), details, details];
    const page = await open({}, { '/api/chat/send': () => replies.shift()! });
    await sendText(page, message);
    await page.back();
    expect(page.byId('text').value).toBe(message);

    await sendText(page, `${message} thanks`);
    expect([formOpen(page), JSON.stringify([...page.storage]).includes('K7QM')]).toEqual([true, false]);
    await page.back();

    await page.type(page.byId('text'), '');
    await sendText(page, 'Where do I join');
    expect(page.storage.get('rais.draft')).toContain('"text":"Where do I join"');

    const closed: Reply[] = [ok({ state: 'access_key' }), { status: 403, body: { state: 'not_available' } }];
    const shut = await open({}, { '/api/chat/send': () => closed.shift()! });
    await sendText(shut, message);
    await shut.back();
    await sendText(shut, `${message} thanks`);
    expect([shut.requests.filter((request) => request.path === '/api/chat/send').length, JSON.stringify([...shut.storage]).includes('K7QM')]).toEqual([2, false]);

    const answered = ok({ question: { id: 1, role: 'user', at: '2026-03-10T12:00:00.000Z', markdown: 'thanks' }, answer: { id: 2, role: 'rais', at: '2026-03-10T12:00:01.000Z', markdown: 'Noted.' } });
    const taken: Reply[] = [ok({ state: 'access_key' }), answered, details];
    const sent = await open({}, { '/api/chat/send': () => taken.shift()! });
    await sendText(sent, message);
    await sent.back();
    await sendText(sent, `${message} thanks`);
    // The answer comes into view before the next question is taken.
    await vi.advanceTimersByTimeAsync(5000);
    await sendText(sent, 'Where do I join');
    expect(sent.storage.get('rais.draft')).toContain('"text":"Where do I join"');
  });

  it('offers the report of a late access key instead of covering a feedback page', async () => {
    let answer: (reply: Reply) => void = () => {};
    const page = await open({}, { '/api/chat/send': () => new Promise<Reply>((resolve) => (answer = resolve)) });
    await sendText(page, KEY);
    await fromChat(page, 'form');
    await write(page, 'Half written');

    answer(refusedFor(KEY, KEY));
    await flush();

    expect([page.find('.fbpage').hidden, page.find('.fbmine').hidden, said(page, '#toastw .toast span')]).toEqual([false, true, 'That was an access key']);
    await press(page, '[data-nav="go"]');
    expect([page.find('.fbmine').hidden, page.find('.fbkeyf').value]).toEqual([false, KEY]);
  });

  it('takes the command to the form from the chat and the answer page, and stores none of its words', async () => {
    const chat = await open({}, { '/api/chat/send': () => ok({ state: 'feedback' }) });
    await sendText(chat, '/feedback@rais_bot fix the door');
    expect([chat.find('.fbta').value, chat.requests.filter((request) => request.path === '/api/chat/send').length]).toEqual(['fix the door', 0]);
    await act(chat, 'fb-back');
    // What only the server takes for the command, such as a spoken one, leaves the chat and opens the form.
    await sendText(chat, 'slash feedback');
    expect([chat.find('.fbpage').hidden, said(chat, '#msgs').includes('slash feedback')]).toEqual([false, false]);

    let late: (reply: Reply) => void = () => {};
    const unaware = { '/api/chat/conversations': () => ok({ conversations: [] }), '/api/chat/send': () => new Promise<Reply>((resolve) => (late = resolve)) };
    const busy = await open({}, unaware);
    await sendText(busy, '/feedback the lift');
    await fromChat(busy, 'form');
    await write(busy, 'Half written');
    late(ok({ state: 'feedback' }));
    await flush();
    expect([busy.find('.fbta').value, busy.byId('text').value]).toEqual(['Half written', '/feedback the lift']);

    const answer = await openPage('answer', {
      pathname: '/a/Abcd1234Efgh5678Ijkl90',
      serve: {
        '/api/answers/Abcd1234Efgh5678Ijkl90': () => ok({ question: 'Q', createdAt: '2026-03-10T10:00:00Z', removeAt: '2026-04-09T10:00:00Z', markdown: 'An answer', sources: [] }),
        '/api/chat/conversations': () => ok({ conversations: [], feedback: true }),
        '/api/chat/feedback': (body) => (body.op === 'check' ? ok({ holds: body.text === KEY }) : { status: 400, body: null }),
      },
    });
    await sendText(answer, '/feedback: the door');
    expect([answer.navigations, answer.storage.get('rais.followup'), answer.byId('text').value]).toEqual([['/app#tgWebAppData=TEST'], '{"feedback":true}', '/feedback: the door']);
    const stored = JSON.stringify([...answer.storage]);
    await sendText(answer, KEY);
    expect([answer.navigations.length, JSON.stringify([...answer.storage]), said(answer, '#followup-status')]).toEqual([1, stored, 'Follow-up wasn’t sent']);
    // Ordinary words that look like a key go on once the server says that they are none.
    await sendText(answer, 'Is the boat open from 10am till 12pm?');
    await flush();
    expect([answer.navigations.length, answer.storage.get('rais.followup')]).toEqual([2, '{"pageId":"Abcd1234Efgh5678Ijkl90","text":"Is the boat open from 10am till 12pm?"}']);

    const arrived = await openPage('index.html', {
      storage: new Map([['rais.followup', '{"feedback":true}']]),
      serve: {
        '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
        '/api/chat/conversations': () => ok({ conversations: [], feedback: true }),
        '/api/chat/feedback': (body) => (body.op === 'start' ? START : READERS),
      },
    });
    expect([arrived.find('.fbpage').hidden, arrived.find('.fbta').value]).toEqual([false, '']);
  });

  it.each(['/cases', '/my-cases', '/my-feedback', '/my_feedback', '/My_Cases'])('opens My feedback for %s and sends nothing', async (typed) => {
    const page = await open({ cases: () => ok({ cases: [] }) });

    await sendText(page, typed);

    expect([calls(page, 'cases').length, page.byId('text').value, page.requests.filter(({ path }) => path === '/api/chat/send')]).toEqual([1, '', []]);
  });

  it('keeps /cases working and unlisted while /my_feedback is offered', async () => {
    const page = await open({ cases: () => ok({ cases: [] }) });

    await page.type(page.byId('text'), '/cases');
    await flush();
    const offered = page.byId('composer').querySelectorAll('.atpanel .n').map((node) => node.textContent);
    await page.click(page.byId('go'));

    expect([offered, offered.includes('/cases'), calls(page, 'cases').length]).toEqual([['/my_feedback'], false, 1]);
  });

  it('opens the page Feedback for the start_param cases, which buttons sent earlier carry', async () => {
    const page = await open({ cases: () => ok({ cases: [] }) }, {}, { startParam: 'cases', authDate: '1773144000' });
    await flush();

    expect([page.find('.fbmine').hidden, said(page, '.fbmine h2'), calls(page, 'cases').length]).toEqual([false, 'Feedback', 1]);
  });

  it('shuts the plus past the daily limit and still gives feedback under My profile', async () => {
    const page = await open({ cases: () => ok({ cases: [] }) }, { '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false, limit: true }) }, { userId: 7, userName: 'Lena' });

    expect(page.byId('add').disabled).toBe(true);
    await press(page, '#menubtn');
    await press(page, '.merow');
    await act(page, 'st-open"][data-id="feedback');
    await act(page, 'fbc-give');

    expect([page.find('.fbpage').hidden, page.find('.fbta').disabled]).toEqual([false, false]);
  });
});
