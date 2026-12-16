import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { line } from '../../src/copy';
import { berlinMonthStart } from '../../src/clock';
import { maxRequestCostMicroUsd } from '../../src/model/spend';
import type { SpendPool, Store } from '../../src/store/types';
import { text } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const DE_MEMBERS = -1001000000400;
const first = <T>(variants: readonly T[]): T => variants[0]!;

const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: DE_MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 5, maxAnswerTokens: 400 },
};

async function harness(options: { defaultModel?: string } = {}): Promise<Harness> {
  const h = await createHarness({ register, monthlyBudgetUsd: 1, memberMonthlyBudgetUsd: 1, ...options });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  h.tg.setStatus(DE_MEMBERS, TG.stranger.id, 'member');
  return h;
}

const QUESTION = 'what is UzSU?';

/** The most the first member answer to QUESTION can cost, as the bot reserves it. */
async function memberCallMaxCost(): Promise<number> {
  const h = await harness();
  h.model.script(text('Member answer.'));
  await h.send(privateText(TG.member, QUESTION));
  expect(h.model.requests).toHaveLength(1);
  return maxRequestCostMicroUsd(h.model.requests[0]!);
}

/** The most the first exec answer to 'hello' from Amina can cost, as the bot reserves it. */
async function execCallMaxCost(): Promise<number> {
  const h = await harness();
  h.model.script(text('Exec answer.'));
  await h.send(privateText(TG.amina, 'hello'));
  expect(h.model.requests).toHaveLength(1);
  return maxRequestCostMicroUsd(h.model.requests[0]!);
}

/** Makes the store refuse every usage row of one pool, as a stuck insert would. */
function refuseUsageOf(store: Store, pool: SpendPool): void {
  const original = store.recordUsage.bind(store);
  store.recordUsage = (entry) => (entry.pool === pool ? Promise.reject(new Error('store unavailable')) : original(entry));
}

async function spend(h: Harness, pool: SpendPool, costMicroUsd: number): Promise<void> {
  await h.store.recordUsage({
    at: h.now.value,
    pool,
    telegramUserId: TG.amina.id,
    model: 'claude-haiku-5-5',
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    costMicroUsd,
  });
}

describe('spend pools', () => {
  it('answers a member with the fixed line and no model call once the member pool is spent, while an exec is still answered', async () => {
    const h = await harness();
    await spend(h, 'member', 1_000_000);
    h.model.script(text('Exec answer.'));

    await h.send(privateText(TG.member, 'what is UzSU?'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['🧾 Rais is doing his taxes. Come back later, and bring a calculator.']);
    expect(h.logs.join('')).toContain('member_budget_reached');

    await h.send(privateText(TG.amina, 'hello'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Exec answer.']);
  });

  it('answers an exec with the budget line once the exec pool is spent, while a member is still answered', async () => {
    const h = await harness();
    await spend(h, 'exec', 1_000_000);
    h.model.script(text('Member answer.'));

    await h.send(privateText(TG.amina, 'hello'));
    expect(h.model.requests).toHaveLength(0);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([line('budgetReached', first)]);

    await h.send(privateText(TG.member, 'what is UzSU?'));
    expect(h.model.requests).toHaveLength(1);
    expect(h.tg.textsTo(TG.member.id)).toEqual(['Member answer.']);
  });

  it('records a member answer against the member pool and an exec answer against the exec pool', async () => {
    const h = await harness();
    h.model.script(
      text('Member answer.', { input_tokens: 1000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }),
      text('Exec answer.', { input_tokens: 2000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }),
    );

    await h.send(privateText(TG.member, 'what is UzSU?'));
    await h.send(privateText(TG.amina, 'hello'));

    expect(await h.store.costSince(new Date(0), 'member')).toBe(100);
    expect(await h.store.costSince(new Date(0), 'exec')).toBe(200);
  });

  it('answers a member with the default Haiku model even when MODEL_DEFAULT is Sonnet', async () => {
    const h = await harness({ defaultModel: 'claude-sonnet-5-5' });
    h.model.script(text('Member answer.'), text('Exec answer.'));

    await h.send(privateText(TG.member, QUESTION));
    await h.send(privateText(TG.amina, 'hello'));

    expect(h.model.requests.map((request) => request.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
  });
});

describe('spend reservation', () => {
  it('lets only one of two concurrent member answers through when the pool holds one call at most, and tells the other to try again in a moment', async () => {
    const maxCost = await memberCallMaxCost();
    const h = await harness();
    await spend(h, 'member', 1_000_000 - Math.floor(maxCost * 1.5));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(async () => {
      await gate;
      return text('Member answer.');
    });

    await h.deliver(privateText(TG.member, QUESTION));
    await h.deliver(privateText(TG.stranger, QUESTION));
    // The first call is held in flight until the second one has been refused, however slow the store is.
    const replies = (): string[] => [...h.tg.textsTo(TG.member.id), ...h.tg.textsTo(TG.stranger.id)];
    for (let i = 0; i < 500 && replies().length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await h.app.idle();

    expect(h.model.requests).toHaveLength(1);
    expect(replies().sort()).toEqual([line('budgetHeld', first), 'Member answer.'].sort());
    expect(h.logs.join('')).not.toContain('member_budget_reached');
  });

  it('tells an exec refused only because of another call in flight to try again in a moment, not that the budget is spent', async () => {
    const maxCost = await execCallMaxCost();
    const h = await harness();
    await spend(h, 'exec', 1_000_000 - Math.floor(maxCost * 1.5));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.model.script(async () => {
      await gate;
      return text('Exec answer.');
    });

    await h.deliver(privateText(TG.amina, 'hello'));
    await h.deliver(privateText(TG.bek, 'hello'));
    // The first call is held in flight until the second one has been refused, however slow the store is.
    const replies = (): string[] => [...h.tg.textsTo(TG.amina.id), ...h.tg.textsTo(TG.bek.id)];
    for (let i = 0; i < 500 && replies().length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await h.app.idle();

    expect(h.model.requests).toHaveLength(1);
    expect(replies().sort()).toEqual([line('budgetHeld', first), 'Exec answer.'].sort());
  });

  it('books an answer at the instant its reservation was admitted, even when the call ends in the next month', async () => {
    const h = await harness();
    const admittedAt = new Date('2026-11-30T22:59:00.000Z');
    const answeredAt = new Date('2026-11-30T23:01:00.000Z');
    h.now.value = admittedAt;
    h.model.script(() => {
      h.now.value = answeredAt;
      return text('Exec answer.');
    });

    await h.send(privateText(TG.amina, 'hello'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Exec answer.']);
    // 23:59 Berlin on 30 November, so the row belongs to November.
    expect(await h.store.costSince(berlinMonthStart(answeredAt), 'exec')).toBe(0);
    expect(await h.store.costSince(berlinMonthStart(admittedAt), 'exec')).toBeGreaterThan(0);
  });

  it('refuses a call whose maximum cost exceeds what is left of the pool, and makes one that fits exactly', async () => {
    const maxCost = await memberCallMaxCost();
    const refused = await harness();
    await spend(refused, 'member', 1_000_000 - maxCost + 1);
    await refused.send(privateText(TG.member, QUESTION));
    expect(refused.model.requests).toHaveLength(0);
    expect(refused.tg.textsTo(TG.member.id)).toEqual(['🧾 Rais is doing his taxes. Come back later, and bring a calculator.']);

    const fits = await harness();
    await spend(fits, 'member', 1_000_000 - maxCost);
    fits.model.script(text('Member answer.'));
    await fits.send(privateText(TG.member, QUESTION));
    expect(fits.model.requests).toHaveLength(1);
    expect(fits.tg.textsTo(TG.member.id)).toEqual(['Member answer.']);
  });

  it('releases the reservation after a model error, so the next call still fits', async () => {
    const maxCost = await memberCallMaxCost();
    const h = await harness();
    await spend(h, 'member', 1_000_000 - Math.floor(maxCost * 1.5));
    h.model.script(new Error('model down'), text('Member answer.'));

    await h.send(privateText(TG.member, QUESTION));
    await h.send(privateText(TG.member, QUESTION));

    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.member.id)).toEqual([line('failed', first), 'Member answer.']);
  });

  it('keeps a stuck member usage row from blocking exec answers', async () => {
    const h = await harness();
    refuseUsageOf(h.rawStore, 'member');
    h.model.script(text('Member answer.'), text('Exec answer.'));

    await h.send(privateText(TG.member, QUESTION));
    expect(h.tg.textsTo(TG.member.id)).toEqual([line('failed', first)]);

    await h.send(privateText(TG.amina, 'hello'));
    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Exec answer.']);

    // The member pool itself stays blocked until its row is written.
    await h.send(privateText(TG.member, QUESTION));
    expect(h.model.requests).toHaveLength(2);
    expect(h.tg.textsTo(TG.member.id)).toEqual([line('failed', first), line('failed', first)]);
  });
});
