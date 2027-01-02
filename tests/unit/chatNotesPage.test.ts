import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { openPage, type Page, type Reply } from '../helpers/miniApp';

// The Memory page: the real page opens it from the launch link and calls the notes endpoints.

const MARKUP = '<img src=x onerror=alert(1)> in <b>bold</b>';
const note = (id: string, text: string, version = 1) => ({ id, text, version, at: '2026-03-10T09:00:00.000Z', source: { conversation: null, title: null } });
const ok = (body: unknown): Reply => ({ status: 200, body });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (serve: Record<string, () => Reply | Promise<Reply>>): Promise<Page> =>
  openPage('index.html', {
    startParam: 'memory',
    serve: {
      '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [] }),
      ...serve,
    },
  });

const sent = (page: Page, path: string): unknown[] => page.requests.filter((request) => request.path === path).map((request) => request.body);
const texts = (page: Page): string[] => page.doc.body.querySelectorAll('.mnote .tx').map((node) => node.textContent);
const press = (page: Page, action: string): Promise<void> => page.click(page.find(`[data-action="${action}"]`));

describe('the Memory page', () => {
  it('opens from the launch link and lists the notes, with markup in a note staying text', async () => {
    const page = await open({ '/api/chat/notes': () => ok({ enabled: true, notes: [note('n1', MARKUP), note('n2', 'no calls before 10')] }) });

    expect(page.find('.mempage').hidden).toBe(false);
    expect(texts(page)).toEqual(['<img src=x onerror=alert(1)> in <b>bold</b>', 'No calls before 10']);
    expect(page.find('.mempage').querySelectorAll('img, b')).toEqual([]);
  });

  it('keeps what was typed when the note changed meanwhile, and shows the newer text', async () => {
    let held = note('n1', 'no calls before 10');
    const page = await open({
      '/api/chat/notes': () => ok({ enabled: true, notes: [held] }),
      '/api/chat/noteedit': () => {
        held = note('n1', 'no calls before 11', 2);
        return ok({ state: 'changed' });
      },
    });
    await press(page, 'mem-edit');
    const field = (): FakeElement => page.find('.mnote textarea');
    await page.type(field(), 'No calls before noon');

    await press(page, 'mem-save');

    expect([field().value, page.find('.newer').textContent]).toEqual(['No calls before noon', 'No calls before 11']);
    await press(page, 'mem-save');
    expect(sent(page, '/api/chat/noteedit')).toEqual([
      { initData: expect.any(String) as string, id: 'n1', version: 1, text: 'No calls before noon' },
      { initData: expect.any(String) as string, id: 'n1', version: 2, text: 'No calls before noon' },
    ]);
  });

  it('asks before Delete all, and then clears once', async () => {
    let answer: (reply: Reply) => void = () => {};
    const held = new Promise<Reply>((resolve) => {
      answer = resolve;
    });
    const page = await open({
      '/api/chat/notes': () => ok({ enabled: true, notes: [note('n1', 'no calls before 10'), note('n2', 'writes in German')] }),
      '/api/chat/notesclear': () => held,
    });
    await press(page, 'mem-pop');

    await press(page, 'mem-ask');

    expect([page.find('.dlg h2').textContent, sent(page, '/api/chat/notesclear')]).toEqual(['Delete all 2 notes?', []]);
    await press(page, 'mem-yes');
    // Pressed again while the first clear is still on its way.
    await press(page, 'mem-yes');
    answer(ok({ state: 'cleared' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent(page, '/api/chat/notesclear')).toEqual([{ initData: expect.any(String) as string }]);
    expect([texts(page), page.find('.rempty p').textContent]).toEqual([[], 'Nothing remembered yet']);
  });

  it('offers a deleted note again when bringing it back did not work', async () => {
    const held = note('n1', 'no calls before 10');
    const replies: Reply[] = [{ status: 503, body: { state: 'busy' } }, ok({ state: 'restored', note: held })];
    const page = await open({
      '/api/chat/notes': () => ok({ enabled: true, notes: [held] }),
      '/api/chat/notedelete': () => ok({ state: 'deleted' }),
      '/api/chat/noterestore': () => replies.shift()!,
    });
    const words = () => page.find('.toast span').textContent;
    await press(page, 'mem-edit');
    await press(page, 'mem-delete');
    expect([texts(page), words()]).toEqual([[], 'Note deleted']);

    await page.click(page.find('.toast .undo'));
    expect([texts(page), words()]).toEqual([[], 'That did not work. Try again.']);

    await page.click(page.find('.toast .undo'));
    expect(texts(page)).toEqual(['No calls before 10']);
  });

  it('brings the others back when one of the notes can no longer come back', async () => {
    const [first, second] = [note('n1', 'no calls before 10'), note('n2', 'writes in German')];
    const replies: Reply[] = [{ status: 403, body: {} }, ok({ state: 'restored', note: first })];
    let held = [first, second];
    const page = await open({
      '/api/chat/notes': () => ok({ enabled: true, notes: held }),
      '/api/chat/notedelete': () => ok({ state: 'deleted' }),
      '/api/chat/noterestore': () => replies.shift()!,
    });
    await press(page, 'mem-edit');
    await press(page, 'mem-delete');
    await press(page, 'mem-edit');
    await press(page, 'mem-delete');
    expect(page.find('.toast span').textContent).toBe('2 notes deleted');

    held = [first];
    await page.click(page.find('.toast .undo'));
    expect([texts(page), page.find('.toast span').textContent]).toEqual([['No calls before 10'], 'This note has changed since, or it is gone.']);
    expect(sent(page, '/api/chat/noterestore')).toMatchObject([{ id: 'n2' }, { id: 'n1' }]);
  });

  it('keeps offering the note deleted before when the next delete fails', async () => {
    const [first, second] = [note('n1', 'no calls before 10'), note('n2', 'writes in German')];
    const replies: Reply[] = [ok({ state: 'deleted' }), { status: 503, body: {} }];
    let held = [first, second];
    const page = await open({
      '/api/chat/notes': () => ok({ enabled: true, notes: held }),
      '/api/chat/notedelete': () => replies.shift()!,
      '/api/chat/noterestore': () => ok({ state: 'restored', note: first }),
    });
    await press(page, 'mem-edit');
    await press(page, 'mem-delete');
    held = [second];
    await press(page, 'mem-edit');
    await press(page, 'mem-delete');
    expect([texts(page), page.find('.toast span').textContent]).toEqual([['Writes in German'], 'Only 1 note deleted']);

    await page.click(page.find('.toast .undo'));
    expect(sent(page, '/api/chat/noterestore')).toEqual([{ initData: expect.any(String) as string, id: 'n1' }]);
    expect(texts(page)).toHaveLength(2);
  });
});
