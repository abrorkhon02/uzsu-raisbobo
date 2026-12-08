import { describe, expect, it } from 'vitest';
import { blocksToText, MAX_PAGE_TEXT_CHARS } from '../../src/notion/blocks';
import type { NotionBlockNode } from '../../src/notion/types';

let counter = 0;

function richText(value: string): { plain_text: string }[] {
  return [{ plain_text: value }];
}

/** A node whose payload sits under its type key, as the Notion API returns it. */
function node(type: string, payload: Record<string, unknown> = {}, children: NotionBlockNode[] = []): NotionBlockNode {
  counter += 1;
  return { block: { id: `${type}-${counter}`, type, ...payload }, children };
}

describe('blocksToText', () => {
  it('renders the supported block types as one exact string', () => {
    const tree: NotionBlockNode[] = [
      node('heading_1', { heading_1: { rich_text: richText('Overview') } }),
      node('paragraph', { paragraph: { rich_text: richText('Intro text') } }),
      node('heading_2', { heading_2: { rich_text: richText('Details') } }),
      node('bulleted_list_item', { bulleted_list_item: { rich_text: richText('First point') } }),
      node('numbered_list_item', { numbered_list_item: { rich_text: richText('Second point') } }),
      node('to_do', { to_do: { rich_text: richText('Call Umid'), checked: false } }),
      node('to_do', { to_do: { rich_text: richText('Book the hall'), checked: true } }),
      node('toggle', { toggle: { rich_text: richText('More') } }, [
        node('paragraph', { paragraph: { rich_text: richText('Inside the toggle') } }),
      ]),
      node('quote', { quote: { rich_text: richText('Ask first') } }),
      node('callout', { callout: { rich_text: richText('Heads up') } }),
      node('code', { code: { rich_text: richText('npm ci') } }),
      node('child_page', { child_page: { title: 'Contact list' } }),
      node('table', { table: {} }, [
        node('table_row', { table_row: { cells: [richText('Name'), richText('Role')] } }),
        node('table_row', { table_row: { cells: [richText('Umid'), richText('IT')] } }),
      ]),
      node('divider', { divider: {} }),
      node('column_list', { column_list: {} }, [
        node('column', { column: {} }, [node('paragraph', { paragraph: { rich_text: richText('In a column') } })]),
      ]),
    ];

    expect(blocksToText(tree)).toBe(
      [
        'Overview',
        'Intro text',
        '',
        'Details',
        'First point',
        'Second point',
        '[ ] Call Umid',
        '[x] Book the hall',
        'More',
        'Inside the toggle',
        'Ask first',
        'Heads up',
        'npm ci',
        'Page: Contact list',
        'Name | Role',
        'Umid | IT',
        'In a column',
      ].join('\n'),
    );
  });

  it('puts a blank line before a heading that follows text, and none at the start', () => {
    const tree = [
      node('heading_1', { heading_1: { rich_text: richText('First') } }),
      node('paragraph', { paragraph: { rich_text: richText('Body') } }),
      node('heading_3', { heading_3: { rich_text: richText('Third') } }),
    ];

    expect(blocksToText(tree)).toBe('First\nBody\n\nThird');
  });

  it('cuts the text at 40,000 characters', () => {
    const tree = [node('paragraph', { paragraph: { rich_text: richText('x'.repeat(50_000)) } })];

    expect(blocksToText(tree)).toHaveLength(MAX_PAGE_TEXT_CHARS);
  });
});
