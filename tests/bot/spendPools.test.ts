import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { line } from '../../src/copy';
import type { SpendPool } from '../../src/store/types';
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

async function harness(): Promise<Harness> {
  const h = await createHarness({ register, monthlyBudgetUsd: 1, memberMonthlyBudgetUsd: 1 });
  h.tg.setStatus(DE_MEMBERS, TG.member.id, 'member');
  return h;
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
    expect(h.tg.textsTo(TG.member.id)).toEqual([line('memberBudgetReached', first)]);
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
});
