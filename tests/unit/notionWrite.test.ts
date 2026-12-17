import { describe, expect, it } from 'vitest';
import { containsEmail, displayValue, propertyBody, redactEmails, richText, textToBlocks } from '../../src/notion/write';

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

  it.each([
    ['percent-encoded at', 'person%40example.org'],
    ['lowercase percent hex', 'person%40example%2eorg'],
    ['decimal entity at', 'person&#64;example.org'],
    ['hex entity at', 'person&#x40;example.org'],
    ['entity without semicolon', 'person&#64example.org'],
    ['named entity at', 'person&commat;example.org'],
    ['named entity dot', 'person@example&period;org'],
    ['entity dot as number', 'person@example&#46;org'],
    ['double encoded', 'person&amp;#64;example.org'],
    ['double percent', 'person%2540example.org'],
    ['fullwidth at', 'person\uFF20example.org'],
    ['fullwidth dot', 'person@example\uFF0Eorg'],
    ['ideographic full stop', 'person@example\u3002org'],
    ['small commercial at', 'person\uFE6Bexample.org'],
    ['zero-width space before the at', 'person\u200B@example.org'],
    ['zero-width joiner inside the domain', 'person@exam\u200Dple.org'],
    ['soft hyphen inside the local part', 'per\u00ADson@example.org'],
    ['entity-encoded zero-width space', 'person&#8203;@example.org'],
    ['bracket at and dot words', 'person (at) example (dot) org'],
    ['square bracket at', 'person [at] example.org'],
    ['plain at with a dotted domain', 'person at example.org'],
    ['at and dot words', 'person at example dot org'],
    ['uppercase obfuscation', 'PERSON [AT] EXAMPLE [DOT] ORG'],
    ['inside a sentence', 'Reach out via person%40example.org tomorrow.'],
  ])('finds an address hidden as %s', (_label, text) => {
    expect(containsEmail(text)).toBe(true);
  });

  it('survives a malformed percent sequence and still finds the address next to it', () => {
    expect(containsEmail('100% sure %E0%A4%A bad')).toBe(false);
    expect(containsEmail('%E0%A4%A person%40example.org')).toBe(true);
  });

  it.each([
    ['a malformed run after valid escapes', 'a%40b%2Eorg%ZZ'],
    ['a truncated multibyte escape after the dot', 'a%40b.org%E0%A4'],
    ['a bad byte inside the same run as the at', 'a%40%E0b.org'],
    ['a bad byte inside the same run as the dot', 'a@b%2E%E0org'],
  ])('finds an address next to a malformed percent run: %s', (_label, text) => {
    expect(containsEmail(text)).toBe(true);
  });

  it('counts text that is still changing after the last decode pass as an email', () => {
    expect(containsEmail(`Call%${'25'.repeat(8)}40now`)).toBe(true);
    expect(containsEmail(`Call%${'25'.repeat(2)}40now`)).toBe(false);
  });

  it.each([
    '@channel',
    'ping @channel about the venue',
    'meet at the venue',
    'We arrive at the hall. Then we eat.',
    'at 10.30 sharp',
    'Cost is 100%25 covered',
    'Tom &amp; Jerry at 5',
    'see (at) the door',
    'look [at] this',
    'user@localhost',
  ])('does not flag %j', (text) => {
    expect(containsEmail(text)).toBe(false);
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

describe('containsEmail with zero-padded numeric references', () => {
  it('decodes hex and decimal references with long leading zeros', () => {
    expect(containsEmail('a&#x0000000040;b.org')).toBe(true);
    expect(containsEmail('a&#000000000064;b&#0000000046;org')).toBe(true);
  });
});

describe('redactEmails', () => {
  it('repeats replacement until no chained address leaves an @domain behind', () => {
    const redacted = redactEmails('a@b.com@c.com');
    expect(redacted).not.toMatch(/@[^\s]*[.]/);
    expect(redacted).not.toContain('@');
    expect(containsEmail(redacted)).toBe(false);
  });

  it('removes a plain address and leaves other text', () => {
    expect(redactEmails('mail malika@example.com today')).toBe('mail [redacted email] today');
  });
});

