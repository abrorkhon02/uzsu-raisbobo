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

describe('a lookup that finds nothing', () => {
  it('tells the model to stop searching the second time, not the first', async () => {
    h.model.script(tool('list_issues', { query: 'flyer' }), tool('list_issues', { query: 'leaflet' }), text('There is no flyer task.'));

    await h.send(privateText(TG.amina, 'push the flyer task to next monday'));

    const notes = [1, 2].map((request) => (JSON.parse(h.model.toolResults(request).at(-1)!.content as string) as { note?: string }).note);
    expect(notes).toEqual([
      undefined,
      'Nothing found again. Do not search again with other words: tell the person now that this does not exist here, naming what was looked for and where.',
    ]);
  });

  it('counts empty lookups of different tools together and stops at the fourth', async () => {
    h.model.script(
      tool('list_issues', { query: 'culture' }),
      tool('find_people', { query: 'culture lead' }),
      tool('search_knowledge', { query: 'culture' }),
      tool('list_projects', { query: 'culture' }),
      text('There is no culture lead.'),
    );

    await h.send(privateText(TG.amina, 'who is the lead of culture'));

    const noted = [1, 2, 3, 4].map((request) => 'note' in (JSON.parse(h.model.toolResults(request).at(-1)!.content as string) as object));
    expect(noted).toEqual([false, false, false, true]);
  });
});

describe('a card about an existing task', () => {
  it('names the person the task belongs to, and nobody when it is the asker', async () => {
    h.model.script(tool('set_state', { identifier: 'OPS-13', state: 'done' }), text(''));
    await h.send(privateText(TG.amina, 'close the tea task'));
    h.model.script(tool('set_state', { identifier: 'OPS-12', state: 'done' }), text(''));
    await h.send(privateText(TG.amina, 'close my hall task'));

    expect(h.tg.cardsIn(TG.amina.id).map((card) => card.text)).toEqual([
      'Move to Done\n\nOrder tea for the meetup OPS-13\nAssigned to Bek',
      'Move to Done\n\nBook the hall for the winter meetup OPS-12',
    ]);
  });

  it('leaves out a priority the task already has', async () => {
    h.linear.issues.find((issue) => issue.identifier === 'OPS-12')!.priority = 2;
    h.model.script(tool('update_issue', { identifier: 'OPS-12', priority: 'high', due_date: '2026-11-30' }), text(''));

    await h.send(privateText(TG.amina, 'OPS-12 high, due on the 30th'));

    expect(h.tg.cardsIn(TG.amina.id)[0]!.text).toBe('Move due date to 30 Nov\n\nBook the hall for the winter meetup OPS-12');
  });
});
