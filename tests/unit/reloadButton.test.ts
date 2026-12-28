import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush, openPage, type Reply } from '../helpers/miniApp';

// The button under a load that failed, shared by every page of the Mini App, here on the "Your details" page.
// Everyone here is invented.

const BROKEN: Reply = { status: 500, body: { state: 'error' } };
const STORED: Reply = { status: 200, body: { name: 'Madina Rashidova', email: 'madina.rashidova@example.org', position: 'Finance officer · Germany', saved: false } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('the button under a failed load', () => {
  it('turns in place while it loads again, asks once however often pressed, and rests after another failure', async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const second = new Promise<Reply>((done) => (answer = done));
    const page = await openPage('details.html', { replies: { '/api/details/get': [BROKEN, second, STORED] } });
    const button = page.find('button', page.byId('gate'));
    const seen = () => [button.getAttribute('aria-label'), button.textContent, button.getAttribute('aria-busy'), button.getAttribute('aria-disabled'), page.byId('gate').hidden, page.requests.length];
    const failed = seen();

    await page.click(button);
    await page.click(button);
    const turning = seen();
    answer(BROKEN);
    await flush();
    const rested = seen();
    await page.click(button);

    expect({ failed, turning, rested, loaded: [page.byId('gate').hidden, page.byId('name').value] }).toEqual({
      failed: ['Try again', '', null, null, false, 1],
      turning: ['Try again', '', 'true', 'true', false, 2],
      rested: ['Try again', '', null, null, false, 2],
      loaded: [true, 'Madina Rashidova'],
    });
  });
});
