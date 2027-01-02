import { afterEach, describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { flush, openPage, type OpenOptions, type Page, type Reply } from '../helpers/miniApp';

// The pages of the questions, the card that asks one and the line under an answer: the real shell and modules over a
// server that answers as the calls of the questions do. Uploads run on a stand-in XMLHttpRequest a test answers.

const ID = '11111111-2222-4333-8444-555555555555';
const ok = (body: unknown = {}): Reply => ({ status: 200, body });

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = {};
  onload?: () => void;
  status = 0;
  responseText = '';
  open(): void {}
  setRequestHeader(): void {}
  send(): void {
    FakeXhr.sent.push(this);
  }
  abort(): void {}
  async arrive(): Promise<void> {
    Object.assign(this, { status: 200, responseText: JSON.stringify({ fileId: 'up-1', kind: 'pdf', name: 'Plan.pdf', bytes: 4 }) });
    this.onload!();
    await flush();
  }
}

const app = (serve: NonNullable<OpenOptions['serve']>, options: OpenOptions = {}): Promise<Page> =>
  openPage('index.html', {
    reduced: true,
    finePointer: true,
    userId: 7,
    userName: 'Lena',
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [], questions: true }),
      '/api/chat/unload': () => ok({ state: 'unloaded' }),
      ...serve,
    },
    ...options,
  });

const toQuestions = async (page: Page): Promise<void> => {
  await page.click(page.byId('menubtn'));
  await page.click(page.find('.questionsrow'));
};

const openQuestion = async (page: Page): Promise<FakeElement> => {
  await page.click(page.find('.qpage [data-action="q-open"]'));
  return page.find('.qdetail');
};

const texts = (within: FakeElement, selector: string): string[] => within.querySelectorAll(selector).map((node) => node.textContent);
const calls = (page: Page, path: string) => page.requests.filter((request) => request.path === path).map((request) => request.body as Record<string, unknown>);

const LIST = {
  waiting: [{ id: ID, from: 'Anora', question: 'Which day suits you?', answered: false }],
  mine: [
    { id: 'aaaaaaaa-2222-4333-8444-555555555555', question: 'Does the plan work?', answered: 2, total: 3, closed: false },
    { id: 'bbbbbbbb-2222-4333-8444-555555555555', question: 'Is the yard free?', answered: 1, total: 1, closed: true },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the Questions page', () => {
  it('puts what waits for the person on the tile with Answer, then what they asked with its count or Closed', async () => {
    const page = await app({ '/api/chat/questions': () => ok(LIST) });

    await toQuestions(page);

    expect(texts(page.find('.qpage'), '.qfrom, .qrowtext, .answerbtn, .tkhead')).toEqual([
      'From Anora',
      'Which day suits you?',
      'Answer',
      'From you2',
      'Does the plan work?',
      '2 of 3 answers',
      'Is the yard free?',
      'Closed',
    ]);
  });

  it('keeps the words in the box and names the file when Telegram refuses one of an answer', async () => {
    FakeXhr.sent = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => 'up-1' as `${string}-${string}-${string}-${string}-${string}`);
    const page = await app({
      '/api/chat/questions': () => ok(LIST),
      '/api/chat/question': () => ok({ id: ID, question: 'Which day suits you?', closed: false, files: [], mine: false, from: 'Anora', answer: null }),
      '/api/chat/question_answer': () => ok({ state: 'refused_file', name: 'Plan.pdf' }),
    });
    await toQuestions(page);
    const question = await openQuestion(page);
    const field = page.find('textarea', question);
    await page.type(field, 'Friday works.');
    const input = question.querySelectorAll('input')[1]!;
    Object.assign(input, { files: [{ name: 'Plan.pdf', type: 'application/pdf', size: 4 }] });
    fire(input, 'change');
    await FakeXhr.sent[0]!.arrive();

    await page.click(page.find('.go', question));

    expect(calls(page, '/api/chat/question_answer')).toEqual([{ initData: 'query_id=TEST', question: ID, text: 'Friday works.', files: ['up-1'] }]);
    expect([field.value, page.find('.note', question).textContent, texts(question, '.file-n')]).toEqual(['Friday works.', 'Telegram refused the file: Plan.pdf', ['Plan.pdf']]);
  });

  it('shows the asker each person’s answer or state, with Send again in the menu only for somebody not reached', async () => {
    const person = (id: number, name: string, state: string, answer = '') => ({ id, name, state, answer, files: [] });
    let people = [person(1, 'Malika', 'answered', 'Move the stage left.'), person(2, 'Sardor', 'no_answer'), person(3, 'Gulnora', 'not_reached')];
    let closed = false;
    const page = await app({
      '/api/chat/questions': () => ok(LIST),
      '/api/chat/question': () => ok({ id: ID, question: 'Does the plan work?', closed, again: people.some((one) => one.state === 'not_reached'), files: [], mine: true, people }),
    });
    await toQuestions(page);
    const question = await openQuestion(page);
    const menu = async () => {
      await page.click(page.find('.tdmore', question));
      const items = texts(page.doc.body.querySelectorAll('.ta-sheet').at(-1)!, '.ta-item');
      await page.back();
      return items;
    };

    expect(texts(question, '.qname, .qwords, .qowes')).toEqual(['Malika', 'Move the stage left.', 'Sardor', 'No answer yet', 'Gulnora', 'Not reached']);
    expect(await menu()).toEqual(['Close', 'Send again', 'Withdraw']);

    // Closed by its last answer: the server still offers to send it to whoever was not reached.
    closed = true;
    await page.back();
    await openQuestion(page);
    expect(await menu()).toEqual(['Send again', 'Withdraw']);

    closed = false;
    people = people.slice(0, 2);
    await page.back();
    await openQuestion(page);
    expect(await menu()).toEqual(['Close', 'Withdraw']);
  });

  it('opens from a link of Telegram and goes back to the chat', async () => {
    const page = await app(
      { '/api/chat/question': () => ok({ id: ID, question: 'Which day suits you?', closed: false, files: [], mine: false, from: 'Anora', answer: null }) },
      { startParam: `question-${ID}` },
    );
    await flush();
    const question = page.find('.qdetail');
    const shown = [question.hidden, texts(question, '.qtitle, .mback')];

    await page.back();

    expect(shown).toEqual([false, ['Chat', 'Which day suits you?']]);
    expect([question.hidden, page.find('.qpage').hidden]).toEqual([true, true]);
  });
});

describe('the card of a question in the chat', () => {
  it('takes a file off by sending the people and the files that stay', async () => {
    const card = {
      id: 'card-1',
      messageId: 3,
      kind: 'ask_people',
      title: 'Does the plan work?',
      lines: [],
      state: 'waiting',
      doAll: false,
      items: [{ what: 'Question', title: 'Does the plan work?', facts: [] }],
      question: {
        people: [{ id: 1, name: 'Malika' }, { id: 2, name: 'Jahon' }],
        files: [{ key: 'k1', name: 'Plan.pdf', kind: 'pdf', size: 4 }, { key: 'k2', name: 'Stage plan of the summer…, final version 3.png', kind: 'image', size: 4 }],
      },
    };
    const rows = [{ id: 3, role: 'rais', at: '2026-03-10T09:00:00.000Z', markdown: 'Card', card: true }];
    const page = await app({
      '/api/chat/history': () => ok({ rows, mark: 'm', cards: [card] }),
      '/api/chat/changes': () => ok({ mark: 'm', cards: [card] }),
      '/api/chat/question_card': () => ok({ state: 'changed' }),
    });
    const edit = page.find('.qedit');
    // One the server shortened gives way at that place alone, before its ending.
    const shown = [texts(edit, '.qnames'), texts(edit, '.file-n'), edit.querySelector('.file-n.mid')?.children.map((part) => part.textContent)];
    const field = page.find('input[data-part]');
    await page.type(field, 'Make it Saturday');
    const arrowHidden = field.closest('form')!.querySelector('.snd')!.hidden;
    await page.type(field, '');

    await page.click(page.find('[aria-label="Remove Plan.pdf"]', edit));

    expect(shown).toEqual([['Malika, Jahon'], ['Plan.pdf', 'Stage plan of the summer…, final version 3.png'], ['Stage plan of the summer…', ', final version 3.png']]);
    expect(arrowHidden).toBe(false);
    expect(calls(page, '/api/chat/question_card')).toEqual([{ initData: 'query_id=TEST', card: 'card-1', people: [1, 2], files: ['k2'], uploads: [] }]);
  });
});

describe('the line under an answer', () => {
  it('says whose question waits and opens it from its button', async () => {
    const page = await app({
      '/api/chat/send': () =>
        ok({
          question: { id: 20, at: '2026-03-10T10:00:01.000Z' },
          answer: { id: 21, at: '2026-03-10T10:00:02.000Z', markdown: 'Tomorrow at 19:00.' },
          mention: { text: '💬 Question from Anora: Which day suits you?', label: 'Answer', target: `question-${ID}` },
        }),
      '/api/chat/question': () => ok({ id: ID, question: 'Which day suits you?', closed: false, files: [], mine: false, from: 'Anora', answer: null }),
    });
    await page.type(page.byId('text'), 'When is the call?');
    await page.click(page.byId('go'));
    const line = page.find('.qmention');
    const said = line.querySelectorAll('p, button').map((node) => node.textContent);

    await page.click(page.find('button', line));

    expect(said).toEqual(['Question from Anora: Which day suits you?', 'Answer']);
    expect(texts(page.find('.qdetail'), '.qtitle')).toEqual(['Which day suits you?']);
  });
});
