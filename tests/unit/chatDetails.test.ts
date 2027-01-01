import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, formOpen, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
import { isOpen } from '../helpers/tasksPage';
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

/** A call held open until the test answers it. */
function held() {
  let resolve!: (reply: Reply) => void;
  const call = new Promise<Reply>((done) => (resolve = done));
  return {
    call,
    async answer(reply: Reply): Promise<void> {
      resolve(reply);
      await flush();
    },
  };
}

const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const OWED = ok({ rows: [], details: true });
const SAVED = ok({ state: 'saved', waiting: false });
const SAVED_BEFORE = ok({ ...(FIRST_TIME.body as object), saved: true });

/** The chat of Timur, who has a menu row of their own. */
const timur = (replies: NonNullable<OpenOptions['replies']> = {}, options: OpenOptions = {}) =>
  openPage('index.html', {
    userId: 7,
    userName: 'Timur',
    ...options,
    replies: { '/api/chat/history': [HISTORY], '/api/details/get': [FIRST_TIME], '/api/details/save': [SAVED], ...replies },
  });

const say = async (page: Page, words: string): Promise<void> => {
  await page.type(page.byId('text'), words);
  await page.click(page.byId('go'));
};
const toProfile = async (page: Page): Promise<void> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.merow'));
};
const toDetails = async (page: Page): Promise<void> => {
  await toProfile(page);
  await page.click(page.find('[data-action="st-open"][data-id="details"]'));
};
const toMain = async (page: Page): Promise<void> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('[data-nav="main"]'));
};
const newChat = (page: Page) => page.click(page.byId('newchat'));
const openChat = (page: Page) => page.click(page.find('button', page.byId('done')));
const focused = (page: Page): string => (page.doc.activeElement === page.doc.body ? 'body' : page.doc.activeElement.id || page.doc.activeElement.className);

/** Uploads that the test answers, or never does. */
function uploads() {
  const sent: Array<{ status: number; responseText: string; onload?: () => void }> = [];
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {};
      status = 0;
      responseText = '';
      open(): void {}
      setRequestHeader(): void {}
      abort(): void {}
      send(): void {
        sent.push(this);
      }
    },
  );
  return {
    async refuse(): Promise<void> {
      Object.assign(sent[0]!, { status: 409, responseText: JSON.stringify({ state: 'details' }) }).onload!();
      await flush();
    },
  };
}
const attach = async (page: Page): Promise<void> => {
  Object.assign(page.byId('pick-file'), { files: [{ name: 'a.pdf', type: 'application/pdf', size: 10 }] });
  fire(page.byId('pick-file'), 'change');
  await flush();
};

describe('words given back for the details form', () => {
  it('keeps the words and the named page of a chat refused while another was on screen, through saving the form', async () => {
    const refused = held();
    const page = await timur({
      '/api/details/get': [SAVED_BEFORE],
      '/api/chat/mentions': [ok({ rows: [{ kind: 'page', id: 'ferry-plan', name: 'Ferry timetable' }], kinds: [] })],
      '/api/chat/send': [refused.call, new Promise<Reply>(() => {})],
    });
    await page.type(page.byId('text'), 'Check @Ferry');
    await vi.advanceTimersByTimeAsync(100);
    await page.click(page.find('.atpanel [role="option"]'));
    await page.click(page.byId('go'));
    await newChat(page);
    await refused.answer(DETAILS_FIRST);
    await toDetails(page);
    await page.click(page.byId('submit'));
    // The words are not sent, so the end screen leads back to them.
    expect(page.byId('done').hidden).toBe(false);
    await openChat(page);
    await toMain(page);

    expect([formOpen(page), page.byId('text').value]).toEqual([false, 'Check']);
    await page.click(page.byId('go'));
    expect(sent(page).at(-1)).toEqual({ text: 'Check', mentions: [{ kind: 'page', id: 'ferry-plan' }] });
  });

  it('neither doubles the words nor asks for the form again on coming back to a chat', async () => {
    const page = await timur({ '/api/chat/history': [OWED], '/api/chat/send': [DETAILS_FIRST] });
    await say(page, 'Hello');
    await page.back();
    await newChat(page);
    await say(page, 'Second');
    await page.back();
    await toMain(page);

    expect([formOpen(page), page.byId('text').value]).toEqual([false, 'Hello']);
  });

  it('leaves words that no longer fit beside what was typed since as a question not sent', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call] });
    await say(page, 'a'.repeat(3000));
    await page.type(page.byId('text'), 'b'.repeat(2000));
    await refused.answer(DETAILS_FIRST);

    expect([formOpen(page), page.byId('text').value.length, page.byId('msgs').querySelectorAll('[data-action="retry"]').length]).toEqual([true, 2000, 1]);
  });

  it('brings the form before a recording once a question was refused for it', async () => {
    const taken = vi.fn(() => Promise.resolve({ getTracks: () => [] }));
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported = () => true;
      start(): void {}
    });
    const page = await timur({ '/api/chat/send': [DETAILS_FIRST] }, { navigator: { mediaDevices: { getUserMedia: taken } } });
    await say(page, 'Hello');
    await page.back();
    await page.type(page.byId('text'), '');

    await page.click(page.byId('mic'));

    expect([formOpen(page), taken.mock.calls.length]).toEqual([true, 0]);
  });
});

describe('a save of the details inside the app', () => {
  it('leaves the kept copy of a question at its uploads in place', async () => {
    uploads();
    const page = await timur();
    await attach(page);
    await say(page, 'Minutes of Monday');

    const kept = () => JSON.parse(page.storage.get('rais.draft') ?? 'null') as { text: string } | null;

    await toDetails(page);
    const over = kept()?.text;
    await page.back();

    expect([over, kept()?.text]).toEqual(['Minutes of Monday', 'Minutes of Monday']);
  });

  it('is kept also where the storage throws', async () => {
    const page = await timur();
    await toDetails(page);
    const refuse = () => {
      throw new Error('denied');
    };
    Object.assign((globalThis as unknown as { sessionStorage: object }).sessionStorage, { getItem: refuse, setItem: refuse, removeItem: refuse });

    await page.click(page.byId('submit'));

    expect([page.byId('done').hidden, page.byId('submit').disabled]).toEqual([false, false]);
  });

  it('says only Saved to somebody who corrects their email while a half written text stands in the chat', async () => {
    const page = await timur({ '/api/details/get': [SAVED_BEFORE] });
    await page.type(page.byId('text'), 'Half a thought');
    await toDetails(page);
    await page.type(page.byId('email'), 'timur@example.org');

    await page.click(page.byId('submit'));

    expect([page.byId('done').hidden, page.byId('savednote').hidden, page.byId('savednote').textContent]).toEqual([true, false, 'Saved']);
  });

  it('keeps the app on the end screen for words in the field whose file the form refused', async () => {
    const upload = uploads();
    const page = await timur({ '/api/details/get': [SAVED_BEFORE] });
    await page.type(page.byId('text'), 'Here is the receipt');
    await attach(page);
    await upload.refuse();

    await page.click(page.byId('submit'));

    expect([page.byId('done').hidden, page.byId('text').value]).toEqual([false, 'Here is the receipt']);
  });
});

describe('My details over what is open', () => {
  it('closes the side menu of a phone first', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call] });
    await say(page, 'Hello');
    await page.click(page.byId('menubtn'));

    await refused.answer(DETAILS_FIRST);

    expect([formOpen(page), page.byId('menubtn').getAttribute('aria-expanded')]).toEqual([true, 'false']);
  });

  it('closes another page first, so that the way back leads to the chat', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/conversations': [ok({ conversations: [], tasks: true })] });
    await say(page, 'Hello');
    await page.click(page.byId('menubtn'));
    await page.click(page.find('.tasksrow'));

    await refused.answer(DETAILS_FIRST);

    expect([formOpen(page), page.find('.mback', page.find('.dtpage')).textContent]).toEqual([true, 'Chat']);
    await page.back();
    expect([formOpen(page), page.doc.body.querySelectorAll('.tkpage').filter((node) => !node.inert && !node.hidden).length]).toEqual([false, 0]);
  });

  it('closes a sheet first', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/settings': [ok({ reminders: 0, notes: { enabled: true, count: 0 }, skills: 0, me: { key: 'tm', role: 'IT officer', face: null } })] });
    await say(page, 'Hello');
    await toProfile(page);
    await page.click(page.find('.mechange'));

    await refused.answer(DETAILS_FIRST);

    expect([formOpen(page), page.doc.body.querySelectorAll('.sheet.pics').filter((node) => !node.classList.contains('leaving')).length]).toEqual([true, 0]);
  });

  it('waits behind a half written report, and comes once that page is left', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/conversations': [ok({ conversations: [], feedback: true })] });
    await say(page, 'Hello');
    await toProfile(page);
    await page.click(page.find('[data-action="st-open"][data-id="feedback"]'));
    await page.type(page.find('.fbta'), 'The heating');

    await refused.answer(DETAILS_FIRST);
    expect([formOpen(page), isOpen(page, '.fbpage'), page.find('.fbta').value]).toEqual([false, true, 'The heating']);

    await page.back();

    expect([formOpen(page), isOpen(page, '.fbpage'), page.find('.fbta').value]).toEqual([true, false, 'The heating']);
  });

  it('waits behind the question whether to discard an anonymous report', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/conversations': [ok({ conversations: [], feedback: true })] });
    await say(page, 'Hello');
    await toProfile(page);
    await page.click(page.find('[data-action="st-open"][data-id="feedback"]'));
    await page.click(page.find('[data-action="fb-anon"]'));
    await page.type(page.find('.fbta'), 'The heating');
    await page.back();

    await refused.answer(DETAILS_FIRST);
    expect(formOpen(page)).toBe(false);

    await page.click(page.find('.mb[data-action="fb-discard"]'));

    expect([formOpen(page), isOpen(page, '.fbpage')]).toEqual([true, false]);
  });

  it.each([
    ['a finger', false, 'menubtn'],
    ['a mouse', true, 'text'],
  ])('gives the focus to the chat on Open chat with %s, My profile staying out of reach', async (_name, finePointer, there) => {
    const page = await timur({}, { finePointer });
    await toDetails(page);
    await page.click(page.byId('submit'));

    await openChat(page);

    expect([formOpen(page), focused(page), page.find('.stpage').inert]).toEqual([false, there, true]);
  });

  it('gives the focus to the chat when it returns there by itself', async () => {
    const page = await timur({ '/api/details/save': [SAVED_WAITING] }, { finePointer: true });
    await toDetails(page);
    await page.click(page.byId('submit'));

    await vi.advanceTimersByTimeAsync(RETURN_MS);
    await flush();

    expect([formOpen(page), focused(page)]).toEqual([false, 'text']);
  });

  it('stands once when it is opened again while it is still closing', async () => {
    const page = await timur();
    await toDetails(page);
    // It slides away and has not arrived yet.
    Object.assign(page.find('.dtpage'), { getAnimations: () => [{ finished: new Promise(() => {}), cancel() {} }] });
    await page.back();

    await page.click(page.find('[data-action="st-open"][data-id="details"]'));

    expect([page.doc.body.querySelectorAll('.dtpage').length, page.doc.body.querySelectorAll('#name').length]).toEqual([1, 1]);
  });
});
