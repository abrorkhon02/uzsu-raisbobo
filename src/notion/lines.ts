import { blockLine, isHeading, richTextText } from './blocks';
import { containsEmail, redactEmails, richText } from './write';
import type { NotionBlock, NotionBlockNode } from './types';

// Finds the line of a page that a removal or a change means, among the blocks Notion returns now, and builds what a
// change writes back. Nothing here reaches the network.

/** Most blocks one search of a page reads; a page with more is not edited, since a second equal line could go unseen. */
export const MAX_EDIT_BLOCKS = 2000;

/** The blocks of text Rais removes or changes. Never a page, a database, a table, a file or anything else. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'quote', 'callout', 'toggle']);

/** The list marks a line is asked for with, which the block itself does not hold. */
const LIST_MARK = /^(?:(?:#{1,3}|[-*]|\d+\.|\[[ xX]?\])\s+)+/;

/** One block of text as a card holds it. */
export interface TextLine {
  id: string;
  type: string;
  text: string;
}

interface Placed extends TextLine {
  /** The words of the nearest heading before it; null above the first one. */
  heading: string | null;
  /** It has blocks below it. */
  below: boolean;
  rich: readonly unknown[];
}

/** Why nothing is proposed, with the kind the log carries and the words the model gets. */
export interface LineRefusal {
  reason: string;
  message: string;
}

export interface LineChange {
  block: TextLine;
  /** The words of the block that are replaced, as they stand in it, and what takes their place. */
  old: string;
  new: string;
  /** The whole line afterwards. */
  after: string;
}

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/** Spaces and line ends as one space, without the invisible characters an asked line loses on its way in. */
const even = (text: string): string => text.replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();

const richOf = (block: NotionBlock): readonly unknown[] => {
  const value = record(block[block.type]).rich_text;
  return Array.isArray(value) ? value : [];
};

/** The blocks of text in reading order, and the lines of everything else. Words inside a synced block show wherever it is copied to, so they count as something else. */
function scan(nodes: readonly NotionBlockNode[]): { lines: Placed[]; others: string[] } {
  const lines: Placed[] = [];
  const others: string[] = [];
  let heading: string | null = null;
  const visit = (list: readonly NotionBlockNode[], synced: boolean): void => {
    for (const { block, children } of list) {
      if (block.in_trash === true || block.archived === true) continue;
      if (TEXT_TYPES.has(block.type) && !synced) {
        const rich = richOf(block);
        lines.push({ id: block.id, type: block.type, text: richTextText(rich), heading, below: block.has_children === true, rich });
      } else {
        const line = blockLine(block);
        if (line !== null) others.push(line);
      }
      if (isHeading(block)) heading = richTextText(richOf(block));
      visit(children, synced || block.type === 'synced_block');
    }
  };
  visit(nodes, false);
  return { lines, others };
}

/** A line as a refusal repeats it: short, and without addresses. */
const quoted = (text: string): string => {
  const line = even(text);
  const safe = containsEmail(line) ? redactEmails(line) : line;
  return `"${safe.length > 80 ? `${safe.slice(0, 80)}…` : safe}"`;
};

const places = (lines: readonly Placed[]): string => lines.map((line) => (line.heading === null ? 'above the first heading' : `under ${quoted(line.heading)}`)).join(', ');

const absent = (asked: string, others: readonly string[]): LineRefusal =>
  others.some((line) => even(line).includes(even(asked)))
    ? { reason: 'not_text', message: `${quoted(asked)} stands on the page in a table, a code block, a synced block or a page entry, which Rais does not change. The person does that in Notion. Nothing was proposed.` }
    : { reason: 'not_found', message: `No line on the page reads ${quoted(asked)}. Read the page with get_knowledge_page and pass the words as they stand, or ask which line is meant. Nothing was proposed.` };

/** The one block each asked line stands for, or why there is none. */
export function findRemovals(nodes: readonly NotionBlockNode[], asked: readonly string[]): { blocks: TextLine[] } | LineRefusal {
  const { lines, others } = scan(nodes);
  const found = new Map<string, TextLine>();
  for (const line of asked) {
    const bare = line.replace(LIST_MARK, '');
    const wanted = new Set([even(line), even(bare)]);
    const matches = lines.filter((candidate) => wanted.has(even(candidate.text)));
    const [match] = matches;
    if (match === undefined) {
      if (lines.some((candidate) => even(candidate.text).includes(even(bare)))) {
        return {
          reason: 'part_of_block',
          message: `${quoted(line)} is only part of a block on the page, so it is not removed. Change that block with notion_change_text instead: old is those words with the words around them, new is the words around them alone. Nothing was proposed.`,
        };
      }
      return absent(bare, others);
    }
    if (matches.length > 1) {
      return {
        reason: 'several',
        message: `${quoted(line)} stands ${matches.length} times on the page: ${places(matches)}. Ask which one is meant. Lines that read the same cannot be told apart here, so then the person removes it in Notion. Nothing was proposed.`,
      };
    }
    if (match.below) return { reason: 'has_blocks_below', message: `${quoted(line)} has blocks below it, which would be removed with it, so it stays. The person removes it in Notion. Nothing was proposed.` };
    found.set(match.id, { id: match.id, type: match.type, text: match.text });
  }
  return { blocks: [...found.values()] };
}

const escaped = (char: string): string => char.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&');

/** Where the words stand in the text, spaces and line ends evened out, overlapping places included. */
function occurrences(text: string, words: string): { at: number; match: string }[] {
  const pattern = even(words)
    .split(' ')
    .map((word) => [...word].map(escaped).join('\\p{Cf}*'))
    .join('[\\s\\p{Cf}]+');
  return pattern === '' ? [] : [...text.matchAll(new RegExp(`(?=(${pattern}))`, 'gu'))].map((found) => ({ at: found.index, match: found[1]! }));
}

/** A rich-text item as a write takes it, saying what it said; null for one the API cannot write. */
function writable(value: unknown): Record<string, unknown> | null {
  const item = record(value);
  const annotations = item.annotations === undefined ? {} : { annotations: item.annotations };
  if (item.type === 'text' || item.type === 'equation') return { type: item.type, [item.type]: item[item.type], ...annotations };
  if (item.type !== 'mention') return null;
  const mention = record(item.mention);
  const type = mention.type;
  // A person or a page is named by id alone: what Notion says beyond that, an address included, is not sent back.
  if (type === 'user' || type === 'page' || type === 'database' || type === 'custom_emoji') return { type: 'mention', mention: { type, [type]: { id: record(mention[type]).id } }, ...annotations };
  return type === 'date' ? { type: 'mention', mention: { type, date: mention.date }, ...annotations } : null;
}

/**
 * The block's rich text with `length` characters from `at` replaced. Only one item of plain words changes, keeping its
 * format and its link; every other item goes back as it was.
 */
function replaced(rich: readonly unknown[], at: number, length: number, words: string): { items: Record<string, unknown>[] } | 'formatting' | 'unwritable' {
  const items: Record<string, unknown>[] = [];
  let start = 0;
  let done = false;
  for (const value of rich) {
    const item = writable(value);
    const plain = richTextText([value]);
    const end = start + plain.length;
    if (!done && at >= start && at + length <= end) {
      if (item?.type !== 'text') return 'formatting';
      const text = record(item.text);
      const content = `${plain.slice(0, at - start)}${words}${plain.slice(at - start + length)}`;
      items.push(...richText(content).map((piece) => ({ ...item, text: { ...text, content: record(piece.text).content } })));
      done = true;
    } else {
      if (item === null) return 'unwritable';
      items.push(item);
    }
    start = end;
  }
  return done ? { items } : 'formatting';
}

/** The one place the old words stand, or why the change is not proposed. */
export function findChange(nodes: readonly NotionBlockNode[], old: string, next: string): LineChange | LineRefusal {
  const { lines, others } = scan(nodes);
  const bare = old.replace(LIST_MARK, '');
  // A list mark is taken off only when the words with it stand nowhere.
  for (const [words, replacement] of [[old, next], [bare, bare === old ? next : next.replace(LIST_MARK, '')]] as const) {
    const matches = lines.map((line) => ({ line, at: occurrences(line.text, words) })).filter((entry) => entry.at.length > 0);
    const [match] = matches;
    if (match === undefined) continue;
    if (matches.length > 1) {
      return {
        reason: 'several',
        message: `${quoted(old)} stands in ${matches.length} blocks of the page: ${places(matches.map((entry) => entry.line))}. Ask which one is meant, then pass more of that line in old and new. Nothing was proposed.`,
      };
    }
    const [place] = match.at;
    if (match.at.length > 1 || place === undefined) return { reason: 'twice_in_line', message: `${quoted(old)} stands ${match.at.length} times in that line. Pass more of the words around the one meant, in old and new. Nothing was proposed.` };
    const { line } = match;
    const after = `${line.text.slice(0, place.at)}${replacement}${line.text.slice(place.at + place.match.length)}`;
    if (after === line.text) return { reason: 'unchanged', message: 'Nothing would change: the line already reads that way.' };
    const result = replaced(line.rich, place.at, place.match.length, replacement);
    if (result === 'formatting') {
      return { reason: 'formatting', message: `${quoted(old)} crosses a change of formatting, a link or a mention, which a change would lose. Pass only words that are formatted alike, or the person changes it in Notion. Nothing was proposed.` };
    }
    if (result === 'unwritable') return { reason: 'unwritable', message: 'That line holds something Notion does not let Rais write back, so a change would lose it. The person changes it in Notion. Nothing was proposed.' };
    return { block: { id: line.id, type: line.type, text: line.text }, old: place.match, new: replacement, after };
  }
  return absent(bare, others);
}

/** Whether every block of a card is still on the page as the card showed it; with `alone`, also with nothing below it. */
export function stillThere(nodes: readonly NotionBlockNode[], blocks: readonly TextLine[], alone: boolean): boolean {
  const now = new Map(scan(nodes).lines.map((line) => [line.id, line]));
  return blocks.every((block) => {
    const line = now.get(block.id);
    return line !== undefined && line.type === block.type && line.text === block.text && !(alone && line.below);
  });
}

/** What a confirmed change sends for its block, from the block as it is read now; null when the words can no longer be replaced. */
export function changedRichText(nodes: readonly NotionBlockNode[], change: Pick<LineChange, 'block' | 'old' | 'new'>): Record<string, unknown>[] | null {
  const line = scan(nodes).lines.find((candidate) => candidate.id === change.block.id);
  const [place, second] = line === undefined ? [] : occurrences(line.text, change.old);
  if (line === undefined || place === undefined || second !== undefined) return null;
  const result = replaced(line.rich, place.at, place.match.length, change.new);
  return typeof result === 'string' ? null : result.items;
}

/** The page without these blocks, as the stored copy holds it after a removal. */
export function withoutBlocks(nodes: readonly NotionBlockNode[], ids: ReadonlySet<string>): NotionBlockNode[] {
  return nodes.filter((node) => !ids.has(node.block.id)).map((node) => ({ block: node.block, children: withoutBlocks(node.children, ids) }));
}

/** The page with this block reading `text`, as the stored copy holds it after a change. */
export function withBlockText(nodes: readonly NotionBlockNode[], id: string, text: string): NotionBlockNode[] {
  return nodes.map(({ block, children }) => ({
    block: block.id === id ? { ...block, [block.type]: { ...record(block[block.type]), rich_text: [{ plain_text: text }] } } : block,
    children: withBlockText(children, id, text),
  }));
}
