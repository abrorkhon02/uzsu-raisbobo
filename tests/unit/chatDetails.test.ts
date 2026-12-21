import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type Reply } from '../helpers/miniApp';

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

  it('goes to the details form once for the start parameter details', async () => {
    const storage = new Map<string, string>();

    const first = await openPage('index.html', { storage, startParam: 'details', replies: { '/api/chat/history': [HISTORY] } });
    expect(first.navigations).toEqual(['/app/details#tgWebAppData=TEST']);
    expect(first.requests).toEqual([]);

    const again = await openPage('index.html', { storage, startParam: 'details', replies: { '/api/chat/history': [HISTORY] } });
    expect(again.navigations).toEqual([]);
    expect(again.requests).toEqual([{ path: '/api/chat/history', body: { initData: 'query_id=TEST' } }]);
  });
});
