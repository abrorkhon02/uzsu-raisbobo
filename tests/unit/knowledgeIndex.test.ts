import { describe, expect, it } from 'vitest';
import { KnowledgeIndex, MAX_EXCERPT_CHARS, tokenize } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';

function index(pages: Parameters<KnowledgeIndex['load']>[0]): KnowledgeIndex {
  const built = new KnowledgeIndex();
  built.load(pages);
  return built;
}

function multiWorkspaceIndex(pages: Parameters<KnowledgeIndex['load']>[0]): KnowledgeIndex {
  const built = new KnowledgeIndex(['DE', 'UK']);
  built.load(pages);
  return built;
}

const STRUCTURE_BODY = 'Country team meets weekly and runs events for students. '.repeat(110);

function workspaceFixture(): KnowledgeIndex {
  return multiWorkspaceIndex([
    knowledgePage({ id: 'uk-structure', workspace: 'UK', title: 'Structure', text: STRUCTURE_BODY }),
    knowledgePage({ id: 'uk-uzsu', workspace: 'UK', title: 'UzSU UK', text: 'Overview of the country team and its projects.' }),
    knowledgePage({ id: 'uk-leadership', workspace: 'UK', title: 'Leadership', text: 'The leadership team sets the plan for the country.' }),
    knowledgePage({ id: 'uk-onboarding', workspace: 'UK', title: 'Onboarding: leadership', text: 'How new officers join and meet the leadership.' }),
    knowledgePage({ id: 'uk-it', workspace: 'UK', title: 'IT and Digital', text: 'Tools and accounts the team uses.' }),
    knowledgePage({ id: 'uk-how-we-work', workspace: 'UK', title: 'How we work', text: 'The team meets weekly, shares updates and reviews the structure and leadership of each project.' }),
    knowledgePage({ id: 'de-structure', workspace: 'DE', title: 'Structure', text: STRUCTURE_BODY }),
    knowledgePage({ id: 'de-uzsu', workspace: 'DE', title: 'UzSU Germany', text: 'Overview of the German country team and its projects.' }),
    knowledgePage({ id: 'de-onboarding', workspace: 'DE', title: 'Onboarding: leadership', text: 'How new officers join and meet the leadership in Germany.' }),
  ]);
}

describe('tokenize', () => {
  it('keeps Unicode letters and digits and drops single characters', () => {
    expect(tokenize("Dars jadvali o'zgardi, 12-oktabr!")).toEqual(['dars', 'jadvali', 'zgardi', '12', 'oktabr']);
    expect(tokenize('Расписание занятий')).toEqual(['расписание', 'занятий']);
  });
});

describe('KnowledgeIndex', () => {
  it('ranks a title match above a body match', () => {
    const built = index([
      knowledgePage({ id: 'body', title: 'Other page', text: 'The budget is approved by the board.' }),
      knowledgePage({ id: 'title', title: 'Budget rules', text: 'The board approves it.' }),
    ]);

    expect(built.search('budget', 'all').map((hit) => hit.id)).toEqual(['title', 'body']);
  });

  it('matches Uzbek and Cyrillic queries', () => {
    const built = index([
      knowledgePage({ id: 'uz', title: 'Dars jadvali', text: "Dars jadvali har oyning boshida yangilanadi." }),
      knowledgePage({ id: 'ru', title: 'Расписание', text: 'Расписание занятий публикуется в начале месяца.' }),
    ]);

    expect(built.search('jadvali', 'all').map((hit) => hit.id)).toEqual(['uz']);
    expect(built.search('расписание', 'all').map((hit) => hit.id)).toEqual(['ru']);
  });

  it('returns an excerpt of at most 600 characters around the match', () => {
    const text = `${'a '.repeat(1000)}target words${' b'.repeat(1000)}`;
    const built = index([knowledgePage({ id: 'long', title: 'Long', text })]);

    const [hit] = built.search('target', 'all');

    expect(hit!.excerpt.length).toBeLessThanOrEqual(MAX_EXCERPT_CHARS);
    expect(hit!.excerpt).toContain('target');
  });

  it('returns nothing when no page matches', () => {
    const built = index([knowledgePage({ id: 'one', title: 'One', text: 'nothing relevant here' })]);

    expect(built.search('zebra', 'all')).toEqual([]);
    expect(built.search('a', 'all')).toEqual([]);
  });

  it('ranks a whole-title match above a body match and the named workspace Structure page above the other', () => {
    const built = workspaceFixture();
    const ids = (query: string): string[] => built.search(query, 'all').map((hit) => hit.id);

    // The multiplicative full-title boost lifts Leadership above How we work, which matches all three terms in its body.
    expect(ids('UK structure leadership')[0]).toBe('uk-leadership');
    // The UzSU overview page is itself a whole-title match with a higher BM25 score, so the named Structure page is
    // checked against the other workspace's Structure page rather than for first place.

    for (const query of ['UzSU UK structure', 'current structure of UzSU UK', 'UK structure leadership']) {
      expect(ids(query)).toContain('uk-structure');
      expect(ids(query).indexOf('uk-structure')).toBeLessThan(ids(query).indexOf('de-structure'));
    }
    expect(ids('Germany structure')[0]).toBe('de-structure');
  });

  it('finds the page by the topic words of a question, by another form of a word and by a related word', () => {
    const built = index([
      knowledgePage({ id: 'faq', title: 'Questions members ask most', text: 'A friend who is not a member may come to every open event.' }),
      knowledgePage({ id: 'welcome', title: 'Welcome guide', text: 'How to come to us: what you can do, who can help, and how to get to the office.' }),
    ]);

    expect(built.search('can family come to the gala?', 'all').map((hit) => hit.id)).toEqual(['faq']);
    expect(built.search('guests at events', 'all').map((hit) => hit.id)).toEqual(['faq']);
  });

  it('cuts the excerpt where most of the words asked for stand together', () => {
    const text = `Work with us. ${'Filler sentence here. '.repeat(60)}Students may work 20 hours in term. ${'Other matters follow. '.repeat(60)}`;
    const built = index([knowledgePage({ id: 'visa', title: 'Visa', text })]);

    expect(built.search('work hours in term', 'all')[0]!.excerpt).toContain('Students may work 20 hours in term.');
  });

  it('reads the text of the pages it returns only, not of every page that matches', () => {
    const read: string[] = [];
    const pages = Array.from({ length: 6 }, (_, index) => {
      const page = knowledgePage({ id: `p${index}`, title: `Gala ${index}`, text: 'gala '.repeat(index + 1) });
      return Object.defineProperty(page, 'text', { get: () => (read.push(page.id), 'gala '.repeat(index + 1)) });
    });
    const built = index(pages);
    read.length = 0;
    const hits = built.search('gala', 'all', 2).map((hit) => hit.id);
    expect(hits).toHaveLength(2);
    expect([...new Set(read)].sort()).toEqual([...hits].sort());
  });

  it('does not let a one-word title match beat a page matching several query terms', () => {
    const built = index([
      knowledgePage({ id: 'team', title: 'Team', text: 'Team overview and contacts.' }),
      knowledgePage({
        id: 'leadership',
        title: 'Leadership',
        text: 'Amina leads the team in Germany. She decides who joins and what the team does in Germany.',
      }),
    ]);

    expect(built.search('who leads the team in Germany', 'all').map((hit) => hit.id)[0]).toBe('leadership');
  });

  it('matches every workspace name without showing it in the title or excerpt', () => {
    const built = multiWorkspaceIndex([
      knowledgePage({ id: 'de', workspace: 'DE', title: 'Structure', text: 'Team chart.' }),
      knowledgePage({ id: 'uk', workspace: 'UK', title: 'Structure', text: 'Team chart.' }),
    ]);

    for (const query of ['de', 'germany', 'deutschland']) {
      expect(built.search(query, 'all')[0]).toMatchObject({ id: 'de', title: 'Structure', excerpt: 'Team chart.' });
    }
    for (const query of ['uk', 'britain', 'england']) {
      expect(built.search(query, 'all')[0]).toMatchObject({ id: 'uk', title: 'Structure', excerpt: 'Team chart.' });
    }
  });

  it('returns whole pages by id and nothing for an unknown id', () => {
    const page = knowledgePage({ id: 'known', text: 'Body' });
    const built = index([page]);

    expect(built.page('known', 'all')).toEqual(page);
    expect(built.page('missing', 'all')).toBeNull();
  });

  it('shows a member only the pages the latest listing links with exactly the stored link', () => {
    const built = index([
      knowledgePage({ id: 'same', title: 'Budget', text: 'budget', publicUrl: 'https://uzsu.notion.site/same' }),
      knowledgePage({ id: 'moved', title: 'Budget plan', text: 'budget', publicUrl: 'https://uzsu.notion.site/moved-old' }),
      knowledgePage({ id: 'unpublished', title: 'Budget memo', text: 'budget', publicUrl: 'https://uzsu.notion.site/unpublished' }),
      knowledgePage({ id: 'omitted', title: 'Budget news', text: 'budget', publicUrl: 'https://uzsu.notion.site/omitted' }),
      knowledgePage({ id: 'unstored', title: 'Budget draft', text: 'budget' }),
    ]);

    built.applyListing('DE', [
      { id: 'same', publicUrl: 'https://uzsu.notion.site/same' },
      { id: 'moved', publicUrl: 'https://uzsu.notion.site/moved-new' },
      { id: 'unpublished', publicUrl: null },
      { id: 'unstored', publicUrl: 'https://uzsu.notion.site/unstored' },
    ]);

    expect(built.search('budget', 'public').map((hit) => [hit.id, hit.url])).toEqual([['same', 'https://uzsu.notion.site/same']]);
    for (const id of ['moved', 'unpublished', 'omitted', 'unstored']) expect(built.page(id, 'public')).toBeNull();
    expect(built.search('budget', 'all')).toHaveLength(5);
  });

  it('replaces the whole listing with each new one, and keeps it through a reload of the rows', () => {
    const page = knowledgePage({ id: 'p1', title: 'Budget', text: 'budget', publicUrl: 'https://uzsu.notion.site/p1' });
    const built = index([page]);
    built.applyListing('DE', [{ id: 'p1', publicUrl: 'https://uzsu.notion.site/p1' }]);
    expect(built.page('p1', 'public')).toEqual(page);

    built.applyListing('DE', []);
    expect(built.page('p1', 'public')).toBeNull();

    built.load([page]);
    expect(built.page('p1', 'public')).toBeNull();

    built.applyListing('DE', [{ id: 'p1', publicUrl: 'https://uzsu.notion.site/p1' }]);
    expect(built.page('p1', 'public')).toEqual(page);
  });

  it('takes a first listing only while none was applied, and forgets a page for members through a reload', () => {
    const p1 = knowledgePage({ id: 'p1', title: 'Budget', text: 'budget', publicUrl: 'https://uzsu.notion.site/p1' });
    const p2 = knowledgePage({ id: 'p2', title: 'Budget plan', text: 'budget', publicUrl: 'https://uzsu.notion.site/p2' });
    const built = index([p1, p2]);
    const both = [
      { id: 'p1', publicUrl: 'https://uzsu.notion.site/p1' },
      { id: 'p2', publicUrl: 'https://uzsu.notion.site/p2' },
    ];

    expect(built.applyFirstListing('DE', [both[0]!])).toBe(true);
    expect(built.applyFirstListing('DE', both)).toBe(false);
    expect(built.search('budget', 'public').map((hit) => hit.id)).toEqual(['p1']);

    built.applyListing('DE', both);
    built.forget('DE', ['p1']);
    built.load([p1, p2]);
    expect(built.page('p1', 'public')).toBeNull();
    expect(built.page('p1', 'all')).toEqual(p1);
    expect(built.page('p2', 'public')).toEqual(p2);
  });

  it('reports whether a listing was applied, an empty one included, and a load does not count as one', () => {
    const built = index([knowledgePage({ id: 'p1', publicUrl: 'https://uzsu.notion.site/p1' })]);
    expect(built.hasListing('DE')).toBe(false);

    built.load([]);
    expect(built.hasListing('DE')).toBe(false);

    built.applyListing('DE', []);
    expect(built.hasListing('DE')).toBe(true);
  });
});

describe('the excerpt of a long page', () => {
  const filler = 'Two people stand at the door and one person only takes pictures.\n'.repeat(10);
  const HANDBOOK = `How we run an event.\n\nFour weeks before\nPublish the event and open sign-up. Order food before the event, for most of the sign-ups.\n\n${filler}\nThree days before\nOrder water.`;
  const handbook = (text = HANDBOOK, syncedAt = new Date('2026-11-08T12:00:00Z')) =>
    index([
      knowledgePage({ id: 'handbook', title: 'Events handbook', text, syncedAt }),
      knowledgePage({ id: 'gala', title: 'Gala', text: 'The event opens with food. Order it before noon.' }),
      knowledgePage({ id: 'trip', title: 'Trip', text: 'Book the bus before the event and order tickets.' }),
    ]);
  const excerpt = (built: KnowledgeIndex, query: string): string => built.search(query, 'all').find((hit) => hit.id === 'handbook')!.excerpt;

  it('stands where the rare word of the question is, not where only its common words are', () => {
    expect(excerpt(handbook(), 'when should we order water before an event?')).toContain('Order water.');
  });

  // The question's words stand together near the top; the added line holds one of them, far below.
  const QUESTION = 'order food for the sign-up cups';
  const WITH_CUPS = `${HANDBOOK}\nBring paper cups.`;
  const noted = (built: KnowledgeIndex, at = '2026-11-08T12:00:00Z'): KnowledgeIndex => {
    built.noteAdded('handbook', 'Bring paper cups.', new Date(at));
    return built;
  };

  it('holds a line Rais added lately that matches the question, wherever it stands', () => {
    expect(excerpt(handbook(WITH_CUPS), QUESTION)).not.toContain('Bring paper cups.');
    const found = excerpt(noted(handbook(WITH_CUPS)), QUESTION);
    expect(found).toContain('Order food before the event');
    expect(found).toContain('…\nBring paper cups.');
    expect(found.length).toBeLessThanOrEqual(MAX_EXCERPT_CHARS);
  });

  it('holds an added list line as the page shows it, without its marker', () => {
    const built = handbook(WITH_CUPS);
    built.noteAdded('handbook', '- Bring paper cups.', new Date('2026-11-08T12:00:00Z'));
    expect(excerpt(built, QUESTION)).toContain('…\nBring paper cups.');
  });

  it.each([
    ['six days old', '2026-11-14T12:00:00Z', true],
    ['seven days old', '2026-11-15T12:00:00Z', false],
  ])('holds an added line for seven days: %s', (_case, syncedAt, held) => {
    expect(excerpt(noted(handbook(WITH_CUPS, new Date(syncedAt))), QUESTION).includes('Bring paper cups.')).toBe(held);
  });

  it('does not bring back an added line the page no longer holds, nor one the question does not match', () => {
    expect(excerpt(noted(handbook()), QUESTION)).not.toContain('Bring paper cups.');
    expect(excerpt(noted(handbook(WITH_CUPS)), 'order food for the sign-ups')).not.toContain('Bring paper cups.');
  });
});
