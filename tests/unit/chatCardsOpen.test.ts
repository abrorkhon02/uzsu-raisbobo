import { describe, expect, it, vi } from 'vitest';
import { fire, type FakeElement } from '../helpers/fakeDom';
import { card, checked, fakeClock, item, open, pass, world, type CardPage } from '../helpers/cardWorld';

// A row of a card's list opens in place; the chat moves so that what it opened can be read.

fakeClock();

const VIEW = 600;
/** The height of the buttons pinned at the end of the view. */
const PINNED = 100;
/** Where the first row starts in the content of the chat. */
const FIRST = 200;
const SHUT = 60;

const tasks = () => Array.from({ length: 12 }, (_, at) => item(`Task ${at + 1}`));
const batch = () => card('b', 3, { kind: 'linear_batch', title: 'Tasks in Linear', items: tasks() });
const lines = (page: CardPage): FakeElement[] => page.kard().querySelectorAll('.rows li');
const expanded = (line: FakeElement): boolean => line.querySelector('.rtx')!.getAttribute('aria-expanded') === 'true';

/** The chat as a view of 600 px over rows of 60 px, of which an open one is `opened` high. */
async function laidOut(opened = 260, cards = [batch()]) {
  const server = world(cards);
  const page = await open(server);
  page.msgs.clientHeight = VIEW;
  page.msgs.measure = () => 3000;
  page.msgs.scrollTop = 0;
  page.kard().querySelector('.bfoot')!.offsetHeight = PINNED;
  lines(page).forEach((line, index) => {
    line.getBoundingClientRect = () => {
      const top = lines(page).slice(0, index).reduce((sum, one) => sum + (expanded(one) ? opened : SHUT), FIRST) - page.msgs.scrollTop;
      const height = expanded(line) ? opened : SHUT;
      return { top, left: 0, right: 0, bottom: top + height, width: 0, height };
    };
  });
  /** A tap on the row at `index`, and the time the move takes. */
  const tap = async (index: number): Promise<void> => {
    await page.click(lines(page)[index]!.querySelector('.rtx')!);
    await pass(400);
  };
  return { server, page, tap };
}

describe('a row opened in a list card', () => {
  it('scrolls until what it opened stands above the pinned buttons, with the room they keep under them', async () => {
    const { page, tap } = await laidOut();
    vi.stubGlobal('getComputedStyle', () => ({ bottom: '4px', paddingBottom: '16px' }));

    await tap(5);

    // The row ends at 760 and the buttons start at 600 - 100 - 4 - 16.
    expect(page.msgs.scrollTop).toBe(280);
  });

  it('stands with its title under the header when it is taller than the view', async () => {
    const { page, tap } = await laidOut(700);

    await tap(5);

    // The title was at 500 and goes to 84.
    expect(page.msgs.scrollTop).toBe(416);
  });

  it('comes back below the header when its title stood under it', async () => {
    const { page, tap } = await laidOut();
    page.msgs.scrollTop = 400;

    await tap(1);

    expect(page.msgs.scrollTop).toBe(176);
  });

  it('moves nothing when it is in view already', async () => {
    const { page, tap } = await laidOut();
    page.msgs.scrollTop = 100;

    await tap(2);

    expect(lines(page)[2]!.querySelector('input')).not.toBeNull();
    expect(page.msgs.scrollTop).toBe(100);
  });

  it('jumps there at once with reduced motion', async () => {
    const { page } = await laidOut();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }));

    await page.click(lines(page)[5]!.querySelector('.rtx')!);

    expect(page.msgs.scrollTop).toBe(260);
  });

  it('gives way to the reader who scrolls while it is on its way', async () => {
    const { page } = await laidOut();

    await page.click(lines(page)[5]!.querySelector('.rtx')!);
    fire(page.msgs, 'wheel');
    await pass(400);

    expect(page.msgs.scrollTop).toBe(0);
  });

  it('moves nothing when it is closed again', async () => {
    const { page, tap } = await laidOut();
    await tap(5);
    page.msgs.scrollTop = 0;

    await tap(5);

    expect(expanded(lines(page)[5]!)).toBe(false);
    expect(page.msgs.scrollTop).toBe(0);
  });

  it('moves nothing when a check draws the open row again', async () => {
    const { server, page, tap } = await laidOut();
    await tap(5);
    page.msgs.scrollTop = 0;

    server.cards.main = [{ ...batch(), items: tasks().map((task) => ({ ...task, title: `${task.title} again` })) }];
    server.changed();
    await checked();
    await pass(400);

    expect(lines(page)[5]!.querySelector('.rt')!.textContent).toBe('Task 6 again');
    expect(expanded(lines(page)[5]!)).toBe(true);
    expect(page.msgs.scrollTop).toBe(0);
  });

  it('brings the reason a row opens into view, down to the end of the view where no buttons are pinned', async () => {
    const { server, page, tap } = await laidOut();
    server.confirm = () => ({ status: 200, body: { cards: [{ id: 'b', state: 'failed' }] } });
    await page.press('Confirm all');
    await pass(1000);
    page.msgs.scrollTop = 0;

    await tap(5);

    expect(expanded(lines(page)[5]!)).toBe(true);
    // Every step failed, so the card has no button left: the row ends at 760 and the view at 600.
    expect(page.msgs.scrollTop).toBe(160);
  });

  it('moves nothing when a reason is closed again', async () => {
    // The second card can be tried again, so the list stays once the reason has been read.
    const { server, page, tap } = await laidOut(260, [batch(), card('other', 4)]);
    server.confirm = () => ({ status: 200, body: { cards: [{ id: 'b', state: 'failed' }, { id: 'other', state: 'failed', again: true }] } });
    await page.press('Confirm all');
    await pass(1000);
    await tap(5);
    // The reader has gone on until the row's title stands under the header.
    page.msgs.scrollTop = 450;

    await tap(5);

    expect(expanded(lines(page)[5]!)).toBe(false);
    expect(page.msgs.scrollTop).toBe(450);
  });
});
