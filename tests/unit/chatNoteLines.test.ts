import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeElement } from '../helpers/fakeDom';
import { openPage, type Page, type Reply } from '../helpers/miniApp';

// What Rais noted, under its answer: the real page draws the lines and takes one back.

const NOTED = { change: '6f1c2d3e-0000-4000-8000-000000000001', verb: 'remembered', text: 'no calls before 10', undoable: true };
const at = (second: number) => new Date(Date.UTC(2026, 2, 10, 9, 0, second)).toISOString();
const QUESTION = { id: 1, role: 'user', at: at(1), markdown: 'No calls before 10, please.' };
const ANSWER = { id: 2, role: 'rais', at: at(2), markdown: 'Noted.' };
const ok = (body: unknown): Reply => ({ status: 200, body });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-10T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The words of each line under a message, in order. */
const lines = (page: Page): string[] =>
  page
    .byId('msgs')
    .querySelectorAll('.memo .ml')
    .map((node) => node.querySelector('span')!.textContent);
const arrows = (page: Page): FakeElement[] => page.byId('msgs').querySelectorAll('[data-action="memory-undo"]');

describe('what was noted, under an answer', () => {
  it('takes a line back with its arrow, and keeps saying so after the history is read again', async () => {
    const server = { rows: [QUESTION, { ...ANSWER, memory: [NOTED] }] as object[], mark: 'm' };
    const page = await openPage('index.html', {
      serve: {
        '/api/chat/history': () => ok({ rows: server.rows, mark: server.mark, answering: false }),
        '/api/chat/changes': () => ok({ mark: server.mark }),
        '/api/chat/conversations': () => ok({ conversations: [] }),
        '/api/chat/noteundo': () => ok({ state: 'undone', verb: 'remembered', text: 'no calls before 10' }),
      },
    });
    expect(lines(page)).toEqual(['Remembered: no calls before 10']);
    expect(arrows(page).map((arrow) => arrow.getAttribute('aria-label'))).toEqual(['Undo']);

    await page.click(arrows(page)[0]!);

    const sent = page.requests.filter((request) => request.path === '/api/chat/noteundo').map((request) => request.body);
    expect(sent).toEqual([{ initData: expect.any(String) as string, change: '6f1c2d3e-0000-4000-8000-000000000001' }]);
    expect(lines(page)).toEqual(['Not remembered: no calls before 10']);

    // The history no longer lists what was taken back.
    server.rows = [QUESTION, ANSWER, { id: 3, role: 'user', at: at(3), markdown: 'Asked on another phone' }];
    server.mark = 'n';
    await vi.advanceTimersByTimeAsync(3000);
    await page.telegram('activated');

    expect(page.byId('msgs').textContent).toContain('Asked on another phone');
    expect(lines(page)).toEqual(['Not remembered: no calls before 10']);
    expect(arrows(page)).toEqual([]);
  });

  it('shows the lines at the question when no answer came with them', async () => {
    const page = await openPage('index.html', {
      serve: {
        '/api/chat/history': () => ok({ rows: [], mark: 'm', answering: false }),
        '/api/chat/changes': () => ok({ mark: 'm' }),
        '/api/chat/conversations': () => ok({ conversations: [] }),
        '/api/chat/send': () => ok({ question: { id: 1, at: at(1) }, answer: null, memory: [NOTED] }),
      },
    });

    await page.type(page.byId('text'), 'No calls before 10, please.');
    await page.click(page.byId('go'));

    expect(lines(page)).toEqual(['Remembered: no calls before 10']);
    // The line stands after the question it came with.
    expect(page.byId('msgs').querySelector('.memo')!.getAttribute('data-id')).toBe('1');
  });
});
