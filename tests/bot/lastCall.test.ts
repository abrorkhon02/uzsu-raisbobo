import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { lines } from '../../src/copy';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { message, text, tool } from '../helpers/fakeModel';
import { knowledgePage } from '../helpers/fakeNotion';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness, type HarnessOptions } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

// A turn that used up its tool rounds: the model is called once more, may call no tool, and answers from what it has.

afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const MEMBERS = -1001000000400;
const register: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 20, maxAnswerTokens: 400 },
};

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const index = new KnowledgeIndex(['DE']);
  index.load([knowledgePage({ id: 'page-open', title: 'Guide', text: 'Sign in at the portal.', publicUrl: 'https://uzsu.notion.site/page-open' })]);
  index.applyListing('DE', [{ id: 'page-open', publicUrl: 'https://uzsu.notion.site/page-open' }]);
  const h = await createHarness({ register, notion: true, knowledgeIndex: index, ...options });
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  return h;
}

const teams = (): Anthropic.Message => tool('list_teams', {});
const times = (count: number, step: () => Anthropic.Message): Anthropic.Message[] => Array.from({ length: count }, step);
const teamReads = (h: Harness): number => h.linear.reads.filter((read) => read === 'listTeams').length;
const choices = (h: Harness): (string | undefined)[] => h.model.requests.map((request) => request.tool_choice?.type);
const NOT_RUN =
  'The call was not run: no more lookups are possible for this answer. Answer the person now from what you already have, in their language, and say plainly what you could not find or do.';

describe('the last call of a turn past its tool rounds', () => {
  it('gives an exec the answer, with the tools kept, none callable, and the seventh lookup not run', async () => {
    const h = await harness();
    h.model.script(...times(7, teams), text('Two teams, the rest I could not check.'));

    await h.send(privateText(TG.amina, 'compare all teams'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual(['Two teams, the rest I could not check.']);
    expect(teamReads(h)).toBe(6);
    expect(choices(h)).toEqual([...Array<undefined>(7), 'none']);
    expect(h.model.requests[7]!.tools).toEqual(h.model.requests[6]!.tools);
    expect(h.model.toolResults(7).at(-1)).toMatchObject({ content: NOT_RUN, is_error: true });
  });

  it('caches the system text and no longer the conversation', async () => {
    const h = await harness();
    h.model.script(...times(7, teams), text('Two teams.'));

    await h.send(privateText(TG.amina, 'compare all teams'));

    expect(h.model.requests.map((request) => request.cache_control?.type)).toEqual([...Array<string>(7).fill('ephemeral'), undefined]);
    expect((h.model.requests[7]!.system as Anthropic.TextBlockParam[]).at(-1)!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  });

  it('gives a member the answer, with the third lookup not run', async () => {
    const h = await harness();
    h.model.script(...times(3, () => tool('search_knowledge', { query: 'portal' })), text('Sign in at the portal.'));

    await h.send(privateText(TG.member, 'how do I sign in?'));

    expect(h.tg.textsTo(TG.member.id)).toEqual(['Sign in at the portal.']);
    expect(choices(h)).toEqual([undefined, undefined, undefined, 'none']);
    expect(h.model.toolResults(2).map((result) => result.is_error === true)).toEqual([false]);
    expect(h.model.toolResults(3).map((result) => result.content)).toEqual([NOT_RUN]);
  });

  it.each([
    ['asks for tools again', teams],
    ['pauses', () => message([], 'pause_turn')],
  ])('ends with the fixed line when the model %s, with no ninth call', async (_how, step) => {
    const h = await harness();
    h.model.script(...times(7, teams), step(), text('never sent'));

    await h.send(privateText(TG.amina, 'compare all teams'));

    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.tooManySteps[0]]);
    expect(h.model.requests).toHaveLength(8);
    expect(teamReads(h)).toBe(6);
  });

  it('is not made when the budget is used up before it', async () => {
    const h = await harness({ monthlyBudgetUsd: 1 });
    h.model.script(...times(6, teams), message(teams().content, 'tool_use', { input_tokens: 10_000_000 }), text('never sent'));

    await h.send(privateText(TG.amina, 'compare all teams'));

    expect(h.model.requests).toHaveLength(7);
    expect(h.tg.textsTo(TG.amina.id)).toEqual([lines.budgetReached[0]]);
  });

  it('is not made when the hourly limit is reached before it', async () => {
    const h = await harness();
    h.model.script(...times(23, () => text('ok')));
    for (let i = 0; i < 23; i += 1) await h.send(privateText(TG.amina, `question ${i}`));
    h.model.script(...times(7, teams), text('never sent'));

    await h.send(privateText(TG.amina, 'compare all teams'));

    expect(h.model.requests).toHaveLength(30);
    expect(h.tg.lastTextTo(TG.amina.id)).toBe(lines.rateLimited[0]);
  });
});
