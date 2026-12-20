import { describe, expect, it } from 'vitest';
import { isPageId, needsPage, newPageId, pageLink, PAGE_MIN_CHARS, PAGE_MIN_LIST_ITEMS } from '../../src/pages/answerPages';

const items = (count: number): string => Array.from({ length: count }, (_, index) => `- Item ${index + 1}`).join('\n');

describe('needsPage', () => {
  it('is false when there are no details, however long the summary', () => {
    expect(needsPage('x'.repeat(5000), null)).toBe(false);
    expect(needsPage('x'.repeat(2000), '   ')).toBe(false);
  });

  it('is true when summary and details together are longer than 1500 characters, and false at exactly 1500', () => {
    expect(needsPage('s'.repeat(100), 'd'.repeat(PAGE_MIN_CHARS - 100))).toBe(false);
    expect(needsPage('s'.repeat(100), 'd'.repeat(PAGE_MIN_CHARS - 99))).toBe(true);
  });

  it('is true when the details hold a markdown table, with or without outer pipes', () => {
    expect(needsPage('Summary.', 'Intro line.\n\n| Name | Role |\n| --- | --- |\n| Odil | Lead |')).toBe(true);
    expect(needsPage('Summary.', 'Name | Role\n:--- | ---:\nOdil | Lead')).toBe(true);
  });

  it('is false for short details with a pipe that is not a table', () => {
    expect(needsPage('Summary.', 'Use a | b | c as the choice.\nThen ---- go on.')).toBe(false);
  });

  it('is true for more than 12 list items, bullets or numbers, and false for 12', () => {
    expect(needsPage('Summary.', items(PAGE_MIN_LIST_ITEMS))).toBe(false);
    expect(needsPage('Summary.', items(PAGE_MIN_LIST_ITEMS + 1))).toBe(true);
    const numbered = Array.from({ length: 13 }, (_, index) => `${index + 1}. Step`).join('\n');
    expect(needsPage('Summary.', numbered)).toBe(true);
  });
});

describe('page ids', () => {
  it('makes 22 base64url characters that differ every time', () => {
    const ids = new Set(Array.from({ length: 50 }, newPageId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('accepts exactly 22 base64url characters', () => {
    expect(isPageId('abcdefghij0123456789_-')).toBe(true);
    expect(isPageId('abcdefghij0123456789_')).toBe(false);
    expect(isPageId('abcdefghij0123456789_-x')).toBe(false);
    expect(isPageId('abcdefghij0123456789_+')).toBe(false);
    expect(isPageId('abcdefghij012345678 _-')).toBe(false);
  });
});

describe('pageLink', () => {
  const ID = 'abcdefghij0123456789_-';
  const base = { origin: 'rais.example.org', shortName: 'rais_app', botUsername: 'raisbobo_bot', id: ID };

  it('opens the web page inside the chat in a private chat, as a Mini App button', () => {
    expect(pageLink({ ...base, isPrivate: true })).toEqual({ kind: 'web_app', url: `https://rais.example.org/a/${ID}` });
  });

  it('opens the Mini App through the bot link in a group, as a url button', () => {
    expect(pageLink({ ...base, isPrivate: false })).toEqual({ kind: 'url', url: `https://t.me/raisbobo_bot/rais_app?startapp=${ID}` });
  });

  it('is null without an origin, in both chats', () => {
    expect(pageLink({ ...base, origin: undefined, isPrivate: true })).toBeNull();
    expect(pageLink({ ...base, origin: undefined, isPrivate: false })).toBeNull();
  });

  it('is null in a group without the short name or the bot name, while a private chat still works', () => {
    expect(pageLink({ ...base, shortName: undefined, isPrivate: false })).toBeNull();
    expect(pageLink({ ...base, botUsername: undefined, isPrivate: false })).toBeNull();
    expect(pageLink({ ...base, shortName: undefined, botUsername: undefined, isPrivate: true })).not.toBeNull();
  });
});
