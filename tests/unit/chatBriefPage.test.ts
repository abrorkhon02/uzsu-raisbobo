import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage, type Page, type Reply } from '../helpers/miniApp';

// The daily brief in the chat: the real page draws the stored answer of /brief as the sections of the day.

const ok = (body: unknown): Reply => ({ status: 200, body });
const BRIEF = [
  '### Thursday, 24 December',
  '#### Today\n- **10:00** [Crew \\*stand-up\\*](https://meet.google.com/abc-defg-hij)\n- **15:00** Sponsor call',
  '#### Due today\n- [Confirm the caterer](https://linear.app/example/issue/OPS-1)\n- 2 more',
  '#### Late\n- [Sponsor <b>contract</b>](https://linear.app/example/issue/OPS-3) *3 days*',
  '#### To review\n- [Ticket page fix](https://github.com/example/site/pull/4) *timur*',
].join('\n\n');

const open = (skill: { id: string; name: string } | undefined): Promise<Page> =>
  openPage('index.html', {
    serve: {
      '/api/chat/history': () =>
        ok({
          rows: [
            { id: 1, role: 'user', markdown: '/brief', at: '2026-12-24T07:00:00.000Z', ...(skill === undefined ? {} : { skill }) },
            { id: 2, role: 'rais', markdown: BRIEF, at: '2026-12-24T07:00:05.000Z' },
          ],
          mark: 'm',
          answering: false,
        }),
      '/api/chat/changes': () => ok({ mark: 'm' }),
      '/api/chat/conversations': () => ok({ conversations: [] }),
    },
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T07:05:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the brief in the chat', () => {
  it('stands as sections with the time or an icon left, the title, and the detail under it', async () => {
    const brief = (await open({ id: 'brief', name: 'brief' })).find('.ai.brief');
    const rows = brief.querySelectorAll('li').map((row) => [row.querySelector('.bl')!.textContent || row.querySelector('.bl use')?.getAttribute('href'), row.querySelector('.bt')!.textContent, row.querySelector('.bm')?.textContent]);

    expect(brief.querySelectorAll('h3').map((head) => head.textContent)).toEqual(['Thursday, 24 December', 'Today', 'Due today', 'Late', 'To review']);
    // Only the list with times keeps the wide column for them.
    expect(brief.querySelectorAll('ul').map((list) => list.className)).toEqual(['timed', '', '', '']);
    expect(rows).toEqual([
      ['10:00', 'Crew *stand-up*', undefined],
      ['15:00', 'Sponsor call', undefined],
      ['#i-tick', 'Confirm the caterer', undefined],
      [undefined, '2 more', undefined],
      ['#i-warn', 'Sponsor <b>contract</b>', '3 days'],
      ['#i-pr', 'Ticket page fix', 'timur'],
    ]);
  });

  it('is an ordinary answer after any other question', async () => {
    const page = await open(undefined);

    expect([page.doc.body.querySelectorAll('.brief'), page.byId('msgs').textContent.includes('Confirm the caterer')]).toEqual([[], true]);
  });
});
