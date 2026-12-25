import { richTextText } from './blocks';
import type { NotionParent, NotionTreeNode, NotionValue } from './types';

// Reads what the search endpoint says of a page or a database: its place, its icon and its filled properties.

/** A parent as Notion names it: for a page inside a column or a toggle it is that block. */
export type RawParent = NotionParent | { type: 'block'; id: string };

const record = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const words = (value: unknown): string => (typeof value === 'string' ? value : '');

export function parseParent(value: unknown): RawParent {
  const parent = record(value);
  if (parent.type === 'workspace') return { type: 'workspace' };
  if (typeof parent.database_id === 'string') return { type: 'database', id: parent.database_id };
  if (typeof parent.page_id === 'string') return { type: 'page', id: parent.page_id };
  if (typeof parent.block_id === 'string') return { type: 'block', id: parent.block_id };
  return { type: 'unknown' };
}

/** The emoji of a page, a database or a callout; null for none and for a picture. */
export function emojiOf(icon: unknown): string | null {
  const { type, emoji } = record(icon);
  return type === 'emoji' && typeof emoji === 'string' && emoji !== '' ? emoji : null;
}

/** An address a reader may be sent to; undefined for any other scheme and for no address. */
export function safeLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined;
  const { protocol, href } = new URL(value);
  return protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:' ? href : undefined;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `8 Nov 2026` or `8 Nov 2026, 18:00`, in the time zone the value was written in. */
function shownDay(iso: string): string {
  const parts = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d:\d\d))?/.exec(iso);
  if (parts === null) return '';
  const [, year, month, day, time] = parts;
  return `${Number(day)} ${MONTHS[Number(month) - 1] ?? ''} ${year}${time === undefined ? '' : `, ${time}`}`;
}

const nameOf = (value: unknown): string => words(record(value).name);
const joined = (values: readonly string[]): string => values.filter((value) => value !== '').join(', ');

/** What a property says; null when it is empty, and for a rollup or a formula, which can carry words of a database the reader may not open. */
function parseValue(name: string, raw: unknown): NotionValue | null {
  const property = record(raw);
  const type = words(property.type);
  const value = property[type];
  const said = (text: string, url?: string): NotionValue | null => (text.trim() === '' ? null : { name, type, text, ...(url === undefined ? {} : { url }) });
  switch (type) {
    case 'rich_text':
      return said(richTextText(value));
    case 'select':
    case 'status':
      return said(nameOf(value));
    case 'multi_select':
    case 'people':
    case 'files':
      return said(joined(list(value).map(nameOf)));
    case 'number':
      return said(typeof value === 'number' ? String(value) : '');
    case 'checkbox':
      return said(value === true ? 'Yes' : 'No');
    case 'url':
      return said(words(value), safeLink(value));
    case 'email':
      return said(words(value), safeLink(`mailto:${words(value)}`));
    case 'phone_number':
      return said(words(value));
    case 'date': {
      const { start, end } = record(value);
      const from = words(start);
      const shown = said([shownDay(from), shownDay(words(end))].filter((day) => day !== '').join(' to '));
      return shown === null ? null : { ...shown, start: from };
    }
    case 'relation': {
      const pages = list(value).flatMap((page) => words(record(page).id) || []);
      return pages.length === 0 ? null : { name, type, text: '', pages };
    }
    default:
      return null;
  }
}

/** One result of the search endpoint; null for a removed or an unreadable one. */
export function parseTreeNode(value: unknown): (Omit<NotionTreeNode, 'parent'> & { parent: RawParent }) | null {
  const node = record(value);
  const { object, id, url, archived, in_trash: inTrash } = node;
  const edited = Date.parse(words(node.last_edited_time));
  if ((object !== 'page' && object !== 'database') || typeof id !== 'string' || typeof url !== 'string' || !Number.isFinite(edited)) return null;
  if (archived === true || inTrash === true) return null;
  const properties = object === 'page' ? Object.entries(record(node.properties)) : [];
  const title = object === 'database' ? node.title : record(properties.find(([, property]) => record(property).type === 'title')?.[1]).title;
  return {
    kind: object,
    id,
    title: richTextText(title),
    url,
    icon: emojiOf(node.icon),
    parent: parseParent(node.parent),
    lastEditedTime: new Date(edited),
    values: properties.flatMap(([name, property]) => parseValue(name, property) ?? []),
  };
}
