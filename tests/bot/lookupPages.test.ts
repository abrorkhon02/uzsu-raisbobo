import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AccessRegister } from '../../src/accessRegister';
import { KnowledgeIndex } from '../../src/knowledge/index';
import { createHarness, GROUP_ID, testPrisma, TG, usingPrisma, type Harness } from '../helpers/harness';
import { text, tool } from '../helpers/fakeModel';
import { knowledgePage } from '../helpers/fakeNotion';
import { BOT_MENTION, groupText, privateText } from '../helpers/telegram';

const MEMBERS_CHAT = -1001000000400;
const REGISTER: AccessRegister = {
  on: true,
  groups: [
    { key: 'superheroes', chatId: GROUP_ID, country: 'DE', kind: 'exec' },
    { key: 'de-members', chatId: MEMBERS_CHAT, country: 'DE', kind: 'members' },
  ],
  exec: [TG.amina.id, TG.bek.id],
  brief: [],
  mail: new Map(),
  owner: TG.amina.id,
  members: { dailyRequests: 10, maxAnswerTokens: 400 },
};

const VISA = 'Working hours\nDuring term most degree students may work up to 20 hours a week. In the holidays full time is usually allowed.';
const PAGES = [
  knowledgePage({ id: 'visa', workspace: 'UK', title: 'Student visa questions', text: VISA, publicUrl: 'https://uk.example.site/visa' }),
  knowledgePage({ id: 'staff', workspace: 'UK', title: 'Staff working hours', text: 'During term the board may work 5 hours a week.', publicUrl: null }),
  knowledgePage({ id: 'housing', workspace: 'DE', title: 'Housing help', text: 'Finding a room is the hardest part of the first months.', publicUrl: 'https://de.example.site/housing' }),
];

let h: Harness;
beforeEach(async () => {
  const knowledgeIndex = new KnowledgeIndex(['DE', 'UK']);
  knowledgeIndex.load(PAGES);
  for (const workspace of ['DE', 'UK'] as const) knowledgeIndex.applyListing(workspace, PAGES.filter((page) => page.workspace === workspace));
  h = await createHarness({ notion: true, knowledgeIndex, register: REGISTER });
  h.tg.setStatus(GROUP_ID, TG.member.id, 'left');
  for (const person of [TG.member, TG.bek]) h.tg.setStatus(MEMBERS_CHAT, person.id, 'member');
});
afterAll(async () => {
  if (usingPrisma()) await testPrisma().$disconnect();
});

const asked = (): string => JSON.stringify(h.model.requests[0]!.messages[0]);

describe('pages given with the question', () => {
  it('gives a member the public page that answers, before any search, and never an unpublished one', async () => {
    h.model.script(text('Up to 20 hours a week.'));

    await h.send(privateText(TG.member, 'how many hours can i work during term?'));

    expect(asked()).toContain('may work up to 20 hours a week');
    expect(asked()).not.toContain('Staff working hours');
  });

  it('lists the page as a source only when the answer names it', async () => {
    const buttonsAfter = async (answer: string) => {
      h.model.script(text(answer));
      await h.send(privateText(TG.member, 'how many hours can i work during term?'));
      return h.tg.visible(TG.member.id).at(-1)!.buttons.map((button) => button.text);
    };

    expect(await buttonsAfter('Up to 20 hours a week.')).toEqual([]);
    expect(await buttonsAfter('Up to 20 hours a week.\n---sources: visa---')).toEqual(['UK · Student visa questions']);
  });

  it('gives a member no page when only an unpublished one covers the question', async () => {
    h.model.script(text('I do not know.'));

    await h.send(privateText(TG.member, 'how many hours does the board staff work?'));

    expect(asked()).not.toContain('UzSU pages that may answer this message');
    expect(asked()).not.toContain('the board may work 5 hours');
  });

  it('gives leadership the unpublished page in private', async () => {
    h.model.script(text('5 hours a week.'));

    await h.send(privateText(TG.bek, 'how many hours does the board staff work?'));

    expect(asked()).toContain('the board may work 5 hours a week');
  });

  it('keeps an unpublished page out of a members group, also when a leader asks there', async () => {
    h.model.script(text('I do not know.'));

    await h.send(groupText(TG.bek, MEMBERS_CHAT, `${BOT_MENTION} how many hours does the board staff work?`));

    expect(h.model.requests).toHaveLength(1);
    expect(asked()).not.toContain('the board may work 5 hours');
  });

  it('gives no page when none covers the question', async () => {
    h.model.script(text('No idea.'));

    await h.send(privateText(TG.member, 'can i play football in the holidays?'));

    expect(asked()).not.toContain('UzSU pages that may answer this message');
  });
});

describe('what search_knowledge finds', () => {
  /** The titles the model gets for `query`, best first, when these pages are the whole knowledge base. */
  async function found(pages: [title: string, text: string][], query: string): Promise<string[]> {
    const knowledgeIndex = new KnowledgeIndex(['DE']);
    knowledgeIndex.load(pages.map(([title, body], index) => knowledgePage({ id: `p${index}`, workspace: 'DE', title, text: body })));
    const target = await createHarness({ notion: true, knowledgeIndex });
    target.model.script(tool('search_knowledge', { query }), text('Here it is.'));
    await target.send(privateText(TG.amina, 'please look it up'));
    const { results } = JSON.parse(target.model.toolResults(1)[0]!.content as string) as { results: { title: string }[] };
    return results.map(({ title }) => title);
  }

  it('reads IT, US and May as words of the question', async () => {
    const teams: [string, string][] = [
      ['Events team', 'Who is in the team: Bek leads the team.'],
      ['Culture team', 'Who is in the team: Olim leads the team.'],
      ['IT team', 'Members and leads: Kamola, Timur and Nodir run the accounts, the site, the mail and the bots of every branch.'],
    ];
    expect((await found(teams, 'who is in the IT team'))[0]).toBe('IT team');
    const trips: [string, string][] = [
      ['Trips', 'Plan of trips. Plan of trips for students.'],
      ['Partners', 'A longer page that names partners in the US and what each of them does for students abroad during the year.'],
      ['Spring', 'A longer page of what happens in May and who prepares it, with the rooms, the food and the music for the students.'],
    ];
    expect(await found(trips, 'us')).toEqual(['Partners']);
    expect(await found(trips, 'plan for may')).toContain('Spring');
  });

  it('puts the page whose title is the question first, and still boosts a title with fillers inside a longer one', async () => {
    const pages: [string, string][] = [
      ['Join', 'Join.'],
      ['How to join', 'Fill in the form, then wait for the interview with a lead of the team.'],
      ['Notes', 'People join late. Others join online. Some join by phone.'],
    ];
    expect((await found(pages, 'how to join'))[0]).toBe('How to join');
    expect((await found(pages.slice(1), 'join the student union in Berlin'))[0]).toBe('How to join');
  });

  it('finds a page that has only a related word for housing', async () => {
    const pages: [string, string][] = [
      ['Rooms', 'A flat near the campus costs more.'],
      ['Gala', 'Bring chairs.'],
    ];
    expect(await found(pages, 'housing')).toEqual(['Rooms']);
  });

  it.each([
    ['German', 'Wann ist die Winter Gala am 6. Dezember in Hamburg?', 'Winter Gala'],
    ['German', 'Wer bekommt den DAAD Zuschuss von Kamola?', 'DAAD grant'],
    ['Uzbek', "Winter Gala 6-dekabr kuni Hamburgda bo'ladimi?", 'Winter Gala'],
    ['Uzbek', 'DAAD granti haqida Kamola nima degan?', 'DAAD grant'],
    ['Russian', 'Когда будет Winter Gala, 6 декабря в Hamburg?', 'Winter Gala'],
    ['Russian', 'Кто получает DAAD, спросить у Kamola?', 'DAAD grant'],
  ])('finds the English page for a question in %s by its names, dates and terms: %s', async (_language, query, title) => {
    const pages: [string, string][] = [
      ['Housing help', 'Finding a room is the hardest part of the first months. In Hamburg ask early.'],
      ['Winter Gala', 'The gala is on 6 December 2026 in Hamburg. Doors open at six.'],
      ['DAAD grant', 'Kamola answers questions about the grant. Apply before 15 January.'],
      ['Board', 'Bek leads the board. The board meets in winter.'],
    ];
    expect((await found(pages, query))[0]).toBe(title);
  });
});

describe('a lookup that finds nothing', () => {
  /** The note each scripted lookup got, in order. */
  const notes = (count: number) =>
    Array.from({ length: count }, (_, index) => (JSON.parse(h.model.toolResults(index + 1).at(-1)!.content as string) as { note?: string }).note);

  it('tells the model not to repeat a lookup that found nothing, whatever its case', async () => {
    h.model.script(tool('list_issues', { query: 'flyer' }), tool('list_issues', { query: 'Flyer ' }), text('There is no flyer task.'));

    await h.send(privateText(TG.amina, 'push the flyer task to next monday'));

    expect(notes(2)).toEqual([
      undefined,
      'This same lookup found nothing before. Do not repeat it: say that nothing was found for it, and still look up anything else the person asked about.',
    ]);
  });

  it('gives no note while different people and tasks are looked up one after another', async () => {
    h.model.script(...['Nodir', 'Olim', 'Kamola', 'Timur', 'Rustam'].map((query) => tool('list_issues', { query })), text('None of them.'));

    await h.send(privateText(TG.amina, 'who has open tasks: Nodir, Olim, Kamola, Timur, Rustam?'));

    expect(notes(5)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('tells the model to stop at the fourth wording of one text search, not at lookups of other tools', async () => {
    h.model.script(
      tool('search_knowledge', { query: 'zebra' }),
      tool('find_people', { query: 'zebra' }),
      tool('search_knowledge', { query: 'zebra keeper' }),
      tool('list_projects', { query: 'zebra' }),
      tool('search_knowledge', { query: 'zebra stripes' }),
      tool('search_knowledge', { query: 'zebra crossing' }),
      text('There is no zebra.'),
    );

    await h.send(privateText(TG.amina, 'who keeps the zebra'));

    const none = 'Nothing found in the pages this person may read. Say it in those words, never that it does not exist.';
    expect(notes(6)).toEqual([
      none,
      undefined,
      none,
      undefined,
      none,
      `${none} Nothing found again. Do not search again with other words: tell the person now that you cannot find it in what they may read here, naming what was looked for and where, and never that it does not exist.`,
    ]);
  });
});

describe('a card about an existing task', () => {
  it('names the person the task belongs to, and nobody when it is the asker', async () => {
    h.model.script(tool('set_state', { identifier: 'OPS-13', state: 'done' }), text(''));
    await h.send(privateText(TG.amina, 'close the tea task'));
    h.model.script(tool('set_state', { identifier: 'OPS-12', state: 'done' }), text(''));
    await h.send(privateText(TG.amina, 'close my hall task'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([
      'Move to Done (was In Progress)\n\nOrder tea for the meetup OPS-13\nAssigned to Bek',
      'Move to Done (was Todo)\n\nBook the hall for the winter meetup OPS-12',
    ]);
  });

  it('leaves out a priority the task already has', async () => {
    h.linear.issues.find((issue) => issue.identifier === 'OPS-12')!.priority = 2;
    h.model.script(tool('update_issue', { identifier: 'OPS-12', priority: 'high', due_date: '2026-11-30' }), text(''));

    await h.send(privateText(TG.amina, 'OPS-12 high, due on the 30th'));

    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toBe('Move due date to 30 Nov (was 20 Nov)\n\nBook the hall for the winter meetup OPS-12');
  });
});
