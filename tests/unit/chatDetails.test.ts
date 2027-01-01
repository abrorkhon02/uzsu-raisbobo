import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, formOpen, openPage, type Page, type Reply } from '../helpers/miniApp';
import { RETURN_MS } from '../../site/chat/assets/details.js';

// The chat and the details form as one Mini App session: the chat boots from its real shell and opens the form in
// itself, and a second boot over the same sessionStorage is the app opened again.

const HISTORY: Reply = { status: 200, body: { rows: [] } };
const DETAILS_FIRST: Reply = { status: 409, body: { state: 'details' } };
const FIRST_TIME: Reply = { status: 200, body: { name: 'Timur Saidov', email: 'timur.saidov@example.org', position: 'Treasurer', saved: false, place: { country: 'DE', team: 'finance-coop', position: 'officer', title: '' } } };
const SAVED_WAITING: Reply = { status: 200, body: { state: 'saved', waiting: true } };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const PAGE = 'Abcd1234Efgh5678Ijkl_-';

/** The questions a page sent, without the launch data and the client id. */
const sent = (page: Page): unknown[] =>
  page.requests
    .filter((request) => request.path === '/api/chat/send')
    .map((request) => {
      const { initData: _initData, clientId: _clientId, ...rest } = request.body as Record<string, unknown>;
      return rest;
    });

/** A follow-up from an answer page that the form stopped, and its thread opened after the form. */
async function refusedFollowUp() {
  const storage = new Map([['rais.followup', JSON.stringify({ pageId: PAGE, text: 'What does the second point mean?' })]]);
  await openPage('index.html', { storage, replies: { '/api/chat/history': [HISTORY], '/api/chat/send': [DETAILS_FIRST] } });
  const back = await openPage('index.html', { storage, replies: { '/api/chat/history': [HISTORY] } });
  return { storage, back };
}

describe('chat and the details form', () => {
  it('gives a message refused for the form back to the composer after the form is saved, in the same page', async () => {
    const page = await openPage('index.html', {
      replies: {
        '/api/chat/history': [HISTORY],
        '/api/chat/send': [DETAILS_FIRST],
        '/api/details/get': [FIRST_TIME],
        '/api/details/save': [SAVED_WAITING],
      },
    });
    await page.type(page.byId('text'), 'When is the next meeting?');
    await page.click(page.byId('go'));
    expect([page.navigations, formOpen(page)]).toEqual([[], true]);

    await page.click(page.byId('submit'));
    // A message that is not sent keeps the app open: the end screen leads to it.
    await vi.advanceTimersByTimeAsync(5000);
    expect([formOpen(page), page.byId('done').hidden]).toEqual([true, false]);
    await page.click(page.find('button', page.byId('done')));

    expect([formOpen(page), page.byId('text').value, [...page.storage.keys()], page.closes(), page.navigations]).toEqual([false, 'When is the next meeting?', [], 0, []]);
  });

  it('shows the chat, and closes nothing, once Rais is answering a question asked in Telegram', async () => {
    const page = await openPage('index.html', { userId: 7, userName: 'Timur', replies: { '/api/chat/history': [HISTORY], '/api/details/get': [FIRST_TIME], '/api/details/save': [SAVED_WAITING] } });
    await page.click(page.byId('menubtn'));
    await page.click(page.find('.merow'));
    await page.click(page.find('[data-action="st-open"][data-id="details"]'));

    await page.click(page.byId('submit'));
    expect([page.byId('answering').hidden, formOpen(page)]).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(RETURN_MS);
    await flush();

    expect([formOpen(page), page.find('.stpage').hidden, page.closes(), page.navigations]).toEqual([false, true, 0, []]);
  });

  it('goes to the details form once for the start parameter details, so going back does not loop', async () => {
    const storage = new Map<string, string>();
    const launch = { storage, startParam: 'details', authDate: '1796000000', replies: { '/api/chat/history': [HISTORY] } };

    const first = await openPage('index.html', launch);
    expect(first.navigations).toEqual(['/app/details#tgWebAppData=TEST']);
    expect(first.requests).toEqual([]);

    const again = await openPage('index.html', launch);
    expect(again.navigations).toEqual([]);
    expect(again.requests).toEqual([
      { path: '/api/chat/history', body: { initData: 'query_id=TEST' } },
      { path: '/api/chat/unload', body: { initData: 'query_id=TEST' } },
      { path: '/api/chat/mentions', body: { initData: 'query_id=TEST', query: '' } },
      { path: '/api/chat/positions', body: { initData: 'query_id=TEST' } },
      { path: '/api/chat/conversations', body: { initData: 'query_id=TEST' } },
    ]);
  });

  it('opens the form again when the group link is opened again in the same browser tab', async () => {
    const storage = new Map<string, string>();
    const replies = { '/api/chat/history': [HISTORY] };
    await openPage('index.html', { storage, startParam: 'details', authDate: '1796000000', replies });

    const reopened = await openPage('index.html', { storage, startParam: 'details', authDate: '1796000060', replies });

    expect(reopened.navigations).toEqual(['/app/details#tgWebAppData=TEST']);
  });

  it('sends the quoted reply with the message after the form', async () => {
    const storage = new Map<string, string>();
    const history: Reply = { status: 200, body: { rows: [{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' }] } };
    const chat = await openPage('index.html', { storage, replies: { '/api/chat/history': [history], '/api/chat/send': [DETAILS_FIRST] } });
    await chat.click(chat.find('[data-action="reply"]'));
    await chat.type(chat.byId('text'), 'And who is that?');
    await chat.click(chat.byId('go'));

    const back = await openPage('index.html', { storage, replies: { '/api/chat/history': [history] } });
    expect(back.find('.replybar').textContent).toBe('Replying to RaisYour line manager approves it.');
    await back.click(back.byId('go'));

    expect(sent(back)).toEqual([{ text: 'And who is that?', reply: { messageId: 2, quote: 'Your line manager approves it.' } }]);
  });

  it('keeps the quoted reply when the history is reloaded after the form', async () => {
    const storage = new Map([['rais.draft', JSON.stringify({ text: 'And who is that?', reply: { messageId: 2, quote: 'Line manager', label: 'Quoting', icon: 'quote' }, pageId: null })]]);
    const history: Reply = { status: 200, body: { rows: [{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Line manager approves it.' }] } };
    const back = await openPage('index.html', { storage, replies: { '/api/chat/history': [{ status: 500, body: null }, history] } });

    await back.click(back.find('[data-action="reload"]'));
    await back.click(back.byId('go'));

    expect(sent(back)).toEqual([{ text: 'And who is that?', reply: { messageId: 2, quote: 'Line manager' } }]);
  });

  it('sends a follow-up with its answer page after the form', async () => {
    const { storage, back } = await refusedFollowUp();
    expect(back.byId('text').value).toBe('What does the second point mean?');

    await back.click(back.byId('go'));

    expect(sent(back)).toEqual([{ new: 'thread', text: 'What does the second point mean?', pageId: PAGE }]);
    expect([...storage]).toEqual([['rais.open', JSON.stringify({ conversation: 'new', thread: { pageId: PAGE } })]]);
  });

  it('leaves the kept follow-up to the composer when a suggestion is tapped', async () => {
    const { back } = await refusedFollowUp();

    await back.click(back.byId('chattl').querySelector('.way')!);
    await back.click(back.find('[data-action="suggest"]'));

    expect(sent(back)).toEqual([{ text: 'Remind me about Friday at 9' }]);
  });

  it('keeps asking about the answer page of its thread after the kept follow-up is erased', async () => {
    const { back } = await refusedFollowUp();

    await back.type(back.byId('text'), '');
    await back.type(back.byId('text'), 'Who is the treasurer?');
    await back.click(back.byId('go'));

    expect(sent(back)).toEqual([{ new: 'thread', text: 'Who is the treasurer?', pageId: PAGE }]);
  });
});
