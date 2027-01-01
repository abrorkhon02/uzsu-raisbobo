import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardsNamed, oneByOne, world as cardWorld } from '../helpers/cardWorld';
import { fire, pressDown } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// What a question names with "@", from the list of the message field to the body of the send. The real page is driven
// over a server that offers two pages and whose answers the test gives when it wants to.

const SEND = '/api/chat/send';
const WAITING = 'rais.waiting';
const FAILED_ANSWER = '⚠️ That did not work, and it is my fault. Try again in a bit.';
const ok = (body: unknown = {}): Reply => ({ status: 200, body });
const FERRY = { kind: 'page', id: 'ferry-plan' };
const LEADS = { kind: 'group', id: '-1001' };
const CREW = { kind: 'page', id: 'crew-list' };
const PAGES = [
  { ...FERRY, name: 'Ferry timetable' },
  { ...CREW, name: 'Crew roster' },
];
const offered = (body: Record<string, unknown>): Reply => ok({ rows: PAGES.filter(({ name }) => body.query !== '' && name.toLowerCase().startsWith(String(body.query).toLowerCase())), kinds: body.query === '' ? ['page'] : [] });

const SKILLS = [
  { id: 'reminder', name: 'remind', title: 'Set a reminder', line: 'Set a reminder', start: 'Remind me to ', hint: 'what and when' },
  { id: 'summary', name: 'summary', title: 'Summarize a chat', line: 'Sum up a chat', start: 'Summarize ', pick: 'group' },
];
/** A skill of the person's own, which the server lists ahead of the built-in ones. */
const MONDAY = { id: 's1', name: 'monday', text: 'Write my update from monday to friday.' };
const withOwn = { '/api/chat/skills': () => ok({ skills: [MONDAY, ...SKILLS] }) };

/** The answer to a question stored as `id`. */
const stored = (id: number, answer: string, question: Record<string, unknown> = {}): Reply =>
  ok({ question: { id, at: `2026-03-10T10:00:${id}.000Z`, ...question }, answer: { id: id + 1, at: `2026-03-10T10:00:${id + 1}.000Z`, markdown: answer } });

function server(own: NonNullable<OpenOptions['serve']> = {}) {
  const finish: Array<(reply: Reply) => void> = [];
  const serve: NonNullable<OpenOptions['serve']> = {
    '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
    '/api/chat/changes': () => ok({ mark: 'm' }),
    '/api/chat/conversations': () => ok({ conversations: [{ id: 'n1', kind: 'chat', title: 'Budget', at: '2026-03-10T09:30:00.000Z' }] }),
    '/api/chat/mentions': offered,
    '/api/chat/skills': () => ok({ skills: SKILLS }),
    [SEND]: () => new Promise<Reply>((resolve) => finish.push(resolve)),
    ...own,
  };
  return {
    open: (options: OpenOptions = {}) => openPage('index.html', { serve, reduced: true, ...options }),
    async answer(at: number, reply: Reply): Promise<void> {
      finish[at]!(reply);
      await flush();
    },
  };
}

const field = (page: Page) => page.byId('text');
/** What each send carried beside its ids and its sign-in. */
const sends = (page: Page) =>
  page.requests.filter(({ path }) => path === SEND).map(({ body }) => {
    const { text, files, change, reply, mentions } = body as Record<string, unknown>;
    return { text, files, change, reply, mentions };
  });
const plain = { files: undefined, change: undefined, reply: undefined, mentions: undefined };
/** The rest a changed query waits for before it is asked. */
const REST = 100;
/** Types "@" and the start of a title after what the field holds, and takes the row of the list. */
async function name(page: Page, start: string): Promise<void> {
  await page.type(field(page), `${field(page).value}@${start}`);
  await vi.advanceTimersByTimeAsync(REST);
  await page.click(page.find('.atpanel [role="option"]'));
}
async function ask(page: Page, words: string, ...starts: string[]): Promise<void> {
  await page.type(field(page), `${words} `);
  for (const start of starts) await name(page, start);
  await page.click(page.byId('go'));
}
const chips = (page: Page) => page.byId('composer').querySelectorAll('.chip .t').map((node) => node.textContent);

/** The list on screen, not one on its way out. */
const list = (page: Page) => page.byId('composer').querySelectorAll('.atpanel').find((panel) => !panel.classList.contains('leaving'));
const rows = (page: Page) => list(page)?.querySelectorAll('.n').map((node) => node.textContent) ?? [];
/** The line in the place of the rows. */
const line = (page: Page) => list(page)?.querySelector('.empty')?.textContent;
const take = (page: Page) => page.click(page.find('.opt', list(page)));
const queries = (page: Page) => page.requests.filter(({ path }) => path === '/api/chat/mentions').map(({ body }) => (body as { query: string }).query);
/** Types more behind what the field holds and lets the query rest. */
async function typeOn(page: Page, more: string): Promise<void> {
  await page.type(field(page), `${field(page).value}${more}`);
  await vi.advanceTimersByTimeAsync(REST);
}
async function enter(page: Page, event: { isComposing?: boolean } = {}): Promise<void> {
  fire(field(page), 'keydown', { key: 'Enter', ...event });
  await flush();
}

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = {};
  onload?: () => void;
  status = 200;
  responseText = JSON.stringify({ fileId: 'any', kind: 'pdf', name: 'x', bytes: 1, pages: 2 });
  headers: Record<string, string> = {};
  open(): void {}
  setRequestHeader(header: string, value: string): void {
    this.headers[header] = value;
  }
  send(): void {
    FakeXhr.sent.push(this);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T10:00:00.000Z'));
  FakeXhr.sent = [];
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('what a waiting message names with "@"', () => {
  it('is joined with what the next one names, and goes with both', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'First');
    await ask(page, 'Read it', 'fer');
    await ask(page, 'And this', 'crew');
    await rais.answer(0, stored(20, 'Done.'));

    expect(sends(page)).toEqual([
      { ...plain, text: 'First' },
      { ...plain, text: 'Read it\nAnd this', mentions: [FERRY, CREW] },
    ]);
    expect(page.byId('msgs').querySelectorAll('.me .mt .t').map((node) => node.textContent)).toEqual(['Ferry timetable', 'Crew roster']);
  });

  it('is kept for a reload as kind and id, and the pencil brings its names back', async () => {
    const page = await server().open();
    await ask(page, 'First');
    await ask(page, 'Read it', 'fer');

    const kept = page.storage.get(WAITING)!;
    expect((JSON.parse(kept) as { mentions: unknown }[]).map(({ mentions }) => mentions)).toEqual([[FERRY]]);
    expect(kept).not.toContain('Ferry timetable');
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    expect(chips(page)).toEqual(['Ferry timetable']);
  });

  it('is back in the field after a reload and goes from there', async () => {
    const rais = server();
    const before = await rais.open();
    await ask(before, 'First');
    await ask(before, 'Read it', 'fer');

    const page = await rais.open({ storage: before.storage });
    const shown = [field(page).value, chips(page)];
    await page.click(page.byId('go'));

    expect(shown).toEqual(['Read it', ['Page']]);
    expect(sends(page)).toEqual([{ ...plain, text: 'Read it', mentions: [FERRY] }]);
  });
});

describe('what the message field names with "@"', () => {
  it('stays with its chat while another one is open', async () => {
    const page = await server().open();
    await page.type(field(page), 'Read it ');
    await name(page, 'fer');
    const drawer = page.byId('drawer');

    await page.click(page.byId('menubtn'));
    await page.click(page.find('.trow [data-nav="open"]', drawer));
    const there = chips(page);
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', drawer));

    expect([there, chips(page)]).toEqual([[], ['Ferry timetable']]);
  });

  it('stays with a new chat that holds nothing else while another one is open', async () => {
    const page = await server().open();
    await page.click(page.byId('newchat'));
    await name(page, 'fer');
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));
    const there = chips(page);

    await page.click(page.byId('newchat'));

    expect([there, chips(page)]).toEqual([[], ['Ferry timetable']]);
  });

  it('comes back from the details form with that of the message that waited behind it', async () => {
    const rais = server();
    const before = await rais.open();
    await ask(before, 'First', 'crew');
    await ask(before, 'Second', 'fer');
    await rais.answer(0, { status: 409, body: { state: 'details' } });

    const page = await rais.open({ storage: before.storage });
    await page.click(page.byId('go'));

    expect(sends(page)).toEqual([{ ...plain, text: 'First\nSecond', mentions: [CREW, FERRY] }]);
  });
});

describe('what a question names with "@"', () => {
  it('goes beside its files, each in its own field', async () => {
    const page = await server().open();
    Object.assign(page.byId('pick-file'), { files: [{ name: 'plan.pdf', type: 'application/pdf', size: 1000 }] });
    fire(page.byId('pick-file'), 'change');
    await flush();
    FakeXhr.sent[0]!.onload!();
    await flush();

    await ask(page, 'Compare them', 'fer');

    expect(sends(page)).toEqual([{ ...plain, text: 'Compare them', files: [FakeXhr.sent[0]!.headers['x-file-id']], mentions: [FERRY] }]);
  });

  it('makes words said to a card a plain reply to it', async () => {
    const cards = cardWorld(cardsNamed('OPS-1'));
    Object.assign(cards.serve, { '/api/chat/mentions': offered });
    const page = await oneByOne(cards);
    await ask(page, 'What is left?');
    // A change said to the card waits, and the pencil takes it into the message field.
    await page.type(page.shown().querySelector('input')!, 'Make it like');
    await page.click(page.button('Send the change'));
    await page.click(page.find('[data-action="waiting-edit"]', page.byId('waiting')));
    await cards.sends[0]!.finish(stored(20, 'One task.'));

    await ask(page, field(page).value, 'fer');

    expect(sends(page).at(-1)).toEqual({ ...plain, text: 'Make it like', reply: { messageId: 3 }, mentions: [FERRY] });
  });

  it('goes again with the second try of a send that failed', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Read it', 'fer');
    await rais.answer(0, { status: 500, body: {} });

    await page.click(page.find('[data-action="retry"]'));

    expect(sends(page)).toEqual([
      { ...plain, text: 'Read it', mentions: [FERRY] },
      { ...plain, text: 'Read it', mentions: [FERRY] },
    ]);
  });

  it('goes again when a failed answer is asked for once more', async () => {
    const rais = server();
    const page = await rais.open();
    await ask(page, 'Read it', 'fer');
    await rais.answer(0, stored(20, FAILED_ANSWER, { mentions: [PAGES[0]] }));

    await page.click(page.find('[data-action="ask-again"]'));

    expect(sends(page)).toEqual([
      { ...plain, text: 'Read it', mentions: [FERRY] },
      { ...plain, text: 'Read it', mentions: [FERRY] },
    ]);
  });
});

describe('a search in the "@" list', () => {
  it.each([
    ['that is picked already, whatever the spaces', '@zz top', '@zz  top', ['Search for “zz top”']],
    ['of more than 100 characters under a kind', 'a'.repeat(100), 'a', [`Search for “${'a'.repeat(100)}”`]],
  ])('offers no second search %s', async (_, first, more, offer) => {
    const page = await server().open();
    if (!first.startsWith('@')) {
      await page.type(field(page), '@');
      await take(page);
    }
    await typeOn(page, first);
    const before = rows(page);
    if (first.startsWith('@')) await take(page);
    const asked = queries(page).length;

    await typeOn(page, more);

    expect([before, rows(page), line(page)]).toEqual([offer, [], 'No match']);
    expect(queries(page).slice(asked).filter((query) => query.length > 100)).toEqual([]);
  });

  it('is asked once the typing rests for 100 ms', async () => {
    const page = await server().open();
    await page.type(field(page), '@');
    const bare = queries(page).length;
    for (const typed of ['@f', '@fe', '@fer']) await page.type(field(page), typed);
    await vi.advanceTimersByTimeAsync(99);
    const early = queries(page).slice(bare);
    await vi.advanceTimersByTimeAsync(1);

    expect([early, queries(page).slice(bare)]).toEqual([[], ['fer']]);
  });

  it('shows nothing of an answer that comes after the next question', async () => {
    const late: Array<() => void> = [];
    const serve = { '/api/chat/mentions': (body: Record<string, unknown>) => (body.query === 'crew' ? new Promise<Reply>((resolve) => late.push(() => resolve(offered(body)))) : offered(body)) };
    const page = await server(serve).open();
    await typeOn(page, '@crew');
    await page.type(field(page), '@fer');
    await vi.advanceTimersByTimeAsync(REST);
    late[0]!();
    await flush();

    expect(rows(page)).toEqual(['Ferry timetable', 'Search for “fer”']);
  });
});

describe('Enter in the message field', () => {
  it.each([
    ['an "@" search', '@fer', ['Ferry timetable', 'Search for “fer”']],
    ['the skills', '/', ['/remind', '/summary', '/memory', '/chat', '/settings', 'Routines', 'Reminders', 'New skill']],
  ])('sends nothing while the first answer to %s is on its way', async (_, typed, offer) => {
    const answers: Array<() => void> = [];
    const held = (reply: (body: Record<string, unknown>) => Reply) => (body: Record<string, unknown>) => (body.query === '' ? reply(body) : new Promise<Reply>((resolve) => answers.push(() => resolve(reply(body)))));
    const page = await server({ '/api/chat/mentions': held(offered), '/api/chat/skills': held(() => ok({ skills: SKILLS })) }).open({ finePointer: true });
    await typeOn(page, typed);

    await enter(page);
    const during = [field(page).value, rows(page), sends(page)];
    answers[0]!();
    await flush();

    expect([during, rows(page)]).toEqual([[typed, [], []], offer]);
  });

  it('has its first row marked for Enter also when the answer comes after the spinner', async () => {
    let answer = (): void => {};
    const late = (body: Record<string, unknown>) => (body.query === '' ? offered(body) : new Promise<Reply>((resolve) => (answer = () => resolve(offered(body)))));
    const page = await server({ '/api/chat/mentions': late }).open({ finePointer: true });
    await typeOn(page, '@fer');
    await vi.advanceTimersByTimeAsync(300);
    const spinning = [rows(page), list(page)?.querySelectorAll('.spin').length];
    answer();
    await flush();

    await enter(page);

    expect([spinning, chips(page)]).toEqual([[[], 1], ['Ferry timetable']]);
  });

  it('that could not be read is asked for again by Enter, also after a space', async () => {
    const page = await server({ '/api/chat/mentions': () => ({ status: 500, body: {} }) }).open({ finePointer: true });
    await typeOn(page, '@fer');
    await typeOn(page, ' ');
    const before = queries(page);

    await enter(page);
    await vi.advanceTimersByTimeAsync(REST);

    expect([before.filter((query) => query === 'fer').length, queries(page).filter((query) => query === 'fer').length]).toEqual([1, 2]);
  });

  it('of skills that could not be read leaves ordinary text behind a "/" to be sent', async () => {
    const page = await server({ '/api/chat/skills': () => ({ status: 500, body: {} }) }).open({ finePointer: true });
    await typeOn(page, '/help me please');

    await enter(page);

    expect(sends(page).map(({ text }) => text)).toEqual(['/help me please']);
  });

  it('takes no skill on a touch screen until a row is marked', async () => {
    const page = await server().open({ finePointer: true, coarsePointer: true });
    await page.type(field(page), '/');
    await enter(page);
    const untouched = [field(page).value, sends(page)];

    fire(field(page), 'keydown', { key: 'ArrowDown' });
    await enter(page);

    expect([untouched, field(page).value]).toEqual([['/', []], 'Remind me to ']);
  });

  it('that ends a composition takes no row, and the next one does', async () => {
    const page = await server().open({ finePointer: true });
    await typeOn(page, 'Read @fer');
    await enter(page, { isComposing: true });
    const composing = [field(page).value, chips(page)];
    await enter(page);

    expect([composing, [field(page).value, chips(page)], sends(page)]).toEqual([['Read @fer', []], ['Read ', ['Ferry timetable']], []]);
  });
});

describe('the "/" list', () => {
  it('shows own skills first with their sentence and a pencil, then the built-in ones with their line', async () => {
    const page = await server(withOwn).open();

    await page.type(field(page), '/');
    await flush();

    const shown = list(page)!.querySelectorAll('.optrow').map((row) => [row.querySelector('.n')!.textContent, row.querySelector('.d')?.textContent ?? '', row.querySelector('.rowbtn')?.getAttribute('aria-label') ?? '']);
    expect(shown).toEqual([
      ['/monday', 'Write my update from monday to friday.', 'Edit /monday'],
      ['/remind', 'Set a reminder', ''],
      ['/summary', 'Sum up a chat', ''],
      ['/memory', 'Memory', ''],
      ['/chat', 'New chat', ''],
      ['/settings', 'My profile', ''],
      ['Routines', '', ''],
      ['Reminders', '', ''],
      ['New skill', '', ''],
    ]);
  });

  it('shows everything when /skills is sent, and sends nothing', async () => {
    const page = await server(withOwn).open({ finePointer: true });
    await typeOn(page, '/skills');

    await enter(page);
    await flush();

    expect([rows(page), sends(page)]).toEqual([['/monday', '/remind', '/summary', '/memory', '/chat', '/settings', 'Routines', 'Reminders', 'New skill'], []]);
  });

  it('narrows by the start of a name and by a word of the sentence, the title or the line', async () => {
    const page = await server(withOwn).open();
    const offered: string[][] = [];

    for (const typed of ['/mo', '/fri', '/chat', '/summary']) {
      await page.type(field(page), typed);
      await flush();
      offered.push(rows(page));
    }

    expect(offered).toEqual([['/monday'], ['/monday'], ['/chat', '/summary'], ['/summary']]);
  });

  it('still finds a command of the page by the words its line had before', async () => {
    const page = await server(withOwn).open();
    const offered: string[][] = [];

    for (const typed of ['/remembers', '/everything']) {
      await page.type(field(page), typed);
      await flush();
      offered.push(rows(page));
    }

    expect(offered).toEqual([['/memory'], ['/skills']]);
  });

  /** Own skills whose sentences hold the names of the page's commands and of a built-in skill. */
  const rival = { id: 's2', name: 'digest', text: 'Sum the feedback and the summary of the week.' };
  const rivals = {
    '/api/chat/skills': () => ok({ skills: [rival, ...SKILLS] }),
    '/api/chat/conversations': () => ok({ conversations: [], feedback: true }),
    '/api/chat/feedback': () => ok({ country: 'DE', kinds: ['IDEA'], textMax: 100, subjectsMax: 1 }),
  };

  /** The command of the marked row of the list. */
  const markedRow = (page: Page) => list(page)!.querySelectorAll('[aria-selected="true"]')[0]?.querySelector('.n')?.textContent;

  it.each([
    ['/chat', 'the row of its name stands first', {}, ['/chat', '/summary'], '/chat', true],
    ['/feedback', 'an own skill holds the word', {}, ['/feedback', '/my_feedback', '/digest'], '/feedback', false],
    ['/routines', 'an own skill holds the word', { '/api/chat/skills': () => ok({ skills: [{ id: 's3', name: 'recap', text: 'Sum the routines of the week.' }] }) }, ['/recap', 'Routines'], 'Routines', true],
    ['/feedback', 'the page does not know yet whether feedback is on', { '/api/chat/conversations': () => ({ status: 500, body: null }) }, ['/digest'], '/digest', false],
    ['/chat', 'the skills did not load', { '/api/chat/skills': () => ({ status: 500, body: null }) }, ['/chat'], undefined, true],
  ])('runs %s on Enter when it is typed in full and %s', async (typed, _when, serve, offered, marked, formShut) => {
    const page = await server({ ...rivals, ...serve }).open({ finePointer: true });
    // The page announces the emptied field with an event of its own, which the stand-in DOM cannot dispatch.
    Object.assign(field(page), { dispatchEvent: (event: Event) => fire(field(page), event.type) });
    await typeOn(page, typed);
    const shown = [rows(page), markedRow(page)];

    await enter(page);

    expect([...shown, field(page).value, sends(page), page.find('.fbpage').hidden]).toEqual([offered, marked, '', [], formShut]);
  });

  it('puts the skill of the exact name first, and lets an arrow choose another row over a typed command', async () => {
    const page = await server(rivals).open({ finePointer: true });
    await typeOn(page, '/summary');
    const named = rows(page);

    await page.type(field(page), '/feedback');
    await flush();
    // Past /my_feedback, whose line holds the word too.
    fire(field(page), 'keydown', { key: 'ArrowDown' });
    fire(field(page), 'keydown', { key: 'ArrowDown' });
    await enter(page);

    expect([named, field(page).value, page.find('.fbpage').hidden]).toEqual([['/summary', '/digest'], '/digest ', true]);
  });

  it('keeps the draft behind the caret when the row /skills is taken', async () => {
    const page = await server(withOwn).open({ finePointer: true });
    await page.type(field(page), 'Budget is due');
    field(page).value = '/skBudget is due';
    field(page).setSelectionRange(3, 3);
    fire(field(page), 'input');
    await flush();

    await enter(page);

    expect([field(page).value, field(page).selectionStart, sends(page)]).toEqual(['/Budget is due', 1, []]);
  });

  it('leaves an empty field after a page command wherever the caret stands in it', async () => {
    const page = await server(withOwn).open({ finePointer: true });
    await page.type(field(page), '/memory');
    field(page).setSelectionRange(0, 0);

    await page.click(page.byId('go'));

    expect([field(page).value, sends(page)]).toEqual(['', []]);
  });

  it('puts an own skill into the field as its command, closes, and sends what is typed', async () => {
    const page = await server(withOwn).open({ finePointer: true });
    await typeOn(page, '/mon');

    await enter(page);
    const picked = [field(page).value, rows(page), sends(page)];
    await enter(page);

    expect([picked, sends(page).map(({ text }) => text)]).toEqual([['/monday ', [], []], ['/monday']]);
  });

  const monday = { id: 's1', name: 'monday', text: 'Write my update from monday to friday.' };
  it.each([
    ['its pencil, pressed', '/mon', (page: Page) => page.click(page.find('[data-edit]', list(page))), monday],
    [
      'its pencil, reached by Right and taken by Enter',
      '/mon',
      async (page: Page) => {
        fire(field(page), 'keydown', { key: 'ArrowRight' });
        await enter(page);
      },
      monday,
    ],
    ['"New skill" after a name no skill has', '/zzz', take, { name: 'zzz' }],
  ])('asks for the sheet by %s and clears the field', async (_, typed, act, seed) => {
    const seeds: unknown[] = [];
    // What the sheet is handed is taken at the option of the message field. The page imports the module under its stamped address, which is the one to stand in for.
    const stamped = /mention\.js\?v=\w+/.exec(readFileSync('site/chat/assets/chat.js', 'utf8'))![0];
    vi.doMock(`../../site/chat/assets/${stamped}`, async (load) => {
      const real = await load<{ mentionBox: (options: object) => unknown }>();
      return { ...real, mentionBox: (options: object) => real.mentionBox({ ...options, openSkill: (asked: unknown) => seeds.push(asked) }) };
    });
    const page = await server(withOwn).open({ finePointer: true });
    await typeOn(page, typed);

    await act(page);
    await flush();

    expect([seeds, field(page).value, sends(page)]).toEqual([[seed], '', []]);
    vi.doUnmock(`../../site/chat/assets/${stamped}`);
  });

  it('leaves "New skill" alone and unmarked when nothing matches, so that Enter sends the text', async () => {
    const page = await server(withOwn).open({ finePointer: true });
    await typeOn(page, '/zzz');
    const offer = [rows(page), list(page)!.querySelector('.optrow')!.getAttribute('aria-selected')];

    await enter(page);

    expect([offer, sends(page).map(({ text }) => text)]).toEqual([[['New skill'], 'false'], ['/zzz']]);
  });
});

/** Takes "Summarize a chat" from the "/" list, which leaves the tag of the group kind in the field. */
async function summarize(page: Page): Promise<void> {
  await page.type(field(page), '/sum');
  await take(page);
}
const summaryGroups = (body: Record<string, unknown>): Reply => ok({ rows: body.kind === 'group' ? [{ ...LEADS, name: 'Alpha leads' }] : [], kinds: [] });

describe('a skill that starts a message', () => {
  it('lets its start go as a message of its own once a message of that skill was sent', async () => {
    const rais = server({ '/api/chat/mentions': summaryGroups });
    const page = await rais.open();
    await summarize(page);
    await take(page);
    await page.click(page.byId('go'));
    await rais.answer(0, stored(20, 'Done.'));

    await page.type(field(page), 'Summarize');
    await page.click(page.byId('go'));

    expect(sends(page)).toEqual([{ ...plain, text: 'Summarize', mentions: [LEADS] }, { ...plain, text: 'Summarize' }]);
  });

  it('lets its bare start go with a quoted message', async () => {
    const history = () => ok({ rows: [{ id: 2, role: 'rais', at: '2026-03-10T09:00:00.000Z', markdown: 'Minutes of Monday.' }], mark: 'm', answering: false });
    const page = await server({ '/api/chat/history': history, '/api/chat/mentions': summaryGroups }).open();
    await page.click(page.find('[data-action="reply"][data-id="2"]', page.byId('msgs')));
    await summarize(page);

    await page.click(page.byId('go'));

    expect(sends(page).map(({ text, mentions }) => [text, mentions])).toEqual([['Summarize', undefined]]);
  });

  it('is not sent with a lone "@" behind its start, not even after another chat was open', async () => {
    const page = await server({ '/api/chat/mentions': summaryGroups }).open();
    await summarize(page);
    fire(page.byId('msgs'), 'pointerdown');
    await page.click(page.byId('go'));
    await page.click(page.byId('newchat'));
    await page.click(page.byId('menubtn'));
    await page.click(page.find('[data-nav="main"]', page.byId('drawer')));
    const left = field(page).value;

    await page.click(page.byId('go'));

    expect([left, sends(page)]).toEqual(['Summarize @', []]);
  });

  it('is not sent before something stands behind its start', async () => {
    const page = await server().open();
    await page.type(field(page), '/rem');
    await take(page);
    const hint = page.find('.mirror .lacks').textContent;
    await page.click(page.byId('go'));
    const bare = [field(page).value, sends(page)];

    await page.type(field(page), 'Remind me to call at 5');
    await page.click(page.byId('go'));

    expect([hint, bare]).toEqual(['what and when', ['Remind me to ', []]]);
    expect(sends(page)).toEqual([{ ...plain, text: 'Remind me to call at 5' }]);
  });

  it('that needs a group lists the groups, and the one taken goes with it, told apart from its namesake', async () => {
    const groups = (body: Record<string, unknown>): Reply => ok({ rows: body.kind === 'group' ? [{ ...LEADS, name: 'Alpha leads', second: 'UK', namesake: true }] : [], kinds: [] });
    const page = await server({ '/api/chat/mentions': groups }).open();
    await page.type(field(page), '/sum');
    await take(page);
    const offer = rows(page);
    await take(page);
    await page.click(page.byId('go'));

    expect(offer).toEqual(['Alpha leads']);
    expect(page.byId('msgs').querySelectorAll('.me .mt .s').map((node) => node.textContent)).toEqual(['UK']);
    expect(sends(page)).toEqual([{ ...plain, text: 'Summarize', mentions: [LEADS] }]);
  });
});

describe('a group that could not be checked', () => {
  it('is shown by its kind, opens nothing and is asked about again like any other', async () => {
    const question = { id: 20, role: 'user', at: '2026-03-10T09:00:00.000Z', markdown: 'Who is in it?', mentions: [{ ...LEADS, unchecked: true }] };
    const page = await server({ '/api/chat/history': () => ok({ rows: [question, { id: 21, role: 'rais', at: '2026-03-10T09:00:01.000Z', markdown: FAILED_ANSWER }], mark: 'm', answering: false }) }).open();
    const chip = page.find('.me .mt button');
    await page.click(chip);
    const card = page.find('.atcard');
    const shown = [chip.textContent, card.textContent, card.querySelectorAll('.open').length];
    await page.click(page.find('[data-action="ask-again"]'));

    expect(shown).toEqual(['Group', 'Group', 0]);
    expect(sends(page)).toEqual([{ ...plain, text: 'Who is in it?', mentions: [LEADS] }]);
  });
});

describe('a press on a name in a sent message', () => {
  it.each([
    ['by touch takes the focus off the field, so that no keyboard comes with the card', true, false],
    ['with a mouse leaves the focus in the field', false, true],
  ])('%s', async (_name, coarsePointer, stays) => {
    const question = { id: 20, role: 'user', at: '2026-03-10T09:00:00.000Z', markdown: 'Who is in it?', mentions: [LEADS] };
    const page = await server({ '/api/chat/history': () => ok({ rows: [question], mark: 'm', answering: false }) }).open({ coarsePointer });
    field(page).focus();

    const chip = page.find('.me .mt button');
    pressDown(chip);
    await page.click(chip);

    expect([page.find('.atcard').isConnected, page.doc.activeElement === field(page)]).toEqual([true, stays]);
  });
});

const history = (rows: unknown[]) => ({ '/api/chat/history': () => ok({ rows, mark: 'm', answering: false }) });
const asked = (id: number, markdown: string, more: Record<string, unknown> = {}) => ({ id, role: 'user', at: `2026-03-10T09:0${id}:00.000Z`, markdown, ...more });
/** What the copy behind the field draws in the accent ink, and whether the field's own letters are clear. */
const painted = (page: Page) => [field(page).classList.contains('cmd'), page.find('.mirror').hidden ? [] : page.find('.mirror').querySelectorAll('.cmdw').map((node) => node.textContent)];
const sheetHolds = (page: Page) => [page.find('.sk-name input').value, page.find('.sk-what textarea').value];

describe('a command of a skill', () => {
  it('is painted in the field when the skill is known and left plain when it is not', async () => {
    const page = await server(withOwn).open({ finePointer: true });

    await typeOn(page, '/monday only UK');
    const known = painted(page);
    field(page).value = '';
    await typeOn(page, '/mondy only UK');

    expect([known, painted(page)]).toEqual([
      [true, ['/monday']],
      [false, []],
    ]);
  });

  it('is painted in a draft that comes back, once the skills have been read', async () => {
    const storage = new Map([['rais.draft', JSON.stringify({ text: '/monday only UK' })]]);

    const page = await server(withOwn).open({ storage });
    await flush();

    expect([field(page).value, painted(page)]).toEqual(['/monday only UK', [true, ['/monday']]]);
  });

  it('of a sent message opens the sheet with the words the skill has now', async () => {
    const page = await server({ ...withOwn, ...history([asked(2, '/monday only UK', { skill: { id: 's1', name: 'monday' } })]) }).open();

    const chip = page.find('.me .cmdtag');
    const drawn = [chip.tagName, chip.getAttribute('aria-label'), page.find('.me p').textContent];
    await page.click(chip);

    expect([drawn, sheetHolds(page)]).toEqual([['BUTTON', 'Edit /monday', '/monday only UK'], ['monday', 'Write my update from monday to friday.']]);
  });

  it('of a skill that was deleted stays a chip and of a built-in one is bold, neither a button', async () => {
    const rows = [asked(2, '/monday only UK', { skill: { id: '7d9a1418-22d8-485c-a567-217b6fcc905d', name: 'monday' } }), asked(4, '/brief', { skill: { id: 'brief', name: 'brief' } })];
    const page = await server({ ...withOwn, ...history(rows) }).open();

    const chips = page.byId('msgs').querySelectorAll('.cmdtag, .cm0').map((node) => [node.tagName, node.className, node.textContent]);

    expect(chips).toEqual([
      ['SPAN', 'cmdtag', '/monday'],
      ['SPAN', 'cm0', '/brief'],
    ]);
  });
});

describe('"Save as skill" on a sent message', () => {
  const save = async (page: Page) => {
    await page.click(page.find('[aria-label="Save as skill"]'));
    await flush();
  };

  it.each([
    ['a free name', SKILLS, 'gaps'],
    ['a name in use', [{ id: 's2', name: 'gaps', text: 'Old.' }, ...SKILLS], 'gaps2'],
  ])('opens the sheet with the words and, for %s, its longest word as the name', async (_name, skills, name) => {
    const page = await server({ ...history([asked(2, 'Gaps in our rota')]), '/api/chat/skills': () => ok({ skills }) }).open();

    await save(page);

    expect(sheetHolds(page)).toEqual([name, 'Gaps in our rota']);
  });

  it.each([
    ['started a skill', '/monday only UK', { skill: { id: 's1', name: 'monday' } }],
    ['quotes an answer', 'Say more', { reply: { quote: 'The hall is free.' } }],
    ['came with a file', '[file: plan.pdf]\nSum this up', {}],
  ])('is not offered on a message that %s', async (_name, words, extra) => {
    const page = await server({ ...withOwn, ...history([asked(2, words, extra)]) }).open();

    expect(page.byId('msgs').querySelectorAll('.acts.mine button').map((node) => node.getAttribute('aria-label'))).toEqual(['Copy', 'Delete']);
  });
});
