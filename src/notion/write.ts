import type { NotionBlockInput, WritablePropertyType } from './types';

// What a Notion write sends: plain text turned into blocks, and the request
// body of one property change. Nothing here reaches the network.

/** Notion refuses a rich-text item longer than this. */
export const MAX_RICH_TEXT_CHARS = 2000;
/** Notion takes at most this many blocks in one request. */
export const MAX_BLOCKS_PER_REQUEST = 100;

const EMAIL = /[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/;

/** Whether the text holds an email address. Notion pages are public by link, so emails stay out of every write. */
export function containsEmail(text: string): boolean {
  return EMAIL.test(text);
}

/** The text as Notion rich-text items of at most 2000 characters, never cutting a surrogate pair. */
export function richText(text: string): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  let rest = text;
  while (rest.length > 0) {
    let cut = Math.min(MAX_RICH_TEXT_CHARS, rest.length);
    if (cut < rest.length) {
      const next = rest.charCodeAt(cut);
      if (next >= 0xdc00 && next <= 0xdfff) cut -= 1;
    }
    items.push({ type: 'text', text: { content: rest.slice(0, cut) } });
    rest = rest.slice(cut);
  }
  return items;
}

function block(type: string, payload: Record<string, unknown>): NotionBlockInput {
  return { object: 'block', type, [type]: payload };
}

/**
 * Plain text as blocks. A line starting "# ", "## " or "### " is a heading,
 * "- " or "* " a bulleted item, "1. " a numbered item, "[ ] " or "[x] " a
 * to-do. A blank line ends a paragraph; consecutive other lines are one
 * paragraph with the line breaks kept. Indentation is ignored.
 */
export function textToBlocks(text: string): NotionBlockInput[] {
  const blocks: NotionBlockInput[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push(block('paragraph', { rich_text: richText(paragraph.join('\n')) }));
    paragraph = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      flush();
      continue;
    }
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    const bullet = /^[-*] (.+)$/.exec(line);
    const numbered = /^\d+\. (.+)$/.exec(line);
    const todo = /^\[([ xX])\] (.+)$/.exec(line);
    if (heading) {
      flush();
      const type = `heading_${heading[1]!.length}`;
      blocks.push(block(type, { rich_text: richText(heading[2]!) }));
    } else if (bullet) {
      flush();
      blocks.push(block('bulleted_list_item', { rich_text: richText(bullet[1]!) }));
    } else if (numbered) {
      flush();
      blocks.push(block('numbered_list_item', { rich_text: richText(numbered[1]!) }));
    } else if (todo) {
      flush();
      blocks.push(block('to_do', { rich_text: richText(todo[2]!), checked: todo[1] !== ' ' }));
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

/** A property value as the card and the before and after comparison show it. */
export function displayValue(type: WritablePropertyType, value: string | number | boolean): string {
  if (type === 'checkbox') return value === true ? 'checked' : 'unchecked';
  return String(value);
}

/** The request body of one property change, keyed by the property's name. */
export function propertyBody(name: string, type: WritablePropertyType, value: string | number | boolean): Record<string, unknown> {
  switch (type) {
    case 'title':
      return { [name]: { title: richText(String(value)) } };
    case 'rich_text':
      return { [name]: { rich_text: richText(String(value)) } };
    case 'select':
      return { [name]: { select: { name: String(value) } } };
    case 'status':
      return { [name]: { status: { name: String(value) } } };
    case 'date':
      return { [name]: { date: { start: String(value) } } };
    case 'checkbox':
      return { [name]: { checkbox: value === true } };
    case 'number':
      return { [name]: { number: Number(value) } };
  }
}
