import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import type { KnowledgePage } from '../../src/store/types';
import { ask, signed, startChatServer, type Started } from '../helpers/chatWeb';
import { knowledgePage } from '../helpers/fakeNotion';
import { text, tool } from '../helpers/fakeModel';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { privateText } from '../helpers/telegram';

// What a person is given to read: pages of their own country first, nothing said of pages they may not open, and the
// same tools in Telegram and in the Mini App.

const MEMBERS = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 50, maxAnswerTokens: 400 },
};
const DE_PAGE = knowledgePage({ id: 'de-help', workspace: 'DE', title: 'Ask for help', text: 'Ask for help in the Tea Germany group. Help is quick.', publicUrl: 'https://de.example.site/help' });
const UK_PAGE = knowledgePage({ id: 'uk-help', workspace: 'UK', title: 'Support', text: 'Members ask for help in the Tea UK group, where somebody answers on most days of the week.', publicUrl: 'https://uk.example.site/help' });
const HIDDEN = knowledgePage({ id: 'hidden-page', workspace: 'DE', title: 'Zebra budget', text: 'The zebra budget is 900 euros.', publicUrl: null });

let started: Started | null = null;
afterEach(async () => {
  await started?.close();
  started = null;
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

async function world(pages: KnowledgePage[], country?: 'DE' | 'UK' | 'Global'): Promise<Harness> {
  const knowledgeIndex = new KnowledgeIndex(['DE', 'UK']);
  knowledgeIndex.load(pages);
  for (const workspace of ['DE', 'UK'] as const) knowledgeIndex.applyListing(workspace, pages.filter((page) => page.workspace === workspace));
  const h = await createHarness({ notion: true, knowledgeIndex, register: REGISTER });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  h.tg.setStatus(MEMBERS, TG.member.id, 'member');
  if (country !== undefined) await h.rawStore.insertRegisterPerson({ name: 'Dana Example', telegramId: TG.member.id, country, source: 'card', now: h.now.value });
  return h;
}

const foundBy = async (h: Harness, query: string): Promise<string[]> => {
  h.model.script(tool('search_knowledge', { query }), text('Here it is.'));
  await h.send(privateText(TG.member, 'hello there'));
  const { results } = JSON.parse(h.model.toolResults(1)[0]!.content as string) as { results: { id: string }[] };
  return results.map((page) => page.id);
};
const firstQuestion = (h: Harness): string => JSON.stringify(h.model.requests[0]!.messages[0]);

describe('pages of the asker’s own country', () => {
  it('come first for a person of the UK, with the German page still listed', async () => {
    expect(await foundBy(await world([DE_PAGE, UK_PAGE], 'UK'), 'ask for help')).toEqual(['uk-help', 'de-help']);
  });

  it.each([undefined, 'Global', 'DE'] as const)('keep the order of the search for country %s', async (country) => {
    expect(await foundBy(await world([DE_PAGE, UK_PAGE], country), 'ask for help')).toEqual(['de-help', 'uk-help']);
  });

  it('read the country once in a turn that searches twice', async () => {
    const h = await world([DE_PAGE, UK_PAGE], 'UK');
    h.model.script(tool('search_knowledge', { query: 'ask for help' }), tool('search_knowledge', { query: 'help group' }), text('Here it is.'));

    await h.send(privateText(TG.member, 'how do I ask for help?'));

    expect(h.model.requests).toHaveLength(3);
    // Once for the country and once for the Linear link of the entry.
    expect(h.storeCalls.filter((call) => call === 'findRegisterPersonByContact')).toHaveLength(2);
  });

  it('leave a place for the best page of the other country, however many there are', async () => {
    const many = [1, 2, 3, 4, 5, 6].map((at) => ({ ...UK_PAGE, id: `uk-${at}`, title: `Support ${at}` }));

    expect(await foundBy(await world([DE_PAGE, ...many], 'UK'), 'ask for help')).toEqual(['uk-1', 'uk-2', 'uk-3', 'uk-4', 'de-help']);
  });

  it('do not outrank the country the question names', async () => {
    expect(await foundBy(await world([DE_PAGE, UK_PAGE], 'UK'), 'ask for help in the tea group germany')).toEqual(['de-help', 'uk-help']);
  });

  it('come first among the pages given with the question', async () => {
    const h = await world([DE_PAGE, UK_PAGE], 'UK');
    h.model.script(text('In the Tea UK group.'));

    await h.send(privateText(TG.member, 'where do i ask for help?'));

    const given = firstQuestion(h);
    expect(given.indexOf('uk-help')).toBeGreaterThan(0);
    expect(given.indexOf('uk-help')).toBeLessThan(given.indexOf('de-help'));
  });

  it('are named to the model as the person’s own, and nothing is said without a country', async () => {
    const asked = async (country?: 'UK'): Promise<string> => {
      const h = await world([DE_PAGE, UK_PAGE], country);
      h.model.script(text('Hello.'));
      await h.send(privateText(TG.member, 'hello there'));
      return firstQuestion(h);
    };

    expect(await asked('UK')).toContain('The person belongs to UzSU UK.');
    expect(await asked()).not.toContain('The person belongs to');
  });
});

describe('a page the person may not read', () => {
  it('leaves everything the model gets the same as when there is no such page', async () => {
    const requests = async (pages: KnowledgePage[]) => {
      const h = await world(pages);
      h.model.script(tool('search_knowledge', { query: 'zebra budget' }), tool('get_knowledge_page', { id: 'hidden-page' }), text('I cannot find it in the pages you may read.'));
      await h.send(privateText(TG.member, 'what is the zebra budget?'));
      // The fake model numbers its calls across tests; the joke of the turn is drawn at random.
      return { results: [1, 2].map((at) => h.model.toolResults(at)[0]!.content), question: firstQuestion(h).replace(/Model joke for this turn: [^"\\]+/g, '') };
    };

    const hidden = await requests([DE_PAGE, HIDDEN]);

    expect(hidden).toEqual(await requests([DE_PAGE]));
    expect(JSON.parse(hidden.results[0] as string)).toEqual({
      results: [],
      saved_facts: [],
      note: 'Nothing found in the pages this person may read. Say it in those words, never that it does not exist.',
    });
  });
});

describe('the same person in Telegram and in the Mini App', () => {
  it.each([TG.member, TG.amina])('is offered the same tools and rules, web search included: $first_name', async (person) => {
    started = await startChatServer({ register: REGISTER, webSearchDailyPerUser: 50, statuses: [{ chatId: GROUP_ID, userId: TG.member.id, status: 'left' }, { chatId: MEMBERS, userId: TG.member.id, status: 'member' }] });
    const { h, port } = started;
    h.model.script(text('Mild.'), text('Mild.'));

    await h.send(privateText(person, 'weather in Leeds on Friday?'));
    await ask(port, signed(h, person.id), 'weather in Leeds on Friday?');

    const [chat, app] = h.model.requests;
    expect(app!.tools).toEqual(chat!.tools);
    expect(app!.system).toEqual(chat!.system);
    expect(chat!.tools!.at(-1)).toEqual({ type: 'web_search_20250305', name: 'web_search', max_uses: 5 });
  });
});
