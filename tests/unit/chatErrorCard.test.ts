import { describe, expect, it } from 'vitest';
import { checked, fakeClock, open, row, SEND, world, type CardPage } from '../helpers/cardWorld';

fakeClock();

const errors = (page: CardPage): string[] => page.msgs.querySelectorAll('.kard').filter((node) => node.classList.contains('err')).map((node) => node.querySelector('p')!.textContent);
const sent = (page: CardPage) => page.requests.filter((request) => request.path === SEND).map((request) => request.body as { text: string; clientId: string });
const tryAgain = (page: CardPage) => page.click(page.msgs.querySelectorAll('.kard button').find((node) => node.textContent === 'Try again')!);

async function failedWith(status: number) {
  const server = world();
  const page = await open(server);
  await page.type(page.byId('text'), 'What is left?');
  await page.click(page.byId('go'));
  await server.sends[0]!.finish({ status, body: status === 503 ? { state: 'busy' } : null });
  return { server, page };
}

describe('a turn that did not work', () => {
  it('has a card under the question after a server error, which sends the same question again', async () => {
    const { page } = await failedWith(500);
    expect(errors(page)).toEqual(['That did not work, and it is my fault.']);

    await tryAgain(page);

    const [first, second] = sent(page);
    expect([second!.text, second!.clientId === first!.clientId]).toEqual(['What is left?', true]);
    expect(errors(page)).toEqual([]);
  });

  it('only reads as not sent after a busy server', async () => {
    const { page } = await failedWith(503);

    expect([errors(page), page.msgs.querySelector('.retry')!.getAttribute('aria-label')]).toEqual([[], 'Not sent. Try again']);
  });

  it('has a card in place of a failure line, which asks the question above it again', async () => {
    const server = world([], [row(1, 'user', 'Who approves leave?'), row(2, 'rais', '⚠️ That did not work, and it is my fault. Try again in a bit.')]);
    const page = await open(server);
    expect([errors(page), page.msgs.querySelectorAll('.ai[data-id]').length]).toEqual([['That did not work, and it is my fault.'], 0]);

    await tryAgain(page);

    expect(sent(page).map(({ text }) => text)).toEqual(['Who approves leave?']);
  });

  it('keeps an older failure line as it stands', async () => {
    const server = world([], [row(1, 'user', 'Who approves leave?'), row(2, 'rais', '⚠️ That did not work, and it is my fault. Try again in a bit.'), row(3, 'user', 'And now?'), row(4, 'rais', 'Your line manager.')]);
    const page = await open(server);
    await checked();

    expect([errors(page), page.msgs.querySelectorAll('.ai[data-id]').map((node) => node.dataset.id)]).toEqual([[], ['2', '4']]);
  });
});
