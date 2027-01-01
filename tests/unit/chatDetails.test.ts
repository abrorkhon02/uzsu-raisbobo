import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fire } from '../helpers/fakeDom';
import { flush, formOpen, openPage, windowOf, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';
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
    const head = page.find('.mhead', page.find('.dtpage'));
    expect([page.byId('answering').hidden, formOpen(page)]).toEqual([false, true]);
    expect([head.children.map((node) => node.textContent), head.className]).toEqual([['My profile', 'My details'], 'mhead']);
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
    async arrive(): Promise<void> {
      Object.assign(sent[0]!, { status: 200, responseText: JSON.stringify({ fileId: 'f1' }) }).onload!();
      await flush();
    },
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

  it('says only Saved where the only thing not sent is a file that was refused', async () => {
    const page = await timur({ '/api/chat/history': [OWED], '/api/details/get': [SAVED_BEFORE] });
    Object.assign(page.byId('pick-file'), { files: [{ name: 'a.exe', type: 'application/x-msdownload', size: 10 }] });
    fire(page.byId('pick-file'), 'change');
    await flush();
    await toDetails(page);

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

const FEEDBACK = ok({ conversations: [], feedback: true });
const toForm = async (page: Page): Promise<void> => {
  await toProfile(page);
  await page.click(page.find('[data-action="st-open"][data-id="feedback"]'));
  await page.click(page.find('[data-action="fbc-give"]'));
  await page.type(page.find('.fbta'), 'The heating');
};
/** A question refused for the form while a half written report stands on My profile. */
async function refusedBehindReport(): Promise<Page> {
  const refused = held();
  const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/conversations': [FEEDBACK] });
  await say(page, 'Hello');
  await toForm(page);
  await refused.answer(DETAILS_FIRST);
  return page;
}
/** The menu beside the chat of a wide window, with the name of one chat being changed when a question is refused. */
async function refusedWhileRenaming(): Promise<Page> {
  windowOf(1440, 900);
  const refused = held();
  const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/conversations': [ok({ conversations: [{ id: 'c1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:30:00.000Z' }] })] }, { finePointer: true });
  await say(page, 'Hello');
  await page.click(page.find('[data-nav="rowmenu"]', page.byId('drawer')));
  await page.click(page.find('[data-nav="rename"]', page.byId('navpop')));
  await page.type(page.find('.rin', page.byId('drawer')), 'Budget 2027');
  await refused.answer(DETAILS_FIRST);
  return page;
}

describe('My details that comes by itself', () => {
  it('waits while the menu of a phone is open, and comes over the chat once it closes', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call] });
    await say(page, 'Hello');
    await page.click(page.byId('menubtn'));
    await refused.answer(DETAILS_FIRST);
    expect([formOpen(page), page.byId('menubtn').getAttribute('aria-expanded')]).toEqual([false, 'true']);

    await page.back();

    expect([formOpen(page), page.find('.mback', page.find('.dtpage')).textContent]).toEqual([true, 'Chat']);
  });

  it('comes when a rename is left by a click on the chat already on screen', async () => {
    const page = await refusedWhileRenaming();
    expect(formOpen(page)).toBe(false);

    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));

    expect([formOpen(page), page.byId('drawer').querySelectorAll('.rin').length]).toEqual([true, 0]);
  });

  it('leaves a half written report and My profile alone, and comes at the chat', async () => {
    const page = await refusedBehindReport();
    expect([formOpen(page), isOpen(page, '.fbpage'), page.find('.fbta').value]).toEqual([false, true, 'The heating']);
    // The form lies over the page Feedback, which lies over My profile.
    await page.back();
    await page.back();
    expect([formOpen(page), isOpen(page, '.fbpage'), isOpen(page, '.stpage')]).toEqual([false, false, true]);

    await page.back();

    expect([formOpen(page), page.find('.mback', page.find('.dtpage')).textContent, page.find('.fbta').value]).toEqual([true, 'Chat', 'The heating']);
    await page.back();
    expect(formOpen(page)).toBe(false);
  });

  it('opens at a tap on My details while it waits, and does not ask again', async () => {
    const page = await refusedBehindReport();
    await page.back();
    await page.back();
    expect(formOpen(page)).toBe(false);

    await page.click(page.find('[data-action="st-open"][data-id="details"]'));
    expect(formOpen(page)).toBe(true);
    await page.back();
    await page.back();

    expect([formOpen(page), isOpen(page, '.stpage')]).toEqual([false, false]);
  });

  it('waits behind the words of a case and the question whether to discard them', async () => {
    const refused = held();
    const mine = { reference: 'F-12', kind: 'IDEA', status: 'RECEIVED', text: 'A shared calendar', day: '2026-03-10' };
    const page = await timur({ '/api/chat/send': [refused.call], '/api/chat/conversations': [FEEDBACK], '/api/chat/feedback': [ok({ cases: [mine] }), ok({ state: 'done', case: { ...mine, entries: [] } })] });
    await say(page, 'Hello');
    await toProfile(page);
    await page.click(page.find('[data-action="st-open"][data-id="feedback"]'));
    await page.click(page.find('[data-action="fbc-case"]'));
    await page.type(page.find('.fbans input'), 'More details');
    await page.back();

    await refused.answer(DETAILS_FIRST);

    expect([formOpen(page), page.find('#fbcasktitle').textContent, page.find('.fbans input').value]).toEqual([false, 'Discard your words?', 'More details']);
  });

  it('waits while the name of a chat is changed on a wide window, and comes once that ends', async () => {
    const page = await refusedWhileRenaming();
    expect([formOpen(page), page.byId('drawer').querySelector('.rin') !== null]).toEqual([false, true]);

    await page.back();

    expect([formOpen(page), page.byId('drawer').querySelector('.rin')]).toEqual([true, null]);
  });

  it('opens at a tap on My details while the name of a chat is being changed', async () => {
    const page = await refusedWhileRenaming();

    await page.click(page.find('.merow'));
    await page.click(page.find('[data-action="st-open"][data-id="details"]'));

    expect(formOpen(page)).toBe(true);
  });

  it('waits while words of an answer are selected, and comes once the selection is gone', async () => {
    const refused = held();
    const answered = ok({ rows: [{ id: 2, role: 'rais', at: '2026-03-10T09:12:30.000Z', markdown: 'Your line manager approves it.' }] });
    const page = await timur({ '/api/chat/history': [answered], '/api/chat/send': [refused.call] });
    await say(page, 'Hello');
    const words = page.byId('msgs').querySelector('.ai[data-id="2"] p')!.childNodes[0]!;
    const range = { startContainer: words, endContainer: words, cloneRange: () => range, getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 0, right: 80 }) };
    const select = async (picked: string) => {
      Object.assign(page.doc, { getSelection: () => ({ rangeCount: 1, isCollapsed: picked === '', anchorNode: words, toString: () => picked, getRangeAt: () => range, removeAllRanges: () => undefined }) });
      fire(page.doc.body, 'selectionchange');
      await flush();
    };
    await select('line manager');
    await refused.answer(DETAILS_FIRST);
    expect(formOpen(page)).toBe(false);

    await select('');

    expect(formOpen(page)).toBe(true);
  });

  it('comes in the conversation that asks, once that one is opened', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call] });
    await say(page, 'Check the invoice');
    await newChat(page);
    await refused.answer(DETAILS_FIRST);
    expect(formOpen(page)).toBe(false);

    await toMain(page);

    expect([formOpen(page), page.byId('text').value]).toEqual([true, 'Check the invoice']);
  });

  it('does not come in a conversation whose ask a tap on My details already used up', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call] });
    await say(page, 'Check the invoice');
    await newChat(page);
    await refused.answer(DETAILS_FIRST);
    await toDetails(page);
    await page.back();
    await page.back();

    await toMain(page);

    expect([formOpen(page), page.byId('text').value]).toEqual([false, 'Check the invoice']);
  });

  it('does not come again after one that was already open when the question was refused', async () => {
    const refused = held();
    const page = await timur({ '/api/chat/send': [refused.call] });
    await say(page, 'Hello');
    await toDetails(page);
    await refused.answer(DETAILS_FIRST);

    await page.back();
    await page.back();

    expect([formOpen(page), page.byId('text').value]).toEqual([false, 'Hello']);
  });
});

describe('what an open details form keeps for a closed app', () => {
  it('holds the words of a question refused at its uploads under the form', async () => {
    const upload = uploads();
    const page = await timur();
    await attach(page);
    await say(page, 'Minutes of Monday');
    await toDetails(page);

    await upload.refuse();
    const again = await timur({}, { storage: page.storage });

    expect(again.byId('text').value).toBe('Minutes of Monday');
  });

  it('holds what was typed after a file without words, once its upload is refused', async () => {
    const upload = uploads();
    const page = await timur();
    await attach(page);
    await page.click(page.byId('go'));
    await page.type(page.byId('text'), 'Follow-up');
    await toDetails(page);

    await upload.refuse();
    const again = await timur({}, { storage: page.storage });

    expect(again.byId('text').value).toBe('Follow-up');
  });
});

describe('the end of a save, with a message not sent', () => {
  it('stays for a file sent without words and refused for the form', async () => {
    const upload = uploads();
    const page = await timur({ '/api/details/get': [SAVED_BEFORE], '/api/chat/send': [DETAILS_FIRST] });
    await attach(page);
    await page.click(page.byId('go'));
    await upload.arrive();

    await page.click(page.byId('submit'));

    expect([formOpen(page), page.byId('done').hidden]).toEqual([true, false]);
  });

  it('stays for a question still on its way', async () => {
    const page = await timur({ '/api/chat/history': [OWED], '/api/chat/send': [new Promise<Reply>(() => {})], '/api/details/get': [SAVED_BEFORE] });
    await say(page, 'Hello');
    await toDetails(page);

    await page.click(page.byId('submit'));

    expect([formOpen(page), page.byId('done').hidden]).toEqual([true, false]);
  });
});

describe('leaving My details', () => {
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

/** What My profile says of somebody who has a position: they may change their picture. */
const mine = (face: object | null = { avatar: 'cat-ginger' }) => ok({ reminders: 0, notes: { enabled: false, count: 0 }, skills: 0, me: { key: 'ts', role: 'Finance officer, Germany', face } });
/** What the circle of the card shows: the file of the picture, or letters. */
const onCard = (page: Page): string => /face-([a-z0-9-]+)\.webp/.exec(page.byId('card-face').querySelector('img')?.getAttribute('src') ?? '')?.[1] ?? page.byId('card-face').textContent;
const pictureButton = (page: Page): boolean => !page.byId('picture').hidden;
const sheetUp = (page: Page): boolean => page.doc.body.querySelectorAll('.sheet.pics').some((node) => !node.classList.contains('leaving'));

describe('the own picture on My details', () => {
  it('stands on the card under a page with its own title, and another is chosen from its button', async () => {
    const page = await timur({ '/api/chat/settings': [mine()], '/api/chat/picture_avatar': [ok({ state: 'saved', face: { avatar: 'teapot' } })] });
    await toDetails(page);
    const before = [page.find('h2', page.find('.dtpage')).textContent, onCard(page), pictureButton(page)];

    await page.click(page.byId('picture'));
    fire(page.find('img', page.find('.popt[data-id="teapot"]')), 'load');
    await page.click(page.find('.popt[data-id="teapot"]'));
    await page.click(page.find('.primary', page.find('.sheet.pics')));

    expect([before, onCard(page), sheetUp(page), focused(page)]).toEqual([['My details', 'cat-ginger', true], 'teapot', false, 'picture']);
  });

  it.each(['Telegram’s Back', 'Escape'])('closes the sheet of pictures first at %s, keeping the form and what was typed', async (way) => {
    const page = await timur({ '/api/chat/settings': [mine()] });
    await toDetails(page);
    await page.type(page.byId('name'), 'Timur Karimov');
    await page.click(page.byId('picture'));
    const over = [sheetUp(page), page.find('.dtpage').inert];

    if (way === 'Escape') fire(page.doc.body, 'keydown', { key: 'Escape' });
    else await page.back();
    await flush();

    expect([over, sheetUp(page), page.find('.dtpage').inert, formOpen(page), page.byId('name').value]).toEqual([[true, true], false, false, true, 'Timur Karimov']);
  });

  it('gives way to the initials, and the emblem of a country to its name, when the file cannot be loaded', async () => {
    const page = await timur({ '/api/chat/settings': [mine()] });
    await toDetails(page);

    fire(page.find('img', page.byId('card-face')), 'error');
    for (const image of page.byId('country').querySelectorAll('img')) fire(image, 'error');

    expect([onCard(page), page.byId('country').querySelectorAll('img').length, page.byId('country').textContent]).toEqual(['TS', 0, 'GlobalGermanyUK']);
  });

  it('has no picture button for somebody who has no position', async () => {
    const page = await timur({ '/api/chat/settings': [ok({ reminders: 0, notes: { enabled: false, count: 0 }, skills: 0 })] });
    await toDetails(page);

    expect([onCard(page), pictureButton(page)]).toEqual(['TS', false]);
  });

  it('brings the picture and its button once they are known, with the form already open', async () => {
    const asked = held();
    const page = await timur({ '/api/chat/settings': [asked.call] });
    await toDetails(page);
    const before = [onCard(page), pictureButton(page)];

    await asked.answer(mine());

    expect([before, onCard(page), pictureButton(page)]).toEqual([['TS', false], 'cat-ginger', true]);
  });
});
