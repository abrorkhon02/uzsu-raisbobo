import { afterAll, describe, expect, it } from 'vitest';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const NOON = new Date('2026-12-23T11:00:00.000Z');
const NEXT_JANUARY =
  '15 Jan 2026 is in the past; today is 23 Dec 2026. If the person means the next one, call again with 2027-01-15; if they name a past date on purpose, ask them for another.';

/** One write call of the model at `now`: the error it got, null without one, and how many cards were posted. */
async function propose(name: string, input: object, now = NOON): Promise<{ error: string | null; cards: number; h: Harness }> {
  const h = await createHarness({ now });
  h.model.script(tool(name, input), text('When should it be due?'));
  await h.send(privateText(TG.amina, 'the date please'));
  const [result] = h.model.toolResults(1);
  const { error } = JSON.parse(result!.content as string) as { error?: string };
  return { error: error ?? null, cards: h.tg.cardsIn(TG.amina.id).length, h };
}

describe('a due date before today', () => {
  it.each([
    ['create_issue', { team: 'OPS', title: 'Book the hall', due_date: '2026-01-15' }],
    ['set_due_date', { identifier: 'OPS-12', due_date: '2026-01-15' }],
    ['update_issue', { identifier: 'OPS-12', due_date: '2026-01-15', priority: 'high' }],
  ])('is refused by %s with the same day of the next year, and no card is posted', async (name, input) => {
    const { error, cards } = await propose(name, input);
    expect(error).toBe(NEXT_JANUARY);
    expect(cards).toBe(0);
  });

  it('refuses a whole linear_batch call with the number of each such step, a create or an update', async () => {
    const { error, cards } = await propose('linear_batch', {
      steps: [
        { action: 'create', team: 'OPS', title: 'Book the hall', due_date: '2027-01-15' },
        { action: 'create', team: 'OPS', title: 'Order the chairs', due_date: '2026-01-15' },
        { action: 'update', identifier: 'OPS-12', due_date: '2026-01-15' },
      ],
    });
    expect(error).toBe(`step 2: ${NEXT_JANUARY} step 3: ${NEXT_JANUARY}`);
    expect(cards).toBe(0);
  });

  it.each([
    ['yesterday', '2026-12-22', '22 Dec 2026'],
    ['a day whose next one is still past', '2025-01-15', '15 Jan 2025'],
  ])('names no other date for %s', async (_name, due_date, shown) => {
    const { error, cards } = await propose('set_due_date', { identifier: 'OPS-12', due_date });
    expect(error).toBe(`${shown} is in the past; today is 23 Dec 2026. Ask the person for another date.`);
    expect(cards).toBe(0);
  });

  it('names no 29 February for a year without one', async () => {
    const { error } = await propose('set_due_date', { identifier: 'OPS-12', due_date: '2028-02-29' }, new Date('2028-12-23T11:00:00.000Z'));
    expect(error).toBe('29 Feb 2028 is in the past; today is 23 Dec 2028. Ask the person for another date.');
  });
});

describe('a due date of today or later', () => {
  it.each([
    ['create_issue', { team: 'OPS', title: 'Book the hall', due_date: '2026-12-23' }],
    ['set_due_date', { identifier: 'OPS-12', due_date: '2026-12-23' }],
    ['update_issue', { identifier: 'OPS-12', due_date: '2026-12-23' }],
    ['linear_batch', { steps: [{ action: 'create', team: 'OPS', title: 'Book the hall', due_date: '2026-12-23' }, { action: 'update', identifier: 'OPS-12', due_date: '2026-12-24' }] }],
  ])('is taken by %s', async (name, input) => {
    const { error, cards } = await propose(name, input);
    expect(error).toBeNull();
    expect(cards).toBe(1);
  });

  it('is measured by the day in Berlin, which begins before the day in UTC', async () => {
    const pastMidnight = new Date('2026-12-23T23:30:00.000Z');
    expect((await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-23' }, pastMidnight)).error).toBe(
      '23 Dec 2026 is in the past; today is 24 Dec 2026. Ask the person for another date.',
    );
    expect((await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-24' }, pastMidnight)).cards).toBe(1);
  });
});
