import { describe, expect, it } from 'vitest';
import { KnowledgeIndex, MAX_EXCERPT_CHARS, tokenize } from '../../src/knowledge/index';
import { knowledgePage } from '../helpers/fakeNotion';

function index(pages: Parameters<KnowledgeIndex['load']>[0]): KnowledgeIndex {
  const built = new KnowledgeIndex();
  built.load(pages);
  return built;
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

  it('returns whole pages by id and nothing for an unknown id', () => {
    const page = knowledgePage({ id: 'known', text: 'Body' });
    const built = index([page]);

    expect(built.page('known', 'all')).toEqual(page);
    expect(built.page('missing', 'all')).toBeNull();
  });
});
