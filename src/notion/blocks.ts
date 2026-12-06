import type { NotionBlock, NotionBlockNode } from './types';

// Turns a block tree into the plain text a tool result carries. Only the
// block types below contribute text; everything else is skipped, but its
// children are still rendered, so content inside columns and toggles is not
// lost.

/** Longest text one page may add to a search index or a tool result. */
export const MAX_PAGE_TEXT_CHARS = 40_000;

const HEADINGS: ReadonlySet<string> = new Set(['heading_1', 'heading_2', 'heading_3']);
const TEXT_BLOCKS: ReadonlySet<string> = new Set([
  'paragraph',
  'bulleted_list_item',
  'numbered_list_item',
  'toggle',
  'quote',
  'callout',
  'code',
]);

/** The plain text of a Notion rich-text array, in order. */
export function richTextText(value: unknown): string {
  if (!Array.isArray(value)) return '';
  let text = '';
  for (const item of value) {
    if (item && typeof item === 'object') {
      const plain = (item as { plain_text?: unknown }).plain_text;
      if (typeof plain === 'string') text += plain;
    }
  }
  return text;
}

function payload(block: NotionBlock): Record<string, unknown> {
  const value = block[block.type];
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** The one line a block contributes, or null when its type is skipped. */
export function blockLine(block: NotionBlock): string | null {
  if (HEADINGS.has(block.type) || TEXT_BLOCKS.has(block.type)) {
    return richTextText(payload(block).rich_text);
  }
  if (block.type === 'to_do') {
    const value = payload(block);
    return `${value.checked === true ? '[x]' : '[ ]'} ${richTextText(value.rich_text)}`;
  }
  if (block.type === 'child_page') {
    const title = payload(block).title;
    return typeof title === 'string' ? `Page: ${title}` : null;
  }
  if (block.type === 'table_row') {
    const cells = payload(block).cells;
    if (!Array.isArray(cells)) return null;
    return cells.map((cell) => richTextText(cell)).join(' | ');
  }
  return null;
}

/** True for a heading block, which starts with a blank line. */
export function isHeading(block: NotionBlock): boolean {
  return HEADINGS.has(block.type);
}

/** Cuts text to at most `max` characters without separating a surrogate pair. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = max;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/**
 * The page text: each rendered block on its own line, headings preceded by
 * a blank line, the whole cut to `maxChars`.
 */
export function blocksToText(nodes: readonly NotionBlockNode[], maxChars = MAX_PAGE_TEXT_CHARS): string {
  const lines: string[] = [];
  const visit = (list: readonly NotionBlockNode[]): void => {
    for (const node of list) {
      const line = blockLine(node.block);
      if (line !== null) {
        const last = lines[lines.length - 1];
        if (isHeading(node.block) && lines.length > 0 && last !== '') lines.push('');
        lines.push(line);
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(nodes);
  return cutText(lines.join('\n'), maxChars);
}
