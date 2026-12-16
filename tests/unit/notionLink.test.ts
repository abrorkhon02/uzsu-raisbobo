import { describe, expect, it } from 'vitest';
import { notionPageIdFromLink } from '../../src/notion/link';

const HEX = '0123abcd0123abcd0123abcd0123abcd';
const DASHED = '0123abcd-0123-abcd-0123-abcd0123abcd';

describe('notionPageIdFromLink', () => {
  it('reads an undashed id after a title slug', () => {
    expect(notionPageIdFromLink(`https://www.notion.so/uzsu/Hall-booking-${HEX}`)).toBe(DASHED);
  });

  it('reads a bare undashed id and a dashed id', () => {
    expect(notionPageIdFromLink(`https://notion.so/${HEX}`)).toBe(DASHED);
    expect(notionPageIdFromLink(`https://www.notion.so/${DASHED}`)).toBe(DASHED);
  });

  it('reads app.notion.com and notion.site links', () => {
    expect(notionPageIdFromLink(`https://app.notion.com/p/Title-${HEX}`)).toBe(DASHED);
    expect(notionPageIdFromLink(`https://uzsu.notion.site/Guide-${HEX}`)).toBe(DASHED);
  });

  it('ignores the query string and the fragment, and lowercases the id', () => {
    expect(notionPageIdFromLink(`https://www.notion.so/Page-${HEX.toUpperCase()}?pvs=4#section`)).toBe(DASHED);
    expect(notionPageIdFromLink(`  https://www.notion.so/${HEX}?source=copy_link  `)).toBe(DASHED);
  });

  it.each([
    'page-hall',
    '',
    'not a link',
    `https://example.com/${HEX}`,
    `https://notion.so.evil.example/${HEX}`,
    `https://evilnotion.site/${HEX}`,
    `ftp://www.notion.so/${HEX}`,
    'https://www.notion.so/',
    'https://www.notion.so/Title-without-an-id',
    `https://www.notion.so/${HEX.slice(1)}`,
    `javascript:alert('${HEX}')`,
  ])('rejects %j', (input) => {
    expect(notionPageIdFromLink(input)).toBeNull();
  });
});
