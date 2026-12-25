import { notionPageIdFromLink } from './link';
import { emojiOf, safeLink } from './tree';
import { richTextText } from './blocks';
import type { NotionBlock, NotionBlockNode } from './types';

// The blocks of a page as the app draws them. Every field is written here by hand: nothing Notion sends passes through.

/** A link inside the app: to a page, or with `group` to a database. */
export interface PageTarget {
  page: string;
  group?: true;
}

/** A run of text: bold, italic, struck, code, and where it leads. */
export interface Span {
  t: string;
  b?: true;
  i?: true;
  s?: true;
  c?: true;
  a?: string | PageTarget;
}

export type Tone = 'plain' | 'info' | 'good' | 'warn' | 'bad';
type Nested = { children?: Block[] };

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: Span[] }
  | ({ type: 'text' | 'bullet' | 'number' | 'quote' | 'toggle'; text: Span[] } & Nested)
  | ({ type: 'todo'; done: boolean; text: Span[] } & Nested)
  | ({ type: 'callout'; icon: string | null; tone: Tone; text: Span[] } & Nested)
  | { type: 'code'; language: string; text: string }
  | { type: 'divider' }
  | { type: 'table'; head: Span[][] | null; rows: Span[][][] }
  | { type: 'file'; name: string; kind: FileKind }
  | { type: 'page'; id?: string; group?: true; title: string; icon: string | null }
  | { type: 'link'; url: string; title: string };

type FileKind = 'file' | 'pdf' | 'image' | 'video' | 'audio';

/** What the reader may know of a Notion page: where it opens, `closed` when it is theirs not to open, null when the branch does not hold it. */
export type Resolve = (id: string) => { title: string; icon: string | null; group: boolean } | 'closed' | null;

const TONES: Readonly<Record<string, Tone>> = { blue: 'info', purple: 'info', green: 'good', yellow: 'warn', orange: 'warn', brown: 'warn', red: 'bad', pink: 'bad' };
const FILE_KINDS: ReadonlySet<string> = new Set<FileKind>(['file', 'pdf', 'image', 'video', 'audio']);
const TEXT_TYPES: Readonly<Record<string, 'text' | 'bullet' | 'number' | 'quote' | 'toggle'>> = {
  paragraph: 'text',
  bulleted_list_item: 'bullet',
  numbered_list_item: 'number',
  quote: 'quote',
  toggle: 'toggle',
};

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const payloadOf = (block: NotionBlock): Record<string, unknown> => record(block[block.type]);

/** Where a link leads: into the app for a page the reader may open, nowhere for one they may not, else to the address when it is a safe one. */
function targetOf(href: unknown, resolve: Resolve): string | PageTarget | undefined {
  if (typeof href !== 'string') return undefined;
  // Notion writes a link to one of its own pages without the host.
  const address = href.startsWith('/') && !href.startsWith('//') ? `https://www.notion.so${href}` : href;
  const id = notionPageIdFromLink(address);
  const found = id === null ? null : resolve(id);
  if (found === 'closed') return undefined;
  if (id !== null && found !== null) return { page: id, ...(found.group ? { group: true as const } : {}) };
  return safeLink(address);
}

function spansOf(value: unknown, resolve: Resolve): Span[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const { plain_text: text, href, annotations } = record(item);
    if (typeof text !== 'string' || text === '') return [];
    const { bold, italic, strikethrough, code } = record(annotations);
    const target = targetOf(href, resolve);
    return {
      t: text,
      ...(bold === true ? { b: true as const } : {}),
      ...(italic === true ? { i: true as const } : {}),
      ...(strikethrough === true ? { s: true as const } : {}),
      ...(code === true ? { c: true as const } : {}),
      ...(target === undefined ? {} : { a: target }),
    };
  });
}

const toneOf = (color: unknown): Tone => (typeof color === 'string' ? (TONES[color.replace(/_background$/, '')] ?? 'plain') : 'plain');

/** The name a file goes by: its own, its caption, or the end of its address without the part that signs it. */
function fileName(value: Record<string, unknown>): string {
  if (typeof value.name === 'string' && value.name !== '') return value.name;
  const caption = richTextText(value.caption);
  if (caption !== '') return caption;
  const address = record(value.file).url ?? record(value.external).url;
  if (typeof address !== 'string' || !URL.canParse(address)) return '';
  const last = new URL(address).pathname.split('/').at(-1) ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function pageBlock(id: string, resolve: Resolve, title: string): Block[] {
  const found = resolve(id);
  if (found !== null && found !== 'closed') return [{ type: 'page', id, ...(found.group ? { group: true as const } : {}), title: found.title, icon: found.icon }];
  return title === '' ? [] : [{ type: 'page', title, icon: null }];
}

/** The app's blocks for these of Notion. A type without a drawing gives its children alone, so nothing inside a column is lost. */
export function shapeBlocks(nodes: readonly NotionBlockNode[], resolve: Resolve): Block[] {
  return nodes.flatMap(({ block, children }) => {
    const value = payloadOf(block);
    const spans = (): Span[] => spansOf(value.rich_text, resolve);
    const inside = (): Block[] => shapeBlocks(children, resolve);
    const nested = (): Nested => {
      const blocks = inside();
      return blocks.length === 0 ? {} : { children: blocks };
    };

    const heading = /^heading_([1-9])$/.exec(block.type);
    if (heading !== null) return [{ type: 'heading', level: Math.min(3, Number(heading[1])) as 1 | 2 | 3, text: spans() }, ...inside()];
    const textType = TEXT_TYPES[block.type];
    if (textType !== undefined) {
      const text = spans();
      const below = nested();
      return text.length === 0 && below.children === undefined ? [] : [{ type: textType, text, ...below }];
    }
    if (FILE_KINDS.has(block.type)) return [{ type: 'file', name: fileName(value), kind: block.type as FileKind }];
    switch (block.type) {
      case 'to_do':
        return [{ type: 'todo', done: value.checked === true, text: spans(), ...nested() }];
      case 'callout':
        return [{ type: 'callout', icon: emojiOf(value.icon), tone: toneOf(value.color), text: spans(), ...nested() }];
      case 'code':
        return [{ type: 'code', language: typeof value.language === 'string' ? value.language : '', text: richTextText(value.rich_text) }];
      case 'equation':
        return [{ type: 'code', language: 'latex', text: typeof value.expression === 'string' ? value.expression : '' }];
      case 'divider':
        return [{ type: 'divider' }];
      case 'table': {
        const rows = children.map((row) => (Array.isArray(payloadOf(row.block).cells) ? (payloadOf(row.block).cells as unknown[]).map((cell) => spansOf(cell, resolve)) : []));
        const head = value.has_column_header === true ? (rows.shift() ?? null) : null;
        return [{ type: 'table', head, rows }];
      }
      case 'child_page':
      case 'child_database':
        return pageBlock(block.id, resolve, typeof value.title === 'string' ? value.title : '');
      case 'link_to_page': {
        const id = value.page_id ?? value.database_id;
        return typeof id === 'string' ? pageBlock(id, resolve, '') : [];
      }
      case 'bookmark':
      case 'embed':
      case 'link_preview': {
        const target = targetOf(value.url, resolve);
        if (target === undefined) return [];
        if (typeof target !== 'string') return pageBlock(target.page, resolve, '');
        return [{ type: 'link', url: target, title: richTextText(value.caption) }];
      }
      default:
        return inside();
    }
  });
}

const plainOf = (spans: readonly Span[]): string => spans.map(({ t }) => t).join('');

/** The text of a page as the app draws it, a line for each block or cell: with the files, links and formulas its plain text leaves out. */
export function drawnText(blocks: readonly Block[]): string {
  return blocks
    .flatMap((block): string[] => {
      switch (block.type) {
        case 'divider':
          return [];
        case 'heading':
          return [plainOf(block.text)];
        case 'code':
          return [block.text];
        case 'table':
          return [...(block.head === null ? [] : [block.head]), ...block.rows].flat().map(plainOf);
        case 'file':
          return [block.name];
        case 'page':
          return [block.title];
        case 'link':
          return [block.title || new URL(block.url).hostname || block.url];
        default:
          return [plainOf(block.text), ...(block.children === undefined ? [] : [drawnText(block.children)])];
      }
    })
    .join('\n');
}
