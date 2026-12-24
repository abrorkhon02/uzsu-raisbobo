import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { openPage, type Page, type Reply } from '../helpers/miniApp';

// The feedback form and "My cases": the real page offers them from the composer and calls the feedback endpoint.

const ok = (body: unknown): Reply => ({ status: 200, body });
const READERS = ok({ readers: ['Anna Weber', 'Bek Aliev'], shown: 'shown-1' });
const START = ok({ country: 'DE', kinds: ['IDEA', 'FEEDBACK', 'PERSON', 'COMPLIANCE'], textMax: 1200, subjectsMax: 5 });
const KEY = 'K7QM-2XPA-9RTD-4HWE';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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
async function open(ops: Record<string, Answer> = {}, serve: Record<string, Answer> = {}): Promise<Page> {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
    removeItem: (key: string) => void local.delete(key),
  });
  const answers: Record<string, Answer> = { start: () => START, readers: () => READERS, ...ops };
  const page = await openPage('index.html', {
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

/** The plus menu of the composer, then one of its entries. */
async function fromMenu(page: Page, action: 'feedback-open' | 'cases-open'): Promise<void> {
  await press(page, '#add');
  await act(page, action);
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
  it('sends a named report, says Sent, and opens My cases from there', async () => {
    const page = await open({
      people: () => ok({ people: [] }),
      send: () => ok({ state: 'sent', reference: 'F-12' }),
      cases: () => ok({ cases: [{ reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10' }] }),
    });
    await fromMenu(page, 'feedback-open');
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

    expect([page.find('.fbmine').hidden, said(page, '.fbmine h2'), said(page, '.fbch')]).toEqual([false, 'My cases', 'A shared calendar']);
  });

  it('shows an anonymous key once, asks before it is lost, and keeps neither the key nor the text', async () => {
    const page = await open({ send: () => ok({ state: 'sent', key: KEY }) });
    await fromMenu(page, 'feedback-open');
    await act(page, 'fb-anon');
    await write(page, 'The treasurer signs alone');
    await act(page, 'fb-send');
    expect([said(page, '.fbcode'), calls(page, 'send')[0]?.anonymous]).toEqual(['K7QM-2XPA-9RTD-4HWE', true]);

    await act(page, 'fb-done');

    expect([said(page, '#fbasktitle'), said(page, '.fbcode')]).toEqual(['Close without copying the key?', 'K7QM-2XPA-9RTD-4HWE']);
    await press(page, '.row2 [data-action="fb-stay"]');
    await act(page, 'fb-copy');
    expect(clipboard).toEqual(['K7QM-2XPA-9RTD-4HWE']);

    await act(page, 'fb-done');

    expect(page.find('.fbpage').hidden).toBe(true);
    expect(kept(page)).not.toContain('K7QM');
    expect(kept(page)).not.toContain('treasurer');
  });

  it('shows the new readers when they changed, and sends again only on a second press', async () => {
    const replies = [ok({ state: 'readers_changed', readers: ['Cara Diaz'], shown: 'shown-2' }), ok({ state: 'sent', reference: 'F-13' })];
    const page = await open({ send: () => replies.shift()! });
    await fromMenu(page, 'feedback-open');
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
  });

  it('repeats the request id after a lost answer, and takes a new one once the text is edited', async () => {
    const page = await open({ send: () => Promise.reject(new Error('offline')) });
    await fromMenu(page, 'feedback-open');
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
      readers: ({ kind }) => (kind === 'IDEA' ? slow : kind === 'COMPLIANCE' ? ok({ readers: ['Cara Diaz'], shown: 'shown-3' }) : READERS),
    });
    await fromMenu(page, 'feedback-open');
    await pick(page, 'fb-kind', 'fb-set-kind', 'IDEA');
    await pick(page, 'fb-kind', 'fb-set-kind', 'COMPLIANCE');

    release(ok({ readers: ['Emil Faber'], shown: 'shown-2' }));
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
    await fromMenu(page, 'cases-open');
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
    const direct = await open({}, { '/api/chat/send': () => ok({ state: 'access_key' }) });
    await sendText(direct, message);
    expect([said(direct, '.fbmine h2'), direct.find('.fbkeyf').value]).toEqual(['Open with a key', 'K7QM-2XPA-9RTD-4HWE']);
    expect(said(direct, '#msgs')).not.toContain('K7QM');
    expect(JSON.stringify([[...direct.storage], [...local]])).not.toContain('K7QM');

    let release: (reply: Reply) => void = () => {};
    const running = new Promise<Reply>((resolve) => {
      release = resolve;
    });
    const behind = await open({}, { '/api/chat/send': (body) => (body.text === 'how do I join' ? running : ok({ state: 'access_key' })) });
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

  it('offers Feedback and My cases in the menu only while the server says feedback is on', async () => {
    const hidden = (page: Page): boolean[] => ['feedback-open', 'cases-open'].map((action) => page.find(`[data-action="${action}"]`).hidden);

    const on = await open();
    expect(hidden(on)).toEqual([false, false]);

    const off = await open({}, { '/api/chat/conversations': () => ok({ conversations: [] }) });
    expect(hidden(off)).toEqual([true, true]);
  });
});
