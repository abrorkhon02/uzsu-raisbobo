import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type Page, type Reply } from '../helpers/miniApp';

// The chat and the details form as one Mini App session: both pages boot from their real shells and share
// sessionStorage, as they do in the WebView.

const HISTORY: Reply = { status: 200, body: { rows: [] } };
const DETAILS_FIRST: Reply = { status: 409, body: { state: 'details' } };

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
  it('gives a message refused for the form back to the composer after the form is saved', async () => {
    const storage = new Map<string, string>();
    const chat = await openPage('index.html', { storage, replies: { '/api/chat/history': [HISTORY], '/api/chat/send': [DETAILS_FIRST] } });
    await chat.type(chat.byId('text'), 'When is the next meeting?');
    await chat.click(chat.byId('go'));
    expect(chat.navigations).toEqual(['/app/details#tgWebAppData=TEST']);

    const form = await openPage('details.html', {
      storage,
      replies: {
        '/api/details/get': [{ status: 200, body: { name: 'Timur Saidov', email: 'timur.saidov@example.org', position: 'Treasurer', saved: false } }],
        '/api/details/save': [{ status: 200, body: { state: 'saved', waiting: true } }],
      },
    });
    await form.click(form.byId('submit'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(form.closes()).toBe(0);
    await form.click(form.find('button', form.byId('done')));
    expect(form.navigations).toEqual(['/app#tgWebAppData=TEST']);

    const back = await openPage('index.html', { storage, replies: { '/api/chat/history': [HISTORY] } });
    expect(back.byId('text').value).toBe('When is the next meeting?');
    expect([...storage.keys()]).toEqual([]);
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
