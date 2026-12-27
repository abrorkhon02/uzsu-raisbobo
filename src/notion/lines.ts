import { blockLine, isHeading, richTextText } from './blocks';
import { lineAddresses, richText } from './write';
import type { NotionBlock, NotionBlockNode } from './types';

// Finds the line of a page that a removal or a change means, among the blocks Notion returns now, and builds what a
// change writes back. Nothing here reaches the network.

/** Most blocks one search of a page reads; a page with more is not edited, since a second equal line could go unseen. */
export const MAX_EDIT_BLOCKS = 2000;

/** The blocks of text Rais removes or changes. Never a page, a database, a table, a file or anything else. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['paragraph', 'heading_1', 'heading_2', 'heading_3', 'bulleted_list_item', 'numbered_list_item', 'to_do', 'quote', 'callout', 'toggle']);

/** The mark a line of this type is asked for with, which the block itself does not hold. */
const MARKS: Readonly<Record<string, RegExp>> = {
  heading_1: /^#\s+/,
  heading_2: /^##\s+/,
  heading_3: /^###\s+/,
  bulleted_list_item: /^[-*]\s+/,
  numbered_list_item: /^\d+\.\s+/,
  to_do: /^(?:[-*]\s+)?\[[ xX]?\]\s+/,
};

/** One block of text as a card holds it. */
export interface TextLine {
  id: string;
  type: string;
  text: string;
  /** The id of the page or block that holds it. */
  parent: string | null;
  /** It has blocks below it. */
  below: boolean;
  /** How many equal lines stand in its place, when it was picked as the last of them. */
  equal?: number;
}

interface Placed {
  block: NotionBlock;
  line: TextLine;
  /** The nearest heading before it; null above the first one. */
  heading: { id: string; type: string; text: string } | null;
}

/** A line of something Rais does not change. */
interface Other {
  type: string;
  text: string;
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

/** Spaces and line ends as one space, without the invisible characters. */
const even = (text: string): string => text.replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();

/** The asked words as they are, and without the mark of this type of block when they start with it. */
const unmarked = (asked: string, type: string): string => asked.replace(MARKS[type] ?? '', '');
const readings = (asked: string, type: string): string[] => [asked, unmarked(asked, type)];

const richOf = (block: NotionBlock): readonly unknown[] => {
  const value = record(block[block.type]).rich_text;
  return Array.isArray(value) ? value : [];
};

function parentOf(block: NotionBlock): string | null {
  const parent = record(block.parent);
  const id = parent[String(parent.type)];
  return typeof id === 'string' ? id : null;
}

const lineOf = (block: NotionBlock): TextLine => ({ id: block.id, type: block.type, text: richTextText(richOf(block)), parent: parentOf(block), below: block.has_children === true });

const trashed = (block: NotionBlock): boolean => block.in_trash === true || block.archived === true;

/** The blocks of text in reading order, and the lines of everything else. Words inside a synced block show wherever it is copied to, so they count as something else. */
function scan(nodes: readonly NotionBlockNode[]): { lines: Placed[]; others: Other[] } {
  const lines: Placed[] = [];
  const others: Other[] = [];
  let heading: Placed['heading'] = null;
  const visit = (list: readonly NotionBlockNode[], synced: boolean): void => {
    for (const { block, children } of list) {
      if (trashed(block)) continue;
      if (TEXT_TYPES.has(block.type) && !synced) {
        lines.push({ block, line: lineOf(block), heading });
      } else {
        const text = blockLine(block);
        if (text !== null) others.push({ type: block.type, text });
      }
      if (isHeading(block)) heading = { id: block.id, type: block.type, text: richTextText(richOf(block)) };
      // A heading inside a toggle or a column says nothing about the lines after it.
      const around = heading;
      visit(children, synced || block.type === 'synced_block');
      heading = around;
    }
  };
  visit(nodes, false);
  return { lines, others };
}

/** A line as a refusal repeats it: short, and without addresses. */
const quoted = (text: string): string => {
  const line = even(lineAddresses(even(text)).shown);
  return `"${line.length > 80 ? `${line.slice(0, 80)}…` : line}"`;
};

const placeOf = ({ heading }: Placed): string => (heading === null ? 'above the first heading' : `under ${quoted(heading.text)}`);
const places = (lines: readonly Placed[]): string => [...new Set(lines.map(placeOf))].join(', ');

const WORD_END = /[\p{L}\p{N}\p{M}]$/u;
const WORD_START = /^[\p{L}\p{N}\p{M}]/u;

/** Whether a cut between these two falls inside a word or a number, a decimal point or a date dot included. */
const splits = (before: string, after: string): boolean => {
  const left = before.replace(/\p{Cf}+$/u, '');
  const right = after.replace(/^\p{Cf}+/u, '');
  return (WORD_END.test(left) && WORD_START.test(right)) || (/\p{N}[.,]$/u.test(left) && /^\p{N}/u.test(right)) || (/\p{N}$/u.test(left) && /^[.,]\p{N}/u.test(right));
};

const escaped = (char: string): string => char.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&');

/**
 * Where the words stand in the text, spaces and line ends evened out, overlapping places included. A place never starts
 * or ends inside a word or a number.
 */
function occurrences(text: string, words: string): { at: number; match: string }[] {
  const pattern = even(words)
    .split(' ')
    .map((word) => [...word].map(escaped).join('\\p{Cf}*'))
    .join('[\\s\\p{Cf}]+');
  if (pattern === '') return [];
  return [...text.matchAll(new RegExp(`(?=(${pattern}))`, 'gu'))]
    .map((found) => ({ at: found.index, match: found[1]! }))
    .filter(({ at, match }) => !splits(text.slice(0, at), text.slice(at)) && !splits(text.slice(0, at + match.length), text.slice(at + match.length)));
}

const holds = (text: string, asked: string, type: string): boolean => readings(asked, type).some((reading) => occurrences(text, reading).length > 0);

const absent = (asked: string, others: readonly Other[]): LineRefusal =>
  others.some((other) => holds(other.text, asked, other.type))
    ? { reason: 'not_text', message: `${quoted(asked)} stands on the page in a table, a code block, a synced block or a page entry, which Rais does not change. The person does that in Notion. Nothing was proposed.` }
    : { reason: 'not_found', message: `No line on the page reads ${quoted(asked)}. Read the page with get_knowledge_page and pass the words as they stand, or ask which line is meant. Nothing was proposed.` };

/**
 * The one block each asked line stands for, or why there is none. `under` is the heading the lines stand under; of equal
 * lines in one place the last one is meant.
 */
export function findRemovals(nodes: readonly NotionBlockNode[], asked: readonly string[], under?: string): { blocks: TextLine[] } | LineRefusal {
  const { lines, others } = scan(nodes);
  const found = new Map<string, TextLine>();
  for (const line of asked) {
    const matches = lines.filter((candidate) => readings(line, candidate.line.type).some((reading) => even(candidate.line.text) === even(reading)));
    if (matches.length === 0) {
      if (lines.some((candidate) => holds(candidate.line.text, line, candidate.line.type))) {
        return {
          reason: 'part_of_block',
          message: `${quoted(line)} is only part of a block on the page, so it is not removed. Change that block with notion_change_text instead: old is those words with the words around them, new is the words around them alone. Nothing was proposed.`,
        };
      }
      return absent(line, others);
    }
    const there = under === undefined ? matches : matches.filter(({ heading }) => heading !== null && readings(under, heading.type).some((reading) => even(heading.text) === even(reading)));
    const match = there.at(-1);
    if (match === undefined) return { reason: 'not_under', message: `${quoted(line)} does not stand under ${quoted(under!)}. It stands ${places(matches)}. Nothing was proposed.` };
    if (new Set(there.map(({ heading }) => heading?.id)).size > 1) {
      return {
        reason: 'several',
        message: `${quoted(line)} stands ${there.length} times on the page: ${places(there)}. Ask which one is meant, then pass the heading above it as under. A line above the first heading, or under one of several headings that read the same, cannot be named so, and the person removes it in Notion. Nothing was proposed.`,
      };
    }
    if (match.line.below) return { reason: 'has_blocks_below', message: `${quoted(line)} has blocks below it, which would be removed with it, so it stays. The person removes it in Notion. Nothing was proposed.` };
    found.set(match.line.id, { ...match.line, ...(there.length > 1 ? { equal: there.length } : {}) });
  }
  return { blocks: [...found.values()] };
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
  // A mark is taken off only when the words with it stand nowhere, and only for a block of the type that carries it.
  for (const bare of [false, true]) {
    const wordsFor = (words: string, type: string): string => (bare ? unmarked(words, type) : words);
    const matches = lines
      .map((entry) => {
        const words = wordsFor(old, entry.line.type);
        const at = occurrences(entry.line.text, words);
        // The words after a mark are the start of its line.
        return { entry, at: words === old ? at : at.filter((place) => entry.line.text.slice(0, place.at).trim() === '') };
      })
      .filter(({ at }) => at.length > 0);
    const [match] = matches;
    if (match === undefined) continue;
    if (matches.length > 1) {
      return {
        reason: 'several',
        message: `${quoted(old)} stands in ${matches.length} blocks of the page: ${places(matches.map(({ entry }) => entry))}. Ask which one is meant, then pass more of that line in old and new. Nothing was proposed.`,
      };
    }
    const [place] = match.at;
    if (match.at.length > 1 || place === undefined) return { reason: 'twice_in_line', message: `${quoted(old)} stands ${match.at.length} times in that line. Pass more of the words around the one meant, in old and new. Nothing was proposed.` };
    const { line, block } = match.entry;
    const replacement = wordsFor(next, line.type);
    const after = `${line.text.slice(0, place.at)}${replacement}${line.text.slice(place.at + place.match.length)}`;
    if (after === line.text) return { reason: 'unchanged', message: 'Nothing would change: the line already reads that way.' };
    const result = replaced(richOf(block), place.at, place.match.length, replacement);
    if (result === 'formatting') {
      return { reason: 'formatting', message: `${quoted(old)} crosses a change of formatting, a link or a mention, which a change would lose. Pass only words that are formatted alike, or the person changes it in Notion. Nothing was proposed.` };
    }
    if (result === 'unwritable') return { reason: 'unwritable', message: 'That line holds something Notion does not let Rais write back, so a change would lose it. The person changes it in Notion. Nothing was proposed.' };
    return { block: line, old: place.match, new: replacement, after };
  }
  return absent(old, others);
}

/** Whether a change takes the place of a whole line: nothing of its words or numbers is left around the old ones. */
export const replacesWholeLine = (text: string, old: string): boolean => !/[\p{L}\p{N}]/u.test(text.replace(old, ''));

/** Whether a block read now is as the card showed it: there, of the same type and text, in the same place, with blocks below it or without as then. */
export function unchanged(block: NotionBlock, line: TextLine): boolean {
  if (trashed(block)) return false;
  const now = lineOf(block);
  return now.type === line.type && now.text === line.text && now.parent === line.parent && now.below === line.below;
}

/** Whether every block of a card is still on the page as the card showed it. */
export function stillThere(nodes: readonly NotionBlockNode[], blocks: readonly TextLine[]): boolean {
  const now = new Map(scan(nodes).lines.map(({ block }) => [block.id, block]));
  return blocks.every((line) => {
    const block = now.get(line.id);
    return block !== undefined && unchanged(block, line);
  });
}

/** What a confirmed change sends for its block, from the block as it is read now; null when the words can no longer be replaced. */
export function changedRichText(block: NotionBlock, change: Pick<LineChange, 'old' | 'new'>): Record<string, unknown>[] | null {
  const place = occurrences(richTextText(richOf(block)), change.old)[0]!;
  const result = replaced(richOf(block), place.at, place.match.length, change.new);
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
