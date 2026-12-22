import { posix } from 'node:path';
import { Refusal } from './types';
import { attribute, readXml, type XmlTag } from './xml';
import type { Package } from './zip';

// What Excel, Word and PowerPoint packages have in common: content types and relationships.

export type OfficeKind = 'XLSX' | 'DOCX' | 'PPTX';

const CONTENT_TYPES = '[Content_Types].xml';
/** Endings of the content type of the main part: a document, a template or a slide show. */
const MAIN_TYPES: readonly (readonly [string, OfficeKind])[] = [
  ['spreadsheetml.sheet.main+xml', 'XLSX'],
  ['spreadsheetml.template.main+xml', 'XLSX'],
  ['wordprocessingml.document.main+xml', 'DOCX'],
  ['wordprocessingml.template.main+xml', 'DOCX'],
  ['presentationml.presentation.main+xml', 'PPTX'],
  ['presentationml.template.main+xml', 'PPTX'],
  ['presentationml.slideshow.main+xml', 'PPTX'],
];

export interface OfficePackage {
  kind: OfficeKind;
  /** Name of the main part. */
  main: string;
}

/** Whether a package calls itself an Office Open XML one. */
export function hasContentTypes(pack: Package): boolean {
  return pack.has(CONTENT_TYPES);
}

/** The content types a package gives its parts. A default for an ending no part relies on says nothing: SheetJS always declares some. */
async function contentTypes(pack: Package): Promise<Set<string>> {
  const used = new Set<string>();
  const defaults: { ending: string; type: string }[] = [];
  const named = new Set<string>();
  await readXml(pack, CONTENT_TYPES, {
    open(tag) {
      const type = (attribute(tag, 'ContentType') ?? '').toLowerCase();
      if (tag.name === 'Default') {
        defaults.push({ ending: (attribute(tag, 'Extension') ?? '').toLowerCase(), type });
        return;
      }
      used.add(type);
      if (tag.name === 'Override') named.add((attribute(tag, 'PartName') ?? '').toLowerCase().replace(/^\//, ''));
    },
  });
  const relying = pack.names().filter((name) => name !== CONTENT_TYPES.toLowerCase() && !named.has(name));
  const endings = new Set(relying.map((name) => name.slice(name.lastIndexOf('.') + 1)));
  for (const { ending, type } of defaults) if (endings.has(ending)) used.add(type);
  return used;
}

/** Kind by the content types in use and main part by the package relationships. Any sign of macros refuses the file. */
export async function officePackage(pack: Package): Promise<OfficePackage> {
  const kinds = new Set<OfficeKind>();
  let macros = pack.names().some((name) => posix.basename(name) === 'vbaproject.bin');
  let binary = false;
  for (const type of await contentTypes(pack)) {
    if (type.includes('sheet.binary')) binary = true;
    else if (type.includes('macro') || type.includes('vbaproject')) macros = true;
    const kind = MAIN_TYPES.find(([ending]) => type.endsWith(ending))?.[1];
    if (kind !== undefined) kinds.add(kind);
  }
  if (macros) throw new Refusal('macros');
  const [kind, second] = kinds;
  if (binary || kind === undefined) throw new Refusal('type');
  const main = (await relationships(pack, '')).find((part) => part.type === 'officeDocument');
  if (second !== undefined || main === undefined) throw new Refusal('broken');
  return { kind, main: main.target };
}

export interface Relationship {
  id: string;
  /** Last word of the relationship type, such as "worksheet"; the rest differs between the two editions of the format. */
  type: string;
  /** Name of the part inside the package. */
  target: string;
}

/** The relationships of a part, or of the whole package for an empty name, to other parts of the package. Those that point outside are left out, never followed. */
export async function relationships(pack: Package, part: string): Promise<Relationship[]> {
  const folder = posix.dirname(part);
  const source = posix.join(folder, '_rels', `${posix.basename(part)}.rels`);
  const found: Relationship[] = [];
  if (!pack.has(source)) return found;
  await readXml(pack, source, {
    open(tag) {
      if (tag.name !== 'Relationship') return;
      const type = (attribute(tag, 'Type') ?? '').split('/').at(-1)!;
      if (type.toLowerCase() === 'vbaproject') throw new Refusal('macros');
      if (attribute(tag, 'TargetMode')?.toLowerCase() === 'external') return;
      const target = attribute(tag, 'Target') ?? '';
      const absolute = target.startsWith('/') ? target : posix.join('/', folder, target);
      found.push({ id: attribute(tag, 'Id') ?? '', type, target: posix.normalize(absolute).slice(1) });
    },
  });
  return found;
}

/** The `r:id` of an element. Its prefix is free, but it always has one, unlike an `id` of the element itself. */
export function relationshipId(tag: XmlTag): string | undefined {
  for (const key in tag.attributes) if (key.endsWith(':id')) return tag.attributes[key];
  return undefined;
}

/** Deleted and moved-away text, the formatting before a tracked change, and second copies for older programs. */
export function isSuperseded(tag: XmlTag): boolean {
  return tag.name === 'del' || tag.name === 'moveFrom' || tag.name === 'Fallback' || tag.name.endsWith('Change');
}
