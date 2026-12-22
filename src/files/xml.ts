import { TextDecoder } from 'node:util';
import { SaxesParser } from 'saxes';
import { Refusal } from './types';
import type { Package } from './zip';

// Streaming XML of one package part. The parser knows the five standard entities and character references only.

/** Deepest nesting of elements; real documents stay far below it. */
const MAX_DEPTH = 256;
/** Most attributes of one element. */
const MAX_ATTRIBUTES = 1_000;

export interface XmlTag {
  /** Name without its prefix: producers choose prefixes freely. */
  name: string;
  /** Name as written. */
  raw: string;
  attributes: Readonly<Record<string, string>>;
}

export interface XmlHandler {
  /** Elements for which this is true are left out with everything inside them. */
  skip?(tag: XmlTag): boolean;
  /** `parent` is the name of the enclosing element, empty at the root. */
  open?(tag: XmlTag, parent: string): void;
  /** `element` is the name of the element the text is in. */
  text?(text: string, element: string): void;
  close?(name: string): void;
}

function localName(raw: string): string {
  return raw.slice(raw.indexOf(':') + 1);
}

/** An attribute by its name without prefix. One written without a prefix wins. */
export function attribute(tag: XmlTag, name: string): string | undefined {
  const plain = tag.attributes[name];
  if (plain !== undefined) return plain;
  for (const key in tag.attributes) if (key.endsWith(`:${name}`)) return tag.attributes[key];
  return undefined;
}

/** A whole number from an attribute, `fallback` when it is missing or no whole number, never above `max`. */
export function count(tag: XmlTag, name: string, fallback: number, max: number): number {
  const value = attribute(tag, name);
  return value !== undefined && /^\d{1,15}$/.test(value) ? Math.min(Number(value), max) : fallback;
}

function decoderFor(first: Buffer): TextDecoder {
  if (first[0] === 0xff && first[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true });
  if (first[0] === 0xfe && first[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true });
  return new TextDecoder('utf-8', { fatal: true });
}

/** Reads one part of the package through the handler. Anything not well formed throws. */
export async function readXml(pack: Package, part: string, handler: XmlHandler): Promise<void> {
  const parser = new SaxesParser({ xmlns: false, position: false });
  const open: string[] = [];
  let skipped = 0;
  let attributes = 0;

  parser.on('doctype', () => {
    throw new Refusal('broken');
  });
  parser.on('attribute', () => {
    attributes += 1;
    if (attributes > MAX_ATTRIBUTES) throw new Refusal('broken');
  });
  parser.on('opentag', (node) => {
    attributes = 0;
    const tag: XmlTag = { name: localName(node.name), raw: node.name, attributes: node.attributes };
    const parent = open.at(-1) ?? '';
    open.push(tag.name);
    if (open.length > MAX_DEPTH) throw new Refusal('broken');
    if (skipped > 0 || handler.skip?.(tag) === true) skipped += 1;
    else handler.open?.(tag, parent);
  });
  const text = (value: string): void => {
    if (skipped === 0) handler.text?.(value, open.at(-1) ?? '');
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    const name = open.pop() ?? '';
    if (skipped > 0) skipped -= 1;
    else handler.close?.(name);
  });

  let decoder: TextDecoder | undefined;
  await pack.read(part, (chunk) => {
    decoder ??= decoderFor(chunk);
    parser.write(decoder.decode(chunk, { stream: true }));
  });
  if (decoder === undefined) throw new Refusal('broken');
  parser.write(decoder.decode());
  parser.close();
}
