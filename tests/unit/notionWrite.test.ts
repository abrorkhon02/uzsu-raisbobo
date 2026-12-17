import { describe, expect, it } from 'vitest';
import { containsEmail, displayValue, propertyBody, richText, textToBlocks } from '../../src/notion/write';

const rt = (content: string) => [{ type: 'text', text: { content } }];

describe('textToBlocks', () => {
  it('turns every line kind into its block', () => {
    const text = ['# One', '## Two', '### Three', '- dash item', '* star item', '1. first', '12. twelfth', '[ ] open task', '[x] done task', '[X] done upper', 'plain line'].join('\n');

    expect(textToBlocks(text)).toEqual([
      { object: 'block', type: 'heading_1', heading_1: { rich_text: rt('One') } },
      { object: 'block', type: 'heading_2', heading_2: { rich_text: rt('Two') } },
      { object: 'block', type: 'heading_3', heading_3: { rich_text: rt('Three') } },
      { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('dash item') } },
      { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('star item') } },
      { object: 'block', type: 'numbered_list_item', numbered_list_item: { rich_text: rt('first') } },
      { object: 'block', type: 'numbered_list_item', numbered_list_item: { rich_text: rt('twelfth') } },
      { object: 'block', type: 'to_do', to_do: { rich_text: rt('open task'), checked: false } },
      { object: 'block', type: 'to_do', to_do: { rich_text: rt('done task'), checked: true } },
      { object: 'block', type: 'to_do', to_do: { rich_text: rt('done upper'), checked: true } },
      { object: 'block', type: 'paragraph', paragraph: { rich_text: rt('plain line') } },
    ]);
  });

  it('joins consecutive plain lines into one paragraph with the line break kept', () => {
    expect(textToBlocks('first line\nsecond line')).toEqual([{ object: 'block', type: 'paragraph', paragraph: { rich_text: rt('first line\nsecond line') } }]);
  });

  it('splits paragraphs at a blank line and ends one at a marker line', () => {
    expect(textToBlocks('alpha\n\n\nbeta\n- item\ngamma')).toEqual([
      { object: 'block', type: 'paragraph', paragraph: { rich_text: rt('alpha') } },
      { object: 'block', type: 'paragraph', paragraph: { rich_text: rt('beta') } },
      { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('item') } },
      { object: 'block', type: 'paragraph', paragraph: { rich_text: rt('gamma') } },
    ]);
  });

  it('ignores indentation and treats a marker without its space or a fourth hash as plain text', () => {
    expect(textToBlocks('   - indented\n#nospace\n#### four\n-nodash')).toEqual([
      { object: 'block', type: 'bulleted_list_item', bulleted_list_item: { rich_text: rt('indented') } },
      { object: 'block', type: 'paragraph', paragraph: { rich_text: rt('#nospace\n#### four\n-nodash') } },
    ]);
  });

  it('returns no blocks for blank text', () => {
    expect(textToBlocks('')).toEqual([]);
    expect(textToBlocks('\n  \n')).toEqual([]);
  });

  it('makes 250 short paragraphs into 250 blocks', () => {
    const text = Array.from({ length: 250 }, (_, i) => `p${i}`).join('\n\n');

    const blocks = textToBlocks(text);

    expect(blocks).toHaveLength(250);
    expect(blocks[0]).toEqual({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt('p0') } });
    expect(blocks[249]).toEqual({ object: 'block', type: 'paragraph', paragraph: { rich_text: rt('p249') } });
  });

  it('splits a long line into rich_text items of at most 2000 characters', () => {
    const blocks = textToBlocks('a'.repeat(4500));

    expect(blocks).toEqual([{ object: 'block', type: 'paragraph', paragraph: { rich_text: [...rt('a'.repeat(2000)), ...rt('a'.repeat(2000)), ...rt('a'.repeat(500))] } }]);
  });
});

describe('richText', () => {
  it('keeps text of exactly 2000 characters in one item and returns none for empty text', () => {
    expect(richText('b'.repeat(2000))).toEqual(rt('b'.repeat(2000)));
    expect(richText('')).toEqual([]);
  });

  it('does not cut a surrogate pair at the 2000 character boundary', () => {
    const text = `${'a'.repeat(1999)}😀tail`;

    const items = richText(text);

    expect(items).toEqual([...rt('a'.repeat(1999)), ...rt('😀tail')]);
    for (const item of items) {
      const content = (item.text as { content: string }).content;
      expect(content.length).toBeLessThanOrEqual(2000);
      expect(() => encodeURIComponent(content)).not.toThrow();
    }
  });

  it('cuts exactly at 2000 when the pair ends there', () => {
    const text = `${'a'.repeat(1998)}😀z`;

    expect(richText(text)).toEqual([...rt(`${'a'.repeat(1998)}😀`), ...rt('z')]);
  });
});

describe('containsEmail', () => {
  it('finds an address anywhere in the text', () => {
    expect(containsEmail('write to malika@example.com today')).toBe(true);
    expect(containsEmail('a.b+c@sub.example.co.uk')).toBe(true);
  });

  it('does not flag text without an address', () => {
    expect(containsEmail('meet @malika at 5')).toBe(false);
    expect(containsEmail('user@localhost')).toBe(false);
    expect(containsEmail('plain text')).toBe(false);
  });
});

describe('displayValue', () => {
  it('shows a checkbox as checked or unchecked and everything else as its text', () => {
    expect(displayValue('checkbox', true)).toBe('checked');
    expect(displayValue('checkbox', false)).toBe('unchecked');
    expect(displayValue('number', 12.5)).toBe('12.5');
    expect(displayValue('select', 'Doing')).toBe('Doing');
    expect(displayValue('status', 'Done')).toBe('Done');
    expect(displayValue('date', '2026-12-31')).toBe('2026-12-31');
    expect(displayValue('title', 'Poster')).toBe('Poster');
    expect(displayValue('rich_text', 'Note')).toBe('Note');
  });
});

describe('propertyBody', () => {
  it('builds the request body of each of the seven types, keyed by the property name', () => {
    expect(propertyBody('Name', 'title', 'Poster')).toEqual({ Name: { title: rt('Poster') } });
    expect(propertyBody('Notes', 'rich_text', 'Some note')).toEqual({ Notes: { rich_text: rt('Some note') } });
    expect(propertyBody('Area', 'select', 'Events')).toEqual({ Area: { select: { name: 'Events' } } });
    expect(propertyBody('Status', 'status', 'Done')).toEqual({ Status: { status: { name: 'Done' } } });
    expect(propertyBody('Due', 'date', '2026-12-31')).toEqual({ Due: { date: { start: '2026-12-31' } } });
    expect(propertyBody('Approved', 'checkbox', true)).toEqual({ Approved: { checkbox: true } });
    expect(propertyBody('Approved', 'checkbox', false)).toEqual({ Approved: { checkbox: false } });
    expect(propertyBody('Budget', 'number', 250)).toEqual({ Budget: { number: 250 } });
  });

  it('splits a long text property into items of at most 2000 characters', () => {
    expect(propertyBody('Notes', 'rich_text', 'c'.repeat(2001))).toEqual({ Notes: { rich_text: [...rt('c'.repeat(2000)), ...rt('c')] } });
  });
});
