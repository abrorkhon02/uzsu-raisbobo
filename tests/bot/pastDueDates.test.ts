import { afterAll, describe, expect, it } from 'vitest';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, testPrisma, TG, usingPrisma } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const NOON = new Date('2026-12-23T11:00:00.000Z');
/** One write call of the model at `now`: the error it got, null without one, and what the model was told of moved dates, and the cards posted. */
async function propose(name: string, input: object, now = NOON): Promise<{ error: string | null; moved: string[] | null; cards: string[] }> {
  const h = await createHarness({ now });
  h.model.script(tool(name, input), text('When should it be due?'));
  await h.send(privateText(TG.amina, 'the date please'));
  const [result] = h.model.toolResults(1);
  const { error, due_dates } = JSON.parse(result!.content as string) as { error?: string; due_dates?: string[] };
  return { error: error ?? null, moved: due_dates ?? null, cards: h.tg.cardsIn(TG.amina.id).map((card) => card.text) };
}

describe('a due date before today', () => {
  it.each([
    ['create_issue', { team: 'OPS', title: 'Book the hall', due_date: '2026-01-15' }],
    ['set_due_date', { identifier: 'OPS-12', due_date: '2026-01-15' }],
    ['update_issue', { identifier: 'OPS-12', due_date: '2026-01-15', priority: 'high' }],
  ])('is the same day of the next year on the card of %s, and the model is told', async (name, input) => {
    const { error, moved, cards } = await propose(name, input);
    expect(error).toBeNull();
    expect(moved).toEqual(['due 2027-01-15, as 2026-01-15 is past']);
    expect(cards).toEqual([expect.stringContaining('15 Jan 2027')]);
  });

  it('is moved in each step of a linear_batch call that has one', async () => {
    const { moved, cards } = await propose('linear_batch', {
      steps: [
        { action: 'create', team: 'OPS', title: 'Book the hall', due_date: '2027-01-16' },
        { action: 'create', team: 'OPS', title: 'Order the chairs', due_date: '2026-01-15' },
        { action: 'update', identifier: 'OPS-12', due_date: '2026-01-17' },
      ],
    });
    expect(moved).toEqual(['step 2: due 2027-01-15, as 2026-01-15 is past', 'step 3: due 2027-01-17, as 2026-01-17 is past']);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.match(/\d+ Jan \d{4}/g)).toEqual(['16 Jan 2027', '15 Jan 2027', '17 Jan 2027']);
  });

  it('refuses a whole linear_batch call with the number of each step whose day is only past', async () => {
    const { error, cards } = await propose('linear_batch', {
      steps: [
        { action: 'create', team: 'OPS', title: 'Book the hall', due_date: '2027-01-15' },
        { action: 'create', team: 'OPS', title: 'Order the chairs', due_date: '2026-12-01' },
        { action: 'update', identifier: 'OPS-12', due_date: '2026-12-02' },
      ],
    });
    expect(error).toBe(
      'step 2: 1 Dec 2026 is in the past; today is 23 Dec 2026. Ask the person for another date. step 3: 2 Dec 2026 is in the past; today is 23 Dec 2026. Ask the person for another date.',
    );
    expect(cards).toEqual([]);
  });

  it.each([
    ['yesterday', '2026-12-22', '22 Dec 2026'],
    ['a day whose next one is still past', '2025-01-15', '15 Jan 2025'],
  ])('is refused for %s, and no card is posted', async (_name, due_date, shown) => {
    const { error, cards } = await propose('set_due_date', { identifier: 'OPS-12', due_date });
    expect(error).toBe(`${shown} is in the past; today is 23 Dec 2026. Ask the person for another date.`);
    expect(cards).toEqual([]);
  });

  it('is refused for a 29 February the next year does not have', async () => {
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
    const { error, moved, cards } = await propose(name, input);
    expect(error).toBeNull();
    expect(moved).toBeNull();
    expect(cards).toHaveLength(1);
  });

  it('is measured by the day in Berlin, which begins before the day in UTC', async () => {
    const pastMidnight = new Date('2026-12-23T23:30:00.000Z');
    expect((await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-23' }, pastMidnight)).error).toBe(
      '23 Dec 2026 is in the past; today is 24 Dec 2026. Ask the person for another date.',
    );
    expect((await propose('set_due_date', { identifier: 'OPS-12', due_date: '2026-12-24' }, pastMidnight)).cards).toHaveLength(1);
  });
});
