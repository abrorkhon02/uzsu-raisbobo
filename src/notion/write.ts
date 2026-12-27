import type { NotionBlockInput, WritablePropertyType } from './types';

// What a Notion write sends: plain text turned into blocks, and the request
// body of one property change. Nothing here reaches the network.

/** Notion refuses a rich-text item longer than this. */
export const MAX_RICH_TEXT_CHARS = 2000;
/** Notion takes at most this many blocks in one request. */
export const MAX_BLOCKS_PER_REQUEST = 100;

const DOT = String.raw`[.\u3002]`;
const EMAIL = new RegExp(String.raw`[^\s@<>]+@[^\s@<>]+${DOT}[^\s@<>]+`);
const AT_WORD = String.raw`(?:\s*[(\[{]\s*at\s*[)\]}]\s*|\s+at\s+)`;
const DOT_WORD = String.raw`(?:\s*[(\[{]\s*dot\s*[)\]}]\s*|\s+dot\s+|${DOT})`;
/** "name (at) example dot org", "name [at] example.org", "name at example.org": a local part, an "at" word and a dotted domain with a letter-only last label. */
const OBFUSCATED = new RegExp(String.raw`[a-z0-9._%+-]+${AT_WORD}[a-z0-9-]+(?:${DOT_WORD}[a-z0-9-]+)*${DOT_WORD}[a-z]{2,}`, 'iu');

const NAMED_ENTITIES: Record<string, string> = { commat: '@', period: '.', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const MAX_DECODE_PASSES = 4;

function decodeEntities(text: string): string {
  return text
    .replace(/&#x0*([0-9a-f]{1,6});?/gi, (whole, hex: string) => codePoint(Number.parseInt(hex, 16), whole))
    .replace(/&#0*(\d{1,7});?/g, (whole, dec: string) => codePoint(Number.parseInt(dec, 10), whole))
    .replace(/&([a-z]+);/gi, (whole, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? whole);
}

function codePoint(value: number, whole: string): string {
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : whole;
}

/** Percent-encoded runs decoded where they are valid UTF-8; in a malformed run every escape that is one ASCII byte is still decoded, so "%40" and "%2E" never survive next to a bad byte. */
function decodePercent(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(/%([0-7][0-9a-f])/gi, (_whole, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    }
  });
}

/**
 * Whether the text holds an email address, in plain or disguised form:
 * compatibility forms (fullwidth at and dot), zero-width and other format
 * characters, percent-encoding, HTML numeric and named entities (decoded
 * repeatedly, so double encoding is caught) and "(at)", "[at]" or " at "
 * before a dotted domain. Notion pages are public by link, so emails stay
 * out of every write. Fails closed: text that is still changing after the
 * last decode pass counts as an email.
 */
export function containsEmail(text: string): boolean {
  let current = text;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass += 1) {
    const normal = current.normalize('NFKC').replace(/\p{Cf}/gu, '');
    if (EMAIL.test(normal) || OBFUSCATED.test(normal)) return true;
    const next = decodeEntities(decodePercent(normal));
    if (next === normal) return false;
    current = next;
  }
  return true;
}

const REDACTED_EMAIL = '[redacted email]';
const EMAIL_ALL = new RegExp(EMAIL.source, 'gu');
const OBFUSCATED_ALL = new RegExp(OBFUSCATED.source, 'giu');

/** Replaces email-like runs until none remain, so a run uncovered by a replacement is removed too. */
function replaceEmails(text: string): string {
  let current = text;
  for (;;) {
    const next = current.replace(EMAIL_ALL, REDACTED_EMAIL).replace(OBFUSCATED_ALL, REDACTED_EMAIL);
    if (next === current) return current;
    current = next;
  }
}

/**
 * Removes every email-like run from the text, plain or disguised, using the
 * same normalisation and decode passes as containsEmail. The returned text is
 * normalised the same way (compatibility forms, format characters, entities
 * and percent-encoding decoded) with each matched run replaced.
 */
export function redactEmails(text: string): string {
  let current = text;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass += 1) {
    const normal = current.normalize('NFKC').replace(/\p{Cf}/gu, '');
    const replaced = replaceEmails(normal);
    const next = decodeEntities(decodePercent(replaced));
    if (next === replaced) return replaced;
    current = next;
  }
  return replaceEmails(current.normalize('NFKC').replace(/\p{Cf}/gu, ''));
}

/** An address as a line of a page holds one: with an "@", or with a bracketed "(at)" or "[at]". "at example.org" is ordinary text. */
const LINE_ADDRESS = new RegExp(String.raw`${EMAIL.source}|[\p{L}\p{N}._%+-]+\s*[(\[{]\s*at\s*[)\]}]\s*[a-z0-9-]+(?:${DOT_WORD}[a-z0-9-]+)*${DOT_WORD}[a-z]{2,}`, 'giu');

/**
 * A line of a page as the cards of a removal and a change show it, with the addresses it holds. A line without one is
 * shown as it is; one with an address is read as containsEmail reads it, so that an encoded address is found too.
 * Text that is still changing after the last decode pass is hidden whole.
 */
export function lineAddresses(text: string): { shown: string; addresses: string[] } {
  const addresses: string[] = [];
  let current = text;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass += 1) {
    const masked = current.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(LINE_ADDRESS, (address) => {
      addresses.push(address);
      return REDACTED_EMAIL;
    });
    const next = decodeEntities(decodePercent(masked));
    if (next === masked) return { shown: addresses.length === 0 ? text : masked, addresses };
    current = next;
  }
  return { shown: REDACTED_EMAIL, addresses: [current] };
}

/**
 * Why a card cannot show a change of a line as what it is: `adds` when the line would hold an address it did not, as
 * when new words join what stands around them into one, `hidden` when a masked part is what changes. Addresses are
 * compared whole and by count.
 */
export function unshownChange(before: string, after: string): 'adds' | 'hidden' | null {
  const was = lineAddresses(before);
  const now = lineAddresses(after);
  const left = [...was.addresses];
  let added = false;
  for (const address of now.addresses) {
    const at = left.indexOf(address);
    if (at < 0) added = true;
    else left.splice(at, 1);
  }
  if (left.length > 0) return 'hidden';
  if (added) return 'adds';
  return was.shown === now.shown ? 'hidden' : null;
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
